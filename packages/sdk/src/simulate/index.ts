import type { Hex, PublicClient } from "viem";
import { BimaError } from "../errors/BimaError.js";
import { BimaErrorCode } from "../errors/codes.js";
import { decodeRevertData, toBimaError } from "../errors/decode.js";
import type { SimulationResult, TxPlan, TxStep } from "../types.js";

/** True when the RPC doesn't implement eth_simulateV1. */
export function isUnsupportedMethod(err: unknown): boolean {
  let cur: unknown = err;
  for (let i = 0; cur && typeof cur === "object" && i < 10; i++) {
    const e = cur as { code?: unknown; message?: unknown; name?: unknown; details?: unknown };
    if (e.code === -32601 || e.code === -32602 || e.name === "MethodNotFoundRpcError") return true;
    if (e.name === "MethodNotSupportedRpcError" || e.code === -32004) return true;
    const m = `${typeof e.message === "string" ? e.message : ""} ${typeof e.details === "string" ? e.details : ""}`;
    if (
      /method not found|not supported|does not exist|unknown method|not available|unsupported/i.test(
        m,
      )
    )
      return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

function revertError(err: unknown, data?: Hex): BimaError {
  const e = toBimaError(err, "Simulation failed");
  if (e.code === BimaErrorCode.REVERTED || data === undefined) return e;
  const details = decodeRevertData(data);
  return new BimaError(
    BimaErrorCode.REVERTED,
    `Contract reverted (${details.errorName ?? `selector ${details.selector}`})`,
    { details, cause: err },
  );
}

/** `eth_call` one step from its `from` at the latest block. */
export async function simulateStep(
  client: PublicClient,
  step: TxStep,
): Promise<{ ok: true } | { ok: false; error: BimaError }> {
  try {
    await client.call({ account: step.from, to: step.to, data: step.data, value: 0n });
    return { ok: true };
  } catch (err) {
    const e = toBimaError(err, "Simulation failed");
    if (e.code === BimaErrorCode.RPC_ERROR) throw e;
    return { ok: false, error: e };
  }
}

/**
 * Simulates a plan. One step: `eth_call`. Several steps: `eth_simulateV1` via viem
 * `simulateCalls` when the RPC supports it; otherwise only step 1 is simulated and the result
 * is `incomplete`. Never reports `success` unless every step was simulated.
 */
export async function simulatePlan(client: PublicClient, plan: TxPlan): Promise<SimulationResult> {
  const steps = plan.steps;
  if (steps.length === 0) return { status: "success", simulatedSteps: 0 };
  if (steps.length === 1) {
    const r = await simulateStep(client, steps[0]!);
    return r.ok
      ? { status: "success", simulatedSteps: 1 }
      : { status: "revert", failedStep: 0, error: r.error, simulatedSteps: 1 };
  }
  try {
    const { results } = await client.simulateCalls({
      account: plan.account,
      calls: steps.map((s) => ({ to: s.to, data: s.data, value: 0n })),
    });
    for (let i = 0; i < steps.length; i++) {
      const r = results[i] as { status: string; error?: unknown; data?: Hex } | undefined;
      if (!r) return { status: "incomplete", simulatedSteps: i };
      if (r.status !== "success") {
        return {
          status: "revert",
          failedStep: i,
          error: revertError(r.error ?? new Error("reverted"), r.data),
          simulatedSteps: i + 1,
        };
      }
    }
    return { status: "success", simulatedSteps: steps.length };
  } catch {
    // eth_simulateV1 unavailable (see isUnsupportedMethod) or failed as a whole: we can't
    // attribute a failure to a step, so fall back to simulating step 1 only.
    const r = await simulateStep(client, steps[0]!);
    return r.ok
      ? { status: "incomplete", simulatedSteps: 1 }
      : { status: "revert", failedStep: 0, error: r.error, simulatedSteps: 1 };
  }
}
