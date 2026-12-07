/**
 * Records real Accountable responses into test/fixtures/ for offline unit tests.
 *   pnpm fixtures:record
 * Records: the list (mainnet + testnet), the detail of every listed vault, and the per-user
 * endpoints for the documented test wallets.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures");
const BASES = {
  mainnet: "https://yield.accountable.capital/api",
  testnet: "https://yield-staging.accountable.capital/api",
} as const;
const LIST_QUERY =
  "status=all&loan_implementation=COLLATERAL_FIXED_TERM&permission_level=0&sort_by=tvl&sort_order=desc";

const USERS: Record<keyof typeof BASES, { id: number; user: string }[]> = {
  mainnet: [{ id: 610051025, user: "0x965293e5e161c65973cb5b0944baaa7fe6c47d23" }],
  testnet: [
    { id: 608280996, user: "0x05797c4fb637dc75fa5f390b9506cebc0c91625e" },
    { id: 608210897, user: "0x05797c4fb637dc75fa5f390b9506cebc0c91625e" },
  ],
};

async function get(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

async function save(rel: string, body: unknown): Promise<void> {
  const file = join(ROOT, rel);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(body, null, 2) + "\n");
  console.log("wrote", rel);
}

for (const env of Object.keys(BASES) as (keyof typeof BASES)[]) {
  const base = BASES[env];
  const list = (await get(`${base}/loan?${LIST_QUERY}`)) as Record<string, unknown[]>;
  await save(`${env}/list.json`, list);
  const rows = ["items", "featured_items", "pre_deposit_items", "private_items"].flatMap(
    (k) =>
      (list[k] ?? []) as { id: number; chain_id: number; loan_address: string; visible: boolean }[],
  );
  for (const r of rows) {
    if (r.id <= 0 || !r.visible) continue;
    const detail = await get(`${base}/loan/${r.chain_id}/${r.loan_address}`);
    await save(`${env}/detail/${r.chain_id}-${r.loan_address.toLowerCase()}.json`, detail);
  }
  for (const { id, user } of USERS[env]) {
    for (const ep of ["overview", "escrow/position", "escrow/phases"]) {
      const body = await get(`${base}/loan/${id}/${ep}?user_address=${user.toLowerCase()}`);
      await save(`${env}/user/${id}-${ep.replace("/", "-")}.json`, body);
    }
  }
}
