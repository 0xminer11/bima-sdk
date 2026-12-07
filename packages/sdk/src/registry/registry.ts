import { type Address, getAddress, isAddress } from "viem";
import type { AccountableClient } from "../accountable/client.js";
import type { LoanDetail } from "../accountable/schemas.js";
import { CHAINS, type ChainId, type Environment, isChainId } from "../config/chains.js";
import { DETAIL_CACHE_TTL_MS, DETAIL_CONCURRENCY } from "../config/defaults.js";
import { BimaError, isBimaError } from "../errors/BimaError.js";
import { BimaErrorCode } from "../errors/codes.js";
import { safeHook, type Hooks } from "../observability/hooks.js";
import type { Logger } from "../observability/logger.js";
import type { ChainClients } from "../rpc/clients.js";
import type { VaultId } from "../types.js";
import { mapLimit } from "../util/index.js";
import { claimedAddressesOf, filterListRows, vaultIdOf } from "./discovery.js";
import { verifyChain, type VerifiedVault, type VerifyCandidate } from "./verify.js";

export interface RegistryOptions {
  environment: Environment;
  maxTermDays: number;
  ttlMs: number;
  accountable: AccountableClient;
  clients: ChainClients;
  logger: Logger;
  hooks?: Hooks;
  /** Clock for cache TTLs (tests). Cache freshness is a local concern, not a chain rule. */
  now?: () => number;
}

export interface RegistrySnapshot {
  entries: VerifiedVault[];
  fetchedAt: number;
  stale: boolean;
}

interface State {
  byId: Map<VaultId, VerifiedVault>;
  fetchedAt: number;
}

/** Parses `${chainId}:${address}`; throws `VAULT_NOT_FOUND` for malformed ids. */
export function parseVaultId(id: string): { chainId: ChainId; strategy: Address; id: VaultId } {
  const m = /^(\d+):(0x[0-9a-fA-F]{40})$/.exec(typeof id === "string" ? id.trim() : "");
  const chainId = m ? Number(m[1]) : NaN;
  if (!m || !isChainId(chainId) || !isAddress(m[2] as string, { strict: false })) {
    throw new BimaError(BimaErrorCode.VAULT_NOT_FOUND, `Malformed vault id: ${String(id)}`, {
      details: { id },
    });
  }
  const strategy = getAddress(m[2] as string);
  return { chainId, strategy, id: vaultIdOf(chainId, strategy) };
}

/**
 * Discovery (Accountable only) + on-chain verification + TTL cache with stale-while-error.
 * Only verified entries are ever returned.
 */
export class Registry {
  private state: State | undefined;
  private inflight: Promise<State> | undefined;
  private readonly details = new Map<VaultId, { detail: LoanDetail; at: number }>();
  private readonly now: () => number;

  constructor(private readonly opts: RegistryOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** Synchronous lookup of an already-verified entry (used by `validate`). */
  peek(id: VaultId): VerifiedVault | undefined {
    return this.state?.byId.get(id);
  }

  async snapshot(signal?: AbortSignal): Promise<RegistrySnapshot> {
    const fresh = this.state && this.now() - this.state.fetchedAt < this.opts.ttlMs;
    if (this.state && fresh) return this.toSnapshot(this.state, false);
    try {
      const state = await raceAbort(this.discover(), signal);
      return this.toSnapshot(state, false);
    } catch (e) {
      if (signal?.aborted) throw e;
      const err = isBimaError(e)
        ? e
        : new BimaError(BimaErrorCode.ACCOUNTABLE_UNAVAILABLE, "Vault discovery failed", {
            cause: e,
          });
      if (this.state) {
        this.opts.logger.warn("Accountable unavailable; serving stale vault registry", {
          fetchedAt: this.state.fetchedAt,
          error: err.message,
        });
        safeHook(this.opts.hooks, "onRegistryStale", {
          environment: this.opts.environment,
          fetchedAt: this.state.fetchedAt,
          error: err,
        });
        return this.toSnapshot(this.state, true);
      }
      safeHook(this.opts.hooks, "onError", err);
      throw err;
    }
  }

  /** Resolves one verified vault. Throws WRONG_ENVIRONMENT / CHAIN_NOT_ENABLED / VAULT_NOT_FOUND. */
  async get(
    rawId: string,
    signal?: AbortSignal,
  ): Promise<{ vault: VerifiedVault; stale: boolean }> {
    const { chainId, id } = parseVaultId(rawId);
    this.assertChainUsable(chainId);
    const snap = await this.snapshot(signal);
    const vault = snap.entries.find((v) => v.id === id);
    if (!vault) {
      throw new BimaError(BimaErrorCode.VAULT_NOT_FOUND, `Vault ${id} not found`, {
        details: { id },
      });
    }
    return { vault, stale: snap.stale };
  }

  assertChainUsable(chainId: ChainId): void {
    if (CHAINS[chainId].environment !== this.opts.environment) {
      throw new BimaError(
        BimaErrorCode.WRONG_ENVIRONMENT,
        `Chain ${chainId} (${CHAINS[chainId].name}) is a ${CHAINS[chainId].environment} chain; this client is ${this.opts.environment}`,
        { details: { chainId, environment: this.opts.environment } },
      );
    }
    if (!this.opts.clients.isEnabled(chainId)) {
      throw new BimaError(
        BimaErrorCode.CHAIN_NOT_ENABLED,
        `Chain ${chainId} (${CHAINS[chainId].name}) is not enabled; add an RPC for it in config.rpc`,
        { details: { chainId } },
      );
    }
  }

  async refresh(): Promise<void> {
    this.inflight = undefined;
    if (this.state) this.state = { ...this.state, fetchedAt: -Infinity };
    await this.snapshot();
  }

  private toSnapshot(state: State, stale: boolean): RegistrySnapshot {
    return { entries: [...state.byId.values()], fetchedAt: state.fetchedAt, stale };
  }

  private discover(): Promise<State> {
    if (!this.inflight) {
      this.inflight = this.runDiscovery().finally(() => {
        this.inflight = undefined;
      });
    }
    return this.inflight;
  }

  private async runDiscovery(): Promise<State> {
    const { logger, accountable, clients, environment } = this.opts;
    const rows = await accountable.listLoans();
    const { kept } = filterListRows(rows, environment, this.opts.maxTermDays);
    const enabled = kept.filter((c) => clients.isEnabled(c.chainId));

    const withDetail = await mapLimit(enabled, DETAIL_CONCURRENCY, async (c) => {
      const cached = this.details.get(c.id);
      if (cached && this.now() - cached.at < DETAIL_CACHE_TTL_MS)
        return { c, detail: cached.detail };
      try {
        const detail = await accountable.getLoanDetail(c.chainId, c.strategy);
        if (detail) this.details.set(c.id, { detail, at: this.now() });
        return { c, detail };
      } catch (e) {
        if (cached) return { c, detail: cached.detail };
        this.reject(c.id, `Accountable detail unavailable: ${(e as Error).message}`);
        return { c, detail: undefined };
      }
    });

    const byChain = new Map<ChainId, VerifyCandidate[]>();
    for (const { c, detail } of withDetail) {
      if (detail === undefined) continue;
      if (detail === null) {
        this.reject(c.id, "Accountable detail returned 404");
        continue;
      }
      if (
        detail.loan.chain_id !== c.chainId ||
        detail.loan.loan_address.toLowerCase() !== c.strategy.toLowerCase()
      ) {
        this.reject(c.id, "Accountable detail does not match the requested strategy");
        continue;
      }
      if (
        detail.loan.visible === false ||
        detail.loan.loan_implementation !== "COLLATERAL_FIXED_TERM"
      ) {
        this.reject(c.id, "Accountable detail marks the vault hidden or of another type");
        continue;
      }
      const claimed = claimedAddressesOf(detail);
      if (!claimed) {
        this.reject(c.id, "Accountable detail is missing vault/escrow/token addresses");
        continue;
      }
      const list = byChain.get(c.chainId) ?? [];
      list.push({ ...c, detail, claimed });
      byChain.set(c.chainId, list);
    }

    const byId = new Map<VaultId, VerifiedVault>();
    await Promise.all(
      [...byChain.entries()].map(async ([chainId, candidates]) => {
        try {
          const res = await verifyChain(clients, chainId, candidates, environment);
          for (const v of res.verified) byId.set(v.id, v);
          for (const r of res.rejected) this.reject(r.id, r.reason);
        } catch (e) {
          // RPC down for this chain: keep previously verified entries (addresses are immutable).
          logger.warn(`On-chain verification failed for chain ${chainId}`, {
            error: (e as Error).message,
          });
          for (const c of candidates) {
            const prev = this.state?.byId.get(c.id);
            if (prev) byId.set(c.id, prev);
            else this.reject(c.id, `verification RPC failed: ${(e as Error).message}`);
          }
        }
      }),
    );

    // Keep the Accountable sort order (TVL desc).
    const ordered = new Map<VaultId, VerifiedVault>();
    for (const c of kept) {
      const v = byId.get(c.id);
      if (v) ordered.set(c.id, v);
    }
    const state: State = { byId: ordered, fetchedAt: this.now() };
    this.state = state;
    return state;
  }

  private reject(id: VaultId, reason: string): void {
    this.opts.logger.warn(`Vault ${id} excluded: ${reason}`);
    safeHook(this.opts.hooks, "onVaultRejected", { id, reason });
  }
}

function raceAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}
