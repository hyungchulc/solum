import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Keeps the Host of the page. The daemon compares it with the page's Origin, so that no other local website can act as the user.
const daemon = { target: "http://127.0.0.1:47821", changeOrigin: false };

export default defineConfig({
  plugins: [react(), tailwindcss()],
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
