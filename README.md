# Bima Vaults SDK

SDKs for wallet providers to integrate **Bima Credit vaults**: fixed-term, 0%-interest
collateral loans on Accountable (deposit BTC-like collateral, claim a USDC loan at 50% LTV,
repay and redeem the collateral after the term).

| Package                                          | What                                                                                                                                                      |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`@bima/vaults-sdk`](packages/sdk)               | Headless core: discovery (Accountable) + on-chain verification, live status and filters, positions, unsigned transaction plans, simulation and validation |
| [`@bima/vaults-sdk/viem`](packages/sdk/src/viem) | Optional executor for viem wallet clients (sequential or EIP-5792 batches)                                                                                |
| [`@bima/vaults-sdk-react`](packages/react)       | Optional React hooks (TanStack Query + wagmi)                                                                                                             |

```ts
import { createBimaVaults } from "@bima/vaults-sdk";

const bima = createBimaVaults({
  environment: "mainnet",
  rpc: { 56: "https://bsc.your-rpc.example" },
});
const vaults = await bima.vaults.list({ filter: ["deposit-open"], account });
const plan = await bima.tx.deposit({ vaultId: vaults[0].id, account, amount: "0.05" });
// plan.steps → [{ to, data, value: 0n, … }] — sign with any wallet
```

## Docs

- [SDK README and quick start](packages/sdk/README.md)
- Guides: [headless](docs/guides/headless.md) · [viem executor](docs/guides/viem.md) ·
  [React](docs/guides/react.md) · [CORS for web-page wallets](docs/guides/cors.md)
- [Error codes](docs/errors.md) · [Partner checklist](docs/partner-checklist.md) ·
  [Security](SECURITY.md) · [Contributing, testing and releases](CONTRIBUTING.md)
- API reference: `pnpm docs:api` (typedoc → `docs/api/`)
- Examples: [headless Node](examples/node-list-and-plan) ·
  [React/wagmi reference wallet](examples/react-wagmi-wallet)

## Chains

| Environment | Chains                                                 |
| ----------- | ------------------------------------------------------ |
| `mainnet`   | Ethereum (1), Base (8453), BNB Chain (56), Monad (143) |
| `testnet`   | Monad Testnet (10143)                                  |
