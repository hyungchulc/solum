import { defineConfig } from "vitest/config";

// The tests load memory plugins from temporary folders, outside the repository.
export default defineConfig({
  server: { fs: { strict: false } },
  test: {
    // `pnpm -r test` runs @solum/daemon beside @solum/core and @solum/desktop on one 4-vCPU CI runner.
    // Suites here open and damage real OneDb databases, start real solumd processes and wait on the file
    // system, so a starved runner turns load into failures: on main run 52656435237 the dbRecovery.test.ts
    // journal-validation case (seven journals plus a broken-JSON and a symlinked journal, each through a
    // full start) timed out at the 5 s default while the file itself ran 17.4 s. A test budget is not what
    // these suites check, so give the package the runner's headroom; slower suites still keep their own
    // larger timeout (appPlugins.test.ts 40 s, pipeline.test.ts hook 30 s).
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
