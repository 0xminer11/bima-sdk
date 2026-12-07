import { describe, expect, it, vi } from "vitest";
import { createBimaVaults } from "../../src/client.js";
import {
  CHAINS,
  chainsForEnvironment,
  DEFAULT_CONFIRMATIONS,
  isChainId,
} from "../../src/config/chains.js";
import { resolveConfig } from "../../src/config/validation.js";
import { isBimaError } from "../../src/errors/BimaError.js";
import { silentLogger } from "../../src/observability/logger.js";
import { FakeChain } from "../helpers/fakeChain.js";

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (isBimaError(e)) return e.code;
    throw e;
  }
  return "no-throw";
};

describe("chains", () => {
  it("splits environments", () => {
    expect(chainsForEnvironment("mainnet").sort((a, b) => a - b)).toEqual([1, 56, 143, 8453]);
    expect(chainsForEnvironment("testnet")).toEqual([10143]);
    expect(isChainId(56)).toBe(true);
    expect(isChainId(43111)).toBe(false);
    expect(DEFAULT_CONFIRMATIONS).toEqual({ 1: 1, 8453: 2, 56: 3, 143: 1, 10143: 1 });
    expect(CHAINS[10143].viemChain.id).toBe(10143);
  });
});

describe("resolveConfig", () => {
  it("accepts a minimal config", () => {
    const r = resolveConfig(
      {
        environment: "mainnet",
        rpc: { 56: "https://bsc.example", 1: ["https://a.example", "https://b.example"] },
      },
      silentLogger,
    );
    expect(r.rpc.get(56)).toEqual(["https://bsc.example"]);
    expect(r.rpc.get(1)).toHaveLength(2);
    expect(r.accountableBaseUrl).toBe("https://yield.accountable.capital/api");
    expect(r.maxTermDays).toBe(31);
    expect(r.registryTtlMs).toBe(600_000);
    expect(r.timeoutMs).toBe(10_000);
  });

  it("overrides the Accountable host per environment and strips trailing slashes", () => {
    const r = resolveConfig(
      {
        environment: "testnet",
        rpc: { 10143: "https://rpc.example" },
        accountable: { baseUrl: { testnet: "https://proxy.example/api/" } },
      },
      silentLogger,
    );
    expect(r.accountableBaseUrl).toBe("https://proxy.example/api");
  });

  it("warns for public RPCs", () => {
    const warn = vi.fn();
    const r = resolveConfig(
      { environment: "testnet", rpc: { 10143: "public" } },
      { ...silentLogger, warn },
    );
    expect(r.rpc.get(10143)).toBe("public");
    expect(warn).toHaveBeenCalledOnce();
  });

  it("rejects mixing environments", () => {
    expect(
      code(() =>
        resolveConfig(
          { environment: "mainnet", rpc: { 10143: "https://x.example" } },
          silentLogger,
        ),
      ),
    ).toBe("WRONG_ENVIRONMENT");
    expect(
      code(() =>
        resolveConfig({ environment: "testnet", rpc: { 56: "https://x.example" } }, silentLogger),
      ),
    ).toBe("WRONG_ENVIRONMENT");
  });

  it.each([
    [{ environment: "devnet", rpc: { 1: "https://x.example" } }],
    [{ environment: "mainnet", rpc: {} }],
    [{ environment: "mainnet", rpc: { 43111: "https://x.example" } }],
    [{ environment: "mainnet", rpc: { 1: "not a url" } }],
    [{ environment: "mainnet", rpc: { 1: "ftp://x.example" } }],
    [{ environment: "mainnet", rpc: { 1: [] } }],
    [{ environment: "mainnet", rpc: { 1: "https://x.example" }, maxTermDays: 0 }],
    [{ environment: "mainnet", rpc: { 1: "https://x.example" }, accountable: { timeoutMs: -1 } }],
    [
      {
        environment: "mainnet",
        rpc: { 1: "https://x.example" },
        unknownTopLevel: 1,
        accountable: { bogus: 1 },
      },
    ],
    [null],
  ])("rejects invalid config %#", (cfg) => {
    expect(code(() => resolveConfig(cfg as never, silentLogger))).toBe("INVALID_CONFIG");
  });

  it("validates publicClients", () => {
    const testnetClient = new FakeChain().client();
    expect(
      resolveConfig(
        { environment: "testnet", rpc: {}, publicClients: { 10143: testnetClient } },
        silentLogger,
      ).publicClients.size,
    ).toBe(1);
    expect(
      code(() =>
        resolveConfig(
          { environment: "mainnet", rpc: {}, publicClients: { 56: testnetClient } },
          silentLogger,
        ),
      ),
    ).toBe("INVALID_CONFIG");
  });

  it("createBimaVaults exposes the environment", () => {
    const c = createBimaVaults({
      environment: "testnet",
      rpc: { 10143: "https://rpc.example" },
      logger: silentLogger,
    });
    expect(c.environment).toBe("testnet");
  });
});
