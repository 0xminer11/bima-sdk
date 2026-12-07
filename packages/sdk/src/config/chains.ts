import type { Chain } from "viem";
import { base, bsc, mainnet, monad, monadTestnet } from "viem/chains";

export type Environment = "mainnet" | "testnet";
export type ChainId = 1 | 8453 | 56 | 143 | 10143;

export interface ChainInfo {
  id: ChainId;
  name: string;
  environment: Environment;
  nativeSymbol: string;
  viemChain: Chain;
  /** Default confirmations the executor waits for. */
  confirmations: number;
}

export const CHAINS: Readonly<Record<ChainId, ChainInfo>> = {
  1: {
    id: 1,
    name: "Ethereum",
    environment: "mainnet",
    nativeSymbol: "ETH",
    viemChain: mainnet,
    confirmations: 1,
  },
  8453: {
    id: 8453,
    name: "Base",
    environment: "mainnet",
    nativeSymbol: "ETH",
    viemChain: base,
    confirmations: 2,
  },
  56: {
    id: 56,
    name: "BNB Chain",
    environment: "mainnet",
    nativeSymbol: "BNB",
    viemChain: bsc,
    confirmations: 3,
  },
  143: {
    id: 143,
    name: "Monad",
    environment: "mainnet",
    nativeSymbol: "MON",
    viemChain: monad,
    confirmations: 1,
  },
  10143: {
    id: 10143,
    name: "Monad Testnet",
    environment: "testnet",
    nativeSymbol: "MON",
    viemChain: monadTestnet,
    confirmations: 1,
  },
};

export const CHAIN_IDS = Object.keys(CHAINS).map(Number) as ChainId[];

export function isChainId(value: unknown): value is ChainId {
  return typeof value === "number" && Object.prototype.hasOwnProperty.call(CHAINS, value);
}

export function chainsForEnvironment(env: Environment): ChainId[] {
  return CHAIN_IDS.filter((id) => CHAINS[id].environment === env);
}

export const DEFAULT_CONFIRMATIONS: Readonly<Record<ChainId, number>> = Object.fromEntries(
  CHAIN_IDS.map((id) => [id, CHAINS[id].confirmations]),
) as Record<ChainId, number>;
