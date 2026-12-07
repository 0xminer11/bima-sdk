/**
 * `@bima/vaults-sdk`: wallet-agnostic SDK for Bima Credit vaults.
 *
 * Discovery comes from Accountable's public API; everything used in a transaction is
 * verified on-chain first. The SDK never handles keys, never signs and never broadcasts.
 *
 * @packageDocumentation
 */
export { createBimaVaults, getInternals, INTERNAL, type ClientInternals } from "./client.js";
export type {
  AccountableValue,
  BimaVaultsClient,
  ClaimInput,
  DepositInput,
  ListQuery,
  PlanWarning,
  RedeemInput,
  RepayInput,
  SimulationResult,
  TokenRef,
  TxAction,
  TxPlan,
  TxStep,
  UserPosition,
  VaultFilter,
  VaultId,
  VaultStatus,
  VaultSummary,
} from "./types.js";

export {
  CHAINS,
  CHAIN_IDS,
  chainsForEnvironment,
  DEFAULT_CONFIRMATIONS,
  isChainId,
  type ChainId,
  type ChainInfo,
  type Environment,
} from "./config/chains.js";
export {
  ACCOUNTABLE_BASE_URLS,
  DEFAULT_MAX_TERM_DAYS,
  DEFAULT_REGISTRY_TTL_MS,
  GAS_FALLBACK,
  LTV_BPS,
  MIN_AMOUNT,
  PLAN_TTL_SECONDS,
  PUBLIC_RPC,
} from "./config/defaults.js";
export type { BimaVaultsConfig } from "./config/validation.js";

export {
  ALL_ERROR_CODES,
  BimaError,
  BimaErrorCode,
  decodeRevertData,
  isBimaError,
  isUserRejection,
  toBimaError,
  type RevertDetails,
} from "./errors/index.js";

export { erc20Abi, escrowAbi, LoanState, strategyAbi, vaultAbi, allAbis } from "./abis/index.js";
export { formatAmount, MAX_UINT256, parseAmount, type FormatAmountOptions } from "./units/index.js";
export {
  consoleLogger,
  silentLogger,
  type Hooks,
  type Logger,
  type RegistryStaleEvent,
  type RequestEvent,
  type VaultRejectedEvent,
} from "./observability/index.js";
export {
  computeVaultState,
  matchesFilter,
  type LoanTerms,
  type StatusInput,
  type VaultState,
} from "./status/index.js";
export { derivePosition, hasPosition, loanStatusOf, type UserReads } from "./positions/index.js";
