import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/dist/**", "**/coverage/**", "**/node_modules/**", "docs/api/**", "**/*.cjs"],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.name='parseFloat']",
          message: "Never parse token amounts as floats; use parseAmount (bigint).",
        },
      ],
    },
  },
  {
    files: ["packages/sdk/src/**/*.ts"],
    rules: {
      "no-console": "error",
    },
  },
  {
    files: ["**/*.mjs", "**/scripts/**", "examples/**"],
    languageOptions: {
      globals: { console: "readonly", process: "readonly", fetch: "readonly", URL: "readonly" },
    },
  },
  {
    files: ["packages/sdk/src/observability/logger.ts", "examples/**", "**/scripts/**"],
    rules: { "no-console": "off" },
  },
);
