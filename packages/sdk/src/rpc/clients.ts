import {
  type Abi,
  type Address,
  type ContractFunctionParameters,
  createPublicClient,
  fallback,
  http,
  type PublicClient,
  webSocket,
} from "viem";
import { CHAINS, type ChainId } from "../config/chains.js";
import { RPC_CONCURRENCY } from "../config/defaults.js";
import { BimaError } from "../errors/BimaError.js";
import { BimaErrorCode } from "../errors/codes.js";
import { toBimaError } from "../errors/decode.js";
import { safeHook, type Hooks } from "../observability/hooks.js";
import type { Logger } from "../observability/logger.js";
import { mapLimit, sleep } from "../util/index.js";

const BATCH_RETRY_DELAY_MS = 400;

export type ReadResult<T = unknown> =
  { status: "success"; result: T } | { status: "failure"; error: unknown };

export interface BlockRef {
  number: bigint;
  timestamp: number;
}

export interface ChainClientsOptions {
  rpc: Map<ChainId, string[] | "public">;
  /** Caller-provided clients; take precedence over `rpc`. */
  provided?: Map<ChainId, PublicClient>;
  logger: Logger;
  hooks?: Hooks;
}

function transportFor(urls: string[] | "public") {
  if (urls === "public") return http(undefined, { retryCount: 1 });
  const ts = urls.map((u) =>
    /^wss?:/i.test(u) ? webSocket(u, { retryCount: 1 }) : http(u, { retryCount: 1 }),
  );
  return ts.length === 1 ? ts[0]! : fallback(ts, { rank: false });
}

/**
 * One viem PublicClient per enabled chain, plus block-pinned batched reads (Multicall3 when
 * deployed on the chain, else parallel `readContract` with a concurrency limit) and a
 * block-time clock used for plan expiry.
 */
export class ChainClients {
  private readonly clients = new Map<ChainId, PublicClient>();
  private readonly multicallOk = new Map<ChainId, Promise<boolean>>();
  /** chainId → (blockTimestamp - localSeconds) at the last observed block. */
  private readonly clockOffset = new Map<ChainId, number>();

  constructor(private readonly opts: ChainClientsOptions) {}

  isEnabled(chainId: ChainId): boolean {
    return this.opts.rpc.has(chainId) || !!this.opts.provided?.has(chainId);
  }

  enabledChains(): ChainId[] {
    return [...new Set([...this.opts.rpc.keys(), ...(this.opts.provided?.keys() ?? [])])];
  }

  get(chainId: ChainId): PublicClient {
    const existing = this.clients.get(chainId);
    if (existing) return existing;
    const provided = this.opts.provided?.get(chainId);
    if (provided) {
      this.clients.set(chainId, provided);
      return provided;
    }
    const urls = this.opts.rpc.get(chainId);
    if (!urls) {
      throw new BimaError(
        BimaErrorCode.CHAIN_NOT_ENABLED,
        `Chain ${chainId} has no RPC configured; add it to config.rpc`,
        { details: { chainId } },
      );
    }
    const client = createPublicClient({
      chain: CHAINS[chainId].viemChain,
      transport: transportFor(urls),
    }) as PublicClient;
    this.clients.set(chainId, client);
    return client;
  }

  /** Latest block (number + timestamp). Also refreshes the chain clock. */
  async latestBlock(chainId: ChainId): Promise<BlockRef> {
    const client = this.get(chainId);
    safeHook(this.opts.hooks, "onRequest", {
      kind: "rpc",
      target: "eth_getBlockByNumber",
      chainId,
    });
    try {
      const block = await client.getBlock({ blockTag: "latest" });
      const ref = { number: block.number, timestamp: Number(block.timestamp) };
      this.observe(chainId, ref.timestamp);
      return ref;
    } catch (e) {
      throw this.rpcError(e, chainId, "Failed to read latest block");
    }
  }

  observe(chainId: ChainId, blockTimestamp: number): void {
    this.clockOffset.set(chainId, blockTimestamp - Math.floor(Date.now() / 1000));
  }

  /**
   * Best estimate of the chain's current block time (seconds), from the last observed block
   * plus elapsed local time. Used only where a synchronous check is required (`validate`).
   */
  estimatedBlockTime(chainId: ChainId): number {
    return Math.floor(Date.now() / 1000) + (this.clockOffset.get(chainId) ?? 0);
  }

  private hasMulticall(chainId: ChainId): Promise<boolean> {
    let p = this.multicallOk.get(chainId);
    if (!p) {
      const mc = this.get(chainId).chain?.contracts?.multicall3?.address as Address | undefined;
      p = mc
        ? this.get(chainId)
            .getCode({ address: mc })
            .then((code) => !!code && code !== "0x")
            .catch(() => {
              // transient RPC failure: don't cache, check again next time
              this.multicallOk.delete(chainId);
              return false;
            })
        : Promise.resolve(false);
      this.multicallOk.set(chainId, p);
    }
    return p;
  }

  /**
   * Reads every call at `blockNumber`. Never throws for individual call failures; throws
   * `RPC_ERROR` only if the batch as a whole could not be executed.
   *
   * If every call of a multi-call batch fails, the batch is retried once: load-balanced public
   * RPCs sometimes route a block-pinned call to a node that is behind, which answers with every
   * call reverting. Partial failures are legitimate and are returned as-is.
   */
  async readMany(
    chainId: ChainId,
    calls: readonly ContractFunctionParameters[],
    blockNumber: bigint,
  ): Promise<ReadResult[]> {
    const first = await this.readManyOnce(chainId, calls, blockNumber);
    if (calls.length > 1 && first.every((r) => r.status === "failure")) {
      this.opts.logger.debug("Every call in the batch failed; retrying once", { chainId });
      await sleep(BATCH_RETRY_DELAY_MS);
      return this.readManyOnce(chainId, calls, blockNumber);
    }
    return first;
  }

  private async readManyOnce(
    chainId: ChainId,
    calls: readonly ContractFunctionParameters[],
    blockNumber: bigint,
  ): Promise<ReadResult[]> {
    if (calls.length === 0) return [];
    const client = this.get(chainId);
    if (await this.hasMulticall(chainId)) {
      safeHook(this.opts.hooks, "onRequest", {
        kind: "rpc",
        target: `multicall(${calls.length})`,
        chainId,
      });
      try {
        const res = await client.multicall({
          contracts: calls as ContractFunctionParameters[],
          allowFailure: true,
          blockNumber,
          batchSize: 0,
        });
        return res.map((r) =>
          r.status === "success"
            ? { status: "success" as const, result: r.result }
            : { status: "failure" as const, error: r.error },
        );
      } catch (e) {
        throw this.rpcError(e, chainId, "Multicall failed");
      }
    }
    safeHook(this.opts.hooks, "onRequest", {
      kind: "rpc",
      target: `eth_call x${calls.length}`,
      chainId,
    });
    return mapLimit(calls, RPC_CONCURRENCY, async (c): Promise<ReadResult> => {
      try {
        const result = await client.readContract({
          ...(c as { address: Address; abi: Abi; functionName: string; args?: readonly unknown[] }),
          blockNumber,
        });
        return { status: "success", result };
      } catch (error) {
        return { status: "failure", error };
      }
    });
  }

  private rpcError(e: unknown, chainId: ChainId, context: string): BimaError {
    const err = toBimaError(e, `${context} on chain ${chainId}`);
    safeHook(this.opts.hooks, "onError", err);
    this.opts.logger.debug(context, { chainId, error: err.message });
    return err;
  }
}
