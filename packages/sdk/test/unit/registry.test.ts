import { describe, expect, it, vi } from "vitest";
import { isBimaError } from "../../src/errors/BimaError.js";
import { A, DAY, makeWorld } from "../helpers/world.js";

async function codeOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return isBimaError(e) ? e.code : `non-bima:${String(e)}`;
  }
  return "no-throw";
}

describe("registry: discovery + on-chain verification", () => {
  it("lists a verified vault with on-chain addresses, decimals and symbols", async () => {
    const w = makeWorld((s) => {
      s.decimals = { collateral: 8, loanToken: 6, share: 8 };
    });
    // Accountable claims 18 decimals; on-chain wins.
    const [v] = await w.client.vaults.list();
    expect(v).toBeDefined();
    expect(v!.id).toBe(w.vaultId);
    expect(v!.contracts).toEqual({ strategy: A.strategy, vault: A.vault, escrow: A.escrow });
    expect(v!.collateral).toEqual({ address: A.collateral, symbol: "bmBTC", decimals: 8 });
    expect(v!.loanToken).toEqual({ address: A.loanToken, symbol: "bmUSDC", decimals: 6 });
    expect(v!.shareDecimals).toBe(8);
    expect(v!.accountableId).toBe(42);
    expect(v!.tvlUsd).toEqual({ value: 123.45, source: "accountable" });
  });

  it.each([
    [
      "strategy.vault() mismatch",
      (w: ReturnType<typeof makeWorld>) => w.chain.set(A.strategy, "vault", A.other),
      /strategy\.vault\(\)/,
    ],
    [
      "strategy.escrow() mismatch",
      (w: ReturnType<typeof makeWorld>) => w.chain.set(A.strategy, "escrow", A.other),
      /strategy\.escrow\(\)/,
    ],
    [
      "escrow.strategy() mismatch",
      (w: ReturnType<typeof makeWorld>) => w.chain.set(A.escrow, "strategy", A.other),
      /escrow\.strategy\(\)/,
    ],
    [
      "escrow.share() mismatch",
      (w: ReturnType<typeof makeWorld>) => w.chain.set(A.escrow, "share", A.other),
      /escrow\.share\(\)/,
    ],
    [
      "vault.asset() mismatch",
      (w: ReturnType<typeof makeWorld>) => w.chain.set(A.vault, "asset", A.other),
      /vault\.asset\(\)/,
    ],
    [
      "vault.decimals() reverts",
      (w: ReturnType<typeof makeWorld>) => w.chain.revert(A.vault, "decimals"),
      /vault\.decimals/,
    ],
    [
      "collateral.symbol() reverts",
      (w: ReturnType<typeof makeWorld>) => w.chain.revert(A.collateral, "symbol"),
      /collateral\.symbol/,
    ],
    [
      "loanToken.decimals() reverts",
      (w: ReturnType<typeof makeWorld>) => w.chain.revert(A.loanToken, "decimals"),
      /loanToken\.decimals/,
    ],
    [
      "strategy.loanState() reverts",
      (w: ReturnType<typeof makeWorld>) => w.chain.revert(A.strategy, "loanState"),
      /loanState/,
    ],
  ])("rejects a vault when %s", async (_n, mutate, reason) => {
    const onVaultRejected = vi.fn();
    const w = makeWorld(undefined, { hooks: { onVaultRejected } });
    mutate(w);
    expect(await w.client.vaults.list()).toEqual([]);
    expect(onVaultRejected).toHaveBeenCalledWith({
      id: w.vaultId,
      reason: expect.stringMatching(reason),
    });
    expect(await codeOf(w.client.vaults.get(w.vaultId))).toBe("VAULT_NOT_FOUND");
    expect(
      await codeOf(w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" })),
    ).toBe("VAULT_NOT_FOUND");
  });

  it("rejects when Accountable's escrow/share disagree with the detail or the detail 404s", async () => {
    const onVaultRejected = vi.fn();
    const w = makeWorld(undefined, { hooks: { onVaultRejected } });
    w.flags.detail404 = true;
    expect(await w.client.vaults.list()).toEqual([]);
    expect(onVaultRejected).toHaveBeenCalledWith({
      id: w.vaultId,
      reason: expect.stringMatching(/404/),
    });

    const w2 = makeWorld(undefined, { hooks: { onVaultRejected } });
    (w2.detail.loan as Record<string, unknown>).loan_address = A.other;
    expect(await w2.client.vaults.list()).toEqual([]);

    const w3 = makeWorld(undefined, { hooks: { onVaultRejected } });
    (w3.detail.on_chain_loan as { vault: Record<string, unknown> }).vault.share = "";
    expect(await w3.client.vaults.list()).toEqual([]);
  });

  it("hides long-term vaults everywhere by default; maxTermDays opts in", async () => {
    const w = makeWorld();
    w.listRow.duration = 360 * DAY;
    expect(await w.client.vaults.list()).toEqual([]);
    expect(await codeOf(w.client.vaults.get(w.vaultId))).toBe("VAULT_NOT_FOUND");
    expect(await codeOf(w.client.tx.claim({ vaultId: w.vaultId, account: A.user }))).toBe(
      "VAULT_NOT_FOUND",
    );

    const w2 = makeWorld(undefined, { maxTermDays: 400 });
    w2.listRow.duration = 360 * DAY;
    expect(await w2.client.vaults.list()).toHaveLength(1);
  });

  it("caches for the TTL and refresh() forces re-discovery", async () => {
    const w = makeWorld();
    await w.client.vaults.list();
    await w.client.vaults.list();
    await w.client.vaults.get(w.vaultId);
    const listCalls = () => w.fetchCalls.filter((u) => u.includes("/loan?")).length;
    expect(listCalls()).toBe(1);
    await w.client.vaults.refresh();
    expect(listCalls()).toBe(2);
    // detail responses are cached longer than the registry TTL
    expect(w.fetchCalls.filter((u) => u.includes("/loan/10143/")).length).toBe(1);
  });

  it("re-discovers after the TTL", async () => {
    const w = makeWorld(undefined, { cache: { registryTtlMs: 0 } });
    await w.client.vaults.list();
    await w.client.vaults.list();
    expect(w.fetchCalls.filter((u) => u.includes("/loan?")).length).toBe(2);
  });

  it("de-duplicates concurrent discoveries", async () => {
    const w = makeWorld();
    await Promise.all([
      w.client.vaults.list(),
      w.client.vaults.list(),
      w.client.vaults.get(w.vaultId),
    ]);
    expect(w.fetchCalls.filter((u) => u.includes("/loan?")).length).toBe(1);
  });

  it("stale-while-error: serves the last registry flagged stale when Accountable is down", async () => {
    const onRegistryStale = vi.fn();
    const w = makeWorld(undefined, { cache: { registryTtlMs: 0 }, hooks: { onRegistryStale } });
    const [fresh] = await w.client.vaults.list();
    expect(fresh!.stale).toBeUndefined();
    w.flags.accountableDown = true;
    const [stale] = await w.client.vaults.list();
    expect(stale!.stale).toBe(true);
    expect(stale!.status).toBe("deposit-open"); // on-chain state is still live
    expect(onRegistryStale).toHaveBeenCalledWith(
      expect.objectContaining({
        environment: "testnet",
        error: expect.objectContaining({ code: "ACCOUNTABLE_UNAVAILABLE" }),
      }),
    );
    expect((await w.client.vaults.get(w.vaultId)).stale).toBe(true);
  });

  it("throws ACCOUNTABLE_UNAVAILABLE without a previous registry", async () => {
    const onError = vi.fn();
    const w = makeWorld(undefined, { hooks: { onError } });
    w.flags.accountableDown = true;
    expect(await codeOf(w.client.vaults.list())).toBe("ACCOUNTABLE_UNAVAILABLE");
    expect(onError).toHaveBeenCalled();
  });

  it("keeps previously verified entries when the chain RPC fails during re-verification", async () => {
    const w = makeWorld(undefined, { cache: { registryTtlMs: 0 } });
    await w.client.vaults.list();
    const orig = w.chain.request.bind(w.chain);
    let fail = true;
    w.chain.request = async (r) => {
      if (fail && r.method === "eth_getBlockByNumber") {
        fail = false; // fail verification's block read only
        throw new Error("rpc down");
      }
      return orig(r);
    };
    const list = await w.client.vaults.list();
    expect(list).toHaveLength(1);
  });

  it("honours abort signals", async () => {
    const w = makeWorld();
    const ctrl = new AbortController();
    ctrl.abort(new DOMException("stop", "AbortError"));
    await expect(w.client.vaults.list({ signal: ctrl.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("environment and chain checks", async () => {
    const w = makeWorld();
    expect(await codeOf(w.client.vaults.get(`56:${A.strategy}`))).toBe("WRONG_ENVIRONMENT");
    expect(await codeOf(w.client.vaults.list({ chainId: [56] }))).toBe("WRONG_ENVIRONMENT");
    expect(await codeOf(w.client.vaults.list({ chainId: [43111 as never] }))).toBe(
      "CHAIN_NOT_ENABLED",
    );
    expect(await codeOf(w.client.vaults.get("garbage"))).toBe("VAULT_NOT_FOUND");
    expect(await codeOf(w.client.vaults.list({ account: "0x123" as never }))).toBe(
      "INVALID_ADDRESS",
    );
    expect(await codeOf(w.client.vaults.list({ onlyMine: true }))).toBe("INVALID_ADDRESS");
  });
});
