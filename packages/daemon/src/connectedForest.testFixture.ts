import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ForestRunner } from "@solum/core";
import { expect, vi } from "vitest";
import type { SolumContext } from "./app.js";

/** Connect through the daemon so its settings and live adapter agree. Only the external CLI is substituted. */
export async function connectTestForest(ctx: SolumContext, run: ForestRunner) {
  const dirPath = await mkdtemp(join(ctx.workspaceDir, "agent-forest-"));
  await writeFile(join(dirPath, "forest.toml"), "");
  const activate = ctx.memoryHub.activateFolder.bind(ctx.memoryHub);
  const stub = vi.spyOn(ctx.memoryHub, "activateFolder").mockImplementationOnce((kind, dir, options, save) =>
    activate(kind, dir, { ...options, run }, save));
  try {
    const response = await fetch(`http://127.0.0.1:${ctx.port}/api/memory/connect`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Solum-Request": "1" },
      body: JSON.stringify({ kind: "memory-forest", dirPath, replace: ctx.memoryHub.instance() }),
    });
    expect(response.status, await response.text()).toBe(200);
  } finally { stub.mockRestore(); }
}
