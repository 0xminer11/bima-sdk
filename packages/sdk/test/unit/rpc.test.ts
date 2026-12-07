import { describe, expect, it, vi } from "vitest";
import { ChainClients } from "../../src/rpc/clients.js";
import { silentLogger } from "../../src/observability/logger.js";
import { A, DAY, E18, makeWorld } from "../helpers/world.js";

describe("ChainClients", () => {
  it("uses one Multicall3 batch per chain when the contract is deployed", async () => {
    const w = makeWorld((s) => (s.walletShares = E18));
    w.chain.multicall = true;
    const [v] = await w.client.vaults.list({ account: A.user });
    expect(v!.user!.walletShares).toBe(E18);
    // one batch for verification + one for state
    expect(w.chain.multicallBatches).toBe(2);
    await w.client.vaults.list({ account: A.user });
    expect(w.chain.multicallBatches).toBe(3);
  });

  it("multicall: per-call failures are isolated (isClaimAllowed revert → false)", async () => {
    const w = makeWorld((s) => {
      s.loanState = 2;
      s.funded = true;
      s.isClaimAllowed = "revert";
      s.loan.startTime = BigInt(1_800_000_000 - DAY);
    });
    w.chain.multicall = true;
    const v = await w.client.vaults.get(w.vaultId);
    expect(v.can.claim).toBe(false);
  });

  it("falls back to parallel eth_call without Multicall3 and caches the getCode probe", async () => {
    const w = makeWorld();
    const spy = vi.spyOn(w.chain, "request");
    await w.client.vaults.list();
    await w.client.vaults.list();
    const getCode = spy.mock.calls.filter(([r]) => r.method === "eth_getCode").length;
    expect(getCode).toBe(1);
    expect(w.chain.multicallBatches).toBe(0);
  });

  it("retries a batch once when every call fails (lagging load-balanced node)", async () => {
    const w = makeWorld();
    w.chain.multicall = true;
    await w.client.vaults.list(); // verified
    const orig = w.chain.request.bind(w.chain);
    let laggy = 1;
    w.chain.request = async (r) => {
      if (r.method === "eth_call" && laggy > 0) {
        laggy--;
        // a node behind the pinned block: aggregate3 succeeds but every sub-call reverts
        const saved = new Map(w.chain.contracts);
        w.chain.contracts.clear();
        try {
          return await orig(r);
        } finally {
          for (const [k, v] of saved) w.chain.contracts.set(k, v);
        }
      }
      return orig(r);
    };
    const [v] = await w.client.vaults.list();
    expect(v?.status).toBe("deposit-open");
    expect(laggy).toBe(0);
  });

  it("reports RPC_ERROR when the block can't be read and emits onRequest/onError", async () => {
    const onRequest = vi.fn();
    const onError = vi.fn();
    const w = makeWorld();
    w.chain.request = async () => {
      throw new Error("boom");
    };
    const c = new ChainClients({
      rpc: new Map(),
      provided: new Map([[10143, w.chain.client()]]),
      logger: silentLogger,
      hooks: { onRequest, onError },
    });
    await expect(c.latestBlock(10143)).rejects.toMatchObject({ code: "RPC_ERROR" });
    expect(onRequest).toHaveBeenCalled();
    expect(onError).toHaveBeenCalled();
    expect(c.enabledChains()).toEqual([10143]);
    expect(() => c.get(1)).toThrow(/not|RPC/);
    expect(await c.readMany(10143, [], 1n)).toEqual([]);
  });

  it("builds http/fallback/ws clients from URLs without connecting", () => {
    const c = new ChainClients({
      rpc: new Map<never, string[] | "public">([
        [1 as never, ["https://a.example", "https://b.example"]],
        [56 as never, ["wss://ws.example"]],
        [8453 as never, "public"],
      ]),
      logger: silentLogger,
    });
    expect(c.get(1 as never).chain?.id).toBe(1);
    expect(c.get(56 as never).chain?.id).toBe(56);
    expect(c.get(8453 as never).chain?.id).toBe(8453);
    expect(c.get(1 as never)).toBe(c.get(1 as never));
  });
});
