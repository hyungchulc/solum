import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Keeps the Host of the page. The daemon compares it with the page's Origin, so that no other local website can act as the user.
const daemon = { target: "http://127.0.0.1:47821", changeOrigin: false };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  test: {
    pool: "forks",
    // Newer versions of Node have a localStorage of their own, which hides the one of the test page.
    poolOptions: { forks: { execArgv: ["--no-experimental-webstorage"] } },
    // Tests such as the accessibility scan over every view and the end-to-end pipeline walk take several seconds,
    // and more than the 5s default when CI shares the runner with the other workspace test runs.
    testTimeout: 20_000,
  },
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
