# Partner checklist

Before shipping Bima vaults in your wallet:

1. **Show `CLAIM_LOCKS_ALL_SHARES` before signing a claim.** Claiming moves _every_ vault share
   in the wallet into the escrow until the user repays. Make the user acknowledge it.
2. **Show the reclaim deadline once the borrower has repaid.** `deadlines.reclaimAfter`
   (`repaidAt + reclaimGracePeriod`) is when the manager may take the locked shares of users who
   still owe. Plans carry `RECLAIM_DEADLINE` and `plan.deadlines.reclaimAfter`.
3. **Geo-restrictions and the risk disclaimer are your responsibility, not the SDK's.** Bima's
   own app blocks restricted jurisdictions and requires users to accept a signed risk disclaimer
   before depositing. Apply your own equivalent policy. The SDK contains no geo-blocking,
   IP/country checks, or disclaimer text, signing or storage.
4. **Exact approvals only.** The SDK only produces exact approvals; don't replace them with
   unlimited allowances in your signing flow.
5. **USD values are display-only.** `tvlUsd` and `user.valueUsd` come from Accountable (tagged
   `source: "accountable"`) and may be stale or missing. There is no on-chain price feed;
   transactions never depend on them.
6. **Use your own RPCs in production.** `"public"` RPCs are rate-limited and log a warning.
   Configure fallbacks with arrays (`rpc: { 56: [primary, backup] }`).

Also recommended:

- Show `REDEEM_NOT_OPEN_YET` clearly: the plan only repays; collateral comes back once the
  borrower repays the vault.
- Display deadlines from `deadlines` (block time), not computed from the device clock.
- Rebuild plans after `expiresAt` (the viem executor and React hooks do this for you), and call
  `tx.validate(plan)` before signing a plan that was stored or passed between processes.
- Web-page wallets: route Accountable through your own pass-through ([CORS note](guides/cors.md)).
- Subscribe to `hooks.onVaultRejected` and `hooks.onRegistryStale` in your monitoring.
