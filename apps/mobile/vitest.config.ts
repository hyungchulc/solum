import { defineConfig } from "vitest/config";

// Only what has no screen. `test/door.test.ts` starts the real solumd from this repository, so the packages at the root have to be installed and built.
export default defineConfig({ test: { include: ["test/**/*.test.ts"] } });
