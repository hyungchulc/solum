import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import type http from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyRestore, createBackup, prepareRestore, updateSettings } from "@solum/core";
import { surroundings } from "../../../scripts/testing/stoppable.mjs";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

// Each run starts a program, and a busy computer takes its time for that.
vi.setConfig({ testTimeout: 40_000 });
let root: string, dir: string, ctx: SolumContext, server: http.Server;
async function start(finishRestore = false, deferUntilOnboarding = false) {
  ctx = await createSolumContext({ workspaceDir: join(root, "workspace"), port: 0, finishRestore, deferUntilOnboarding });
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
afterEach(async () => { await stop(); rmSync(root, { recursive: true, force: true, maxRetries: 10 }); });

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
const add = async () => {
  const { preview } = (await call("POST", "app-plugins/preview", { dir })).data;
  return call("POST", "app-plugins", { dir: preview.dir, digest: preview.digest, look: preview.look });
};

it("adds a plugin only for the app and after its files were shown, and runs only what it has", async () => {
  expect((await call("POST", "app-plugins", { dir, digest: "x", look: "x" }, {})).status).toBe(403);
  expect(await call("POST", "app-plugins", { dir, digest: "x", look: "x" })).toMatchObject({ status: 409, data: { text: { key: "The plugin has changed since you looked at it, so nothing was switched on. Look at it again." } } });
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

it("lets a plugin do more only for the app that shows this workspace, after a look, and less for everybody", async () => {
  const { preview } = (await call("POST", "app-plugins/preview", { dir })).data, yes = { dir: preview.dir, digest: preview.digest, look: preview.look };
  expect(preview.gaps).toEqual(["network"]);
  for (const headers of [{}, { "X-Solum-Workspace": "another" }] as Record<string, string>[]) expect((await call("POST", "app-plugins", yes, { "X-Solum-Request": "1", ...headers })).status).toBe(409);
  expect(await call("POST", "app-plugins", { ...yes, look: "made-up" })).toMatchObject({ status: 409, data: { text: { key: "What you looked at does not count any more, so nothing was switched on. Look at the plugin again." } } });
  expect((await call("GET", "app-plugins")).data.plugins).toEqual([]);
  expect((await call("POST", "app-plugins", yes)).status).toBe(200);
  // The same yes a second time.
  expect((await call("POST", "app-plugins", yes)).status).toBe(409);
  const change = (body: object) => call("PATCH", "app-plugins/reading-list", body, { "X-Solum-Request": "1" });
  expect((await change({ permission: "records.create", allowed: false })).status).toBe(200);
  expect((await change({ permission: "records.create", allowed: true })).status).toBe(409);
  expect((await change({ enabled: false })).status).toBe(200);
  expect((await change({ enabled: true })).status).toBe(409);
  expect((await call("GET", "app-plugins")).data.plugins).toMatchObject([{ enabled: false, permissions: [{}, { allowed: false }, {}] }]);
  // A look from before a restore is one of a workspace that is no more.
  const seen = (await call("POST", "app-plugins/preview", { dir })).data.preview;
  ctx.db.setSetting("workspace.generation", "made-up");
  expect((await call("POST", "app-plugins", { dir: seen.dir, digest: seen.digest, look: seen.look })).status).toBe(409);
});

it("is in the list of what the user has allowed, with its last use, and can be taken back there", async () => {
  await add();
  const mine = async () => ((await call("GET", "permissions")).data.permissions as { id: string; revision: string; kind: string; lastUsed?: string }[]).filter(({ kind }) => kind === "app-plugin");
  expect(await mine()).toMatchObject([{ id: "app-plugin:reading-list", level: "on", place: dir, gaps: ["network"], tracked: true }]);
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

it("is stopped when Setup is open again, and does not run before it is done", async () => {
  await stop();
  await start(false, true);
  expect((await add()).data.error).toBe("Finish Setup first. Until then, no plugin runs.");
  updateSettings(ctx.db, { general: { onboardingCompleted: true } });
  const entry = join(dir, "index.mjs");
  writeFileSync(entry, readFileSync(entry, "utf8").replace('open: () => ({ panel: "list" })', 'open: async (solum) => { await solum.storage.set("began", 1); for (;;); }'));
  expect((await add()).status).toBe(200);
  const running = call("POST", "app-plugins/reading-list/commands/open");
  await vi.waitFor(() => expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM app_plugin_storage").get()).toEqual({ n: 1 }), 20_000);
  await call("PATCH", "settings", { general: { onboardingCompleted: false } });
  await call("GET", "health");
  expect((await running).data.error).toBe("Reading list was stopped.");
  expect((await call("POST", "app-plugins/reading-list/commands/open")).data.error).toBe("Finish Setup first. Until then, no plugin runs.");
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

it("ends with a solumd that is killed: what keeps the processor busy goes when the next one starts", async () => {
  await stop();
  const tmp = join(root, "tmp"), workspace = join(root, "crash"), entry = join(dir, "index.mjs");
  mkdirSync(tmp);
  writeFileSync(entry, readFileSync(entry, "utf8").replace('open: () => ({ panel: "list" })', 'open: async (solum) => { await solum.storage.set("pid", process.pid); for (;;); }'));
  /** The real solumd. */
  const solumd = async () => {
    const child = spawn(process.execPath, ["--no-warnings", "--import", "tsx", "src/server.ts"], {
      cwd: join(import.meta.dirname, ".."), stdio: ["ignore", "pipe", "pipe"], env: { ...surroundings, PATH: tmp, HOME: root, USERPROFILE: root, TMPDIR: tmp, TEMP: tmp, SOLUM_WORKSPACE_DIR: workspace, SOLUM_PORT: String(port), OLLAMA_HOST: "127.0.0.1:1" },
    });
    let log = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (part) => { log += part; });
    await vi.waitFor(() => { if (!log.includes("listening on")) throw new Error(`solumd is not ready: ${log}`); }, { timeout: 20_000, interval: 50 });
    return { kill: async () => { const gone = once(child, "exit"); child.kill("SIGKILL"); await gone; } };
  };
  const free = createServer().listen(0, "127.0.0.1");
  await once(free, "listening");
  const { port } = free.address() as AddressInfo;
  await new Promise((done) => free.close(done));
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const ask = async (method: string, route: string, body?: unknown, key = "") => (await fetch(`http://127.0.0.1:${port}/api/${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", ...(key && { "X-Solum-Workspace": key }) }, body: body === undefined ? undefined : JSON.stringify(body) })).json();
  let running = await solumd(), pid = 0;
  try {
    const key = (await ask("GET", "bootstrap")).workspaceKey, { preview } = await ask("POST", "app-plugins/preview", { dir });
    await ask("POST", "app-plugins", { dir: preview.dir, digest: preview.digest, look: preview.look }, key);
    const lost = ask("POST", "app-plugins/reading-list/commands/open", {}, key).catch(() => {});
    const db = new DatabaseSync(join(workspace, "solum.db"), { readOnly: true });
    await vi.waitFor(() => { pid = Number(db.prepare("SELECT value FROM app_plugin_storage WHERE key = 'pid'").get()?.value); if (!pid) throw new Error("It has not begun."); }, 20_000);
    db.close();
    await running.kill();
    await lost;
    // On Windows Node ends what it has started itself when it is ended, and only the folder is left.
    expect(alive(pid)).toBe(process.platform !== "win32");
    // Windows gives the number of a program that has ended to another one at once, so it says nothing from here on.
    if (process.platform === "win32") pid = 0;
    expect(readdirSync(tmp).filter((name) => name.startsWith("solum-plugin-"))).toHaveLength(1);
    running = await solumd();
    await vi.waitFor(() => expect([pid > 0 && alive(pid), readdirSync(tmp).filter((name) => name.startsWith("solum-plugin-"))]).toEqual([false, []]), 10_000);
    // It is on as before, and nothing has started it again.
    expect((await ask("GET", "app-plugins")).plugins).toMatchObject([{ enabled: true }]);
  } finally {
    await running.kill();
    if (pid && alive(pid)) process.kill(pid, "SIGKILL");
    await start();
  }
}, 80_000);

it("imports a file, exports records and asks a connector only for the app that shows this workspace", async () => {
  const example = async (name: string) => { rmSync(dir, { recursive: true, force: true }); cpSync(join(import.meta.dirname, "../../../examples", name), dir, { recursive: true }); expect((await add()).status).toBe(200); };
  const encoded = (text: string) => Buffer.from(text).toString("base64"), post = (route: string, body: object = {}, headers?: Record<string, string>) => call("POST", `app-plugins/${route}`, body, headers);
  await example("app-plugin-importer");
  const file = { name: "Tasks.csv", contentBase64: encoded("title,due\nCall Ana,2026-12-31\nTea,\n") };
  for (const route of ["csv-tasks/importers/tasks", "csv-tasks/import", "csv-tasks/import/undo", "csv-tasks/exporters/x", "csv-tasks/connectors/x/search", "csv-tasks/connectors/x/read"]) {
    expect((await post(route, {}, {})).status, route).toBe(403);
    expect((await post(route, { ...file, receipt: "x", ids: ["x"], item: "x" }, { "X-Solum-Request": "1", "X-Solum-Workspace": "another" })).status, route).toBe(409);
  }
  expect(await post("csv-tasks/importers/tasks", { ...file, name: "Tasks.pdf" })).toMatchObject({ status: 400, data: { text: { key: "{name} reads only files that end in {endings}." } } });
  expect((await post("csv-tasks/importers/tasks", { ...file, contentBase64: "!" })).status).toBe(400);
  expect((await post("csv-tasks/importers/other", file)).status).toBe(404);
  const { preview } = (await post("csv-tasks/importers/tasks", file)).data;
  expect(preview).toMatchObject({ counts: { new: 2, known: 0, trash: 0 }, records: [{ title: "Call Ana" }, { title: "Tea" }] });
  const mine = () => ctx.db.listRecords({ type: "task" }).filter(({ properties }) => properties.plugin === "csv-tasks");
  expect(mine()).toEqual([]);
  expect((await post("csv-tasks/import", { receipt: "made-up" })).status).toBe(409);
  expect(await post("csv-tasks/import", { receipt: preview.receipt })).toMatchObject({ status: 200, data: { plugin: { imported: { file: "Tasks.csv", count: 2 } } } });
  const tasks = mine();
  expect((await call("GET", `records/${tasks[0]!.id}/history`)).data.changes).toMatchObject([{ action: "create", receipt: { from: { by: "plugin", name: "Tasks from a table" }, state: "current" } }]);

  await example("app-plugin-exporter");
  expect((await post("csv-table/exporters/table", {})).status).toBe(400);
  const made = await post("csv-table/exporters/table", { ids: tasks.map(({ id }) => id) });
  expect(made).toMatchObject({ status: 200, data: { file: { name: expect.stringMatching(/\.csv$/), records: 2, keptBack: 0 } } });
  expect(Buffer.from(made.data.file.contentBase64, "base64").toString()).toContain('"Call Ana"');

  await example("app-plugin-connector");
  // Without words, this one asks nobody. No test uses the network.
  expect((await post("wikipedia/connectors/articles/search", { query: " " })).data).toEqual({ hits: { items: [], more: false, keptBack: 0 } });
  expect((await post("wikipedia/connectors/other/search", { query: "x" })).status).toBe(404);
  await call("PATCH", "app-plugins/wikipedia", { permission: "connectors.search", allowed: false });
  expect(await post("wikipedia/connectors/articles/search", { query: "" })).toMatchObject({ status: 502, data: { text: { key: "You do not let this plugin do that. You can change it on its card in Connections." } } });

  // The plugin that has read them is not needed for this.
  await call("PATCH", "app-plugins/csv-tasks", { enabled: false });
  expect((await post("csv-tasks/import/undo")).data).toMatchObject({ undone: 2, kept: 0, plugin: { enabled: false } });
  expect((await post("csv-tasks/import/undo")).status).toBe(404);
  expect(mine()).toEqual([]);
});
