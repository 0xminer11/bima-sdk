import type { BimaError } from "../errors/BimaError.js";
import type { Environment } from "../config/chains.js";
import type { TxPlan } from "../types.js";

export interface RequestEvent {
  kind: "accountable" | "rpc";
  /** URL for Accountable requests, RPC method summary for RPC. */
  target: string;
  chainId?: number;
}

export interface VaultRejectedEvent {
  /** `${chainId}:${strategy}` (lowercase). */
  id: string;
  reason: string;
}

export interface RegistryStaleEvent {
  environment: Environment;
  /** ms epoch of the registry being served. */
  fetchedAt: number;
  error: BimaError;
}

/**
 * Observability hooks. All optional; exceptions thrown by hooks are swallowed so a
 * buggy hook can never break the SDK.
 */
export interface Hooks {
  onRequest?(event: RequestEvent): void;
  onError?(error: BimaError): void;
  onVaultRejected?(event: VaultRejectedEvent): void;
  onRegistryStale?(event: RegistryStaleEvent): void;
  /** Called after every successful plan build, with the plan. */
  onPlanBuilt?(plan: TxPlan): void;
}

export function safeHook<K extends keyof Hooks>(
  hooks: Hooks | undefined,
  name: K,
  ...args: Parameters<NonNullable<Hooks[K]>>
): void {
  const fn = hooks?.[name] as ((...a: unknown[]) => void) | undefined;
  if (!fn) return;
  try {
    fn(...args);
  } catch {
    // hooks must never break the SDK
  }
}
