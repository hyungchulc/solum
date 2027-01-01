import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, workspace: string, folder: string, ctx: SolumContext, server: http.Server;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "solum-export-")));
  workspace = path.join(dir, "workspace");
  folder = path.join(dir, "out");
  await mkdir(folder);
  // This test needs the examples of a new workspace, so it asks for them.
  ctx = await createSolumContext({ workspaceDir: workspace, port: 0, seedDemo: true });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  await ctx.dataExport.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  // A plugin has no way to close what it keeps open, and Windows removes no such file.
  await rm(dir, { recursive: true, force: true }).catch((error) => { if (process.platform !== "win32" || error.code !== "EBUSY") throw error; });
});

async function call(method: string, what = "", body?: object, headers = {}) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${what}`, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() };
}
const start = (more = {}) => call("POST", "export", { workspace, folder, ...more });
async function ended() {
  for (;;) {
    const { data } = await call("GET", "export");
    if (!data.export.running) return data.export;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
const big = () => ctx.db.addAttachment({ name: "big.bin", bytes: Buffer.alloc(60_000_000) });

it("says what would go out, writes it in the background, and shows the result to every window", async () => {
  expect((await call("GET", "export")).data).toEqual({ export: null });
  const { data: { plan } } = await call("GET", "export/plan");
  expect(plan).toMatchObject({ counts: { records: 13, chats: 0 }, elsewhere: [], bytes: expect.any(Number) });
  expect(await readdir(folder)).toEqual([]);
  const { status, data } = await start({ language: "ja" });
  expect([status, data.export]).toMatchObject([200, { running: true, step: "files", expected: expect.any(Number) }]);
  const done = await ended();
  expect(done).toMatchObject({ id: data.export.id, running: false, step: "finishing", result: { counts: { records: 13 }, leftOut: [], unknown: [] } });
  expect(await readdir(folder)).toEqual([path.basename(done.result.folder)]);
  expect(await readFile(path.join(done.result.folder, "README.md"), "utf8")).toContain("Solum から書き出した");
  expect(JSON.parse(await readFile(path.join(done.result.folder, "manifest.json"), "utf8")).files).toHaveLength(done.result.files);
});

it("runs one at a time, and leaves nothing when it is stopped or when Solum ends", async () => {
  big();
  const [one, two] = await Promise.all([start(), start()]), running = [one, two].find(({ status }) => status === 200)!;
  expect([one.status, two.status].sort()).toEqual([200, 409]);
  expect((await call("DELETE", "export/another")).status).toBe(409);
  const stopped = await call("DELETE", `export/${running.data.export.id}`);
  expect(stopped.data.export).toMatchObject({ running: false, stopped: true });
  expect(stopped.data.export).not.toHaveProperty("error");
  expect(await readdir(folder)).toEqual([]);
  await start();
  await ctx.dataExport.close();
  expect(await readdir(folder)).toEqual([]);
  expect((await start()).status).toBe(409);
});

it("is only for the workspace and the folders that the window shows", async () => {
  expect((await start({ workspace: "/elsewhere" })).status).toBe(409);
  expect((await call("POST", "export", { workspace, folder }, { "X-Solum-Workspace": "before-a-restore" })).status).toBe(409);
  for (const body of [{ folder: "" }, { copy: "all" }, { copy: [{ dir: "/x" }] }, { copy: [{ system: "llm-wiki", dir: "/x", leadsTo: 1 }] }, { language: "xx" }]) expect((await start(body)).status, JSON.stringify(body)).toBe(400);
  expect((await call("POST", "export", { workspace, folder }, { Origin: "https://elsewhere.example" })).status).toBe(403);
  await start({ copy: [{ system: "llm-wiki", dir: "/not/connected" }] });
  expect(await ended()).toMatchObject({ error: expect.stringContaining("Stale choice"), errorText: { key: expect.any(String) } });
  await start({ folder: path.join(dir, "none") });
  expect(await ended()).toMatchObject({ errorText: { key: "There is no folder at {path}.", params: { path: path.join(dir, "none") } } });
  await start({ folder: workspace });
  expect((await ended()).errorText.key).toContain("cannot go into the workspace");
  expect(await readdir(folder)).toEqual([]);
});

it("copies a folder behind a link only when it leads where the window has shown", async () => {
  const wiki = path.join(dir, "wiki"), real = path.join(dir, "real");
  await mkdir(real); await writeFile(path.join(real, "index.md"), "mine"); await symlink(real, wiki);
  ctx.db.setSetting("memory.connectedDirs", { "llm-wiki": wiki });
  const { data: { plan } } = await call("GET", "export/plan");
  expect(plan.elsewhere).toEqual([{ system: "llm-wiki", dir: wiki, leadsTo: real }]);
  await start({ copy: [{ system: "llm-wiki", dir: wiki }] });
  expect((await ended()).errorText.key).toContain("leads to another place");
  await start({ copy: plan.elsewhere });
  expect((await ended()).result).toMatchObject({ elsewhere: [{ copied: true, leadsTo: real }], leftOut: [] });
  await rm(real, { recursive: true });
  await start({ copy: plan.elsewhere });
  expect((await ended()).result).toMatchObject({ elsewhere: [{ copied: false }], leftOut: [{ reason: "no_folder" }] });
});

it("has the pages of a plugin, by what the plugin says", async () => {
  const plugin = path.join(dir, "plugin");
  await cp(path.join(import.meta.dirname, "../../../examples/memory-plugin"), plugin, { recursive: true });
  const { data: { kind } } = await call("POST", "memory/plugins", { dirPath: plugin }, { "X-Solum-Request": "1" });
  await ctx.memoryHub.getAdapter(kind).importEntries([{ path: "02-ltm/tea.md", title: "Tea", layer: "ltm", content: "# Tea\n\nGreen", updatedAt: new Date().toISOString() }], "user");
  await start();
  const { result } = await ended(), id = kind.slice("custom:".length);
  expect(await readFile(path.join(result.folder, "memory", id, "02-ltm/tea.md"), "utf8")).toContain("Green");
  await rm(plugin, { recursive: true });
});
