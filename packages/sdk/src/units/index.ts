import { BimaError } from "../errors/BimaError.js";
import { BimaErrorCode } from "../errors/codes.js";

export const MAX_UINT256 = (1n << 256n) - 1n;

const AMOUNT_RE = /^(\d+)(?:\.(\d+))?$/;

function invalid(message: string, value: unknown): BimaError {
  return new BimaError(BimaErrorCode.INVALID_AMOUNT, message, { details: { value } });
}

function assertDecimals(decimals: number): void {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 77) {
    throw invalid(`Invalid token decimals: ${decimals}`, decimals);
  }
}

/**
 * Parses a decimal string into raw token units, exactly. Rejects empty, negative, zero,
 * non-numeric, over-precise (more fraction digits than `decimals`) and > 2^256-1 inputs
 * with `INVALID_AMOUNT`. Never goes through a JS `number`.
 */
export function parseAmount(value: string, decimals: number): bigint {
  assertDecimals(decimals);
  if (typeof value !== "string") throw invalid("Amount must be a decimal string", value);
  const s = value.trim();
  if (s === "") throw invalid("Amount is empty", value);
  const m = AMOUNT_RE.exec(s);
  if (!m) throw invalid(`Amount is not a positive decimal number: "${value}"`, value);
  const whole = m[1] ?? "0";
  const frac = m[2] ?? "";
  if (frac.length > decimals) {
    throw invalid(`Amount has more than ${decimals} fraction digits: "${value}"`, value);
  }
  const raw = BigInt(whole + frac.padEnd(decimals, "0"));
  if (raw === 0n) throw invalid("Amount must be greater than zero", value);
  if (raw > MAX_UINT256) throw invalid("Amount exceeds uint256", value);
  return raw;
}

export interface FormatAmountOptions {
  /** Truncate (never round) to at most this many fraction digits. */
  maxFractionDigits?: number;
  /** Keep trailing zeros up to `decimals` (or `maxFractionDigits`). Default false. */
  padFraction?: boolean;
}

/** Formats raw token units as an exact decimal string (truncating if `maxFractionDigits` is set). */
export function formatAmount(
  value: bigint,
  decimals: number,
  options: FormatAmountOptions = {},
): string {
  assertDecimals(decimals);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  let frac = decimals > 0 ? (abs % base).toString().padStart(decimals, "0") : "";
  if (options.maxFractionDigits !== undefined && options.maxFractionDigits >= 0) {
    frac = frac.slice(0, options.maxFractionDigits);
  }
  if (!options.padFraction) frac = frac.replace(/0+$/, "");
  const out = frac.length > 0 ? `${whole}.${frac}` : whole.toString();
  return negative && abs !== 0n ? `-${out}` : out;
}
