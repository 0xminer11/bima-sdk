import type { UserPosition, VaultSummary } from "../types.js";

/** Raw per-user reads (§E2), all from the same block as the vault reads. */
export interface UserReads {
  walletShares: bigint;
  lockedShares: bigint;
  redeemableShares: bigint;
  claimable: bigint;
  owed: bigint;
  collateralBalance: bigint;
  repaidFlag: boolean;
}

/**
 * `loanStatus`, checked in order:
 *  1. owed > 0 && walletShares > 0 → partial (repay returns shares pro-rata, and shares
 *     can't be transferred during the loan, so wallet shares alongside debt mean a partial repay)
 *  2. owed > 0 → outstanding
 *  3. repaidFlag → repaid
 *  4. none
 */
export function loanStatusOf(r: Pick<UserReads, "owed" | "walletShares" | "repaidFlag">) {
  if (r.owed > 0n && r.walletShares > 0n) return "partial" as const;
  if (r.owed > 0n) return "outstanding" as const;
  if (r.repaidFlag) return "repaid" as const;
  return "none" as const;
}

export function derivePosition(
  r: UserReads,
  can: VaultSummary["can"],
  valueUsd: number | null = null,
): UserPosition {
  const actionNeeded =
    (can.claim && r.claimable > 0n) ||
    (can.repay && r.owed > 0n) ||
    (can.redeem && (r.walletShares > 0n || r.lockedShares > 0n));
  return {
    walletShares: r.walletShares,
    lockedShares: r.lockedShares,
    redeemableShares: r.redeemableShares,
    collateralBalance: r.collateralBalance,
    claimable: r.claimable,
    owed: r.owed,
    loanStatus: loanStatusOf(r),
    actionNeeded,
    valueUsd: { value: valueUsd, source: "accountable" },
  };
}

/** `onlyMine`: wallet shares + locked shares + debt > 0. */
export function hasPosition(
  p: Pick<UserPosition, "walletShares" | "lockedShares" | "owed"> | undefined,
): boolean {
  return !!p && p.walletShares + p.lockedShares + p.owed > 0n;
}
