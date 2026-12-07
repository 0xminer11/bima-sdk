# React (`@bima/vaults-sdk-react`)

```sh
npm i @bima/vaults-sdk @bima/vaults-sdk-react viem wagmi @tanstack/react-query
```

```tsx
const bima = createBimaVaults({ environment: "mainnet", rpc: { 56: BSC_RPC } });

<WagmiProvider config={wagmiConfig}>
  <QueryClientProvider client={queryClient}>
    <BimaVaultsProvider client={bima}>
      <App />
    </BimaVaultsProvider>
  </QueryClientProvider>
</WagmiProvider>;
```

| Hook                                      | Returns                                                         | Notes                                                                                                        |
| ----------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `useBimaVaults(query)`                    | `UseQueryResult<VaultSummary[], BimaError>`                     | 30 s stale time, refetch on window focus                                                                     |
| `useBimaVault(id, { account })`           | `UseQueryResult<VaultSummary, BimaError>`                       | Disabled while `id` is undefined                                                                             |
| `useBimaPlan(action, input \| undefined)` | `UseQueryResult<TxPlan, BimaError>`                             | Pass `undefined` to disable; rebuilds on input change and ~15 s before `expiresAt`; never served past expiry |
| `useBimaExecute(opts?)`                   | `{ execute(plan), status, step, error, hashes, result, reset }` | Uses wagmi's wallet client + `executePlan`; invalidates every vault query of the environment when it settles |

Query keys (`bimaKeys`) start with `["bima-vaults", environment]` and include the chain, vault id
and the **lowercased** account, so caches never mix environments or accounts.

```tsx
function Deposit({ vaultId, account }: Props) {
  const [amount, setAmount] = useState("");
  const plan = useBimaPlan("deposit", amount ? { vaultId, account, amount } : undefined);
  const exec = useBimaExecute();
  if (plan.error) return <p>{plan.error.code}</p>; // e.g. BELOW_MIN_DEPOSIT
  return (
    <>
      <input value={amount} onChange={(e) => setAmount(e.target.value)} />
      <button
        disabled={!plan.data || exec.status === "pending"}
        onClick={() => exec.execute(plan.data!)}
      >
        Deposit
      </button>
    </>
  );
}
```

The package ships no UI. `examples/react-wagmi-wallet` is a reference screen.
