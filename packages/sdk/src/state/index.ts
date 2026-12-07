import type { Address, ContractFunctionParameters } from "viem";
import { erc20Abi, escrowAbi, strategyAbi, vaultAbi } from "../abis/index.js";
import type { ChainId } from "../config/chains.js";
import { LTV_BPS } from "../config/defaults.js";
import { BimaError } from "../errors/BimaError.js";
import { BimaErrorCode } from "../errors/codes.js";
import { toBimaError } from "../errors/decode.js";
import { derivePosition, type UserReads } from "../positions/index.js";
import type { VerifiedVault } from "../registry/verify.js";
import type { BlockRef, ChainClients, ReadResult } from "../rpc/clients.js";
import { computeVaultState, type LoanTerms, type VaultState } from "../status/index.js";
import type { VaultSummary } from "../types.js";

/** Extra per-user reads the plan builders need. */
export interface PlanReads {
  loanTokenBalance: bigint;
  collateralAllowanceToVault: bigint;
  shareAllowanceToEscrow: bigint;
  loanTokenAllowanceToEscrow: bigint;
  maxDeposit: bigint;
  /** `vault.previewDeposit(amount)` when an amount was requested. */
  previewDeposit?: bigint;
}

export interface VaultSnapshot {
  vault: VerifiedVault;
  block: BlockRef;
  loanState: number;
  loan: LoanTerms;
  funded: boolean;
  isClaimAllowed: boolean;
  /** `true` when `escrow.isClaimAllowed()` reverted (older escrows): treated as `false` (fail closed). */
  claimGateUnavailable: boolean;
  repaidAt: bigint;
  reclaimGracePeriod: bigint;
  state: VaultState;
  user?: UserReads;
  plan?: PlanReads;
}

export type SnapshotResult =
  { ok: true; snapshot: VaultSnapshot } | { ok: false; error: BimaError };

export interface ReadOptions {
  account?: Address;
  /** Include allowance / balance / maxDeposit reads for plan building (requires `account`). */
  forPlan?: boolean;
  /** `previewDeposit(amount)` (requires `forPlan`). */
  previewDepositAmount?: bigint;
  /** Pin to this block instead of fetching the latest one. */
  block?: BlockRef;
}

const VAULT_CALLS = 6;
const USER_CALLS = 7;

function vaultCalls(v: VerifiedVault): ContractFunctionParameters[] {
  const { strategy, escrow } = v.contracts;
  return [
    { address: strategy, abi: strategyAbi, functionName: "loanState" },
    { address: strategy, abi: strategyAbi, functionName: "loan" },
    { address: escrow, abi: escrowAbi, functionName: "funded" },
    { address: escrow, abi: escrowAbi, functionName: "isClaimAllowed" },
    { address: escrow, abi: escrowAbi, functionName: "repaidAt" },
    { address: escrow, abi: escrowAbi, functionName: "reclaimGracePeriod" },
  ];
}

function userCalls(v: VerifiedVault, account: Address): ContractFunctionParameters[] {
  const { vault, escrow } = v.contracts;
  return [
    { address: vault, abi: vaultAbi, functionName: "balanceOf", args: [account] },
    { address: escrow, abi: escrowAbi, functionName: "sharesHeld", args: [account] },
    { address: vault, abi: vaultAbi, functionName: "maxRedeem", args: [account] },
    { address: escrow, abi: escrowAbi, functionName: "pending", args: [account] },
    { address: escrow, abi: escrowAbi, functionName: "loanClaimed", args: [account] },
    { address: v.collateral.address, abi: erc20Abi, functionName: "balanceOf", args: [account] },
    { address: escrow, abi: escrowAbi, functionName: "repaid", args: [account] },
  ];
}

function planCalls(
  v: VerifiedVault,
  account: Address,
  previewAmount?: bigint,
): ContractFunctionParameters[] {
  const { vault, escrow } = v.contracts;
  const calls: ContractFunctionParameters[] = [
    { address: v.loanToken.address, abi: erc20Abi, functionName: "balanceOf", args: [account] },
    {
      address: v.collateral.address,
      abi: erc20Abi,
      functionName: "allowance",
      args: [account, vault],
    },
    { address: vault, abi: vaultAbi, functionName: "allowance", args: [account, escrow] },
    {
      address: v.loanToken.address,
      abi: erc20Abi,
      functionName: "allowance",
      args: [account, escrow],
    },
    { address: vault, abi: vaultAbi, functionName: "maxDeposit", args: [account] },
  ];
  if (previewAmount !== undefined) {
    calls.push({
      address: vault,
      abi: vaultAbi,
      functionName: "previewDeposit",
      args: [previewAmount],
    });
  }
  return calls;
}

class ReadFailure extends Error {
  constructor(
    readonly label: string,
    readonly original: unknown,
  ) {
    super(`${label} failed`);
  }
}

function take<T>(r: readonly ReadResult[], i: number, label: string): T {
  const x = r[i];
  if (!x || x.status !== "success")
    throw new ReadFailure(label, x?.status === "failure" ? x.error : undefined);
  return x.result as T;
}

interface RawLoan {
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

/**
 * Reads live state for `vaults` (all on `chainId`) in one block-pinned batch: §E1 vault reads,
 * §E2 user reads when `account` is given, and plan reads when `forPlan` is set.
 */
export async function readSnapshots(
  clients: ChainClients,
  chainId: ChainId,
  vaults: readonly VerifiedVault[],
  o: ReadOptions = {},
): Promise<{ block: BlockRef; results: SnapshotResult[] }> {
  const block = o.block ?? (await clients.latestBlock(chainId));
  const perVault = vaults.map((v) => {
    const calls = vaultCalls(v);
    if (o.account) calls.push(...userCalls(v, o.account));
    if (o.account && o.forPlan) calls.push(...planCalls(v, o.account, o.previewDepositAmount));
    return calls;
  });
  const flat = perVault.flat();
  const reads = await clients.readMany(chainId, flat, block.number);
  let offset = 0;
  const results = vaults.map((v, i): SnapshotResult => {
    const n = perVault[i]!.length;
    const r = reads.slice(offset, offset + n);
    offset += n;
    try {
      return { ok: true, snapshot: decode(v, r, block, o) };
    } catch (e) {
      if (e instanceof ReadFailure) {
        const err = toBimaError(e.original ?? e, `${e.label} on ${v.id}`);
        return {
          ok: false,
          error: new BimaError(
            err.code === "REVERTED" ? BimaErrorCode.RPC_ERROR : err.code,
            `Could not read ${e.label} for ${v.id}: ${err.message}`,
            {
              details: { vaultId: v.id, read: e.label, ...(err.details ?? {}) },
              cause: e.original,
            },
          ),
        };
      }
      return { ok: false, error: toBimaError(e) };
    }
  });
  return { block, results };
}

function decode(
  v: VerifiedVault,
  r: readonly ReadResult[],
  block: BlockRef,
  o: ReadOptions,
): VaultSnapshot {
  const loanState = Number(take<number>(r, 0, "strategy.loanState()"));
  const raw = take<RawLoan>(r, 1, "strategy.loan()");
  const loan: LoanTerms = {
    minDeposit: raw.minDeposit,
    minRedeem: raw.minRedeem,
    maxCapacity: raw.maxCapacity,
    minCapacity: raw.minCapacity,
    outstandingPrincipal: raw.outstandingPrincipal,
    drawableFunds: raw.drawableFunds,
    startTime: raw.startTime,
    termsSetTime: raw.termsSetTime,
    duration: raw.duration,
    depositPeriod: raw.depositPeriod,
    acceptGracePeriod: raw.acceptGracePeriod,
  };
  const funded = take<boolean>(r, 2, "escrow.funded()");
  const gate = r[3];
  const claimGateUnavailable = !gate || gate.status !== "success";
  const isClaimAllowed = claimGateUnavailable ? false : (gate.result as boolean);
  const repaidAt = take<bigint>(r, 4, "escrow.repaidAt()");
  const reclaimGracePeriod = take<bigint>(r, 5, "escrow.reclaimGracePeriod()");
  const state = computeVaultState({
    loanState,
    loan,
    funded,
    isClaimAllowed,
    repaidAt,
    reclaimGracePeriod,
    now: block.timestamp,
    isPaused: v.hints.isPaused,
  });
  const snap: VaultSnapshot = {
    vault: v,
    block,
    loanState,
    loan,
    funded,
    isClaimAllowed,
    claimGateUnavailable,
    repaidAt,
    reclaimGracePeriod,
    state,
  };
  if (o.account) {
    const b = VAULT_CALLS;
    snap.user = {
      walletShares: take<bigint>(r, b, "vault.balanceOf()"),
      lockedShares: take<bigint>(r, b + 1, "escrow.sharesHeld()"),
      redeemableShares: take<bigint>(r, b + 2, "vault.maxRedeem()"),
      claimable: take<bigint>(r, b + 3, "escrow.pending()"),
      owed: take<bigint>(r, b + 4, "escrow.loanClaimed()"),
      collateralBalance: take<bigint>(r, b + 5, "collateral.balanceOf()"),
      repaidFlag: take<boolean>(r, b + 6, "escrow.repaid()"),
    };
    if (o.forPlan) {
      const p = VAULT_CALLS + USER_CALLS;
      snap.plan = {
        loanTokenBalance: take<bigint>(r, p, "loanToken.balanceOf()"),
        collateralAllowanceToVault: take<bigint>(r, p + 1, "collateral.allowance()"),
        shareAllowanceToEscrow: take<bigint>(r, p + 2, "vault.allowance()"),
        loanTokenAllowanceToEscrow: take<bigint>(r, p + 3, "loanToken.allowance()"),
        maxDeposit: take<bigint>(r, p + 4, "vault.maxDeposit()"),
        ...(o.previewDepositAmount !== undefined
          ? { previewDeposit: take<bigint>(r, p + 5, "vault.previewDeposit()") }
          : {}),
      };
    }
  }
  return snap;
}

/** Builds the public summary from a verified entry + a live snapshot. */
export function toSummary(
  s: VaultSnapshot,
  opts: { stale?: boolean; valueUsd?: number | null } = {},
): VaultSummary {
  const v = s.vault;
  return {
    id: v.id,
    environment: v.environment,
    chainId: v.chainId,
    accountableId: v.accountableId,
    name: v.name,
    contracts: { ...v.contracts },
    collateral: { ...v.collateral },
    loanToken: { ...v.loanToken },
    shareDecimals: v.shareDecimals,
    status: s.state.status,
    can: { ...s.state.can },
    ...(s.state.redeemReason ? { redeemReason: s.state.redeemReason } : {}),
    terms: {
      termDays: Math.round(Number(s.loan.duration) / 86_400),
      ltvBps: LTV_BPS,
      minDeposit: s.loan.minDeposit,
      minRedeem: s.loan.minRedeem,
    },
    capacity: { ...s.state.capacity },
    deadlines: { ...s.state.deadlines },
    tvlUsd: { value: v.hints.tvlUsd, source: "accountable" },
    ...(s.user ? { user: derivePosition(s.user, s.state.can, opts.valueUsd ?? null) } : {}),
    asOf: { blockNumber: s.block.number, blockTimestamp: s.block.timestamp },
    ...(opts.stale ? { stale: true } : {}),
  };
}
