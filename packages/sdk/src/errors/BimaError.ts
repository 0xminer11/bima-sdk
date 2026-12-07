import type { Hex } from "viem";
import type { BimaErrorCode } from "./codes.js";

/** Details attached to a decoded contract revert. */
export interface RevertDetails {
  /** Custom error name, when the selector matches a known ABI error. */
  errorName?: string;
  /** Raw 4-byte selector (or `0x` for an empty revert). */
  selector: Hex;
  args?: readonly unknown[];
}

export interface BimaErrorOptions {
  details?: Record<string, unknown> | RevertDetails;
  cause?: unknown;
}

/** The only error type the SDK throws on purpose. Branch on `code`, never on `message`. */
export class BimaError extends Error {
  override readonly name = "BimaError";
  readonly code: BimaErrorCode;
  readonly details: Record<string, unknown> | RevertDetails | undefined;

  constructor(code: BimaErrorCode, message: string, options: BimaErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.code = code;
    this.details = options.details;
  }

  toJSON(): { name: string; code: BimaErrorCode; message: string; details?: unknown } {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      ...(this.details ? { details: this.details } : {}),
    };
  }
}

/** Type guard that also narrows on a specific code. */
export function isBimaError(err: unknown, code?: BimaErrorCode): err is BimaError {
  return err instanceof BimaError && (code === undefined || err.code === code);
}
