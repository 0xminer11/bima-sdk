import { encodeErrorResult, encodeFunctionData, maxUint256 } from "viem";
import { describe, expect, it } from "vitest";
import { erc20Abi, escrowAbi, vaultAbi } from "../../src/abis/index.js";
import { getInternals } from "../../src/client.js";
import { isBimaError } from "../../src/errors/BimaError.js";
import type { TxPlan } from "../../src/types.js";
import { A, DAY, E18, makeWorld } from "../helpers/world.js";

function codeOfSync(fn: () => unknown) {
  try {
    fn();
  } catch (e) {
    return isBimaError(e) ? `${e.code}` : `non-bima:${String(e)}`;
  }
  return "no-throw";
}

async function depositPlan() {
  const w = makeWorld();
  const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
  return { w, plan };
}

async function redeemPlan() {
  const w = makeWorld((s) => {
    s.loanState = 5;
    s.repaidAt = BigInt(1_800_000_000 - DAY);
    s.owed = 5n * E18;
    s.lockedShares = E18;
    s.loanTokenBalance = 5n * E18;
  });
  const plan = await w.client.tx.redeem({ vaultId: w.vaultId, account: A.user });
  return { w, plan };
}

const clone = (p: TxPlan): TxPlan => structuredClone(p);

describe("tx.validate", () => {
  it("accepts untouched plans", async () => {
    const { w, plan } = await depositPlan();
    expect(() => w.client.tx.validate(plan)).not.toThrow();
    const r = await redeemPlan();
    expect(r.plan.steps.map((s) => s.kind)).toEqual([
      "approve",
      "repay",
      "requestRedeem",
      "redeem",
    ]);
    expect(() => r.w.client.tx.validate(r.plan)).not.toThrow();
  });

  const tamperCases: [string, (p: TxPlan) => void][] = [
    ["changed target", (p) => (p.steps[1]!.to = A.other)],
    ["changed approve token", (p) => (p.steps[0]!.to = A.loanToken)],
    [
      "changed spender",
      (p) =>
        (p.steps[0]!.data = encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [A.other, E18],
        })),
    ],
    [
      "unlimited approval",
      (p) =>
        (p.steps[0]!.data = encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [A.vault, maxUint256],
        })),
    ],
    [
      "approval not exact",
      (p) =>
        (p.steps[0]!.data = encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [A.vault, 2n * E18],
        })),
    ],
    [
      "receiver spoofed",
      (p) =>
        (p.steps[1]!.data = encodeFunctionData({
          abi: vaultAbi,
          functionName: "deposit",
          args: [E18, A.other],
        })),
    ],
    ["trailing calldata", (p) => (p.steps[1]!.data = `${p.steps[1]!.data}00`)],
    ["garbage calldata", (p) => (p.steps[1]!.data = "0xdeadbeef")],
    [
      "wrong function",
      (p) =>
        (p.steps[1]!.data = encodeFunctionData({
          abi: vaultAbi,
          functionName: "redeem",
          args: [E18, A.user, A.user],
        })),
    ],
    ["non-zero value", (p) => ((p.steps[1] as { value: bigint }).value = 1n)],
    ["value as number", (p) => ((p.steps[1] as unknown as { value: number }).value = 0)],
    ["step from", (p) => (p.steps[1]!.from = A.other)],
    ["step chainId", (p) => ((p.steps[1] as { chainId: number }).chainId = 56)],
    ["plan chainId", (p) => ((p as { chainId: number }).chainId = 143)],
    ["vaultId", (p) => ((p as { vaultId: string }).vaultId = `10143:${A.other.toLowerCase()}`)],
    ["expiresAt extended", (p) => (p.expiresAt += 3600)],
    ["extra step", (p) => p.steps.push({ ...p.steps[1]! })],
    ["reordered steps", (p) => p.steps.reverse()],
    ["no steps", (p) => (p.steps = [])],
    ["unknown kind", (p) => ((p.steps[1] as { kind: string }).kind = "transfer")],
    ["action swap", (p) => ((p as { action: string }).action = "claim")],
    ["bad account", (p) => ((p as { account: string }).account = "0x123")],
  ];

  it.each(tamperCases)("rejects %s with PLAN_TAMPERED", async (_n, mutate) => {
    const { w, plan } = await depositPlan();
    const p = clone(plan);
    mutate(p);
    expect(codeOfSync(() => w.client.tx.validate(p))).toBe("PLAN_TAMPERED");
  });

  it("rejects tampered redeem / claim / repay plans", async () => {
    const { w, plan } = await redeemPlan();
    const p1 = clone(plan);
    p1.steps[3]!.data = encodeFunctionData({
      abi: vaultAbi,
      functionName: "redeem",
      args: [E18, A.other, A.user],
    });
    expect(codeOfSync(() => w.client.tx.validate(p1))).toBe("PLAN_TAMPERED");
    const p2 = clone(plan);
    p2.steps[2]!.data = encodeFunctionData({
      abi: vaultAbi,
      functionName: "requestRedeem",
      args: [E18, A.user, A.other],
    });
    expect(codeOfSync(() => w.client.tx.validate(p2))).toBe("PLAN_TAMPERED");
    const p3 = clone(plan);
    p3.steps[1]!.data = encodeFunctionData({ abi: escrowAbi, functionName: "repay", args: [1n] });
    expect(codeOfSync(() => w.client.tx.validate(p3))).toBe("PLAN_TAMPERED");
    const p4 = clone(plan);
    p4.steps[1]!.to = A.vault;
    expect(codeOfSync(() => w.client.tx.validate(p4))).toBe("PLAN_TAMPERED");
  });

  it("rejects plans for vaults this client hasn't verified", async () => {
    const { plan } = await depositPlan();
    const other = makeWorld();
    expect(codeOfSync(() => other.client.tx.validate(plan))).toBe("PLAN_TAMPERED");
  });

  it("PLAN_EXPIRED after 120 s of block time", async () => {
    const { w, plan } = await depositPlan();
    // validate uses the last observed block time + elapsed local time
    w.chain.timestamp += 121;
    await w.client.vaults.get(w.vaultId); // observe the newer block
    expect(codeOfSync(() => w.client.tx.validate(plan))).toBe("PLAN_EXPIRED");
    expect(getInternals(w.client).estimatedBlockTime(10143)).toBeGreaterThanOrEqual(
      plan.expiresAt + 1,
    );
  });
});

describe("tx.simulate", () => {
  it("single step: eth_call success", async () => {
    const w = makeWorld((s) => (s.collateralAllowance = E18));
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    expect(await w.client.tx.simulate(plan)).toEqual({ status: "success", simulatedSteps: 1 });
  });

  it("single step: decodes a known revert", async () => {
    const w = makeWorld((s) => (s.collateralAllowance = E18));
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    w.chain.revert(
      A.vault,
      "deposit",
      encodeErrorResult({ abi: vaultAbi, errorName: "InsufficientAmount" }),
    );
    const r = await w.client.tx.simulate(plan);
    expect(r.status).toBe("revert");
    expect(r.failedStep).toBe(0);
    expect(r.error?.code).toBe("REVERTED");
    expect((r.error?.details as { errorName?: string }).errorName).toBe("InsufficientAmount");
  });

  it("single step: unknown revert keeps the raw selector", async () => {
    const w = makeWorld((s) => (s.collateralAllowance = E18));
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    w.chain.revert(A.vault, "deposit", "0x12345678");
    const r = await w.client.tx.simulate(plan);
    expect(r.error?.details).toEqual({ selector: "0x12345678" });
  });

  it("multi step without eth_simulateV1: simulates step 1 only → incomplete (never success)", async () => {
    const { w, plan } = await depositPlan();
    expect(plan.steps).toHaveLength(2);
    expect(await w.client.tx.simulate(plan)).toEqual({ status: "incomplete", simulatedSteps: 1 });
    w.chain.revert(A.collateral, "approve", "0x");
    const r = await w.client.tx.simulate(plan);
    expect(r).toMatchObject({ status: "revert", failedStep: 0 });
  });

  it("multi step with eth_simulateV1: success, or the failing step", async () => {
    const { w, plan } = await depositPlan();
    const ok = { returnData: `0x${"00".repeat(31)}01`, logs: [], gasUsed: "0x5208", status: "0x1" };
    const block = (calls: unknown[]) => [
      {
        number: "0x1",
        hash: `0x${"11".repeat(32)}`,
        timestamp: "0x1",
        gasLimit: "0x1",
        gasUsed: "0x1",
        baseFeePerGas: "0x1",
        feeRecipient: `0x${"00".repeat(20)}`,
        calls,
      },
    ];
    // viem appends one sentinel call to the batch, so the node answers N + 1 calls.
    const requested = (p: unknown) =>
      (p as [{ blockStateCalls: [{ calls: unknown[] }] }])[0].blockStateCalls[0].calls.length;
    w.chain.simulateV1 = (p) => block(Array.from({ length: requested(p) }, () => ok));
    expect(await w.client.tx.simulate(plan)).toEqual({ status: "success", simulatedSteps: 2 });

    const revertData = encodeErrorResult({ abi: vaultAbi, errorName: "InsufficientLiquidity" });
    const failed = {
      returnData: revertData,
      logs: [],
      gasUsed: "0x1",
      status: "0x0",
      error: { code: 3, message: "execution reverted", data: revertData },
    };
    w.chain.simulateV1 = (p) =>
      block(Array.from({ length: requested(p) }, (_, i) => (i === 1 ? failed : ok)));
    const r = await w.client.tx.simulate(plan);
    expect(r.status).toBe("revert");
    expect(r.failedStep).toBe(1);
    expect(r.error?.code).toBe("REVERTED");
    expect((r.error?.details as { errorName?: string }).errorName).toBe("InsufficientLiquidity");

    // A truncated answer is never reported as success.
    w.chain.simulateV1 = () => block([ok]);
    expect((await w.client.tx.simulate(plan)).status).toBe("incomplete");
  });

  it("refuses plans for unknown vaults", async () => {
    const { plan } = await depositPlan();
    await expect(makeWorld().client.tx.simulate(plan)).rejects.toMatchObject({
      code: "VAULT_NOT_FOUND",
    });
  });
});

describe("vaults.list / get with an account", () => {
  it("adds the user position, valueUsd from /overview, filters and onlyMine", async () => {
    const w = makeWorld((s) => {
      s.walletShares = 2n * E18;
      s.maxRedeem = 0n;
      s.collateralBalance = 7n;
    });
    const [v] = await w.client.vaults.list({ account: A.user });
    expect(v!.user).toMatchObject({
      walletShares: 2n * E18,
      lockedShares: 0n,
      collateralBalance: 7n,
      loanStatus: "none",
      actionNeeded: false,
      valueUsd: { value: 99.5, source: "accountable" },
    });
    expect(
      w.fetchCalls.some((u) =>
        u.includes(`/loan/42/overview?user_address=${A.user.toLowerCase()}`),
      ),
    ).toBe(true);
    expect(await w.client.vaults.list({ account: A.user, onlyMine: true })).toHaveLength(1);
    expect(await w.client.vaults.list({ account: A.other, onlyMine: true })).toHaveLength(0);
    expect(await w.client.vaults.list({ filter: ["deposit-open"] })).toHaveLength(1);
    expect(await w.client.vaults.list({ filter: ["redeem-open", "claim-open"] })).toHaveLength(0);
    expect(await w.client.vaults.list({ status: ["deposit-open"] })).toHaveLength(1);
    expect(await w.client.vaults.list({ status: ["matured"] })).toHaveLength(0);
    expect(await w.client.vaults.list({ collateral: ["BMBTC"] })).toHaveLength(1);
    expect(await w.client.vaults.list({ collateral: [A.collateral.toLowerCase()] })).toHaveLength(
      1,
    );
    expect(await w.client.vaults.list({ collateral: ["WBTC"] })).toHaveLength(0);
    expect(await w.client.vaults.list({ chainId: [10143] })).toHaveLength(1);
  });

  it("USD values never block: an /overview failure yields null", async () => {
    const w = makeWorld((s) => (s.walletShares = 1n));
    w.flags.overviewDown = true;
    const v = await w.client.vaults.get(w.vaultId, { account: A.user });
    expect(v.user!.valueUsd).toEqual({ value: null, source: "accountable" });
  });

  it("no /overview call without a position", async () => {
    const w = makeWorld();
    const v = await w.client.vaults.get(w.vaultId, { account: A.user });
    expect(v.user!.valueUsd.value).toBeNull();
    expect(w.fetchCalls.some((u) => u.includes("/overview"))).toBe(false);
  });

  it("summary fields: terms, capacity, deadlines, asOf", async () => {
    const w = makeWorld((s) => (s.loan.drawableFunds = 5n * E18));
    const v = await w.client.vaults.get(w.vaultId);
    expect(v).toMatchObject({
      environment: "testnet",
      chainId: 10143,
      name: "Test Vault",
      status: "deposit-open",
      can: { deposit: true, claim: false, repay: false, redeem: false },
      terms: { termDays: 30, ltvBps: 5000, minDeposit: E18 / 100n, minRedeem: E18 / 100n },
      capacity: {
        max: 1000n * E18,
        min: E18,
        filled: 5n * E18,
        remaining: 995n * E18,
        minMet: true,
        isFull: false,
      },
      deadlines: {
        depositClosesAt: 1_800_000_000 - DAY + 10 * DAY,
        acceptBy: 1_800_000_000 + 11 * DAY,
      },
      asOf: { blockNumber: 40_000_000n, blockTimestamp: 1_800_000_000 },
    });
    expect(v.user).toBeUndefined();
  });

  it("a vault whose state can't be read is skipped in list() and throws in get()", async () => {
    const w = makeWorld();
    await w.client.vaults.list(); // verify first
    w.chain.revert(A.strategy, "loan");
    expect(await w.client.vaults.list()).toEqual([]);
    await expect(w.client.vaults.get(w.vaultId)).rejects.toMatchObject({ code: "RPC_ERROR" });
  });

  it("a chain whose RPC is down is skipped in list()", async () => {
    const w = makeWorld();
    await w.client.vaults.list();
    w.chain.request = async () => {
      throw new Error("down");
    };
    expect(await w.client.vaults.list()).toEqual([]);
  });

  it("isClaimAllowed() reverting (older escrows) is treated as false", async () => {
    const w = makeWorld((s) => {
      s.loanState = 2;
      s.funded = true;
      s.isClaimAllowed = "revert";
      s.loan.startTime = BigInt(1_800_000_000 - DAY);
    });
    const v = await w.client.vaults.get(w.vaultId);
    expect(v.status).toBe("awaiting-funding");
    expect(v.can.claim).toBe(false);
  });
});

describe("rebuild (internal, used by executors)", () => {
  it("rebuilds every action from its input", async () => {
    const w = makeWorld();
    const i = getInternals(w.client);
    const d = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    w.state.collateralAllowance = E18;
    expect((await i.rebuild(d)).steps.map((s) => s.kind)).toEqual(["deposit"]);
    const broken = { ...d, input: {} };
    await expect(i.rebuild(broken)).rejects.toMatchObject({ code: "PLAN_TAMPERED" });
    expect(i.publicClient(10143)).toBeDefined();
    expect(() => getInternals({} as never)).toThrow();
  });
});
