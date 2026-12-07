import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Use the workspace sources directly so the example runs without building the packages.
    alias: {
      "@bima/vaults-sdk/viem": src("../../packages/sdk/src/viem/index.ts"),
      "@bima/vaults-sdk-react": src("../../packages/react/src/index.ts"),
      "@bima/vaults-sdk": src("../../packages/sdk/src/index.ts"),
    },
  },
  server: {
    // Accountable's CORS only allows its own origin, so a wallet running as a web page needs a
    // pass-through. This dev proxy is that pass-through; in production use your own backend.
    proxy: {
      "/accountable/testnet": {
        target: "https://yield-staging.accountable.capital",
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/accountable\/testnet/, "/api"),
      },
      "/accountable/mainnet": {
        target: "https://yield.accountable.capital",
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/accountable\/mainnet/, "/api"),
      },
    },
  },
});
