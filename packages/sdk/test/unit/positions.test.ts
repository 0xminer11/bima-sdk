import { describe, expect, it } from "vitest";
import {
  derivePosition,
  hasPosition,
  loanStatusOf,
  type UserReads,
} from "../../src/positions/index.js";

const reads = (o: Partial<UserReads> = {}): UserReads => ({
  walletShares: 0n,
  lockedShares: 0n,
  redeemableShares: 0n,
  claimable: 0n,
  owed: 0n,
  collateralBalance: 0n,
  repaidFlag: false,
  ...o,
});
const can = (
  o: Partial<{ deposit: boolean; claim: boolean; repay: boolean; redeem: boolean }> = {},
) => ({
  deposit: false,
  claim: false,
  repay: false,
  redeem: false,
  ...o,
});

describe("loanStatus (checked in order)", () => {
  it.each([
    [{ owed: 5n, walletShares: 1n }, "partial"],
    [{ owed: 5n, walletShares: 1n, repaidFlag: true }, "partial"],
    [{ owed: 5n }, "outstanding"],
    [{ owed: 5n, repaidFlag: true }, "outstanding"],
    [{ repaidFlag: true, walletShares: 3n }, "repaid"],
    [{ walletShares: 3n }, "none"],
    [{}, "none"],
  ] as const)("%o → %s", (o, want) => {
    expect(loanStatusOf(reads(o))).toBe(want);
  });
});

describe("actionNeeded", () => {
  it.each([
    [can({ claim: true }), { claimable: 1n }, true],
    [can({ claim: true }), {}, false],
    [can({ claim: false }), { claimable: 1n }, false],
    [can({ repay: true }), { owed: 1n }, true],
    [can({ repay: false }), { owed: 1n }, false],
    [can({ redeem: true }), { walletShares: 1n }, true],
    [can({ redeem: true }), { lockedShares: 1n }, true],
    [can({ redeem: true }), {}, false],
    [can({ deposit: true }), { collateralBalance: 10n }, false],
  ])("%o + %o → %s", (c, o, want) => {
    expect(derivePosition(reads(o), c).actionNeeded).toBe(want);
  });
});

describe("derivePosition / hasPosition", () => {
  it("copies reads and wraps USD as display-only", () => {
    const p = derivePosition(
      reads({ walletShares: 1n, redeemableShares: 2n, collateralBalance: 3n }),
      can(),
      12.5,
    );
    expect(p).toMatchObject({
      walletShares: 1n,
      redeemableShares: 2n,
      collateralBalance: 3n,
      loanStatus: "none",
    });
    expect(p.valueUsd).toEqual({ value: 12.5, source: "accountable" });
    expect(derivePosition(reads(), can()).valueUsd).toEqual({ value: null, source: "accountable" });
  });

  it("onlyMine: wallet + locked + owed > 0", () => {
    expect(hasPosition(undefined)).toBe(false);
    expect(hasPosition({ walletShares: 0n, lockedShares: 0n, owed: 0n })).toBe(false);
    expect(hasPosition({ walletShares: 1n, lockedShares: 0n, owed: 0n })).toBe(true);
    expect(hasPosition({ walletShares: 0n, lockedShares: 1n, owed: 0n })).toBe(true);
    expect(hasPosition({ walletShares: 0n, lockedShares: 0n, owed: 1n })).toBe(true);
  });
});
