import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", "viem/index": "src/viem/index.ts" },
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: false,
  target: "es2020",
  external: ["viem", "zod", "@bima/vaults-sdk"],
});
