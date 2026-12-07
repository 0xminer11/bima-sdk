# @bima/vaults-sdk

Wallet-agnostic SDK for integrating **Bima Credit vaults** into a wallet: discover vaults, filter
them by live on-chain status, read a user's position, and build **unsigned, ordered transaction
plans** (deposit, claim, repay, redeem) that any signer can sign.

- Discovery comes from Accountable's public API; **every address used in a transaction is first
  bound to the vault's strategy on-chain**.
- Status is computed **on-chain at a single block**, using block time (not the device clock).
- **No keys, no signing, no broadcasting.** Only the optional `@bima/vaults-sdk/viem` subpath
  accepts a wallet client, and it always goes through the wallet.
- Exact approvals only, bigint amounts everywhere, typed errors, fail-closed.

```sh
npm i @bima/vaults-sdk viem
```

`viem` ^2 is a peer dependency; `zod` is the only runtime dependency. Node ≥ 18, modern
browsers, and React Native (pass `accountable.fetch` if your runtime has no global `fetch`).

## Quick start

```ts
import { createBimaVaults, formatAmount } from "@bima/vaults-sdk";

// 1. Create a client. Only the chains you pass RPCs for are enabled.
const bima = createBimaVaults({
  environment: "mainnet", // or "testnet" (Monad testnet)
  rpc: {
    1: "https://eth.your-rpc.example",
    8453: "https://base.your-rpc.example",
    56: "https://bsc.your-rpc.example",
    143: "https://monad.your-rpc.example",
  },
});

// 2. List vaults with the partner filters (they combine as OR).
const open = await bima.vaults.list({ filter: ["deposit-open"], account: user });
const mine = await bima.vaults.list({ account: user, onlyMine: true });

// 3. Build a plan. Preconditions are checked against fresh on-chain state; failures throw a
//    typed BimaError (e.g. DEPOSIT_CLOSED, BELOW_MIN_DEPOSIT, INSUFFICIENT_BALANCE).
const plan = await bima.tx.deposit({ vaultId: open[0].id, account: user, amount: "0.05" });

// 4. Sign. Each step is { to, data, value: 0n }; sign them in order with any wallet stack.
for (const step of plan.steps) {
  console.log(step.kind, step.description, step.to, step.data);
}
```

With viem, let the executor do it (simulation per step, rebuild between dependent steps, EIP-5792
batching when the wallet supports it):

```ts
import { executePlan } from "@bima/vaults-sdk/viem";

const { hashes, result } = await executePlan({ client: bima, walletClient, plan });
console.log(result.sharesOut);
```

## Vault statuses and filters

| Status                | Meaning                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------- |
| `upcoming`            | Terms not set yet                                                                           |
| `deposit-open`        | Deposit window open (`now ≤ termsSetTime + depositPeriod`)                                  |
| `awaiting-acceptance` | Window closed; the borrower may still accept                                                |
| `acceptance-expired`  | Acceptance period passed; Bima will reject the loan manually                                |
| `awaiting-funding`    | Accepted; escrow not funded (or claim not allowed yet)                                      |
| `claim-open`          | Accepted and funded: depositors can claim the USDC loan                                     |
| `matured`             | Term ended (`startTime + duration`); borrowers can repay; redemption waits for the borrower |
| `redeem-open`         | `Repaid`, `Rejected` or `InDefaultClaims`: redeem collateral now (`redeemReason`)           |
| `defaulted`           | `InDefault`                                                                                 |

| Filter              | Matches                                           |
| ------------------- | ------------------------------------------------- |
| `deposit-open`      | `can.deposit` (window open, not full, not paused) |
| `loan-not-accepted` | `awaiting-acceptance` or `acceptance-expired`     |
| `claim-open`        | `can.claim` (can stay true after maturity)        |
| `redeem-open`       | `status === "redeem-open"`                        |

Every summary also carries `can` flags, `capacity`, `deadlines` (`depositClosesAt`, `acceptBy`,
`maturesAt`, `reclaimAfter`), `terms` (`termDays`, `ltvBps: 5000`, minimums), and — when you pass
`account` — the user's position (`walletShares`, `lockedShares`, `claimable`, `owed`,
`loanStatus`, `actionNeeded`). USD values come from Accountable and are display-only
(`{ value, source: "accountable" }`).

Vaults with a term longer than `maxTermDays` (default **31**) are hidden everywhere — 360-day
vaults behave as `VAULT_NOT_FOUND` unless you pass `maxTermDays: 400`.

## Transactions

| Builder                                    | Steps (approvals only when the allowance is short, always exact) | Notes                                  |
| ------------------------------------------ | ---------------------------------------------------------------- | -------------------------------------- |
| `tx.deposit({ vaultId, account, amount })` | collateral `approve(vault)` → `vault.deposit`                    | `preview.sharesOut`                    |
| `tx.claim({ vaultId, account })`           | share `approve(escrow, walletShares)` → `escrow.claim`           | Always warns `CLAIM_LOCKS_ALL_SHARES`  |
| `tx.repay({ vaultId, account, amount? })`  | USDC `approve(escrow)` → `escrow.repay`                          | Partial repay allowed; `"max"` default |
| `tx.redeem({ vaultId, account, shares? })` | [repay if owed] → `requestRedeem` (if needed) → `redeem`         | Redemption is immediate; no queue      |

`tx.redeem` is the "get my collateral back" flow: if the user borrowed and repay is open it
prepends a full repay; if the vault matured but the borrower hasn't repaid yet it returns a
**repay-only** plan with `REDEEM_NOT_OPEN_YET`.

Plans expire **120 s** (block time) after the block they were built at (`plan.expiresAt`).
Steps with `dependsOnPrevious: true` rely on the previous step's effects: if you can't batch
them atomically, wait for the previous receipt and rebuild the plan before sending the next one.

`tx.simulate(plan)` simulates (`eth_call`, or `eth_simulateV1` for several steps; `incomplete`
when the RPC can't simulate the whole plan — never `success` unless every step ran).
`tx.validate(plan)` re-decodes calldata and re-checks every target, spender and receiver
against the verified registry and throws `PLAN_TAMPERED` / `PLAN_EXPIRED`.

## Configuration

```ts
createBimaVaults({
  environment: "mainnet" | "testnet",
  rpc: { [chainId]: "https://…" | ["https://primary…", "https://fallback…"] | "public" },
  publicClients?: { [chainId]: viemPublicClient },     // bring your own transport
  accountable?: { baseUrl?: { mainnet?, testnet? }, fetch?, timeoutMs? },
  cache?: { registryTtlMs? },                           // default 600_000
  maxTermDays?: 31,
  logger?: Logger,                                      // default: console warn/error only
  hooks?: { onRequest, onError, onVaultRejected, onRegistryStale, onPlanBuilt },
});
```

`"public"` uses viem's public RPC for development and logs a warning: use your own RPCs in
production. Mixing environments (e.g. a testnet chain on a mainnet client) throws
`WRONG_ENVIRONMENT`.

## More

- Guides: [headless](../../docs/guides/headless.md) · [viem executor](../../docs/guides/viem.md) ·
  [React](../../docs/guides/react.md) · [CORS for web-page wallets](../../docs/guides/cors.md)
- [Error codes](../../docs/errors.md) · [Partner checklist](../../docs/partner-checklist.md) ·
  [Security](../../SECURITY.md)
