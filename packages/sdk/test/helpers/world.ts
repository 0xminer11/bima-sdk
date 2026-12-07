import { type Abi, type Address, getAddress } from "viem";
import { erc20Abi, escrowAbi, strategyAbi, vaultAbi } from "../../src/abis/index.js";
import { createBimaVaults } from "../../src/client.js";
import { silentLogger } from "../../src/observability/logger.js";
import type { BimaVaultsConfig } from "../../src/config/validation.js";
import { FakeChain } from "./fakeChain.js";
import { json } from "./fixtures.js";

export const A = {
  strategy: getAddress("0x1000000000000000000000000000000000000001"),
  vault: getAddress("0x2000000000000000000000000000000000000002"),
  escrow: getAddress("0x3000000000000000000000000000000000000003"),
  collateral: getAddress("0x4000000000000000000000000000000000000004"),
  loanToken: getAddress("0x5000000000000000000000000000000000000005"),
  user: getAddress("0x6000000000000000000000000000000000000006"),
  other: getAddress("0x7000000000000000000000000000000000000007"),
} as const;

export const E18 = 10n ** 18n;
export const DAY = 86_400;

export interface WorldState {
  loanState: number;
  loan: {
    minDeposit: bigint;
    minRedeem: bigint;
    maxCapacity: bigint;
    minCapacity: bigint;
    reserveThreshold: bigint;
    outstandingPrincipal: bigint;
    outstandingInterest: bigint;
    drawableFunds: bigint;
    interestRate: bigint;
    lateInterestPenalty: bigint;
    claimableInterest: bigint;
    interestInterval: bigint;
    startTime: bigint;
    termsSetTime: bigint;
    termsUpdateTime: bigint;
    duration: bigint;
    depositPeriod: bigint;
    acceptGracePeriod: bigint;
    withdrawalPeriod: bigint;
    lateInterestGracePeriod: bigint;
  };
  funded: boolean;
  isClaimAllowed: boolean | "revert";
  repaidAt: bigint;
  reclaimGracePeriod: bigint;
  // per-user (single user world)
  walletShares: bigint;
  lockedShares: bigint;
  maxRedeem: bigint;
  pending: bigint;
  owed: bigint;
  repaid: boolean;
  collateralBalance: bigint;
  loanTokenBalance: bigint;
  collateralAllowance: bigint;
  shareAllowance: bigint;
  loanTokenAllowance: bigint;
  maxDeposit: bigint;
  decimals: { collateral: number; loanToken: number; share: number };
}

export function defaultState(now: number): WorldState {
  return {
    loanState: 1,
    loan: {
      minDeposit: E18 / 100n,
      minRedeem: E18 / 100n,
      maxCapacity: 1000n * E18,
      minCapacity: 1n * E18,
      reserveThreshold: 0n,
      outstandingPrincipal: 0n,
      outstandingInterest: 0n,
      drawableFunds: 0n,
      interestRate: 0n,
      lateInterestPenalty: 0n,
      claimableInterest: 0n,
      interestInterval: BigInt(30 * DAY),
      startTime: 0n,
      termsSetTime: BigInt(now - DAY),
      termsUpdateTime: 0n,
      duration: BigInt(30 * DAY),
      depositPeriod: BigInt(10 * DAY),
      acceptGracePeriod: BigInt(2 * DAY),
      withdrawalPeriod: 0n,
      lateInterestGracePeriod: BigInt(2 * DAY),
    },
    funded: false,
    isClaimAllowed: false,
    repaidAt: 0n,
    reclaimGracePeriod: BigInt(30 * DAY),
    walletShares: 0n,
    lockedShares: 0n,
    maxRedeem: 0n,
    pending: 0n,
    owed: 0n,
    repaid: false,
    collateralBalance: 10n * E18,
    loanTokenBalance: 0n,
    collateralAllowance: 0n,
    shareAllowance: 0n,
    loanTokenAllowance: 0n,
    maxDeposit: 1000n * E18,
    decimals: { collateral: 18, loanToken: 18, share: 18 },
  };
}

const forUser =
  <T>(v: T, zero: T) =>
  (args: readonly unknown[]) =>
    String(args[0]).toLowerCase() === A.user.toLowerCase() ? v : zero;

export interface World {
  chain: FakeChain;
  state: WorldState;
  fetchCalls: string[];
  listRow: Record<string, unknown>;
  detail: Record<string, unknown>;
  client: ReturnType<typeof createBimaVaults>;
  /** Re-wires contract handlers after mutating `state`. */
  sync(): void;
  flags: { accountableDown: boolean; detail404: boolean; overviewDown: boolean };
  vaultId: `10143:${string}`;
}

export function makeWorld(
  mutate?: (s: WorldState) => void,
  cfg: Partial<BimaVaultsConfig> = {},
): World {
  const chain = new FakeChain();
  const state = defaultState(chain.timestamp);
  mutate?.(state);
  const fetchCalls: string[] = [];

  const sync = () => {
    const s = state;
    chain.reverts.clear();
    chain.register(A.strategy, strategyAbi as unknown as Abi, {
      loanState: () => s.loanState,
      loan: () => s.loan,
      vault: () => A.vault,
      escrow: () => A.escrow,
    });
    chain.register(A.escrow, escrowAbi as unknown as Abi, {
      funded: () => s.funded,
      isClaimAllowed: () => s.isClaimAllowed,
      repaidAt: () => s.repaidAt,
      reclaimGracePeriod: () => s.reclaimGracePeriod,
      strategy: () => A.strategy,
      share: () => A.vault,
      pending: (a: readonly unknown[]) => forUser(s.pending, 0n)(a),
      sharesHeld: (a: readonly unknown[]) => forUser(s.lockedShares, 0n)(a),
      loanClaimed: (a: readonly unknown[]) => forUser(s.owed, 0n)(a),
      repaid: (a: readonly unknown[]) => forUser(s.repaid, false)(a),
      entitled: () => 0n,
      claim: () => s.pending,
      repay: () => 0n,
    });
    if (s.isClaimAllowed === "revert") chain.revert(A.escrow, "isClaimAllowed");
    chain.register(A.vault, vaultAbi as unknown as Abi, {
      asset: () => A.collateral,
      decimals: () => s.decimals.share,
      balanceOf: (a: readonly unknown[]) => forUser(s.walletShares, 0n)(a),
      allowance: (a: readonly unknown[]) => forUser(s.shareAllowance, 0n)(a),
      maxDeposit: (a: readonly unknown[]) => forUser(s.maxDeposit, 0n)(a),
      maxRedeem: (a: readonly unknown[]) => forUser(s.maxRedeem, 0n)(a),
      previewDeposit: (a: readonly unknown[]) => a[0] as bigint,
      convertToAssets: (a: readonly unknown[]) => a[0] as bigint,
      deposit: (a: readonly unknown[]) => a[0] as bigint,
      requestRedeem: () => 1n,
      redeem: (a: readonly unknown[]) => a[0] as bigint,
      approve: () => true,
    });
    chain.register(A.collateral, erc20Abi as unknown as Abi, {
      decimals: () => s.decimals.collateral,
      symbol: () => "bmBTC",
      balanceOf: (a: readonly unknown[]) => forUser(s.collateralBalance, 0n)(a),
      allowance: (a: readonly unknown[]) => forUser(s.collateralAllowance, 0n)(a),
      approve: () => true,
    });
    chain.register(A.loanToken, erc20Abi as unknown as Abi, {
      decimals: () => s.decimals.loanToken,
      symbol: () => "bmUSDC",
      balanceOf: (a: readonly unknown[]) => forUser(s.loanTokenBalance, 0n)(a),
      allowance: (a: readonly unknown[]) => forUser(s.loanTokenAllowance, 0n)(a),
      approve: () => true,
    });
  };
  sync();

  const listRow: Record<string, unknown> = {
    id: 42,
    chain_id: 10143,
    loan_address: A.strategy,
    loan_name: "Test Vault",
    company_name: "Bima",
    company_logo: null,
    loan_state: 1,
    permissionLevel: 0,
    loan_implementation: "COLLATERAL_FIXED_TERM",
    visible: true,
    asset_symbol: "bmBTC",
    asset_decimals: 18,
    asset_address: A.collateral,
    loan_token_symbol: "bmUSDC",
    loan_token_decimals: 18,
    loan_token_address: A.loanToken,
    tvl: 0,
    tvl_in_usd: 123.45,
    capacity: 0,
    debt_usd: 0,
    effective_ltv: null,
    max_ltv: null,
    can_deposit: true,
    is_paused: false,
    deposit_closes_at: null,
    matures_at: null,
    duration: 30 * DAY,
  };
  const detail: Record<string, unknown> = {
    loan: {
      id: 42,
      chain_id: 10143,
      loan_address: A.strategy,
      escrow_address: A.escrow.toLowerCase(),
      company_name: "Bima",
      display_name: null,
      loan_implementation: "COLLATERAL_FIXED_TERM",
      visible: true,
    },
    loan_computed: { tvl: 0, tvl_in_usd: 123.45, lenders_addresses: [], can_deposit: true },
    on_chain_loan: {
      loan: {
        loanState: 1,
        loan: {
          depositPeriod: 1,
          duration: 1,
          maxCapacity: 1,
          minDeposit: 1,
          startTime: 0,
          termsSetTime: 0,
        },
      },
      loan_token: { address: A.loanToken, decimals: 18, symbol: "bmUSDC" },
      vault: {
        asset: A.collateral,
        name: "Test Vault",
        share: A.vault,
        symbol: "TV",
        totalSupply: 0,
      },
      vault_asset: { decimals: 18, symbol: "bmBTC" },
    },
  };

  const flags = { accountableDown: false, detail404: false, overviewDown: false };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    fetchCalls.push(url);
    if (flags.accountableDown) throw new TypeError("fetch failed");
    if (url.includes("/loan?")) {
      return json({
        items: [listRow],
        featured_items: [],
        pre_deposit_items: [],
        private_items: [],
      });
    }
    if (url.includes(`/loan/10143/`)) {
      return flags.detail404 ? new Response("", { status: 404 }) : json(detail);
    }
    if (url.includes("/overview")) {
      if (flags.overviewDown) return new Response("", { status: 500 });
      return json({ total_invested: "1", total_invested_in_usd: 99.5 });
    }
    return new Response("nope", { status: 404 });
  }) as typeof fetch;

  const client = createBimaVaults({
    environment: "testnet",
    rpc: {},
    publicClients: { 10143: chain.client() },
    accountable: { fetch: fetchImpl, timeoutMs: 200 },
    logger: silentLogger,
    ...cfg,
  });
  return {
    chain,
    state,
    fetchCalls,
    listRow,
    detail,
    client,
    sync,
    flags,
    vaultId: `10143:${A.strategy.toLowerCase()}`,
  };
}

export type { Address };
