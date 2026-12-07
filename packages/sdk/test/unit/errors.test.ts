import {
  BaseError,
  ContractFunctionRevertedError,
  encodeErrorResult,
  UserRejectedRequestError,
} from "viem";
import { describe, expect, it } from "vitest";
import { escrowAbi, vaultAbi } from "../../src/abis/index.js";
import {
  ALL_ERROR_CODES,
  BimaError,
  BimaErrorCode,
  decodeRevertData,
  findRevertData,
  isBimaError,
  isUserRejection,
  toBimaError,
} from "../../src/errors/index.js";

describe("BimaError", () => {
  it("carries code, details and serialises", () => {
    const e = new BimaError("DEPOSIT_CLOSED", "closed", { details: { status: "matured" } });
    expect(e).toBeInstanceOf(Error);
    expect(e.name).toBe("BimaError");
    expect(e.toJSON()).toEqual({
      name: "BimaError",
      code: "DEPOSIT_CLOSED",
      message: "closed",
      details: { status: "matured" },
    });
    expect(isBimaError(e)).toBe(true);
    expect(isBimaError(e, "DEPOSIT_CLOSED")).toBe(true);
    expect(isBimaError(e, "REVERTED")).toBe(false);
    expect(isBimaError(new Error("x"))).toBe(false);
  });

  it("exposes every documented code", () => {
    expect(ALL_ERROR_CODES).toHaveLength(28);
    expect(new Set(ALL_ERROR_CODES).size).toBe(ALL_ERROR_CODES.length);
    for (const c of ALL_ERROR_CODES) expect(BimaErrorCode[c]).toBe(c);
  });
});

describe("revert decoding", () => {
  it("decodes known custom errors", () => {
    const data = encodeErrorResult({ abi: escrowAbi, errorName: "ExceedsOutstanding" });
    expect(decodeRevertData(data)).toEqual({
      errorName: "ExceedsOutstanding",
      selector: data.slice(0, 10),
      args: [],
    });
    const v = encodeErrorResult({ abi: vaultAbi, errorName: "RedeemNotAllowed" });
    expect(decodeRevertData(v).errorName).toBe("RedeemNotAllowed");
  });

  it("keeps only the selector for unknown errors", () => {
    expect(decodeRevertData("0xdeadbeef00")).toEqual({ selector: "0xdeadbeef" });
    expect(decodeRevertData("0x")).toEqual({ selector: "0x" });
  });

  it("maps a raw RPC revert to REVERTED with selector", () => {
    const err = Object.assign(new Error("execution reverted"), { code: 3, data: "0x12345678" });
    const e = toBimaError(err);
    expect(e.code).toBe("REVERTED");
    expect(e.details).toEqual({ selector: "0x12345678" });
    expect(findRevertData({ cause: { data: { data: "0xabcdef01" } } })).toBe("0xabcdef01");
  });

  it("decodes a viem ContractFunctionRevertedError chain", () => {
    const data = encodeErrorResult({ abi: vaultAbi, errorName: "InsufficientLiquidity" });
    const inner = new ContractFunctionRevertedError({
      abi: vaultAbi,
      data,
      functionName: "redeem",
    });
    const outer = new BaseError("call failed", { cause: inner });
    const e = toBimaError(outer);
    expect(e.code).toBe("REVERTED");
    expect((e.details as { errorName?: string }).errorName).toBe("InsufficientLiquidity");
  });

  it("an empty revert is REVERTED with selector 0x", () => {
    const e = toBimaError(
      Object.assign(new Error("execution reverted"), { name: "ExecutionRevertedError" }),
    );
    expect(e.code).toBe("REVERTED");
    expect(e.details).toEqual({ selector: "0x" });
  });

  it("maps user rejection", () => {
    const rej = new UserRejectedRequestError(new Error("nope"));
    expect(isUserRejection(rej)).toBe(true);
    expect(toBimaError(rej).code).toBe("USER_REJECTED");
    expect(toBimaError({ code: 4001, message: "User denied" }).code).toBe("USER_REJECTED");
  });

  it("maps everything else to RPC_ERROR and passes BimaErrors through", () => {
    expect(toBimaError(new Error("socket hang up")).code).toBe("RPC_ERROR");
    expect(toBimaError("weird").code).toBe("RPC_ERROR");
    const b = new BimaError("VAULT_NOT_FOUND", "x");
    expect(toBimaError(b)).toBe(b);
  });
});
