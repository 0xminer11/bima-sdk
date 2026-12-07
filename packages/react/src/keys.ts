import type { Environment, ListQuery, TxAction } from "@bima/vaults-sdk";

const lc = (a?: string) => (a ? a.toLowerCase() : undefined);
const sorted = <T>(xs?: readonly T[]) => (xs ? [...xs].map(String).sort() : undefined);

/**
 * Query keys. Every key starts with `["bima-vaults", environment]` and includes the chain,
 * vault id and the lowercased account, so caches never mix environments or accounts.
 */
export const bimaKeys = {
  all: (env: Environment) => ["bima-vaults", env] as const,
  list: (env: Environment, q: Omit<ListQuery, "signal"> = {}) =>
    [
      "bima-vaults",
      env,
      "list",
      {
        chainId: sorted(q.chainId),
        filter: sorted(q.filter),
        status: sorted(q.status),
        collateral: sorted(q.collateral?.map((c) => c.toLowerCase())),
        account: lc(q.account),
        onlyMine: q.onlyMine ?? false,
      },
    ] as const,
  vault: (env: Environment, id: string, account?: string) => {
    const chainId = Number(id.split(":")[0]);
    return ["bima-vaults", env, "vault", chainId, id.toLowerCase(), lc(account)] as const;
  },
  plan: (
    env: Environment,
    action: TxAction,
    input: { vaultId: string; account: string; amount?: string; shares?: string },
  ) => {
    const chainId = Number(input.vaultId.split(":")[0]);
    return [
      "bima-vaults",
      env,
      "plan",
      chainId,
      input.vaultId.toLowerCase(),
      lc(input.account),
      action,
      input.amount ?? input.shares ?? null,
    ] as const;
  },
};
