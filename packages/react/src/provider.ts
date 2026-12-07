import type { BimaVaultsClient } from "@bima/vaults-sdk";
import { createContext, createElement, type ReactNode, useContext } from "react";

const BimaVaultsContext = createContext<BimaVaultsClient | null>(null);

export interface BimaVaultsProviderProps {
  client: BimaVaultsClient;
  children?: ReactNode;
}

/** Provides a `createBimaVaults()` client to the hooks. Place it inside wagmi + QueryClient providers. */
export function BimaVaultsProvider({ client, children }: BimaVaultsProviderProps) {
  return createElement(BimaVaultsContext.Provider, { value: client }, children);
}

export function useBimaClient(): BimaVaultsClient {
  const client = useContext(BimaVaultsContext);
  if (!client) throw new Error("useBimaClient must be used inside <BimaVaultsProvider>");
  return client;
}
