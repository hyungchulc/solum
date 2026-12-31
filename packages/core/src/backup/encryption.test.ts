import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { createCipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { AUDIO, Recordings } from "../meetings/recordings.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { updateSettings } from "../settings/settings.js";
import { textOf } from "../texts.js";
import { collect, decrypt, encrypt, lockTo, newIdentity, recipientOf, unlockWithIdentity, unlockWithPassphrase } from "./age.js";
import { BackupError, createBackup, hashFile, listBackups, openBackup, removeOldBackups, verifyBackup, type BackupManifest } from "./backup.js";
import { encryptBackups, ENCRYPTION_KEY, encryptionId, openKey, stopEncryptingBackups } from "./encryption.js";
import { applyRestore, cancelRestore, clearBackupLeftovers, prepareRestore, restoreStatus } from "./restore.js";

// Every try with a passphrase takes most of a second of work, on purpose, and more when other tests run too.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

/** With Hangul, which can be typed in two ways, and a mark that is in everything that must not be readable. */
const WORDS = "정확한 말 battery staple", SECRET = "CANARY-비밀";
let base: string, workspace: string, folder: string, db: OneDb;
/** Making one takes a second of work, on purpose. */
let stored: unknown;

const files = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : []).flatMap((entry) => (entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]));
/** What in a folder, by name or content, tells anything of the workspace. Its marks are long enough that encrypted bytes never have one by chance. */
const readable = (dir: string) => files(dir).filter((path) => {
  let bytes: Buffer;
  try { bytes = readFileSync(path); } catch { return false; }
  return [SECRET, "SQLite format 3", "solum.db", "uploads", "recordings", "memory-forest", "WAVEfmt ", WORDS].some((mark) => path.slice(dir.length).includes(mark) || bytes.includes(mark));
});
/** Of the database, on their way into an encrypted backup. */
const copies = () => readdirSync(workspace).filter((name) => name.startsWith(".backup-copy"));
const page = (path: string, text: string) => { mkdirSync(join(workspace, path, ".."), { recursive: true }); writeFileSync(join(workspace, path), text); };
const note = (id: string) => db.createRecord({ id, type: "note", title: `${id} ${SECRET}`, provenance: "user_direct" });
const attach = (recordId: string, text: string) => db.addAttachment({ name: `${SECRET}.txt`, bytes: Buffer.from(text), recordId }).relativePath;
const restart = async () => { db.close(); const result = await applyRestore(workspace); db = new OneDb({ workspaceDir: workspace }); return result; };
const failure = (work: Promise<unknown>) => work.then(() => { throw new Error("It went well."); }, (error: Error) => error);
/** The sum as somebody would make it who does not look at the key. */
const summed = (value: Record<string, unknown>) => ({ ...value, sum: createHash("sha256").update(JSON.stringify([value.recipient, value.locked])).digest("hex") });
const on = () => db.setSetting(ENCRYPTION_KEY, stored);

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "solum-key-")), temporary = new OneDb({ workspaceDir: dir });
  await encryptBackups(temporary, WORDS, null);
  stored = temporary.getSetting(ENCRYPTION_KEY);
  temporary.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "solum-locked-"));
  workspace = join(base, "workspace");
  folder = join(base, "backups");
  mkdirSync(folder);
  db = new OneDb({ workspaceDir: workspace });
});
afterEach(() => {
  try { db.close(); } catch { /* Closed by the test. */ }
  rmSync(base, { recursive: true, force: true });
});

describe("the passphrase", () => {
  it("is kept nowhere, and only what was seen is changed", async () => {
    for (const [words, why] of [["too short", /at least 12/], ["eleven byte", /at least 12/], ["two lines\nof words", /line breaks/]] as const) await expect(encryptBackups(db, words, null)).rejects.toThrow(why);
    expect(encryptionId(db)).toBeNull();
    const id = await encryptBackups(db, WORDS, null);
    expect(id).toBe(encryptionId(db));
    // Another window that still shows that nothing is set, or that was set meanwhile.
    await expect(encryptBackups(db, "another passphrase", null)).rejects.toThrow(/has changed/);
    const two = await Promise.allSettled([encryptBackups(db, "the first of two", id), encryptBackups(db, "the second of two", id)]);
    expect(two.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(() => stopEncryptingBackups(db, id)).toThrow(/has changed/);
    stopEncryptingBackups(db, encryptionId(db)!);
    expect([encryptionId(db), db.getSetting(ENCRYPTION_KEY)]).toEqual([null, { on: false }]);
    db.close();
    for (const path of files(workspace)) for (const words of [WORDS, WORDS.normalize("NFD"), "of two", "AGE-SECRET-KEY"]) expect(readFileSync(path).includes(words), path).toBe(false);
  });
});

describe("an encrypted backup", () => {
  /** Everything that a workspace can have. */
  function fill() {
    note("then");
    const path = attach("then", `file ${SECRET}`);
    page(`memory-forest/${SECRET}.md`, `page ${SECRET}`);
    const recordings = new Recordings(db), { lease } = recordings.start(SECRET);
    recordings.add(lease, 0, new Uint8Array(4 * AUDIO.bytesPerSecond).fill(7));
    updateSettings(db, { appearance: { theme: "dark" } });
    db.setSetting("memory.connectedDirs", { "llm-wiki": `/elsewhere/${SECRET}` });
    return path;
  }

  it("shows nothing of the workspace at any moment, and leaves no copy of the database behind", async () => {
    on();
    fill();
    // A bigger file, so that there is something to see on the way.
    attach("then", SECRET.repeat(100_000));
    const seen: string[] = [], staged = new Set<number>();
    let done = false, looks = 0;
    const making = createBackup(db, folder).finally(() => { done = true; });
    for (; !done; looks++) {
      seen.push(...readable(folder));
      for (const name of copies()) staged.add(statSync(join(workspace, name), { throwIfNoEntry: false })?.mode ?? 0o600);
      await new Promise(setImmediate);
    }
    const backup = await making;
    expect([seen, readable(folder)]).toEqual([[], []]);
    expect(looks).toBeGreaterThan(5);
    expect(staged.size).toBeGreaterThan(0);
    if (process.platform !== "win32") expect([...staged].filter((mode) => mode & 0o077)).toEqual([]);
    expect(copies()).toEqual([]);
    // Whoever makes it is told what is in it. Whoever finds it is not.
    expect(backup).toMatchObject({ encrypted: true, complete: true, counts: { records: 2, attachments: 2, memoryFiles: 1 }, leftOut: [] });
    const { counts, leftOut, outside, ...open } = backup;
    expect(await listBackups(db, folder)).toEqual([open]);
    expect(await verifyBackup(db, folder, backup.name)).toEqual(open);
    expect(readdirSync(join(folder, backup.name)).sort()).toEqual(["contents.age", "files", "key.age", "manifest.json"]);
    expect(Object.keys(JSON.parse(readFileSync(join(folder, backup.name, "manifest.json"), "utf8")) as object).sort()).toEqual(["complete", "createdAt", "encrypted", "files", "format", "scheduled", "workspaceId"]);
  });

  it("opens with nothing but its files and the passphrase, as docs/backups.md says", async () => {
    on();
    const path = fill(), dir = join(folder, (await createBackup(db, folder)).name);
    const unlock = unlockWithIdentity(await openKey(readFileSync(join(dir, "key.age")), WORDS));
    const read = (name: string) => collect(decrypt([readFileSync(join(dir, name))], unlock));
    const contents = JSON.parse((await read("contents.age")).toString()) as { files: { path: string; stored: string }[] };
    expect((await read(contents.files.find((file) => file.path === path)!.stored)).toString()).toBe(`file ${SECRET}`);
  });

  it("brings everything back in a new workspace, and new backups there stay encrypted", async () => {
    on();
    const path = fill(), colon = "memory-forest/10:12 meeting.md";
    // The check of an encrypted backup never sees the names in it, so only the restore can tell that this one is taken.
    if (process.platform !== "win32") page(colon, "at noon");
    const { name, digest } = await createBackup(db, folder);
    db.close();
    workspace = join(base, "new computer");
    db = new OneDb({ workspaceDir: workspace });
    // Typed on another computer, where the same letters are other bytes.
    const seen = { workspace, folder, digest };
    const waits = await prepareRestore(db, folder, name, seen, WORDS.normalize("NFD"));
    expect(waits).toMatchObject({ done: false, backup: { name, digest, encrypted: true, counts: { records: 2 }, leftOut: [], outside: [{ dir: `/elsewhere/${SECRET}` }] } });
    expect(waits).not.toHaveProperty("opened");
    // What the next start needs is there, and it is not the passphrase or the key.
    for (const file of files(join(workspace, "restore"))) for (const words of [WORDS, WORDS.normalize("NFD"), "AGE-SECRET-KEY"]) expect(readFileSync(file).includes(words), file).toBe(false);
    if (process.platform !== "win32") expect(files(join(workspace, "restore")).filter((file) => statSync(file).mode & 0o077)).toEqual([]);
    const result = await restart();
    expect(result).toMatchObject({ done: true, backup: { digest } });
    expect(result).not.toHaveProperty("problem");
    expect(db.getRecord("then")!.title).toBe(`then ${SECRET}`);
    expect([readFileSync(join(workspace, path), "utf8"), readFileSync(join(workspace, `memory-forest/${SECRET}.md`), "utf8")]).toEqual([`file ${SECRET}`, `page ${SECRET}`]);
    if (process.platform !== "win32") expect(readFileSync(join(workspace, colon), "utf8")).toBe("at noon");
    expect(new Recordings(db).state()!.ms).toBe(4000);
    expect(db.getSetting("appearance.theme")).toBe("dark");
    expect(encryptionId(db)).not.toBeNull();
    expect(await createBackup(db, folder)).toMatchObject({ encrypted: true });
  });

  it("changes nothing with a wrong passphrase, also not a restore that waits", async () => {
    on();
    fill();
    const { name } = await createBackup(db, folder, { now: new Date(2030, 0, 1) });
    note("since");
    const wrong = await failure(prepareRestore(db, folder, name, undefined, "not this passphrase"));
    expect(textOf(wrong)?.key).toBe("This passphrase does not open this backup. Nothing was changed.");
    expect(wrong.message + wrong.stack).not.toContain("not this passphrase");
    await expect(prepareRestore(db, folder, name)).rejects.toThrow(/Enter the passphrase/);
    expect([restoreStatus(workspace), files(join(workspace, "restore"))]).toEqual([null, []]);
    expect(await restart()).toBeNull();
    expect(db.getRecord("since")).not.toBeNull();
    const { id } = await prepareRestore(db, folder, name, undefined, WORDS);
    await expect(prepareRestore(db, folder, name, undefined, "not this passphrase")).rejects.toThrow(/does not open/);
    expect(restoreStatus(workspace)).toMatchObject({ id, done: false });
    // Taken back, nothing of it stays, and it does not happen.
    await cancelRestore(workspace, id);
    expect(existsSync(join(workspace, "restore"))).toBe(false);
    expect(await restart()).toBeNull();
    expect(db.getRecord("since")).not.toBeNull();
  });

  it("keeps the encryption of now, whatever the backup had", async () => {
    note("then");
    const plain = await createBackup(db, folder, { now: new Date(2030, 0, 1) });
    on();
    const locked = await createBackup(db, folder, { now: new Date(2030, 0, 2) });
    // An older one without encryption does not turn it off.
    await prepareRestore(db, folder, plain.name);
    await restart();
    expect(db.getSetting(ENCRYPTION_KEY)).toEqual(stored);
    // Off is an answer too, and an older yes does not come back.
    stopEncryptingBackups(db, encryptionId(db)!);
    await prepareRestore(db, folder, locked.name, undefined, WORDS);
    await restart();
    expect(db.getSetting(ENCRYPTION_KEY)).toEqual({ on: false });
  });

  it("takes over no key that the passphrase did not open, such as one that somebody has put into a plain backup", async () => {
    db.setSetting(ENCRYPTION_KEY, { on: false });
    const { name } = await createBackup(db, folder), database = join(folder, name, "solum.db"), path = join(folder, name, "manifest.json");
    const copy = new DatabaseSync(database);
    expect(copy.prepare("UPDATE settings SET value = ? WHERE key = ?").run(JSON.stringify(stored), ENCRYPTION_KEY).changes).toBe(1);
    copy.close();
    const manifest = JSON.parse(readFileSync(path, "utf8")) as BackupManifest;
    Object.assign(manifest.files.find((file) => file.path === "solum.db")!, { bytes: statSync(database).size, sha256: await hashFile(database) });
    writeFileSync(path, JSON.stringify(manifest));
    db.close();
    workspace = join(base, "fresh");
    db = new OneDb({ workspaceDir: workspace });
    await prepareRestore(db, folder, name);
    expect(await restart()).toMatchObject({ done: true });
    expect(db.getSetting(ENCRYPTION_KEY)).toBeNull();
  });

  it("is not made when what locks it is not what the passphrase had opened", async () => {
    fill(); on();
    const good = db.getSetting<Record<string, string>>(ENCRYPTION_KEY)!;
    const other = await collect(encrypt([Buffer.from("x")], lockTo(good.recipient!))), { sum: _, ...unsummed } = good;
    for (const bad of [
      { ...good, locked: "" }, { ...good, locked: good.locked!.slice(0, -8) }, { ...good, recipient: recipientOf(newIdentity()) }, unsummed,
      summed({ ...good, locked: "" }), summed({ ...good, locked: "no key" }), summed({ ...good, locked: other.toString("base64") }), summed({ ...good, locked: Buffer.from(good.locked!, "base64").subarray(0, 180).toString("base64") }),
    ]) {
      db.setSetting(ENCRYPTION_KEY, bad);
      for (const scheduled of [false, true]) await expect(createBackup(db, folder, { scheduled })).rejects.toThrow("Solum cannot read how backups are encrypted");
      expect(readdirSync(folder)).toEqual([]);
    }
  });

  describe("that is damaged", () => {
    const damage: [string, (dir: string) => void, RegExp][] = [
      ["a changed file", (dir) => flip(join(dir, "files/1.age")), /files\/1\.age is not what it was/],
      // This must not look like a wrong passphrase.
      ["a changed key", (dir) => flip(join(dir, "key.age")), /key\.age is not what it was/],
      ["changed contents", (dir) => flip(join(dir, "contents.age")), /contents\.age is not what it was/],
      ["a missing key", (dir) => rmSync(join(dir, "key.age")), /key\.age is missing/],
      ["a missing file", (dir) => rmSync(join(dir, "files/1.age")), /files\/1\.age is missing/],
      ["an added file", (dir) => writeFileSync(join(dir, "files/99.age"), "x"), /files\/99\.age does not belong/],
      ["a plain file next to it", (dir) => writeFileSync(join(dir, "solum.db"), "x"), /solum\.db does not belong/],
      ["a way out", (dir) => edit(dir, (manifest) => { manifest.files.push({ path: "files/../../x", bytes: 0, sha256: "0".repeat(64) }); }), /does not make sense/],
      ["a newer format", (dir) => edit(dir, (manifest) => { manifest.format = 3; }), /newer version of Solum/],
      ["no key in its list", (dir) => edit(dir, (manifest) => { manifest.files = manifest.files.filter(({ path }) => path !== "key.age"); }), /does not make sense/],
    ];
    function flip(path: string) { const bytes = readFileSync(path); bytes[bytes.length - 20]! ^= 1; writeFileSync(path, bytes); }
    function edit(dir: string, change: (manifest: BackupManifest) => void) {
      const path = join(dir, "manifest.json"), value = JSON.parse(readFileSync(path, "utf8")) as BackupManifest;
      change(value);
      writeFileSync(path, JSON.stringify(value));
    }

    it.each(damage)("is found without the passphrase, and refused with it: %s", async (_, change, why) => {
      on();
      note("then");
      const { name } = await createBackup(db, folder);
      change(join(folder, name));
      await expect(verifyBackup(db, folder, name)).rejects.toThrow(why);
      await expect(prepareRestore(db, folder, name, undefined, WORDS)).rejects.toThrow(why);
      expect([restoreStatus(workspace), files(join(workspace, "restore"))]).toEqual([null, []]);
    });

    it("is no good one when nothing could open it, although every file is as it was made", async () => {
      on();
      const at = (day: number) => createBackup(db, folder, { scheduled: true, now: new Date(2030, 0, day) }), good = await at(1);
      /** With a manifest that fits. */
      const replace = (dir: string, path: string, bytes: Buffer) => {
        writeFileSync(join(dir, path), bytes);
        edit(dir, ({ files }) => { Object.assign(files.find((file) => file.path === path)!, { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }); });
      };
      const changes: [string, (dir: string) => Buffer][] = [
        ["key.age", () => Buffer.alloc(0)], ["key.age", (dir) => readFileSync(join(dir, "contents.age"))], ["contents.age", (dir) => readFileSync(join(dir, "key.age"))],
        ["contents.age", () => Buffer.from("x")], ["key.age", (dir) => Buffer.concat([Buffer.alloc(20_000, "a"), readFileSync(join(dir, "key.age"))])],
      ];
      for (const [i, [path, bytes]] of changes.entries()) {
        const { name } = await at(i + 2), dir = join(folder, name);
        replace(dir, path, bytes(dir));
        await expect(verifyBackup(db, folder, name)).rejects.toThrow(`${path} is not a file that Solum has encrypted`);
        await expect(prepareRestore(db, folder, name, undefined, WORDS)).rejects.toThrow(BackupError);
      }
      expect(await removeOldBackups(db, folder, 1)).toEqual({ removed: 0, damaged: changes.length });
      expect((await verifyBackup(db, folder, good.name)).name).toBe(good.name);
      // Not read into memory, however large the disk says that it is.
      truncateSync(join(folder, good.name, "manifest.json"), 300 * 1024 * 1024);
      await expect(verifyBackup(db, folder, good.name)).rejects.toThrow(/manifest cannot be read/);
    });

    /** What somebody, or a bad disk under a tool that makes the sums anew, can do to a small backup. The sums of the manifest always fit. */
    describe("in one place, with sums that fit", () => {
      type Change = (file: Buffer) => Buffer;
      const text = (change: (text: string) => string): Change => (file) => Buffer.from(change(file.toString("latin1")), "latin1");
      const swap = (from: RegExp | string, to: string | ((...parts: string[]) => string)) => text((all) => {
        const out = all.replace(from, to as string);
        if (out === all) throw new Error(`Nothing to change: ${from}`);
        return out;
      });
      const more = (bytes: number): Change => (file) => Buffer.concat([file, Buffer.alloc(bytes, "x")]);
      const less = (bytes: number): Change => (file) => file.subarray(0, file.length - bytes);
      const header = (file: Buffer) => file.indexOf("\n", file.indexOf("\n--- ") + 1) + 1;
      const bodyOf = (bytes: number) => swap(/(-> .*\n)[^\n]*\n/, (_, line) => `${line}${Buffer.alloc(bytes, 7).toString("base64").replace(/=+$/, "")}\n`);
      const manifest = (change: (value: BackupManifest & Record<string, unknown>) => void): Change => (file) => { const value = JSON.parse(file.toString()) as BackupManifest & Record<string, unknown>; change(value); return Buffer.from(JSON.stringify(value)); };
      /** The two bits after the last letter of 16 or 32 bytes are zero in the one way to write them. */
      const otherLetter = (letter: string) => String.fromCharCode(letter.charCodeAt(0) + 1);

      /** For every file of age, whoever it is locked to. */
      const anywhere: [string, Change][] = [
        ["empty", () => Buffer.alloc(0)], ["one byte", (file) => file.subarray(0, 1)], ["no payload", (file) => file.subarray(0, header(file))], ["only a nonce", (file) => file.subarray(0, header(file) + 16)],
        ["half a tag", (file) => file.subarray(0, header(file) + 31)], ["cut in the header", (file) => file.subarray(0, 60)], ["another version", swap("/v1", "/v2")], ["CRLF", (file) => Buffer.concat([swap(/\n/g, "\r\n")(file.subarray(0, header(file))), file.subarray(header(file))])],
        ["CRLF after the version", swap("\n", "\r\n")], ["CRLF after the MAC", swap(/(\n--- .{43})\n/, "$1\r\n")], ["bytes before it", (file) => Buffer.concat([Buffer.from("\n"), file])], ["armor", (file) => Buffer.from(`-----BEGIN AGE ENCRYPTED FILE-----\n${file.toString("base64")}\n-----END AGE ENCRYPTED FILE-----\n`)],
        ["no stanza", swap(/-> .*\n.*\n/, "")], ["the stanza twice", swap(/(-> .*\n.*\n)/, "$1$1")], ["a second stanza", swap("\n---", "\n-> other x\n\n---")], ["a stanza before it", swap("\n->", "\n-> other x\n\n->")], ["a header that is too long", swap("\n---", `\n-> other x\n${`${"A".repeat(64)}\n`.repeat(300)}\n---`)],
        ["an argument more", swap(/(-> .*)\n/, "$1 more\n")], ["an argument less", swap(/(-> .*) \S+\n/, "$1\n")], ["two spaces", swap("-> ", "->  ")], ["a space after it", swap(/(-> .*)\n/, "$1 \n")], ["another type", swap(/-> \S+/, "-> other")], ["a type in other letters", swap(/-> \S+/, (type) => type.toLowerCase() === type ? type.toUpperCase() : type.toLowerCase())],
        ["a body of 31 bytes", bodyOf(31)], ["a body of 33 bytes", bodyOf(33)], ["no body", swap(/(-> .*\n)[^\n]*\n/, "$1\n")], ["a body in two lines", swap(/(-> .*\n.{20})/, "$1\n")], ["a body with padding", swap(/(-> .*\n.{43})/, "$1=")], ["a body in another way to write it", swap(/(-> .*\n.{42})(.)/, (_, start, last) => start + otherLetter(last!))],
        ["no MAC", swap(/\n--- .*\n/, "\n---\n")], ["a short MAC", swap(/(\n--- .{42})./, "$1")], ["a long MAC", swap(/(\n--- .{43})/, "$1A")], ["a MAC with padding", swap(/(\n--- .{43})/, "$1=")], ["a MAC in another way to write it", swap(/(\n--- .{42})(.)/, (_, start, last) => start + otherLetter(last!))],
      ];
      const work = (value: string) => swap(" 1\n", ` ${value}\n`);
      const refused: [string, string, Change][] = [
        ...["key.age", "contents.age", "files/1.age"].flatMap((path) => anywhere.map(([what, change]): [string, string, Change] => [path, what, change])),
        ...["19", "30", "99", "100", "0", "00", "018", "+18", "-1", "1e1", "18.0", "x", "0x12"].map((value): [string, string, Change] => ["key.age", `work ${value}`, work(value)]),
        ["key.age", "20 KB more", more(20_000)], ["key.age", "20 KB before it", (file) => Buffer.concat([Buffer.alloc(20_000, "a"), file])], ["key.age", "a byte more", more(1)], ["key.age", "a byte less", less(1)], ["key.age", "a line break more", (file) => Buffer.concat([file, Buffer.from("\n")])],
        ["key.age", "a salt of 15 bytes", swap(/scrypt \S+/, `scrypt ${"A".repeat(20)}`)], ["key.age", "a salt of 17 bytes", swap(/scrypt \S+/, `scrypt ${"A".repeat(23)}`)], ["key.age", "a salt with padding", swap(/(scrypt \S+)/, "$1==")], ["key.age", "a salt in another way to write it", swap(/(scrypt \S{21})(.)/, (_, start, last) => start + otherLetter(last!))],
        ...["contents.age", "files/1.age"].flatMap((path): [string, string, Change][] => [
          [path, "a share of 31 bytes", swap(/X25519 \S+/, `X25519 ${"A".repeat(42)}`)], [path, "a share that fits no key", swap(/X25519 \S+/, `X25519 ${"A".repeat(43)}`)], [path, "a share in another way to write it", swap(/(X25519 \S{42})(.)/, (_, start, last) => start + otherLetter(last!))],
          [path, "a last piece without content", (file) => Buffer.concat([file.subarray(0, header(file) + 16), Buffer.alloc(65_552 + 16)])], [path, "a last piece that is no whole tag", (file) => Buffer.concat([file.subarray(0, header(file) + 16), Buffer.alloc(65_552 + 15)])],
        ]),
        ["contents.age", "without content", (file) => file.subarray(0, header(file) + 32)],
        ["manifest.json", "empty", () => Buffer.alloc(0)], ["manifest.json", "cut off", less(5)], ["manifest.json", "more after it", more(5)], ["manifest.json", "a file twice", manifest(({ files }) => { files.push(files[2]!); })],
        ["manifest.json", "only the key and the list", manifest((value) => { value.files = value.files.slice(0, 2); })], ["manifest.json", "a file with another name", manifest(({ files }) => { files.push({ ...files[2]!, path: "files/x.age" }); })],
        ["manifest.json", "a missing file", manifest(({ files }) => { files.push({ ...files[2]!, path: "files/77.age" }); })], ["manifest.json", "a newer format", manifest((value) => { value.format = 3; })], ["manifest.json", "a format in words", manifest((value) => { value.format = "2" as never; })],
        ["manifest.json", "another word for scheduled", manifest((value) => { value.scheduled = "yes" as never; })], ["manifest.json", "a moment in another form", manifest((value) => { value.createdAt = "2030-01-02"; })], ["manifest.json", "another word for complete", manifest((value) => { value.complete = 1; })],
      ];
      /** Nobody can see these without the passphrase, and docs/backups.md says so. */
      const hidden: [string, string, Change][] = [
        ["key.age", "more work", work("2")], ["key.age", "a changed payload", (file) => { const all = Buffer.from(file); all[all.length - 1]! ^= 1; return all; }],
        ["contents.age", "a byte more", more(1)], ["contents.age", "a byte less", less(1)], ["contents.age", "20 KB more", more(20_000)],
        // More than a tag, because the database can end just where a piece does. There, anybody sees that a piece of one byte is none.
        ["files/1.age", "17 bytes more", more(17)],
        ["manifest.json", "a file that nothing lists", manifest(({ files }) => { files.push({ ...files[2]!, path: "files/9.age" }); })],
      ];

      let good: string, bad: string, dir: string, whole: Map<string, Buffer>, quick: Record<string, unknown>;
      /** The same key for the same passphrase, with the least work that the format has, because it is opened so often here. */
      beforeAll(async () => {
        const { recipient, locked } = stored as Record<string, string>, unlock = unlockWithPassphrase(WORDS.normalize("NFC")), salt = randomBytes(16), fileKey = randomBytes(16);
        const cipher = createCipheriv("chacha20-poly1305", scryptSync(WORDS.normalize("NFC"), Buffer.concat([Buffer.from("age-encryption.org/v1/scrypt"), salt]), 32, { N: 2, r: 8, p: 1 }), Buffer.alloc(12), { authTagLength: 16 });
        const stanza = { args: ["scrypt", salt.toString("base64").replace(/=+$/, ""), "1"], body: Buffer.concat([cipher.update(fileKey), cipher.final(), cipher.getAuthTag()]) };
        const key = await collect(encrypt(decrypt([Buffer.from(locked!, "base64")], unlock), { fileKey, stanza }));
        quick = summed({ on: true, recipient, locked: key.toString("base64") });
      });
      beforeEach(async () => {
        db.setSetting(ENCRYPTION_KEY, quick);
        note("then");
        const at = (day: number) => createBackup(db, folder, { scheduled: true, now: new Date(2030, 0, day) });
        good = (await at(1)).name;
        bad = (await at(2)).name;
        dir = join(folder, bad);
        whole = new Map(files(dir).map((path) => [path, readFileSync(path)]));
      });
      const put = (path: string, what: string, change: Change) => {
        for (const [file, bytes] of whole) writeFileSync(file, bytes);
        const bytes = change(readFileSync(join(dir, path)));
        writeFileSync(join(dir, path), bytes);
        if (path !== "manifest.json") edit(dir, ({ files }) => { Object.assign(files.find((file) => file.path === path)!, { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }); });
        // As if it had always been there.
        if (what === "a file that nothing lists") writeFileSync(join(dir, "files/9.age"), whole.get(join(dir, "files/1.age"))!);
      };

      it("is refused by a check and by a restore alike, and never pushes out the older good one", async () => {
        for (const [path, what, change] of refused) {
          put(path, what, change);
          const now = `${path}: ${what}`;
          expect(await failure(verifyBackup(db, folder, bad)), now).toBeInstanceOf(BackupError);
          // The key and the list before the passphrase matters, so also with a wrong one. The files come after it.
          const early = path === "key.age" || path === "contents.age";
          const error = await failure(prepareRestore(db, folder, bad, undefined, early ? "not this passphrase" : WORDS));
          expect([error instanceof BackupError, error.message], now).toEqual([true, expect.not.stringContaining("passphrase")]);
          const { removed, damaged } = await removeOldBackups(db, folder, 1);
          // One whose manifest makes no sense is not even known to be of this workspace.
          expect([removed, damaged], now).toEqual([0, path === "manifest.json" && !(await listBackups(db, folder)).some((item) => item.name === bad && !("problem" in item)) ? 0 : 1]);
          expect(readdirSync(folder).sort(), now).toEqual([good, bad]);
        }
        // It is a good one as it was made, or none of this would mean anything.
        put("key.age", "nothing", (file) => file);
        expect(await prepareRestore(db, folder, bad, undefined, WORDS)).toMatchObject({ backup: { name: bad } });
        expect(await removeOldBackups(db, folder, 1)).toEqual({ removed: 1, damaged: 0 });
      });

      it("opens for a restore only what a check takes, also when nothing else has looked at it", async () => {
        for (const [path, what, change] of refused.filter(([path]) => path === "key.age" || path === "contents.age")) {
          put(path, what, change);
          const error = await failure(openBackup(dir, await hashFile(join(dir, "manifest.json")), "not this passphrase"));
          expect(textOf(error)?.key, `${path}: ${what}`).toBe("This backup cannot be opened: {path} is not a file that Solum has encrypted.");
        }
      });

      it("is no good one with a list that is too large to be opened, although its sums fit", async () => {
        const path = join(dir, "contents.age");
        truncateSync(path, 256 * 1024 * 1024 + 1);
        const sha256 = await hashFile(path);
        edit(dir, ({ files }) => { Object.assign(files.find((file) => file.path === "contents.age")!, { bytes: statSync(path).size, sha256 }); });
        for (const look of [() => verifyBackup(db, folder, bad), () => prepareRestore(db, folder, bad, undefined, WORDS)]) await expect(look()).rejects.toThrow("contents.age is not a file that Solum has encrypted");
        expect(await removeOldBackups(db, folder, 1)).toEqual({ removed: 0, damaged: 1 });
      });

      it("shows some changes only with the passphrase, and a restore refuses those too", async () => {
        for (const [path, what, change] of hidden) {
          put(path, what, change);
          const now = `${path}: ${what}`;
          expect(await verifyBackup(db, folder, bad), now).toMatchObject({ name: bad });
          expect(await failure(prepareRestore(db, folder, bad, undefined, WORDS)), now).toBeInstanceOf(BackupError);
          expect([restoreStatus(workspace), files(join(workspace, "restore"))], now).toEqual([null, []]);
        }
      });
    });

    it("is refused when its open part does not fit what only the key can tell", async () => {
      on();
      const { name } = await createBackup(db, folder), dir = join(folder, name);
      // Such as an old one that somebody gives a new date. Without the passphrase, nobody can see that.
      edit(dir, (manifest) => { manifest.createdAt = new Date(2040, 0, 1).toISOString(); });
      expect((await verifyBackup(db, folder, name)).createdAt).toMatch(/^20(39|40)/);
      await expect(prepareRestore(db, folder, name, undefined, WORDS)).rejects.toThrow(/does not make sense/);
      expect(files(join(workspace, "restore"))).toEqual([]);
    });

    it("pushes out no good one, and is not removed", async () => {
      const at = (day: number) => createBackup(db, folder, { scheduled: true, now: new Date(2030, 0, day) });
      const plain = await at(1);
      on();
      const names: string[] = [];
      for (const day of [2, 3, 4]) names.push((await at(day)).name);
      flip(join(folder, names[2]!, "files/1.age"));
      flip(join(folder, names[1]!, "key.age"));
      expect(await removeOldBackups(db, folder, 1)).toEqual({ removed: 1, damaged: 2 });
      // The plain one was older than the last good one, and they count together.
      expect(readdirSync(folder).sort()).toEqual(names);
      expect(existsSync(join(folder, plain.name))).toBe(false);
      flip(join(folder, names[0]!, "contents.age"));
      expect(await removeOldBackups(db, folder, 1)).toEqual({ removed: 0, damaged: 3 });
      expect(readdirSync(folder)).toHaveLength(3);
    });

    it("has gaps, and does not count as complete when there is a complete one", async () => {
      const at = (day: number) => createBackup(db, folder, { scheduled: true, now: new Date(2030, 0, day) });
      on();
      note("a");
      const path = attach("a", "x"), complete = await at(1);
      rmSync(join(workspace, path));
      expect(await at(2)).toMatchObject({ complete: false, leftOut: [path] });
      await at(3);
      expect(await removeOldBackups(db, folder, 1)).toEqual({ removed: 1, damaged: 0 });
      const left = await listBackups(db, folder);
      expect(left).toMatchObject([{ complete: false }, { name: complete.name, complete: true }]);
      expect(readable(folder)).toEqual([]);
      expect((await prepareRestore(db, folder, left[0]!.name, undefined, WORDS)).backup.leftOut).toEqual([path]);
    });
  });

  it("is made by the schedule, which asks for nothing, and plain ones stay readable", async () => {
    const plain = await createBackup(db, folder, { now: new Date(2020, 0, 1) });
    on();
    updateSettings(db, { advanced: { backupDir: folder } });
    const hub = new MemoryHub(workspace), engine = new SchedulerEngine(db);
    await hub.init();
    await engine.init();
    await engine.toggleJob("backup", true);
    expect(await engine.runJobNow("backup", hub)).toMatchObject({ status: "ok" });
    expect(await listBackups(db, folder)).toMatchObject([{ encrypted: true, scheduled: true }, { name: plain.name }]);
    expect(await verifyBackup(db, folder, plain.name)).toMatchObject({ name: plain.name, leftOut: [] });
    // One that cannot be read makes no plain backup in its place.
    db.setSetting(ENCRYPTION_KEY, { on: true });
    expect(await engine.runJobNow("backup", hub)).toMatchObject({ status: "error", summary: expect.stringContaining("so it makes none") });
    expect(readdirSync(folder)).toHaveLength(2);
  });

  it("can be made twice at the same moment, such as by the user and by the schedule", async () => {
    on();
    fill();
    const at = (day: number) => createBackup(db, folder, { now: new Date(2030, 0, day) });
    const made = await Promise.all([at(1), at(2), at(3)]);
    for (const { name } of made) expect(await verifyBackup(db, folder, name)).toMatchObject({ complete: true });
    expect([copies(), readdirSync(folder).length]).toEqual([[], 3]);
  });

  it("is what comes out when encryption is turned on while a plain one is made, and never what the user did not see", async () => {
    fill();
    for (let i = 0; i < 40; i++) attach("then", `${i}`);
    const making = createBackup(db, folder);
    while (!files(folder).some((path) => path.includes("uploads"))) await new Promise(setImmediate);
    on();
    expect(await making).toMatchObject({ encrypted: true });
    expect([readdirSync(folder).length, readable(folder)]).toEqual([1, []]);
    // The app says what it has shown.
    for (const seen of [null, "0".repeat(32)]) await expect(createBackup(db, folder, { seen })).rejects.toThrow(/has changed/);
    const wanted = createBackup(db, folder, { seen: encryptionId(db) });
    while (!files(folder).some((path) => path.includes(".partial"))) await new Promise(setImmediate);
    stopEncryptingBackups(db, encryptionId(db)!);
    await expect(wanted).rejects.toThrow(/has changed/);
    expect(readdirSync(folder)).toHaveLength(1);
  });

  it("is never made in another way than the user saw, whenever the setting changes", async () => {
    fill(); on();
    const one = db.getSetting<object>(ENCRYPTION_KEY)!, ways: Record<string, object> = { off: { on: false }, one, other: summed({ ...one, recipient: recipientOf(newIdentity()) }) };
    let made = 0;
    for (const [from, to] of [["one", "off"], ["off", "one"], ["one", "other"]] as const) {
      // At once, while the folder is looked at, while files are copied, and in the end after it was made.
      for (const steps of [0, 1, 2, 3, 4, 5, 6, 8, 12, 16, 32, 64, 128, Infinity]) {
        db.setSetting(ENCRYPTION_KEY, ways[from]);
        const wish = createBackup(db, folder, { seen: encryptionId(db) }).catch((error: Error) => error);
        if (steps === Infinity) await wish;
        else for (let step = 0; step < steps; step++) await new Promise(setImmediate);
        db.setSetting(ENCRYPTION_KEY, ways[to]);
        const result = await wish, names = readdirSync(folder), now = `${from} to ${to} after ${steps}`;
        if (result instanceof Error) {
          expect([result.name, result.message, names], now).toEqual([expect.any(String), expect.stringMatching(/has changed/), []]);
          continue;
        }
        made++;
        expect([names, result.encrypted], now).toEqual([[result.name], from === "one" ? true : undefined]);
        if (from === "one") expect([readable(folder), readFileSync(join(folder, result.name, "key.age")).toString("base64")], now).toEqual([[], (one as { locked: string }).locked]);
        rmSync(join(folder, result.name), { recursive: true });
      }
    }
    expect(made).toBeGreaterThanOrEqual(3);
  });

  it("leaves nothing readable in the workspace after a stop in the middle, and a restore that waits stays", async () => {
    on();
    note("then");
    const { name } = await createBackup(db, folder);
    const { id } = await prepareRestore(db, folder, name, undefined, WORDS);
    page(".backup-copy-x.db", SECRET);
    page("restore/ready-stopped/solum.db", SECRET);
    await clearBackupLeftovers(workspace);
    expect([copies(), readdirSync(join(workspace, "restore")).sort()]).toEqual([[], [id, "state.json"]]);
    expect(await restart()).toMatchObject({ done: true });
  });

  it("is refused at the start when the copy in the workspace is not right any more", async () => {
    on();
    note("then");
    const { name } = await createBackup(db, folder);
    note("since");
    const { id } = await prepareRestore(db, folder, name, undefined, WORDS);
    appendFileSync(join(workspace, "restore", id, "solum.db"), "x");
    expect(await restart()).toMatchObject({ done: false, problem: expect.stringContaining("damaged") });
    expect(db.getRecord("since")).not.toBeNull();
  });
});
