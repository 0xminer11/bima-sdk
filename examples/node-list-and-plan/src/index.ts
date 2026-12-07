/**
 * Headless example: list → filter → build plans → print calldata.
 *
 *   pnpm --filter example-node-list-and-plan start                       # testnet, list only
 *   BIMA_ENV=mainnet RPC_56=https://... pnpm --filter example-node-list-and-plan start
 *   ACCOUNT=0x... pnpm --filter example-node-list-and-plan start         # + position + plans
 *
 * Nothing is signed or sent: the printed steps are what any wallet would sign.
 */
import {
  type BimaVaultsClient,
  type ChainId,
  chainsForEnvironment,
  createBimaVaults,
  type Environment,
  formatAmount,
  isBimaError,
  type TxPlan,
  type VaultFilter,
  type VaultSummary,
} from "@bima/vaults-sdk";
import type { Address } from "viem";

const environment = (process.env.BIMA_ENV ?? "testnet") as Environment;
const account = process.env.ACCOUNT as Address | undefined;

// Use your own RPCs in production; "public" falls back to viem's public RPC and logs a warning.
const rpc = Object.fromEntries(
  chainsForEnvironment(environment).map((id) => [id, process.env[`RPC_${id}`] ?? "public"]),
) as Partial<Record<ChainId, string>>;

const client: BimaVaultsClient = createBimaVaults({
  environment,
  rpc,
  hooks: { onVaultRejected: (e) => console.warn(`rejected ${e.id}: ${e.reason}`) },
});

const fmt = (v: bigint, d: number) => formatAmount(v, d, { maxFractionDigits: 6 });
const date = (s?: number) =>
  s ? new Date(s * 1000).toISOString().slice(0, 16).replace("T", " ") : "-";

function row(v: VaultSummary) {
  return {
    chain: v.chainId,
    name: v.name,
    collateral: `${v.collateral.symbol}`,
    status: v.status,
    can:
      Object.entries(v.can)
        .filter(([, ok]) => ok)
        .map(([k]) => k)
        .join(",") || "-",
    filled: `${fmt(v.capacity.filled, v.collateral.decimals)} / ${fmt(v.capacity.max, v.collateral.decimals)}`,
    depositClosesAt: date(v.deadlines.depositClosesAt),
    maturesAt: date(v.deadlines.maturesAt),
    "tvl $ (display)": v.tvlUsd.value?.toFixed(0) ?? "-",
  };
}

function printPlan(plan: TxPlan) {
  console.log(
    `\n  plan: ${plan.action} on ${plan.vaultId} (expires at block time ${plan.expiresAt})`,
  );
  if (plan.warnings.length) console.log(`  warnings: ${plan.warnings.join(", ")}`);
  console.log(
    `  preview: ${JSON.stringify(plan.preview, (_, v) => (typeof v === "bigint" ? v.toString() : v))}`,
  );
  plan.steps.forEach((s, i) => {
    console.log(`  ${i + 1}. [${s.kind}] ${s.description}`);
    console.log(
      `     to=${s.to} value=0 gasFallback=${s.gasFallback} dependsOnPrevious=${s.dependsOnPrevious}`,
    );
    console.log(`     data=${s.data}`);
  });
}

async function tryPlan(label: string, build: () => Promise<TxPlan>) {
  try {
    printPlan(await build());
  } catch (e) {
    if (isBimaError(e)) console.log(`\n  ${label}: not possible → ${e.code}: ${e.message}`);
    else throw e;
  }
}

const all = await client.vaults.list(account ? { account } : {});
console.log(`\n${environment}: ${all.length} verified vaults`);
console.table(all.map(row));

for (const f of [
  "deposit-open",
  "loan-not-accepted",
  "claim-open",
  "redeem-open",
] as VaultFilter[]) {
  const matches = await client.vaults.list({ filter: [f] });
  console.log(`filter ${f.padEnd(18)} → ${matches.map((v) => v.name).join(", ") || "(none)"}`);
}

if (account) {
  const mine = all.filter(
    (v) => v.user && v.user.walletShares + v.user.lockedShares + v.user.owed > 0n,
  );
  console.log(`\npositions of ${account}: ${mine.length}`);
  for (const v of mine) {
    const u = v.user!;
    console.log(
      `\n- ${v.name} [${v.status}] wallet=${fmt(u.walletShares, v.shareDecimals)} locked=${fmt(u.lockedShares, v.shareDecimals)} ` +
        `claimable=${fmt(u.claimable, v.loanToken.decimals)} owed=${fmt(u.owed, v.loanToken.decimals)} ${v.loanToken.symbol} ` +
        `loan=${u.loanStatus} actionNeeded=${u.actionNeeded}`,
    );
    if (v.can.claim) await tryPlan("claim", () => client.tx.claim({ vaultId: v.id, account }));
    if (v.can.repay || v.can.redeem)
      await tryPlan("redeem", () => client.tx.redeem({ vaultId: v.id, account }));
  }
  const open = all.find((v) => v.can.deposit);
  if (open) {
    const amount = formatAmount(open.terms.minDeposit, open.collateral.decimals);
    await tryPlan("deposit", () => client.tx.deposit({ vaultId: open.id, account, amount }));
  }
}
