import { describe, expect, it, vi } from "vitest";
import { AccountableClient } from "../../src/accountable/client.js";
import {
  escrowPhasesSchema,
  escrowPositionSchema,
  loanDetailSchema,
  loanListItemSchema,
  overviewSchema,
} from "../../src/accountable/schemas.js";
import { isBimaError } from "../../src/errors/BimaError.js";
import { silentLogger } from "../../src/observability/logger.js";
import { detailFixtures, json, listFixture, loadFixture } from "../helpers/fixtures.js";

const S = "0x80163a9EE622B34Dcb038448735b5eCe7CCF5510";

function client(
  fetchImpl: typeof fetch,
  extra: Partial<ConstructorParameters<typeof AccountableClient>[0]> = {},
) {
  return new AccountableClient({
    baseUrl: "https://acc.example/api/",
    fetch: fetchImpl,
    timeoutMs: 50,
    logger: silentLogger,
    retryDelayMs: 1,
    ...extra,
  });
}

async function codeOf(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    return isBimaError(e) ? e.code : `non-bima:${String(e)}`;
  }
  return "no-throw";
}

describe("Accountable schemas (recorded fixtures)", () => {
  for (const env of ["mainnet", "testnet"] as const) {
    it(`${env}: every list row and every detail parses`, () => {
      const list = listFixture(env);
      const rows = ["items", "featured_items", "pre_deposit_items", "private_items"].flatMap(
        (k) => list[k] ?? [],
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const r of rows) expect(loanListItemSchema.safeParse(r).success).toBe(true);
      for (const [, d] of detailFixtures(env)) {
        const p = loanDetailSchema.safeParse(d);
        expect(p.success, JSON.stringify(p.error?.issues?.slice(0, 2))).toBe(true);
      }
    });
  }

  it("parses per-user endpoints and keeps unknown fields (passthrough)", () => {
    const o = overviewSchema.parse(loadFixture("mainnet/user/610051025-overview.json"));
    expect(o).toHaveProperty("total_invested_in_usd");
    const pos = escrowPositionSchema.parse(
      loadFixture("testnet/user/608280996-escrow-position.json"),
    );
    expect(pos).toHaveProperty("loan_claimed");
    const ph = escrowPhasesSchema.parse(loadFixture("testnet/user/608280996-escrow-phases.json"));
    expect(ph.phases.map((p) => p.key)).toContain("you_borrowed");
    const d = loanDetailSchema.parse({
      ...(detailFixtures("mainnet").values().next().value as object),
      extra_field: 1,
    });
    expect((d as Record<string, unknown>).extra_field).toBe(1);
  });
});

describe("AccountableClient", () => {
  it("merges all four buckets and drops malformed rows", async () => {
    const good = (listFixture("mainnet").items as unknown[])[0];
    const f = vi.fn(async () =>
      json({
        items: [good, { id: "bad" }],
        featured_items: [good],
        pre_deposit_items: [],
        private_items: [good],
      }),
    );
    const rows = await client(f as unknown as typeof fetch).listLoans();
    expect(rows).toHaveLength(3);
    expect(String((f.mock.calls[0] as unknown[])[0])).toBe(
      "https://acc.example/api/loan?status=all&loan_implementation=COLLATERAL_FIXED_TERM&permission_level=0&sort_by=tvl&sort_order=desc",
    );
  });

  it("tolerates missing optional buckets", async () => {
    const f = async () => json({ items: [] });
    expect(await client(f as unknown as typeof fetch).listLoans()).toEqual([]);
  });

  it("ACCOUNTABLE_BAD_RESPONSE for a malformed envelope, detail or invalid JSON", async () => {
    expect(
      await codeOf(client((async () => json({ nope: 1 })) as unknown as typeof fetch).listLoans()),
    ).toBe("ACCOUNTABLE_BAD_RESPONSE");
    expect(
      await codeOf(
        client((async () => json({ loan: {} })) as unknown as typeof fetch).getLoanDetail(56, S),
      ),
    ).toBe("ACCOUNTABLE_BAD_RESPONSE");
    expect(
      await codeOf(
        client(
          (async () => new Response("<html>", { status: 200 })) as unknown as typeof fetch,
        ).listLoans(),
      ),
    ).toBe("ACCOUNTABLE_BAD_RESPONSE");
  });

  it("returns null on a 404 detail (vault doesn't exist), without retrying", async () => {
    const f = vi.fn(async () => new Response("", { status: 404 }));
    expect(await client(f as unknown as typeof fetch).getLoanDetail(56, S)).toBeNull();
    expect(f).toHaveBeenCalledTimes(1);
    expect(String((f.mock.calls[0] as unknown[])[0])).toBe(`https://acc.example/api/loan/56/${S}`);
  });

  it("retries once on 5xx, then succeeds", async () => {
    let n = 0;
    const f = vi.fn(async () =>
      n++ === 0 ? new Response("", { status: 502 }) : json({ items: [] }),
    );
    expect(await client(f as unknown as typeof fetch).listLoans()).toEqual([]);
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("retries once on network errors, then ACCOUNTABLE_UNAVAILABLE and onError", async () => {
    const onError = vi.fn();
    const f = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(
      await codeOf(client(f as unknown as typeof fetch, { hooks: { onError } }).listLoans()),
    ).toBe("ACCOUNTABLE_UNAVAILABLE");
    expect(f).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledOnce();
  });

  it("does not retry 4xx", async () => {
    const f = vi.fn(async () => new Response("", { status: 400 }));
    expect(await codeOf(client(f as unknown as typeof fetch).listLoans())).toBe(
      "ACCOUNTABLE_UNAVAILABLE",
    );
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("times out (and retries) hung requests", async () => {
    const f = vi.fn(
      (_u: unknown, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const t0 = Date.now();
    expect(await codeOf(client(f as unknown as typeof fetch).listLoans())).toBe(
      "ACCOUNTABLE_UNAVAILABLE",
    );
    expect(f).toHaveBeenCalledTimes(2);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("propagates the caller's abort without retrying", async () => {
    const ctrl = new AbortController();
    const f = vi.fn(
      (_u: unknown, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const p = client(f as unknown as typeof fetch, { timeoutMs: 5000 }).listLoans({
      signal: ctrl.signal,
    });
    ctrl.abort(new DOMException("user abort", "AbortError"));
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("lowercases user_address on per-user endpoints and emits onRequest", async () => {
    const onRequest = vi.fn();
    const urls: string[] = [];
    const f = (async (u: string) => {
      urls.push(u);
      if (u.includes("phases")) return json({ loan_token_decimals: 6, phases: [] });
      return json({});
    }) as unknown as typeof fetch;
    const c = client(f, { hooks: { onRequest } });
    const user = "0xABCDEFabcdef0000000000000000000000000000";
    await c.getOverview(1, user);
    await c.getEscrowPosition(1, user);
    await c.getEscrowPhases(1, user);
    expect(urls.every((u) => u.endsWith(user.toLowerCase()))).toBe(true);
    expect(onRequest).toHaveBeenCalledTimes(3);
  });
});
