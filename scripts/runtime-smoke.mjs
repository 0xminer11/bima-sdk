// Loads the built packages under the current Node version, both as ESM and CJS.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const esm = await import("../packages/sdk/dist/index.js");
const cjs = require("../packages/sdk/dist/index.cjs");
for (const [name, mod] of [
  ["esm", esm],
  ["cjs", cjs],
]) {
  if (typeof mod.createBimaVaults !== "function")
    throw new Error(`${name}: createBimaVaults missing`);
  if (mod.parseAmount("1.5", 6) !== 1_500_000n) throw new Error(`${name}: parseAmount broken`);
  const c = mod.createBimaVaults({
    environment: "testnet",
    rpc: { 10143: "https://rpc.example" },
    logger: mod.silentLogger,
  });
  if (c.environment !== "testnet") throw new Error(`${name}: client broken`);
}
const viemEsm = await import("../packages/sdk/dist/viem/index.js");
const viemCjs = require("../packages/sdk/dist/viem/index.cjs");
if (typeof viemEsm.executePlan !== "function" || typeof viemCjs.executePlan !== "function") {
  throw new Error("viem subpath: executePlan missing");
}
console.log(`runtime smoke OK on Node ${process.version}`);
