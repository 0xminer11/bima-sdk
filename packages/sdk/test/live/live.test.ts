/**
 * Live checks (opt-in): `BIMA_LIVE=1 pnpm test:live`. Run nightly in CI.
 *
 * - Accountable's list/detail responses still parse with our schemas
 * - discovery works on both environments and every listed vault verifies on-chain
 * - the four filters match statuses recomputed from direct contract reads at the same block
 */
import { createPublicClient, http, parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { loanDetailSchema, loanListItemSchema } from "../../src/accountable/schemas.js";
import { createBimaVaults } from "../../src/client.js";
import {
  CHAINS,
  type ChainId,
  chainsForEnvironment,
  type Environment,
} from "../../src/config/chains.js";
import { ACCOUNTABLE_BASE_URLS } from "../../src/config/defaults.js";
import { LIST_QUERY } from "../../src/accountable/client.js";
import { silentLogger } from "../../src/observability/logger.js";
import type { VaultSummary } from "../../src/types.js";

const LIVE = process.env.BIMA_LIVE === "1";
const rpcFor = (id: ChainId) => process.env[`RPC_${id}`] ?? "public";

function client(env: Environment, maxTermDays?: number, rejected: unknown[] = []) {
  return createBimaVaults({
    environment: env,
    rpc: Object.fromEntries(chainsForEnvironment(env).map((id) => [id, rpcFor(id)])) as never,
    logger: silentLogger,
    hooks: { onVaultRejected: (e) => rejected.push(e) },
    ...(maxTermDays ? { maxTermDays } : {}),
  });
}

const strategyAbi = parseAbi([
  "function loanState() view returns (uint8)",
  "function loan() view returns ((uint256 minDeposit, uint256 minRedeem, uint256 maxCapacity, uint256 minCapacity, uint256 reserveThreshold, uint256 outstandingPrincipal, uint256 outstandingInterest, uint256 drawableFunds, uint256 interestRate, uint256 lateInterestPenalty, uint256 claimableInterest, uint256 interestInterval, uint256 startTime, uint256 termsSetTime, uint256 termsUpdateTime, uint256 duration, uint256 depositPeriod, uint256 acceptGracePeriod, uint256 withdrawalPeriod, uint256 lateInterestGracePeriod))",
]);
const escrowAbi = parseAbi([
  "function funded() view returns (bool)",
  "function isClaimAllowed() view returns (bool)",
]);

/** Independent re-derivation of §E1 from direct reads (no SDK code involved). */
async function expectedStatus(v: VaultSummary): Promise<string> {
  const rpc = rpcFor(v.chainId);
  const pc = createPublicClient({
    chain: CHAINS[v.chainId].viemChain,
    transport: http(rpc === "public" ? undefined : rpc),
  });
  const blockNumber = v.asOf.blockNumber;
  const now = v.asOf.blockTimestamp;
  const state = await pc.readContract({
    address: v.contracts.strategy,
    abi: strategyAbi,
    functionName: "loanState",
    blockNumber,
  });
  const loan = await pc.readContract({
    address: v.contracts.strategy,
    abi: strategyAbi,
    functionName: "loan",
    blockNumber,
  });
  const funded = await pc.readContract({
    address: v.contracts.escrow,
    abi: escrowAbi,
    functionName: "funded",
    blockNumber,
  });
  const claimAllowed = await pc
    .readContract({
      address: v.contracts.escrow,
      abi: escrowAbi,
      functionName: "isClaimAllowed",
      blockNumber,
    })
    .catch(() => false);
  const closes = Number(loan.termsSetTime + loan.depositPeriod);
  const acceptBy = closes + Number(loan.acceptGracePeriod);
  const matures = loan.startTime > 0n ? Number(loan.startTime + loan.duration) : undefined;
  if (state === 0) return "upcoming";
  if (state === 1)
    return now <= closes
      ? "deposit-open"
      : now <= acceptBy
        ? "awaiting-acceptance"
        : "acceptance-expired";
  if (state === 2 || state === 3) {
    if (!funded) return "awaiting-funding";
    if (matures !== undefined && now >= matures) return "matured";
    return claimAllowed ? "claim-open" : "awaiting-funding";
  }
  if (state === 4 || state === 5 || state === 7) return "redeem-open";
  return "defaulted";
}

describe.skipIf(!LIVE)("live: Accountable shapes", () => {
  for (const env of ["mainnet", "testnet"] as const) {
    it(`${env}: list and details parse`, async () => {
      const list = (await (
        await fetch(`${ACCOUNTABLE_BASE_URLS[env]}/loan?${LIST_QUERY}`)
      ).json()) as Record<string, unknown[]>;
      const rows = ["items", "featured_items", "pre_deposit_items", "private_items"].flatMap(
        (k) => list[k] ?? [],
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect(loanListItemSchema.safeParse(r).success).toBe(true);
      const real = rows
        .map((r) => loanListItemSchema.parse(r))
        .filter((r) => r.id > 0 && r.visible)
        .slice(0, 8);
      for (const r of real) {
        const d = await (
          await fetch(`${ACCOUNTABLE_BASE_URLS[env]}/loan/${r.chain_id}/${r.loan_address}`)
        ).json();
        const p = loanDetailSchema.safeParse(d);
        expect(
          p.success,
          `${r.chain_id}:${r.loan_address} ${JSON.stringify(p.error?.issues?.slice(0, 2))}`,
        ).toBe(true);
      }
    });
  }
});

describe.skipIf(!LIVE)("live: discovery + verification", () => {
  it("mainnet: ~15 30-day vaults by default, all verified; more with maxTermDays 400", async () => {
    const rejected: unknown[] = [];
    const vaults = await client("mainnet", undefined, rejected).vaults.list();
    expect(rejected).toEqual([]);
    expect(vaults.length).toBeGreaterThanOrEqual(10);
    expect(vaults.every((v) => v.terms.termDays <= 31)).toBe(true);
    expect(new Set(vaults.map((v) => v.chainId))).toEqual(new Set([1, 8453, 56, 143]));
    const all = await client("mainnet", 400).vaults.list();
    expect(all.length).toBeGreaterThan(vaults.length);
  });

  it("testnet: every Monad testnet vault verifies", async () => {
    const rejected: unknown[] = [];
    const vaults = await client("testnet", undefined, rejected).vaults.list();
    expect(rejected).toEqual([]);
    expect(vaults.length).toBeGreaterThan(0);
    expect(vaults.every((v) => v.chainId === 10143)).toBe(true);
  });

  for (const env of ["mainnet", "testnet"] as const) {
    it(`${env}: statuses (and so the four filters) match direct contract reads`, async () => {
      const c = client(env);
      const vaults = await c.vaults.list();
      for (const v of vaults) expect(v.status, v.name).toBe(await expectedStatus(v));
      const byFilter = {
        "deposit-open": vaults.filter((v) => v.can.deposit).map((v) => v.id),
        "loan-not-accepted": vaults
          .filter((v) => ["awaiting-acceptance", "acceptance-expired"].includes(v.status))
          .map((v) => v.id),
        "claim-open": vaults.filter((v) => v.can.claim).map((v) => v.id),
        "redeem-open": vaults.filter((v) => v.status === "redeem-open").map((v) => v.id),
      };
      for (const [f, ids] of Object.entries(byFilter)) {
        const got = (await c.vaults.list({ filter: [f as never] })).map((v) => v.id);
        expect(got.sort(), f).toEqual(ids.sort());
      }
    });
  }

  it("documented test vectors still bind on-chain", async () => {
    const bnb = await client("mainnet").vaults.get(
      "56:0x80163a9EE622B34Dcb038448735b5eCe7CCF5510",
      {
        account: "0x965293e5e161c65973cb5b0944baaa7fe6c47d23",
      },
    );
    expect(bnb.contracts.vault).toBe("0xe1f7c0B46c02374eF9A77E40a6cEC31ca5A15313");
    expect(bnb.collateral.decimals).toBe(18);
    expect(bnb.loanToken.decimals).toBe(18); // USDC on BNB Chain has 18 decimals
    expect(bnb.user!.walletShares + bnb.user!.lockedShares).toBeGreaterThanOrEqual(0n);
    const t = await client("testnet").vaults.get(
      "10143:0x1bccAA72c889519F4F5BE307c90CD0BDb4fef651",
    );
    expect(t.contracts.vault).toBe("0x342E7618891Ef0D7C8485d9Deed3359F1E8F3C66");
    expect(t.contracts.escrow).toBe("0x0f4556727AbB0d63Afd56F65BE03FA7DD07899Ed");
  });
});
