/** Pluggable logger. The SDK never sends telemetry; it only logs through this interface. */
export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

const PREFIX = "[bima-vaults]";

/** Default logger: warnings and errors go to the console; debug/info are dropped. */
export const consoleLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: (message, meta) =>
    meta ? console.warn(PREFIX, message, meta) : console.warn(PREFIX, message),
  error: (message, meta) =>
    meta ? console.error(PREFIX, message, meta) : console.error(PREFIX, message),
};

export const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};
