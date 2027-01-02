import { defineConfig } from "vitest/config";
// The alias is Quasar's own, which vitest does not get from `quasar dev`: router/index.ts imports it.
// vitest 2 defaults minWorkers to (CPUs - 1) in `run`; without minWorkers: 1 a bare
// `--maxWorkers=4` makes tinypool throw "minThreads and maxThreads must not conflict" and run no tests.
export default defineConfig({
  resolve: { alias: { "#q-app/wrappers": "@quasar/app-vite/wrappers" } },
  test: { minWorkers: 1 },
});
