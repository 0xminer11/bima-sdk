import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { A, E18, makeWorld } from "../../sdk/test/helpers/world.js";
import {
  BimaVaultsProvider,
  bimaKeys,
  useBimaClient,
  useBimaExecute,
  useBimaPlan,
  useBimaVault,
  useBimaVaults,
} from "../src/index.js";

const execMock = vi.fn();
vi.mock("@bima/vaults-sdk/viem", () => ({ executePlan: (...a: unknown[]) => execMock(...a) }));
const walletMock = vi.fn(() => ({ data: { account: { address: A.user } } as unknown }));
vi.mock("wagmi", () => ({ useWalletClient: () => walletMock() }));

function setup(mutate?: Parameters<typeof makeWorld>[0]) {
  const w = makeWorld(mutate);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <BimaVaultsProvider client={w.client}>{children}</BimaVaultsProvider>
    </QueryClientProvider>
  );
  return { w, qc, wrapper };
}

beforeEach(() => {
  execMock.mockReset();
});

describe("query keys", () => {
  it("include environment, chain, vault id and the lowercased account", () => {
    const id = `10143:${A.strategy}`;
    expect(bimaKeys.vault("testnet", id, A.user)).toEqual([
      "bima-vaults",
      "testnet",
      "vault",
      10143,
      id.toLowerCase(),
      A.user.toLowerCase(),
    ]);
    const k1 = bimaKeys.list("mainnet", {
      account: A.user,
      chainId: [56, 1],
      filter: ["redeem-open", "deposit-open"],
    });
    const k2 = bimaKeys.list("mainnet", {
      account: A.user.toLowerCase() as never,
      chainId: [1, 56],
      filter: ["deposit-open", "redeem-open"],
    });
    expect(k1).toEqual(k2);
    expect(bimaKeys.list("testnet", {})).not.toEqual(bimaKeys.list("mainnet", {}));
    expect(
      bimaKeys.plan("testnet", "deposit", { vaultId: id, account: A.user, amount: "1" }),
    ).toContain(A.user.toLowerCase());
  });
});

describe("hooks", () => {
  it("useBimaClient throws outside the provider", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {}); // React logs the throw
    expect(() => renderHook(() => useBimaClient())).toThrow(/BimaVaultsProvider/);
    err.mockRestore();
  });

  it("useBimaVaults lists with filters", async () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useBimaVaults({ filter: ["deposit-open"] }), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toHaveLength(1);
    expect(result.current.data![0]!.status).toBe("deposit-open");
  });

  it("useBimaVault reads one vault with the user position; disabled without id", async () => {
    const { w, wrapper } = setup((s) => (s.walletShares = E18));
    const { result } = renderHook(() => useBimaVault(w.vaultId, { account: A.user }), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data!.user!.walletShares).toBe(E18);
    const off = renderHook(() => useBimaVault(undefined), { wrapper });
    expect(off.result.current.fetchStatus).toBe("idle");
  });

  it("useBimaPlan builds when input is set, surfaces BimaErrors, and rebuilds on input change", async () => {
    const { w, wrapper } = setup();
    const { result, rerender } = renderHook(
      ({ amount }: { amount?: string }) =>
        useBimaPlan(
          "deposit",
          amount ? { vaultId: w.vaultId, account: A.user, amount } : undefined,
        ),
      { wrapper, initialProps: {} as { amount?: string } },
    );
    expect(result.current.fetchStatus).toBe("idle");
    rerender({ amount: "1" });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data!.steps.map((s) => s.kind)).toEqual(["approve", "deposit"]);
    rerender({ amount: "0.001" });
    await waitFor(() => expect(result.current.error?.code).toBe("BELOW_MIN_DEPOSIT"));
  });

  it("useBimaExecute runs the executor, tracks steps and invalidates vault queries", async () => {
    const { w, qc, wrapper } = setup();
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    execMock.mockImplementation(async (o: { onStep: (i: number, h: string) => void }) => {
      o.onStep(0, "0xaa");
      o.onStep(1, "0xbb");
      return {
        hashes: ["0xaa", "0xbb"],
        result: { sharesOut: E18 },
        mode: "sequential",
        finalPlan: plan,
      };
    });
    const spy = vi.spyOn(qc, "invalidateQueries");
    const { result } = renderHook(() => useBimaExecute({ confirmations: 1 }), { wrapper });
    expect(result.current.status).toBe("idle");
    await act(async () => {
      await result.current.execute(plan);
    });
    await waitFor(() => expect(result.current.status).toBe("success"));
    expect(result.current.step).toBe(2);
    expect(result.current.hashes).toEqual(["0xaa", "0xbb"]);
    expect(result.current.result).toEqual({ sharesOut: E18 });
    expect(execMock.mock.calls[0]![0]).toMatchObject({ plan, confirmations: 1 });
    expect(spy).toHaveBeenCalledWith({ queryKey: ["bima-vaults", "testnet"] });
  });

  it("useBimaExecute reports errors and needs a wallet", async () => {
    const { w, wrapper } = setup();
    const plan = await w.client.tx.deposit({ vaultId: w.vaultId, account: A.user, amount: "1" });
    execMock.mockRejectedValue(Object.assign(new Error("nope"), { code: "USER_REJECTED" }));
    const { result } = renderHook(() => useBimaExecute(), { wrapper });
    await act(async () => {
      await result.current.execute(plan).catch(() => {});
    });
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect((result.current.error as { code?: string }).code).toBe("USER_REJECTED");

    execMock.mockClear();
    walletMock.mockReturnValue({ data: undefined });
    try {
      const noWallet = renderHook(() => useBimaExecute(), { wrapper });
      let err: unknown;
      await act(async () => {
        await noWallet.result.current.execute(plan).catch((e) => (err = e));
      });
      await waitFor(() => expect(noWallet.result.current.status).toBe("error"));
      expect((err as Error).message).toMatch(/No wallet connected/);
      expect(execMock).not.toHaveBeenCalled();
    } finally {
      walletMock.mockReturnValue({ data: { account: { address: A.user } } as unknown });
    }
  });
});
