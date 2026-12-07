import {
  type BimaError,
  type ChainId,
  type ClaimInput,
  type DepositInput,
  getInternals,
  type ListQuery,
  type RedeemInput,
  type RepayInput,
  toBimaError,
  type TxAction,
  type TxPlan,
  type VaultSummary,
} from "@bima/vaults-sdk";
import {
  executePlan,
  type ExecutePlanOptions,
  type ExecutePlanResult,
} from "@bima/vaults-sdk/viem";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import type { Address, Hash } from "viem";
import { useWalletClient } from "wagmi";
import { bimaKeys } from "./keys.js";
import { useBimaClient } from "./provider.js";

/** Vault list; refetches on window focus with a 30 s stale time. */
export function useBimaVaults(
  query: Omit<ListQuery, "signal"> = {},
  options: { enabled?: boolean } = {},
) {
  const client = useBimaClient();
  return useQuery<VaultSummary[], BimaError>({
    queryKey: bimaKeys.list(client.environment, query),
    queryFn: ({ signal }) => client.vaults.list({ ...query, signal }),
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    enabled: options.enabled ?? true,
  });
}

/** One vault (with the user's position when `account` is set). */
export function useBimaVault(id: string | undefined, opts: { account?: Address | undefined } = {}) {
  const client = useBimaClient();
  return useQuery<VaultSummary, BimaError>({
    queryKey: bimaKeys.vault(client.environment, id ?? "0:", opts.account),
    queryFn: ({ signal }) =>
      client.vaults.get(id!, { ...(opts.account ? { account: opts.account } : {}), signal }),
    enabled: !!id,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });
}

export interface PlanInputs {
  deposit: DepositInput;
  claim: ClaimInput;
  repay: RepayInput;
  redeem: RedeemInput;
}

/** Seconds of margin: a plan is rebuilt this long before its `expiresAt`. */
const PLAN_MARGIN_S = 15;

/**
 * Builds a plan for `action`; pass `undefined` to disable (e.g. while the form is empty).
 * Rebuilds whenever the input changes and before the plan expires; never serves a plan past
 * its `expiresAt` (block time).
 */
export function useBimaPlan<A extends TxAction>(action: A, input: PlanInputs[A] | undefined) {
  const client = useBimaClient();
  const remainingMs = (plan: TxPlan | undefined) => {
    if (!plan) return 0;
    const now = getInternals(client).estimatedBlockTime(plan.chainId as ChainId);
    return Math.max(0, (plan.expiresAt - PLAN_MARGIN_S - now) * 1000);
  };
  const keyInput = input as
    { vaultId: string; account: string; amount?: string; shares?: string } | undefined;
  return useQuery<TxPlan, BimaError>({
    queryKey: keyInput
      ? bimaKeys.plan(client.environment, action, keyInput)
      : (["bima-vaults", client.environment, "plan", "disabled"] as const),
    queryFn: () => (client.tx[action] as (i: PlanInputs[A]) => Promise<TxPlan>)(input!),
    enabled: !!input,
    retry: false,
    gcTime: 0,
    staleTime: (q) => remainingMs(q.state.data as TxPlan | undefined),
    refetchInterval: (q) => {
      const data = q.state.data as TxPlan | undefined;
      return data ? Math.max(1_000, remainingMs(data)) : false;
    },
    refetchOnWindowFocus: true,
  });
}

export interface BimaExecuteState {
  status: "idle" | "pending" | "success" | "error";
  /** Transactions confirmed so far in the current execution. */
  step: number;
  error: BimaError | null;
  hashes: Hash[];
  result: ExecutePlanResult["result"] | undefined;
}

/**
 * Executes plans with wagmi's wallet client (`@bima/vaults-sdk/viem`), tracking progress and
 * invalidating every vault query of this environment once execution settles (on success, and
 * also after a failure part-way through, since earlier steps may already have changed state).
 */
export function useBimaExecute(
  options: Pick<ExecutePlanOptions, "mode" | "confirmations" | "force"> = {},
) {
  const client = useBimaClient();
  const queryClient = useQueryClient();
  const { data: walletClient } = useWalletClient();
  const [progress, setProgress] = useState<{ step: number; hashes: Hash[] }>({
    step: 0,
    hashes: [],
  });

  const mutation = useMutation<ExecutePlanResult, BimaError, TxPlan>({
    mutationFn: async (plan) => {
      if (!walletClient) throw toBimaError(new Error("No wallet connected"), "Execution failed");
      setProgress({ step: 0, hashes: [] });
      return executePlan({
        client,
        walletClient: walletClient as unknown as ExecutePlanOptions["walletClient"],
        plan,
        ...options,
        onStep: (i, hash) => setProgress((p) => ({ step: i + 1, hashes: [...p.hashes, hash] })),
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: bimaKeys.all(client.environment) }),
  });

  const execute = useCallback((plan: TxPlan) => mutation.mutateAsync(plan), [mutation]);
  const state: BimaExecuteState = {
    status: mutation.status,
    step: progress.step,
    error: mutation.error ?? null,
    hashes: progress.hashes,
    result: mutation.data?.result,
  };
  return { execute, reset: mutation.reset, ...state };
}
