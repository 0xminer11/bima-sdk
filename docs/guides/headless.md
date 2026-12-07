# Headless integration (any signer)

Use the core package alone when your wallet has its own signing stack (mobile, extension, MPC,
hardware). The SDK gives you unsigned steps; you decide how to sign and send them.

## 1. Discover and display

```ts
const bima = createBimaVaults({ environment: "mainnet", rpc: { 56: BSC_RPC, 1: ETH_RPC } });

const vaults = await bima.vaults.list({
  account, // adds `user` (position) to each summary
  filter: ["deposit-open", "claim-open", "redeem-open"],
  chainId: [56], // optional; must be enabled in `rpc`
  collateral: ["WBNB"], // symbol or address, case-insensitive
});
```

`asOf` tells you the block the status was computed at. Re-list (or `vaults.get(id)`) to refresh;
the registry itself is cached for `cache.registryTtlMs` (10 min). `vaults.refresh()` forces a
re-discovery.

Amounts are `bigint` in raw token units. Use `formatAmount(value, decimals)` for display and
`parseAmount(string, decimals)` for input; never convert amounts through JS `number`.

## 2. Build a plan

```ts
const plan = await bima.tx.redeem({ vaultId, account }); // or deposit / claim / repay
```

Builders throw a `BimaError` with a stable `code` when a precondition fails (see
[errors](../errors.md)). Show `plan.warnings` to the user before signing (see the
[partner checklist](../partner-checklist.md)).

## 3. Sign and send

Each `TxStep` is `{ chainId, from, to, data, value: 0n }` plus `kind`, `description`,
`dependsOnPrevious` and `gasFallback`.

**Atomic batch (EIP-5792).** If your wallet supports `wallet_sendCalls` with atomic execution on
the chain, send all steps in one batch, in order. Only do so when `tx.simulate(plan)` returns
`success`.

**One by one.** For each step:

1. Check `plan.expiresAt` against the chain's latest block timestamp; if passed, rebuild the plan.
2. Optionally `eth_call` the step (from `account`) to catch a revert before prompting the user.
3. Estimate gas. If estimation fails because an earlier step hasn't landed, use `step.gasFallback`.
4. Send it and wait for the receipt (and your confirmation policy).
5. If the **next** step has `dependsOnPrevious: true`, rebuild the plan with the same input (the
   rebuilt plan only contains what is still needed: e.g. after an approval, only the deposit).

```ts
let current = plan;
while (current.steps.length > 0) {
  const step = current.steps[0];
  const hash = await mySigner.send({
    to: step.to,
    data: step.data,
    value: 0n,
    chainId: step.chainId,
  });
  await waitForReceipt(hash);
  if (current.steps.length === 1) break;
  current = await bima.tx[current.action]({ vaultId: current.vaultId, account, ...current.input });
}
```

Before sending a plan that crossed a process boundary (server → device, cache, IPC), call
`bima.tx.validate(plan)`: it re-decodes every step and checks targets, spenders, receivers, chain
and expiry against the verified registry.

## 4. Reading results

Parse the receipts for `Deposit.shares` (vault), `Claimed.loanAmount` and `Repaid.shareAmount`
(escrow) and `Withdraw.assets` (vault). The ABIs are exported (`vaultAbi`, `escrowAbi`).
