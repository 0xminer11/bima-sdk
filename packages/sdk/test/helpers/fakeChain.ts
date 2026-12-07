import {
  type Abi,
  type Address,
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  type Hex,
  multicall3Abi,
  type PublicClient,
  toHex,
} from "viem";
import { monadTestnet } from "viem/chains";

type Handler = (args: readonly unknown[], from?: Address) => unknown;

interface Contract {
  abi: Abi;
  fns: Record<string, Handler | unknown>;
}

/**
 * Minimal in-memory EVM for unit tests: answers eth_call by decoding calldata against the
 * registered contract's ABI and encoding the handler's return value. No Multicall3 code, so
 * the SDK uses its parallel readContract fallback. Unknown functions revert with empty data.
 */
export class FakeChain {
  contracts = new Map<string, Contract>();
  blockNumber = 40_000_000n;
  timestamp = 1_800_000_000;
  calls: { to: string; fn: string }[] = [];
  sent: { method: string; params: unknown }[] = [];
  simulateV1: ((params: unknown) => unknown) | undefined;
  reverts = new Map<string, Hex>();
  /** Serve Multicall3 (getCode returns code, aggregate3 is executed). */
  multicall = false;
  multicallBatches = 0;

  constructor(readonly chain = monadTestnet) {}

  register(address: Address, abi: Abi, fns: Record<string, Handler | unknown>): this {
    this.contracts.set(address.toLowerCase(), { abi, fns });
    return this;
  }

  set(address: Address, fn: string, value: Handler | unknown): void {
    const c = this.contracts.get(address.toLowerCase());
    if (!c) throw new Error(`no contract ${address}`);
    c.fns[fn] = value;
  }

  /** Make `fn` on `address` revert with `data`. */
  revert(address: Address, fn: string, data: Hex = "0x"): void {
    this.reverts.set(`${address.toLowerCase()}:${fn}`, data);
  }

  ethCall(to: Address, data: Hex, from?: Address): Hex {
    const c = this.contracts.get(to.toLowerCase());
    if (!c) throw rpcRevert("0x");
    const { functionName, args } = decodeFunctionData({ abi: c.abi, data });
    this.calls.push({ to: to.toLowerCase(), fn: functionName });
    const rv = this.reverts.get(`${to.toLowerCase()}:${functionName}`);
    if (rv !== undefined) throw rpcRevert(rv);
    if (!(functionName in c.fns)) throw rpcRevert("0x");
    const h = c.fns[functionName];
    const result = typeof h === "function" ? (h as Handler)(args ?? [], from) : h;
    return encodeFunctionResult({ abi: c.abi, functionName, result } as never);
  }

  private aggregate3(data: Hex): Hex {
    this.multicallBatches++;
    const { args } = decodeFunctionData({ abi: multicall3Abi, data });
    const calls = args[0] as readonly { target: Address; allowFailure: boolean; callData: Hex }[];
    const result = calls.map((c) => {
      try {
        return { success: true, returnData: this.ethCall(c.target, c.callData) };
      } catch (e) {
        return { success: false, returnData: ((e as { data?: Hex }).data ?? "0x") as Hex };
      }
    });
    return encodeFunctionResult({ abi: multicall3Abi, functionName: "aggregate3", result });
  }

  client(): PublicClient {
    return createPublicClient({
      chain: this.chain,
      transport: custom({ request: (r) => this.request(r) }, { retryCount: 0 }),
    }) as PublicClient;
  }

  async request({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
    const p = (params ?? []) as unknown[];
    switch (method) {
      case "eth_chainId":
        return toHex(this.chain.id);
      case "eth_blockNumber":
        return toHex(this.blockNumber);
      case "eth_getBlockByNumber":
        return fakeBlock(this.blockNumber, this.timestamp);
      case "eth_getCode": {
        const addr = String(p[0]).toLowerCase();
        return this.multicall && addr === MULTICALL3 ? "0x6080" : "0x";
      }
      case "eth_call": {
        const tx = p[0] as { to: Address; data: Hex; from?: Address };
        if (this.multicall && tx.to.toLowerCase() === MULTICALL3) return this.aggregate3(tx.data);
        return this.ethCall(tx.to, tx.data, tx.from);
      }
      case "eth_simulateV1":
        if (!this.simulateV1) {
          const e = new Error("Method not found") as Error & { code: number };
          e.code = -32601;
          throw e;
        }
        return this.simulateV1(p);
      default:
        this.sent.push({ method, params });
        throw Object.assign(new Error(`unsupported ${method}`), { code: -32601 });
    }
  }
}

const MULTICALL3 = "0xca11bde05977b3631167028862be2a173976ca11";

function rpcRevert(data: Hex): Error {
  return Object.assign(new Error("execution reverted"), { code: 3, data });
}

export function fakeBlock(number: bigint, timestamp: number) {
  return {
    number: toHex(number),
    hash: `0x${"ab".repeat(32)}`,
    parentHash: `0x${"cd".repeat(32)}`,
    timestamp: toHex(timestamp),
    nonce: "0x0000000000000000",
    difficulty: "0x0",
    gasLimit: "0x1c9c380",
    gasUsed: "0x0",
    miner: `0x${"00".repeat(20)}`,
    extraData: "0x",
    baseFeePerGas: "0x1",
    logsBloom: `0x${"00".repeat(256)}`,
    transactionsRoot: `0x${"00".repeat(32)}`,
    stateRoot: `0x${"00".repeat(32)}`,
    receiptsRoot: `0x${"00".repeat(32)}`,
    sha3Uncles: `0x${"00".repeat(32)}`,
    size: "0x0",
    totalDifficulty: "0x0",
    transactions: [],
    uncles: [],
  };
}
