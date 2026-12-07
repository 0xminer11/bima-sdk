# Example: reference wallet UI (React + wagmi, Monad testnet)

A minimal wallet screen built on `@bima/vaults-sdk-react`: the vault list with the four filters
and "only mine", a vault panel with deadlines and the user's position, and deposit / claim /
repay / redeem flows that show the plan (steps + warnings) before signing.

```sh
pnpm install
pnpm --filter example-react-wagmi-wallet dev        # http://localhost:5173
```

## Run it against an Anvil fork

```sh
anvil --fork-url https://testnet-rpc.monad.xyz --chain-id 10143
VITE_RPC_10143=http://127.0.0.1:8545 pnpm --filter example-react-wagmi-wallet dev
```

Point your browser wallet at `http://127.0.0.1:8545` (chain id 10143). To act as an existing
depositor on the fork, impersonate it (`cast rpc anvil_impersonateAccount 0x…`) and use a wallet
that can send from impersonated accounts, or fund a fresh account with `anvil_setBalance` and
`deal` the collateral (see `packages/sdk/test/fork/anvil.ts`).

## Notes

- **CORS.** Accountable only allows its own origin, so this page reaches Accountable through the
  Vite dev-server proxy in `vite.config.ts` (`/accountable/testnet`). A production web wallet
  needs its own pass-through; see `docs/guides/cors.md`.
- Items from the partner checklist (claim-locks-all-shares acknowledgement, the reclaim
  deadline, display-only USD) are marked `CHECKLIST` in `src/App.tsx`.
- Geo-restrictions and the risk disclaimer are the wallet's responsibility and are not part of
  this example.
