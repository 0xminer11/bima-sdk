import { LoanState } from "../abis/strategy.js";
import { BimaError } from "../errors/BimaError.js";
import { BimaErrorCode } from "../errors/codes.js";
import type { VaultFilter, VaultStatus, VaultSummary } from "../types.js";

/** The `strategy.loan()` struct fields the SDK uses (raw units / unix seconds). */
export interface LoanTerms {
  minDeposit: bigint;
  minRedeem: bigint;
  maxCapacity: bigint;
  minCapacity: bigint;
  outstandingPrincipal: bigint;
  drawableFunds: bigint;
  startTime: bigint;
  termsSetTime: bigint;
  duration: bigint;
  depositPeriod: bigint;
  acceptGracePeriod: bigint;
}

/** All inputs come from one block. `now` is that block's timestamp. */
export interface StatusInput {
  loanState: number;
  loan: LoanTerms;
  funded: boolean;
  isClaimAllowed: boolean;
  repaidAt: bigint;
  reclaimGracePeriod: bigint;
  now: number;
  /** Accountable `is_paused` hint. `maxDeposit` in the deposit builder is authoritative. */
  isPaused: boolean;
}

export interface VaultState {
  status: VaultStatus;
  can: VaultSummary["can"];
  redeemReason?: NonNullable<VaultSummary["redeemReason"]>;
  capacity: VaultSummary["capacity"];
  deadlines: VaultSummary["deadlines"];
}

const ONGOING = new Set<number>([LoanState.OngoingLocked, LoanState.OngoingDynamic]);
const REDEEMABLE = new Set<number>([
  LoanState.Rejected,
  LoanState.Repaid,
  LoanState.InDefaultClaims,
]);

const num = (v: bigint): number => Number(v);

/** §E1 status model. Pure; throws `VAULT_UNVERIFIED` for an unknown loan state. */
export function computeVaultState(i: StatusInput): VaultState {
  const { loanState, loan, funded, isClaimAllowed, now } = i;
  if (!Number.isInteger(loanState) || loanState < 0 || loanState > 7) {
    throw new BimaError(BimaErrorCode.VAULT_UNVERIFIED, `Unknown loan state ${loanState}`, {
      details: { loanState },
    });
  }
  const depositClosesAt = num(loan.termsSetTime + loan.depositPeriod);
  const acceptBy = depositClosesAt + num(loan.acceptGracePeriod);
  const maturesAt = loan.startTime > 0n ? num(loan.startTime + loan.duration) : undefined;
  const ongoing = ONGOING.has(loanState);
  const isMatured = ongoing && maturesAt !== undefined && now >= maturesAt;

  let status: VaultStatus;
  let redeemReason: VaultState["redeemReason"];
  if (loanState === LoanState.Initialized) status = "upcoming";
  else if (loanState === LoanState.TermsSet) {
    if (now <= depositClosesAt) status = "deposit-open";
    else if (now <= acceptBy) status = "awaiting-acceptance";
    else status = "acceptance-expired";
  } else if (ongoing) {
    if (!funded) status = "awaiting-funding";
    else if (isMatured) status = "matured";
    else if (isClaimAllowed) status = "claim-open";
    else status = "awaiting-funding";
  } else if (REDEEMABLE.has(loanState)) {
    status = "redeem-open";
    redeemReason =
      loanState === LoanState.Rejected
        ? "rejected"
        : loanState === LoanState.Repaid
          ? "repaid"
          : "default-covered";
  } else status = "defaulted"; // InDefault (6)

  const filled = loan.drawableFunds + loan.outstandingPrincipal;
  const remaining = loan.maxCapacity > filled ? loan.maxCapacity - filled : 0n;
  const capacity = {
    max: loan.maxCapacity,
    min: loan.minCapacity,
    filled,
    remaining,
    minMet: filled >= loan.minCapacity,
    isFull: remaining === 0n,
  };

  const can = {
    deposit: status === "deposit-open" && !capacity.isFull && !i.isPaused,
    claim: ongoing && funded && isClaimAllowed,
    repay: loanState === LoanState.Repaid || isMatured,
    redeem: REDEEMABLE.has(loanState),
  };

  const reclaimAfter = i.repaidAt > 0n ? num(i.repaidAt + i.reclaimGracePeriod) : undefined;

  return {
    status,
    can,
    ...(redeemReason ? { redeemReason } : {}),
    capacity,
    deadlines: {
      depositClosesAt,
      acceptBy,
      ...(maturesAt !== undefined ? { maturesAt } : {}),
      ...(reclaimAfter !== undefined ? { reclaimAfter } : {}),
    },
  };
}

/** True when the vault matches at least one filter (filters combine as OR). */
export function matchesFilter(
  v: Pick<VaultSummary, "status" | "can">,
  filters: readonly VaultFilter[],
): boolean {
  if (filters.length === 0) return true;
  return filters.some((f) => {
    switch (f) {
      case "deposit-open":
        return v.can.deposit;
      case "loan-not-accepted":
        return v.status === "awaiting-acceptance" || v.status === "acceptance-expired";
      case "claim-open":
        return v.can.claim;
      case "redeem-open":
        return v.status === "redeem-open";
      default:
        return false;
    }
  });
}
