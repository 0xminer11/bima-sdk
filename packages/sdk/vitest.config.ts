import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const alias = { "@bima/vaults-sdk": fileURLToPath(new URL("./src/index.ts", import.meta.url)) };

export default defineConfig({
  resolve: { alias },
  test: {
    projects: [
      {
        extends: true,
        test: { name: "unit", include: ["test/unit/**/*.test.ts"], environment: "node" },
      },
      {
        extends: true,
        test: {
          name: "fork",
          include: ["test/fork/**/*.test.ts"],
          testTimeout: 240_000,
          hookTimeout: 240_000,
          pool: "forks",
          poolOptions: { forks: { singleFork: true } },
        },
      },
      {
        extends: true,
        test: { name: "live", include: ["test/live/**/*.test.ts"], testTimeout: 180_000 },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/index.ts", "src/types.ts"],
      reporter: ["text-summary", "text", "lcov"],
      thresholds: {
        "src/status/**": { lines: 90 },
        "src/plans/**": { lines: 90 },
        "src/units/**": { lines: 90 },
        "src/registry/**": { lines: 90 },
      },
    },
  },
});
