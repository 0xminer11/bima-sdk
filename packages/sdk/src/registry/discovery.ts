import { type Address, getAddress, isAddress, zeroAddress } from "viem";
import type { LoanDetail, LoanListItem } from "../accountable/schemas.js";
import { type ChainId, CHAINS, type Environment, isChainId } from "../config/chains.js";
import { BIMA_COMPANY_NAMES } from "../config/defaults.js";
import type { VaultId } from "../types.js";

export const SECONDS_PER_DAY = 86_400;

export function vaultIdOf(chainId: ChainId, strategy: Address): VaultId {
  return `${chainId}:${strategy.toLowerCase()}` as VaultId;
}

/** `round(duration / 86400)`; `undefined` when Accountable has no duration. */
export function termDaysOf(duration: number | null | undefined): number | undefined {
  if (duration === null || duration === undefined || !Number.isFinite(duration)) return undefined;
  return Math.round(duration / SECONDS_PER_DAY);
}

export type DropReason =
  | "placeholder"
  | "wrong-implementation"
  | "permissioned"
  | "not-bima"
  | "unknown-chain"
  | "wrong-environment"
  | "long-term"
  | "duplicate";

export interface ListCandidate {
  chainId: ChainId;
  strategy: Address;
  id: VaultId;
  row: LoanListItem;
  termDays: number | undefined;
}

export interface FilterResult {
  kept: ListCandidate[];
  dropped: { row: LoanListItem; reason: DropReason }[];
}

/**
 * Applies every §A4 list rule: placeholder removal, implementation/permission re-check,
 * mainnet company filter, chain/environment check, de-duplication and the term filter.
 */
export function filterListRows(
  rows: readonly LoanListItem[],
  environment: Environment,
  maxTermDays: number,
): FilterResult {
  const kept: ListCandidate[] = [];
  const dropped: FilterResult["dropped"] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const addr = (row.loan_address ?? "").trim();
    if (
      row.id <= 0 ||
      !addr ||
      !isAddress(addr, { strict: false }) ||
      getAddress(addr) === zeroAddress ||
      row.visible === false
    ) {
      dropped.push({ row, reason: "placeholder" });
      continue;
    }
    if (row.loan_implementation !== "COLLATERAL_FIXED_TERM") {
      dropped.push({ row, reason: "wrong-implementation" });
      continue;
    }
    if (row.permissionLevel !== 0) {
      dropped.push({ row, reason: "permissioned" });
      continue;
    }
    if (
      environment === "mainnet" &&
      !BIMA_COMPANY_NAMES.includes((row.company_name ?? "").trim().toLowerCase())
    ) {
      dropped.push({ row, reason: "not-bima" });
      continue;
    }
    if (!isChainId(row.chain_id)) {
      dropped.push({ row, reason: "unknown-chain" });
      continue;
    }
    if (CHAINS[row.chain_id].environment !== environment) {
      dropped.push({ row, reason: "wrong-environment" });
      continue;
    }
    const strategy = getAddress(addr);
    const id = vaultIdOf(row.chain_id, strategy);
    if (seen.has(id)) {
      dropped.push({ row, reason: "duplicate" });
      continue;
    }
    seen.add(id);
    const termDays = termDaysOf(row.duration);
    if (termDays !== undefined && termDays > maxTermDays) {
      dropped.push({ row, reason: "long-term" });
      continue;
    }
    kept.push({ chainId: row.chain_id, strategy, id, row, termDays });
  }
  return { kept, dropped };
}

/** Addresses Accountable claims for a strategy. Untrusted until verified on-chain (§D2). */
export interface ClaimedAddresses {
  vault: Address;
  escrow: Address;
  collateral: Address;
  loanToken: Address;
}

/** §A4.2 address mapping. Returns `null` when any address is missing or malformed. */
export function claimedAddressesOf(detail: LoanDetail): ClaimedAddresses | null {
  const pick = (v: string | undefined | null): Address | null =>
    v && isAddress(v, { strict: false }) && getAddress(v) !== zeroAddress ? getAddress(v) : null;
  const vault = pick(detail.on_chain_loan.vault.share);
  const escrow = pick(detail.loan.escrow_address);
  const collateral = pick(detail.on_chain_loan.vault.asset);
  const loanToken = pick(detail.on_chain_loan.loan_token.address);
  if (!vault || !escrow || !collateral || !loanToken) return null;
  return { vault, escrow, collateral, loanToken };
}
