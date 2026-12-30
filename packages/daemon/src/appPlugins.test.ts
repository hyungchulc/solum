import { appendFileSync, cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyRestore, createBackup, prepareRestore } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

// Each run starts a program, and a busy computer takes its time for that.
vi.setConfig({ testTimeout: 40_000 });
let root: string, dir: string, ctx: SolumContext, server: http.Server;
async function start(finishRestore = false) {
  ctx = await createSolumContext({ workspaceDir: join(root, "workspace"), port: 0, finishRestore });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
}
async function stop() {
  ctx.appPlugins.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
}
beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "solum-app-plugin-routes-")));
  dir = join(root, "plugin");
  cpSync(join(import.meta.dirname, "../../../examples/app-plugin"), dir, { recursive: true });
  await start();
});
afterEach(async () => { await stop(); rmSync(root, { recursive: true, force: true }); });

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
const add = async () => {
  const { preview } = (await call("POST", "app-plugins/preview", { dir })).data;
  return call("POST", "app-plugins", { dir: preview.dir, digest: preview.digest });
};

it("adds a plugin only for the app and after its files were shown, and runs only what it has", async () => {
  expect((await call("POST", "app-plugins", { dir, digest: "x" }, {})).status).toBe(403);
  expect(await call("POST", "app-plugins", { dir, digest: "x" })).toMatchObject({ status: 409, data: { text: { key: "The plugin has changed since you looked at it, so nothing was switched on. Look at it again." } } });
  expect(await call("POST", "app-plugins/preview", { dir: join(root, "gone") })).toMatchObject({ status: 400, data: { text: { key: "There is no folder at {path}." } } });
  expect((await call("GET", "bootstrap")).data.appPlugins).toEqual([]);
  expect(await add()).toMatchObject({ status: 200, data: { plugin: { id: "reading-list", enabled: true } } });
  expect((await call("GET", "bootstrap")).data.appPlugins).toMatchObject([{ id: "reading-list", contributes: { commands: [{ id: "open" }, { id: "next" }] } }]);

  expect((await call("POST", "app-plugins/reading-list/commands/open", {}, {})).status).toBe(403);
  expect(await call("POST", "app-plugins/reading-list/commands/open")).toEqual({ status: 200, data: { outcome: { panel: "list" } } });
  expect((await call("POST", "app-plugins/reading-list/commands/other")).status).toBe(404);
  expect((await call("POST", "app-plugins/__proto__/commands/open")).status).toBe(404);
  const { data } = await call("POST", "app-plugins/reading-list/panels/list", { action: "add", values: { title: "Dune" } });
  expect(data.view.blocks[1]).toMatchObject({ type: "table", rows: [[1, "Dune"]] });
  expect((await call("POST", "app-plugins/reading-list/panels/list", { action: "add", values: { title: [] } })).status).toBe(400);

  // Agents have no way to them.
  const tools = await fetch(`http://127.0.0.1:${ctx.port}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  expect(await tools.text()).not.toContain("plugin");

  expect((await call("PATCH", "app-plugins/reading-list", { permission: "records.create", allowed: false })).data.plugin.permissions[1]).toEqual({ name: "records.create", allowed: false });
  expect(await call("POST", "app-plugins/reading-list/commands/next")).toMatchObject({ status: 502, data: { text: { key: "{name}: {reason}" } } });
  expect((await call("PATCH", "app-plugins/reading-list", { enabled: false })).data.plugin.enabled).toBe(false);
  expect((await call("GET", "bootstrap")).data.appPlugins).toEqual([]);
  expect((await call("POST", "app-plugins/reading-list/commands/open")).data.error).toBe("This plugin is off.");
  expect((await call("DELETE", "app-plugins/reading-list")).data).toEqual({ removed: true });
  expect((await call("DELETE", "app-plugins/reading-list")).status).toBe(404);
  expect(ctx.db.listAudit().map(({ target }) => target)).toEqual(expect.arrayContaining([`add the app plugin in ${dir}`, "stop allowing records.create for the app plugin reading-list", "switch the app plugin reading-list off", "remove the app plugin reading-list"]));
});

it("is in the list of what the user has allowed, with its last use, and can be taken back there", async () => {
  await add();
  const mine = async () => ((await call("GET", "permissions")).data.permissions as { id: string; revision: string; kind: string; lastUsed?: string }[]).filter(({ kind }) => kind === "app-plugin");
  expect(await mine()).toMatchObject([{ id: "app-plugin:reading-list", level: "on", place: dir, tracked: true }]);
  expect((await mine())[0]!.lastUsed).toBeUndefined();
  await call("POST", "app-plugins/reading-list/commands/open");
  const [item] = await mine();
  expect(item!.lastUsed).toMatch(/^\d{4}-/);
  expect(await call("POST", "permissions/revoke", { items: [{ id: item!.id, revision: item!.revision }] })).toMatchObject({ status: 200, data: { failed: [] } });
  expect(await mine()).toEqual([]);
  expect((await call("POST", "app-plugins/reading-list/commands/open")).data.error).toBe("This plugin is off.");
});

it("offers nothing of a changed plugin or in safe mode", async () => {
  await add();
  await call("PUT", "recovery/safe-mode", { on: true });
  expect((await call("GET", "bootstrap")).data.appPlugins).toEqual([]);
  expect((await call("GET", "app-plugins")).data).toMatchObject({ safeMode: true, plugins: [{ enabled: true }] });
  expect((await call("POST", "app-plugins/reading-list/commands/open")).status).toBe(502);
  await call("PUT", "recovery/safe-mode", { on: false });
  appendFileSync(join(dir, "index.mjs"), "\n// new\n");
  expect(await call("POST", "app-plugins/reading-list/commands/open")).toMatchObject({ status: 409 });
  expect((await call("GET", "bootstrap")).data.appPlugins).toEqual([]);
  expect((await call("GET", "app-plugins")).data.plugins).toMatchObject([{ enabled: false, unread: true }]);
});

it("has its jobs in the scheduler, where only the app can start one, and a pause ends one that runs", async () => {
  await add();
  const job = "app-plugin:reading-list:morning", state = async () => ((await call("GET", "scheduler")).data.jobs as { id: string; type: string; owner: string; enabled: boolean }[]).find(({ id }) => id === job);
  expect(await state()).toMatchObject({ type: "app_plugin", owner: "solum_daemon", enabled: true });
  expect((await call("GET", "scheduler")).data.nextRuns[job]).toMatch(/^\d{4}-/);
  expect((await call("POST", `scheduler/${job}/run`, {}, {})).status).toBe(403);
  expect((await call("POST", `scheduler/${job}/run`)).data.run).toMatchObject({ status: "ok", summary: "Nothing on the list yet." });

  // Agents neither see nor start it.
  const tool = async (name: string, args: object) => {
    const response = await fetch(`http://127.0.0.1:${ctx.port}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    return response.text();
  };
  const listed = await tool("scheduler_list", {});
  expect(listed).toContain("nightly_maintenance");
  expect(listed).not.toContain("reading-list");
  expect(await tool("scheduler_run", { jobId: job })).toContain("Unknown scheduler job");

  expect((await call("PATCH", "app-plugins/reading-list", { permission: "jobs.run", allowed: false })).data.plugin.permissions[2]).toEqual({ name: "jobs.run", allowed: false });
  expect(await state()).toMatchObject({ owner: "disabled" });
  expect((await call("POST", `scheduler/${job}/run`)).status).toBe(409);
  await call("PATCH", "app-plugins/reading-list", { permission: "jobs.run", allowed: true });

  const entry = join(dir, "index.mjs");
  writeFileSync(entry, readFileSync(entry, "utf8").replace("jobs: { morning: next }", "jobs: { morning: async (solum) => { await solum.storage.set('began', 1); await new Promise(() => {}); } }"));
  await add();
  const running = call("POST", `scheduler/${job}/run`);
  await vi.waitFor(() => expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM app_plugin_storage").get()).toEqual({ n: 1 }), 20_000);
  // Something else that is set does not end it.
  expect((await call("PATCH", "settings", { scheduler: { evalAlertPct: 50 } })).status).toBe(200);
  expect(ctx.scheduler.runningJobs()).toMatchObject([{ id: job, stoppable: true }]);
  await call("PATCH", "settings", { scheduler: { enabled: false } });
  expect((await running).data.run).toMatchObject({ status: "stopped", summary: "You stopped this run." });
});

it("needs a new look after a backup was restored", async () => {
  await add();
  const backups = join(root, "backups"), { name } = await createBackup(ctx.db, backups);
  await prepareRestore(ctx.db, backups, name);
  await stop();
  const restored = await applyRestore(join(root, "workspace"));
  expect([restored?.problem, restored?.jobsOff ?? []]).toEqual([undefined, []]);
  await start(true);
  expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM scheduler_jobs WHERE type = 'app_plugin'").get()).toEqual({ n: 0 });
  expect((await call("GET", "app-plugins")).data.plugins).toMatchObject([{ id: "reading-list", enabled: false, unread: true }]);
  expect((await call("PATCH", "app-plugins/reading-list", { enabled: true })).status).toBe(409);
  expect((await add()).data.plugin).toMatchObject({ enabled: true, jobs: [{ id: "morning", on: true }] });
});
