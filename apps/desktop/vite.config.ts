import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Keeps the Host of the page. The daemon compares it with the page's Origin, so that no other local website can act as the user.
const daemon = { target: "http://127.0.0.1:47821", changeOrigin: false };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Newer versions of Node have a localStorage of their own, which hides the one of the test page.
  // `pnpm -r test` runs @solum/desktop beside @solum/core and @solum/daemon on one 4-vCPU CI runner.
  // These jsdom suites wait on real timers (findBy/waitFor) while the core suites saturate the machine,
  // so a starved runner turns load into a timeout at vitest's 5 s default. The slow flows here already
  // carry 15–20 s ceilings of their own (aggregate axe scans, syncPanel, the daemon-backed pipeline);
  // give the package that same headroom, as packages/core/vitest.config.ts does. Tests that need more
  // keep their larger timeout. Hooks here also wait on real processes (pipeline.test.tsx's afterEach
  // kills the real solumd and waits for it to exit; its beforeEach already declares 20 s), so the hook
  // default of 10 s gets the same headroom.
  test: { setupFiles: ["./src/testSetup.ts"], testTimeout: 15_000, hookTimeout: 15_000, pool: "forks", poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] } } },
  server: {
    port: 1420,
    strictPort: true,
    proxy: {
      "/api": daemon,
      "/mcp": daemon,
      "/health": daemon,
    },
  },
});
