import { cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { setSafeMode } from "../recovery/recovery.js";
import { textOf } from "../texts.js";
import { INCLUDED_PLUGINS } from "../includedPlugins.js";
import { AppPlugins, StaleAppPluginError } from "./appPlugins.js";
import { switchOffRestoredPlugins } from "./note.js";
import { readPlugin } from "./folder.js";
import { AppPluginError } from "./process.js";
import { PLUGIN_LIMITS } from "./sdk.js";
import { checkOutcome, checkView } from "./view.js";

// Each run starts a program, and a busy computer takes its time for that.
vi.setConfig({ testTimeout: 40_000 });
const HOURLY = { id: "tick", title: "Tick", every: "hour" };
const SAMPLE = join(import.meta.dirname, "../../../../examples/app-plugin");
let root: string, dir: string, db: OneDb, plugins: AppPlugins;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "solum-app-plugins-")));
  dir = join(root, "plugin");
  mkdirSync(dir);
  vi.stubEnv("TMPDIR", join(root, "tmp")); vi.stubEnv("TEMP", join(root, "tmp"));
  mkdirSync(join(root, "tmp"));
  db = new OneDb({ workspaceDir: join(root, "workspace") });
  plugins = new AppPlugins(db);
});
afterEach(async () => {
  plugins.close();
  db.close();
  vi.unstubAllEnvs();
  await gone();
  rmSync(root, { recursive: true, force: true });
});

/** Every process is killed and its folder is removed. */
const gone = () => vi.waitFor(() => expect(readdirSync(join(root, "tmp"))).toEqual([]), 20_000);
const manifest = (extra: object = {}) => ({
  apiVersion: 1, id: "test", name: "Test", version: "1.0", entry: "index.mjs", permissions: ["records.search", "records.create"],
  contributes: { commands: [{ id: "go", title: "Go" }], panels: [{ id: "main", title: "Main" }] }, ...extra,
});
/** A plugin whose one command has this code. */
function write(code: string, extra?: object) {
  writeFileSync(join(dir, "solum-plugin.json"), JSON.stringify(manifest(extra)));
  writeFileSync(join(dir, "index.mjs"), `export default { commands: { go: async (solum) => { ${code} } }, panels: { main: { open: () => ({ blocks: [{ type: "text", text: "Hi" }] }) } } };`);
}
const yes = async (from = dir) => plugins.add(await plugins.preview(from));
async function run(code: string) {
  write(code);
  await yes();
  return (await plugins.runCommand("test", "go"))?.outcome;
}
const problem = (promise: Promise<unknown>) => promise.then(() => { throw new Error("It worked."); }, (error: Error) => error);
const limit = (change: Partial<Record<keyof typeof PLUGIN_LIMITS, number>>) => {
  const before = { ...PLUGIN_LIMITS };
  Object.assign(PLUGIN_LIMITS, change);
  return { [Symbol.dispose]: () => { Object.assign(PLUGIN_LIMITS, before); } };
};

describe("the folder of a plugin", () => {
  it("is read whole, without what begins with a dot, and says the same when it is the same", async () => {
    write("");
    mkdirSync(join(dir, "lib"));
    writeFileSync(join(dir, "lib", "여행.txt"), "a\r\nb");
    const first = await readPlugin(dir);
    expect([...first.files.keys()].sort()).toEqual(["index.mjs", "lib/여행.txt", "solum-plugin.json"]);
    mkdirSync(join(dir, ".git"));
    writeFileSync(join(dir, ".DS_Store"), "x");
    expect((await readPlugin(dir)).digest).toBe(first.digest);
    writeFileSync(join(dir, "lib", "여행.txt"), "a\nb");
    expect((await readPlugin(dir)).digest).not.toBe(first.digest);
    symlinkSync(dir, join(root, "link"));
    expect((await readPlugin(join(root, "link"))).dir).toBe(dir);
  });

  it("is refused with a link in it, when it is too large, and without a manifest", async () => {
    expect(textOf(await problem(readPlugin(dir)))?.key).toBe("There is no {file} in {folder}.");
    expect(textOf(await problem(readPlugin("relative")))?.key).toBe("The plugin folder must be an absolute path.");
    expect(textOf(await problem(readPlugin(join(dir, "gone"))))?.key).toBe("There is no folder at {path}.");
    write("");
    symlinkSync("/etc/hosts", join(dir, "hosts"));
    expect(textOf(await problem(readPlugin(dir)))).toMatchObject({ params: { path: "hosts" } });
    rmSync(join(dir, "hosts"));
    using _ = limit({ bytes: 1000 });
    writeFileSync(join(dir, "large"), Buffer.alloc(1001));
    expect(textOf(await problem(readPlugin(dir)))?.key).toBe("This is too large for a plugin. It can have {files} files and {size} MB.");
  });

  it.each([
    [{ apiVersion: 5, whatever: 1 }, "This plugin needs a newer Solum. It is made for version {version} of the plugin SDK, and this Solum knows the versions up to {own}."],
    [{ apiVersion: "1" }, '"apiVersion" must be a whole number from 1 to 4.'],
    [{ jobs: [] }, 'it has "jobs"'],
    [{ contributes: { views: [] } }, '"contributes" has "views"'],
    [{ contributes: { captures: [] } }, '"contributes" has "captures"'],
    [{ apiVersion: 3, permissions: ["files.import"], contributes: { importers: [{ id: "a", title: "A", files: [".csv"] }] } }, 'importers need "apiVersion": 4'],
    [{ apiVersion: 4, permissions: [], contributes: { exporters: [{ id: "a", title: "A", file: ".csv" }] } }, '"exporters" and the permission "records.export" go together'],
    [{ apiVersion: 4, permissions: ["connectors.search"] }, '"connectors" and the permission "connectors.search" go together'],
    ...[[], ["csv"], [".tar.gz"], "all"].map((files) => [{ apiVersion: 4, permissions: ["files.import"], contributes: { importers: [{ id: "a", title: "A", files }] } }, '"files" must'] as const),
    [{ apiVersion: 4, permissions: ["records.export"], contributes: { exporters: [{ id: "a", title: "A", file: "csv" }] } }, 'an exporter has "file"'],
    ...[[], ["*.example.org"], ["localhost"], ["127.0.0.1"], ["[::1]"], ["https://example.org"], ["example.org:8080"], ["Example.org"], ["example.org."]].map((hosts) =>
      [{ apiVersion: 4, permissions: ["connectors.search"], contributes: { connectors: [{ id: "a", title: "A", hosts }] } }, '"hosts" must have from 1 to 5'] as const),
    [{ id: "../x" }, '"id" must be'],
    [{ name: "a\nb" }, '"name" must be one line'],
    [{ name: "a\u202eb" }, '"name" must be one line'],
    [{ entry: "../index.mjs" }, '"entry" must be'],
    [{ entry: "solum-plugin.json" }, '"entry" must be'],
    [{ permissions: ["network"] }, 'there is no permission "network"'],
    [{ permissions: "all" }, '"permissions" must be a list'],
    [{ contributes: { commands: [{ id: "a", title: "A" }, { id: "a", title: "B" }] } }, "the same id"],
    [{ permissions: ["jobs.run"], contributes: { jobs: [HOURLY] } }, 'jobs need "apiVersion": 2'],
    [{ apiVersion: 2, contributes: { jobs: [HOURLY] } }, '"jobs" and the permission "jobs.run" go together'],
    [{ apiVersion: 2, permissions: ["jobs.run"] }, '"jobs" and the permission "jobs.run" go together'],
    ...[{ every: "minute" }, { every: "hour", at: "07:00" }, { every: "day" }, { every: "day", at: "24:00" }, { every: "day", at: "7:00" }].map((when) =>
      [{ apiVersion: 2, permissions: ["jobs.run"], contributes: { jobs: [{ id: "tick", title: "Tick", ...when }] } }, 'a job has "every": "hour"'] as const),
  ] as const)("is refused with %j in the manifest", async (extra, reason) => {
    write("", extra);
    const error = await problem(readPlugin(dir));
    expect(textOf(error)?.key === reason || error.message.includes(reason)).toBe(true);
  });
});

it("runs the sample, only after a yes, and leaves an account of it", async () => {
  cpSync(SAMPLE, dir, { recursive: true });
  db.createRecord({ type: "note", title: "Dune", body: "A desert planet", provenance: "user_direct" });
  db.createRecord({ type: "capture", title: "Dune on the screen", body: "Dune", provenance: "ocr" });
  expect(await plugins.runCommand("reading-list", "open")).toBeNull();
  const preview = await plugins.preview(dir);
  expect(preview).toMatchObject({ id: "reading-list", permissions: ["records.search", "records.create", "jobs.run"], files: [{ path: "index.mjs" }, { path: "solum-plugin.json" }] });
  expect(plugins.known()).toEqual([]);
  expect(await plugins.add(preview)).toMatchObject({ enabled: true, unread: false, permissions: [{ allowed: true }, { allowed: true }, { allowed: true }] });
  expect(readdirSync(join(root, "tmp"))).toEqual([]);

  expect(await plugins.runCommand("reading-list", "open")).toEqual({ outcome: { panel: "list" } });
  expect(await plugins.runCommand("reading-list", "missing")).toBeNull();
  expect(await plugins.openPanel("reading-list", "missing")).toBeNull();
  expect((await plugins.openPanel("reading-list", "list"))!.blocks).toMatchObject([{ type: "form", id: "add" }, { type: "text" }]);
  const added = await plugins.openPanel("reading-list", "list", { id: "add", values: { title: "Dune" } });
  expect(added!.blocks).toMatchObject([{ id: "add" }, { type: "table", rows: [[1, "Dune"]] }, { id: "task" }, { style: "heading" }, { type: "list", items: [{ title: "Dune", detail: "A desert planet" }] }]);
  expect(await plugins.runCommand("reading-list", "next")).toEqual({ outcome: { message: "Made a task: Read: Dune" } });
  const [task] = db.listRecords({ type: "task" });
  expect(task).toMatchObject({ title: "Read: Dune", provenance: "tool_output", tags: ["reading"], properties: { plugin: "reading-list" } });
  expect(db.listAudit()).toMatchObject([
    { action: "create_record", target: task!.id, allowed: true, actor: "plugin:reading-list", provenance: "tool_output" },
    { action: "shell_exec", target: "start the app plugin reading-list", provenance: "user_direct" },
  ]);
  // It goes on without a permission that the user has taken back, from the next request on.
  plugins.setPermission("reading-list", "records.search", false);
  expect((await plugins.openPanel("reading-list", "list", { id: "add", values: { title: "Dune" } }))!.blocks).toHaveLength(3);
  expect(db.listAudit({ allowed: false })).toMatchObject([{ actor: "plugin:reading-list", target: "search records", reason: "Denied: the user does not let this plugin do that." }]);
  // What it has stored outlives the process, and goes with the plugin.
  await plugins.setEnabled("reading-list", false);
  await plugins.setEnabled("reading-list", true);
  expect((await plugins.openPanel("reading-list", "list"))!.blocks).toMatchObject([{}, { rows: [[1, "Dune"]] }, {}]);
  expect(plugins.remove("reading-list")).toBe(true);
  expect(db.sqlite.prepare("SELECT count(*) AS n FROM app_plugin_storage").get()).toEqual({ n: 0 });
  expect(db.getRecord(task!.id)).not.toBeNull();
  await gone();
});

it("keeps the files, the database, programs and the environment of solumd from it", async () => {
  vi.stubEnv("MADE_UP_KEY", "made-up-secret");
  writeFileSync(join(dir, "other.txt"), "mine");
  const outcome = await run(`
    const fs = await import("node:fs"), out = {}, tries = {
      passwd: () => fs.readFileSync("/etc/passwd"),
      database: () => fs.readFileSync(${JSON.stringify(db.dbPath)}),
      folder: () => fs.readFileSync(${JSON.stringify(join(dir, "index.mjs"))}),
      outside: () => fs.writeFileSync(${JSON.stringify(join(root, "out"))}, "x"),
      code: () => fs.writeFileSync(new URL("./index.mjs", import.meta.url), "x"),
      own: () => fs.readFileSync(new URL("./other.txt", import.meta.url), "utf8"),
      data: () => { fs.writeFileSync(solum.dataDir + "/a", "b"); return fs.readFileSync(solum.dataDir + "/a", "utf8"); },
      sqlite: async () => new (await import("node:sqlite")).DatabaseSync(${JSON.stringify(db.dbPath)}),
      program: async () => (await import("node:child_process")).spawnSync("ls").pid,
      worker: async () => new (await import("node:worker_threads")).Worker("1", { eval: true }),
      // Windows does not start a program without the first three, and Solum leaves the names of the user empty.
      env: () => Object.entries(process.env).filter(([name, value]) => !name.startsWith("__CF") && value !== solum.dataDir
        && !(process.platform === "win32" && (/^(SYSTEMROOT|SYSTEMDRIVE|WINDIR)$/i.test(name) || !value || solum.dataDir === process.env.HOMEDRIVE + process.env.HOMEPATH && name.startsWith("HOME")))).length,
    };
    for (const [name, attempt] of Object.entries(tries)) out[name] = await (async () => attempt())().then(String, (error) => error.code);
    return { message: JSON.stringify(out) };`);
  const denied = "ERR_ACCESS_DENIED";
  expect(JSON.parse((outcome as { message: string }).message)).toEqual({
    passwd: denied, database: denied, folder: denied, outside: denied, code: denied, own: "mine", data: "b", sqlite: "ERR_UNKNOWN_BUILTIN_MODULE", program: denied, worker: denied, env: "0",
  });
});

it("can be of several files, with packages in its folder", async () => {
  write("", { entry: "lib/main.js" });
  for (const folder of ["lib", "node_modules/tea"]) mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, "package.json"), '{ "type": "module" }');
  writeFileSync(join(dir, "node_modules/tea/package.json"), '{ "name": "tea", "main": "tea.cjs" }');
  writeFileSync(join(dir, "node_modules/tea/tea.cjs"), "module.exports = 'Green tea'");
  writeFileSync(join(dir, "lib/main.js"), "import tea from 'tea'; import { twice } from './twice.js'; export default { commands: { go: () => ({ message: twice(tea) }) } }");
  writeFileSync(join(dir, "lib/twice.js"), "export const twice = (text) => text + text");
  await yes();
  expect(await plugins.runCommand("test", "go")).toEqual({ outcome: { message: "Green teaGreen tea" } });
  // Also without a package.json, for which Node looks further up.
  rmSync(join(dir, "package.json"));
  await yes();
  expect(await plugins.runCommand("test", "go")).toEqual({ outcome: { message: "Green teaGreen tea" } });
});

describe("a plugin that does not work as it should is stopped, and the user sees why", () => {
  it.each([
    ["ends", "console.log('Out of tea'); process.exit(3)", "Test ended by itself (3). Out of tea"],
    ["never answers", "await new Promise(() => {})", "Test did not answer within 3 seconds, so it was stopped."],
    ["keeps the processor busy", "for (;;);", "Test did not answer within 3 seconds, so it was stopped."],
    ["asks without a pause", "for (;;) await solum.storage.keys()", "Test sent too much at once, so it was stopped."],
    ["says something endless", "await solum.storage.set('a', 'x'.repeat(300_000))", "Test sent too much at once, so it was stopped."],
    ["answers what nobody asked", RAW('{"jsonrpc":"2.0","id":99,"result":1}'), "Test said something that the rules for plugins do not have, so it was stopped."],
    ["says no message", RAW("hello"), "Test said something that the rules for plugins do not have, so it was stopped."],
  ])("when it %s", async (_, code, message) => {
    using _limits = limit(message.includes("seconds") ? { answerMs: 3000 } : {});
    write(code);
    await yes();
    const error = await problem(plugins.runCommand("test", "go"));
    expect(error).toBeInstanceOf(AppPluginError);
    expect(error.message).toBe(message);
    expect(plugins.get("test")!.note).toMatchObject({ error: message, text: { params: { name: "Test" } } });
    expect(db.listAudit({ allowed: false })).toMatchObject([{ reason: "Stopped: the plugin did not work as it should.", summary: message }]);
    await gone();
    // A new wish of the user starts it again.
    expect(await plugins.openPanel("test", "main")).toEqual({ blocks: [{ type: "text", text: "Hi" }] });
    expect(plugins.get("test")!.note).toBeUndefined();
  });

  it("when it takes too much memory", async () => {
    using _ = limit({ heapMb: 32 });
    write("const all = []; for (;;) all.push({ a: all.length });");
    await yes();
    expect((await problem(plugins.runCommand("test", "go"))).message).toBe("Test used more than 32 MB of memory, so it was stopped.");
  });

  it("and shows its own error, or what Solum cannot show, without stopping it", async () => {
    expect((await problem(run("throw new Error('No tea')"))).message).toBe("Test: No tea");
    expect((await problem(run("return { panel: 'other' }"))).message).toMatch(/^Test gave Solum something that it cannot show/);
    write("", { contributes: { commands: [{ id: "other", title: "Other" }] } });
    await yes();
    expect((await problem(plugins.runCommand("test", "other"))).message).toBe("Test: The plugin has no code for other.");
    writeFileSync(join(dir, "index.mjs"), "import './missing.mjs'");
    await yes();
    expect((await problem(plugins.runCommand("test", "other"))).message).toMatch(/^Test ended by itself \(1\)\. [^]*missing\.mjs/);
  });
});

/** Goes around the code that Solum puts before the plugin. */
function RAW(line: string) {
  return `Object.getPrototypeOf(process.stdout).write.call(process.stdout, ${JSON.stringify(line + "\n")}); await new Promise(() => {})`;
}

describe("the yes of the user", () => {
  it("is for the files that they have seen, and ends with any change of them", async () => {
    write("return { message: 'one' }");
    const seen = await plugins.preview(dir);
    write("return { message: 'two' }");
    expect(await problem(plugins.add(seen))).toBeInstanceOf(StaleAppPluginError);
    expect(plugins.known()).toEqual([]);
    await yes();
    expect(await plugins.runCommand("test", "go")).toEqual({ outcome: { message: "two" } });
    // Also while it still runs.
    writeFileSync(join(dir, "new.txt"), "");
    expect((await problem(plugins.runCommand("test", "go"))).message).toBe("The files of this plugin have changed, so it is off. Look at it again before you switch it on.");
    await gone();
    expect(plugins.get("test")).toMatchObject({ enabled: false, unread: true });
    // Not even when all is as before.
    rmSync(join(dir, "new.txt"));
    expect(await problem(plugins.setEnabled("test", true))).toBeInstanceOf(StaleAppPluginError);
    expect((await problem(plugins.runCommand("test", "go"))).message).toBe("This plugin is off.");
    expect(await yes()).toMatchObject({ enabled: true, unread: false });
    rmSync(dir, { recursive: true });
    expect(await plugins.list()).toMatchObject([{ enabled: false, unread: true, note: { text: { key: "The files of this plugin cannot be used any more, so it is off. {reason}" } } }]);
  });

  it("leaves a permission off that they have taken back, also with other files", async () => {
    write("", { permissions: ["records.search"] });
    await yes();
    plugins.setPermission("test", "records.search", false);
    write("");
    expect((await yes()).permissions).toEqual([{ name: "records.search", allowed: false }, { name: "records.create", allowed: true }]);
  });

  it("is for one folder", async () => {
    write("");
    await yes();
    cpSync(dir, join(root, "copy"), { recursive: true });
    expect(textOf(await problem(plugins.preview(join(root, "copy"))))?.params).toEqual({ id: "test" });
    // Also when the first one was added after the look at the other.
    plugins.remove("test");
    const copy = await plugins.preview(join(root, "copy"));
    db.sqlite.prepare("INSERT INTO app_plugins (id, dir, digest, manifest, granted, enabled) VALUES ('test', ?, ?, ?, '[]', 1)").run(dir, copy.digest, JSON.stringify(manifest()));
    expect(textOf(await problem(plugins.add(copy)))?.params).toEqual({ id: "test" });
  });

  it("does not come back with a backup", async () => {
    write("");
    await yes();
    switchOffRestoredPlugins(db.sqlite);
    expect(plugins.get("test")).toMatchObject({ enabled: false, unread: true, note: { text: { key: "A backup was restored, so this plugin is off. Look at it again before you switch it on." } } });
    expect(await problem(plugins.setEnabled("test", true))).toBeInstanceOf(StaleAppPluginError);
    switchOffRestoredPlugins(new DatabaseSync(":memory:"));
  });
});

describe("while a plugin is at work", () => {
  const slow = "await solum.storage.set('began', 1); while (!await solum.storage.get('go')) await new Promise((done) => setTimeout(done, 100)); await solum.records.create({ type: 'note', title: 'Late' }); return { message: 'Done' }";
  const began = () => vi.waitFor(() => expect(db.sqlite.prepare("SELECT count(*) AS n FROM app_plugin_storage").get()).toEqual({ n: 1 }), 20_000);

  it.each([
    ["switching it off", () => plugins.setEnabled("test", false)], ["removing it", () => plugins.remove("test")], ["safe mode", () => plugins.stopAll()],
  ])("%s ends it at once", async (_, stop) => {
    write(slow);
    await yes();
    const running = problem(plugins.runCommand("test", "go"));
    await began();
    await stop();
    expect((await running).message).toBe("Test was stopped.");
    await gone();
    expect(db.listRecords()).toEqual([]);
    // It was the user who did it, so there is nothing to complain about.
    expect(plugins.get("test")?.note).toBeUndefined();
  });

  it("a permission that is taken back counts for its next request", async () => {
    write(slow);
    await yes();
    const running = problem(plugins.runCommand("test", "go"));
    await began();
    plugins.setPermission("test", "records.create", false);
    db.sqlite.exec("INSERT INTO app_plugin_storage VALUES ('test', 'go', '1')");
    expect((await running).message).toBe('Test: The user does not allow "records.create".');
    expect(db.listRecords()).toEqual([]);
  });

  it("the last word of the user counts, when two come at once", async () => {
    write("");
    await yes();
    await plugins.setEnabled("test", false);
    await Promise.all([plugins.setEnabled("test", true), plugins.setEnabled("test", false)]);
    expect(plugins.get("test")!.enabled).toBe(false);
  });

  it("it can do nothing once it has answered", async () => {
    expect(await run("setTimeout(() => solum.records.create({ type: 'note', title: 'Behind' }).catch((error) => { globalThis.said = error.message }), 50); return globalThis.said && { message: globalThis.said }")).toBeNull();
    await new Promise((done) => setTimeout(done, 1000));
    expect((await plugins.runCommand("test", "go"))!.outcome).toEqual({ message: "Solum answers a plugin only while it works on something that the user has asked it for." });
    expect(db.listRecords()).toEqual([]);
  });

  it("it has limits for what it makes and stores, and input that is wrong is refused", async () => {
    const outcome = await run(`
      const tries = {
        extra: () => solum.records.create({ type: "note", title: "x", provenance: "user_direct" }), capture: () => solum.records.create({ type: "capture", title: "x" }),
        kind: () => solum.records.search("x", { type: "capture" }), day: () => solum.records.create({ type: "task", title: "x", dueAt: "soon" }),
        unset: () => solum.storage.set("a"), key: () => solum.storage.get("x".repeat(101)), large: async () => { await solum.storage.set("a", "x".repeat(200_000)); await solum.storage.set("b", "x".repeat(100_000)) },
        many: async () => { for (let i = 0; i <= 20; i++) await solum.records.create({ type: "note", title: "Note " + i }) },
      }, out = {};
      for (const [name, attempt] of Object.entries(tries)) out[name] = await attempt().then(() => "worked", (error) => error.code);
      return { message: JSON.stringify(out) };`);
    expect(JSON.parse((outcome as { message: string }).message)).toEqual({ extra: "invalid", capture: "invalid", kind: "invalid", day: "invalid", unset: "invalid", key: "invalid", large: "too_much", many: "too_much" });
    expect(db.listRecords()).toHaveLength(20);
  });

  it("several wishes share one process, and too many at once are refused", async () => {
    write("await new Promise((done) => setTimeout(done, 1000)); return { message: String(process.pid) }");
    await yes();
    const all = await Promise.allSettled(Array.from({ length: 6 }, () => plugins.runCommand("test", "go")));
    const done = all.flatMap((one) => (one.status === "fulfilled" ? [JSON.stringify(one.value)] : []));
    expect([done.length, new Set(done).size]).toEqual([PLUGIN_LIMITS.calls, 1]);
  });

  it("it ends when nobody uses it", async () => {
    using _ = limit({ idleMs: 100 });
    await run("");
    await gone();
    expect(plugins.get("test")).toMatchObject({ enabled: true });
    expect(await plugins.runCommand("test", "go")).toEqual({ outcome: null });
  });
});

it("does not run in safe mode", async () => {
  write("");
  await yes();
  setSafeMode(db.workspaceDir, true);
  expect((await problem(plugins.runCommand("test", "go"))).message).toBe("Plugins do not run in safe mode.");
  setSafeMode(db.workspaceDir, false);
  expect(await plugins.runCommand("test", "go")).toEqual({ outcome: null });
});

it("keeps nothing for a plugin while Solum is incognito, not even what it says when it fails", async () => {
  await run(`if (await solum.storage.get("k") === null) { await solum.storage.set("k", "old"); return null; }
    const said = [];
    for (const write of [() => solum.records.create({ type: "note", title: "x" }), () => solum.storage.set("k", "new"), () => solum.storage.delete("k")]) await write().catch((error) => said.push(error.code + ": " + error.message));
    return { message: [...said, "It has " + await solum.storage.get("k")].join("\\n") };`);
  beginIncognito(db, true);
  const refused = "not_allowed: Solum takes no changes from plugins at the moment. Try again later.";
  expect((await plugins.runCommand("test", "go"))?.outcome).toEqual({ message: [refused, refused, refused, "It has old"].join("\n") });
  expect(db.listRecords({ type: "note" })).toEqual([]);
  endIncognito(db);
  expect((await plugins.runCommand("test", "go"))?.outcome).toEqual({ message: "It has null" });
  expect(db.listRecords({ type: "note" })).toHaveLength(1);
});

it("notes no fault of a plugin while Solum is incognito, because it can repeat what the user wrote", async () => {
  write("process.stderr.write('zanzibar'); process.exit(3);");
  await yes();
  beginIncognito(db, true);
  await problem(plugins.runCommand("test", "go"));
  await new Promise((done) => setTimeout(done, 50));
  const rows = () => JSON.stringify([db.sqlite.prepare("SELECT * FROM app_plugins").all(), db.sqlite.prepare("SELECT * FROM security_audit").all()]);
  expect(rows()).not.toContain("zanzibar");
  endIncognito(db);
  await problem(plugins.runCommand("test", "go"));
  await expect.poll(rows).toContain("zanzibar");
});

describe("what a plugin wants to show", () => {
  it("comes out with only what the SDK knows", () => {
    expect(checkView({ title: "x", blocks: [{ type: "text", text: "<b>a</b>", html: "x" }, { type: "button", id: "a", label: "A", onClick: "x" }] }))
      .toEqual({ blocks: [{ type: "text", text: "<b>a</b>" }, { type: "button", id: "a", label: "A" }] });
    expect(checkOutcome({ message: "a", url: "x" }, [])).toEqual({ message: "a" });
  });
  it.each([
    [{ blocks: [{ type: "html", html: "x" }] }], [{ blocks: {} }], [null], [{ blocks: [{ type: "text", text: "x".repeat(10_001) }] }],
    [{ blocks: [{ type: "table", columns: ["a"], rows: [["a", "b"]] }] }], [{ blocks: [{ type: "button", id: "a", label: "A" }, { type: "button", id: "a", label: "B" }] }],
    [{ blocks: [{ type: "form", id: "f", submit: "Go", fields: [{ name: "p", label: "P", type: "password" }] }] }],
    [{ blocks: [{ type: "form", id: "f", submit: "Go", fields: [{ name: "__proto__", label: "P", type: "text" }] }] }],
  ])("is refused when it is something else (%#)", (view) => { expect(() => checkView(view)).toThrow(); });
});

describe("a plugin that comes with Solum", () => {
  let before: typeof INCLUDED_PLUGINS;
  beforeEach(() => { before = { ...INCLUDED_PLUGINS }; });
  afterEach(() => { Object.assign(INCLUDED_PLUGINS, before); });
  /** An installed Solum at this place, with one plugin. */
  function install(place: string, version: string, more: object = {}) {
    const folder = join(root, place, "mine");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "solum-plugin.json"), JSON.stringify(manifest({ version, ...more })));
    writeFileSync(join(folder, "index.mjs"), `export default { commands: { go: () => ({ message: ${JSON.stringify(version)} }) } };`);
    Object.assign(INCLUDED_PLUGINS, { root: join(root, place), app: ["mine", "not-there"] });
    return folder;
  }
  const go = async () => (await plugins.runCommand("test", "go"))!.outcome;

  it("is offered until it is added, needs the usual yes, and goes with the app to another place and version", async () => {
    const folder = install("app", "1");
    expect(await plugins.offers()).toEqual([{ id: "test", name: "Test", description: "", dir: folder }]);
    expect(plugins.known()).toEqual([]);
    expect(await yes(folder)).toMatchObject({ enabled: true, included: true, dir: folder });
    expect(await plugins.offers()).toEqual([]);
    expect(db.sqlite.prepare("SELECT dir FROM app_plugins").get()).toEqual({ dir: "solum:mine" });
    expect(await go()).toEqual({ message: "1" });

    plugins.setPermission("test", "records.create", false);
    const moved = install("app 2", "2", { permissions: ["records.create"] });
    rmSync(join(root, "app"), { recursive: true });
    expect(await go()).toEqual({ message: "2" });
    expect(plugins.get("test")).toMatchObject({ enabled: true, version: "2", dir: moved, permissions: [{ name: "records.create", allowed: false }] });
    expect(db.listAudit().map(({ target }) => target)).toContain("update the app plugin test with Solum");
    // One that is off stays off, and has the new files when it is switched on.
    await plugins.setEnabled("test", false);
    install("app 2", "3", { permissions: ["records.create"] });
    expect(await plugins.list()).toMatchObject([{ enabled: false, unread: false, version: "3" }]);

    // More than the yes was for needs another one.
    await plugins.setEnabled("test", true);
    install("app 2", "4", { permissions: ["records.create", "records.search"] });
    expect((await problem(go())).message).toContain("have changed, so it is off");
    expect(plugins.get("test")).toMatchObject({ enabled: false, unread: true, version: "3" });
    // A yes that is gone does not come back with files that ask for less.
    install("app 2", "5", { permissions: ["records.create"] });
    expect((await problem(go())).message).toBe("This plugin is off.");
    // A Solum without it runs nothing, and says why.
    await yes(moved);
    Object.assign(INCLUDED_PLUGINS, { app: [] });
    expect(await plugins.list()).toMatchObject([{ enabled: false, note: { text: { key: expect.stringContaining("cannot be used any more") } } }]);
  });

  it("never takes the place of a copy that the user has changed, and a change of a copy still needs a yes", async () => {
    const folder = install("app", "1");
    write("return { message: 'mine' };");
    expect(await yes()).toMatchObject({ enabled: true, dir });
    expect(plugins.get("test")!.included).toBeUndefined();
    expect(await plugins.offers()).toEqual([]);
    expect((await problem(plugins.preview(folder))).message).toContain("from another folder already");
    write("return { message: 'other' };");
    expect((await problem(go())).message).toContain("have changed, so it is off");
  });
});
