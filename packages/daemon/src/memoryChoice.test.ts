import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, plugin: string, ctx: SolumContext, server: http.Server;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "solum-choice-"));
  plugin = path.join(dir, "plugin");
  await mkdir(plugin);
  await describePlugin({ outside: "To example.com" });
  await writeFile(path.join(plugin, "index.mjs"), `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(path.join(dir, "ran"))}, "");
    export default () => ({ list: async () => [], read: async () => null, write: async () => {}, remove: async () => {} });`);
  ctx = await createSolumContext({ workspaceDir: path.join(dir, "workspace"), port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(dir, { recursive: true, force: true });
});
const describePlugin = (more: object = {}) => writeFile(path.join(plugin, "solum-memory.json"), JSON.stringify({ id: "mine", name: "Mine", main: "index.mjs", ...more }));
async function post(what: string, body: object, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/memory/${what}`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() as any };
}

it("shows what a plugin says of itself without running it, and runs only what was shown", async () => {
  const { data: { plugin: seen } } = await post("plugins/look", { dirPath: plugin });
  expect(seen).toMatchObject({ id: "mine", name: "Mine", about: { keeps: "unknown", outside: { says: "To example.com" } } });
  expect(seen).not.toHaveProperty("replaces");
  await describePlugin({ outside: false });
  expect((await post("plugins", { dirPath: plugin, digest: seen.digest })).status).toBe(409);
  expect(existsSync(path.join(dir, "ran"))).toBe(false);
  const { data: { plugin: again } } = await post("plugins/look", { dirPath: plugin });
  const added = await post("plugins", { dirPath: plugin, digest: again.digest });
  expect(added.data).toMatchObject({ kind: "custom:mine", status: { about: { search: "solum", outside: { says: false } } } });
  expect(added.data.status.connected).toBe(true);
  expect(ctx.memoryHub.activeKind).toBe("custom:mine");
  expect(ctx.memoryHub.kinds).toEqual(["custom:mine"]);
  expect((await post("plugins/look", { dirPath: plugin })).data.plugin.replaces).toBe(plugin);
});

it("describes both local choices on first run without creating the unselected wiki", async () => {
  const { memoryStatuses } = await (await fetch(`http://127.0.0.1:${ctx.port}/api/bootstrap`)).json() as any;
  expect(memoryStatuses.filter(({ connected }: any) => connected)).toEqual([]);
  expect(existsSync(path.join(ctx.workspaceDir, "llm-wiki"))).toBe(false);
  expect(memoryStatuses.map(({ kind, about }: any) => [kind, about.pages, about.outside])).toEqual([["memory-forest", "edit", "nothing"], ["llm-wiki", "edit", "nothing"]]);
});

it("looks at a folder and at a copy before anything changes", async () => {
  const folder = path.join(dir, "vault");
  await mkdir(folder); await writeFile(path.join(folder, "Note.md"), "Mine");
  expect((await post("folder/look", { dirPath: folder })).data).toEqual({ folder: { is: "other", pages: 1, more: false, adds: [] } });
  expect((await post("folder/look", { dirPath: path.join(dir, "none") })).status).toBe(400);
  const { data: { preview } } = await post("migrate/preview", { from: "memory-forest", to: "llm-wiki" });
  expect(preview).toMatchObject({ pages: 2, same: 0, renamed: 0 });
  expect((await post("migrate", { from: "memory-forest", to: "llm-wiki", digest: "other" })).status).toBe(409);
  expect((await post("migrate", { from: "memory-forest", to: "llm-wiki", digest: preview.digest })).data).toMatchObject({ migrated: 2 });
  for (const what of ["plugins/look", "folder/look", "migrate/preview"]) expect((await post(what, {}, {})).status).toBe(403);
});
