import { parseAbi } from "viem";

/** Strategy: the loan state machine. Its address is the vault id in Accountable (`loan_address`). */
export const strategyAbi = parseAbi([
  "function loanState() view returns (uint8)",
  "function vault() view returns (address)",
  "function escrow() view returns (address)",
  "function loan() view returns ((uint256 minDeposit, uint256 minRedeem, uint256 maxCapacity, uint256 minCapacity, uint256 reserveThreshold, uint256 outstandingPrincipal, uint256 outstandingInterest, uint256 drawableFunds, uint256 interestRate, uint256 lateInterestPenalty, uint256 claimableInterest, uint256 interestInterval, uint256 startTime, uint256 termsSetTime, uint256 termsUpdateTime, uint256 duration, uint256 depositPeriod, uint256 acceptGracePeriod, uint256 withdrawalPeriod, uint256 lateInterestGracePeriod))",
] as const);

/** `strategy.loanState()` values. */
export const LoanState = {
  Initialized: 0,
  TermsSet: 1,
  OngoingLocked: 2,
  OngoingDynamic: 3,
  Rejected: 4,
  Repaid: 5,
  InDefault: 6,
  InDefaultClaims: 7,
} as const;
export type LoanStateValue = (typeof LoanState)[keyof typeof LoanState];
