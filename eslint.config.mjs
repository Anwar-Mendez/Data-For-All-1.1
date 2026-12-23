// eslint.config.mjs
//
// Antes `npm run lint` fallaba: no existía configuración de ESLint y en Next 16
// el comando `next lint` fue eliminado. Esta es la configuración plana (flat
// config) recomendada por Next.

import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "node_modules/**",
  ]),
  {
    rules: {
      // Los `any` explícitos quedan como aviso, no como error de build.
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
]);
