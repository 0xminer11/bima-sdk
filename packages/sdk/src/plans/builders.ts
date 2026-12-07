import { type Address, encodeFunctionData } from "viem";
import { erc20Abi, escrowAbi, vaultAbi } from "../abis/index.js";
import { GAS_FALLBACK, MIN_AMOUNT, PLAN_TTL_SECONDS } from "../config/defaults.js";
import { BimaError } from "../errors/BimaError.js";
import { BimaErrorCode, type BimaErrorCode as Code } from "../errors/codes.js";
import type { VerifiedVault } from "../registry/verify.js";
import type { VaultSnapshot } from "../state/index.js";
import type { PlanWarning, TxAction, TxPlan, TxStep } from "../types.js";
import { formatAmount, parseAmount } from "../units/index.js";

/** Snapshot with user + plan reads present (built with `forPlan: true`). */
export type PlanSnapshot = VaultSnapshot & {
  user: NonNullable<VaultSnapshot["user"]>;
  plan: NonNullable<VaultSnapshot["plan"]>;
};

function fail(code: Code, message: string, details?: Record<string, unknown>): never {
  throw new BimaError(code, message, details ? { details } : {});
}

const fmt = (v: bigint, d: number) => formatAmount(v, d);

class StepList {
  readonly steps: TxStep[] = [];
  constructor(
    private readonly vault: VerifiedVault,
    private readonly account: Address,
  ) {}

  add(
    kind: TxStep["kind"],
    to: Address,
    data: TxStep["data"],
    description: string,
    dependsOnPrevious = this.steps.length > 0,
  ): void {
    this.steps.push({
      kind,
      chainId: this.vault.chainId,
      from: this.account,
      to,
      data,
      value: 0n,
      dependsOnPrevious,
      description,
      gasFallback: GAS_FALLBACK[kind],
    });
  }

  approve(token: Address, spender: Address, amount: bigint, description: string): void {
    this.add(
      "approve",
      token,
      encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [spender, amount] }),
      description,
    );
  }
}

function finish(
  action: TxAction,
  vault: VerifiedVault,
  snap: VaultSnapshot,
  account: Address,
  list: StepList,
  preview: TxPlan["preview"],
  warnings: PlanWarning[],
  input?: TxPlan["input"],
): TxPlan {
  const reclaimAfter = snap.state.deadlines.reclaimAfter;
  return {
    action,
    vaultId: vault.id,
    chainId: vault.chainId,
    account,
    steps: list.steps,
    preview,
    warnings,
    builtAt: { blockNumber: snap.block.number, blockTimestamp: snap.block.timestamp },
    expiresAt: snap.block.timestamp + PLAN_TTL_SECONDS,
    ...(input ? { input } : {}),
    ...(warnings.includes("RECLAIM_DEADLINE") && reclaimAfter !== undefined
      ? { deadlines: { reclaimAfter } }
      : {}),
  };
}

// ── F1 deposit ─────────────────────────────────────────────────────────────

export function buildDepositPlan(
  vault: VerifiedVault,
  snap: PlanSnapshot,
  account: Address,
  amount: bigint,
): TxPlan {
  const c = vault.collateral;
  if (snap.state.status !== "deposit-open") {
    fail(BimaErrorCode.DEPOSIT_CLOSED, `Deposits are not open (status: ${snap.state.status})`, {
      status: snap.state.status,
    });
  }
  if (amount < snap.loan.minDeposit) {
    fail(
      BimaErrorCode.BELOW_MIN_DEPOSIT,
      `Minimum deposit is ${fmt(snap.loan.minDeposit, c.decimals)} ${c.symbol}`,
      { minDeposit: snap.loan.minDeposit, amount },
    );
  }
  if (amount > snap.plan.maxDeposit) {
    fail(
      BimaErrorCode.ABOVE_MAX_DEPOSIT,
      `Maximum deposit right now is ${fmt(snap.plan.maxDeposit, c.decimals)} ${c.symbol}`,
      { maxDeposit: snap.plan.maxDeposit, amount },
    );
  }
  if (amount > snap.user.collateralBalance) {
    fail(
      BimaErrorCode.INSUFFICIENT_BALANCE,
      `Insufficient ${c.symbol} balance (${fmt(snap.user.collateralBalance, c.decimals)})`,
      { balance: snap.user.collateralBalance, amount },
    );
  }
  const list = new StepList(vault, account);
  const human = `${fmt(amount, c.decimals)} ${c.symbol}`;
  if (snap.plan.collateralAllowanceToVault < amount) {
    list.approve(c.address, vault.contracts.vault, amount, `Approve ${human} for the vault`);
  }
  list.add(
    "deposit",
    vault.contracts.vault,
    encodeFunctionData({ abi: vaultAbi, functionName: "deposit", args: [amount, account] }),
    `Deposit ${human} into ${vault.name}`,
  );
  return finish(
    "deposit",
    vault,
    snap,
    account,
    list,
    snap.plan.previewDeposit !== undefined ? { sharesOut: snap.plan.previewDeposit } : {},
    ["PRICE_DISPLAY_ONLY"],
    { amount: formatAmount(amount, c.decimals) },
  );
}

// ── F2 claim ───────────────────────────────────────────────────────────────

export function buildClaimPlan(vault: VerifiedVault, snap: PlanSnapshot, account: Address): TxPlan {
  if (!snap.state.can.claim) {
    fail(
      BimaErrorCode.CLAIM_NOT_OPEN,
      snap.claimGateUnavailable && snap.funded
        ? "Claim is not open: this escrow does not expose isClaimAllowed()"
        : `Claim is not open (status: ${snap.state.status})`,
      { status: snap.state.status, claimGateUnavailable: snap.claimGateUnavailable },
    );
  }
  const pending = snap.user.claimable;
  if (pending <= 0n) fail(BimaErrorCode.NOTHING_TO_CLAIM, "Nothing to claim for this account");
  const list = new StepList(vault, account);
  const shares = snap.user.walletShares;
  if (shares > 0n && snap.plan.shareAllowanceToEscrow < shares) {
    list.approve(
      vault.contracts.vault,
      vault.contracts.escrow,
      shares,
      `Approve ${fmt(shares, vault.shareDecimals)} vault shares for the escrow (all wallet shares are locked on claim)`,
    );
  }
  list.add(
    "claim",
    vault.contracts.escrow,
    encodeFunctionData({ abi: escrowAbi, functionName: "claim", args: [] }),
    `Claim ${fmt(pending, vault.loanToken.decimals)} ${vault.loanToken.symbol}`,
  );
  return finish("claim", vault, snap, account, list, { loanOut: pending }, [
    "CLAIM_LOCKS_ALL_SHARES",
  ]);
}

// ── F3 repay ───────────────────────────────────────────────────────────────

interface RepayParts {
  amount: bigint;
  sharesReturned: bigint;
}

function addRepaySteps(
  vault: VerifiedVault,
  snap: PlanSnapshot,
  list: StepList,
  amountInput: string | "max" | undefined,
): RepayParts {
  const lt = vault.loanToken;
  if (!snap.state.can.repay) {
    fail(BimaErrorCode.REPAY_NOT_OPEN, `Repay is not open (status: ${snap.state.status})`, {
      status: snap.state.status,
    });
  }
  const owed = snap.user.owed;
  if (owed <= 0n) fail(BimaErrorCode.NOTHING_TO_REPAY, "Nothing to repay for this account");
  const amount =
    amountInput === undefined || amountInput === "max"
      ? owed
      : parseAmount(amountInput, lt.decimals);
  if (amount > owed) {
    fail(
      BimaErrorCode.ABOVE_OUTSTANDING,
      `Amount exceeds the outstanding ${fmt(owed, lt.decimals)} ${lt.symbol}`,
      { owed, amount },
    );
  }
  if (amount > snap.plan.loanTokenBalance) {
    fail(
      BimaErrorCode.INSUFFICIENT_BALANCE,
      `Insufficient ${lt.symbol} balance (${fmt(snap.plan.loanTokenBalance, lt.decimals)}) to repay ${fmt(amount, lt.decimals)}`,
      { balance: snap.plan.loanTokenBalance, amount },
    );
  }
  const human = `${fmt(amount, lt.decimals)} ${lt.symbol}`;
  if (snap.plan.loanTokenAllowanceToEscrow < amount) {
    list.approve(lt.address, vault.contracts.escrow, amount, `Approve ${human} for the escrow`);
  }
  list.add(
    "repay",
    vault.contracts.escrow,
    encodeFunctionData({ abi: escrowAbi, functionName: "repay", args: [amount] }),
    `Repay ${human}`,
  );
  return { amount, sharesReturned: (snap.user.lockedShares * amount) / owed };
}

export function buildRepayPlan(
  vault: VerifiedVault,
  snap: PlanSnapshot,
  account: Address,
  amountInput?: string | "max",
): TxPlan {
  const list = new StepList(vault, account);
  const r = addRepaySteps(vault, snap, list, amountInput);
  const warnings: PlanWarning[] = [];
  if (snap.state.deadlines.reclaimAfter !== undefined) warnings.push("RECLAIM_DEADLINE");
  return finish(
    "repay",
    vault,
    snap,
    account,
    list,
    { repayIn: r.amount, sharesReturned: r.sharesReturned },
    warnings,
    { amount: amountInput ?? "max" },
  );
}

// ── F4 redeem (repay if borrowed, then redeem) ─────────────────────────────

export interface RedeemDecision {
  /** Shares to redeem; `undefined` for a repay-only plan. */
  shares?: bigint;
  finalize(collateralOut: bigint | undefined): TxPlan;
}

/**
 * Two-phase so the caller can read `convertToAssets(n)` at the same block:
 * decide → read → finalize.
 */
export function planRedeem(
  vault: VerifiedVault,
  snap: PlanSnapshot,
  account: Address,
  sharesInput: string | "max" | undefined,
): RedeemDecision {
  const { can } = snap.state;
  const u = snap.user;
  const list = new StepList(vault, account);
  const warnings: PlanWarning[] = [];
  let repay: RepayParts | undefined;
  let sharesAvailable: bigint;

  if (u.owed > 0n) {
    if (can.repay) {
      repay = addRepaySteps(vault, snap, list, "max");
      sharesAvailable = u.walletShares + u.lockedShares;
    } else if (can.redeem) {
      // e.g. InDefaultClaims: locked shares were seized and repay is closed.
      sharesAvailable = u.walletShares;
    } else {
      fail(
        BimaErrorCode.REPAY_NOT_OPEN,
        `Repay is not open yet (status: ${snap.state.status}); collateral can't be redeemed while the loan is outstanding`,
        { status: snap.state.status },
      );
    }
    if (snap.state.deadlines.reclaimAfter !== undefined) warnings.push("RECLAIM_DEADLINE");
  } else {
    sharesAvailable = u.walletShares;
  }

  const input = { shares: sharesInput ?? "max" };

  if (!can.redeem) {
    if (repay) {
      warnings.push("REDEEM_NOT_OPEN_YET");
      return {
        finalize: () =>
          finish(
            "redeem",
            vault,
            snap,
            account,
            list,
            { repayIn: repay.amount, sharesReturned: repay.sharesReturned },
            warnings,
            input,
          ),
      };
    }
    fail(BimaErrorCode.REDEEM_NOT_OPEN, `Redeem is not open (status: ${snap.state.status})`, {
      status: snap.state.status,
    });
  }

  let n: bigint;
  if (sharesInput === undefined || sharesInput === "max") {
    n = sharesAvailable;
    if (n <= 0n) fail(BimaErrorCode.NOTHING_TO_REDEEM, "No shares to redeem for this account");
  } else {
    n = parseAmount(sharesInput, vault.shareDecimals);
    if (sharesAvailable <= 0n) {
      fail(BimaErrorCode.NOTHING_TO_REDEEM, "No shares to redeem for this account");
    }
    if (n > sharesAvailable) {
      fail(
        BimaErrorCode.INSUFFICIENT_BALANCE,
        `Only ${fmt(sharesAvailable, vault.shareDecimals)} shares are available to redeem`,
        { sharesAvailable, shares: n },
      );
    }
  }
  const min = snap.loan.minRedeem > MIN_AMOUNT ? snap.loan.minRedeem : MIN_AMOUNT;
  if (n < min) {
    fail(
      BimaErrorCode.BELOW_MIN_REDEEM,
      `Minimum redeem is ${fmt(min, vault.shareDecimals)} shares`,
      { minRedeem: min, shares: n },
    );
  }
  const remainder = sharesAvailable - n;
  if (remainder !== 0n && remainder < snap.loan.minRedeem) {
    fail(
      BimaErrorCode.INVALID_REMAINDER,
      `The remaining ${fmt(remainder, vault.shareDecimals)} shares would be below the minimum redeem; redeem everything or leave at least ${fmt(snap.loan.minRedeem, vault.shareDecimals)}`,
      { remainder, minRedeem: snap.loan.minRedeem },
    );
  }

  const human = `${fmt(n, vault.shareDecimals)} shares`;
  if (!(u.redeemableShares >= n)) {
    list.add(
      "requestRedeem",
      vault.contracts.vault,
      encodeFunctionData({
        abi: vaultAbi,
        functionName: "requestRedeem",
        args: [n, account, account],
      }),
      `Request redemption of ${human} (fulfilled instantly)`,
      repay !== undefined,
    );
  }
  list.add(
    "redeem",
    vault.contracts.vault,
    encodeFunctionData({ abi: vaultAbi, functionName: "redeem", args: [n, account, account] }),
    `Redeem ${human} for ${vault.collateral.symbol}`,
  );
  return {
    shares: n,
    finalize: (collateralOut) =>
      finish(
        "redeem",
        vault,
        snap,
        account,
        list,
        {
          ...(collateralOut !== undefined ? { collateralOut } : {}),
          ...(repay ? { repayIn: repay.amount, sharesReturned: repay.sharesReturned } : {}),
        },
        warnings,
        input,
      ),
  };
}
