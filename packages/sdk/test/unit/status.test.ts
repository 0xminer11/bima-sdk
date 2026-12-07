import { describe, expect, it } from "vitest";
import { isBimaError } from "../../src/errors/BimaError.js";
import {
  computeVaultState,
  type LoanTerms,
  matchesFilter,
  type StatusInput,
} from "../../src/status/index.js";
import type { VaultFilter } from "../../src/types.js";

const T0 = 1_800_000_000;
const DEPOSIT = 10 * 86400;
const GRACE = 2 * 86400;
const DURATION = 30 * 86400;
const depositClosesAt = T0 + DEPOSIT;
const acceptBy = depositClosesAt + GRACE;
const START = acceptBy - 3600;
const maturesAt = START + DURATION;

const loan = (o: Partial<LoanTerms> = {}): LoanTerms => ({
  minDeposit: 10n,
  minRedeem: 10n,
  maxCapacity: 1000n,
  minCapacity: 100n,
  outstandingPrincipal: 0n,
  drawableFunds: 0n,
  startTime: 0n,
  termsSetTime: BigInt(T0),
  duration: BigInt(DURATION),
  depositPeriod: BigInt(DEPOSIT),
  acceptGracePeriod: BigInt(GRACE),
  ...o,
});

const input = (o: Partial<StatusInput> = {}): StatusInput => ({
  loanState: 1,
  loan: loan(),
  funded: false,
  isClaimAllowed: false,
  repaidAt: 0n,
  reclaimGracePeriod: 30n * 86400n,
  now: T0 + 1,
  isPaused: false,
  ...o,
});
const ongoing = (o: Partial<StatusInput> = {}) =>
  input({ loanState: 2, loan: loan({ startTime: BigInt(START) }), ...o });

describe("computeVaultState: every branch", () => {
  it("Initialized → upcoming", () => {
    const s = computeVaultState(input({ loanState: 0 }));
    expect(s.status).toBe("upcoming");
    expect(s.can).toEqual({ deposit: false, claim: false, repay: false, redeem: false });
  });

  it("TermsSet in window → deposit-open (can.deposit)", () => {
    const s = computeVaultState(input());
    expect(s.status).toBe("deposit-open");
    expect(s.can.deposit).toBe(true);
    expect(s.deadlines).toEqual({ depositClosesAt, acceptBy });
  });

  it("TermsSet after the window → awaiting-acceptance, then acceptance-expired", () => {
    expect(computeVaultState(input({ now: depositClosesAt + 100 })).status).toBe(
      "awaiting-acceptance",
    );
    expect(computeVaultState(input({ now: acceptBy + 100 })).status).toBe("acceptance-expired");
  });

  it("Ongoing & !funded → awaiting-funding", () => {
    const s = computeVaultState(ongoing({ now: START + 10 }));
    expect(s.status).toBe("awaiting-funding");
    expect(s.can.claim).toBe(false);
  });

  it("Ongoing & !funded stays awaiting-funding even after maturity", () => {
    expect(computeVaultState(ongoing({ now: maturesAt + 10 })).status).toBe("awaiting-funding");
  });

  it("Ongoing & funded & isClaimAllowed → claim-open", () => {
    const s = computeVaultState(ongoing({ funded: true, isClaimAllowed: true, now: START + 10 }));
    expect(s.status).toBe("claim-open");
    expect(s.can).toEqual({ deposit: false, claim: true, repay: false, redeem: false });
    expect(s.deadlines.maturesAt).toBe(maturesAt);
  });

  it("Ongoing & funded & !isClaimAllowed → awaiting-funding (fail closed)", () => {
    expect(
      computeVaultState(ongoing({ funded: true, isClaimAllowed: false, now: START + 10 })).status,
    ).toBe("awaiting-funding");
  });

  it("OngoingDynamic behaves as ongoing", () => {
    expect(
      computeVaultState(
        ongoing({ loanState: 3, funded: true, isClaimAllowed: true, now: START + 1 }),
      ).status,
    ).toBe("claim-open");
  });

  it("Ongoing & funded & matured → matured, repay open, claim can stay true", () => {
    const s = computeVaultState(ongoing({ funded: true, isClaimAllowed: true, now: maturesAt }));
    expect(s.status).toBe("matured");
    expect(s.can).toEqual({ deposit: false, claim: true, repay: true, redeem: false });
  });

  it.each([
    [4, "rejected", false],
    [5, "repaid", true],
    [7, "default-covered", false],
  ] as const)("loanState %i → redeem-open (%s)", (loanState, reason, repay) => {
    const s = computeVaultState(input({ loanState, now: maturesAt + 10 }));
    expect(s.status).toBe("redeem-open");
    expect(s.redeemReason).toBe(reason);
    expect(s.can.redeem).toBe(true);
    expect(s.can.repay).toBe(repay);
    expect(s.can.deposit || s.can.claim).toBe(false);
  });

  it("InDefault → defaulted, nothing allowed", () => {
    const s = computeVaultState(input({ loanState: 6 }));
    expect(s.status).toBe("defaulted");
    expect(s.can).toEqual({ deposit: false, claim: false, repay: false, redeem: false });
  });

  it("unknown loan state is rejected", () => {
    for (const bad of [8, -1, 2.5]) {
      try {
        computeVaultState(input({ loanState: bad }));
        throw new Error("no throw");
      } catch (e) {
        expect(isBimaError(e, "VAULT_UNVERIFIED")).toBe(true);
      }
    }
  });
});

describe("computeVaultState: exact boundaries (block time)", () => {
  it.each([
    [depositClosesAt, "deposit-open"],
    [depositClosesAt + 1, "awaiting-acceptance"],
    [acceptBy, "awaiting-acceptance"],
    [acceptBy + 1, "acceptance-expired"],
  ])("TermsSet at now=%i → %s", (now, want) => {
    expect(computeVaultState(input({ now })).status).toBe(want);
  });

  it("maturesAt - 1 → claim-open; maturesAt → matured", () => {
    const at = (now: number) =>
      computeVaultState(ongoing({ funded: true, isClaimAllowed: true, now }));
    expect(at(maturesAt - 1).status).toBe("claim-open");
    expect(at(maturesAt - 1).can.repay).toBe(false);
    expect(at(maturesAt).status).toBe("matured");
    expect(at(maturesAt).can.repay).toBe(true);
  });

  it("no maturesAt while startTime is 0", () => {
    const s = computeVaultState(
      input({ loanState: 2, funded: true, isClaimAllowed: true, now: T0 + 10 ** 8 }),
    );
    expect(s.deadlines.maturesAt).toBeUndefined();
    expect(s.status).toBe("claim-open");
    expect(s.can.repay).toBe(false);
  });
});

describe("capacity, pause, reclaim", () => {
  it("filled = drawable + outstanding; remaining floors at 0", () => {
    const s = computeVaultState(
      input({ loan: loan({ drawableFunds: 60n, outstandingPrincipal: 40n }) }),
    );
    expect(s.capacity).toEqual({
      max: 1000n,
      min: 100n,
      filled: 100n,
      remaining: 900n,
      minMet: true,
      isFull: false,
    });
    const over = computeVaultState(input({ loan: loan({ drawableFunds: 1200n }) }));
    expect(over.capacity.remaining).toBe(0n);
    expect(over.capacity.isFull).toBe(true);
    expect(computeVaultState(input({ loan: loan({ drawableFunds: 99n }) })).capacity.minMet).toBe(
      false,
    );
  });

  it("a full vault is deposit-open but can.deposit is false (excluded from the deposit-open filter)", () => {
    const s = computeVaultState(input({ loan: loan({ drawableFunds: 1000n }) }));
    expect(s.status).toBe("deposit-open");
    expect(s.can.deposit).toBe(false);
    expect(matchesFilter(s, ["deposit-open"])).toBe(false);
  });

  it("a paused vault can't deposit", () => {
    const s = computeVaultState(input({ isPaused: true }));
    expect(s.can.deposit).toBe(false);
  });

  it("reclaimAfter = repaidAt + reclaimGracePeriod", () => {
    const s = computeVaultState(
      input({ loanState: 5, repaidAt: 2_000_000_000n, reclaimGracePeriod: 100n }),
    );
    expect(s.deadlines.reclaimAfter).toBe(2_000_000_100);
    expect(computeVaultState(input()).deadlines.reclaimAfter).toBeUndefined();
  });
});

describe("matchesFilter", () => {
  const states = {
    depositOpen: computeVaultState(input()),
    awaiting: computeVaultState(input({ now: depositClosesAt + 1 })),
    expired: computeVaultState(input({ now: acceptBy + 1 })),
    claim: computeVaultState(ongoing({ funded: true, isClaimAllowed: true, now: START + 1 })),
    maturedClaim: computeVaultState(
      ongoing({ funded: true, isClaimAllowed: true, now: maturesAt }),
    ),
    redeem: computeVaultState(input({ loanState: 5 })),
    defaulted: computeVaultState(input({ loanState: 6 })),
  };
  const match = (f: VaultFilter[]) =>
    Object.entries(states)
      .filter(([, s]) => matchesFilter(s, f))
      .map(([k]) => k);

  it("maps each filter", () => {
    expect(match(["deposit-open"])).toEqual(["depositOpen"]);
    expect(match(["loan-not-accepted"])).toEqual(["awaiting", "expired"]);
    expect(match(["claim-open"])).toEqual(["claim", "maturedClaim"]);
    expect(match(["redeem-open"])).toEqual(["redeem"]);
  });

  it("combines as OR; empty matches everything", () => {
    expect(match(["deposit-open", "redeem-open"])).toEqual(["depositOpen", "redeem"]);
    expect(match([])).toHaveLength(Object.keys(states).length);
    expect(matchesFilter(states.redeem, ["bogus" as VaultFilter])).toBe(false);
  });
});
