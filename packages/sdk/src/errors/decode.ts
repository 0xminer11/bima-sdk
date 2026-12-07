import { decodeErrorResult, type Hex, isHex } from "viem";
import { allAbis } from "../abis/index.js";
import { BimaError, type RevertDetails } from "./BimaError.js";
import { BimaErrorCode } from "./codes.js";

interface ErrorLike {
  name?: unknown;
  code?: unknown;
  data?: unknown;
  raw?: unknown;
  cause?: unknown;
  shortMessage?: unknown;
  message?: unknown;
  details?: unknown;
}

function* chain(err: unknown): Generator<ErrorLike> {
  let cur: unknown = err;
  for (let depth = 0; cur && typeof cur === "object" && depth < 12; depth++) {
    yield cur as ErrorLike;
    cur = (cur as ErrorLike).cause;
  }
}

/** True when the wallet (or user) refused the request (EIP-1193 code 4001). */
export function isUserRejection(err: unknown): boolean {
  for (const e of chain(err)) {
    if (e.code === 4001 || e.name === "UserRejectedRequestError") return true;
    if (typeof e.message === "string" && /user (rejected|denied)/i.test(e.message)) return true;
  }
  return false;
}

/** Finds raw revert data anywhere in a viem error chain. */
export function findRevertData(err: unknown): Hex | undefined {
  for (const e of chain(err)) {
    if (typeof e.raw === "string" && isHex(e.raw)) return e.raw;
    if (typeof e.data === "string" && isHex(e.data)) return e.data;
    if (e.data && typeof e.data === "object") {
      const inner = (e.data as { data?: unknown }).data;
      if (typeof inner === "string" && isHex(inner)) return inner;
    }
  }
  return undefined;
}

function isRevert(err: unknown): boolean {
  for (const e of chain(err)) {
    const n = typeof e.name === "string" ? e.name : "";
    if (n === "ContractFunctionRevertedError" || n === "ExecutionRevertedError") return true;
    if (n === "RawContractError" || n === "CallExecutionError") return true;
    if (e.code === 3) return true;
    const m = typeof e.message === "string" ? e.message : "";
    if (/execution reverted|revert/i.test(m)) return true;
  }
  return false;
}

/** Decodes revert data against every known ABI. Unknown selectors keep only `selector`. */
export function decodeRevertData(data: Hex): RevertDetails {
  const selector = (data.length >= 10 ? data.slice(0, 10) : data) as Hex;
  if (data.length < 10) return { selector };
  try {
    const decoded = decodeErrorResult({ abi: allAbis, data });
    return { errorName: decoded.errorName, selector, args: decoded.args ?? [] };
  } catch {
    return { selector };
  }
}

/**
 * Maps any thrown value (viem error, RPC error, wallet error) to a {@link BimaError}.
 * Existing BimaErrors pass through unchanged.
 */
export function toBimaError(err: unknown, context = "RPC request failed"): BimaError {
  if (err instanceof BimaError) return err;
  if (isUserRejection(err)) {
    return new BimaError(BimaErrorCode.USER_REJECTED, "The user rejected the request", {
      cause: err,
    });
  }
  const data = findRevertData(err);
  if (data !== undefined || isRevert(err)) {
    const details = data ? decodeRevertData(data) : { selector: "0x" as Hex };
    const label = details.errorName ?? `selector ${details.selector}`;
    return new BimaError(BimaErrorCode.REVERTED, `Contract reverted (${label})`, {
      details,
      cause: err,
    });
  }
  const msg =
    err && typeof err === "object" && typeof (err as ErrorLike).shortMessage === "string"
      ? ((err as ErrorLike).shortMessage as string)
      : err instanceof Error
        ? err.message
        : String(err);
  return new BimaError(BimaErrorCode.RPC_ERROR, `${context}: ${msg}`, { cause: err });
}
