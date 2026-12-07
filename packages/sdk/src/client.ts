import type { Address, PublicClient } from "viem";
import { vaultAbi } from "./abis/index.js";
import { AccountableClient } from "./accountable/client.js";
import { CHAINS, type ChainId, isChainId } from "./config/chains.js";
import { DETAIL_CONCURRENCY } from "./config/defaults.js";
import { type BimaVaultsConfig, resolveConfig } from "./config/validation.js";
import { BimaError } from "./errors/BimaError.js";
import { BimaErrorCode } from "./errors/codes.js";
import { safeHook } from "./observability/hooks.js";
import { consoleLogger } from "./observability/logger.js";
import {
  buildClaimPlan,
  buildDepositPlan,
  buildRepayPlan,
  type PlanSnapshot,
  planRedeem,
} from "./plans/builders.js";
import { validatePlan } from "./plans/validate.js";
import { hasPosition } from "./positions/index.js";
import { Registry } from "./registry/registry.js";
import type { VerifiedVault } from "./registry/verify.js";
import { ChainClients } from "./rpc/clients.js";
import { simulatePlan } from "./simulate/index.js";
import { readSnapshots, toSummary, type VaultSnapshot } from "./state/index.js";
import { matchesFilter } from "./status/index.js";
import type { BimaVaultsClient, ListQuery, TxPlan, VaultId, VaultSummary } from "./types.js";
import { parseAmount } from "./units/index.js";
import { assertAddress, mapLimit, throwIfAborted } from "./util/index.js";

/**
 * Internal hooks for the `/viem` executor and React package. Not part of the public API.
 * @internal
 */
export const INTERNAL = Symbol.for("@bima/vaults-sdk/internal");

/** @internal */
export interface ClientInternals {
  publicClient(chainId: ChainId): PublicClient;
  /** Current block-time estimate for `chainId` (from the last observed block). */
  estimatedBlockTime(chainId: ChainId): number;
  /** Rebuilds a plan from fresh state using its original input. */
  rebuild(plan: TxPlan): Promise<TxPlan>;
  /** The verified registry entry for a vault id, if loaded. */
  vault(id: VaultId): VerifiedVault | undefined;
}

/** @internal */
export function getInternals(client: BimaVaultsClient): ClientInternals {
  const internals = (client as unknown as Record<symbol, ClientInternals | undefined>)[INTERNAL];
  if (!internals) {
    throw new BimaError(
      BimaErrorCode.INVALID_CONFIG,
      "Expected a client created by createBimaVaults()",
    );
  }
  return internals;
}

const OVERVIEW_TIMEOUT_MS = 4_000;

/**
 * Creates a Bima Vaults client. The client never signs or sends: it discovers vaults,
 * reads live state and builds unsigned transaction plans.
 */
export function createBimaVaults(cfg: BimaVaultsConfig): BimaVaultsClient {
  const logger = cfg?.logger ?? consoleLogger;
  const hooks = cfg?.hooks;
  const config = resolveConfig(cfg, logger);
  const accountable = new AccountableClient({
    baseUrl: config.accountableBaseUrl,
    fetch: config.fetch,
    timeoutMs: config.timeoutMs,
    logger,
    ...(hooks ? { hooks } : {}),
  });
  const clients = new ChainClients({
    rpc: config.rpc,
    provided: config.publicClients,
    logger,
    ...(hooks ? { hooks } : {}),
  });
  const registry = new Registry({
    environment: config.environment,
    maxTermDays: config.maxTermDays,
    ttlMs: config.registryTtlMs,
    accountable,
    clients,
    logger,
    ...(hooks ? { hooks } : {}),
  });

  function checkChains(ids: readonly number[] | undefined): void {
    for (const id of ids ?? []) {
      if (!isChainId(id)) {
        throw new BimaError(BimaErrorCode.CHAIN_NOT_ENABLED, `Unsupported chain id ${id}`, {
          details: { chainId: id },
        });
      }
      registry.assertChainUsable(id);
    }
  }

  async function valueUsdFor(
    v: VerifiedVault,
    account: Address,
    signal?: AbortSignal,
  ): Promise<number | null> {
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => ctrl.abort(new Error("overview timeout")), OVERVIEW_TIMEOUT_MS);
    try {
      const o = await accountable.getOverview(v.accountableId, account, { signal: ctrl.signal });
      return typeof o.total_invested_in_usd === "number" ? o.total_invested_in_usd : null;
    } catch (e) {
      logger.debug("Accountable overview unavailable (display-only, ignored)", {
        vault: v.id,
        error: (e as Error)?.message,
      });
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  async function withUsd(
    pairs: { snap: VaultSnapshot; stale: boolean }[],
    account: Address | undefined,
    signal?: AbortSignal,
  ): Promise<VaultSummary[]> {
    return mapLimit(pairs, DETAIL_CONCURRENCY, async ({ snap, stale }) => {
      const base = toSummary(snap, { stale });
      if (!account || !hasPosition(base.user)) return base;
      const usd = await valueUsdFor(snap.vault, account, signal);
      return toSummary(snap, { stale, valueUsd: usd });
    });
  }

  async function list(q: ListQuery = {}): Promise<VaultSummary[]> {
    const account = q.account !== undefined ? assertAddress(q.account, "account") : undefined;
    if (q.onlyMine && !account) {
      throw new BimaError(BimaErrorCode.INVALID_ADDRESS, "onlyMine requires an account");
    }
    checkChains(q.chainId);
    const snap = await registry.snapshot(q.signal);
    const collat = q.collateral?.map((c) => c.trim().toLowerCase());
    const entries = snap.entries.filter(
      (v) =>
        (!q.chainId || q.chainId.includes(v.chainId)) &&
        (!collat ||
          collat.includes(v.collateral.symbol.toLowerCase()) ||
          collat.includes(v.collateral.address.toLowerCase())),
    );
    const byChain = new Map<ChainId, VerifiedVault[]>();
    for (const v of entries) byChain.set(v.chainId, [...(byChain.get(v.chainId) ?? []), v]);

    const snaps = new Map<VaultId, VaultSnapshot>();
    await Promise.all(
      [...byChain.entries()].map(async ([chainId, vaults]) => {
        try {
          const { results } = await readSnapshots(clients, chainId, vaults, {
            ...(account ? { account } : {}),
          });
          results.forEach((r, i) => {
            if (r.ok) snaps.set(vaults[i]!.id, r.snapshot);
            else {
              logger.warn(`Vault ${vaults[i]!.id} skipped: ${r.error.message}`);
              safeHook(hooks, "onError", r.error);
            }
          });
        } catch (e) {
          const err =
            e instanceof BimaError ? e : new BimaError(BimaErrorCode.RPC_ERROR, String(e));
          logger.warn(`Chain ${chainId} (${CHAINS[chainId].name}) skipped: ${err.message}`);
          safeHook(hooks, "onError", err);
        }
      }),
    );
    throwIfAborted(q.signal);

    const ordered = entries.flatMap((v) => {
      const s = snaps.get(v.id);
      return s ? [s] : [];
    });
    const filtered = ordered.filter((s) => {
      const st = s.state;
      if (q.status && q.status.length > 0 && !q.status.includes(st.status)) return false;
      if (q.filter && q.filter.length > 0 && !matchesFilter(st, q.filter)) return false;
      if (q.onlyMine && !hasPosition(s.user)) return false;
      return true;
    });
    return withUsd(
      filtered.map((s) => ({ snap: s, stale: snap.stale })),
      account,
      q.signal,
    );
  }

  async function get(
    id: string,
    q: { account?: Address; signal?: AbortSignal } = {},
  ): Promise<VaultSummary> {
    const account = q.account !== undefined ? assertAddress(q.account, "account") : undefined;
    const { vault, stale } = await registry.get(id, q.signal);
    const { results } = await readSnapshots(clients, vault.chainId, [vault], {
      ...(account ? { account } : {}),
    });
    const r = results[0]!;
    if (!r.ok) throw r.error;
    const [summary] = await withUsd([{ snap: r.snapshot, stale }], account, q.signal);
    return summary!;
  }

  async function prepare(
    vaultId: string,
    rawAccount: Address,
    previewDepositAmount?: (v: VerifiedVault) => bigint,
  ): Promise<{ vault: VerifiedVault; account: Address; snap: PlanSnapshot; amount?: bigint }> {
    const account = assertAddress(rawAccount, "account");
    const { vault } = await registry.get(vaultId);
    const amount = previewDepositAmount?.(vault);
    const { results } = await readSnapshots(clients, vault.chainId, [vault], {
      account,
      forPlan: true,
      ...(amount !== undefined ? { previewDepositAmount: amount } : {}),
    });
    const r = results[0]!;
    if (!r.ok) throw r.error;
    return {
      vault,
      account,
      snap: r.snapshot as PlanSnapshot,
      ...(amount !== undefined ? { amount } : {}),
    };
  }

  function built(plan: TxPlan): TxPlan {
    safeHook(hooks, "onPlanBuilt", plan);
    return plan;
  }

  const tx: BimaVaultsClient["tx"] = {
    async deposit(i) {
      const { vault, account, snap, amount } = await prepare(i.vaultId, i.account, (v) =>
        parseAmount(i.amount, v.collateral.decimals),
      );
      return built(buildDepositPlan(vault, snap, account, amount!));
    },
    async claim(i) {
      const { vault, account, snap } = await prepare(i.vaultId, i.account);
      return built(buildClaimPlan(vault, snap, account));
    },
    async repay(i) {
      const { vault, account, snap } = await prepare(i.vaultId, i.account);
      return built(buildRepayPlan(vault, snap, account, i.amount));
    },
    async redeem(i) {
      const { vault, account, snap } = await prepare(i.vaultId, i.account);
      const decision = planRedeem(vault, snap, account, i.shares);
      let collateralOut: bigint | undefined;
      if (decision.shares !== undefined) {
        const [r] = await clients.readMany(
          vault.chainId,
          [
            {
              address: vault.contracts.vault,
              abi: vaultAbi,
              functionName: "convertToAssets",
              args: [decision.shares],
            },
          ],
          snap.block.number,
        );
        if (r?.status === "success") collateralOut = r.result as bigint;
      }
      return built(decision.finalize(collateralOut));
    },
    async simulate(plan) {
      const vault = registry.peek(plan.vaultId);
      if (!vault) {
        throw new BimaError(
          BimaErrorCode.VAULT_NOT_FOUND,
          `Vault ${plan.vaultId} is not in the verified registry`,
        );
      }
      return simulatePlan(clients.get(vault.chainId), plan);
    },
    validate(plan) {
      const vault = plan && registry.peek(plan.vaultId);
      validatePlan(plan, vault, clients.estimatedBlockTime(plan?.chainId));
    },
  };

  const internals: ClientInternals = {
    vault: (id) => registry.peek(id),
    publicClient: (chainId) => clients.get(chainId),
    estimatedBlockTime: (chainId) => clients.estimatedBlockTime(chainId),
    rebuild: async (plan) => {
      const base = { vaultId: plan.vaultId, account: plan.account };
      switch (plan.action) {
        case "deposit":
          if (!plan.input?.amount) {
            throw new BimaError(BimaErrorCode.PLAN_TAMPERED, "Deposit plan is missing its input");
          }
          return tx.deposit({ ...base, amount: plan.input.amount });
        case "claim":
          return tx.claim(base);
        case "repay":
          return tx.repay({ ...base, amount: plan.input?.amount ?? "max" });
        case "redeem":
          return tx.redeem({ ...base, shares: plan.input?.shares ?? "max" });
      }
    },
  };

  const client: BimaVaultsClient = {
    environment: config.environment,
    vaults: {
      list,
      get,
      refresh: () => registry.refresh(),
    },
    tx,
  };
  Object.defineProperty(client, INTERNAL, { value: internals, enumerable: false });
  return client;
}
