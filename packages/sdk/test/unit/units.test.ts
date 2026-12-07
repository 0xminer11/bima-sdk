import { describe, expect, it } from "vitest";
import { isBimaError } from "../../src/errors/BimaError.js";
import { formatAmount, MAX_UINT256, parseAmount } from "../../src/units/index.js";

const invalid = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(isBimaError(e, "INVALID_AMOUNT")).toBe(true);
    return;
  }
  throw new Error("expected INVALID_AMOUNT");
};

describe("parseAmount", () => {
  it.each([
    ["1", 6, 1_000_000n],
    ["0.000001", 6, 1n],
    ["123.45", 6, 123_450_000n],
    ["0.00000001", 8, 1n],
    ["21000000", 8, 2_100_000_000_000_000n],
    ["0.01", 18, 10_000_000_000_000_000n],
    ["70000", 18, 70_000n * 10n ** 18n], // 18-decimal USDC on BNB Chain
    ["1.000000000000000001", 18, 10n ** 18n + 1n],
    [" 5 ", 0, 5n],
    ["007.50", 2, 750n],
  ])("parses %s @%i", (s, d, want) => {
    expect(parseAmount(s, d)).toBe(want);
  });

  it("is exact for values far beyond 2^53", () => {
    expect(parseAmount("123456789012345678901234567890.123456789012345678", 18)).toBe(
      123456789012345678901234567890123456789012345678n,
    );
  });

  it.each([
    "",
    "  ",
    "-1",
    "abc",
    "1e6",
    "1,5",
    "0x10",
    ".5",
    "1.",
    "+1",
    "NaN",
    "Infinity",
    "1 000",
  ])("rejects %j", (s) => invalid(() => parseAmount(s, 18)));

  it("rejects zero", () => {
    invalid(() => parseAmount("0", 6));
    invalid(() => parseAmount("0.000", 6));
  });

  it("rejects more fraction digits than decimals", () => {
    invalid(() => parseAmount("0.0000001", 6));
    invalid(() => parseAmount("1.000000001", 8));
    invalid(() => parseAmount("1.5", 0));
  });

  it("rejects values above uint256", () => {
    expect(parseAmount(MAX_UINT256.toString(), 0)).toBe(MAX_UINT256);
    invalid(() => parseAmount((MAX_UINT256 + 1n).toString(), 0));
    invalid(() => parseAmount(MAX_UINT256.toString(), 1));
  });

  it("rejects non-strings and bad decimals", () => {
    invalid(() => parseAmount(5 as unknown as string, 6));
    invalid(() => parseAmount("1", -1));
    invalid(() => parseAmount("1", 1.5));
  });
});

describe("formatAmount", () => {
  it.each([
    [1_000_000n, 6, "1"],
    [1n, 6, "0.000001"],
    [123_450_000n, 6, "123.45"],
    [1n, 8, "0.00000001"],
    [10n ** 18n + 1n, 18, "1.000000000000000001"],
    [0n, 18, "0"],
    [-1_500_000n, 6, "-1.5"],
    [42n, 0, "42"],
  ])("formats %s @%i", (v, d, want) => {
    expect(formatAmount(v, d)).toBe(want);
  });

  it("truncates, never rounds", () => {
    expect(formatAmount(1_999_999n, 6, { maxFractionDigits: 2 })).toBe("1.99");
    expect(formatAmount(999n, 6, { maxFractionDigits: 2 })).toBe("0");
  });

  it("pads when asked", () => {
    expect(formatAmount(1_500_000n, 6, { padFraction: true })).toBe("1.500000");
  });

  it("round-trips at 6/8/18 decimals", () => {
    for (const d of [6, 8, 18]) {
      for (const s of ["1", "0.1", "123.456", "99999999.5"]) {
        expect(formatAmount(parseAmount(s, d), d)).toBe(s);
      }
    }
  });
});
