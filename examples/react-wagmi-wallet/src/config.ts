import { createBimaVaults } from "@bima/vaults-sdk";
import { createConfig, http, injected } from "wagmi";
import { monadTestnet } from "wagmi/chains";

/**
 * VITE_RPC_10143: your Monad testnet RPC, or an Anvil fork (`anvil --fork-url https://testnet-rpc.monad.xyz`
 * → http://127.0.0.1:8545). Falls back to the public RPC.
 */
const rpcUrl = import.meta.env.VITE_RPC_10143 as string | undefined;

export const wagmiConfig = createConfig({
  chains: [monadTestnet],
  connectors: [injected()],
  transports: { [monadTestnet.id]: http(rpcUrl) },
});

export const bima = createBimaVaults({
  environment: "testnet",
  rpc: { 10143: rpcUrl ?? "public" },
  // Accountable through the dev-server pass-through (see vite.config.ts and docs/guides/cors.md).
  accountable: { baseUrl: { testnet: `${window.location.origin}/accountable/testnet` } },
});
