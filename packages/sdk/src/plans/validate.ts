import {
  type Abi,
  type Address,
  decodeFunctionData,
  encodeFunctionData,
  type Hex,
  isAddress,
} from "viem";
import { erc20Abi, escrowAbi, vaultAbi } from "../abis/index.js";
import { PLAN_TTL_SECONDS } from "../config/defaults.js";
import { BimaError } from "../errors/BimaError.js";
import { BimaErrorCode } from "../errors/codes.js";
import type { VerifiedVault } from "../registry/verify.js";
import type { TxPlan, TxStep } from "../types.js";
import { MAX_UINT256 } from "../units/index.js";
import { sameAddress } from "../util/index.js";

function tampered(reason: string, step?: number): never {
  throw new BimaError(
    BimaErrorCode.PLAN_TAMPERED,
    `Plan failed validation: ${reason}${step !== undefined ? ` (step ${step})` : ""}`,
    { details: { reason, ...(step !== undefined ? { step } : {}) } },
  );
}

/** Allowed step-kind sequences per action. */
const SEQUENCES: Record<TxPlan["action"], RegExp> = {
  deposit: /^(approve,)?deposit$/,
  claim: /^(approve,)?claim$/,
  repay: /^(approve,)?repay$/,
  redeem: /^(?:(approve,)?repay)?(?:,?requestRedeem)?(?:,?redeem)?$/,
};

function decodeStrict(abi: Abi, data: Hex, i: number) {
  let decoded: { functionName: string; args?: readonly unknown[] };
  try {
    decoded = decodeFunctionData({ abi, data }) as typeof decoded;
  } catch {
    tampered("calldata does not decode", i);
  }
  // Re-encode to reject trailing bytes or non-canonical encodings.
  const re = encodeFunctionData({
    abi,
    functionName: decoded.functionName,
    args: decoded.args ?? [],
  } as Parameters<typeof encodeFunctionData>[0]);
  if (re.toLowerCase() !== data.toLowerCase()) tampered("non-canonical calldata", i);
  return decoded;
}

/**
 * Re-decodes every step's calldata and re-checks targets, spenders, receivers, chain, value and
 * expiry against the verified registry entry. Throws `PLAN_TAMPERED` or `PLAN_EXPIRED`.
 */
export function validatePlan(
  plan: TxPlan,
  vault: VerifiedVault | undefined,
  nowBlockTime: number,
): void {
  if (!plan || typeof plan !== "object" || !Array.isArray(plan.steps)) tampered("malformed plan");
  if (!vault) tampered("vault is not in the verified registry");
  if (plan.vaultId !== vault.id) tampered("vaultId mismatch");
  if (plan.chainId !== vault.chainId) tampered("chainId mismatch");
  if (typeof plan.account !== "string" || !isAddress(plan.account, { strict: false }))
    tampered("invalid account");
  if (!SEQUENCES[plan.action]) tampered("unknown action");
  if (plan.steps.length === 0) tampered("plan has no steps");
  const kinds = plan.steps.map((s) => s.kind).join(",");
  if (!SEQUENCES[plan.action].test(kinds)) tampered(`unexpected step sequence ${kinds}`);
  if (
    typeof plan.builtAt?.blockTimestamp !== "number" ||
    plan.expiresAt !== plan.builtAt.blockTimestamp + PLAN_TTL_SECONDS
  ) {
    tampered("expiresAt does not match builtAt");
  }

  const { vault: vaultAddr, escrow } = vault.contracts;
  const account = plan.account as Address;
  let approved: { token: Address; spender: Address; amount: bigint } | undefined;

  plan.steps.forEach((s: TxStep, i) => {
    if (s.chainId !== plan.chainId) tampered("step chainId mismatch", i);
    if (!sameAddress(s.from, account)) tampered("step from is not the plan account", i);
    if (typeof s.value !== "bigint" || s.value !== 0n) tampered("step value must be 0", i);
    if (typeof s.data !== "string") tampered("missing calldata", i);
    switch (s.kind) {
      case "approve": {
        const d = decodeStrict(erc20Abi as unknown as Abi, s.data, i);
        if (d.functionName !== "approve") tampered("approve step is not approve()", i);
        const [spender, amount] = d.args as [Address, bigint];
        const expected: Record<TxPlan["action"], [Address, Address]> = {
          deposit: [vault.collateral.address, vaultAddr],
          claim: [vaultAddr, escrow],
          repay: [vault.loanToken.address, escrow],
          redeem: [vault.loanToken.address, escrow],
        };
        const [token, wantSpender] = expected[plan.action];
        if (!sameAddress(s.to, token)) tampered("approve targets an unexpected token", i);
        if (!sameAddress(spender, wantSpender)) tampered("approve has an unexpected spender", i);
        if (amount === MAX_UINT256) tampered("unlimited approval", i);
        if (amount <= 0n) tampered("zero approval", i);
        approved = { token: s.to, spender, amount };
        break;
      }
      case "deposit": {
        if (!sameAddress(s.to, vaultAddr)) tampered("deposit target is not the vault", i);
        const d = decodeStrict(vaultAbi as unknown as Abi, s.data, i);
        if (d.functionName !== "deposit") tampered("deposit step is not deposit()", i);
        const [assets, receiver] = d.args as [bigint, Address];
        if (!sameAddress(receiver, account)) tampered("deposit receiver is not the account", i);
        if (approved && approved.amount !== assets) tampered("approval is not exact", i);
        break;
      }
      case "claim": {
        if (!sameAddress(s.to, escrow)) tampered("claim target is not the escrow", i);
        const d = decodeStrict(escrowAbi as unknown as Abi, s.data, i);
        if (d.functionName !== "claim") tampered("claim step is not claim()", i);
        break;
      }
      case "repay": {
        if (!sameAddress(s.to, escrow)) tampered("repay target is not the escrow", i);
        const d = decodeStrict(escrowAbi as unknown as Abi, s.data, i);
        if (d.functionName !== "repay") tampered("repay step is not repay()", i);
        const [amount] = d.args as [bigint];
        if (approved && approved.amount !== amount) tampered("approval is not exact", i);
        break;
      }
      case "requestRedeem": {
        if (!sameAddress(s.to, vaultAddr)) tampered("requestRedeem target is not the vault", i);
        const d = decodeStrict(vaultAbi as unknown as Abi, s.data, i);
        if (d.functionName !== "requestRedeem") tampered("step is not requestRedeem()", i);
        const [, controller, owner] = d.args as [bigint, Address, Address];
        if (!sameAddress(controller, account) || !sameAddress(owner, account))
          tampered("requestRedeem controller/owner is not the account", i);
        break;
      }
      case "redeem": {
        if (!sameAddress(s.to, vaultAddr)) tampered("redeem target is not the vault", i);
        const d = decodeStrict(vaultAbi as unknown as Abi, s.data, i);
        if (d.functionName !== "redeem") tampered("step is not redeem()", i);
        const [, receiver, controller] = d.args as [bigint, Address, Address];
        if (!sameAddress(receiver, account) || !sameAddress(controller, account))
          tampered("redeem receiver/controller is not the account", i);
        break;
      }
      default:
        tampered(`unknown step kind ${String((s as TxStep).kind)}`, i);
    }
  });

  if (nowBlockTime > plan.expiresAt) {
    throw new BimaError(BimaErrorCode.PLAN_EXPIRED, "Plan expired; rebuild it from fresh state", {
      details: { expiresAt: plan.expiresAt, now: nowBlockTime },
    });
  }
}
