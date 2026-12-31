import { cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { setSafeMode } from "../recovery/recovery.js";
import { updateSettings } from "../settings/settings.js";
import { textOf } from "../texts.js";
import { AppPlugins } from "./appPlugins.js";
import { checkExport, checkFound, checkImport, fetchPage, isAt } from "./points.js";
import { PLUGIN_LIMITS, type PluginFetched } from "./sdk.js";
import { tryPlugin } from "./tryPlugin.js";

// Each run starts a program, and a busy computer takes its time for that.
vi.setConfig({ testTimeout: 40_000 });
const EXAMPLES = join(import.meta.dirname, "../../../../examples");
let root: string, dir: string, db: OneDb, plugins: AppPlugins;
const asked: string[] = [];
let page: (address: string, signal: AbortSignal) => Promise<PluginFetched>;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "solum-plugin-points-")));
  dir = join(root, "plugin");
  // As everywhere else: Windows reads TEMP and TMP where the others read TMPDIR.
  vi.stubEnv("TMPDIR", join(root, "tmp")); vi.stubEnv("TEMP", join(root, "tmp")); vi.stubEnv("TMP", join(root, "tmp"));
  mkdirSync(join(root, "tmp"));
  db = new OneDb({ workspaceDir: join(root, "workspace") });
  asked.length = 0;
  page = async () => ({ status: 200, type: "application/json", text: "{}" });
  // The network is never used here.
  plugins = new AppPlugins(db, undefined, undefined, async () => ["network"], (address, _, signal) => { asked.push(address); return page(address, signal); });
});
afterEach(async () => {
  plugins.close();
  db.close();
  vi.unstubAllEnvs();
  await vi.waitFor(() => expect(readdirSync(join(root, "tmp"))).toEqual([]), 20_000);
  rmSync(root, { recursive: true, force: true });
});

const yes = async () => plugins.add(await plugins.preview(dir));
const example = async (name: string) => { rmSync(dir, { recursive: true, force: true }); cpSync(join(EXAMPLES, name), dir, { recursive: true }); return yes(); };
/** A plugin with all three, each with this code, and a command. */
async function write({ read = "", make = "", search = "", open = "", go = "", permissions = [] as string[] }) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "solum-plugin.json"), JSON.stringify({
    apiVersion: 4, id: "test", name: "Test", version: "1.0", entry: "index.mjs", permissions: ["files.import", "records.export", "connectors.search", ...permissions],
    contributes: { commands: [{ id: "go", title: "Go" }], importers: [{ id: "in", title: "Import", files: [".txt"] }], exporters: [{ id: "out", title: "Export", file: ".txt" }], connectors: [{ id: "web", title: "Web", hosts: ["api.example.org", "example.org"] }] },
  }));
  writeFileSync(join(dir, "index.mjs"), `export default { commands: { go: async (solum) => { ${go} } }, importers: { in: async (solum, file) => { ${read} } }, exporters: { out: async (solum, records) => { ${make} } },
    connectors: { web: { search: async (solum, question) => { ${search} }, read: async (solum, id) => { ${open} } } } };`);
  return yes();
}
const file = (text: string, name = "a.txt") => ({ name, bytes: Buffer.from(text) });
const problem = (promise: Promise<unknown>) => promise.then(() => { throw new Error("It worked."); }, (error: Error) => error);
const limit = (change: Partial<Record<keyof typeof PLUGIN_LIMITS, number>>) => {
  const before = { ...PLUGIN_LIMITS };
  Object.assign(PLUGIN_LIMITS, change);
  return { [Symbol.dispose]: () => { Object.assign(PLUGIN_LIMITS, before); } };
};
const CSV = 'title,notes,due,done,tags\n"Buy ""oat"" milk","one, two",2026-12-31,,home;food\nCall Ana,,,x,\n,no title,,,\nPay,,soon,,\n';

describe("an importer", () => {
  it("shows what a file would add, writes it after a yes, knows it again, and is taken back as one", async () => {
    await example("app-plugin-importer");
    const look = (text = CSV) => plugins.previewImport("csv-tasks", "tasks", file(text, "/Users/me/secret/Tasks.CSV"));
    const first = (await look())!;
    expect(first).toMatchObject({
      file: "Tasks.CSV", counts: { new: 2, known: 0, trash: 0 }, left: 2,
      records: [{ type: "task", title: 'Buy "oat" milk', dueAt: "2026-12-31", done: false, state: "new" }, { title: "Call Ana", done: true, state: "new" }],
      leftOut: [{ title: "Row 4", reason: "It has no title." }, { title: "Pay", reason: "Its due date is not written like 2026-12-31." }],
    });
    expect(db.listRecords()).toEqual([]);
    expect(() => plugins.writeImport("csv-tasks", "made-up")).toThrow("nothing was imported");

    expect(plugins.writeImport("csv-tasks", first.receipt).imported).toMatchObject({ file: "Tasks.CSV", count: 2 });
    const made = db.listRecords();
    expect(made).toMatchObject([
      { title: 'Buy "oat" milk', body: "one, two", tags: ["home", "food"], status: "inbox", provenance: "tool_output", properties: { plugin: "csv-tasks", pluginKey: 'Buy "oat" milk', pluginFile: "Tasks.CSV" } },
      { title: "Call Ana", status: "done" },
    ]);
    // The same yes counts once.
    expect(() => plugins.writeImport("csv-tasks", first.receipt)).toThrow("nothing was imported");

    // Also when the user has changed it. Only the new one comes.
    db.editRecord(made[1]!.id, { title: "Call Ana back" }, "desktop_ui");
    const second = (await look(CSV + "New,,,,\n"))!;
    expect(second.counts).toEqual({ new: 1, known: 2, trash: 0 });
    plugins.writeImport("csv-tasks", second.receipt);
    expect(db.listRecords().map(({ title }) => title)).toEqual(["New", "Call Ana back", 'Buy "oat" milk']);
    expect(plugins.undoImport("csv-tasks")).toEqual({ undone: 1, kept: 0 });
    expect(plugins.undoImport("csv-tasks")).toBeNull();
    expect(plugins.get("csv-tasks")!.imported).toBeUndefined();

    // What the user has deleted does not come back by itself. What was taken back as a whole can be imported again.
    new RecordTrash(db).put(made[0]!.id, "desktop_ui");
    expect((await look(CSV + "New,,,,\n"))!.counts).toEqual({ new: 1, known: 1, trash: 1 });
  });

  it("keeps what was changed since when it is taken back, writes nothing twice, and all or nothing", async () => {
    await write({ read: `return { records: file.text().split(" ").map((id) => ({ id, type: "note", title: id })) };` });
    const both = (await plugins.previewImport("test", "in", file("a b")))!;
    // The same came from somewhere else after the look, such as another device.
    db.createRecord({ type: "note", title: "a", provenance: "tool_output", properties: { plugin: "test", pluginKey: "a" } });
    expect(plugins.writeImport("test", both.receipt).imported!.count).toBe(1);
    const more = (await plugins.previewImport("test", "in", file("c d")))!;
    beginIncognito(db, true);
    expect(() => plugins.writeImport("test", more.receipt)).toThrow("incognito");
    endIncognito(db);
    expect(db.countRecords()).toBe(2);
    plugins.writeImport("test", more.receipt);
    const c = db.listRecords().find(({ title }) => title === "c")!;
    db.editRecord(c.id, { body: "mine" }, "desktop_ui");
    expect(plugins.undoImport("test")).toEqual({ undone: 1, kept: 1 });
    expect(db.listRecords().map(({ title }) => title).sort()).toEqual(["a", "b", "c"]);
  });

  it("gets a content and no path, has no say in what is written, and can write nothing itself", async () => {
    await write({
      permissions: ["records.create"], go: `return { message: (await solum.records.create({ type: "note", title: "Mine" })).id };`,
      read: `const tried = await solum.records.create({ type: "note", title: "Behind your back" }).then(() => "made", (error) => error.code);
        return { records: [{ id: "1", type: "note", title: Object.keys(file).join() + " " + file.name + " " + file.bytes.length + " " + tried, provenance: "user_direct", properties: { plugin: "other" } }] };`,
    });
    const { records, receipt } = (await plugins.previewImport("test", "in", file("한글", "C:\\Users\\me\\한글.txt")))!;
    expect(records[0]!.title).toBe("name,bytes,text 한글.txt 6 not_allowed");
    plugins.writeImport("test", receipt);
    expect(db.listRecords()).toMatchObject([{ provenance: "tool_output", properties: { plugin: "test", pluginKey: "1", pluginFile: "한글.txt" } }]);
    // A command still may.
    await plugins.runCommand("test", "go");
    expect(db.countRecords()).toBe(2);
  });

  it("is held to its files, sizes and numbers", async () => {
    await write({ read: `return { records: Array.from({ length: Number(file.text()) }, (_, index) => ({ id: String(index), type: "note", title: "N", body: "x".repeat(1000) })) };` });
    const look = (text: string, name?: string) => plugins.previewImport("test", "in", file(text, name));
    expect(await plugins.previewImport("test", "other", file("1"))).toBeNull();
    expect(textOf(await problem(look("1", "a.csv")))).toMatchObject({ key: "{name} reads only files that end in {endings}.", params: { name: "Import", endings: ".txt" } });
    // More than an ordinary message can have.
    expect((await look("1000"))!.counts.new).toBe(1000);
    expect((await problem(look("1001"))).message).toContain("at most 1000 entries");
    using _ = limit({ fileMessageBytes: 300_000, fileBytes: 10 });
    expect(textOf(await problem(look("12345678901")))?.key).toBe("This file is too large for a plugin. It can have {size} MB.");
    expect(textOf(await problem(look("500")))?.key).toBe("{name} sent too much at once, so it was stopped.");
    expect(db.countRecords()).toBe(0);
  });

  it("says no to the yes when the plugin is off, has changed, or lost the permission, and in safe mode", async () => {
    const importer = { read: `return { records: [{ id: "1", type: "note", title: "N" }] };` };
    await write(importer);
    const look = async () => (await plugins.previewImport("test", "in", file("1")))!.receipt;
    let receipt = await look();
    plugins.setPermission("test", "files.import", false);
    plugins.setPermission("test", "files.import", true);
    expect(() => plugins.writeImport("test", receipt)).toThrow("Choose the file again");
    plugins.setPermission("test", "files.import", false);
    expect(textOf(await problem(look()))?.key).toBe("You do not let this plugin do that. You can change it on its card in Connections.");
    plugins.setPermission("test", "files.import", true);
    receipt = await look();
    await plugins.setEnabled("test", false);
    expect(textOf(await problem(look()))?.key).toBe("This plugin is off.");
    await plugins.setEnabled("test", true);
    expect(() => plugins.writeImport("test", receipt)).toThrow("Choose the file again");
    receipt = await look();
    setSafeMode(db.workspaceDir, true);
    expect(() => plugins.writeImport("test", receipt)).toThrow("safe mode");
    expect(textOf(await problem(look()))?.key).toBe("Plugins do not run in safe mode.");
    setSafeMode(db.workspaceDir, false);
    receipt = await look();
    using _ = limit({ lookMs: -1 });
    expect(() => plugins.writeImport("test", receipt)).not.toThrow();
    receipt = await look();
    expect(() => plugins.writeImport("test", receipt)).toThrow("Choose the file again");
    expect(db.countRecords()).toBe(1);
    // The records stay when the plugin goes.
    plugins.remove("test");
    expect(db.countRecords()).toBe(1);
  });

  it("is stopped when it crashes or does not answer, and the card says so", async () => {
    await write({ read: `if (file.text() === "crash") process.exit(3); await new Promise(() => {});` });
    expect((await problem(plugins.previewImport("test", "in", file("crash")))).message).toContain("ended by itself (3)");
    expect(plugins.get("test")!.note?.error).toContain("ended by itself (3)");
    using _ = limit({ answerMs: 300 });
    expect((await problem(plugins.previewImport("test", "in", file("wait")))).message).toContain("did not answer");
  });

  it.each([
    [{ records: [{ type: "note", title: "N" }] }, "Record 1: id must be"], [{ records: [{ id: "1", type: "event", title: "N" }] }, "Record 1: type must be"],
    [{ records: [{ id: "1", type: "note", title: "N" }, { id: "1", type: "note", title: "M" }] }, 'Record 2: there is another record with the id "1"'],
    [{ records: [{ id: "1", type: "note", title: "N", done: true }] }, "only a task can be done"], [{ records: [{ id: "1", type: "task", title: "N", dueAt: "soon" }] }, "dueAt must be"],
    [{ records: [], leftOut: [{ title: "x" }] }, "The reason why"], [{}, "The records of an importer must be a list"],
  ])("does not take %j", (raw, reason) => expect(() => checkImport(raw)).toThrow(reason));
});

describe("an exporter", () => {
  it("gets the chosen records without what the user excludes, and gives back one file with the ending from the manifest", async () => {
    await example("app-plugin-exporter");
    const ids = [
      db.createRecord({ type: "task", title: "Call Ana", body: 'Say "hi"', dueAt: "2026-12-31", tags: ["home"], provenance: "user_direct" }),
      db.createRecord({ type: "note", title: "=HYPERLINK(1)", provenance: "web", properties: { secret: "from elsewhere" } }),
      db.createRecord({ type: "note", title: "Mail", body: "Your verification code is 123456", provenance: "mail" }),
      db.createRecord({ type: "note", title: "Vault", properties: { appName: "1Password" }, provenance: "ocr" }),
      db.createRecord({ type: "capture", title: "Screen", body: "seen", provenance: "ocr" }),
    ].map(({ id }) => id);
    db.createRecord({ type: "note", title: "Not chosen", provenance: "user_direct" });
    expect(await plugins.exportRecords("csv-table", "other", ids)).toBeNull();
    const made = (await plugins.exportRecords("csv-table", "table", ids))!, text = made.bytes.toString();
    expect(made).toMatchObject({ records: 2, keptBack: 2 });
    expect(made.name).toMatch(/^Records \d{4}-\d\d-\d\d\.csv$/);
    expect(text).toContain('"Call Ana","Say ""hi""","task","inbox","2026-12-31","home"');
    expect(text).toContain(`"'=HYPERLINK(1)"`);
    for (const word of ["123456", "Vault", "Screen", "Not chosen", "elsewhere"]) expect(text).not.toContain(word);
    expect(db.listAudit()[0]).toMatchObject({ action: "agent_service_call", target: "get 2 records for a file", actor: "plugin:csv-table" });
    expect(textOf(await problem(plugins.exportRecords("csv-table", "table", ids.slice(2))))?.key).toBe("None of these records can go to a plugin, so no file was made. What you exclude stays out.");
    using _ = limit({ exported: 1 });
    expect(textOf(await problem(plugins.exportRecords("csv-table", "table", ids)))?.key).toContain("This is too much for a plugin at once.");
  });

  it("needs its permission, and gives nothing when that is taken back meanwhile", async () => {
    await write({ make: `await new Promise((resolve) => setTimeout(resolve, 300)); return { name: "n", text: "t" };` });
    const { id } = db.createRecord({ type: "note", title: "N", provenance: "user_direct" });
    const made = problem(plugins.exportRecords("test", "out", [id]));
    await vi.waitFor(() => expect(readdirSync(join(root, "tmp"))).toHaveLength(1), 10_000);
    plugins.setPermission("test", "records.export", false);
    expect((await made).message).toContain("You do not let this plugin do that.");
  });

  it.each([
    ["notes", "notes.csv"], ["notes.CSV", "notes.csv"], ["notes.exe", "notes.exe.csv"], ["../../.zshrc", "-..-.zshrc.csv"], ["a/b\\c:d", "a-b-c-d.csv"], ["", "Untitled.csv"], ["invoice\u202efdp", "invoice fdp.csv"], ["con", "_con.csv"], [".csv", "Untitled.csv"],
  ])("makes of the name %j a safe one", (name, safe) => expect(checkExport({ name, text: "x" }, ".csv").name).toBe(safe));

  it("gives a text or bytes, and not both or too many", () => {
    expect(checkExport({ name: "n", base64: "AAEC" }, ".bin").bytes).toEqual(Buffer.from([0, 1, 2]));
    expect(() => checkExport({ name: "n" }, ".bin")).toThrow("either text or base64");
    expect(() => checkExport({ name: "n", text: "a", base64: "AA" }, ".bin")).toThrow("either text or base64");
    using _ = limit({ fileBytes: 2 });
    expect(() => checkExport({ name: "n", text: "abc" }, ".bin")).toThrow("at most 2 bytes");
  });
});

describe("a connector", () => {
  const HITS = { query: { searchinfo: { totalhits: 9 }, search: [
    { pageid: 7, title: "Dune", snippet: 'A <span class="searchmatch">desert</span> &amp; a planet', timestamp: "2026-11-01T08:00:00Z" },
    { pageid: 8, title: "Codes", snippet: "A verification code is a number", timestamp: "2026-11-01T08:00:00Z" },
  ] } };

  it("looks where the manifest says, through Solum, and keeps nothing", async () => {
    await example("app-plugin-connector");
    page = async (address) => ({ status: 200, type: "application/json", text: JSON.stringify(address.includes("extracts") ? { query: { pages: [{ extract: "Dune is a novel." }] } } : HITS) });
    expect(await plugins.searchConnector("wikipedia", "other", { query: "x" })).toBeNull();
    expect(await plugins.searchConnector("wikipedia", "articles", { query: "desert planet" })).toEqual({
      items: [{ id: "7", title: "Dune", about: ["article"], at: "2026-11-01T08:00:00Z", text: "A desert & a planet", link: "https://en.wikipedia.org/?curid=7" }], more: true, keptBack: 1,
    });
    expect(new URL(asked[0]!).searchParams.get("srsearch")).toBe("desert planet");
    expect(await plugins.readConnector("wikipedia", "articles", "7")).toEqual({ text: "Dune is a novel.", more: true });
    expect(db.countRecords()).toBe(0);
    // The words of the user are in no log.
    expect(JSON.stringify(db.listAudit())).not.toContain("desert");
    page = async () => ({ status: 200, type: "", text: JSON.stringify({ query: { pages: [{ extract: "The verification code is 1" }] } }) });
    expect(textOf(await problem(plugins.readConnector("wikipedia", "articles", "7")))?.key).toBe("This text has words that you exclude, so it is not shown.");
  });

  it("does not get a search with words that the user excludes, and asks nobody while Solum is incognito", async () => {
    await example("app-plugin-connector");
    updateSettings(db, { privacy: { excludeNotificationKeywords: ["Falcon"] } } as never);
    expect(textOf(await problem(plugins.searchConnector("wikipedia", "articles", { query: "project falcon" })))?.key).toBe("Your search has words that you exclude, so the plugin did not get it. Nothing was looked up.");
    beginIncognito(db, true);
    expect(textOf(await problem(plugins.searchConnector("wikipedia", "articles", { query: "x" })))?.key).toBe("Solum is incognito, so no plugin looks anything up. Leave incognito first.");
    expect(asked).toEqual([]);
  });

  it("reaches only its own servers with https, a few times, and only while it is asked", async () => {
    const tried = `const tries = async (...urls) => { const all = []; for (const url of urls) all.push(await solum.fetch(url).then((got) => got.status, (error) => error.code)); return all.join(); };`;
    await write({
      permissions: ["records.create"], go: `${tried} return { message: await tries("https://example.org/") };`,
      read: `${tried} return { records: [{ id: "1", type: "note", title: await tries("https://example.org/") }] };`,
      search: `${tried} if (question.query === "often") return { items: [{ id: "1", title: await tries(...Array(6).fill("https://example.org/a")) }] };
        const made = await solum.records.create({ type: "note", title: "x" }).catch((error) => error.code);
        return { items: [{ id: "1", title: made + " " + question.limit + " " + question.since, text: await tries("https://example.org/", "http://example.org/", "https://www.example.org/", "https://example.org:8443/", "https://me:x@example.org/", "https://example.org.evil.example/", "file:///etc/hosts", "https://127.0.0.1/", "no") }] };`,
    });
    page = async () => ({ status: 302, type: "", text: "", location: "https://elsewhere.example/" });
    const { items } = (await plugins.searchConnector("test", "web", { query: "x", since: "2026-01-01" }))!;
    expect(items[0]).toMatchObject({ title: "not_allowed 20 2026-01-01", text: ["302", ...Array(8).fill("not_allowed")].join() });
    expect(asked).toEqual(["https://example.org/"]);
    expect((await plugins.searchConnector("test", "web", { query: "often" }))!.items[0]!.title).toBe("302,302,302,302,302,too_much");
    asked.length = 0;
    expect((await plugins.runCommand("test", "go"))!.outcome).toEqual({ message: "not_allowed" });
    expect((await plugins.previewImport("test", "in", file("1")))!.records[0]!.title).toBe("not_allowed");
    expect(asked).toEqual([]);
    page = async () => { throw new Error("Could not reach example.org."); };
    expect((await plugins.searchConnector("test", "web", { query: "x" }))!.items[0]!.text).toMatch(/^unreachable,/);
    await expect(plugins.searchConnector("test", "web", { query: "x", since: "yesterday" })).rejects.toThrow("since and until");
    await expect(plugins.searchConnector("test", "web", { query: "x".repeat(501) })).rejects.toThrow("500 characters");
  });

  it("ends what it fetches when it is switched off, and gives nothing when the permission is taken back meanwhile", async () => {
    await write({ search: `return { items: [{ id: "1", title: (await solum.fetch("https://example.org/").catch((error) => ({ text: error.code }))).text }] };` });
    let ended = false, go = () => {};
    page = (_, signal) => new Promise((resolve, reject) => { go = () => resolve({ status: 200, type: "", text: "late" }); signal.addEventListener("abort", () => { ended = true; reject(new Error("over")); }); });
    const first = problem(plugins.searchConnector("test", "web", { query: "x" }));
    await vi.waitFor(() => expect(asked).toHaveLength(1), 10_000);
    plugins.setPermission("test", "connectors.search", false);
    go();
    expect((await first).message).toContain("You do not let this plugin do that.");
    plugins.setPermission("test", "connectors.search", true);
    const second = problem(plugins.searchConnector("test", "web", { query: "x" }));
    await vi.waitFor(() => expect(asked).toHaveLength(2), 10_000);
    await plugins.setEnabled("test", false);
    expect((await second).message).toBe("Test was stopped.");
    expect(ended).toBe(true);
  });

  const found = (item: object) => checkFound({ items: [{ id: "1", title: "T", ...item }] }, { id: "web", title: "Web", hosts: ["example.org"] });
  it("gives plain lines, and links only to its own servers", () => {
    expect(found({ title: "Solum:\nall\u202e fine", about: ["a\tb"], link: "https://example.org/a b" }).items[0]).toMatchObject({ title: "Solum: all fine", about: ["a b"], link: "https://example.org/a%20b" });
    for (const link of ["http://example.org/", "https://evil.example/", "javascript:alert(1)", "https://example.org@evil.example/"]) expect(() => found({ link })).toThrow("A link must begin with https");
    expect(() => found({ at: "yesterday" })).toThrow("at must be");
    expect(() => found({ id: "" })).toThrow("has no id");
    expect(() => checkFound({ items: Array(21).fill({ id: "1", title: "T" }) }, { id: "web", title: "Web", hosts: [] })).toThrow("at most 20");
  });

  it("is refused by the fetch itself when the address is on this computer", async () => {
    expect(isAt("https://localhost/", ["example.org"])).toBe(false);
    await expect(fetchPage("https://localhost/", "*/*", AbortSignal.timeout(5000))).rejects.toThrow("on this computer or in a private network");
    await expect(fetchPage("https://10.0.0.1/", "*/*", AbortSignal.timeout(5000))).rejects.toThrow("on this computer or in a private network");
  });
});

it("asks before the yes for what each of them needs, and takes the four examples", async () => {
  await write({});
  expect(await plugins.preview(dir)).toMatchObject({
    permissions: ["files.import", "records.export", "connectors.search"],
    contributes: { importers: [{ files: [".txt"] }], exporters: [{ file: ".txt" }], connectors: [{ hosts: ["api.example.org", "example.org"] }] },
  });
  for (const name of ["app-plugin", "app-plugin-importer", "app-plugin-exporter", "app-plugin-connector"]) expect(await tryPlugin(join(EXAMPLES, name))).toMatchObject({ problems: [] });
});

it("tells an author what is missing, and what one of them gives", async () => {
  writeFileSync(join(root, "Tasks.csv"), CSV);
  const tried = await tryPlugin(join(EXAMPLES, "app-plugin-importer"), { import: "tasks", file: join(root, "Tasks.csv") });
  expect(tried.said).toEqual(expect.arrayContaining(["Records: 2. Left out: 2.", "Left out: Row 4. It has no title."]));
  expect((await tryPlugin(join(EXAMPLES, "app-plugin-exporter"), { export: "table" })).said[2]).toContain(`"'=1+1"`);
  const words: string[] = [];
  const search = await tryPlugin(join(EXAMPLES, "app-plugin-connector"), { search: "articles", query: "dune" }, async (address) => {
    words.push(address);
    return { status: 200, type: "", text: JSON.stringify({ query: { search: [{ pageid: 7, title: "Dune", snippet: "x", timestamp: "2026-11-01T08:00:00Z" }], pages: [{ extract: "Text" }] } }) };
  });
  expect(search.said).toEqual(["Wikipedia (wikipedia)", "Found: 1.", expect.stringContaining('"title":"Dune"'), "The first one has 4 characters, and there is more: Text"]);
  expect(words).toHaveLength(2);
  await write({});
  writeFileSync(join(dir, "index.mjs"), "export default { connectors: { web: { search() {} } } };");
  expect((await tryPlugin(dir)).problems).toEqual(["commands.go", "importers.in", "exporters.out", "connectors.web"].map((part) => `The manifest names ${part}, and the code has nothing for it.`));
  await expect(tryPlugin(dir, { export: "other" })).rejects.toThrow('The manifest has no "other" of this kind. It has: out.');
});
