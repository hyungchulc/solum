import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Conversations } from "../db/conversations.js";
import { installHomeConversationSchema } from "../db/homeConversationSchema.js";
import { OneDb } from "../db/oneDb.js";
import { setPartOf } from "../db/recordLinks.js";
import { RecordTrash } from "../db/recordTrash.js";
import { GENERATION_KEY } from "../db/workspaceKey.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import { hashOf, SYNC_KINDS, SyncContents, type SyncKind } from "./contents.js";
import { SYNC_FOLDER, SyncFolder } from "./folder.js";
import { FolderSync } from "./folderSync.js";

const PASSPHRASE = "correct horse battery staple", LOCAL = () => ({ kind: "local" as const, reason: "a test" });
const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
type Options = ConstructorParameters<typeof FolderSync>[1];

/** A made-up computer: a workspace, and a folder that a sync service brings to the others. */
class Device {
  db: OneDb;
  sync: FolderSync;
  constructor(readonly name: string, readonly folder: string, readonly options: Options = {}) {
    mkdirSync(folder, { recursive: true });
    this.db = new OneDb({ workspaceDir: join(root, name) });
    this.sync = new FolderSync(this.db, { filesystem: LOCAL, ...options });
  }
  get chats() { return new Conversations(this.db); }
  get trash() { return new RecordTrash(this.db); }
  get status() { return this.sync.status(); }
  get id() { return this.db.getSetting<{ device: string }>("sync.folder")!.device; }
  /** The program ends and begins again, perhaps with other files in the place of the workspace. */
  restart(meanwhile = () => {}) {
    this.db.close();
    meanwhile();
    this.db = new OneDb({ workspaceDir: this.db.workspaceDir });
    this.sync = new FolderSync(this.db, { filesystem: LOCAL, ...this.options });
  }
  /** Looks, and says yes to exactly that. */
  async join(passphrase = PASSPHRASE, wanted: readonly SyncKind[] = SYNC_KINDS) {
    const { dir, kinds, seen } = await this.sync.look({ dir: this.folder, kinds: wanted });
    await this.sync.start({ dir, passphrase, name: this.name, kinds, seen });
    await this.sync.run();
    return this;
  }
  note(id: string, body = id, more = {}) { return this.db.createRecord({ id, type: "note", title: `Title ${id}`, body, provenance: "user_direct", ...more }); }
  edit(id: string, body: string) { this.db.updateRecord(id, { body }, "desktop_ui"); }
  body(id: string) { return this.db.getRecord(id)?.body; }
  delete(id: string) { this.trash.put(id, "desktop_ui"); }
  purge() { this.trash.empty(Number.MAX_SAFE_INTEGER); }
  say(chat: string | undefined, message: string) {
    return this.chats.add(chat, { message, reply: `Reply to ${message}`, modelUsed: "solum-local", onDevice: false, context: [], files: [] })!.id;
  }
  ids() {
    const all = (sql: string) => this.db.sqlite.prepare(sql).all().map((row) => row.id as string);
    return [...all("SELECT id FROM records UNION SELECT json_extract(record, '$.id') AS id FROM trash").map((id) => ["record", id] as const), ...all("SELECT id FROM conversations").map((id) => ["chat", id] as const)];
  }
  /** Everything that is synced, by what it says. */
  all(): Record<string, string> {
    const contents = new SyncContents(this.db);
    return Object.fromEntries(this.ids().flatMap(([kind, id]) => { const doc = contents.read(kind, id); return doc ? [[`${kind} ${id}`, hashOf(doc)]] : []; }).sort());
  }
  path(name = "", device = this.id) { return join(this.folder, SYNC_FOLDER, "devices", device, name); }
  files() { return existsSync(this.path()) ? readdirSync(this.path()).sort() : []; }
  conflict(about = "") { return this.status.conflicts.find(({ title, kind }) => `${kind} ${title}`.includes(about))!; }
  keep(keep: "mine" | "theirs" | "both", about = "") { const { id, seen } = this.conflict(about); this.sync.resolve(id, keep, seen); }
}

const filesIn = (dir: string): string[] => existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }).filter((item) => item.isFile()).map((item) => join(item.parentPath, item.name)).sort() : [];
const bytesOf = (dir: string) => Buffer.concat(filesIn(dir).map((path) => readFileSync(path)));

/** What a sync service does: brings the files of the one computer to the other, and takes away what is gone there. */
function carry(from: Device, to: Device, only: (path: string) => boolean = () => true) {
  const names = ({ folder }: Device) => filesIn(folder).map((path) => relative(folder, path)), here = names(from);
  for (const path of here) {
    const target = join(to.folder, path);
    if ((to.db.getSetting("sync.folder") && target.startsWith(to.path())) || !only(path) || (existsSync(target) && readFileSync(target).equals(readFileSync(join(from.folder, path))))) continue;
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(from.folder, path), target);
  }
  const own = join(SYNC_FOLDER, "devices", from.id);
  for (const path of names(to)) if (path.startsWith(own) && !here.includes(path) && only(path)) rmSync(join(to.folder, path));
}

/** A passphrase takes a second each time, and only the test about it needs that. The first folder of each test has one key, the next another. */
const real = { open: SyncFolder.prototype.open, create: SyncFolder.prototype.create }, made: { file: Buffer; key: Awaited<ReturnType<typeof real.create>> }[] = [];
let folders = 0;
function quick() {
  SyncFolder.prototype.open = async function () {
    const sum = await this.keySum();
    return made.find(({ key }) => key.sum === sum)!.key;
  };
  SyncFolder.prototype.create = async function (passphrase) {
    const path = join(this.root, "key.age"), at = folders++, before = made[at];
    if (!before) {
      const key = await real.create.call(this, passphrase);
      made[at] = { key, file: readFileSync(path) };
      return key;
    }
    mkdirSync(this.root, { recursive: true });
    writeFileSync(path, before.file);
    return before.key;
  };
}
const slow = () => void Object.assign(SyncFolder.prototype, real);

let root: string, devices: Device[];
beforeAll(quick);
afterAll(slow);
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "solum-sync-test-")); devices = []; folders = 0; });
afterEach(async () => {
  vi.restoreAllMocks();
  for (const { sync, db } of devices) { await sync.close(); db.close(); }
  rmSync(root, { recursive: true, force: true });
});

/** On one folder, as on a network drive, unless it has its own. */
const device = (name: string, options: Options = {}, folder = "shared") => { const made = new Device(name, join(root, folder), options); devices.push(made); return made; };
const two = async (options: Options = {}) => [await device("laptop", options).join(), await device("desktop", options).join()] as const;
async function settle(...all: Device[]) { for (let round = 0; round < 3; round++) for (const { sync } of all) await sync.run(); }

describe("two devices", () => {
  it("have the same records, links, bookmarks, trash and chats", async () => {
    const a = device("laptop"), b = device("desktop");
    a.note("old", "from before", { tags: ["x"], properties: { price: 3 }, dueAt: "2026-05-01" });
    b.note("mine", "on the desktop");
    await a.join(); await b.join(); await a.sync.run();
    expect([a.body("mine"), b.db.getRecord("old")]).toEqual(["on the desktop", a.db.getRecord("old")]);

    a.note("project"); setPartOf(a.db, "old", "project", true); a.db.setBookmark("old", true); a.delete("mine");
    const chat = a.say(undefined, "Hello"); a.say(chat, "Again"); a.chats.update(chat, { title: "Named", pinned: true });
    await settle(a, b);
    expect(b.db.getRecord("old")).toMatchObject({ partOf: ["project"], bookmarkedAt: a.db.getRecord("old")!.bookmarkedAt });
    expect([b.body("mine"), b.trash.list().items.map((item) => item.recordId)]).toEqual([undefined, ["mine"]]);
    expect([b.chats.get(chat), b.chats.turns(chat).map(({ message }) => message)]).toEqual([expect.objectContaining({ title: "Named", pinned: true }), ["Hello", "Again"]]);

    b.trash.restore(b.trash.list().items[0]!.id, "desktop_ui"); setPartOf(b.db, "old", "project", false); b.db.setBookmark("old", false); b.say(chat, "From the desktop");
    await settle(b, a);
    expect([a.body("mine"), a.db.getRecord("old")!.partOf, a.db.getRecord("old")!.bookmarkedAt, a.chats.turns(chat).at(-1)!.message]).toEqual(["on the desktop", undefined, undefined, "From the desktop"]);
    b.chats.delete(chat);
    await settle(b, a);
    expect([a.chats.get(chat), a.all(), a.status.conflictCount, b.status.conflictCount]).toEqual([null, b.all(), 0, 0]);
  });

  it("write nothing again that has not changed, and nothing of what came in", async () => {
    const [a, b] = await two();
    a.note("one");
    await settle(a, b);
    const before = a.files();
    a.db.updateRecord("one", { body: "one" }, "desktop_ui");
    await settle(a, b);
    expect([before.length, a.files(), b.files()]).toEqual([1, before, []]);
  });

  it("also find what another program on the workspace writes, and what changed while sync was off", async () => {
    const [a, b] = await two();
    a.note("one"); a.note("two");
    await settle(a, b);
    const other = new OneDb({ workspaceDir: a.db.workspaceDir });
    other.updateRecord("one", { body: "by another program" });
    other.close();
    await settle(a, b);
    expect(b.body("one")).toBe("by another program");
    await a.sync.stop({ remove: false });
    a.edit("one", "while it was off"); a.delete("two"); a.purge();
    a.restart();
    await a.join(); await settle(a, b);
    expect([b.body("one"), b.trash.list().total, b.all()]).toEqual(["while it was off", 0, a.all()]);
  });

  it("keep captures, untouched samples, choices for this device and ids of files to themselves", async () => {
    const [a, b] = await two();
    a.db.createRecord({ id: "screen", type: "capture", title: "Screen", provenance: "tool_output" });
    a.db.createRecord({ id: "sample", type: "task", title: "Sample", provenance: "tool_output", properties: { demo: true } });
    const file = a.db.addAttachment({ name: "plan.pdf", bytes: Buffer.from("PDF") });
    const chat = a.chats.add(undefined, { message: "Look", reply: "Yes", modelUsed: "claude", modelId: "claude", onDevice: false, context: [], files: [{ id: file.id, name: file.name }], rules: [4] })!.id;
    a.chats.update(chat, { forest: true });
    b.db.setSetting("memory.forestAgent", { key: "the forest of the desktop" });
    await settle(a, b);
    expect([b.db.getRecord("screen"), b.db.getRecord("sample")]).toEqual([null, null]);
    expect(Object.keys(b.chats.get(chat)!).filter((name) => ["modelId", "forest"].includes(name))).toEqual([]);
    expect([b.chats.turns(chat)[0]!.files, b.chats.turns(chat)[0]!.rules]).toEqual([[{ id: "", name: "plan.pdf" }], undefined]);
    // The forest of this device takes it for one that it has already.
    expect(b.db.sqlite.prepare("SELECT forest FROM conversation_turns").all()).toEqual([{ forest: "the forest of the desktop" }]);
    b.say(chat, "More");
    await settle(b, a);
    // What came back has not taken the file away.
    expect(a.chats.turns(chat).map(({ files }) => files)).toEqual([[{ id: file.id, name: "plan.pdf" }], []]);
    await wait();
    a.db.updateRecord("sample", { title: "Now mine" }, "desktop_ui");
    await settle(a, b);
    expect(b.db.getRecord("sample")!.title).toBe("Now mine");
  });

  it("do not take what the exclusion rules of the one keep out, and keep where a record is from", async () => {
    const [a, b] = [await device("laptop").join(), await device("desktop", { rules: () => ({ ...DEFAULT_EXCLUSION_RULES, excludeApps: ["Bank"] }) }).join()];
    a.note("bank", "balance", { properties: { appName: "Bank" }, provenance: "web" }); a.note("web", "page", { properties: { url: "https://example.org/x" }, provenance: "web" }); a.note("typed", "What I think of my Bank");
    await settle(a, b);
    expect([b.db.getRecord("bank"), b.db.getRecord("web")!.provenance, b.body("typed"), b.status.excluded, a.body("bank")]).toEqual([null, "web", "What I think of my Bank", 1, "balance"]);
  });

  it("do not depend on their clocks", async () => {
    const [a, b] = await two();
    a.note("one");
    await settle(a, b);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2001-01-01") });
    try { b.edit("one", "with a clock that is wrong"); } finally { vi.useRealTimers(); }
    await settle(b, a);
    expect([a.body("one"), a.status.conflictCount]).toEqual(["with a clock that is wrong", 0]);
  });
});

describe("changes on both sides", () => {
  it("keep both versions, and the choice goes to all devices", async () => {
    const [a, b] = await two(), c = await device("mini").join();
    a.note("one", "first");
    await settle(a, b, c);
    a.edit("one", "by a"); b.edit("one", "by b");
    await settle(a, b, c);
    expect([a.body("one"), b.body("one"), ...[a, b, c].map(({ status }) => status.conflictCount)]).toEqual(["by a", "by b", 1, 1, 1]);
    expect(a.conflict()).toMatchObject({ kind: "record", title: "Title one", device: "desktop", differences: [{ field: "body", mine: "by a", theirs: "by b" }] });
    a.keep("theirs");
    await settle(a, b, c);
    expect([a, b, c].map((one) => [one.body("one"), one.status.conflictCount])).toEqual([["by b", 0], ["by b", 0], ["by b", 0]]);
    // The one that was not kept is in the history of the record where it was written.
    expect(a.trash.history("one").map((change) => change.before.body)).toEqual(["by a", "first"]);
  });

  it("can both stay, also two ways in which a chat went on", async () => {
    const [a, b] = await two(), chat = a.say(undefined, "Start");
    a.note("one");
    await settle(a, b);
    a.edit("one", "by a"); b.edit("one", "by b"); a.say(chat, "On a"); b.say(chat, "On b");
    await settle(a, b);
    expect(b.conflict("chat").differences).toEqual([{ field: "turns", mine: [{ message: "On b", reply: "Reply to On b" }], theirs: [{ message: "On a", reply: "Reply to On a" }] }]);
    b.keep("both", "chat"); b.keep("both", "record");
    await settle(b, a);
    expect(a.db.listRecords().map(({ body }) => body).filter((body) => body.startsWith("by")).sort()).toEqual(["by a", "by b"]);
    expect(a.chats.list().map(({ id }) => a.chats.turns(id).map(({ message }) => message)).sort()).toEqual([["Start", "On a"], ["Start", "On b"]]);
    expect([a.all(), a.status.conflictCount]).toEqual([b.all(), 0]);
  });

  it("are no conflict when both did the same, or when the user makes it the same by hand", async () => {
    const [a, b] = await two();
    a.note("one"); a.note("two");
    await settle(a, b);
    a.edit("one", "same"); b.edit("one", "same"); a.edit("two", "x"); b.edit("two", "y");
    await settle(a, b);
    expect(a.status.conflicts.map(({ title }) => title)).toEqual(["Title two"]);
    a.edit("two", "y");
    await settle(a, b);
    expect([a.status.conflictCount, b.status.conflictCount, a.all()]).toEqual([0, 0, b.all()]);
  });

  it("make one next task of one that repeats when it was done on both, and keep how it repeats", async () => {
    const [a, b] = await two();
    a.note("rent", "", { type: "task", dueAt: "2030-01-05", repeat: { rule: "FREQ=MONTHLY" } });
    await settle(a, b);
    expect(b.db.getRecord("rent")!.repeat).toEqual({ rule: "FREQ=MONTHLY;BYMONTHDAY=5", at: "2030-01-05", series: "rent" });
    a.db.updateRecord("rent", { status: "done" }, "desktop_ui"); await wait(); b.db.updateRecord("rent", { status: "done" }, "desktop_ui");
    await settle(a, b);
    for (const { db, status } of [a, b]) expect([status.conflictCount, db.listRecords({ type: "task" }).map(({ dueAt }) => dueAt).sort()]).toEqual([0, ["2030-01-05", "2030-02-05"]]);
    expect(a.all()).toEqual(b.all());
    // Another rule is something to say about it.
    const next = a.db.listRecords({ status: "todo" })[0]!.id;
    a.db.updateRecord(next, { repeat: { rule: "FREQ=DAILY" } }, "desktop_ui"); b.db.updateRecord(next, { repeat: { rule: "FREQ=WEEKLY" } }, "desktop_ui");
    await settle(a, b);
    expect(a.conflict().differences.map(({ field }) => field)).toEqual(["repeats"]);
  });

  it("are a conflict when the one is deleted, in the trash or for good", async () => {
    const [a, b] = await two(), ids = ["trashed", "gone", "back"];
    for (const id of ids) a.note(id);
    await settle(a, b);
    a.delete("gone"); a.delete("back"); a.purge(); a.delete("trashed");
    for (const id of ids) b.edit(id, "still needed");
    await settle(a, b);
    expect(ids.map((id) => [a.conflict(id).gone, b.conflict(id).gone])).toEqual([[undefined, undefined], ["mine", "theirs"], ["mine", "theirs"]]);
    expect(b.conflict("trashed").differences.map(({ field }) => field)).toEqual(["body", "trashed"]);
    expect(() => b.keep("both", "trashed")).toThrow("Only one of the two can stay");
    b.keep("mine", "trashed"); b.keep("theirs", "gone"); a.keep("theirs", "back");
    await settle(a, b);
    expect([...ids.map((id) => a.body(id)), a.trash.list().total]).toEqual(["still needed", undefined, "still needed", 0]);
    expect([b.all(), a.status.conflictCount, b.status.conflictCount]).toEqual([a.all(), 0, 0]);
  });

  it("do not take a choice for something else than what was shown", async () => {
    const [a, b] = await two();
    a.note("one");
    await settle(a, b);
    a.edit("one", "by a"); b.edit("one", "by b");
    await settle(a, b);
    const first = a.conflict();
    a.edit("one", "by a, later");
    expect(() => a.sync.resolve(first.id, "theirs", first.seen)).toThrow("Stale choice");
    const second = a.conflict();
    b.edit("one", "by b, later");
    await settle(b, a);
    expect(() => a.sync.resolve(second.id, "theirs", second.seen)).toThrow("Stale choice");
    expect([a.body("one"), a.conflict().differences[0]!.theirs]).toEqual(["by a, later", "by b, later"]);
  });

  it("never take a message with them that was not sent yet, and wait for the end of a recording", async () => {
    const [a, b] = await two(), chat = a.say(undefined, "Start");
    a.note("meeting"); a.note("other");
    await settle(a, b);
    b.db.sqlite.prepare("INSERT INTO chat_queue (conversation_id, message, chosen, web, files, consent, reach, state, created_at) VALUES (?, 'Not sent', 'claude', 0, '[]', '', '{}', 'held', '')").run(chat);
    a.chats.delete(chat);
    await settle(a, b);
    expect([b.chats.get(chat)?.id, b.conflict().unsent]).toEqual([chat, true]);

    const file = b.db.addAttachment({ name: "a.wav", bytes: Buffer.from("x"), recordId: "meeting" });
    const columns = b.db.sqlite.prepare("SELECT name FROM pragma_table_info('recordings')").all().map(({ name }) => name as string);
    const value: Record<string, string | number> = { record_id: "meeting", attachment_id: file.id, bytes: 0 };
    b.db.sqlite.prepare(`INSERT INTO recordings (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...columns.map((name) => value[name] ?? 1));
    a.delete("meeting"); a.edit("other", "in the same file");
    await settle(a, b);
    expect([b.body("meeting"), b.body("other"), b.status.waiting]).toEqual(["meeting", "other", [expect.objectContaining({ device: "laptop", reason: "here" })]]);
    b.db.sqlite.exec("DELETE FROM recordings");
    await b.sync.run();
    expect([b.body("meeting"), b.body("other"), b.status.waiting]).toEqual([undefined, "in the same file", []]);
  });

  it("can close a circle of links, and every device leaves out the same one", async () => {
    const [a, b] = await two();
    a.note("p"); a.note("q");
    await settle(a, b);
    setPartOf(a.db, "p", "q", true); await wait(); setPartOf(b.db, "q", "p", true);
    await settle(a, b);
    const links = (one: Device) => [one.db.getRecord("p")!.partOf, one.db.getRecord("q")!.partOf, one.status.conflictCount];
    expect([links(a), links(b)]).toEqual([[["q"], undefined, 0], [["q"], undefined, 0]]);
    setPartOf(a.db, "p", "q", false);
    await settle(a, b);
    expect([links(a), links(b)]).toEqual([[undefined, ["p"], 0], [undefined, ["p"], 0]]);
  });
});

describe("the folder", () => {
  it("says nothing about what is in it", async () => {
    const [a, b] = await two();
    a.note("one", "SECRET-body", { tags: ["SECRET-tag"], properties: { SECRET: "SECRET-value" } }); a.say(undefined, "SECRET-message");
    await settle(a, b);
    const all = bytesOf(a.folder).toString("latin1"), names = filesIn(a.folder).map((path) => relative(a.folder, path)).join("\n");
    expect(["SECRET", "Title", "laptop", "desktop", "record", "AGE-SECRET"].filter((word) => all.includes(word) || names.includes(word))).toEqual([]);
    // And the key and the passphrase are not in the database.
    const stored = readFileSync(a.db.dbPath, "latin1") + JSON.stringify(a.db.getSetting("sync.folder"));
    expect([stored.includes("AGE-SECRET-KEY"), stored.includes(PASSPHRASE)]).toEqual([false, false]);
  });

  it("opens only with the passphrase, and a wrong one changes nothing", async () => {
    slow();
    try {
      const words = "열려라 참깨 그리고 다시 닫혀라", a = await device("laptop").join(words.normalize("NFD")), b = device("desktop"), before = filesIn(a.folder);
      b.note("mine");
      await expect(b.join("a wrong passphrase")).rejects.toThrow("This passphrase does not open the sync folder");
      expect([b.status.on, b.db.getSetting("sync.folder"), filesIn(join(b.db.workspaceDir, "credentials-sync")), filesIn(a.folder)]).toEqual([false, null, [], before]);
      expect(b.db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name LIKE 'sync_%'").all()).toEqual([]);
      await b.join(words);
      await settle(b, a);
      expect(a.body("mine")).toBe("mine");
      const c = device("mini", {}, "new");
      await expect(c.join("short")).rejects.toThrow("at least 12 characters");
      expect(readdirSync(c.folder)).toEqual([]);
    } finally { quick(); }
  }, 60_000);

  it("is not the workspace, not one that lacks its key, and not another one than was shown", async () => {
    const a = device("laptop"), uploads = join(a.db.workspaceDir, "uploads");
    mkdirSync(uploads);
    for (const dir of [a.db.workspaceDir, root, uploads]) await expect(a.sync.look({ dir, kinds: ["record"] })).rejects.toThrow("must not be the workspace");
    for (const dir of [join(root, "missing"), "shared"]) await expect(a.sync.look({ dir, kinds: ["record"] })).rejects.toThrow("a folder that is there");
    await expect(new FolderSync(a.db, { filesystem: () => ({ kind: "synced", reason: "Dropbox" }) }).look({ dir: a.folder, kinds: ["record"] })).rejects.toThrow("Move it to a local folder first");
    await expect(a.sync.start({ dir: a.folder, passphrase: PASSPHRASE, name: "", kinds: ["record"], seen: "" })).rejects.toThrow("Stale choice");
    // Another device has begun, and its key has not arrived. A new one would lock it out.
    mkdirSync(join(a.folder, SYNC_FOLDER, "devices"), { recursive: true });
    expect(await a.sync.look({ dir: a.folder, kinds: ["record"] })).toMatchObject({ there: "wait" });
    await expect(a.join()).rejects.toThrow("Stale choice");
  });

  it("can have files that are not whole, missing, only in the cloud, damaged, twice or foreign", async () => {
    const a = await device("laptop", {}, "a").join(), b = device("desktop", {}, "b");
    carry(a, b);
    await b.join();
    a.note("one", "0");
    for (const body of ["1", "2", "3", "4"]) { a.edit("one", body); await a.sync.run(); }
    const [first, second, third, fourth] = a.files() as [string, string, string, string], place = (name: string) => b.path(name, a.id), whole = readFileSync(a.path(second));
    carry(a, b, (path) => !path.endsWith(second) && !path.endsWith(fourth));
    await b.sync.run();
    expect([b.body("one"), b.status.waiting]).toEqual(["1", [{ device: "laptop", file: 2, reason: "missing" }]]);
    writeFileSync(place(`.${second}.icloud`), "");
    await b.sync.run();
    expect(b.status.waiting).toMatchObject([{ file: 2, reason: "away" }]);
    rmSync(place(`.${second}.icloud`));
    const one = Buffer.from(whole);
    one[300]! ^= 1;
    for (const bad of [whole.subarray(0, whole.length - 20), Buffer.concat([whole, Buffer.from("x")]), Buffer.alloc(0), one, readFileSync(a.path(third)), readFileSync(a.path(first))]) {
      writeFileSync(place(second), bad);
      await b.sync.run();
      expect([b.body("one"), b.status.waiting]).toEqual(["1", [{ device: "laptop", file: 2, reason: "unreadable" }]]);
    }
    writeFileSync(place(second), whole);
    writeFileSync(place("000002 (conflicted copy).age"), whole); writeFileSync(place(".DS_Store"), ""); mkdirSync(join(b.folder, SYNC_FOLDER, "devices", "holiday pictures"));
    await b.sync.run();
    expect([b.body("one"), b.status.waiting, b.status.others]).toEqual(["3", [], 2]);
    // One that was read already may go or come again.
    rmSync(place(first)); carry(a, b);
    await b.sync.run();
    expect([b.body("one"), b.status.waiting, b.status.problem]).toEqual(["4", [], undefined]);
  });

  it("is not trusted with a file from another sync folder", async () => {
    const [a, b] = await two(), c = await device("other", {}, "elsewhere").join();
    a.note("one"); c.note("bad");
    await a.sync.run(); await c.sync.run();
    cpSync(c.path(c.files()[0]), a.path("000002.age"));
    await b.sync.run();
    expect([b.body("one"), b.db.getRecord("bad"), b.status.waiting]).toEqual(["one", null, [{ device: "laptop", file: 2, reason: "unreadable" }]]);
  });

  it("can go away and come back, and can get another key", async () => {
    const [a, b] = await two(), shared = a.folder;
    a.note("one");
    renameSync(shared, shared + "-away");
    for (const between of [() => {}, () => mkdirSync(shared)]) {
      between();
      await a.sync.run();
      expect([a.status.problem!.error, a.status.on, a.status.toSend, filesIn(shared)]).toEqual([expect.stringContaining("cannot be reached"), true, 1, []]);
    }
    rmSync(shared, { recursive: true }); renameSync(shared + "-away", shared);
    await settle(a, b);
    expect([b.body("one"), a.status.problem]).toEqual(["one", undefined]);
    appendFileSync(join(shared, SYNC_FOLDER, "key.age"), "x");
    await a.sync.run();
    expect(a.status.problem!.error).toContain("another key");
  });
});

describe("a stop in the middle", () => {
  it("loses nothing on the way out", async () => {
    const [a, b] = await two({ fileBytes: 1 });
    for (const id of ["1", "2", "3"]) a.note(id);
    // The number is counted, and then the computer is off.
    const write = vi.spyOn(SyncFolder.prototype, "write").mockImplementationOnce(() => new Promise(() => {}));
    void a.sync.run();
    await vi.waitFor(() => expect(write).toHaveBeenCalled());
    a.restart();
    await settle(a, b);
    expect([b.all(), b.status.waiting]).toEqual([a.all(), []]);
    // The disk is full for a moment. The number is used for the same again.
    a.edit("1", "later");
    write.mockRejectedValueOnce(new Error("ENOSPC"));
    const files = a.files();
    await a.sync.run();
    expect([a.status.problem!.error, a.files(), a.status.toSend]).toEqual(["ENOSPC", files, 1]);
    await settle(a, b);
    expect([b.body("1"), a.files().length]).toEqual(["later", files.length + 1]);
  });

  it("takes over a file as a whole or not at all", async () => {
    const [a, b] = await two();
    for (const id of ["1", "2", "3"]) a.note(id);
    await a.sync.run();
    const before = b.all();
    b.db.sqlite.exec("CREATE TRIGGER fails BEFORE INSERT ON records WHEN NEW.id = '3' BEGIN SELECT RAISE(ABORT, 'no'); END");
    await b.sync.run();
    expect([b.all(), b.status.waiting]).toEqual([before, [{ device: "laptop", file: 1, reason: "here", problem: { error: "no" } }]]);
    b.db.sqlite.exec("DROP TRIGGER fails");
    await b.sync.run();
    expect(b.all()).toEqual(a.all());
  });

  it("ends when the user turns it off, and what is here stays", async () => {
    const [a, b] = await two();
    b.note("mine"); a.note("one"); await a.sync.run();
    const running = b.sync.run();
    await b.sync.stop({ remove: false });
    await running;
    a.note("two"); await a.sync.run(); await b.sync.run();
    expect([b.status.on, b.body("mine"), b.body("two"), filesIn(join(b.db.workspaceDir, "credentials-sync"))]).toEqual([false, "mine", undefined, []]);
  });
});

describe("deleted for good", () => {
  it("leaves the files of every device that had it", async () => {
    const [a, b] = await two();
    a.note("one", "first"); a.note("other");
    await settle(a, b);
    b.edit("one", "the later text");
    await settle(b, a);
    const had = [...a.files().map((name) => a.path(name)), ...b.files().map((name) => b.path(name))];
    a.delete("one"); a.purge();
    await settle(a, b);
    expect([had.length, had.filter((path) => existsSync(path))]).toEqual([2, []]);
    expect([b.db.getRecord("one"), b.trash.list().total, b.db.hasPendingScrub, readFileSync(b.db.dbPath, "latin1").includes("the later text")]).toEqual([null, 0, false, false]);
    // A device that comes later gets the rest.
    const c = await device("mini").join();
    expect([c.all(), c.body("other")]).toEqual([a.all(), "other"]);
  });

  it("is noticed when the last version was just on its way out", async () => {
    const [a] = await two();
    a.note("one", "first");
    const seal = SyncFolder.prototype.seal;
    vi.spyOn(SyncFolder.prototype, "seal").mockImplementationOnce(async function (this: SyncFolder, ...what) { a.delete("one"); a.purge(); return seal.apply(this, what); });
    await a.sync.run(); await a.sync.run();
    expect([a.files(), readFileSync(a.db.dbPath, "latin1").includes("Title one")]).toEqual([["000002.age"], false]);
  });

  it("and what was replaced does not fill the folder", async () => {
    const [a, b] = await two({ slackBytes: 20_000 });
    a.note("one");
    for (let round = 0; round < 30; round++) { a.edit("one", `${round} `.repeat(1000)); await a.sync.run(); if (round % 7 === 0) await b.sync.run(); }
    await settle(a, b);
    expect([a.files().length < 20, b.body("one")]).toEqual([true, "29 ".repeat(1000)]);
  });
});

describe("another workspace with the same past", () => {
  const copyOf = ({ db }: Device, name: string) => { db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)"); cpSync(db.workspaceDir, join(root, name), { recursive: true }); };
  const putBack = (one: Device, name: string) => one.restart(() => {
    // The folder itself stays, as in a restore: only what is in it is another state.
    for (const item of readdirSync(one.db.workspaceDir)) rmSync(join(one.db.workspaceDir, item), { recursive: true });
    for (const item of readdirSync(join(root, name))) renameSync(join(root, name, item), join(one.db.workspaceDir, item));
  });

  it("is another device after a restore, and pushes nothing old over what is newer", async () => {
    const [a, b] = await two();
    a.note("one", "old"); a.note("two", "old"); a.note("late", "old");
    await settle(a, b);
    a.edit("late", "just before the backup");
    copyOf(a, "backup");
    a.edit("one", "new"); a.delete("two"); a.purge();
    await settle(a, b);
    b.edit("late", "new");
    await settle(a, b);
    const was = a.id;
    putBack(a, "backup");
    a.db.setSetting(GENERATION_KEY, "after the restore");
    await a.sync.run();
    expect([a.status.on, a.status.stopped, a.body("one"), a.id === was, filesIn(join(a.db.workspaceDir, "credentials-sync"))]).toEqual([false, "restored", "old", false, []]);
    await a.join(); await settle(a, b);
    expect([b.body("one"), b.db.getRecord("two"), a.body("one"), a.db.getRecord("two")]).toEqual(["new", null, "new", null]);
    // What the backup had, and nobody had seen from there, is no reason to lose what came after it.
    expect([b.body("late"), a.conflict().differences[0]]).toEqual(["new", { field: "body", mine: "just before the backup", theirs: "new" }]);
  });

  it("is noticed when both go on as the same device", async () => {
    const [a, b] = await two();
    a.note("one", "old");
    await settle(a, b);
    // The same path and the same state, as on a new computer while the old one is still in use.
    copyOf(a, "twin");
    a.edit("one", "on the old computer"); await a.sync.run(); await b.sync.run();
    putBack(a, "twin");
    a.edit("one", "on the new computer"); a.note("two");
    await a.sync.run();
    expect([a.status.on, a.status.stopped]).toEqual([false, "copied"]);
    await a.join(); await settle(a, b);
    expect([a.body("one"), a.conflict().differences[0]!.theirs, b.body("one"), b.body("two")]).toEqual(["on the new computer", "on the old computer", "on the old computer", "two"]);
  });
});

describe("leaving", () => {
  it("takes the files of this device along, and a new one still finds everything", async () => {
    const [a, b] = await two();
    a.note("one"); a.note("two"); b.note("three");
    await settle(a, b);
    writeFileSync(a.path("notes.txt"), "not from Solum");
    await a.sync.stop({ remove: true });
    expect([a.files(), a.body("one"), a.status.filesThere]).toEqual([["notes.txt"], "one", false]);
    await b.sync.run();
    const c = await device("mini").join();
    expect([Object.keys(c.all()).length >= 3, c.all()]).toEqual([true, b.all()]);
    // And it can come back.
    a.edit("one", "changed since");
    await a.join(); await settle(a, b, c);
    expect([b.body("one"), c.all()]).toEqual(["changed since", a.all()]);
  });

  it("can be done for a lost device, and one that is still there writes its files again", async () => {
    const [a, b] = await two();
    a.note("one"); await settle(a, b);
    // A device puts its own files right.
    truncateSync(a.path("000001.age"), 5);
    await a.sync.run();
    expect(a.files()).toEqual(["000002.age"]);
    await b.sync.forget(a.id);
    expect([a.files(), b.files().length, b.status.devices]).toEqual([[], 1, []]);
    expect((await device("mini").join()).all()).toEqual(a.all());
    a.edit("one", "still here");
    await settle(a, b);
    expect([b.body("one"), b.status.devices.map(({ name }) => name), b.status.waiting]).toEqual(["still here", ["laptop"], []]);
    await expect(b.sync.forget("nobody")).rejects.toThrow("This device is not in the sync folder.");
  });

  it("does not lose open conflicts to another folder", async () => {
    const [a, b] = await two();
    a.note("one"); await settle(a, b); a.edit("one", "a"); b.edit("one", "b"); await settle(a, b);
    await a.sync.stop({ remove: false });
    const other = join(root, "elsewhere");
    mkdirSync(other);
    const shown = await a.sync.look({ dir: other, kinds: ["record"] });
    await expect(a.sync.start({ ...shown, passphrase: PASSPHRASE, name: "" })).rejects.toThrow("Settle the open conflicts");
    expect(readdirSync(other)).toEqual([]);
    // It can be settled while sync is off, and that goes out once it is on.
    a.keep("theirs");
    await a.join(); await settle(a, b);
    expect([a.body("one"), b.body("one"), b.status.conflictCount]).toEqual(["b", "b", 0]);
  });
});

describe("private turns and local receipts", () => {
  const privateTurn = (message: string) => ({ message, reply: `Private reply to ${message}`, modelUsed: "solum-local", onDevice: true, context: [], files: [] });

  it("never sends a private turn, and keeps it when the shared chat goes on elsewhere", async () => {
    const [a, b] = await two(), chat = a.say(undefined, "Shared one");
    a.say(chat, "Shared two");
    await settle(a, b);
    a.chats.add(chat, privateTurn("PRIVATE TURN FIXTURE"));
    b.say(chat, "From desktop");
    await settle(a, b);
    expect(b.chats.turns(chat).map(({ message }) => message)).toEqual(["Shared one", "Shared two", "From desktop"]);
    expect(a.chats.turns(chat).map(({ message, onDevice }) => [message, onDevice])).toEqual([
      ["Shared one", false], ["Shared two", false], ["PRIVATE TURN FIXTURE", true], ["From desktop", false],
    ]);
    expect(a.all()).toEqual(b.all());
    // A chat that has only private turns stays here, with its name (taken from the private message).
    const secret = a.chats.add(undefined, privateTurn("PRIVATE ONLY FIXTURE"))!.id;
    await settle(a, b);
    expect(b.chats.get(secret)).toBeNull();
    expect(b.chats.list().some(({ title }) => title.includes("PRIVATE"))).toBe(false);
    expect(new SyncContents(a.db).read("chat", secret)).toBeUndefined();
  });

  it("keeps a message of private mode so on every device, also when one that does not know of it writes the chat again", async () => {
    const [a, b] = await two(), turn = { message: "Call Kim", reply: "Yes", modelUsed: "claude", onDevice: false, context: [], files: [], privateMode: true as const };
    const chat = a.chats.add(undefined, turn)!.id;
    await settle(a, b);
    expect(b.chats.turns(chat)[0]!.privateMode).toBe(true);
    const contents = new SyncContents(a.db), doc = contents.read("chat", chat)!, older = { ...doc, turns: doc.turns!.map(({ private_mode: _, ...rest }) => rest) };
    contents.write("chat", chat, { ...older, turns: [...older.turns, { ...older.turns[0]!, message: "And then?" }] } as typeof doc);
    expect(a.chats.turns(chat).map(({ message, privateMode }) => [message, privateMode])).toEqual([["Call Kim", true], ["And then?", undefined]]);
  });

  it("does not send a chat name taken from a private first message, and sends it once the user names the chat", async () => {
    const [a, b] = await two();
    const chat = a.chats.add(undefined, privateTurn("SECRET TITLE FIXTURE\nsecond line"))!.id;
    a.say(chat, "Shared message");
    await settle(a, b);
    expect(b.chats.get(chat)!.title).toBe("Shared message");
    expect(JSON.stringify(new SyncContents(a.db).read("chat", chat))).not.toContain("SECRET TITLE");
    expect(b.chats.turns(chat).map(({ message }) => message)).toEqual(["Shared message"]);
    a.chats.update(chat, { title: "Named by hand" });
    await settle(a, b);
    expect(b.chats.get(chat)!.title).toBe("Named by hand");
    expect(a.all()).toEqual(b.all());
  });

  it("keeps the private turns of a chat another device deletes, and sends the shared part that comes back", async () => {
    const [a, b] = await two(), chat = a.say(undefined, "Shared one");
    await settle(a, b);
    a.chats.add(chat, privateTurn("PRIVATE TURN FIXTURE"));
    b.chats.delete(chat);
    await settle(a, b);
    expect(a.chats.turns(chat).map(({ message }) => message)).toEqual(["PRIVATE TURN FIXTURE"]);
    expect([b.chats.get(chat), a.status.problem, a.status.waiting]).toEqual([null, undefined, []]);
    a.say(chat, "Shared again");
    await settle(a, b);
    expect(a.chats.turns(chat).map(({ message }) => message)).toEqual(["PRIVATE TURN FIXTURE", "Shared again"]);
    expect(b.chats.turns(chat).map(({ message }) => message)).toEqual(["Shared again"]);
    expect(a.all()).toEqual(b.all());
  });

  it("never sends the receipts of local tools, and never stores one that comes in", async () => {
    const [a, b] = await two();
    const steps = [
      { server: "Solum", tool: "save_note", input: { title: "buy milk" }, outcome: "answered" as const, text: "", savedNote: { recordId: "note-1", title: "buy milk", receiptId: "receipt-1" } },
      { server: "Solum", tool: "change_record", input: { title: "work" }, outcome: "answered" as const, text: "", change: { recordId: "task-2", title: "work", receiptId: "receipt-2", made: "edit" as const, type: "task" as const } },
      { server: "Solum", tool: "plan_task", input: { title: "work" }, outcome: "answered" as const, text: "Plan", taskProposal: { runId: "run-1", recordId: "task-1", title: "work", workers: 1, state: "admitted" as const, start: "not_started" as const } },
      { server: "Solum", tool: "task_results", input: { title: "work" }, outcome: "answered" as const, text: "", taskAnswer: { runId: "run-1", recordId: "task-1", title: "work", workers: [] } },
      { server: "mcp", tool: "search", input: { q: "x" }, outcome: "answered" as const, text: "Found" },
    ];
    // Which tool it was, and what became of it. Not what it was asked, and not what it said.
    const shared = steps.map(({ server, tool, outcome }) => ({ server, tool, input: {}, outcome, text: "" }));
    const chat = a.chats.add(undefined, { message: "Make a note", reply: "Saved", modelUsed: "claude", onDevice: false, context: [], files: [], tools: steps })!.id;
    await settle(a, b);
    expect(b.chats.turns(chat)[0]!.tools).toEqual(shared);
    expect(JSON.stringify(new SyncContents(a.db).read("chat", chat))).not.toMatch(/receipt-|run-1|task-|note-1|buy milk|Found/);
    // This device keeps its own receipt.
    expect(a.chats.turns(chat)[0]!.tools![0]!.savedNote).toEqual({ recordId: "note-1", title: "buy milk", receiptId: "receipt-1" });
    // A document that comes in carrying a receipt is cut the same way.
    const doc = new SyncContents(a.db).read("chat", chat)!;
    new SyncContents(b.db).write("chat", "crafted", { ...doc, row: { ...doc.row, id: "crafted" }, turns: [{ ...doc.turns![0]!, tools: JSON.stringify(steps) }] });
    expect(b.chats.turns("crafted")[0]!.tools).toEqual(shared);
  });

  it("keeps the turn a saved-note receipt is bound to when the other version of the chat takes its place", async () => {
    const [a, b] = await two(), chat = a.say(undefined, "Start");
    installHomeConversationSchema(a.db);
    a.db.createRecord({ id: "note-saved", type: "note", title: "buy milk", body: "buy milk", provenance: "user_direct" });
    await settle(a, b);
    // Receipts are made and shown on Home, which does not sync. Here one stands in a chat that does.
    const onHome = <T>(work: () => T) => {
      const home = a.db.sqlite.prepare("UPDATE home_conversation SET conversation_id = ?, initialized = 1 WHERE singleton = 1");
      home.run(chat);
      try { return work(); } finally { home.run(null); }
    };
    a.chats.add(chat, { message: "Make a note: buy milk", reply: "Saved", modelUsed: "claude", onDevice: false, context: [], files: [],
      tools: [{ server: "Solum", tool: "save_note", input: { title: "buy milk" }, outcome: "answered", text: "", savedNote: { recordId: "note-saved", title: "buy milk", receiptId: "receipt-1" } }] });
    onHome(() => a.db.transaction(() => a.trash.registerSavedNote("note-saved", "receipt-1", chat)));
    a.say(chat, "On laptop");
    b.say(chat, "On desktop");
    await settle(a, b);
    expect(a.conflict("chat").differences).toEqual([{ field: "turns",
      mine: [{ message: "Make a note: buy milk", reply: "Saved" }, { message: "On laptop", reply: "Reply to On laptop" }],
      theirs: [{ message: "On desktop", reply: "Reply to On desktop" }] }]);
    a.keep("theirs", "chat");
    expect(a.chats.turns(chat).map(({ message }) => message)).toEqual(["Start", "Make a note: buy milk", "On desktop"]);
    expect(onHome(() => a.trash.untouched("note-saved", "receipt-1"))).toEqual({ state: "new", title: "buy milk" });
    expect(a.db.sqlite.prepare("SELECT count(*) AS n FROM chat_note_origins").get()!.n).toBe(1);
    await settle(a, b);
    expect(b.chats.turns(chat).map(({ message }) => message)).toEqual(["Start", "Make a note: buy milk", "On desktop"]);
    expect([a.status.conflictCount, b.status.conflictCount, a.all()]).toEqual([0, 0, b.all()]);
    // A turn that comes after it from the other device does not make a second copy of the kept turn.
    b.say(chat, "After");
    await settle(a, b);
    expect(a.chats.turns(chat).map(({ message }) => message)).toEqual(["Start", "Make a note: buy milk", "On desktop", "After"]);
    expect(onHome(() => a.trash.untouched("note-saved", "receipt-1"))).toEqual({ state: "new", title: "buy milk" });
    expect(a.all()).toEqual(b.all());
  });
});

it("keeps the turn that shows a change with its Undo when the other version of the chat takes its place", async () => {
  const [a, b] = await two(), chat = a.say(undefined, "Start");
  await settle(a, b);
  a.chats.add(chat, { message: "Mark work as done", reply: "Changed", modelUsed: "claude", onDevice: false, context: [], files: [],
    tools: [{ server: "Solum", tool: "change_record", input: { title: "work" }, outcome: "answered", text: "", change: { recordId: "task-2", title: "work", receiptId: "receipt-2", made: "edit", type: "task" } }] });
  a.say(chat, "On laptop"); b.say(chat, "On desktop");
  await settle(a, b); a.keep("theirs", "chat");
  expect(a.chats.turns(chat).map(({ message }) => message)).toEqual(["Start", "Mark work as done", "On desktop"]);
  expect(a.chats.turns(chat)[1]!.tools![0]!.change).toMatchObject({ receiptId: "receipt-2" });
});

describe("any order of things", () => {
  /** The same numbers for the same seed, so a failure can be looked at. */
  const random = (seed: number) => () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

  it.each([1, 2, 3, 4])("ends with the same on three devices (%i)", async (seed) => {
    const next = random(seed), pick = <T>(all: readonly T[]) => all[Math.floor(next() * all.length)]!, options = { fileBytes: 300, slackBytes: 3000 };
    const a = await device("a", options, "at-a").join(), b = device("b", options, "at-b"), c = device("c", options, "at-c"), all = [a, b, c];
    for (const one of [b, c]) { carry(a, one); await one.join(); }
    const lastSaid = new Map<string, string>();
    let count = 0;
    for (let step = 0; step < 150; step++) {
      const one = pick(all), records = one.db.listRecords().filter(({ properties }) => !properties.demo).map(({ id }) => id), id = pick(records), chats = one.chats.list().map((chat) => chat.id), chat = pick(chats), text = `${one.name}${++count}`;
      const trashed = pick(one.trash.list().items), action = pick(["note", "edit", "edit", "edit", "trash", "restore", "purge", "bookmark", "link", "chat", "say", "say", "rename", "forget", "sync", "sync", "sync", "carry", "carry", "carry", "restart", "keep"]);
      if (action === "note") one.note(text);
      if (action === "edit" && id) { one.edit(id, text); lastSaid.set(`${one.name} ${id}`, text); }
      if (action === "trash" && id) one.delete(id);
      if (action === "restore" && trashed) one.trash.restore(trashed.id, "desktop_ui");
      if (action === "purge" && trashed && next() < 0.5) one.trash.purge(trashed.id);
      if (action === "bookmark" && id) one.db.setBookmark(id, next() < 0.5);
      if (action === "link" && id && id !== pick(records)) { try { setPartOf(one.db, id, pick(records), next() < 0.7); } catch { /* It would be a circle. */ } }
      if (action === "chat") one.say(undefined, text);
      if (action === "say" && chat) one.say(chat, text);
      if (action === "rename" && chat) one.chats.update(chat, { title: text });
      if (action === "forget" && chat && next() < 0.3) one.chats.delete(chat);
      if (action === "sync") await one.sync.run();
      // Some of the files only, and in no order.
      if (action === "carry") { const other = pick(all.filter((to) => to !== one)); carry(one, other, () => next() < 0.6); }
      if (action === "restart") one.restart();
      if (action === "keep" && one.conflict()) { const { gone, differences } = one.conflict(); one.keep(gone || differences.some(({ field }) => field === "trashed") ? pick(["mine", "theirs"]) : pick(["mine", "theirs", "both"])); }
    }
    const meet = async () => { for (let round = 0; round < 4; round++) for (const one of all) { await one.sync.run(); for (const other of all) if (other !== one) carry(one, other); } };
    await meet();
    for (const one of all) expect([one.status.waiting, one.status.problem, one.status.toSend]).toEqual([[], undefined, 0]);
    for (let round = 0; round < 60 && all.some((one) => one.status.conflictCount); round++) { all.find((one) => one.status.conflictCount)!.keep(pick(["mine", "theirs"])); await meet(); }
    expect(all.map((one) => one.status.conflictCount)).toEqual([0, 0, 0]);
    expect(b.all()).toEqual(a.all());
    expect(c.all()).toEqual(a.all());
    const links = (one: Device) => one.db.sqlite.prepare("SELECT part_id, whole_id FROM record_links ORDER BY 1, 2").all();
    expect([links(b), links(c)]).toEqual([links(a), links(a)]);
    for (const one of all) expect(one.db.sqlite.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  }, 60_000);
});

it("disabled product never sends private canonical turns, applies remote deletion, or reactivates restored consent", async () => {
  const [a,b] = await two();
  const canonical=a.say(undefined,"shared synthetic seed");
  await settle(a,b);
  await a.sync.close();
  // Simulate restoring a workspace whose previously valid sync setting said on.
  a.db.setSetting(GENERATION_KEY,"restored-test-generation");
  a.sync=new FolderSync(a.db,{filesystem:LOCAL,disabled:true});
  expect(a.status).toMatchObject({unavailable:true,on:false,running:false,conflicts:[]});
  expect(a.db.getSetting<{on:boolean}>("sync.folder")?.on).toBe(false);
  a.chats.add(canonical,{message:"PRIVATE SYNTHETIC TURN",reply:"PRIVATE SYNTHETIC REPLY",modelUsed:"solum-local",onDevice:true,context:[],files:[]});
  expect(a.db.sqlite.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND name LIKE 'sync_%'").get()?.n).toBe(0);
  b.chats.remove(canonical);
  await b.sync.run();
  const before=bytesOf(a.folder), turns=a.chats.turns(canonical);
  await a.sync.run();
  expect(bytesOf(a.folder)).toEqual(before);
  expect(a.chats.turns(canonical)).toEqual(turns);
  expect(a.chats.turns(canonical).at(-1)?.message).toBe("PRIVATE SYNTHETIC TURN");
  expect(b.chats.get(canonical)).toBeNull();
  await expect(a.sync.start({dir:a.folder,passphrase:PASSPHRASE,name:"laptop",kinds:["record"],seen:""})).rejects.toThrow("not available");
  await expect(a.sync.stop({remove:true})).rejects.toThrow("not available");
  await expect(a.sync.forget(b.id)).rejects.toThrow("not available");
  expect(()=>a.sync.resolve(1,"theirs","fake")).toThrow("not available");
  expect(bytesOf(a.folder)).toEqual(before);
});

describe("the yes", () => {
  const yes = (one: Device) => one.db.getSetting<{ yes?: object }>("sync.folder")?.yes;
  /** Everything that is in the folder now, opened with its key. */
  const opened = async (one: Device) => {
    const folder = new SyncFolder(one.folder), key = made[0]!.key, said: string[] = [];
    for (const id of (await folder.devices()).ids) for (const number of (await folder.list(id)).numbers) said.push(JSON.stringify(await folder.read(key, id, number)));
    return said.join("\n");
  };

  it("needs a look first, writes nothing for it, and says what would go and what would stay", async () => {
    const a = device("laptop", { rules: () => ({ ...DEFAULT_EXCLUSION_RULES, excludeApps: ["Bank"] }) }), before = filesIn(root);
    a.note("one"); a.note("two", "x", { type: "task" }); a.note("bin"); a.delete("bin");
    a.note("bank", "balance", { properties: { appName: "Bank" } }); a.note("code", "Your verification code is here"); a.note("key", "password: hunter2hunter2");
    a.db.createRecord({ id: "screen", type: "capture", title: "Screen", provenance: "tool_output" });
    const chat = a.say(undefined, "Shared"), home = a.say(undefined, "On Home");
    a.chats.add(chat, { message: "PRIVATE", reply: "x", modelUsed: "solum-local", onDevice: true, context: [], files: [] });
    a.db.sqlite.prepare("UPDATE home_conversation SET conversation_id = ?, draft = 'a draft'").run(home);
    const all = await a.sync.look({ dir: a.folder, kinds: ["chat", "record"] });
    expect(all).toMatchObject({ dir: a.folder, there: "new", kinds: ["record", "chat"], devices: 0, goes: { records: { note: 2, task: 1 }, trashed: 1, chats: 1, messages: 1 }, stays: { captures: 1, files: 0, home: 1, privateMessages: 1, drafts: 1, excluded: 2, secret: 1 } });
    expect((await a.sync.look({ dir: a.folder, kinds: ["record"] })).goes).toMatchObject({ chats: 0, messages: 0 });
    expect([a.db.getSetting("sync.folder"), filesIn(root).filter((path) => !path.includes("solum.db"))]).toEqual([null, before.filter((path) => !path.includes("solum.db"))]);
    // The look for other kinds, or one from before this start, is no yes to these.
    const start = { dir: all.dir, passphrase: PASSPHRASE, name: "" };
    await expect(a.sync.start({ ...start, kinds: ["record"], seen: all.seen })).rejects.toThrow("Stale choice");
    await expect(a.sync.start({ ...start, kinds: ["record", "chat"], seen: "" })).rejects.toThrow("Stale choice");
    for (const kinds of [[], ["memory"], ["record", "settings"]] as unknown as SyncKind[][]) await expect(a.sync.look({ dir: a.folder, kinds })).rejects.toThrow("Nothing else can be synced yet");
    a.restart();
    await expect(a.sync.start({ ...start, kinds: ["record", "chat"], seen: all.seen })).rejects.toThrow("Stale choice");
    expect(readdirSync(a.folder)).toEqual([]);
  });

  it("is for one place: not for another folder behind the same name", async () => {
    const [a, b] = await two(), real = a.folder;
    a.note("one");
    renameSync(real, real + "-old"); cpSync(real + "-old", join(root, "other"), { recursive: true }); symlinkSync(join(root, "other"), real);
    const before = filesIn(join(root, "other"));
    await a.sync.run();
    expect([a.status.problem?.error, filesIn(join(root, "other"))]).toEqual([expect.stringContaining("leads to another place"), before]);
    rmSync(real); renameSync(real + "-old", real);
    await settle(a, b);
    expect([a.status.problem, b.body("one")]).toEqual([undefined, "one"]);
  });

  it("lets only the chosen kinds go and come, and the rest once that is chosen too", async () => {
    const a = await device("laptop").join(PASSPHRASE, ["record"]), b = await device("desktop").join();
    a.note("one"); const mine = a.say(undefined, "Mine only"), theirs = b.say(undefined, "Theirs");
    await settle(a, b);
    expect([b.body("one"), b.chats.get(mine), a.chats.get(theirs), a.status.toSend, a.status.kinds]).toEqual(["one", null, null, 0, ["record"]]);
    expect(await opened(a)).not.toContain("Mine only");
    // A deleted chat that never went leaves no trace of its end either.
    const gone = a.say(undefined, "Gone"); await a.sync.run(); a.chats.delete(gone); await a.sync.run();
    expect(await opened(a)).not.toContain(gone);
    await expect(a.sync.change({ kinds: ["record", "chat"] })).rejects.toThrow("Stale choice");
    await expect(a.sync.look({ dir: a.folder, kinds: ["chat"] })).rejects.toThrow("already on");
    const look = await a.sync.look({ kinds: ["record", "chat"] });
    expect(look).toMatchObject({ there: "on", dir: a.folder, goes: { chats: 1 } });
    await a.sync.change(look); await settle(a, b);
    expect([b.chats.get(mine)?.title, a.chats.get(theirs)?.title, a.all()]).toEqual(["Mine only", "Theirs", b.all()]);
    // It was for that change, and is used up.
    await a.sync.change({ kinds: ["chat"] });
    await expect(a.sync.change(look)).rejects.toThrow("Stale choice");
  });

  it("can be made narrower at once, and what this device had written of the rest leaves its files", async () => {
    const [a, b] = await two(), chat = a.say(undefined, "Shared before");
    a.note("one"); await settle(a, b);
    expect(await opened(a)).toContain("Shared before");
    await a.sync.change({ kinds: ["record"] });
    a.say(chat, "After"); a.edit("one", "still goes");
    await settle(a, b);
    expect([b.body("one"), b.chats.turns(chat).length, a.chats.turns(chat).length]).toEqual(["still goes", 1, 2]);
    expect(await opened(a)).not.toMatch(/Shared before|After/);
    await a.sync.change(await a.sync.look({ kinds: ["record", "chat"] })); await settle(a, b);
    expect([b.chats.turns(chat).length, a.all()]).toEqual([2, b.all()]);
  });

  it.each(["stop", "narrower"] as const)("taken back while a file is being written keeps that file out (%s)", async (how) => {
    const [a, b] = await two();
    a.say(undefined, "Not any more");
    const write = SyncFolder.prototype.write, before = filesIn(a.folder);
    let done: Promise<void> | undefined;
    vi.spyOn(SyncFolder.prototype, "write").mockImplementationOnce(function (this: SyncFolder, device, number, file, may) {
      let asked = 0;
      // Between the first question and the moment when the file gets its name.
      return write.call(this, device, number, file, () => { if (++asked === 2) done = how === "stop" ? a.sync.stop({ remove: false }) : a.sync.change({ kinds: ["record"] }); may!(); });
    });
    await a.sync.run(); await done;
    expect([filesIn(a.folder), a.status.on, a.status.files, a.chats.list().length]).toEqual([before, how !== "stop", 0, 1]);
    await a.sync.run(); await settle(b);
    expect([filesIn(a.folder), b.chats.list().length]).toEqual([before, 0]);
  });

  it("does not come back by itself: not in a copy of the workspace, not from a setting that says on", async () => {
    const [a] = await two();
    a.note("one"); await a.sync.run();
    a.db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    // The same path, the same content and the same key file, as on another computer.
    a.restart(() => { const dir = join(root, "laptop"); cpSync(dir, dir + "-copy", { recursive: true }); renameSync(dir, dir + "-was"); renameSync(dir + "-copy", dir); });
    const before = filesIn(a.folder);
    a.note("two"); await a.sync.run();
    expect([a.status.on, a.status.stopped, yes(a), filesIn(a.folder)]).toEqual([false, "moved", undefined, before]);
    await a.join(); await a.sync.stop({ remove: false });
    for (const wrong of [{ on: true }, { on: true, yes: { kinds: ["record"] } }]) {
      a.db.setSetting("sync.folder", { ...a.db.getSetting<object>("sync.folder"), ...wrong });
      const now = filesIn(a.folder);
      a.note(`late ${JSON.stringify(wrong).length}`); await a.sync.run();
      expect([a.status.on, filesIn(a.folder)]).toEqual([false, now]);
    }
  });

  it("says what is left in the folder, and takes it away only when asked", async () => {
    const [a] = await two();
    a.note("one"); await a.sync.run();
    const before = filesIn(a.folder);
    await a.sync.stop({ remove: false });
    expect([a.status, filesIn(a.folder)]).toEqual([expect.objectContaining({ on: false, kinds: [], files: 1, filesThere: true, bytes: expect.any(Number) as number }), before]);
    await a.sync.stop({ remove: true });
    expect([a.status.files, a.status.filesThere, a.files(), a.body("one")]).toEqual([0, false, [], "one"]);
  });

  it("finds a secret and an excluded word at the start of a later line of a field as well", async () => {
    const a = await device("laptop", { rules: () => ({ excludeApps: [], excludeNotifications: { apps: [], keywords: ["OTP"] } }) }).join(), b = await device("desktop").join();
    a.note("plain", "nothing", { properties: { remark: "first\nsecond" } }); a.note("key", "nothing", { properties: { remark: "The door\npassword: hunter22xx" } }); a.note("word", "nothing", { properties: { remark: "The bird\nOTP is Owl" } });
    await settle(a, b);
    expect([a.status.held, b.db.listRecords().map(({ id }) => id)]).toEqual([{ excluded: 1, secret: 1 }, ["plain"]]);
    expect(await opened(a)).not.toMatch(/hunter22xx|Owl/);
  });

  it("holds back what looks like a secret or is excluded, until it is not any more", async () => {
    let words: string[] = [];
    const a = await device("laptop", { rules: () => ({ excludeApps: ["Bank"], excludeNotifications: { apps: [], keywords: words } }) }).join(), b = await device("desktop").join();
    a.note("key", "api_key = sk-proj-abcdefghijklmnopqrstuvwxyz0123456789"); a.note("bank", "balance", { properties: { appName: "Bank" } }); a.note("ordinary");
    const chat = a.say(undefined, "my password: hunter2hunter2");
    words = ["codename"]; a.note("word", "the Codename is Owl");
    await settle(a, b);
    expect([a.status.held, a.status.toSend, b.db.listRecords().map(({ id }) => id), b.chats.get(chat)]).toEqual([{ excluded: 2, secret: 2 }, 0, ["ordinary"], null]);
    expect(await opened(a)).not.toMatch(/sk-proj|balance|hunter2|Codename|Title (key|bank|word)/);
    a.edit("key", "it is in the keychain"); words = [];
    // Deleted before it ever went: nobody else hears of it.
    a.delete("bank"); a.purge();
    await settle(a, b);
    expect([a.status.held, b.body("key"), b.body("word")]).toEqual([{ excluded: 0, secret: 1 }, "it is in the keychain", "the Codename is Owl"]);
    expect(await opened(a)).not.toContain('"bank"');
  });

  it("never touches the conversation on Home, whoever deletes or changes a chat with its id", async () => {
    const [a, b] = await two(), chat = a.say(undefined, "Once an ordinary chat");
    await settle(a, b);
    a.db.sqlite.prepare("UPDATE home_conversation SET conversation_id = ?").run(chat);
    a.say(chat, "HOME ONLY"); b.say(chat, "From there"); await settle(a, b);
    b.chats.delete(chat); await settle(a, b);
    expect(a.chats.turns(chat).map(({ message }) => message)).toEqual(["Once an ordinary chat", "HOME ONLY"]);
    expect([await opened(a), a.status.conflictCount]).toEqual([expect.not.stringContaining("HOME ONLY"), 0]);
  });

  it("does nothing while Solum is incognito, and nothing for a workspace of a team", async () => {
    const [a] = await two();
    a.note("one"); beginIncognito(a.db, true);
    await a.sync.run();
    expect([a.files(), a.status.toSend]).toEqual([[], 1]);
    await a.sync.stop({ remove: false });
    await expect(a.join()).rejects.toThrow("incognito");
    endIncognito(a.db);
    a.db.sqlite.exec("CREATE TABLE team_people (id TEXT); INSERT INTO team_people VALUES ('p')");
    await expect(a.join()).rejects.toThrow("A team shares this workspace");
  });
});
