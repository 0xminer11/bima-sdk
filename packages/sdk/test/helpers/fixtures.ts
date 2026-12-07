import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");

export function loadFixture<T = unknown>(rel: string): T {
  return JSON.parse(readFileSync(join(ROOT, rel), "utf8")) as T;
}

export function listFixture(env: "mainnet" | "testnet"): Record<string, unknown[]> {
  return loadFixture(`${env}/list.json`);
}

export function detailFixtures(env: "mainnet" | "testnet"): Map<string, unknown> {
  const dir = join(ROOT, env, "detail");
  const out = new Map<string, unknown>();
  for (const f of readdirSync(dir))
    out.set(f.replace(/\.json$/, ""), loadFixture(`${env}/detail/${f}`));
  return out;
}

/** A fetch that serves recorded fixtures for one environment (404 for anything else). */
export function fixtureFetch(env: "mainnet" | "testnet", calls: string[] = []): typeof fetch {
  const details = detailFixtures(env);
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const path = url.replace(/^https?:\/\/[^/]+\/api/, "");
    if (path.startsWith("/loan?")) return json(listFixture(env));
    const m = /^\/loan\/(\d+)\/(0x[0-9a-fA-F]{40})$/.exec(path);
    if (m) {
      const d = details.get(`${m[1]}-${m[2]!.toLowerCase()}`);
      return d ? json(d) : new Response("not found", { status: 404 });
    }
    const u = /^\/loan\/(\d+)\/(overview|escrow\/position|escrow\/phases)\?user_address=/.exec(
      path,
    );
    if (u) {
      try {
        return json(loadFixture(`${env}/user/${u[1]}-${u[2]!.replace("/", "-")}.json`));
      } catch {
        return new Response("not found", { status: 404 });
      }
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
