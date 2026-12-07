# viem executor (`@bima/vaults-sdk/viem`)

```ts
import { executePlan } from "@bima/vaults-sdk/viem";

const plan = await bima.tx.claim({ vaultId, account });
const { hashes, result, mode } = await executePlan({
  client: bima,
  walletClient, // viem WalletClient whose account is plan.account
  plan,
  mode: "auto", // "auto" | "sequential" | "batch"
  confirmations: { 56: 3 }, // number or per chain; defaults 1/2/3/1/1 for 1/8453/56/143/10143
  onStep: (i, hash, receipt) => console.log(`tx ${i} confirmed`, hash),
  force: false, // send even if a per-step simulation reverts
});
```

What it does:

1. Checks the wallet account equals `plan.account` (`INVALID_ADDRESS` otherwise) and that the
   wallet is on `plan.chainId`, calling `switchChain` if not (`CHAIN_NOT_ENABLED` /
   `USER_REJECTED` if that fails).
2. `client.tx.validate(plan)`.
3. **auto:** uses an atomic EIP-5792 batch only when the wallet reports atomic support for the
   chain **and** `client.tx.simulate(plan)` returns `success` for the whole plan. An
   `incomplete` simulation (RPCs without `eth_simulateV1`, such as the public Monad testnet RPC)
   always falls back to sequential.
4. **sequential:** before each step it checks expiry (rebuilding the plan from fresh state if
   needed), simulates that step with `eth_call` (`SIMULATION_FAILED` unless `force`), sends it,
   waits for the receipt plus confirmations, calls `onStep`, and — when the next step has
   `dependsOnPrevious` — rebuilds the remaining steps from fresh state.
5. Parses `result` from receipt events: `sharesOut`, `loanOut`, `sharesReturned`,
   `collateralOut`. `finalPlan` is the last (possibly rebuilt) plan.

Wallet rejections throw `USER_REJECTED`. Reverted receipts throw `REVERTED`.

The executor never holds keys: every transaction is sent through the wallet client, which
prompts the user or signs according to its own policy.
