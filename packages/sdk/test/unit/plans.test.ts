import { decodeFunctionData, type Hex } from "viem";
import { describe, expect, it, vi } from "vitest";
import { erc20Abi, escrowAbi, vaultAbi } from "../../src/abis/index.js";
import { isBimaError } from "../../src/errors/BimaError.js";
import type { TxPlan } from "../../src/types.js";
import { A, DAY, E18, makeWorld, type WorldState } from "../helpers/world.js";

async function codeOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return isBimaError(e) ? e.code : `non-bima:${String(e)}`;
  }
  return "no-throw";
}

const dec = (abi: typeof vaultAbi | typeof escrowAbi | typeof erc20Abi, data: Hex) =>
  decodeFunctionData({ abi, data }) as { functionName: string; args: readonly unknown[] };

const kinds = (p: TxPlan) => p.steps.map((s) => s.kind);

/** Ongoing, funded, claimable vault (started yesterday, matures in 29 days). */
function ongoing(s: WorldState, now: number) {
  s.loanState = 2;
  s.funded = true;
  s.isClaimAllowed = true;
  s.loan.termsSetTime = BigInt(now - 20 * DAY);
  s.loan.startTime = BigInt(now - DAY);
}
/** Matured: started 31 days ago; borrower hasn't repaid. */
function matured(s: WorldState, now: number) {
  ongoing(s, now);
  s.loan.termsSetTime = BigInt(now - 50 * DAY);
  s.loan.startTime = BigInt(now - 31 * DAY);
}
/** Repaid by the borrower. */
function repaid(s: WorldState, now: number) {
  matured(s, now);
  s.loanState = 5;
  s.repaidAt = BigInt(now - DAY);
}

describe("tx.deposit (F1)", () => {
  it("approve + deposit with exact amounts, preview and warnings", async () => {
    const onPlanBuilt = vi.fn();
    const w = makeWorld(undefined, { hooks: { onPlanBuilt } });
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "0.5" });
    expect(kinds(plan)).toEqual(["approve", "deposit"]);
    const [approve, deposit] = plan.steps;
    expect(approve!.to).toBe(A.collateral);
    expect(dec(erc20Abi, approve!.data)).toEqual({
      functionName: "approve",
      args: [A.vault, E18 / 2n],
    });
    expect(approve!.gasFallback).toBe(60_000n);
    expect(approve!.dependsOnPrevious).toBe(false);
    expect(deposit!.to).toBe(A.vault);
    expect(dec(vaultAbi, deposit!.data)).toEqual({
      functionName: "deposit",
      args: [E18 / 2n, A.user],
    });
    expect(deposit!.gasFallback).toBe(200_000n);
    expect(deposit!.dependsOnPrevious).toBe(true);
    for (const s of plan.steps) {
      expect(s).toMatchObject({ chainId: 10143, from: A.user, value: 0n });
      expect(s.description.length).toBeGreaterThan(5);
    }
    expect(plan).toMatchObject({
      action: "deposit",
      vaultId: w.vaultId,
      chainId: 10143,
      account: A.user,
      preview: { sharesOut: E18 / 2n },
      warnings: ["PRICE_DISPLAY_ONLY"],
      builtAt: { blockNumber: w.chain.blockNumber, blockTimestamp: w.chain.timestamp },
      expiresAt: w.chain.timestamp + 120,
      input: { amount: "0.5" },
    });
    expect(onPlanBuilt).toHaveBeenCalledWith(plan);
  });

  it("skips the approval when the allowance already covers the amount", async () => {
    const w = makeWorld((s) => (s.collateralAllowance = E18));
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    expect(kinds(plan)).toEqual(["deposit"]);
    expect(plan.steps[0]!.dependsOnPrevious).toBe(false);
  });

  it("checks preconditions in order", async () => {
    const run = async (mutate: (s: WorldState, now: number) => void, amount = "1") => {
      const w = makeWorld();
      mutate(w.state, w.chain.timestamp);
      return codeOf(w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount }));
    };
    expect(await run(() => {}, "abc")).toBe("INVALID_AMOUNT");
    expect(await run(() => {}, "0")).toBe("INVALID_AMOUNT");
    expect(await run(() => {}, "0.0000000000000000001")).toBe("INVALID_AMOUNT");
    expect(await run((s, now) => (s.loan.termsSetTime = BigInt(now - 11 * DAY)))).toBe(
      "DEPOSIT_CLOSED",
    );
    expect(await run((s) => (s.loanState = 2))).toBe("DEPOSIT_CLOSED");
    // window closed AND below min → DEPOSIT_CLOSED first
    expect(await run((s, now) => (s.loan.termsSetTime = BigInt(now - 11 * DAY)), "0.001")).toBe(
      "DEPOSIT_CLOSED",
    );
    expect(await run(() => {}, "0.001")).toBe("BELOW_MIN_DEPOSIT");
    expect(await run((s) => (s.maxDeposit = E18 / 2n))).toBe("ABOVE_MAX_DEPOSIT");
    expect(await run((s) => (s.maxDeposit = 0n))).toBe("ABOVE_MAX_DEPOSIT"); // paused / full
    expect(await run((s) => (s.collateralBalance = E18 / 2n))).toBe("INSUFFICIENT_BALANCE");
    // below min AND above balance → BELOW_MIN_DEPOSIT first
    expect(await run((s) => (s.collateralBalance = 0n), "0.001")).toBe("BELOW_MIN_DEPOSIT");
  });

  it("rejects invalid accounts", async () => {
    const w = makeWorld();
    expect(
      await codeOf(
        w.client.tx.deposit({ vaultId: w.vaultId, account: "0xnope" as never, amount: "1" }),
      ),
    ).toBe("INVALID_ADDRESS");
    expect(
      await codeOf(
        w.client.tx.deposit({
          vaultId: w.vaultId,
          account: "0x0000000000000000000000000000000000000000",
          amount: "1",
        }),
      ),
    ).toBe("INVALID_ADDRESS");
  });

  it("parses at the collateral's on-chain decimals (8)", async () => {
    const w = makeWorld((s) => {
      s.decimals.collateral = 8;
      s.loan.minDeposit = 1_000n;
      s.collateralBalance = 10n ** 8n;
    });
    const plan = await w.client.tx.deposit({
      vaultId: w.vaultId,
      account: A.user,
      amount: "0.00001",
    });
    expect(dec(vaultAbi, plan.steps[1]!.data).args[0]).toBe(1_000n);
    expect(
      await codeOf(
        w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "0.000000001" }),
      ),
    ).toBe("INVALID_AMOUNT");
  });
});

describe("tx.claim (F2)", () => {
  it("approves exactly the wallet shares then claims; always warns", async () => {
    const w = makeWorld((s) => {
      ongoing(s, 1_800_000_000);
      s.walletShares = 3n * E18;
      s.pending = 1_000n * E18;
    });
    const plan = await w.client.tx.claim({ vaultId: w.vaultId, account: A.user });
    expect(kinds(plan)).toEqual(["approve", "claim"]);
    expect(plan.steps[0]!.to).toBe(A.vault);
    expect(dec(erc20Abi, plan.steps[0]!.data).args).toEqual([A.escrow, 3n * E18]);
    expect(plan.steps[1]!.to).toBe(A.escrow);
    expect(dec(escrowAbi, plan.steps[1]!.data).functionName).toBe("claim");
    expect(plan.steps[1]!.gasFallback).toBe(250_000n);
    expect(plan.preview).toEqual({ loanOut: 1_000n * E18 });
    expect(plan.warnings).toEqual(["CLAIM_LOCKS_ALL_SHARES"]);
  });

  it("no approval with only escrow-locked shares, or when allowance suffices", async () => {
    const w = makeWorld((s) => {
      ongoing(s, 1_800_000_000);
      s.lockedShares = E18;
      s.pending = 5n;
    });
    expect(kinds(await w.client.tx.claim({ vaultId: w.vaultId, account: A.user }))).toEqual([
      "claim",
    ]);
    w.state.walletShares = E18;
    w.state.shareAllowance = E18;
    expect(kinds(await w.client.tx.claim({ vaultId: w.vaultId, account: A.user }))).toEqual([
      "claim",
    ]);
  });

  it("claim stays possible after maturity", async () => {
    const w = makeWorld((s) => {
      matured(s, 1_800_000_000);
      s.pending = 5n;
    });
    const plan = await w.client.tx.claim({ vaultId: w.vaultId, account: A.user });
    expect(kinds(plan)).toEqual(["claim"]);
  });

  it("CLAIM_NOT_OPEN before NOTHING_TO_CLAIM", async () => {
    const run = async (m: (s: WorldState) => void) => {
      const w = makeWorld((s) => {
        ongoing(s, 1_800_000_000);
        s.pending = 5n;
        m(s);
      });
      return codeOf(w.client.tx.claim({ vaultId: w.vaultId, account: A.user }));
    };
    expect(await run((s) => (s.funded = false))).toBe("CLAIM_NOT_OPEN");
    expect(await run((s) => (s.isClaimAllowed = false))).toBe("CLAIM_NOT_OPEN");
    expect(await run((s) => (s.isClaimAllowed = "revert"))).toBe("CLAIM_NOT_OPEN"); // older escrows: fail closed
    expect(await run((s) => (s.loanState = 1))).toBe("CLAIM_NOT_OPEN");
    expect(await run((s) => ((s.loanState = 1), (s.pending = 0n)))).toBe("CLAIM_NOT_OPEN");
    expect(await run((s) => (s.pending = 0n))).toBe("NOTHING_TO_CLAIM");
  });
});

describe("tx.repay (F3)", () => {
  it("max: approve + repay everything owed; preview pro-rata shares; reclaim warning", async () => {
    const w = makeWorld((s) => {
      repaid(s, 1_800_000_000);
      s.owed = 1_000n * E18;
      s.lockedShares = 2n * E18;
      s.loanTokenBalance = 5_000n * E18;
    });
    const plan = await w.client.tx.repay({ vaultId: w.vaultId, account: A.user });
    expect(kinds(plan)).toEqual(["approve", "repay"]);
    expect(plan.steps[0]!.to).toBe(A.loanToken);
    expect(dec(erc20Abi, plan.steps[0]!.data).args).toEqual([A.escrow, 1_000n * E18]);
    expect(dec(escrowAbi, plan.steps[1]!.data)).toEqual({
      functionName: "repay",
      args: [1_000n * E18],
    });
    expect(plan.steps[1]!.gasFallback).toBe(180_000n);
    expect(plan.preview).toEqual({ repayIn: 1_000n * E18, sharesReturned: 2n * E18 });
    expect(plan.warnings).toEqual(["RECLAIM_DEADLINE"]);
    expect(plan.deadlines?.reclaimAfter).toBe(1_800_000_000 - DAY + 30 * DAY);
  });

  it("partial repay returns shares pro-rata, rounded down", async () => {
    const w = makeWorld((s) => {
      matured(s, 1_800_000_000);
      s.owed = 3n;
      s.lockedShares = 10n;
      s.loanTokenBalance = 3n;
      s.loanTokenAllowance = 10n;
      s.decimals.loanToken = 0;
    });
    const plan = await w.client.tx.repay({ vaultId: w.vaultId, account: A.user, amount: "1" });
    expect(kinds(plan)).toEqual(["repay"]);
    expect(plan.preview).toEqual({ repayIn: 1n, sharesReturned: 3n });
    expect(plan.warnings).toEqual([]); // borrower hasn't repaid yet → no reclaim deadline
  });

  it("checks preconditions in order", async () => {
    const run = async (m: (s: WorldState) => void, amount?: string) => {
      const w = makeWorld((s) => {
        matured(s, 1_800_000_000);
        s.owed = 100n * E18;
        s.loanTokenBalance = 100n * E18;
        m(s);
      });
      return codeOf(
        w.client.tx.repay({ vaultId: w.vaultId, account: A.user, ...(amount ? { amount } : {}) }),
      );
    };
    expect(await run((s) => ongoing(s, 1_800_000_000))).toBe("REPAY_NOT_OPEN"); // not matured
    expect(await run((s) => (s.loanState = 4))).toBe("REPAY_NOT_OPEN"); // rejected
    expect(await run((s) => (s.loanState = 7))).toBe("REPAY_NOT_OPEN"); // default covered
    expect(await run((s) => (s.owed = 0n))).toBe("NOTHING_TO_REPAY");
    expect(await run(() => {}, "-1")).toBe("INVALID_AMOUNT");
    expect(await run(() => {}, "100.000000000000000001")).toBe("ABOVE_OUTSTANDING");
    expect(await run((s) => (s.loanTokenBalance = 1n))).toBe("INSUFFICIENT_BALANCE");
    expect(await run(() => {}, "100")).toBe("no-throw");
  });

  it("18-decimal USDC (BNB Chain) amounts are exact", async () => {
    const w = makeWorld((s) => {
      matured(s, 1_800_000_000);
      s.owed = 69_999_999_999_999_999_999_999n;
      s.loanTokenBalance = 70_000n * E18;
    });
    const plan = await w.client.tx.repay({
      vaultId: w.vaultId,
      account: A.user,
      amount: "69999.999999999999999999",
    });
    expect(plan.preview.repayIn).toBe(69_999_999_999_999_999_999_999n);
  });
});

describe("tx.redeem (F4)", () => {
  it("no debt, redeem open: requestRedeem + redeem for all wallet shares", async () => {
    const w = makeWorld((s) => {
      repaid(s, 1_800_000_000);
      s.walletShares = 2n * E18;
    });
    const plan = await w.client.tx.redeem({ vaultId: w.vaultId, account: A.user });
    expect(kinds(plan)).toEqual(["requestRedeem", "redeem"]);
    const [rq, rd] = plan.steps;
    expect(rq!.to).toBe(A.vault);
    expect(dec(vaultAbi, rq!.data)).toEqual({
      functionName: "requestRedeem",
      args: [2n * E18, A.user, A.user],
    });
    expect(rq!.dependsOnPrevious).toBe(false);
    expect(rq!.gasFallback).toBe(250_000n);
    expect(dec(vaultAbi, rd!.data)).toEqual({
      functionName: "redeem",
      args: [2n * E18, A.user, A.user],
    });
    expect(rd!.dependsOnPrevious).toBe(true);
    expect(rd!.gasFallback).toBe(200_000n);
    expect(plan.preview).toEqual({ collateralOut: 2n * E18 });
    expect(plan.warnings).toEqual([]);
    expect(plan.input).toEqual({ shares: "max" });
  });

  it("skips requestRedeem when maxRedeem already covers n", async () => {
    const w = makeWorld((s) => {
      s.loanState = 4; // rejected
      s.walletShares = 2n * E18;
      s.maxRedeem = 2n * E18;
    });
    const plan = await w.client.tx.redeem({ vaultId: w.vaultId, account: A.user });
    expect(kinds(plan)).toEqual(["redeem"]);
    expect(plan.steps[0]!.dependsOnPrevious).toBe(false);
  });

  it("borrowed + repaid vault: approve + repay(owed) + requestRedeem + redeem of wallet+locked", async () => {
    const w = makeWorld((s) => {
      repaid(s, 1_800_000_000);
      s.owed = 500n * E18;
      s.lockedShares = E18;
      s.walletShares = 0n;
      s.loanTokenBalance = 500n * E18;
    });
    const plan = await w.client.tx.redeem({ vaultId: w.vaultId, account: A.user });
    expect(kinds(plan)).toEqual(["approve", "repay", "requestRedeem", "redeem"]);
    expect(dec(escrowAbi, plan.steps[1]!.data).args).toEqual([500n * E18]);
    expect(dec(vaultAbi, plan.steps[2]!.data).args[0]).toBe(E18);
    expect(plan.steps.map((s) => s.dependsOnPrevious)).toEqual([false, true, true, true]);
    expect(plan.preview).toEqual({ collateralOut: E18, repayIn: 500n * E18, sharesReturned: E18 });
    expect(plan.warnings).toEqual(["RECLAIM_DEADLINE"]);
  });

  it("matured but borrower hasn't repaid: repay steps only + REDEEM_NOT_OPEN_YET", async () => {
    const w = makeWorld((s) => {
      matured(s, 1_800_000_000);
      s.owed = 10n * E18;
      s.lockedShares = E18;
      s.loanTokenBalance = 10n * E18;
      s.loanTokenAllowance = 10n * E18;
    });
    const plan = await w.client.tx.redeem({ vaultId: w.vaultId, account: A.user });
    expect(kinds(plan)).toEqual(["repay"]);
    expect(plan.warnings).toEqual(["REDEEM_NOT_OPEN_YET"]);
    expect(plan.preview).toEqual({ repayIn: 10n * E18, sharesReturned: E18 });
  });

  it("InDefaultClaims with debt: no repay, redeem wallet shares only", async () => {
    const w = makeWorld((s) => {
      matured(s, 1_800_000_000);
      s.loanState = 7;
      s.owed = 10n * E18;
      s.lockedShares = E18; // seized, not redeemable
      s.walletShares = E18 / 2n;
    });
    const plan = await w.client.tx.redeem({ vaultId: w.vaultId, account: A.user });
    expect(kinds(plan)).toEqual(["requestRedeem", "redeem"]);
    expect(dec(vaultAbi, plan.steps[1]!.data).args[0]).toBe(E18 / 2n);
    expect(plan.preview.repayIn).toBeUndefined();
  });

  it("InDefaultClaims with debt and no wallet shares → NOTHING_TO_REDEEM", async () => {
    const w = makeWorld((s) => {
      s.loanState = 7;
      s.owed = 10n;
      s.lockedShares = E18;
    });
    expect(await codeOf(w.client.tx.redeem({ vaultId: w.vaultId, account: A.user }))).toBe(
      "NOTHING_TO_REDEEM",
    );
  });

  it("explicit shares: partial redeem with valid remainder", async () => {
    const w = makeWorld((s) => {
      s.loanState = 4;
      s.walletShares = E18;
    });
    const plan = await w.client.tx.redeem({ vaultId: w.vaultId, account: A.user, shares: "0.5" });
    expect(dec(vaultAbi, plan.steps.at(-1)!.data).args[0]).toBe(E18 / 2n);
    expect(plan.input).toEqual({ shares: "0.5" });
  });

  it("checks preconditions in order", async () => {
    const run = async (m: (s: WorldState) => void, shares?: string) => {
      const w = makeWorld((s) => {
        s.loanState = 5;
        s.walletShares = E18;
        m(s);
      });
      return codeOf(
        w.client.tx.redeem({ vaultId: w.vaultId, account: A.user, ...(shares ? { shares } : {}) }),
      );
    };
    // owed > 0 with neither repay nor redeem open
    expect(await run((s) => ((s.loanState = 2), (s.owed = 1n)))).toBe("REPAY_NOT_OPEN");
    expect(await run((s) => ((s.loanState = 6), (s.owed = 1n)))).toBe("REPAY_NOT_OPEN");
    // nothing owed, redeem not open
    expect(await run((s) => (s.loanState = 1))).toBe("REDEEM_NOT_OPEN");
    expect(await run((s) => (s.loanState = 6))).toBe("REDEEM_NOT_OPEN");
    // repay balance precondition applies to the prepended repay
    expect(await run((s) => ((s.owed = 5n), (s.loanTokenBalance = 1n)))).toBe(
      "INSUFFICIENT_BALANCE",
    );
    expect(await run((s) => (s.walletShares = 0n))).toBe("NOTHING_TO_REDEEM");
    expect(await run((s) => (s.walletShares = 0n), "1")).toBe("NOTHING_TO_REDEEM");
    expect(await run(() => {}, "abc")).toBe("INVALID_AMOUNT");
    expect(await run(() => {}, "0")).toBe("INVALID_AMOUNT");
    expect(await run(() => {}, "2")).toBe("INSUFFICIENT_BALANCE");
    expect(await run(() => {}, "0.001")).toBe("BELOW_MIN_REDEEM"); // minRedeem = 0.01
    expect(await run((s) => (s.loan.minRedeem = 0n), "0.000000000000000001")).toBe(
      "BELOW_MIN_REDEEM",
    ); // MIN_AMOUNT
    expect(await run(() => {}, "0.995")).toBe("INVALID_REMAINDER"); // leaves 0.005 < 0.01
    expect(await run(() => {}, "0.99")).toBe("no-throw"); // leaves exactly minRedeem
    expect(await run(() => {}, "1")).toBe("no-throw");
  });

  it("MIN_AMOUNT applies even when minRedeem is lower", async () => {
    const w = makeWorld((s) => {
      s.loanState = 5;
      s.walletShares = 9_999n;
      s.loan.minRedeem = 1n;
    });
    expect(await codeOf(w.client.tx.redeem({ vaultId: w.vaultId, account: A.user }))).toBe(
      "BELOW_MIN_REDEEM",
    );
    w.state.walletShares = 10_000n;
    expect(await codeOf(w.client.tx.redeem({ vaultId: w.vaultId, account: A.user }))).toBe(
      "no-throw",
    );
  });
});
