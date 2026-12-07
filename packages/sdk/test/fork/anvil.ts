import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createServer } from "node:net";
import {
  type Address,
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  type Hex,
  http,
  keccak256,
  pad,
  parseAbi,
  type PublicClient,
  toHex,
} from "viem";
import { CHAINS, type ChainId } from "../../src/config/chains.js";

/** Fork RPCs: `RPC_<chainId>` env vars, else public endpoints (rate-limited; fine for occasional runs). */
export const FORK_RPC: Record<ChainId, string> = {
  1: process.env.RPC_1 ?? "https://ethereum.reth.rs/rpc",
  8453: process.env.RPC_8453 ?? "https://mainnet.base.org",
  56: process.env.RPC_56 ?? "https://bsc-dataseed.bnbchain.org",
  143: process.env.RPC_143 ?? "https://rpc.monad.xyz",
  10143: process.env.RPC_10143 ?? "https://testnet-rpc.monad.xyz",
};

export function anvilAvailable(): boolean {
  try {
    execFileSync(process.env.ANVIL_BIN ?? "anvil", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, () => {
      const a = s.address();
      s.close(() => (typeof a === "object" && a ? resolve(a.port) : reject(new Error("no port"))));
    });
  });
}

export interface Fork {
  chainId: ChainId;
  url: string;
  publicClient: PublicClient;
  stop(): Promise<void>;
  rpc<T = unknown>(method: string, params?: unknown[]): Promise<T>;
  impersonate(address: Address): Promise<void>;
  wallet(address: Address): ReturnType<typeof createWalletClient>;
  deal(token: Address, account: Address, amount: bigint): Promise<void>;
}

export async function startFork(chainId: ChainId): Promise<Fork> {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const proc: ChildProcess = spawn(
    process.env.ANVIL_BIN ?? "anvil",
    ["--fork-url", FORK_RPC[chainId], "--port", String(port), "--silent", "--no-storage-caching"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  let stderr = "";
  proc.stderr?.on("data", (d) => (stderr += String(d)));
  const chain = CHAINS[chainId].viemChain;
  const publicClient = createPublicClient({
    chain,
    transport: http(url, { retryCount: 0 }),
  }) as PublicClient;
  const deadline = Date.now() + 60_000;
  for (;;) {
    if (proc.exitCode !== null)
      throw new Error(`anvil exited (${proc.exitCode}): ${stderr.slice(0, 500)}`);
    try {
      await publicClient.getBlockNumber();
      break;
    } catch {
      if (Date.now() > deadline)
        throw new Error(`anvil fork of ${chainId} did not start: ${stderr.slice(0, 500)}`);
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  const rpc = async <T>(method: string, params: unknown[] = []): Promise<T> =>
    (await publicClient.request({ method: method as never, params: params as never })) as T;

  const fork: Fork = {
    chainId,
    url,
    publicClient,
    rpc,
    async stop() {
      proc.kill("SIGTERM");
      await new Promise((r) => setTimeout(r, 100));
    },
    async impersonate(address) {
      await rpc("anvil_impersonateAccount", [address]);
      await rpc("anvil_setBalance", [address, toHex(10n ** 20n)]);
    },
    wallet(address) {
      return createWalletClient({
        account: address,
        chain,
        transport: http(url, { retryCount: 0 }),
      });
    },
    async deal(token, account, amount) {
      await deal(fork, token, account, amount);
    },
  };
  return fork;
}

const balanceOfAbi = parseAbi(["function balanceOf(address) view returns (uint256)"]);
/** OpenZeppelin v5 upgradeable ERC20 namespaced storage (ERC-7201). */
const OZ_ERC20_NAMESPACE = 0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00n;

/**
 * forge-std style `deal`: finds the balances mapping slot by probing storage (Solidity layout
 * `keccak(key . slot)`, Vyper layout `keccak(slot . key)`, and the OZ v5 namespaced slot) and
 * writes the balance directly.
 */
export async function deal(
  fork: Fork,
  token: Address,
  account: Address,
  amount: bigint,
): Promise<void> {
  const read = () =>
    fork.publicClient.readContract({
      address: token,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [account],
    });
  const target = pad(toHex(amount), { size: 32 });
  const slots: bigint[] = [OZ_ERC20_NAMESPACE, ...Array.from({ length: 60 }, (_, i) => BigInt(i))];
  for (const slot of slots) {
    for (const layout of ["solidity", "vyper"] as const) {
      const key =
        layout === "solidity"
          ? keccak256(
              encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [account, slot]),
            )
          : keccak256(
              encodeAbiParameters([{ type: "uint256" }, { type: "address" }], [slot, account]),
            );
      const prev = await fork.rpc<Hex>("eth_getStorageAt", [token, key, "latest"]);
      await fork.rpc("anvil_setStorageAt", [token, key, target]);
      if ((await read()) === amount) return;
      await fork.rpc("anvil_setStorageAt", [token, key, pad(prev, { size: 32 })]);
    }
  }
  throw new Error(`deal: could not find the balance slot of ${token}`);
}

/** Depositors Accountable knows about (used only to pick accounts to impersonate in tests). */
export async function lendersOf(
  env: "mainnet" | "testnet",
  chainId: number,
  strategy: Address,
): Promise<Address[]> {
  const base =
    env === "mainnet"
      ? "https://yield.accountable.capital/api"
      : "https://yield-staging.accountable.capital/api";
  const res = await fetch(`${base}/loan/${chainId}/${strategy}`);
  if (!res.ok) throw new Error(`Accountable ${env} detail returned HTTP ${res.status}`);
  const body = (await res.json()) as { loan_computed?: { lenders_addresses?: string[] } };
  return (body.loan_computed?.lenders_addresses ?? []) as Address[];
}
