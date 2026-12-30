import { defineConfig } from "vitest/config";

// The tests load memory plugins from temporary folders, outside the repository.
export default defineConfig({
  server: { fs: { strict: false } },
  test: {
    // `pnpm -r test` runs @solum/core beside @solum/desktop and @solum/daemon on one 4-vCPU CI runner.
    // Suites here start real child processes (stand-in CLIs, python, the forest scripts) and wait on
    // file system and timers, so a starved runner turns load into failures: on main run 52582612353 the
    // same extensions.test.ts test that takes 0.3 s locally timed out at the 5 s default after 5.2 s
    // (the file went from 4.6 s to 10.6 s), and forestPasses.test.ts from 88 s to 118 s. A test budget
    // is not what these suites check, so give the package the runner's headroom; slower suites still
    // pass their own larger timeout.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
