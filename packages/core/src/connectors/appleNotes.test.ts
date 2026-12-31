import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Script } from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { beginIncognito } from "../incognito/session.js";
import { MemoryForestAdapter } from "../memory/memoryForest.js";
import { textOf } from "../texts.js";
import { APPLE_NOTES_LIMITS, AppleNotes, appleNoteText, type AppleNotesOptions } from "./appleNotes.js";
import { APPLE_NOTES_SCRIPT } from "./appleNotesScript.js";
import { fakeOsascript, type FakeNotes } from "./appleNotes.testProgram.js";

const never = new AbortController().signal;
const TITLE = "회의 “가” '나' \"다\"".normalize("NFD"), WORK = "업무".normalize("NFD");
const world = (): FakeNotes => ({
  accounts: [
    { name: "iCloud", folders: [
      { id: "x-coredata://A/ICFolder/p1", name: WORK, folders: [{ id: "x-coredata://A/ICFolder/p2", name: "2026", notes: [{ id: "x-coredata://A/ICNote/p20", name: "Inside", body: "<div>Inside</div>" }] }], notes: [
        { id: "x-coredata://A/ICNote/p10", name: TITLE, modified: "2026-12-20T09:00:00Z", attachments: ["사진.png".normalize("NFD"), null],
          body: `<div><h1>${TITLE}</h1></div>\n<div>First <b>bold</b> line</div>\n<div>Second *line* $(rm) \`x\`</div>\n<div><br></div>\n<div>Next <img src="data:image/png;base64,AAAA"/></div>\n<ul>\n<li>one</li>\n<ul>\n<li>below</li>\n</ul>\n<li>two</li>\n</ul>\n<div><object><table><tbody><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d|e</td></tr></tbody></table></object></div>` },
        { id: "x-coredata://A/ICNote/p11", name: "Bank", locked: true, modified: "2026-12-21T09:00:00Z", body: "SECRET" },
        { id: "x-coredata://A/ICNote/p12", name: "Shopping", modified: "2026-12-19T09:00:00Z", body: "<div>Shopping</div><div>우유</div>" },
      ] },
      { id: "x-coredata://A/ICFolder/p3", name: "Private", notes: [{ id: "x-coredata://A/ICNote/p30", name: "Diary", body: "<div>Diary</div>" }] },
    ] },
    { name: "On My Mac", folders: [{ id: "x-coredata://B/ICFolder/p1", name: "Notes" }] },
  ],
});
const [FOLDER, NOTE, LOCKED, SHOPPING, DIARY] = ["ICFolder/p1", "ICNote/p10", "ICNote/p11", "ICNote/p12", "ICNote/p30"].map((id) => `x-coredata://A/${id}`) as [string, string, string, string, string];

let dir: string, db: OneDb, fake: ReturnType<typeof fakeOsascript>, notes: AppleNotes;
const make = (options: AppleNotesOptions = {}) => new AppleNotes(db, { platform: "darwin", program: fake.program, now: () => new Date("2026-12-30T10:00:00Z"), ...options });
const target = () => ({ db, memory: new MemoryForestAdapter(join(dir, "memory")), instance: "" });
const asked = () => readFileSync(fake.log, "utf8").split("\n").filter(Boolean);
const keyOf = async (work: Promise<unknown>) => textOf(await work.then(() => undefined, (error: unknown) => error))?.key;
const connect = async () => { await notes.folders(never); await notes.choose([FOLDER]); };
const copy = async (ids: string[], conflicts: "skip" | "copy" = "skip") => {
  const seen = await notes.preview(target(), ids, conflicts, never);
  return { seen, ...await notes.copy(target(), ids, conflicts, seen.preview.receipt, never) };
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-apple-notes-"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  fake = fakeOsascript(dir, world());
  notes = make();
});
afterEach(async () => { await notes.stop(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

/** What Node gives to every program on Windows, whatever it is told. */
const ALWAYS = process.platform === "win32" ? ["HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "SYSTEMDRIVE", "SYSTEMROOT", "TEMP", "USERDOMAIN", "USERNAME", "USERPROFILE", "WINDIR"] : [];
describe("the script", () => {
  it("is valid JavaScript, always the same, and has no word that changes something", () => {
    expect(() => new Script(APPLE_NOTES_SCRIPT)).not.toThrow();
    // The words of Automation that make, change or run something. The made-up Notes below knows none of them either.
    expect(APPLE_NOTES_SCRIPT).not.toMatch(/\$\{|\.(?:make|delete|move|duplicate|show|activate|launch|quit|save|doShellScript|includeStandardAdditions)\b|\.(?:body|name|plaintext)\s*=[^=]|sqlite|System Events/);
  });

  it("gets what the user wrote over stdin, and nothing of solumd's environment", async () => {
    process.env.SOLUM_TEST_SECRET = "x";
    try { await connect(); } finally { delete process.env.SOLUM_TEST_SECRET; }
    const query = "\"); $.exit(1); //' 우유\n";
    expect(await notes.search(query, never)).toMatchObject({ notes: [], all: 2 });
    for (const run of asked().filter((line) => line.startsWith("run "))) expect(run.split(" ")[2]!.split(",").filter((name) => !["HOME", "USER", "LOGNAME", "PATH", "TMPDIR", ...ALWAYS].includes(name))).toEqual([]);
  });
});

describe("the connection", () => {
  it("asks Notes nothing before the user does, and says what it knows", async () => {
    expect(notes.status()).toEqual({ supported: true, state: "not-asked", chosen: [], running: false });
    expect(asked()).toEqual([]);
    const all = await notes.folders(never);
    expect(all.map(({ name, account, within }) => [account, ...within, name].join("/"))).toEqual(["iCloud/업무", "iCloud/업무/2026", "iCloud/Private", "On My Mac/Notes"]);
    // Only names of folders until the user has chosen.
    expect(asked().filter((line) => line.startsWith("note"))).toEqual([]);
    expect(notes.status()).toMatchObject({ state: "allowed", at: "2026-12-30T10:00:00.000Z", chosen: [] });
    const before = asked().length;
    expect(await notes.choose([FOLDER])).toMatchObject({ chosen: [{ id: FOLDER, name: "업무", account: "iCloud", within: [] }] });
    // It is there after a start, and that asks nothing either.
    expect(make().status()).toMatchObject({ state: "allowed", chosen: [{ id: FOLDER }] });
    expect(asked()).toHaveLength(before);
  });

  it("is only for a Mac, and takes only folders that were shown", async () => {
    notes = make({ platform: "linux" });
    expect(notes.status()).toEqual({ supported: false, state: "not-asked", chosen: [], running: false });
    expect(await keyOf(notes.folders(never))).toBe("Apple Notes can only be read on a Mac.");
    expect(asked()).toEqual([]);
    notes = make();
    expect(await keyOf(notes.choose([FOLDER]))).toBe("Look at the folders of Apple Notes again before you choose.");
    await notes.folders(never);
    expect(await keyOf(notes.choose([FOLDER, "x-coredata://A/ICFolder/p99"]))).toBe("Look at the folders of Apple Notes again before you choose.");
    expect(await keyOf(notes.search("", never))).toBe("Choose a folder of Apple Notes first.");
    expect(await keyOf(notes.preview(target(), [NOTE], "skip", never))).toBe("Choose a folder of Apple Notes first.");
  });

  it("tells a refusal, a silence and anything else apart, and works again afterwards", async () => {
    const refused = "macOS does not let Solum use Apple Notes. Open System Settings, Privacy & Security, Automation, allow Notes for Solum, and try again.", silent = "Apple Notes did not answer. Open it, see whether it or macOS waits for you, and try again.";
    for (const [answer, key, state] of [
      [{ error: -1743 }, refused, "refused"], [{ dies: "execution error: Error: Error: Not authorized to send Apple events to Notes. (-1743)" }, refused, "refused"],
      [{ error: -600 }, silent, "no-answer"], [{ error: -1712 }, silent, "no-answer"], [{ error: -10000 }, "Apple Notes answered with the error {code}.", "unknown"], [{ dies: "Killed" }, "Apple Notes could not be read. Try again.", "unknown"],
    ] as const) {
      fake.set({ ...world(), ...answer });
      expect([await keyOf(notes.folders(never)), notes.status().state]).toEqual([key, state]);
    }
    fake.set(world());
    await connect();
    // The choice stays through a failure, because the user did not take it back.
    fake.set({ ...world(), error: -1743 });
    expect(await keyOf(notes.search("", never))).toBe(refused);
    expect(notes.status()).toMatchObject({ state: "refused", chosen: [{ id: FOLDER }] });
    notes = make({ program: join(dir, "nothing here") });
    expect(await keyOf(notes.search("", never))).toBe("Apple Notes could not be read. Try again.");
  });

  it("gives up after a time and after too much, and leaves no program behind", async () => {
    await connect();
    fake.set({ ...world(), hangs: true });
    notes = make({ waitMs: { ask: 400, read: 400 } });
    expect(await keyOf(notes.search("", never))).toBe("Apple Notes did not answer. Open it, see whether it or macOS waits for you, and try again.");
    expect(notes.status()).toMatchObject({ state: "no-answer", running: false });
    const pid = Number(asked().at(-1)!.split(" ")[1]);
    expect(() => process.kill(pid, 0)).toThrow();
    fake.set({ ...world(), floods: 3_000_000 });
    notes = make({ maxBytes: 1_000_000 });
    expect(await keyOf(notes.search("", never))).toBe("Apple Notes sent more than Solum takes at once. Choose fewer notes or folders.");
  });

  it("stops, takes one question at a time, and forgets everything when it is disconnected", async () => {
    await connect();
    fake.set({ ...world(), hangs: true });
    const waits = keyOf(notes.search("", never)), before = asked().length;
    await expect.poll(() => asked().length).toBeGreaterThan(before);
    expect(notes.status().running).toBe(true);
    expect(await keyOf(notes.folders(never))).toBe("Solum is still waiting for Apple Notes. Wait for it, or stop it first.");
    await notes.stop();
    expect([await waits, notes.status()]).toMatchObject(["Reading Apple Notes was stopped.", { state: "allowed", running: false }]);
    // The window was closed.
    const gone = new AbortController(), left = keyOf(notes.search("", gone.signal));
    gone.abort();
    expect(await left).toBe("Reading Apple Notes was stopped.");
    const last = keyOf(notes.search("", never));
    expect(await notes.disconnect()).toEqual({ supported: true, state: "not-asked", chosen: [], running: false });
    expect(await last).toBe("Reading Apple Notes was stopped.");
    expect(db.getSetting("appleNotes.choice")).toBeNull();
    expect(await keyOf(notes.search("", never))).toBe("Choose a folder of Apple Notes first.");
  });
});

describe("what is read", () => {
  beforeEach(connect);

  it("is only in the chosen folders, newest first, without a word of a locked note", async () => {
    const all = await notes.search("", never);
    expect(all).toEqual({ all: 2, locked: 1, missing: 0, more: false, unread: 0, notes: [
      { id: NOTE, title: TITLE.normalize("NFC"), folder: "업무", modifiedAt: "2026-12-20T09:00:00.000Z" }, { id: SHOPPING, title: "Shopping", folder: "업무", modifiedAt: "2026-12-19T09:00:00.000Z" },
    ] });
    // Composed or not, in the title or in the text.
    expect((await notes.search("회의", never)).notes.map(({ id }) => id)).toEqual([NOTE]);
    expect((await notes.search("우유".normalize("NFD"), never)).notes.map(({ id }) => id)).toEqual([SHOPPING]);
    for (const query of ["Diary", "Bank", "SECRET", "Inside"]) expect((await notes.search(query, never)).notes).toEqual([]);
    const { seen, made } = await copy([NOTE, LOCKED, DIARY, "x-coredata://A/ICNote/p99"]);
    expect(seen.left).toEqual([{ id: LOCKED, reason: "locked" }, { id: DIARY, reason: "gone" }, { id: "x-coredata://A/ICNote/p99", reason: "gone" }]);
    expect(made).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toMatch(/SECRET|Bank/);
  });

  it("says when a folder is gone, and what it did not get to", async () => {
    const next = world(), many = Array.from({ length: APPLE_NOTES_LIMITS.texts + 5 }, (_, i) => ({ id: `n${i}`, name: `Note ${i}`, body: "<div>needle</div>" }));
    next.accounts[0]!.folders[0]!.notes = many;
    fake.set(next);
    const found = await notes.search("needle", never);
    expect([found.notes.length, found.more]).toEqual([APPLE_NOTES_LIMITS.found, true]);
    expect(await notes.search("nowhere", never)).toMatchObject({ notes: [], unread: 5, more: false });
    next.accounts[0]!.folders.shift();
    fake.set(next);
    expect(await notes.search("", never)).toMatchObject({ notes: [], missing: 1 });
  });
});

describe("a copy into Solum", () => {
  beforeEach(connect);
  const list = () => db.listRecords({ type: "note" }).filter(({ properties }) => properties.apple_notes_id);

  it("opens one note as text for somebody who only reads it, and none that is locked, gone or in another folder", async () => {
    await connect();
    expect(await notes.open(SHOPPING, never)).toMatchObject({ title: expect.any(String), text: expect.any(String) });
    expect([await notes.open(LOCKED, never), await notes.open(DIARY, never)]).toEqual([undefined, undefined]);
    expect(db.countRecords()).toBe(0);
  });

  it("shows first what comes, and then makes a note as text from elsewhere", async () => {
    const { seen, created, made } = await copy([NOTE]);
    expect(seen.notes).toMatchObject([{ id: NOTE, folder: "업무", attachments: ["사진.png", ""], source: seen.preview.notes[0]!.source }]);
    expect(created).toBe(1);
    const record = db.getRecord(made[0]!)!;
    expect(record).toMatchObject({ type: "note", title: TITLE.normalize("NFC"), provenance: "file", attachments: [], properties: {
      apple_notes_id: NOTE, apple_notes_folder: "업무", apple_notes_modified: "2026-12-20T09:00:00.000Z", attachments_not_copied: ["사진.png", ""],
    } });
    expect(record.body).toBe(["First **bold** line", "Second \\*line\\* $(rm) \\`x\\`", "", "Next", "", "- one", "  - below", "- two", "", "| a | b |", "| --- | --- |", "| c | d\\|e |"].join("\n"));
    // Notes got no word that would change it.
    expect(asked().filter((line) => !/^run |^(?:accounts|account\.name|folders?|folder\.(?:id|name)|notes?\.(?:id|name|passwordProtected|modificationDate|creationDate|body|plaintext)|attachments\.name)$/.test(line))).toEqual([]);
  });

  it("makes no second one, brings what changed there, and never writes over what the user wrote here", async () => {
    const { made: [id] } = await copy([SHOPPING]);
    expect((await copy([SHOPPING])).seen.preview.counts).toMatchObject({ duplicate: 1, create: 0 });
    const next = world(), there = next.accounts[0]!.folders[0]!.notes![2]!;
    Object.assign(there, { body: "<div>Shopping</div><div>bread</div>", modified: "2026-12-22T09:00:00Z" });
    fake.set(next);
    const update = await copy([SHOPPING]);
    expect([update.updated, update.made, db.getRecord(id!)!.body]).toEqual([1, [], "bread"]);
    db.editRecord(id!, { body: "mine" }, "desktop_ui");
    Object.assign(there, { body: "<div>Shopping</div><div>butter</div>", modified: "2026-12-23T09:00:00Z" });
    fake.set(next);
    const clash = await copy([SHOPPING]);
    expect(clash.seen.preview.notes).toMatchObject([{ action: "conflict", because: "edited", fields: ["body"] }]);
    expect([db.getRecord(id!)!.body, list().length]).toEqual(["mine", 1]);
    // Renamed and moved, it is still the same note.
    next.accounts[0]!.folders[0]!.notes!.pop();
    next.accounts[0]!.folders[1]!.notes!.push({ ...there, name: "Groceries", body: "<div>Groceries</div><div>butter</div>" });
    fake.set(next);
    await notes.folders(never);
    await notes.choose(["x-coredata://A/ICFolder/p3"]);
    expect((await copy([SHOPPING])).seen.preview.notes).toMatchObject([{ action: "conflict", because: "edited" }]);
    expect(list()).toHaveLength(1);
  });

  it("goes back over the trash, and does not come again by itself from there", async () => {
    const { made: [id] } = await copy([SHOPPING]), trash = new RecordTrash(db);
    trash.put(id!, "desktop_ui");
    expect((await copy([SHOPPING])).seen.preview.notes).toMatchObject([{ action: "conflict", because: "trash" }]);
    expect(list()).toEqual([]);
    trash.restore(trash.list({}).items[0]!.id, "desktop_ui");
    expect((await copy([SHOPPING])).seen.preview.counts).toMatchObject({ duplicate: 1 });
  });

  it("does what was shown or nothing, also when the note, the choice or incognito came in between", async () => {
    const { preview } = await notes.preview(target(), [SHOPPING], "skip", never), next = world();
    next.accounts[0]!.folders[0]!.notes![2]!.body = "<div>Shopping</div><div>other</div>";
    fake.set(next);
    await expect(notes.copy(target(), [SHOPPING], "skip", preview.receipt, never)).rejects.toThrow("have changed since the preview");
    fake.set(world());
    beginIncognito(db, true);
    await expect(notes.copy(target(), [SHOPPING], "skip", preview.receipt, never)).rejects.toThrow("incognito");
    await notes.disconnect();
    expect(await keyOf(notes.copy(target(), [SHOPPING], "skip", preview.receipt, never))).toBe("Choose a folder of Apple Notes first.");
    expect(list()).toEqual([]);
  });

  it("leaves out one that is too long, by its name", async () => {
    const next = world();
    next.accounts[0]!.folders[0]!.notes![2]!.body = `<div>${"x".repeat(APPLE_NOTES_LIMITS.noteChars)}</div>`;
    fake.set(next);
    expect((await copy([SHOPPING])).seen).toMatchObject({ notes: [], left: [{ id: SHOPPING, title: "Shopping", reason: "long" }] });
    expect(await keyOf(notes.preview(target(), [], "skip", never))).toBe("Choose between 1 and {count} notes.");
  });
});

it("turns the lines of Notes into paragraphs, and drops the first one only when it is the title", () => {
  expect(appleNoteText("<div><b><span style=\"font-size: 24px\">Plan</span></b></div>\n<div>a</div>\n<div>b <i>c</i></div>\n<div><br></div>\n<div><br></div>\n<div># d</div>", "Plan")).toBe("a\nb *c*\n\n\n\\# d");
  expect(appleNoteText("<div>A long first line that Notes cuts</div><div>b</div>", "A long first")).toBe("A long first line that Notes cuts\nb");
  expect(appleNoteText("<ol><li>One</li></ol>", "One")).toBe("1. One");
  expect(appleNoteText("<div><tt>x = 1</tt></div><div><a href=\"https://example.com/a\">link</a></div>", "")).toBe("`x = 1`\n[link](https://example.com/a)");
  expect(appleNoteText("", "")).toBe("");
});

it("writes only plain characters, whatever is in a note", async () => {
  await connect();
  const { spawnSync } = await import("node:child_process");
  const { stdout } = spawnSync(fake.program, ["-l", "JavaScript", "-e", APPLE_NOTES_SCRIPT], { input: JSON.stringify({ what: "folders", most: 9 }) });
  expect(stdout.toString("latin1")).toMatch(/^[\x20-\x7e]+\n$/);
  expect(JSON.parse(stdout.toString()).answer.folders[0].name).toBe(WORK);
});
