import type { Address } from "viem";
import type { ZodType, ZodTypeDef } from "zod";
import type { ChainId } from "../config/chains.js";
import { BimaError } from "../errors/BimaError.js";
import { BimaErrorCode } from "../errors/codes.js";
import { safeHook, type Hooks } from "../observability/hooks.js";
import type { Logger } from "../observability/logger.js";
import { sleep } from "../util/index.js";
import {
  escrowPhasesSchema,
  escrowPositionSchema,
  type EscrowPhases,
  type EscrowPosition,
  type LoanDetail,
  loanDetailSchema,
  type LoanListItem,
  loanListItemSchema,
  loanListResponseSchema,
  type Overview,
  overviewSchema,
} from "./schemas.js";

export const LIST_QUERY =
  "status=all&loan_implementation=COLLATERAL_FIXED_TERM&permission_level=0&sort_by=tvl&sort_order=desc";

export interface AccountableClientOptions {
  baseUrl: string;
  fetch: typeof fetch;
  timeoutMs: number;
  logger: Logger;
  hooks?: Hooks;
  /** Backoff before the single retry. Default 400 ms. */
  retryDelayMs?: number;
}

export interface RequestOptions {
  signal?: AbortSignal;
}

class HttpStatusError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

function isRetryable(err: unknown): boolean {
  if (err instanceof HttpStatusError) return err.status >= 500;
  // network errors (TypeError from fetch) and our own timeouts
  return true;
}

/**
 * Thin client over Accountable's public GET API: 10 s timeout, one retry with backoff
 * (network errors, timeouts and 5xx only), AbortSignal support, injectable fetch,
 * zod-validated responses and typed `ACCOUNTABLE_*` errors.
 */
export class AccountableClient {
  readonly baseUrl: string;
  private readonly opts: AccountableClientOptions;

  constructor(opts: AccountableClientOptions) {
    this.opts = opts;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
  }

  /** Raw list rows from all four buckets, each individually validated. Invalid rows are dropped. */
  async listLoans(o: RequestOptions = {}): Promise<LoanListItem[]> {
    const body = await this.getJson(`/loan?${LIST_QUERY}`, o);
    const env = loanListResponseSchema.safeParse(body);
    if (!env.success) throw badResponse("/loan", env.error.issues);
    const raw = [
      ...env.data.items,
      ...env.data.featured_items,
      ...env.data.pre_deposit_items,
      ...env.data.private_items,
    ];
    const rows: LoanListItem[] = [];
    for (const r of raw) {
      const parsed = loanListItemSchema.safeParse(r);
      if (parsed.success) rows.push(parsed.data);
      else
        this.opts.logger.debug("Dropping malformed Accountable list row", {
          issues: parsed.error.issues.slice(0, 3),
        });
    }
    return rows;
  }

  /** Detail for one strategy. Returns `null` on 404 (the vault doesn't exist). */
  async getLoanDetail(
    chainId: ChainId,
    strategy: Address,
    o: RequestOptions = {},
  ): Promise<LoanDetail | null> {
    const path = `/loan/${chainId}/${strategy}`;
    let body: unknown;
    try {
      body = await this.getJson(path, o);
    } catch (e) {
      if (e instanceof BimaError && e.details && (e.details as { status?: number }).status === 404)
        return null;
      throw e;
    }
    return this.parse(path, loanDetailSchema, body);
  }

  async getOverview(id: number, user: Address, o: RequestOptions = {}): Promise<Overview> {
    const path = `/loan/${id}/overview?user_address=${user.toLowerCase()}`;
    return this.parse(path, overviewSchema, await this.getJson(path, o));
  }

  async getEscrowPosition(
    id: number,
    user: Address,
    o: RequestOptions = {},
  ): Promise<EscrowPosition> {
    const path = `/loan/${id}/escrow/position?user_address=${user.toLowerCase()}`;
    return this.parse(path, escrowPositionSchema, await this.getJson(path, o));
  }

  async getEscrowPhases(id: number, user: Address, o: RequestOptions = {}): Promise<EscrowPhases> {
    const path = `/loan/${id}/escrow/phases?user_address=${user.toLowerCase()}`;
    return this.parse(path, escrowPhasesSchema, await this.getJson(path, o));
  }

  private parse<T>(path: string, schema: ZodType<T, ZodTypeDef, unknown>, body: unknown): T {
    const r = schema.safeParse(body);
    if (!r.success) throw badResponse(path, r.error.issues);
    return r.data;
  }

  /** GET with timeout + one retry. Throws BimaError (or the caller's abort reason). */
  async getJson(path: string, o: RequestOptions = {}): Promise<unknown> {
    const url = `${this.baseUrl}${path}`;
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (o.signal?.aborted) throw o.signal.reason;
      try {
        return await this.once(url, o.signal);
      } catch (err) {
        if (o.signal?.aborted) throw o.signal.reason;
        if (err instanceof BimaError) throw err; // bad JSON etc. — not retryable
        lastErr = err;
        if (attempt === 0 && isRetryable(err)) {
          const base = this.opts.retryDelayMs ?? 400;
          await sleep(base + Math.floor(Math.random() * base), o.signal);
          continue;
        }
        break;
      }
    }
    const status = lastErr instanceof HttpStatusError ? lastErr.status : undefined;
    const error = new BimaError(
      BimaErrorCode.ACCOUNTABLE_UNAVAILABLE,
      `Accountable request failed: ${path} (${lastErr instanceof Error ? lastErr.message : String(lastErr)})`,
      { details: { url, ...(status !== undefined ? { status } : {}) }, cause: lastErr },
    );
    safeHook(this.opts.hooks, "onError", error);
    throw error;
  }

  private async once(url: string, signal?: AbortSignal): Promise<unknown> {
    safeHook(this.opts.hooks, "onRequest", { kind: "accountable", target: url });
    const ctrl = new AbortController();
    const timer = setTimeout(
      () => ctrl.abort(new Error(`timeout after ${this.opts.timeoutMs} ms`)),
      this.opts.timeoutMs,
    );
    const onAbort = () => ctrl.abort(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const res = await this.opts.fetch(url, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: ctrl.signal,
      });
      if (!res.ok) {
        if (res.status === 404) {
          throw new BimaError(BimaErrorCode.ACCOUNTABLE_UNAVAILABLE, `Not found: ${url}`, {
            details: { url, status: 404 },
          });
        }
        throw new HttpStatusError(res.status);
      }
      try {
        return await res.json();
      } catch (e) {
        throw new BimaError(BimaErrorCode.ACCOUNTABLE_BAD_RESPONSE, `Invalid JSON from ${url}`, {
          details: { url },
          cause: e,
        });
      }
    } catch (e) {
      if (ctrl.signal.aborted && !signal?.aborted && !(e instanceof BimaError)) {
        throw ctrl.signal.reason instanceof Error ? ctrl.signal.reason : new Error("timeout");
      }
      throw e;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }
}

function badResponse(path: string, issues: unknown[]): BimaError {
  return new BimaError(
    BimaErrorCode.ACCOUNTABLE_BAD_RESPONSE,
    `Unexpected Accountable response shape for ${path}`,
    { details: { path, issues: issues.slice(0, 5) } },
  );
}
