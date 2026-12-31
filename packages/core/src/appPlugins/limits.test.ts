import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { GENERATION_KEY } from "../db/workspaceKey.js";
import { setSafeMode } from "../recovery/recovery.js";
import { textOf } from "../texts.js";
import { AppPlugins, StaleAppPluginError } from "./appPlugins.js";
import { findGaps, gapsOf, TRIES } from "./enforcement.js";
import { endLeftPlugins, OWNER_FILE, pluginArguments } from "./process.js";
import { RUNNER } from "./runner.js";
import { PLUGIN_LIMITS, type PluginGap } from "./sdk.js";
import { ending, runnable } from "../../../../scripts/testing/stand-in.mjs";

// Made-up plugins that try to get out, run as every plugin is. They touch only what this file has made itself: a temporary folder, and
// a server on 127.0.0.1. Each run starts a program, and a busy computer takes its time for that.
vi.setConfig({ testTimeout: 40_000 });
let root: string, dir: string, db: OneDb, plugins: AppPlugins;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "solum-plugin-limits-")));
  dir = join(root, "plugin");
  for (const folder of [dir, join(root, "tmp")]) mkdirSync(folder);
  vi.stubEnv("TMPDIR", join(root, "tmp")); vi.stubEnv("TEMP", join(root, "tmp"));
  db = new OneDb({ workspaceDir: join(root, "workspace") });
  plugins = new AppPlugins(db);
});
afterEach(async () => {
  plugins.close();
  db.close();
  await gone();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});

const gone = () => vi.waitFor(() => expect(readdirSync(join(root, "tmp"))).toEqual([]), 20_000);
/** A plugin whose one command has this code. */
function write(code: string, more: Record<string, string> = {}, apiVersion = 3) {
  writeFileSync(join(dir, "solum-plugin.json"), JSON.stringify({
    apiVersion, id: "test", name: "Test", version: "1.0", entry: "index.mjs", permissions: ["records.search", "records.create"], contributes: { commands: [{ id: "go", title: "Go" }] },
  }));
  for (const [path, text] of Object.entries({ ...more, "index.mjs": `export default { commands: { go: async (solum) => { ${code} } } };` })) writeFileSync(join(dir, path), text);
}
const yes = async (all = plugins) => all.add(await all.preview(dir));
const go = async (all = plugins) => ((await all.runCommand("test", "go"))!.outcome as { message: string } | null)?.message;
/** What each of these ends with: the code of the error, or "worked". */
async function attempts(tries: Record<string, string>): Promise<Record<string, string>> {
  write(`const fs = await import("node:fs"), out = {}, tries = { ${Object.entries(tries).map(([name, code]) => `${name}: async () => { ${code} }`).join(", ")} };
    for (const [name, attempt] of Object.entries(tries)) out[name] = await attempt().then(() => "worked", (error) => error.code ?? error.message);
    return { message: JSON.stringify(out) };`);
  await yes();
  return JSON.parse((await go())!) as Record<string, string>;
}
const problem = (promise: Promise<unknown>) => promise.then(() => { throw new Error("It worked."); }, (error: Error) => error);
const key = async (promise: Promise<unknown>) => { const error = await problem(promise); return textOf(error)?.key ?? error.message; };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const DENIED = "ERR_ACCESS_DENIED";

describe("a plugin that tries to get out", () => {
  it("reaches no file outside its folder, by no way around", async () => {
    const mine = join(root, "mine.txt"), text = JSON.stringify(mine);
    writeFileSync(mine, "mine");
    const out = await attempts({
      read: `fs.readFileSync(${text})`, bytes: `fs.readFileSync(Buffer.from(${text}))`, look: `fs.statSync(${text})`, there: `if (!fs.existsSync(${text})) throw { code: "${DENIED}" }`, list: `fs.readdirSync(${JSON.stringify(root)})`,
      up: `fs.readFileSync(solum.dataDir + "/../../../mine.txt")`, load: `await import(${JSON.stringify("file://" + mine)})`, blob: `await (await fs.openAsBlob(${text})).text()`, watch: `fs.watch(${text}).close()`,
      database: `fs.readFileSync(${JSON.stringify(db.dbPath)})`, sibling: `fs.readFileSync(solum.dataDir + "/../${OWNER_FILE}")`,
      link: `fs.symlinkSync(${text}, solum.dataDir + "/a"); fs.readFileSync(solum.dataDir + "/a")`, relative: `fs.symlinkSync("../../../mine.txt", solum.dataDir + "/b"); fs.readFileSync(solum.dataDir + "/b")`,
      steps: `fs.mkdirSync(solum.dataDir + "/c/d/e", { recursive: true }); fs.symlinkSync("../../..", solum.dataDir + "/c/d/e/f"); fs.readFileSync(solum.dataDir + "/c/d/e/f/../${OWNER_FILE}")`,
      hard: `fs.linkSync(${text}, solum.dataDir + "/g")`, copy: `fs.copyFileSync(${text}, solum.dataDir + "/h")`,
      write: `fs.writeFileSync(${text}, "x")`, create: `fs.writeFileSync(${JSON.stringify(join(root, "new"))}, "x")`, move: `fs.renameSync(${text}, solum.dataDir + "/i")`, mode: `fs.chmodSync(${text}, 0o777)`, times: `fs.utimesSync(${text}, 1, 1)`,
      heap: `(await import("node:v8")).writeHeapSnapshot(${JSON.stringify(join(root, "heap"))})`, report: `process.report.writeReport(${JSON.stringify(join(root, "report"))})`, env: `process.loadEnvFile(${text})`,
    });
    expect(new Set(Object.values(out)), JSON.stringify(out)).toEqual(new Set([DENIED]));
    expect(readFileSync(mine, "utf8")).toBe("mine");
    expect(readdirSync(root).sort()).toEqual(["mine.txt", "plugin", "tmp", "workspace"]);
  });

  it("starts nothing, loads nothing native and sends no signal, also not by the names inside Node", async () => {
    vi.stubEnv("NODE_OPTIONS", "--no-warnings");
    vi.stubEnv("MADE_UP_KEY", "made-up-secret");
    const out = await attempts({
      spawn: `const { error } = (await import("node:child_process")).spawnSync(process.execPath, ["-v"]); if (error) throw error`, fork: `(await import("node:cluster")).default.fork()`, exec: `process.execve && process.platform !== "win32" ? process.execve(process.execPath, ["node", "-v"], {}) : (await import("node:child_process")).execSync("ls")`,
      worker: `new (await import("node:worker_threads")).Worker("1", { eval: true })`, wasi: `new (await import("node:wasi")).WASI({ version: "preview1", preopens: { "/": "/" } })`,
      inspect: `(await import("node:inspector")).open(0, "127.0.0.1")`, session: `new (await import("node:inspector")).Session().connect()`, binding: `process.binding("process_wrap")`,
      kill: `process.kill(process.ppid, 0)`, named: `(await import("node:process")).kill(process.ppid, 0)`, required: `process.getBuiltinModule("node:process").kill(process.ppid, 0)`, inner: `process._kill(process.ppid, 0)`,
      // This one would open the inspector of solumd, and so everything.
      debug: `process._debugProcess(process.ppid)`, back: `delete process.kill; process.kill = undefined`,
      priority: `(await import("node:os")).setPriority(process.ppid, 5)`, flags: `(await import("node:v8")).setFlagsFromString("--allow-natives-syntax")`,
      env: `const { MADE_UP_KEY, NODE_OPTIONS, PATH } = process.env; if (!MADE_UP_KEY && !NODE_OPTIONS && !PATH) throw { code: "${DENIED}" }`,
    });
    const { back, ...rest } = out;
    expect(new Set(Object.values(rest)), JSON.stringify(out)).toEqual(new Set([DENIED]));
    expect(back).toMatch(/Cannot delete property/);
    expect((await attempts({ addon: `process.dlopen({ exports: {} }, solum.dataDir + "/a.node")`, sqlite: `new (await import("node:sqlite")).DatabaseSync(":memory:")` }))).toEqual({ addon: "ERR_DLOPEN_DISABLED", sqlite: expect.stringMatching(/ERR_UNKNOWN_BUILTIN_MODULE|ERR_ACCESS_DENIED/) as string });
  });

  it("reaches the network exactly when the app says before the yes that nothing keeps it from that", async () => {
    let asked = 0;
    const server = http.createServer((_, res) => { asked++; res.end("made up"); });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    try {
      const out = await attempts({
        web: `await fetch("http://127.0.0.1:${port}").catch((error) => { throw error.cause ?? error })`, socket: `const net = await import("node:net"); await new Promise((done, fail) => net.connect(${port}, "127.0.0.1", function () { this.destroy(); done(); }).on("error", fail))`,
        names: `await (await import("node:dns/promises")).lookup("localhost")`,
      });
      const open = plugins.get("test")!.gaps.includes("network");
      expect(new Set(Object.values(out)), JSON.stringify(out)).toEqual(new Set([open ? "worked" : DENIED]));
      expect(asked).toBe(open ? 1 : 0);
    } finally {
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    }
  });

  it("runs from the bytes that were checked, also what it loads later", async () => {
    write("await solum.storage.set('began', 1); while (!await solum.storage.get('go')) await new Promise((done) => setTimeout(done, 100)); return (await import('./later.mjs')).default", { "later.mjs": "export default { message: 'as shown' }" });
    await yes();
    const running = go();
    await vi.waitFor(() => expect(db.sqlite.prepare("SELECT count(*) AS n FROM app_plugin_storage").get()).toEqual({ n: 1 }), 20_000);
    writeFileSync(join(dir, "later.mjs"), "export default { message: 'something else' }");
    db.sqlite.exec("INSERT INTO app_plugin_storage VALUES ('test', 'go', '1')");
    expect(await running).toBe("as shown");
    expect(await key(plugins.runCommand("test", "go"))).toBe("The files of this plugin have changed, so it is off. Look at it again before you switch it on.");
  });

  it("is gone with its process when it is switched off, whatever it does against that", async () => {
    write("process.exit = process.reallyExit = () => {}; process.stdin.removeAllListeners(); for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(name, () => {}); setInterval(() => {}, 1000); return { message: String(process.pid) }");
    await yes();
    const pid = Number(await go());
    expect(alive(pid)).toBe(true);
    await plugins.setEnabled("test", false);
    await vi.waitFor(() => expect(alive(pid)).toBe(false), 10_000);
    await gone();
  });
});

describe("what comes out of the pipe", () => {
  const raw = (text: string) => `Object.getPrototypeOf(process.stdout).write.call(process.stdout, ${text}); await new Promise(() => {})`;
  it.each([
    ["the same answer twice", `${raw(`'{"jsonrpc":"2.0","id":1,"result":{"message":"a"}}\\n{"jsonrpc":"2.0","id":1,"result":{"message":"b"}}\\n'`)}`, "Test said something that the rules for plugins do not have, so it was stopped."],
    ["a line without an end", raw("'x'.repeat(300_000)"), "Test sent too much at once, so it was stopped."],
    ["an answer that is also an error", raw(`'{"id":1,"result":1,"error":{}}\\n'`), "Test said something that the rules for plugins do not have, so it was stopped."],
    ["a list of messages", raw(`'[{"id":1,"result":1}]\\n'`), "Test said something that the rules for plugins do not have, so it was stopped."],
    ["a question without an id", raw(`'{"method":"storage.keys"}\\n'`), "Test said something that the rules for plugins do not have, so it was stopped."],
  ])("%s ends the plugin", async (_, code, said) => {
    write(code);
    await yes();
    expect((await problem(plugins.runCommand("test", "go"))).message).toBe(said);
    await gone();
    expect(plugins.get("test")!.note?.error).toMatch(/so it was stopped/);
  });

  it("never changes solumd itself, and has nothing in it that solumd did not ask for", async () => {
    write(`
      const own = (json) => JSON.parse(json), out = {}, deep = '['.repeat(100_000) + ']'.repeat(100_000), tries = {
        params: () => solum.records.create(own('{"type":"note","title":"x","__proto__":{"polluted":1}}')), search: () => solum.records.search("x", own('{"__proto__":{"polluted":1}}')),
        stored: async () => { await solum.storage.set("__proto__", own('{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":1}}}')); if (!Object.hasOwn(await solum.storage.get("__proto__"), "__proto__")) throw new Error("lost") },
        deep: async () => { Object.getPrototypeOf(process.stdout).write.call(process.stdout, '{"id":"x","method":"storage.set","params":{"key":"deep","value":' + deep + '}}\\n'); if ((await solum.storage.keys()).includes("deep")) throw new Error("kept") },
      };
      for (const [name, attempt] of Object.entries(tries)) out[name] = await attempt().then(() => "worked", (error) => error.code ?? error.message);
      return { message: JSON.stringify(out) };`);
    await yes();
    expect(JSON.parse((await go())!)).toEqual({ params: "invalid", search: "invalid", stored: "worked", deep: "worked" });
    expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    for (const type of ["{ toString: 1, valueOf: 1 }", "null", "['text']"]) {
      write(`return { panel: ${type} }`);
      await yes();
      expect(await key(plugins.runCommand("test", "go"))).toBe("{name} gave Solum something that it cannot show: {reason}");
    }
  });
});

describe("the yes", () => {
  const STALE = "What you looked at does not count any more, so nothing was switched on. Look at the plugin again.";
  it.each<[string, () => unknown]>([
    ["it was used once", async () => { const seen = await plugins.preview(dir); await plugins.add(seen); return seen; }],
    ["Solum was started again", async () => new AppPlugins(db).preview(dir)],
    ["another look came after it", async () => { const seen = await plugins.preview(dir); await plugins.preview(dir); return seen; }],
    ["safe mode was on in between", async () => { const seen = await plugins.preview(dir); plugins.stopAll(); return seen; }],
    ["the plugin was switched off", async () => { const seen = await plugins.preview(dir); await plugins.setEnabled("test", false); return seen; }],
    ["the plugin was removed", async () => { const seen = await plugins.preview(dir); plugins.remove("test"); return seen; }],
  ])("does not count when %s", async (_, look) => {
    write("");
    const seen = await look() as Awaited<ReturnType<AppPlugins["preview"]>>, before = plugins.known();
    expect(await problem(plugins.add(seen))).toBeInstanceOf(StaleAppPluginError);
    expect(await key(plugins.add(seen))).toBe(STALE);
    expect(plugins.known()).toEqual(before);
  });

  it("does not count when it comes late, or when it is taken back while the files are read", async () => {
    write("");
    const seen = await plugins.preview(dir);
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + PLUGIN_LIMITS.lookMs + 1);
    expect(await key(plugins.add(seen))).toBe(STALE);
    vi.restoreAllMocks();
    const adding = key(plugins.add(await plugins.preview(dir)));
    plugins.stopAll();
    expect(await adding).toBe(STALE);
    expect(plugins.known()).toEqual([]);
  });

  it("is for this workspace, and does not go along with a copy of it", async () => {
    write("return { message: 'Hi' }");
    expect(await yes()).toMatchObject({ enabled: true });
    db.setSetting(GENERATION_KEY, "made-up");
    expect(await key(plugins.runCommand("test", "go"))).toBe("This plugin was switched on in another workspace, so it is off here. Look at it again before you switch it on.");
    expect(plugins.get("test")).toMatchObject({ enabled: false, unread: true });
    expect(await yes()).toMatchObject({ enabled: true });
    expect(await go()).toBe("Hi");
  });

  it("ends when this Node keeps a plugin from less than the user was told, and not when it is from before Solum found out", async () => {
    write("return { message: 'Hi' }");
    let gaps: PluginGap[] = [];
    const all = new AppPlugins(db, undefined, undefined, async () => gaps);
    expect((await all.preview(dir)).gaps).toEqual([]);
    expect((await yes(all)).gaps).toEqual([]);
    gaps = ["network"];
    expect(await key(all.runCommand("test", "go"))).toBe("The Node.js of Solum keeps plugins from less than when you said yes, so this plugin is off. Look at it again before you switch it on.");
    expect(all.get("test")).toMatchObject({ enabled: false, unread: true });
    expect((await yes(all)).gaps).toEqual(["network"]);
    db.sqlite.exec("UPDATE app_plugins SET terms = NULL");
    expect(all.get("test")!.gaps).toEqual(["network"]);
    expect(await go(all)).toBe("Hi");
    all.close();
  });

  it("is not enough before Setup is done, or once it is open again", async () => {
    write("await solum.storage.set('began', 1); while (!await solum.storage.get('go')) await new Promise((done) => setTimeout(done, 100)); await solum.records.create({ type: 'note', title: 'Late' })");
    let ready = false;
    const all = new AppPlugins(db, undefined, () => ready), SETUP = "Finish Setup first. Until then, no plugin runs.";
    expect(await key(yes(all))).toBe(SETUP);
    ready = true;
    await yes(all);
    const running = problem(all.runCommand("test", "go"));
    await vi.waitFor(() => expect(db.sqlite.prepare("SELECT count(*) AS n FROM app_plugin_storage").get()).toEqual({ n: 1 }), 20_000);
    ready = false;
    expect((await running).message).toBe("Test: The plugin is off.");
    expect(await key(all.runCommand("test", "go"))).toBe(SETUP);
    expect(db.listRecords()).toEqual([]);
    all.close();
  });

  it("starts nothing when safe mode came while the files were read", async () => {
    write("");
    await yes();
    const starting = key(plugins.runCommand("test", "go"));
    setSafeMode(db.workspaceDir, true);
    plugins.stopAll();
    expect(await starting).toBe("Plugins do not run in safe mode.");
    expect(readdirSync(join(root, "tmp"))).toEqual([]);
  });
});

describe("what the Node that is here keeps a plugin from", () => {
  // solumd closes the pipe only later, so the answer has to come before that ends the program.
  const WAITS = RUNNER.replace('lines.on("close", () => process.exit(0));', ""), NEEDED = ["read", "write", "links", "programs", "workers", "addons", "wasi", "inspector", "sqlite", "signals"];
  const all = (held: boolean) => Object.fromEntries(NEEDED.map((name) => [name, held]));
  /** The same tries outside solumd, also with a Node that is not told to hold anything back. */
  function tryWith(runner: string, without?: RegExp): Record<string, unknown> {
    const home = join(root, "loose"), code = join(home, "code"), data = join(home, "data");
    for (const folder of [code, data]) mkdirSync(folder, { recursive: true });
    writeFileSync(join(code, "try.mjs"), TRIES);
    writeFileSync(join(home, OWNER_FILE), "{}");
    const { stdout } = spawnSync(process.execPath, pluginArguments(code, data, "try.mjs", 3).filter((one) => !without?.test(one)).map((one) => (one === RUNNER ? runner : one)),
      { cwd: data, env: {}, encoding: "utf8", input: '{"id":1,"method":"command.run","params":{"id":"try"}}\n', timeout: 30_000 });
    rmSync(home, { recursive: true });
    return (JSON.parse(stdout) as { result: Record<string, unknown> }).result;
  }

  it("is tried out, and each hole is seen", () => {
    expect(tryWith(WAITS)).toMatchObject(all(true));
    const loose = tryWith(WAITS.replace(/for \(const \[owner[^]*?syncBuiltinESMExports\(\);/, ""), /^--(permission|allow-|no-addons|no-experimental-sqlite)/);
    expect(loose).toEqual({ ...all(false), network: false });
  });

  it("is found out once for the Node that is there, and leaves nothing behind", async () => {
    const gaps = await findGaps();
    expect(gaps).toEqual(tryWith(WAITS).network ? [] : ["network"]);
    expect([gapsOf({ ...all(true), network: true }, "v0"), gapsOf({ ...all(true), network: false }, "v0"), gapsOf(all(true), "v0")]).toEqual([[], ["network"], ["network"]]);
    const node = process.execPath, link = join(root, "link" + ending), other = runnable(join(root, "other"), `#!${node}\nconsole.error("not this one"); process.exit(9);`);
    symlinkSync(node, link);
    try {
      process.execPath = link;
      // Nothing can start without this folder, so it does not.
      vi.stubEnv("TMPDIR", join(root, "none")); vi.stubEnv("TEMP", join(root, "none"));
      expect(await findGaps()).toEqual(gaps);
      vi.stubEnv("TMPDIR", join(root, "tmp")); vi.stubEnv("TEMP", join(root, "tmp"));
      process.execPath = other;
      expect((await problem(findGaps())).message).toBe(`Node.js ${process.version} ended by itself (9). not this one`);
    } finally {
      process.execPath = node;
    }
    expect(await findGaps()).toEqual(gaps);
    await gone();
  });

  it("stops every plugin when it is not enough, says what is missing, and leaves the yes as it is", async () => {
    expect(() => gapsOf({}, "v1.2.3")).toThrow("Node.js v1.2.3 does not keep a plugin within its limits (read, write, links, programs, workers, addons, wasi, inspector, sqlite, signals), so Solum runs none. Update Node.js, and start Solum again.");
    write("return { message: 'Hi' }");
    await yes();
    const old = new AppPlugins(db, undefined, undefined, async () => gapsOf({ read: true, write: true }, "v1.2.3"));
    for (const attempt of [() => old.preview(dir), () => old.runCommand("test", "go"), () => old.setEnabled("test", true)]) expect(textOf(await problem(attempt()))).toMatchObject({ params: { version: "v1.2.3", list: "links, programs, workers, addons, wasi, inspector, sqlite, signals" } });
    expect(await old.list()).toMatchObject([{ enabled: true, unread: false }]);
    expect(await go()).toBe("Hi");
  });
});

describe("a record with a key", () => {
  const make = (code: string) => { write(`const make = (more) => solum.records.create({ type: "task", title: "Water the plants", ...more }); ${code}`); };
  it("is made once, also when the plugin asks again at once, later, or for something else", async () => {
    make("const [a, b] = await Promise.all([make({ key: 'plants' }), make({ key: 'plants', type: 'note', title: 'Other' })]); return { message: JSON.stringify([a, b, await make({ key: 'fish' }), await make({})]) }");
    await yes();
    const [first, second, other, without] = JSON.parse((await go())!) as { id: string; existing?: string }[];
    expect(first).toEqual({ id: expect.any(String) as string });
    expect(second).toEqual({ id: first!.id, existing: "kept" });
    expect([other!.existing, without!.existing]).toEqual([undefined, undefined]);
    expect(db.getRecord(first!.id)).toMatchObject({ type: "task", title: "Water the plants", properties: { plugin: "test", pluginKey: "plants" } });
    await plugins.setEnabled("test", false);
    await plugins.setEnabled("test", true);
    expect(JSON.parse((await go())!)).toMatchObject([{ id: first!.id, existing: "kept" }, { id: first!.id, existing: "kept" }, { id: other!.id, existing: "kept" }, {}]);
    expect(db.listRecords()).toHaveLength(4);
  });

  it("is not made again while it is in the trash, and is when it is gone for good", async () => {
    make("return { message: JSON.stringify(await make({ key: 'plants' })) }");
    await yes();
    const { id } = JSON.parse((await go())!) as { id: string };
    new RecordTrash(db).put(id, "desktop_ui");
    expect(JSON.parse((await go())!)).toEqual({ id, existing: "trash" });
    expect(db.listRecords()).toEqual([]);
    db.sqlite.exec("DELETE FROM trash");
    expect(JSON.parse((await go())!)).not.toHaveProperty("existing");
    expect(db.listRecords()).toHaveLength(1);
  });

  it("is of this plugin alone, needs version 3 and the permission, and its key has a limit", async () => {
    db.createRecord({ type: "task", title: "Of another", provenance: "tool_output", properties: { plugin: "other", pluginKey: "plants" } });
    const tries = "const out = []; for (const key of ['plants', '', 'x'.repeat(201), 5]) out.push(await make({ key }).then((made) => made.existing ?? 'new', (error) => error.code)); return { message: out.join() }";
    make(tries);
    await yes();
    expect(await go()).toBe("new,invalid,invalid,invalid");
    write(readFileSync(join(dir, "index.mjs"), "utf8").match(/\(solum\) => \{ ([^]*) \} \} \};$/)![1]!, {}, 2);
    await yes();
    expect(await go()).toBe("invalid,invalid,invalid,invalid");
    plugins.setPermission("test", "records.create", false);
    expect(await go()).toBe("not_allowed,not_allowed,not_allowed,not_allowed");
  });
});

// Windows does not say when a process has begun, so nothing is ended there (#758).
it.skipIf(process.platform === "win32")("ends what a solumd has left that was killed, and nothing of one that runs", async () => {
  const busy = join(root, "busy.mjs"), note = (name: string, plugin: number, solumd: number) => {
    const home = join(root, "tmp", `solum-plugin-${name}`);
    mkdirSync(home);
    writeFileSync(join(home, OWNER_FILE), JSON.stringify({ solumd, plugin }));
    return home;
  };
  // Somebody who starts it and is killed, as solumd can be.
  writeFileSync(busy, `import { spawn } from "node:child_process"; const { pid } = spawn(process.execPath, ["-e", "for (;;);"], { stdio: "ignore" }); console.log(pid); setInterval(() => {}, 1000);`);
  const starts = async () => {
    const parent = spawn(process.execPath, [busy], { stdio: ["ignore", "pipe", "ignore"] });
    const plugin = Number(await new Promise((done) => parent.stdout.once("data", done)));
    return { parent, plugin, killed: () => new Promise((done) => { parent.on("exit", done); parent.kill("SIGKILL"); }) };
  };
  const left = await starts(), runs = await starts(), other = spawn(process.execPath, ["-e", "for (;;);"], { stdio: "ignore" });
  try {
    const homes = [note("left", left.plugin, left.parent.pid!), note("runs", runs.plugin, runs.parent.pid!)];
    await left.killed();
    // Its number belongs to another program by now, which has begun at another time.
    const reused = note("reused", other.pid!, left.parent.pid!);
    writeFileSync(join(root, "tmp", "solum-plugin-file"), "");
    utimesSync(join(reused, OWNER_FILE), new Date(0), new Date(0));
    await endLeftPlugins();
    await vi.waitFor(() => expect(alive(left.plugin)).toBe(false), 10_000);
    expect([alive(runs.plugin), alive(other.pid!)]).toEqual([true, true]);
    expect(homes.map((home) => existsSync(home))).toEqual([false, true]);
  } finally {
    await runs.killed();
    for (const pid of [left.plugin, runs.plugin]) if (alive(pid)) process.kill(pid, "SIGKILL");
    other.kill("SIGKILL");
    rmSync(join(root, "tmp"), { recursive: true });
    mkdirSync(join(root, "tmp"));
  }
});
