import {
  type Address,
  createWalletClient,
  custom,
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  type Hex,
  keccak256,
  toHex,
} from "viem";
import { monadTestnet } from "viem/chains";
import { describe, expect, it, vi } from "vitest";
import { erc20Abi, escrowAbi, vaultAbi } from "../../src/abis/index.js";
import { executePlan } from "../../src/viem/index.js";
import { A, DAY, E18, makeWorld, type World } from "../helpers/world.js";

interface SentTx {
  to: Address;
  data: Hex;
  hash: Hex;
}

/**
 * Wires a fake wallet onto a world: eth_sendTransaction applies the call's effect to the
 * world state (so rebuilt plans see fresh state) and produces a receipt with the right events.
 */
function wallet(
  w: World,
  opts: {
    account?: Address;
    chainId?: number;
    atomic?: boolean;
    reject?: boolean;
    revertReceipt?: boolean;
    switchFails?: boolean;
  } = {},
) {
  const sent: SentTx[] = [];
  const receipts = new Map<Hex, unknown>();
  let chainId = opts.chainId ?? 10143;
  const batches = new Map<string, Hex[]>();

  const apply = (to: Address, data: Hex): { address: Address; topics: Hex[]; data: Hex }[] => {
    const s = w.state;
    const logs: { address: Address; topics: Hex[]; data: Hex }[] = [];
    const lc = to.toLowerCase();
    const ev = (
      address: Address,
      abi: typeof vaultAbi | typeof escrowAbi,
      name: string,
      args: Record<string, unknown>,
      nonIndexed: [string, bigint][],
    ) => {
      const topics = encodeEventTopics({ abi, eventName: name, args } as never) as Hex[];
      const d = encodeAbiParameters(
        nonIndexed.map(() => ({ type: "uint256" })),
        nonIndexed.map(([, v]) => v),
      );
      logs.push({ address, topics, data: d });
    };
    if (lc === A.collateral.toLowerCase()) {
      const { args } = decodeFunctionData({ abi: erc20Abi, data });
      s.collateralAllowance = args![1] as bigint;
    } else if (lc === A.loanToken.toLowerCase()) {
      const { args } = decodeFunctionData({ abi: erc20Abi, data });
      s.loanTokenAllowance = args![1] as bigint;
    } else if (lc === A.vault.toLowerCase()) {
      const { functionName, args } = decodeFunctionData({ abi: vaultAbi, data });
      if (functionName === "approve") s.shareAllowance = args![1] as bigint;
      if (functionName === "deposit") {
        const amt = args![0] as bigint;
        s.collateralBalance -= amt;
        s.collateralAllowance -= amt;
        s.walletShares += amt;
        ev(A.vault, vaultAbi, "Deposit", { sender: A.user, owner: A.user }, [
          ["assets", amt],
          ["shares", amt],
        ]);
      }
      if (functionName === "requestRedeem") s.maxRedeem += args![0] as bigint;
      if (functionName === "redeem") {
        const n = args![0] as bigint;
        s.walletShares -= n;
        s.maxRedeem -= n;
        ev(A.vault, vaultAbi, "Withdraw", { sender: A.user, receiver: A.user, owner: A.user }, [
          ["assets", n],
          ["shares", n],
        ]);
      }
    } else if (lc === A.escrow.toLowerCase()) {
      const { functionName, args } = decodeFunctionData({ abi: escrowAbi, data });
      if (functionName === "claim") {
        const out = s.pending;
        s.owed += out;
        s.lockedShares += s.walletShares;
        s.walletShares = 0n;
        s.pending = 0n;
        ev(A.escrow, escrowAbi, "Claimed", { account: A.user }, [
          ["loanAmount", out],
          ["shareAmount", s.lockedShares],
        ]);
      }
      if (functionName === "repay") {
        const amt = args![0] as bigint;
        const back = (s.lockedShares * amt) / s.owed;
        s.owed -= amt;
        s.lockedShares -= back;
        s.walletShares += back;
        s.loanTokenBalance -= amt;
        ev(A.escrow, escrowAbi, "Repaid", { account: A.user }, [
          ["loanAmount", amt],
          ["shareAmount", back],
        ]);
      }
    }
    return logs;
  };

  const receiptFor = (hash: Hex, logs: unknown[], status = "0x1") => ({
    transactionHash: hash,
    transactionIndex: "0x0",
    blockHash: `0x${"aa".repeat(32)}`,
    blockNumber: toHex(w.chain.blockNumber),
    from: A.user,
    to: A.vault,
    cumulativeGasUsed: "0x1",
    gasUsed: "0x1",
    effectiveGasPrice: "0x1",
    contractAddress: null,
    logs: (logs as { address: Address; topics: Hex[]; data: Hex }[]).map((l, i) => ({
      ...l,
      blockHash: `0x${"aa".repeat(32)}`,
      blockNumber: toHex(w.chain.blockNumber),
      transactionHash: hash,
      transactionIndex: "0x0",
      logIndex: toHex(i),
      removed: false,
    })),
    logsBloom: `0x${"00".repeat(256)}`,
    status,
    type: "0x2",
  });

  // Public-client side: receipts and block numbers come from the world chain.
  const origRequest = w.chain.request.bind(w.chain);
  w.chain.request = async (r) => {
    if (r.method === "eth_getTransactionReceipt")
      return receipts.get((r.params as Hex[])[0]!) ?? null;
    if (r.method === "eth_estimateGas") return "0x5208";
    if (r.method === "eth_getTransactionByHash") return null;
    return origRequest(r);
  };

  const send = (to: Address, data: Hex): Hex => {
    const hash = keccak256(toHex(`${sent.length}:${to}:${data}`));
    const logs = apply(to, data);
    w.chain.blockNumber += 1n;
    receipts.set(hash, receiptFor(hash, logs, opts.revertReceipt ? "0x0" : "0x1"));
    sent.push({ to, data, hash });
    return hash;
  };

  const request = vi.fn(async ({ method, params }: { method: string; params?: unknown }) => {
    const p = (params ?? []) as unknown[];
    switch (method) {
      case "eth_chainId":
        return toHex(chainId);
      case "eth_accounts":
      case "eth_requestAccounts":
        return [opts.account ?? A.user];
      case "wallet_switchEthereumChain": {
        const id = Number((p[0] as { chainId: string }).chainId);
        if (opts.switchFails || id !== 10143)
          throw Object.assign(new Error("Unrecognized chain"), { code: 4902 });
        chainId = id;
        return null;
      }
      case "eth_sendTransaction": {
        if (opts.reject)
          throw Object.assign(new Error("User rejected the request."), { code: 4001 });
        const tx = p[0] as { to: Address; data: Hex };
        return send(tx.to, tx.data);
      }
      case "wallet_getCapabilities":
        if (opts.atomic === undefined)
          throw Object.assign(new Error("Method not found"), { code: -32601 });
        return {
          [toHex(10143)]: { atomic: { status: opts.atomic ? "supported" : "unsupported" } },
        };
      case "wallet_sendCalls": {
        const req = p[0] as { calls: { to: Address; data: Hex }[] };
        const id = `0x${"bb".repeat(32)}`;
        const hashes = req.calls.map((c) => send(c.to, c.data));
        batches.set(id, hashes);
        return { id };
      }
      case "wallet_getCallsStatus": {
        const hashes = batches.get(p[0] as string) ?? [];
        return {
          version: "2.0.0",
          id: p[0],
          chainId: toHex(10143),
          status: 200,
          atomic: true,
          receipts: hashes.map((h) => {
            const r = receipts.get(h) as Record<string, unknown>;
            return {
              logs: r.logs,
              status: "0x1",
              blockHash: r.blockHash,
              blockNumber: r.blockNumber,
              gasUsed: "0x1",
              transactionHash: h,
            };
          }),
        };
      }
      default:
        return w.chain.request({ method, params });
    }
  });

  const walletClient = createWalletClient({
    account: opts.account ?? A.user,
    chain:
      opts.chainId && opts.chainId !== 10143 ? { ...monadTestnet, id: opts.chainId } : monadTestnet,
    transport: custom({ request }, { retryCount: 0 }),
  });
  return { walletClient, sent, request };
}

const kindsOf = (sent: SentTx[]) =>
  sent.map((t) => {
    for (const abi of [vaultAbi, escrowAbi, erc20Abi] as const) {
      try {
        return decodeFunctionData({ abi, data: t.data }).functionName;
      } catch {
        /* next */
      }
    }
    return "?";
  });

describe("executePlan: sequential (RPC without eth_simulateV1)", () => {
  it("deposit: simulates per step, sends approve then a rebuilt deposit, parses Deposit", async () => {
    const w = makeWorld();
    const { walletClient, sent } = wallet(w);
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    expect(await w.client.tx.simulate(plan)).toMatchObject({ status: "incomplete" });
    const onStep = vi.fn();
    const res = await executePlan({
      client: w.client,
      walletClient,
      plan,
      onStep,
      confirmations: 0,
    });
    expect(res.mode).toBe("sequential");
    expect(kindsOf(sent)).toEqual(["approve", "deposit"]);
    expect(res.hashes).toEqual(sent.map((s) => s.hash));
    expect(res.result).toEqual({ sharesOut: E18 });
    expect(onStep).toHaveBeenCalledTimes(2);
    expect(w.state.walletShares).toBe(E18);
    expect(res.finalPlan.steps.map((s) => s.kind)).toEqual(["deposit"]); // rebuilt after approve
  });

  it("borrowed + repaid vault: approve, repay, requestRedeem, redeem with rebuilds", async () => {
    const w = makeWorld((s) => {
      s.loanState = 5;
      s.repaidAt = BigInt(1_800_000_000 - DAY);
      s.owed = 100n * E18;
      s.lockedShares = 2n * E18;
      s.loanTokenBalance = 100n * E18;
    });
    const { walletClient, sent } = wallet(w);
    const plan = await w.client.tx.redeem({ vaultId: w.vaultId, account: A.user });
    expect(plan.steps.map((s) => s.kind)).toEqual(["approve", "repay", "requestRedeem", "redeem"]);
    const res = await executePlan({ client: w.client, walletClient, plan, confirmations: 0 });
    expect(kindsOf(sent)).toEqual(["approve", "repay", "requestRedeem", "redeem"]);
    expect(res.result).toEqual({ sharesReturned: 2n * E18, collateralOut: 2n * E18 });
    expect(w.state).toMatchObject({ owed: 0n, lockedShares: 0n, walletShares: 0n });
  });

  it("claim: approve shares, claim, Claimed.loanAmount", async () => {
    const w = makeWorld((s) => {
      s.loanState = 2;
      s.funded = true;
      s.isClaimAllowed = true;
      s.loan.startTime = BigInt(1_800_000_000 - DAY);
      s.walletShares = E18;
      s.pending = 500n * E18;
    });
    const { walletClient, sent } = wallet(w);
    const plan = await w.client.tx.claim({ vaultId: w.vaultId, account: A.user });
    const res = await executePlan({ client: w.client, walletClient, plan, confirmations: 0 });
    expect(kindsOf(sent)).toEqual(["approve", "claim"]);
    expect(res.result.loanOut).toBe(500n * E18);
  });

  it("throws SIMULATION_FAILED before sending a step that would revert (unless force)", async () => {
    const w = makeWorld((s) => (s.collateralAllowance = E18));
    const { walletClient, sent } = wallet(w);
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    w.chain.revert(A.vault, "deposit", "0xdeadbeef");
    await expect(
      executePlan({ client: w.client, walletClient, plan, confirmations: 0 }),
    ).rejects.toMatchObject({
      code: "SIMULATION_FAILED",
    });
    expect(sent).toHaveLength(0);
    await executePlan({ client: w.client, walletClient, plan, confirmations: 0, force: true });
    expect(sent).toHaveLength(1);
  });

  it("REVERTED when a mined receipt failed", async () => {
    const w = makeWorld((s) => (s.collateralAllowance = E18));
    const { walletClient } = wallet(w, { revertReceipt: true });
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    await expect(
      executePlan({ client: w.client, walletClient, plan, confirmations: 0 }),
    ).rejects.toMatchObject({
      code: "REVERTED",
    });
  });

  it("rebuilds an expired plan from fresh state before sending", async () => {
    const w = makeWorld((s) => (s.collateralAllowance = E18));
    const { walletClient, sent } = wallet(w);
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    // validate() runs first on block-time estimate; then the chain jumps past expiry
    const orig = w.chain.request.bind(w.chain);
    let calls = 0;
    w.chain.request = async (r) => {
      if (r.method === "eth_getBlockByNumber" && calls++ === 0) {
        w.chain.timestamp += 500;
      }
      return orig(r);
    };
    const res = await executePlan({ client: w.client, walletClient, plan, confirmations: 0 });
    expect(sent).toHaveLength(1);
    expect(res.finalPlan.builtAt.blockTimestamp).toBeGreaterThan(plan.builtAt.blockTimestamp);
  });
});

describe("executePlan: guards", () => {
  it("rejects a wallet account that isn't the plan account", async () => {
    const w = makeWorld();
    const { walletClient } = wallet(w, { account: A.other });
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    await expect(executePlan({ client: w.client, walletClient, plan })).rejects.toMatchObject({
      code: "INVALID_ADDRESS",
    });
  });

  it("switches chain when the wallet is elsewhere; fails cleanly when it can't", async () => {
    const w = makeWorld((s) => (s.collateralAllowance = E18));
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    const elsewhere = wallet(w, { chainId: 56 });
    const res = await executePlan({
      client: w.client,
      walletClient: elsewhere.walletClient,
      plan,
      confirmations: 0,
    });
    expect(
      elsewhere.request.mock.calls.some(([r]) => r.method === "wallet_switchEthereumChain"),
    ).toBe(true);
    expect(res.hashes).toHaveLength(1);

    const w2 = makeWorld((s) => (s.collateralAllowance = E18));
    const plan2 = await w2.client.tx.deposit({ vaultId: w2.vaultId, account: A.user, amount: "1" });
    const stuck = wallet(w2, { chainId: 56, switchFails: true });
    await expect(
      executePlan({
        client: w2.client,
        walletClient: stuck.walletClient,
        plan: plan2,
        confirmations: 0,
      }),
    ).rejects.toMatchObject({ code: "CHAIN_NOT_ENABLED" });
    expect(stuck.sent).toHaveLength(0);
  });

  it("maps wallet rejection to USER_REJECTED", async () => {
    const w = makeWorld((s) => (s.collateralAllowance = E18));
    const { walletClient } = wallet(w, { reject: true });
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    await expect(
      executePlan({ client: w.client, walletClient, plan, confirmations: 0 }),
    ).rejects.toMatchObject({
      code: "USER_REJECTED",
    });
  });

  it("validates the plan first (PLAN_TAMPERED)", async () => {
    const w = makeWorld();
    const { walletClient, sent } = wallet(w);
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    const bad = structuredClone(plan);
    bad.steps[1]!.to = A.other;
    await expect(executePlan({ client: w.client, walletClient, plan: bad })).rejects.toMatchObject({
      code: "PLAN_TAMPERED",
    });
    expect(sent).toHaveLength(0);
  });
});

describe("executePlan: EIP-5792 batches", () => {
  it("auto: batches when the wallet is atomic AND the whole plan simulates", async () => {
    const w = makeWorld();
    const ok = { returnData: `0x${"00".repeat(31)}01`, logs: [], gasUsed: "0x1", status: "0x1" };
    w.chain.simulateV1 = (p) => [
      {
        number: "0x1",
        hash: `0x${"11".repeat(32)}`,
        timestamp: "0x1",
        gasLimit: "0x1",
        gasUsed: "0x1",
        baseFeePerGas: "0x1",
        feeRecipient: `0x${"00".repeat(20)}`,
        calls: (p as [{ blockStateCalls: [{ calls: unknown[] }] }])[0].blockStateCalls[0].calls.map(
          () => ok,
        ),
      },
    ];
    const { walletClient, sent, request } = wallet(w, { atomic: true });
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    const res = await executePlan({ client: w.client, walletClient, plan, confirmations: 0 });
    expect(res.mode).toBe("batch");
    expect(request.mock.calls.some(([r]) => r.method === "wallet_sendCalls")).toBe(true);
    expect(kindsOf(sent)).toEqual(["approve", "deposit"]);
    expect(res.result.sharesOut).toBe(E18);
  });

  it("auto: never batches on an incomplete simulation (no eth_simulateV1)", async () => {
    const w = makeWorld();
    const { walletClient, request } = wallet(w, { atomic: true });
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    const res = await executePlan({ client: w.client, walletClient, plan, confirmations: 0 });
    expect(res.mode).toBe("sequential");
    expect(request.mock.calls.some(([r]) => r.method === "wallet_sendCalls")).toBe(false);
  });

  it("auto: sequential when the wallet lacks atomic batching or wallet_getCapabilities", async () => {
    for (const atomic of [false, undefined]) {
      const w = makeWorld();
      const { walletClient } = wallet(w, atomic === undefined ? {} : { atomic });
      const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
      expect(
        (await executePlan({ client: w.client, walletClient, plan, confirmations: 0 })).mode,
      ).toBe("sequential");
    }
  });

  it("batch mode refuses when batching isn't possible", async () => {
    const w = makeWorld();
    const { walletClient } = wallet(w, { atomic: true });
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    await expect(
      executePlan({ client: w.client, walletClient, plan, mode: "batch" }),
    ).rejects.toMatchObject({
      code: "SIMULATION_FAILED",
    });
    const w2 = makeWorld();
    const plan2 = await w2.client.tx.deposit({ vaultId: w2.vaultId, account: A.user, amount: "1" });
    await expect(
      executePlan({
        client: w2.client,
        walletClient: wallet(w2, { atomic: false }).walletClient,
        plan: plan2,
        mode: "batch",
      }),
    ).rejects.toMatchObject({ code: "SIMULATION_FAILED" });
  });
});
