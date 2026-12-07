/**
 * `@bima/vaults-sdk/viem`: optional executor for viem WalletClients.
 *
 * This is the only entry point that accepts a wallet client. It never signs on its own: every
 * transaction goes through the wallet (which prompts the user), after the plan is validated and
 * each step (or the whole batch) is simulated.
 *
 * @packageDocumentation
 */
import {
  BimaError,
  BimaErrorCode,
  type BimaVaultsClient,
  CHAINS,
  type ChainId,
  DEFAULT_CONFIRMATIONS,
  escrowAbi,
  getInternals,
  toBimaError,
  type TxPlan,
  type TxStep,
  vaultAbi,
} from "@bima/vaults-sdk";
import {
  type Account,
  type Chain,
  type Hash,
  parseEventLogs,
  type PublicClient,
  type TransactionReceipt,
  type Transport,
  type WalletClient,
} from "viem";
import {
  getCapabilities,
  getChainId,
  sendCalls,
  sendTransaction,
  switchChain,
  waitForCallsStatus,
} from "viem/actions";

export type ExecuteMode = "auto" | "sequential" | "batch";

export interface ExecutePlanOptions {
  client: BimaVaultsClient;
  walletClient: WalletClient<Transport, Chain | undefined, Account | undefined>;
  plan: TxPlan;
  /**
   * `auto` (default): EIP-5792 atomic batch when the wallet supports it on the chain AND the whole
   * plan simulates as `success`; otherwise sequential. `batch` requires both. `sequential` never batches.
   */
  mode?: ExecuteMode;
  /** Confirmations to wait for, as a number or per chain. Defaults: 1/2/3/1/1 (1/8453/56/143/10143). */
  confirmations?: number | Partial<Record<ChainId, number>>;
  /** Called after each confirmed transaction. `index` counts transactions sent, from 0. */
  onStep?: (index: number, hash: Hash, receipt: TransactionReceipt) => void;
  /** Send even if the per-step simulation reverts. Default false. */
  force?: boolean;
  /** Override the public client used for simulation, receipts and block time. */
  publicClient?: PublicClient;
}

export interface ExecutePlanResult {
  hashes: Hash[];
  result: { sharesOut?: bigint; loanOut?: bigint; sharesReturned?: bigint; collateralOut?: bigint };
  mode: "batch" | "sequential";
  /** The last plan executed (differs from the input when it was rebuilt from fresh state). */
  finalPlan: TxPlan;
}

const MAX_TRANSACTIONS = 8;

function sameAddr(a?: string, b?: string): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

function confirmationsFor(chainId: ChainId, c: ExecutePlanOptions["confirmations"]): number {
  if (typeof c === "number") return c;
  return c?.[chainId] ?? DEFAULT_CONFIRMATIONS[chainId] ?? 1;
}

async function ensureWallet(o: ExecutePlanOptions): Promise<Account> {
  const { walletClient, plan } = o;
  const account = walletClient.account;
  if (!account || !sameAddr(account.address, plan.account)) {
    throw new BimaError(
      BimaErrorCode.INVALID_ADDRESS,
      `Wallet account ${account?.address ?? "(none)"} does not match the plan account ${plan.account}`,
      { details: { wallet: account?.address, plan: plan.account } },
    );
  }
  const current = walletClient.chain?.id ?? (await getChainId(walletClient).catch(() => undefined));
  if (current !== plan.chainId) {
    try {
      await switchChain(walletClient, { id: plan.chainId });
    } catch (e) {
      const err = toBimaError(e);
      if (err.code === BimaErrorCode.USER_REJECTED) throw err;
      throw new BimaError(
        BimaErrorCode.CHAIN_NOT_ENABLED,
        `Wallet is on chain ${current ?? "unknown"} and could not switch to ${plan.chainId}`,
        { details: { walletChainId: current, chainId: plan.chainId }, cause: e },
      );
    }
  }
  return account;
}

async function supportsAtomicBatch(o: ExecutePlanOptions, account: Account): Promise<boolean> {
  try {
    const caps = (await getCapabilities(o.walletClient, { account })) as unknown as Record<
      number,
      { atomic?: { status?: string }; atomicBatch?: { supported?: boolean } } | undefined
    >;
    const c = caps?.[o.plan.chainId];
    return (
      c?.atomic?.status === "supported" ||
      c?.atomic?.status === "ready" ||
      c?.atomicBatch?.supported === true
    );
  } catch {
    return false; // wallet_getCapabilities not implemented
  }
}

function parseResult(
  plan: TxPlan,
  receipts: readonly TransactionReceipt[],
  vault: { vault: string; escrow: string } | undefined,
): ExecutePlanResult["result"] {
  const out: ExecutePlanResult["result"] = {};
  const logs = receipts.flatMap((r) => r.logs);
  const add = (k: keyof ExecutePlanResult["result"], v: bigint) => (out[k] = (out[k] ?? 0n) + v);
  const vaultLogs = parseEventLogs({ abi: vaultAbi, logs, strict: false });
  const escrowLogs = parseEventLogs({ abi: escrowAbi, logs, strict: false });
  for (const l of vaultLogs) {
    if (vault && !sameAddr(l.address, vault.vault)) continue;
    if (
      l.eventName === "Deposit" &&
      sameAddr(l.args.owner, plan.account) &&
      l.args.shares !== undefined
    )
      add("sharesOut", l.args.shares);
    if (
      l.eventName === "Withdraw" &&
      sameAddr(l.args.receiver, plan.account) &&
      l.args.assets !== undefined
    )
      add("collateralOut", l.args.assets);
  }
  for (const l of escrowLogs) {
    if (vault && !sameAddr(l.address, vault.escrow)) continue;
    if (
      l.eventName === "Claimed" &&
      sameAddr(l.args.account, plan.account) &&
      l.args.loanAmount !== undefined
    )
      add("loanOut", l.args.loanAmount);
    if (
      l.eventName === "Repaid" &&
      sameAddr(l.args.account, plan.account) &&
      l.args.shareAmount !== undefined
    )
      add("sharesReturned", l.args.shareAmount);
  }
  return out;
}

async function blockTime(pc: PublicClient): Promise<number> {
  const b = await pc.getBlock({ blockTag: "latest" });
  return Number(b.timestamp);
}

async function simulateOne(pc: PublicClient, step: TxStep) {
  try {
    await pc.call({ account: step.from, to: step.to, data: step.data, value: 0n });
    return undefined;
  } catch (e) {
    const err = toBimaError(e, "Simulation failed");
    if (err.code === BimaErrorCode.RPC_ERROR) throw err;
    return err;
  }
}

/**
 * Executes a plan with a viem WalletClient: validates it, then either sends one atomic EIP-5792
 * batch (when supported and fully simulated) or sends steps one by one, simulating each step
 * first and rebuilding the remaining steps from fresh state whenever a step depends on the
 * previous one or the plan has expired.
 */
export async function executePlan(o: ExecutePlanOptions): Promise<ExecutePlanResult> {
  const { client, plan } = o;
  const internals = getInternals(client);
  const pc = o.publicClient ?? internals.publicClient(plan.chainId);
  const confirmations = confirmationsFor(plan.chainId, o.confirmations);
  const mode = o.mode ?? "auto";
  const vaultEntry = internals.vault(plan.vaultId);
  const vaultAddrs = vaultEntry
    ? { vault: vaultEntry.contracts.vault, escrow: vaultEntry.contracts.escrow }
    : undefined;

  try {
    const account = await ensureWallet(o);
    client.tx.validate(plan);

    if (mode !== "sequential" && plan.steps.length > 1) {
      const atomic = await supportsAtomicBatch(o, account);
      if (atomic) {
        const sim = await client.tx.simulate(plan);
        if (sim.status === "revert" && !o.force) {
          throw new BimaError(
            BimaErrorCode.SIMULATION_FAILED,
            `Simulation failed at step ${sim.failedStep}: ${sim.error?.message ?? "reverted"}`,
            { details: { failedStep: sim.failedStep }, cause: sim.error },
          );
        }
        if (sim.status === "success" || (mode === "batch" && o.force)) {
          return await runBatch(o, account, pc, confirmations, vaultAddrs);
        }
      }
      if (mode === "batch") {
        throw new BimaError(
          BimaErrorCode.SIMULATION_FAILED,
          atomic
            ? "Batch mode needs a full-plan simulation (eth_simulateV1), which this RPC doesn't support"
            : "The wallet does not support atomic batching on this chain",
        );
      }
    }
    return await runSequential(o, account, pc, confirmations, vaultAddrs);
  } catch (e) {
    throw toBimaError(e, "Execution failed");
  }
}

async function runBatch(
  o: ExecutePlanOptions,
  account: Account,
  pc: PublicClient,
  confirmations: number,
  vaultAddrs: { vault: string; escrow: string } | undefined,
): Promise<ExecutePlanResult> {
  const { plan } = o;
  const { id } = await sendCalls(o.walletClient, {
    account,
    chain: CHAINS[plan.chainId].viemChain,
    calls: plan.steps.map((s) => ({ to: s.to, data: s.data, value: 0n })),
    forceAtomic: true,
  });
  const status = await waitForCallsStatus(o.walletClient, { id, timeout: 600_000 });
  const receipts = (status.receipts ?? []) as unknown as TransactionReceipt[];
  if (status.status !== "success") {
    throw new BimaError(BimaErrorCode.REVERTED, `Batch ${id} failed (status ${status.status})`, {
      details: { selector: "0x", batchId: id },
    });
  }
  const hashes = [...new Set(receipts.map((r) => r.transactionHash))];
  const full: TransactionReceipt[] = [];
  for (const [i, hash] of hashes.entries()) {
    const r = await pc.waitForTransactionReceipt({ hash, confirmations });
    full.push(r);
    o.onStep?.(i, hash, r);
  }
  return { hashes, result: parseResult(plan, full, vaultAddrs), mode: "batch", finalPlan: plan };
}

async function runSequential(
  o: ExecutePlanOptions,
  account: Account,
  pc: PublicClient,
  confirmations: number,
  vaultAddrs: { vault: string; escrow: string } | undefined,
): Promise<ExecutePlanResult> {
  const { client } = o;
  const internals = getInternals(client);
  let current = o.plan;
  let idx = 0;
  const hashes: Hash[] = [];
  const receipts: TransactionReceipt[] = [];

  while (idx < current.steps.length) {
    if (hashes.length >= MAX_TRANSACTIONS) {
      throw new BimaError(BimaErrorCode.PLAN_TAMPERED, "Too many transactions for one plan");
    }
    if ((await blockTime(pc)) > current.expiresAt) {
      current = await internals.rebuild(current);
      client.tx.validate(current);
      idx = 0;
      continue;
    }
    const step = current.steps[idx]!;
    const simError = await simulateOne(pc, step);
    if (simError && !o.force) {
      throw new BimaError(
        BimaErrorCode.SIMULATION_FAILED,
        `Step ${hashes.length} (${step.kind}) would revert: ${simError.message}`,
        {
          details: { step: hashes.length, kind: step.kind, revert: simError.details },
          cause: simError,
        },
      );
    }
    let gas: bigint;
    try {
      gas = await pc.estimateGas({ account: step.from, to: step.to, data: step.data, value: 0n });
    } catch {
      gas = step.gasFallback;
    }
    const hash = await sendTransaction(o.walletClient, {
      account,
      // the plan's chain (not walletClient.chain, which is stale after a switch): viem asserts
      // the wallet is on it before sending
      chain: CHAINS[step.chainId].viemChain,
      to: step.to,
      data: step.data,
      value: 0n,
      gas,
    });
    const receipt = await pc.waitForTransactionReceipt({ hash, confirmations });
    if (receipt.status !== "success") {
      throw new BimaError(BimaErrorCode.REVERTED, `Transaction ${hash} (${step.kind}) reverted`, {
        details: { selector: "0x", hash, step: hashes.length },
      });
    }
    hashes.push(hash);
    receipts.push(receipt);
    o.onStep?.(hashes.length - 1, hash, receipt);
    idx++;
    const next = current.steps[idx];
    if (next?.dependsOnPrevious) {
      current = await internals.rebuild(current);
      client.tx.validate(current);
      idx = 0;
    }
  }
  return {
    hashes,
    result: parseResult(o.plan, receipts, vaultAddrs),
    mode: "sequential",
    finalPlan: current,
  };
}
