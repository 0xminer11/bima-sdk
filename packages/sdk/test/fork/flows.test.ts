/**
 * Anvil fork tests: real contracts, real Accountable discovery, impersonated accounts.
 * Run with `pnpm test:fork` (needs `anvil` on PATH; set RPC_<chainId> for reliable forks).
 *
 * Target vaults are discovered dynamically by status, because vault states change over time.
 * A scenario with no eligible vault/account at the fork block is skipped with the reason.
 */
import { type Address, erc20Abi as viemErc20, getAddress } from "viem";
import { describe, expect, it } from "vitest";
import { createBimaVaults } from "../../src/client.js";
import { CHAINS, type ChainId } from "../../src/config/chains.js";
import { appendFileSync } from "node:fs";
import { type Logger, silentLogger } from "../../src/observability/logger.js";
import type { BimaVaultsClient, VaultSummary } from "../../src/types.js";
import { formatAmount } from "../../src/units/index.js";
import { executePlan } from "../../src/viem/index.js";
import { anvilAvailable, type Fork, lendersOf, startFork } from "./anvil.js";

const enabled = anvilAvailable();
const FRESH_USER = getAddress("0x00000000000000000000000000000000b1a5ed01");

/** Set BIMA_FORK_DEBUG=/path/to/file to log SDK warnings (vault exclusions etc.) during fork runs. */
const debugFile = process.env.BIMA_FORK_DEBUG;
const logger: Logger = debugFile
  ? {
      ...silentLogger,
      warn: (m) => appendFileSync(debugFile, `WARN ${m}\n`),
      error: (m) => appendFileSync(debugFile, `ERROR ${m}\n`),
    }
  : silentLogger;

function sdkFor(fork: Fork): BimaVaultsClient {
  return createBimaVaults({
    environment: CHAINS[fork.chainId].environment,
    rpc: { [fork.chainId]: fork.url } as Partial<Record<ChainId, string>>,
    logger,
  });
}

const balanceOf = (fork: Fork, token: Address, who: Address) =>
  fork.publicClient.readContract({
    address: token,
    abi: viemErc20,
    functionName: "balanceOf",
    args: [who],
  });

async function depositFlow(fork: Fork, skip: (reason: string) => void) {
  const client = sdkFor(fork);
  const vaults = await client.vaults.list({ filter: ["deposit-open"] });
  if (vaults.length === 0)
    return skip(`no deposit-open vault on chain ${fork.chainId} at the fork block`);
  const v = vaults[0]!;
  const min = v.terms.minDeposit > 0n ? v.terms.minDeposit : 1n;
  const amount = v.capacity.remaining >= min * 2n ? min * 2n : min;
  await fork.deal(v.collateral.address, FRESH_USER, amount);
  await fork.impersonate(FRESH_USER);

  const plan = await client.tx.deposit({
    vaultId: v.id,
    account: FRESH_USER,
    amount: formatAmount(amount, v.collateral.decimals),
  });
  expect(plan.steps.map((s) => s.kind)).toEqual(["approve", "deposit"]);
  expect(plan.preview.sharesOut).toBeGreaterThan(0n);
  const sim = await client.tx.simulate(plan);
  expect(["success", "incomplete"]).toContain(sim.status);

  const collBefore = await balanceOf(fork, v.collateral.address, FRESH_USER);
  const sharesBefore = await balanceOf(fork, v.contracts.vault, FRESH_USER);
  const steps: number[] = [];
  const res = await executePlan({
    client,
    walletClient: fork.wallet(FRESH_USER),
    plan,
    mode: "sequential",
    confirmations: 1,
    onStep: (i) => steps.push(i),
  });
  expect(res.hashes).toHaveLength(2);
  expect(steps).toEqual([0, 1]);
  expect(await balanceOf(fork, v.collateral.address, FRESH_USER)).toBe(collBefore - amount);
  expect(await balanceOf(fork, v.contracts.vault, FRESH_USER)).toBe(
    sharesBefore + plan.preview.sharesOut!,
  );
  expect(res.result.sharesOut).toBe(plan.preview.sharesOut);

  const after = await client.vaults.get(v.id, { account: FRESH_USER });
  expect(after.user!.walletShares).toBe(sharesBefore + plan.preview.sharesOut!);
  // A second deposit plan needs no approval only if allowance remains; exact approvals leave none.
  const again = await client.tx
    .deposit({
      vaultId: v.id,
      account: FRESH_USER,
      amount: formatAmount(min, v.collateral.decimals),
    })
    .catch((e) => e);
  expect(again.code ?? again.steps?.[0]?.kind).toMatch(/INSUFFICIENT_BALANCE|approve/);
}

/** Finds a (vault, account) pair on the fork matching `pick`, using Accountable's lender list. */
async function findPosition(
  client: BimaVaultsClient,
  fork: Fork,
  vaultFilter: (v: VaultSummary) => boolean,
  pick: (v: VaultSummary) => boolean,
): Promise<{ vault: VaultSummary; account: Address } | undefined> {
  const vaults = (await client.vaults.list()).filter(vaultFilter);
  for (const v of vaults) {
    const lenders = await lendersOf(
      CHAINS[fork.chainId].environment,
      fork.chainId,
      v.contracts.strategy,
    );
    for (const l of lenders) {
      const s = await client.vaults.get(v.id, { account: getAddress(l) });
      if (pick(s)) return { vault: s, account: getAddress(l) };
    }
  }
  return undefined;
}

describe.skipIf(!enabled)("fork: mainnet deposits", () => {
  for (const chainId of [56, 1, 8453, 143] as const) {
    it(`deposit into a deposit-open vault on ${CHAINS[chainId].name} (${chainId})`, async (ctx) => {
      const fork = await startFork(chainId);
      try {
        await depositFlow(fork, (r) => ctx.skip(r));
      } finally {
        await fork.stop();
      }
    });
  }
});

/**
 * Each test gets a fresh fork: public RPCs (Monad testnet, BNB) only serve recent state, so
 * storage the fork hasn't cached yet reads as zero once the fork block ages out.
 */
async function withFork(
  chainId: ChainId,
  fn: (fork: Fork, client: BimaVaultsClient) => Promise<void>,
) {
  const fork = await startFork(chainId);
  try {
    await fn(fork, sdkFor(fork));
  } finally {
    await fork.stop();
  }
}

describe.skipIf(!enabled)("fork: Monad testnet flows", () => {
  it("deposit into a TermsSet vault", async (ctx) => {
    await withFork(10143, (fork) => depositFlow(fork, (r) => ctx.skip(r)));
  });

  it("claim on an ongoing, funded vault (impersonated depositor)", async (ctx) => {
    await withFork(10143, async (fork, client) => {
      const found = await findPosition(
        client,
        fork,
        (v) => v.can.claim,
        (v) => (v.user?.claimable ?? 0n) > 0n,
      );
      if (!found)
        return ctx.skip("no depositor with pending > 0 in a claim-open vault at the fork block");
      const { vault: v, account } = found;
      await fork.impersonate(account);
      const plan = await client.tx.claim({ vaultId: v.id, account });
      expect(plan.warnings).toContain("CLAIM_LOCKS_ALL_SHARES");
      const loanBefore = await balanceOf(fork, v.loanToken.address, account);
      const res = await executePlan({
        client,
        walletClient: fork.wallet(account),
        plan,
        mode: "sequential",
        confirmations: 1,
      });
      expect(await balanceOf(fork, v.loanToken.address, account)).toBe(
        loanBefore + plan.preview.loanOut!,
      );
      expect(res.result.loanOut).toBe(plan.preview.loanOut);
      const after = await client.vaults.get(v.id, { account });
      expect(after.user!.walletShares).toBe(0n);
      expect(after.user!.lockedShares).toBe(v.user!.lockedShares + v.user!.walletShares);
      expect(after.user!.owed).toBe(v.user!.owed + plan.preview.loanOut!);
    });
  });

  it("claim builder reads real escrows: NOTHING_TO_CLAIM for an account that already claimed", async (ctx) => {
    await withFork(10143, async (fork, client) => {
      const found = await findPosition(
        client,
        fork,
        (v) => v.can.claim,
        (v) => (v.user?.owed ?? 0n) > 0n && v.user!.claimable === 0n,
      );
      if (!found) return ctx.skip("no fully-claimed borrower in a claim-open vault");
      await expect(
        client.tx.claim({ vaultId: found.vault.id, account: found.account }),
      ).rejects.toMatchObject({
        code: "NOTHING_TO_CLAIM",
      });
    });
  });

  it("matured vault: repay-only plan (REDEEM_NOT_OPEN_YET) returns locked shares", async (ctx) => {
    await withFork(10143, async (fork, client) => {
      const found = await findPosition(
        client,
        fork,
        (v) => v.can.repay && !v.can.redeem,
        (v) => (v.user?.owed ?? 0n) > 0n,
      );
      if (!found) return ctx.skip("no borrower with debt in a matured vault");
      const { vault: v, account } = found;
      await fork.deal(v.loanToken.address, account, v.user!.owed);
      await fork.impersonate(account);
      const plan = await client.tx.redeem({ vaultId: v.id, account });
      expect(plan.warnings).toContain("REDEEM_NOT_OPEN_YET");
      expect(plan.steps.map((s) => s.kind).filter((k) => k !== "approve")).toEqual(["repay"]);
      const res = await executePlan({
        client,
        walletClient: fork.wallet(account),
        plan,
        mode: "sequential",
        confirmations: 1,
      });
      const after = await client.vaults.get(v.id, { account });
      expect(after.user!.owed).toBe(0n);
      expect(after.user!.lockedShares).toBe(0n);
      expect(after.user!.walletShares).toBe(v.user!.walletShares + plan.preview.sharesReturned!);
      expect(res.result.sharesReturned).toBe(plan.preview.sharesReturned);
      expect(await balanceOf(fork, v.loanToken.address, account)).toBe(0n);
    });
  });

  it("full redeem on a redeem-open (Repaid) vault", async (ctx) => {
    await withFork(10143, async (fork, client) => {
      const found = await findPosition(
        client,
        fork,
        (v) => v.status === "redeem-open",
        (v) => (v.user?.walletShares ?? 0n) > 0n || ((v.user?.owed ?? 0n) > 0n && v.can.repay),
      );
      if (!found) return ctx.skip("no holder with shares in a redeem-open vault");
      const { vault: v, account } = found;
      if (v.user!.owed > 0n) await fork.deal(v.loanToken.address, account, v.user!.owed);
      await fork.impersonate(account);
      const plan = await client.tx.redeem({ vaultId: v.id, account });
      expect(plan.steps.at(-1)!.kind).toBe("redeem");
      const collBefore = await balanceOf(fork, v.collateral.address, account);
      const res = await executePlan({
        client,
        walletClient: fork.wallet(account),
        plan,
        mode: "sequential",
        confirmations: 1,
      });
      expect(await balanceOf(fork, v.collateral.address, account)).toBe(
        collBefore + plan.preview.collateralOut!,
      );
      expect(res.result.collateralOut).toBe(plan.preview.collateralOut);
      const after = await client.vaults.get(v.id, { account });
      expect(after.user!.walletShares).toBe(0n);
      expect(after.user!.owed).toBe(0n);
    });
  });
});
