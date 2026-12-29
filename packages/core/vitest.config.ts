import { defineConfig } from "vitest/config";

// The tests load memory plugins from temporary folders, outside the repository.
export default defineConfig({ server: { fs: { strict: false } } });
