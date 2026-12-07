import type { PublicClient } from "viem";
import * as z from "zod/mini";
import { BimaError } from "../errors/BimaError.js";
import { BimaErrorCode } from "../errors/codes.js";
import type { Hooks } from "../observability/hooks.js";
import type { Logger } from "../observability/logger.js";
import { CHAINS, type ChainId, type Environment, isChainId } from "./chains.js";
import {
  ACCOUNTABLE_BASE_URLS,
  DEFAULT_ACCOUNTABLE_TIMEOUT_MS,
  DEFAULT_MAX_TERM_DAYS,
  DEFAULT_REGISTRY_TTL_MS,
  PUBLIC_RPC,
} from "./defaults.js";

export interface BimaVaultsConfig {
  environment: Environment;
  /**
   * RPC URL(s) per chain. Only listed chains are enabled. Arrays are used as fallbacks in
   * order. Pass `"public"` to use viem's public RPC (development only; logs a warning).
   */
  rpc: Partial<Record<ChainId, string | string[]>>;
  /**
   * Bring-your-own viem PublicClients per chain (custom transports, auth headers, tests).
   * A chain listed here is enabled and takes precedence over `rpc`.
   */
  publicClients?: Partial<Record<ChainId, PublicClient>>;
  accountable?: {
    baseUrl?: Partial<Record<Environment, string>>;
    fetch?: typeof fetch;
    timeoutMs?: number;
  };
  cache?: { registryTtlMs?: number };
  /** Vaults with a longer term are hidden everywhere. Default 31 (hides 360-day vaults). */
  maxTermDays?: number;
  logger?: Logger;
  hooks?: Hooks;
}

export interface ResolvedConfig {
  environment: Environment;
  rpc: Map<ChainId, string[] | "public">;
  publicClients: Map<ChainId, PublicClient>;
  accountableBaseUrl: string;
  fetch: typeof fetch;
  timeoutMs: number;
  registryTtlMs: number;
  maxTermDays: number;
}

const urlSchema = z.url({
  protocol: /^(https?|wss?)$/,
  error: "RPC URL must be an http(s) or ws(s) URL",
});

const rpcValue = z.union([
  z.literal(PUBLIC_RPC),
  urlSchema,
  z.array(urlSchema).check(z.minLength(1)),
]);

const configSchema = z.object({
  environment: z.enum(["mainnet", "testnet"]),
  rpc: z.record(z.string(), rpcValue),
  publicClients: z.optional(z.record(z.string(), z.any())),
  accountable: z.optional(
    z.strictObject({
      baseUrl: z.optional(
        z.strictObject({ mainnet: z.optional(z.url()), testnet: z.optional(z.url()) }),
      ),
      fetch: z.optional(
        z.custom<typeof fetch>((v) => typeof v === "function", "fetch must be a function"),
      ),
      timeoutMs: z.optional(z.int().check(z.positive(), z.maximum(120_000))),
    }),
  ),
  cache: z.optional(z.strictObject({ registryTtlMs: z.optional(z.int().check(z.nonnegative())) })),
  maxTermDays: z.optional(z.int().check(z.positive())),
  logger: z.optional(z.any()),
  hooks: z.optional(z.any()),
});

export function resolveConfig(cfg: BimaVaultsConfig, logger: Logger): ResolvedConfig {
  const parsed = configSchema.safeParse(cfg);
  if (!parsed.success) {
    throw new BimaError(
      BimaErrorCode.INVALID_CONFIG,
      `Invalid config: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ")}`,
      { details: { issues: parsed.error.issues } },
    );
  }
  const env = cfg.environment;
  const checkChain = (key: string, where: string): ChainId => {
    const id = Number(key);
    if (!isChainId(id)) {
      throw new BimaError(
        BimaErrorCode.INVALID_CONFIG,
        `Unsupported chain id in ${where}: ${key}`,
        {
          details: { chainId: key },
        },
      );
    }
    if (CHAINS[id].environment !== env) {
      throw new BimaError(
        BimaErrorCode.WRONG_ENVIRONMENT,
        `Chain ${id} (${CHAINS[id].name}) belongs to ${CHAINS[id].environment}, not ${env}`,
        { details: { chainId: id, environment: env } },
      );
    }
    return id;
  };
  const publicClients = new Map<ChainId, PublicClient>();
  for (const [key, client] of Object.entries(cfg.publicClients ?? {})) {
    const id = checkChain(key, "publicClients");
    if (!client) continue;
    const cid = (client as PublicClient).chain?.id;
    if (cid !== undefined && cid !== id) {
      throw new BimaError(
        BimaErrorCode.INVALID_CONFIG,
        `publicClients[${id}] is configured for chain ${cid}`,
        { details: { chainId: id, clientChainId: cid } },
      );
    }
    publicClients.set(id, client as PublicClient);
  }
  const rpc = new Map<ChainId, string[] | "public">();
  for (const [key, value] of Object.entries(cfg.rpc)) {
    const id = checkChain(key, "rpc");
    if (value === undefined || publicClients.has(id)) continue;
    if (value === PUBLIC_RPC) {
      logger.warn(
        `Using viem's public RPC for chain ${id} (${CHAINS[id].name}). Public RPCs are rate-limited; pass your own RPC URL in production.`,
      );
      rpc.set(id, "public");
    } else {
      rpc.set(id, Array.isArray(value) ? [...value] : [value]);
    }
  }
  if (rpc.size === 0 && publicClients.size === 0) {
    throw new BimaError(
      BimaErrorCode.INVALID_CONFIG,
      "Config must enable at least one chain in rpc",
    );
  }
  const baseUrl = (cfg.accountable?.baseUrl?.[env] ?? ACCOUNTABLE_BASE_URLS[env]).replace(
    /\/+$/,
    "",
  );
  const fetchImpl = cfg.accountable?.fetch ?? globalThis.fetch?.bind(globalThis);
  if (typeof fetchImpl !== "function") {
    throw new BimaError(
      BimaErrorCode.INVALID_CONFIG,
      "No global fetch available; pass accountable.fetch (e.g. in older React Native)",
    );
  }
  return {
    environment: env,
    rpc,
    publicClients,
    accountableBaseUrl: baseUrl,
    fetch: fetchImpl,
    timeoutMs: cfg.accountable?.timeoutMs ?? DEFAULT_ACCOUNTABLE_TIMEOUT_MS,
    registryTtlMs: cfg.cache?.registryTtlMs ?? DEFAULT_REGISTRY_TTL_MS,
    maxTermDays: cfg.maxTermDays ?? DEFAULT_MAX_TERM_DAYS,
  };
}
