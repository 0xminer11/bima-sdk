import type { Environment } from "./chains.js";

export const ACCOUNTABLE_BASE_URLS: Readonly<Record<Environment, string>> = {
  mainnet: "https://yield.accountable.capital/api",
  testnet: "https://yield-staging.accountable.capital/api",
};

export const DEFAULT_REGISTRY_TTL_MS = 600_000;
/** Strategy → vault/escrow/token addresses never change, so details can be cached long. */
export const DETAIL_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_MAX_TERM_DAYS = 31;
export const DEFAULT_ACCOUNTABLE_TIMEOUT_MS = 10_000;
export const DETAIL_CONCURRENCY = 6;
export const RPC_CONCURRENCY = 8;

/** Plans expire this many seconds after the block they were built at. */
export const PLAN_TTL_SECONDS = 120;
/** Smallest raw amount the vault accepts for requestRedeem / redeem. */
export const MIN_AMOUNT = 10_000n;
/** Fixed 50% LTV product term. Not on-chain, not from Accountable. */
export const LTV_BPS = 5000 as const;

export const GAS_FALLBACK = {
  approve: 60_000n,
  deposit: 200_000n,
  claim: 250_000n,
  repay: 180_000n,
  requestRedeem: 250_000n,
  redeem: 200_000n,
} as const;

/** Mainnet company names (trimmed, lowercased) that identify Bima vaults on Accountable. */
export const BIMA_COMPANY_NAMES: readonly string[] = ["bima", "bima labs"];

/** Value accepted in `rpc` to opt into viem's public RPC (development only; logs a warning). */
export const PUBLIC_RPC = "public";
