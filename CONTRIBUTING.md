# Contributing

## Setup

```sh
corepack enable        # pnpm version comes from packageManager
pnpm install
pnpm build             # sdk, then react
```

## Checks (all run in CI)

```sh
pnpm lint              # eslint + prettier
pnpm typecheck
pnpm test              # unit tests (no network)
pnpm test:coverage     # ≥ 90% lines on status/, plans/, units/, registry/
pnpm check:packages    # publint + @arethetypeswrong/cli
pnpm size              # size-limit budgets (core ≤ 40 kB, /viem ≤ 8 kB, react ≤ 8 kB gzip)
```

`pnpm audit --prod` covers the published packages. The examples are private and declare all
their packages as devDependencies, so advisories in their wallet-connector tree (wagmi →
WalletConnect / MetaMask SDK) don't block CI; keep the examples' versions current anyway.

## Fixtures, fork and live tests

- `pnpm fixtures:record` re-records real Accountable list/detail/user responses into
  `packages/sdk/test/fixtures/`. Unit tests never hit the network.
- `pnpm test:fork` runs Anvil fork tests (needs [Foundry](https://getfoundry.sh)). Set
  `RPC_1`, `RPC_8453`, `RPC_56`, `RPC_143`, `RPC_10143` to archive-capable RPCs: public RPCs
  often keep only recent state, which makes forks read zeros once the fork block ages out.
  Targets are discovered by status at the fork block; scenarios with no eligible vault are
  skipped with the reason. `BIMA_FORK_DEBUG=/path/file` logs SDK warnings.
- `BIMA_LIVE=1 pnpm test:live` checks Accountable shapes, on-chain verification of every vault,
  and that statuses/filters match direct contract reads. Runs nightly; failures open an issue.

## Commits and changesets

Small, logical commits with [Conventional Commits](https://www.conventionalcommits.org) messages.
Add a changeset (`pnpm changeset`) for any user-facing change.

## Versioning

- Semver. `0.1.0` → `1.0.0-rc.x` (pilot wallet) → `1.0.0`.
- Public API: everything exported from `@bima/vaults-sdk`, `@bima/vaults-sdk/viem` and
  `@bima/vaults-sdk-react`, plus error `code`s. Additive optional fields are minor changes.
- Removals and renames ship with deprecation warnings for at least one minor release first.
- Supported: the latest minor of the current major; Node ≥ 18; viem ^2; React ≥ 18; wagmi ^2;
  TanStack Query ^5.

## Releases

Releases are published from CI only (`.github/workflows/release.yml`): changesets opens a version
PR; merging it publishes to npm with provenance. Prerequisites to confirm before the first
publish: ownership of the `@bima` npm scope, the license, the GitHub repository and its npm token
(or OIDC trusted publishing), and the `npm` environment protection rules.
