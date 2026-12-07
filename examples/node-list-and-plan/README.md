# Example: list → filter → plan (Node, headless)

Lists every verified Bima vault, runs the four partner filters, and — when `ACCOUNT` is set —
prints the account's positions and the unsigned transaction plans (targets + calldata) a wallet
would sign. Nothing is signed or sent.

```sh
pnpm install
pnpm --filter example-node-list-and-plan start                         # testnet
BIMA_ENV=mainnet RPC_56=https://your-bsc-rpc pnpm --filter example-node-list-and-plan start
ACCOUNT=0xYourAddress pnpm --filter example-node-list-and-plan start   # + positions and plans
```

`RPC_<chainId>` variables set your RPCs; chains without one use viem's public RPC (development
only — the SDK logs a warning).
