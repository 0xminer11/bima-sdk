# Error codes

Every error the SDK throws on purpose is a `BimaError` with a stable `code`. Branch on `code`,
never on `message`. `details` carries structured context (amounts as `bigint`, the failing read,
the revert selector…). `isBimaError(e, code?)` is a type guard.

| Code                       | Thrown when                                                                                                                            | What to do                                                        |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| **Config and environment** |                                                                                                                                        |                                                                   |
| `INVALID_CONFIG`           | `createBimaVaults` config fails validation (unknown chain, bad URL, no chain enabled, no `fetch`)                                      | Fix the config                                                    |
| `CHAIN_NOT_ENABLED`        | A call targets a chain with no RPC in `config.rpc`, or the wallet couldn't switch to the plan's chain                                  | Add an RPC / ask the user to switch                               |
| `WRONG_ENVIRONMENT`        | A chain or vault of the other environment is used (e.g. testnet on a mainnet client)                                                   | Use a client for that environment                                 |
| **Vault lookup**           |                                                                                                                                        |                                                                   |
| `VAULT_NOT_FOUND`          | Unknown or malformed vault id, a vault hidden by `maxTermDays`, or one that failed verification                                        | Refresh the list                                                  |
| `VAULT_UNVERIFIED`         | On-chain state is inconsistent with a known vault (e.g. unknown loan state)                                                            | Treat the vault as unavailable                                    |
| **Input**                  |                                                                                                                                        |                                                                   |
| `INVALID_ADDRESS`          | `account` isn't a valid non-zero address; the wallet account differs from `plan.account`; `onlyMine` without `account`                 | Fix the input                                                     |
| `INVALID_AMOUNT`           | Amount is empty, negative, zero, non-numeric, has more fraction digits than the token's decimals, or exceeds uint256                   | Fix the input                                                     |
| **Deposit**                |                                                                                                                                        |                                                                   |
| `DEPOSIT_CLOSED`           | Status isn't `deposit-open`                                                                                                            | Hide the action                                                   |
| `BELOW_MIN_DEPOSIT`        | Amount < `terms.minDeposit`                                                                                                            | Show the minimum (`details.minDeposit`)                           |
| `ABOVE_MAX_DEPOSIT`        | Amount > `vault.maxDeposit(account)` (0 when paused, closed or full)                                                                   | Show the maximum (`details.maxDeposit`)                           |
| `INSUFFICIENT_BALANCE`     | Not enough collateral (deposit), loan token (repay) or shares (redeem with an explicit amount)                                         | Show the balance                                                  |
| **Claim**                  |                                                                                                                                        |                                                                   |
| `CLAIM_NOT_OPEN`           | Not `ongoing && funded && isClaimAllowed` (older escrows without `isClaimAllowed()` are treated as not allowed)                        | Hide the action                                                   |
| `NOTHING_TO_CLAIM`         | `escrow.pending(account) == 0`                                                                                                         | Hide the action                                                   |
| **Repay**                  |                                                                                                                                        |                                                                   |
| `REPAY_NOT_OPEN`           | Repay needs `Repaid`, or ongoing and matured. Also thrown by `redeem` when the user owes and neither repay nor redeem is open          | Show `deadlines.maturesAt`                                        |
| `NOTHING_TO_REPAY`         | `escrow.loanClaimed(account) == 0`                                                                                                     | Hide the action                                                   |
| `ABOVE_OUTSTANDING`        | Repay amount > what's owed                                                                                                             | Cap at `details.owed` (or use `"max"`)                            |
| **Redeem**                 |                                                                                                                                        |                                                                   |
| `REDEEM_NOT_OPEN`          | Not `Repaid`, `Rejected` or `InDefaultClaims`, and nothing to repay first                                                              | Hide the action                                                   |
| `NOTHING_TO_REDEEM`        | No redeemable shares                                                                                                                   | Hide the action                                                   |
| `BELOW_MIN_REDEEM`         | Shares < `max(minRedeem, 10_000)` raw units                                                                                            | Show the minimum                                                  |
| `INVALID_REMAINDER`        | Shares left after redeeming would be > 0 but < `minRedeem`                                                                             | Redeem everything or leave ≥ `minRedeem`                          |
| **Plans**                  |                                                                                                                                        |                                                                   |
| `PLAN_EXPIRED`             | Block time is past `plan.expiresAt` (built + 120 s)                                                                                    | Rebuild the plan                                                  |
| `PLAN_TAMPERED`            | `validate` found a mismatch (target, spender, receiver, calldata, chain, value, step order, expiry field, unknown vault)               | Discard the plan and rebuild it                                   |
| **Execution**              |                                                                                                                                        |                                                                   |
| `SIMULATION_FAILED`        | The executor's simulation of a step (or the whole batch) reverted                                                                      | Show the decoded revert (`cause`)                                 |
| `REVERTED`                 | A contract reverted (simulation or receipt). `details: { errorName?, selector, args? }`; unknown errors keep the raw 4-byte `selector` | Show `errorName` if present                                       |
| `USER_REJECTED`            | The user or wallet rejected the request (EIP-1193 4001)                                                                                | No-op                                                             |
| **Transport**              |                                                                                                                                        |                                                                   |
| `RPC_ERROR`                | An RPC request failed or a vault's state couldn't be read                                                                              | Retry; check the RPC                                              |
| `ACCOUNTABLE_UNAVAILABLE`  | Accountable unreachable after one retry, timed out (10 s), or returned an HTTP error, with no cached registry to serve                 | Retry later; cached registries are served `stale: true` meanwhile |
| `ACCOUNTABLE_BAD_RESPONSE` | Accountable returned invalid JSON or an unexpected shape                                                                               | Report it; the nightly check alerts on this too                   |

Builders check preconditions **in the order listed per action** and throw the first failure.
Known custom errors decoded from reverts: `RedeemNotAllowed`, `ExceedsMaxRedeem`,
`InsufficientShares`, `InsufficientAmount`, `InsufficientLiquidity`, `ExceedsRedeemLimit`,
`NoRedeemRequest`, `SharesNotTransferable` (vault); `RepayNotAllowed`, `NothingToRepay`,
`AlreadyRepaid`, `ExceedsOutstanding`, `InsufficientAmount`, `LoanNotOngoing` (escrow).
Deposit-side reverts aren't in the ABI: the deposit builder prevents them with preconditions,
and any that still occur surface as `REVERTED` with the raw selector.
