# CORS note for web-page wallets

The SDK calls Accountable's public GET API directly:

| Environment | Host                                            |
| ----------- | ----------------------------------------------- |
| mainnet     | `https://yield.accountable.capital/api`         |
| testnet     | `https://yield-staging.accountable.capital/api` |

Accountable's CORS policy currently allows only `https://accountable.bima.money`. That matters
**only** for wallets that run as an ordinary web page (the request comes from a browser origin).
These are unaffected: mobile apps, browser-extension background/service-worker scripts (with host
permissions), desktop apps and servers.

A web-page wallet points the SDK at its own pass-through:

```ts
createBimaVaults({
  environment: "mainnet",
  rpc: {/* … */},
  accountable: { baseUrl: { mainnet: "https://wallet.example/api/accountable" } },
});
```

The pass-through only needs to forward these GET paths unchanged (query strings included) to the
Accountable host and return the JSON:

- `/loan?…` (vault list)
- `/loan/{chainId}/{strategy}` (vault detail)
- `/loan/{id}/overview?user_address=…` (optional, display-only USD)

It must not rewrite responses. The SDK treats Accountable data as untrusted anyway: every address
is verified on-chain before use, so a compromised pass-through can hide vaults but can't redirect
transactions.

The example in `examples/react-wagmi-wallet/vite.config.ts` shows a dev-server version.
