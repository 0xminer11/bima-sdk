/**
 * `@bima/vaults-sdk-react`: React hooks for `@bima/vaults-sdk`, built on TanStack Query and wagmi.
 * No UI components: see `examples/react-wagmi-wallet` for a reference UI.
 *
 * @packageDocumentation
 */
export { BimaVaultsProvider, useBimaClient, type BimaVaultsProviderProps } from "./provider.js";
export { bimaKeys } from "./keys.js";
export {
  useBimaExecute,
  useBimaPlan,
  useBimaVault,
  useBimaVaults,
  type BimaExecuteState,
  type PlanInputs,
} from "./hooks.js";
