import { parseAbi } from "viem";

/** LoanEscrow: holds the loan token (USDC) depositors claim against their shares. */
export const escrowAbi = parseAbi([
  "function pending(address account) view returns (uint256)",
  "function entitled(address account) view returns (uint256)",
  "function loanClaimed(address) view returns (uint256)",
  "function funded() view returns (bool)",
  "function isClaimAllowed() view returns (bool)",
  "function claim() returns (uint256 amount)",
  "function repay(uint256 amount) returns (uint256 shareAmount)",
  "function sharesHeld(address) view returns (uint256)",
  "function repaid(address account) view returns (bool)",
  "function repaidAt() view returns (uint256)",
  "function reclaimGracePeriod() view returns (uint256)",
  "function strategy() view returns (address)",
  "function share() view returns (address)",
  "event Claimed(address indexed account, uint256 loanAmount, uint256 shareAmount)",
  "event Repaid(address indexed account, uint256 loanAmount, uint256 shareAmount)",
  "error RepayNotAllowed()",
  "error NothingToRepay()",
  "error AlreadyRepaid()",
  "error ExceedsOutstanding()",
  "error InsufficientAmount()",
  "error LoanNotOngoing()",
] as const);
