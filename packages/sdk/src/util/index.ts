import { type Address, getAddress, isAddress, zeroAddress } from "viem";
import { BimaError } from "../errors/BimaError.js";
import { BimaErrorCode } from "../errors/codes.js";

/** Validates and checksums a caller-supplied address. Throws `INVALID_ADDRESS`. */
export function assertAddress(value: unknown, label = "address"): Address {
  if (typeof value !== "string" || !isAddress(value, { strict: false })) {
    throw new BimaError(BimaErrorCode.INVALID_ADDRESS, `Invalid ${label}: ${String(value)}`, {
      details: { value },
    });
  }
  const addr = getAddress(value);
  if (addr === zeroAddress) {
    throw new BimaError(BimaErrorCode.INVALID_ADDRESS, `${label} must not be the zero address`);
  }
  return addr;
}

export function sameAddress(a: string | undefined | null, b: string | undefined | null): boolean {
  return !!a && !!b && a.toLowerCase() === b.toLowerCase();
}

/** Maps `items` through `fn` with at most `limit` in flight. Preserves order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T, i);
    }
  });
  await Promise.all(workers);
  return out;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
}
