import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts" },
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  target: "es2020",
  external: [
    "react",
    "wagmi",
    "@tanstack/react-query",
    "viem",
    "@bima/vaults-sdk",
    "@bima/vaults-sdk/viem",
  ],
});
