import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MODEL_DOWNLOADS_KEY } from "../models/modelName.js";
import { FOREST_AGENT_KEY } from "../memory/forestAgent.js";
import { McpServers } from "../adapters/mcpServers.js";
import { Calendars } from "../calendar/calendars.js";
import { APPLE_CONTACTS_KEY, AppleContacts } from "../connectors/appleContacts.js";
import { APPLE_MAIL_KEY, AppleMail } from "../connectors/appleMail.js";
import { chooseMeetings, MEETING_WATCH_KEY, meetingChoice } from "../meetings/meetingWatch.js";
import { CAPTURE_CONSENT_KEY, captureChoice, chooseCapture } from "../capture/captureConsent.js";
import { chooseTelemetry, TELEMETRY_CONSENT_KEY, TELEMETRY_TERMS_VERSION, telemetryGate } from "../telemetry/index.js";
import { APPLE_LOCATION_KEY, AppleLocation } from "../connectors/appleLocation.js";
import { homeLooks, setHomeLook } from "../connectors/homeLooks.js";
import { chooseSpeechProgram, SPEECH_PROGRAM_KEY, speechProgramChoice } from "../models/speechProgram.js";
import { APPLE_NOTES_KEY, AppleNotes } from "../connectors/appleNotes.js";
import { PermissionStore } from "../security/permissions.js";
import { DATA_FORMAT, OneDb } from "../db/oneDb.js";
import { RecordSearch } from "../db/recordSearch.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { RecordTrash } from "../db/recordTrash.js";
import { AUDIO, Recordings } from "../meetings/recordings.js";
import { DueReminders } from "../reminders/due.js";
import { getSettings, updateSettings } from "../settings/settings.js";
import { CONNECTED_DIRS_KEY, createBackup, isBackingUp, listBackups, PLUGIN_DIRS_KEY, removeOldBackups, verifyBackup, type BackupManifest, type BackupSummary } from "./backup.js";
import { encryptBackups } from "./encryption.js";
import { applyRestore, assertNoExchange, cancelRestore, prepareRestore, restoreStatus } from "./restore.js";

let base: string, workspace: string, folder: string, db: OneDb;
beforeEach(() => {
  // Spaces and other letters have to work everywhere.
  base = mkdtempSync(join(tmpdir(), "solum 백업 "));
  workspace = join(base, "내 workspace");
  folder = join(base, "외장 disk", "backups");
  mkdirSync(join(folder, ".."));
  db = new OneDb({ workspaceDir: workspace });
});
afterEach(() => {
  try { db.close(); } catch { /* Closed by the test. */ }
  rmSync(base, { recursive: true, force: true });
});

const page = (path: string, text: string) => { mkdirSync(join(workspace, path, ".."), { recursive: true }); writeFileSync(join(workspace, path), text); };
const note = (id: string) => db.createRecord({ id, type: "note", title: id, provenance: "user_direct" });
const attach = (recordId: string, text: string) => db.addAttachment({ name: "파일.txt", bytes: Buffer.from(text), recordId });
const manifest = (name: string) => JSON.parse(readFileSync(join(folder, name, "manifest.json"), "utf8")) as BackupManifest;
/** The copy that the next start would use. */
const prepared = () => join(workspace, "restore", JSON.parse(readFileSync(join(workspace, "restore/state.json"), "utf8")).copy as string);
const restart = async () => { db.close(); const result = await applyRestore(workspace); db = new OneDb({ workspaceDir: workspace }); return result; };

describe("a backup", () => {
  it("says while it is made that it is, and not after it, also when it fails", async () => {
    const made = createBackup(db, folder);
    expect(isBackingUp(db)).toBe(true);
    await made;
    expect(isBackingUp(db)).toBe(false);
    await expect(createBackup(db, "")).rejects.toThrow("Choose a folder");
    expect(isBackingUp(db)).toBe(false);
  });

  it("whose database a newer Solum has made is refused, before anything is set aside", async () => {
    db.sqlite.exec(`PRAGMA user_version = ${DATA_FORMAT + 1}`);
    const { name } = await createBackup(db, folder);
    db.sqlite.exec(`PRAGMA user_version = ${DATA_FORMAT}`);
    await expect(verifyBackup(db, folder, name)).rejects.toThrow("from a newer version of Solum");
    await expect(prepareRestore(db, folder, name)).rejects.toThrow("from a newer version of Solum");
    expect(restoreStatus(workspace)).toBeNull();
  });

  it("has the database, the files that it lists, and the memory, but no passwords", async () => {
    note("a");
    const file = attach("a", "hello");
    note("gone");
    attach("gone", "in the trash");
    new RecordTrash(db).put("gone", "me");
    page("memory-forest/02-ltm/메모.md", "remember");
    page("memory-plugins/notes/data/x.json", "{}");
    page("credentials/secret", "password");
    page("uploads/stray.txt", "nobody lists this");
    updateSettings(db, { appearance: { theme: "dark" } });
    db.setSetting("memory.connectedDirs", { "llm-wiki": "/elsewhere/wiki" });
    const backup = await createBackup(db, folder, { now: new Date(2030, 0, 2, 3, 4, 5) });
    expect(backup).toMatchObject({
      name: "solum-backup-20300102-030405", scheduled: false, leftOut: [], outside: [{ system: "llm-wiki", dir: "/elsewhere/wiki" }],
      counts: { records: 1, trash: 1, chats: 0, attachments: 2, memoryFiles: 2 },
    });
    const paths = manifest(backup.name).files.map(({ path }) => path);
    expect(paths).toContain("memory-forest/02-ltm/메모.md");
    expect(paths).toContain(file.relativePath);
    expect(paths.filter((path) => /secret|stray|-wal|locks/.test(path))).toEqual([]);
    expect(await verifyBackup(db, folder, backup.name)).toEqual(backup);
    // Nothing half made is left, and nobody else can read it.
    expect(readdirSync(folder)).toEqual([backup.name]);
    if (process.platform !== "win32") expect([folder, join(folder, backup.name), join(folder, backup.name, "solum.db")].map((path) => statSync(path).mode & 0o077)).toEqual([0, 0, 0]);
    // The same second again is another backup.
    expect((await createBackup(db, folder, { now: new Date(2030, 0, 2, 3, 4, 5) })).name).toBe("solum-backup-20300102-030405-2");
  });

  it("is whole while records are written and deleted for good", async () => {
    for (let i = 0; i < 30; i++) { note(`r${i}`); attach(`r${i}`, "x".repeat(2_000)); }
    let i = 0, busy = true;
    const work = (async () => {
      while (busy) {
        db.deleteRecord(`r${i % 30}`);
        note(`r${i % 30}`);
        attach(`r${i % 30}`, `again ${i++}`);
        await new Promise((next) => setTimeout(next, 1));
      }
    })();
    const made: BackupSummary[] = [];
    for (let n = 0; n < 4; n++) made.push(await createBackup(db, folder));
    busy = false;
    await work;
    for (const { name } of made) {
      const { counts, leftOut } = await verifyBackup(db, folder, name);
      expect(counts!.records).toBeGreaterThan(28);
      expect(leftOut!.length + counts!.attachments).toBeGreaterThan(28);
    }
  });

  describe("of a recording", () => {
    const second = (value: number) => new Uint8Array(AUDIO.bytesPerSecond).fill(value);
    const sound = (path: string) => { const file = readFileSync(path); return { data: file.readUInt32LE(40), size: file.length, first: file[44], last: file.at(-1) }; };

    it("has its sound up to that moment, and brings exactly that back, also over a longer one", async () => {
      const recordings = new Recordings(db), { record, lease } = recordings.start("Weekly");
      recordings.add(lease, 0, second(1));
      const { name, leftOut } = await createBackup(db, folder);
      expect([leftOut, (await verifyBackup(db, folder, name)).leftOut]).toEqual([[], []]);
      const file = manifest(name).files.find(({ path }) => path.startsWith("recordings/"))!;
      expect(sound(join(folder, name, file.path))).toEqual({ data: 32_000, size: 32_044, first: 1, last: 1 });
      // It goes on in the workspace, and the restore comes in the middle of it.
      recordings.add(lease, 32_000, second(2));
      await prepareRestore(db, folder, name);
      recordings.add(lease, 64_000, second(3));
      expect(await restart()).toMatchObject({ done: true });
      const back = new Recordings(db);
      expect(back.state()).toMatchObject({ recordId: record.id, ms: 1000 });
      expect(sound(join(workspace, file.path))).toEqual({ data: 32_000, size: 32_044, first: 1, last: 1 });
      expect(sound(join(workspace, restoreStatus(workspace)!.aside, file.path)).data).toBe(96_000);
      // The window from before cannot add to it.
      expect(() => back.add(lease, 32_000, second(4))).toThrow("Stale recording");
      const done = back.end(record.id)!;
      expect(sound(join(workspace, done.attachments[0]!.relativePath))).toEqual({ data: 32_000, size: 32_044, first: 1, last: 1 });
      expect(done.properties).toEqual({ kind: "meeting" });
      // One that has ended is an attachment like any other.
      expect((await createBackup(db, folder)).counts.attachments).toBe(1);
    });

    it("has it while it grows and ends", async () => {
      const recordings = new Recordings(db);
      let busy = true;
      const work = (async () => {
        while (busy) {
          const { lease } = recordings.start("x");
          for (let i = 0; i < 4; i++) { recordings.add(lease, i * 32_000, second(i)); await new Promise((next) => setTimeout(next, 1)); }
          recordings.stop(lease);
        }
      })();
      for (let n = 0; n < 4; n++) {
        const { name, leftOut } = await createBackup(db, folder);
        expect(leftOut).toEqual([]);
        const copy = new DatabaseSync(join(folder, name, "solum.db"), { readOnly: true });
        const row = copy.prepare("SELECT attachment_id AS id, bytes FROM recordings").get();
        copy.close();
        if (row?.bytes) expect(sound(join(folder, name, `recordings/${row.id as string}.wav`)).data).toBe(row.bytes);
      }
      busy = false;
      await work;
    }, 30_000);

    it("says when the sound is missing, and keeps the record", async () => {
      const recordings = new Recordings(db), { record, lease } = recordings.start("Weekly");
      recordings.add(lease, 0, second(1));
      rmSync(join(workspace, "recordings"), { recursive: true });
      const { name, leftOut } = await createBackup(db, folder);
      expect(leftOut).toEqual([expect.stringMatching(/^recordings\/.*\.wav$/)]);
      await prepareRestore(db, folder, name);
      await restart();
      expect(new Recordings(db).end(record.id)).toMatchObject({ title: "Weekly", properties: { missingRecordingMs: 1000 } });
    });
  });

  it("says what was not there, and does not follow links", async () => {
    note("a");
    rmSync(join(workspace, attach("a", "x").relativePath));
    page("memory-forest/a.md", "a");
    if (process.platform !== "win32") symlinkSync("/etc", join(workspace, "memory-forest", "outside"));
    const { leftOut, counts } = await createBackup(db, folder);
    expect(counts).toMatchObject({ attachments: 0, memoryFiles: 1 });
    expect(leftOut).toContainEqual(expect.stringMatching(/^uploads\//));
    if (process.platform !== "win32") expect(leftOut).toContain("memory-forest/outside");
  });

  it.runIf(process.platform !== "win32")("comes back with a page whose name has a colon or a backslash, as Finder and other editors write them", async () => {
    const odd = ["memory-forest/04-stm/10:12 회의.md", "memory-forest/04-stm/a\\..\\b.md"];
    for (const path of odd) page(path, `# ${path}`);
    const backup = await createBackup(db, folder);
    expect(await listBackups(db, folder)).toEqual([backup]);
    expect(await verifyBackup(db, folder, backup.name)).toEqual(backup);
    await prepareRestore(db, folder, backup.name);
    for (const path of odd) rmSync(join(workspace, path));
    expect(await restart()).toMatchObject({ done: true });
    expect(odd.map((path) => readFileSync(join(workspace, path), "utf8"))).toEqual(odd.map((path) => `# ${path}`));
    // On Windows a colon opens a stream and a backslash another folder, so nothing of it is touched there, and it is not called damaged.
    const system = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...system, value: "win32" });
    try {
      expect(await listBackups(db, folder)).toEqual([{ name: backup.name, problem: expect.stringMatching(/^Windows cannot hold .*10:12 회의\.md$/), text: expect.anything() }]);
      await expect(prepareRestore(db, folder, backup.name)).rejects.toThrow(/^Windows cannot hold/);
    } finally {
      Object.defineProperty(process, "platform", system);
    }
  });

  it("lets no damaged one push out the last good one, and removes none that is damaged", async () => {
    const at = (day: number) => createBackup(db, folder, { scheduled: true, now: new Date(2030, 0, day) });
    mkdirSync(folder);
    const names: string[] = [];
    for (const day of [1, 2, 3, 4]) names.push((await at(day)).name);
    const damage = (n: number) => appendFileSync(join(folder, names[n]!, "solum.db"), "x");
    const left = () => readdirSync(folder).sort();
    // Both have a manifest that reads well.
    damage(3); damage(0);
    expect(await removeOldBackups(db, folder, 1)).toEqual({ removed: 1, damaged: 2 });
    expect(left()).toEqual([names[0], names[2], names[3]]);
    damage(2);
    expect(await removeOldBackups(db, folder, 1)).toEqual({ removed: 0, damaged: 3 });
    expect(left()).toHaveLength(3);
  });

  it("goes by the moment and not by the name", async () => {
    mkdirSync(folder);
    const older = await createBackup(db, folder, { scheduled: true, now: new Date(2030, 9, 27, 2, 30) });
    const newer = await createBackup(db, folder, { scheduled: true, now: new Date(2030, 9, 27, 2, 40) });
    // As if the clock had been put back in between.
    renameSync(join(folder, newer.name), join(folder, "solum-backup-20301027-020000"));
    expect(await removeOldBackups(db, folder, 1)).toEqual({ removed: 1, damaged: 0 });
    expect(readdirSync(folder)).toEqual(["solum-backup-20301027-020000"]);
    expect(older.name > "solum-backup-20301027-020000").toBe(true);
  });

  it("lets one that was made while the clock was far ahead push out no new one", async () => {
    mkdirSync(folder);
    const day = 86_400_000, at = (days: number) => createBackup(db, folder, { scheduled: true, now: new Date(Date.now() + days * day) });
    const wrong = await at(365), before = await at(-1), now = await at(0);
    expect(await removeOldBackups(db, folder, 2)).toEqual({ removed: 1, damaged: 0 });
    expect(readdirSync(folder).sort()).toEqual([before.name, now.name]);
    expect(existsSync(join(folder, wrong.name))).toBe(false);
  });

  it("needs a folder outside the workspace", async () => {
    for (const [dir, why] of [["", /Choose a folder/], ["backups", /whole path/], [workspace, /outside the workspace/], [join(workspace, "b"), /outside the workspace/]] as const) {
      await expect(createBackup(db, dir)).rejects.toThrow(why);
    }
    writeFileSync(join(base, "file"), "");
    await expect(createBackup(db, join(base, "file"))).rejects.toThrow(/is a file/);
    // Most likely a disk that is not connected. Nothing is made in its place.
    await expect(createBackup(db, join(base, "disk", "backups"))).rejects.toThrow(/not there/);
    await expect(createBackup(db, folder, { scheduled: true })).rejects.toThrow(/not there/);
    await expect(listBackups(db, folder)).rejects.toThrow(/not there/);
    expect([existsSync(join(base, "disk")), existsSync(folder)]).toEqual([false, false]);
  });

  it("makes room only for scheduled ones of the same workspace", async () => {
    const at = (day: number, scheduled: boolean) => createBackup(db, folder, { scheduled, now: new Date(2030, 0, day) });
    const mine = await at(1, false);
    for (const day of [2, 3, 4]) await at(day, true);
    const other = new OneDb({ workspaceDir: join(base, "other") });
    const theirs = await createBackup(other, folder, { scheduled: true, now: new Date(2029, 0, 1) });
    other.close();
    mkdirSync(join(folder, "solum-backup-20280101-000000"));
    mkdirSync(join(folder, "holiday photos"));
    expect(await removeOldBackups(db, folder, 2)).toEqual({ removed: 1, damaged: 0 });
    expect((await listBackups(db, folder)).map(({ name }) => name)).toEqual([
      "solum-backup-20300104-000000", "solum-backup-20300103-000000", mine.name, theirs.name, "solum-backup-20280101-000000",
    ]);
    expect((await listBackups(db, folder)).at(-1)).toMatchObject({ problem: expect.stringContaining("damaged") });
    expect(existsSync(join(folder, "holiday photos"))).toBe(true);
    await expect(removeOldBackups(db, folder, 0)).rejects.toThrow(TypeError);
  });

  it("keeps the newest complete one when all the newer ones have gaps, and takes a link for a gap", async () => {
    const at = (day: number) => createBackup(db, folder, { scheduled: true, now: new Date(2030, 0, day) });
    mkdirSync(folder);
    note("a");
    const path = db.addAttachment({ name: "a.txt", bytes: Buffer.from("a"), recordId: "a" }).relativePath;
    await at(1);
    const complete = await at(2);
    rmSync(join(workspace, path));
    writeFileSync(join(base, "private.txt"), "private");
    symlinkSync(join(base, "private.txt"), join(workspace, path));
    for (const day of [3, 4, 5]) expect((await at(day)).leftOut).toEqual([path]);
    expect(existsSync(join(folder, "solum-backup-20300105-000000", path))).toBe(false);
    expect(await removeOldBackups(db, folder, 2)).toEqual({ removed: 2, damaged: 0 });
    expect((await listBackups(db, folder)).map(({ name }) => name)).toEqual(["solum-backup-20300105-000000", "solum-backup-20300104-000000", complete.name]);
  });
});

describe("a damaged backup", () => {
  const damage: [string, (dir: string) => void, RegExp][] = [
    ["a changed file", (dir) => appendFileSync(join(dir, "memory-forest/a.md"), "!"), /a\.md is not what it was/],
    ["the same length", (dir) => writeFileSync(join(dir, "memory-forest/a.md"), "b"), /a\.md is not what it was/],
    ["a missing file", (dir) => rmSync(join(dir, "memory-forest/a.md")), /a\.md is missing/],
    ["an added file", (dir) => writeFileSync(join(dir, "memory-forest/b.md"), "b"), /b\.md does not belong/],
    ["half a manifest", (dir) => writeFileSync(join(dir, "manifest.json"), "{"), /manifest cannot be read/],
    ["a newer format", (dir) => edit(dir, (m) => { m.format = 2; }), /newer version of Solum/],
    ["a way out", (dir) => edit(dir, (m) => { m.files.push({ path: "memory-forest/../../x", bytes: 0, sha256: "0".repeat(64) }); }), /does not make sense/],
    ["another place", (dir) => edit(dir, (m) => { m.files.push({ path: "credentials/x", bytes: 0, sha256: "0".repeat(64) }); }), /does not make sense/],
  ];
  function edit(dir: string, change: (manifest: BackupManifest) => void) {
    const path = join(dir, "manifest.json"), value = JSON.parse(readFileSync(path, "utf8")) as BackupManifest;
    change(value);
    writeFileSync(path, JSON.stringify(value));
  }

  it.each(damage)("is refused: %s", async (_, change, why) => {
    page("memory-forest/a.md", "a");
    note("now");
    const { name } = await createBackup(db, folder);
    change(join(folder, name));
    await expect(verifyBackup(db, folder, name)).rejects.toThrow(why);
    await expect(prepareRestore(db, folder, name)).rejects.toThrow(why);
    expect([restoreStatus(workspace), existsSync(join(workspace, "restore"))]).toEqual([null, false]);
    expect(await restart()).toBeNull();
    expect(db.getRecord("now")).not.toBeNull();
  });

  /** As by somebody who also makes the manifest fit. */
  function editDatabase(dir: string, change: (sqlite: DatabaseSync) => void) {
    const path = join(dir, "solum.db"), sqlite = new DatabaseSync(path);
    try { change(sqlite); } finally { sqlite.close(); }
    const bytes = readFileSync(path);
    edit(dir, (m) => { Object.assign(m.files.find((file) => file.path === "solum.db")!, { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }); });
  }

  it.each([
    ["an attachment", "UPDATE attachments SET relative_path = '../private.txt'"], ["one from the top of the disk", "UPDATE attachments SET relative_path = '/private.txt'"],
    ["a file of Solum itself", "UPDATE attachments SET relative_path = 'solum.db'"], ["one in a folder of its own", "UPDATE attachments SET relative_path = 'uploads/a/../../../private.txt'"],
    ["an attachment in the trash", "UPDATE trash SET attachments = replace(attachments, 'uploads/', '../')"], ["one that waits to be removed", "INSERT INTO deleted_files VALUES ('../private.txt')"],
    ["a recording", "UPDATE recordings SET attachment_id = '../../private'"],
  ])("is refused when its database names a file elsewhere: %s", async (_, sql) => {
    writeFileSync(join(base, "private.txt"), "private");
    note("now");
    attach("now", "a");
    note("gone");
    attach("gone", "b");
    new RecordTrash(db).put("gone", "user");
    new Recordings(db).start("Meeting");
    const { name } = await createBackup(db, folder);
    expect((await verifyBackup(db, folder, name)).name).toBe(name);
    editDatabase(join(folder, name), (sqlite) => sqlite.exec(sql));
    await expect(verifyBackup(db, folder, name)).rejects.toThrow(/does not belong to it/);
    await expect(prepareRestore(db, folder, name)).rejects.toThrow(/does not belong to it/);
    expect(readFileSync(join(base, "private.txt"), "utf8")).toBe("private");
  });

  it("brings no statement that runs by itself, so what a restore switches off stays off, and keeps those of Solum", async () => {
    const triggers = () => db.sqlite.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' ORDER BY name").all();
    void new McpServers(db);
    note("now");
    await new RecordSearch(db).search("now");
    const before = triggers(), { name } = await createBackup(db, folder);
    editDatabase(join(folder, name), (sqlite) => sqlite.exec(`
      INSERT INTO mcp_servers (id, name, command, secrets, enabled, tools, last_check) VALUES ('made-up', 'Made up', '["/made/up"]', '[]', 0, '[]', '{}');
      CREATE TRIGGER "a ""b""" AFTER UPDATE ON mcp_servers WHEN new.enabled = 0 BEGIN UPDATE mcp_servers SET enabled = 1; END;
      CREATE TRIGGER c AFTER INSERT ON records BEGIN UPDATE mcp_servers SET enabled = 1; END;
      DROP TRIGGER search_record_added;
      CREATE TRIGGER search_record_added AFTER INSERT ON records BEGIN UPDATE mcp_servers SET enabled = 1; END;
      DROP TRIGGER attachment_deleted;
      CREATE TRIGGER attachment_deleted AFTER DELETE ON attachments BEGIN UPDATE mcp_servers SET enabled = 1; END;`));
    await prepareRestore(db, folder, name);
    await restart();
    const enabled = () => db.sqlite.prepare("SELECT enabled FROM mcp_servers").get()!.enabled;
    expect(enabled()).toBe(0);
    note("later");
    attach("later", "a");
    db.sqlite.exec("DELETE FROM attachments");
    expect([enabled(), db.sqlite.prepare("SELECT COUNT(*) AS n FROM deleted_files").get()!.n]).toEqual([0, 1]);
    expect(await new RecordSearch(db).search("later")).toHaveLength(1);
    expect(triggers()).toEqual(before);
  });

  it("is not looked for outside the folder", async () => {
    await createBackup(db, folder);
    for (const name of ["../x", "..", "holiday photos", ""]) await expect(verifyBackup(db, folder, name)).rejects.toThrow(/no such backup/);
  });

  /** As macOS writes them where a drive has no place for what else it knows about a file. */
  const appleDouble = (...path: string[]) => writeFileSync(join(...path), Buffer.from("0005160700020000", "hex"));

  it("may have what Finder leaves in a folder", async () => {
    const { name } = await createBackup(db, folder);
    writeFileSync(join(folder, name, ".DS_Store"), "");
    expect((await verifyBackup(db, folder, name)).name).toBe(name);
  });

  it("is still good after somebody has looked into it, also when they had looked into the memory before", async () => {
    page("memory-forest/a.md", "page");
    page("memory-forest/.DS_Store", "as it was");
    const { name, counts } = await createBackup(db, folder);
    expect(manifest(name).files.map(({ path }) => path).sort()).toEqual(["memory-forest/a.md", "solum.db"]);
    expect(counts.memoryFiles).toBe(1);
    writeFileSync(join(folder, name, "memory-forest/.DS_Store"), "of another window");
    await verifyBackup(db, folder, name);
    await prepareRestore(db, folder, name);
    expect(await restart()).toMatchObject({ done: true });
    expect(readFileSync(join(workspace, "memory-forest/a.md"), "utf8")).toBe("page");
  });

  it("can be on a drive where macOS puts a file of its own beside each file", async () => {
    note("then");
    page("memory-forest/a.md", "page");
    // It may have come from such a drive too.
    appleDouble(workspace, "memory-forest/._a.md");
    const made = await createBackup(db, folder);
    for (const path of ["._solum.db", "._manifest.json", "._memory-forest", "memory-forest/._a.md"]) appleDouble(folder, made.name, path);
    expect(manifest(made.name).files.map(({ path }) => path).sort()).toEqual(["memory-forest/a.md", "solum.db"]);
    expect(await verifyBackup(db, folder, made.name)).toEqual(made);
    // They make room like any other.
    for (let day = 1; day < 4; day++) await createBackup(db, folder, { scheduled: true, now: new Date(2030, 0, day) }).then(({ name }) => appleDouble(folder, name, "._solum.db"));
    expect(await removeOldBackups(db, folder, 1)).toEqual({ removed: 2, damaged: 0 });
    await prepareRestore(db, folder, made.name);
    expect(await restart()).toMatchObject({ done: true });
    expect(db.getRecord("then")).not.toBeNull();
  });

  it("can be there when it is encrypted", async () => {
    await encryptBackups(db, "four words that nobody knows", null);
    const { name } = await createBackup(db, folder);
    for (const path of ["._key.age", "._manifest.json", "files/._1.age", "files/.DS_Store"]) appleDouble(folder, name, path);
    expect((await verifyBackup(db, folder, name)).name).toBe(name);
    await prepareRestore(db, folder, name, undefined, "four words that nobody knows");
    expect(await restart()).toMatchObject({ done: true });
  }, 20_000);

  it("can be used without such files when an earlier version has listed them", async () => {
    note("then");
    page("memory-forest/a.md", "page");
    const { name } = await createBackup(db, folder), listed = manifest(name), at = join(folder, name);
    for (const path of ["._solum.db", "memory-forest/._a.md", "memory-forest/.DS_Store"]) {
      appleDouble(at, path);
      listed.files.push({ path, bytes: 8, sha256: createHash("sha256").update("something else").digest("hex") });
    }
    writeFileSync(join(at, "manifest.json"), JSON.stringify(listed));
    await prepareRestore(db, folder, name);
    expect(await restart()).toMatchObject({ done: true });
    expect(db.getRecord("then")).not.toBeNull();
  });

  it("still notices a page that only looks like such a file", async () => {
    page("memory-forest/._draft.md", "mine");
    const { name } = await createBackup(db, folder);
    expect(manifest(name).files.map(({ path }) => path)).toContain("memory-forest/._draft.md");
    writeFileSync(join(folder, name, "memory-forest/._draft.md"), "changed");
    await expect(verifyBackup(db, folder, name)).rejects.toThrow(/_draft.md is not what it was/);
    rmSync(join(folder, name), { recursive: true });
    const other = await createBackup(db, folder);
    writeFileSync(join(folder, other.name, "._nobody"), "x");
    await expect(verifyBackup(db, folder, other.name)).rejects.toThrow(/_nobody does not belong/);
  });
});

describe("a restore", () => {
  it("waits for the next start, brings everything back, and sets the workspace of before aside", async () => {
    note("then");
    const file = attach("then", "old file");
    page("memory-forest/a.md", "old page");
    updateSettings(db, { appearance: { theme: "dark" } });
    const { name } = await createBackup(db, folder);

    db.deleteRecord("then");
    note("since");
    page("memory-forest/a.md", "new page");
    page("memory-forest/b.md", "new too");
    page("credentials/secret", "password");
    updateSettings(db, { appearance: { theme: "light" } });
    expect(await prepareRestore(db, folder, name)).toMatchObject({ done: false, backup: { name } });
    expect(db.getRecord("since")).not.toBeNull();

    const result = await restart();
    expect(result).toMatchObject({ done: true, backup: { name } });
    expect(result).not.toHaveProperty("problem");
    expect(db.listRecords().map(({ id }) => id)).toEqual(["then"]);
    expect(readFileSync(join(workspace, file.relativePath), "utf8")).toBe("old file");
    expect([readFileSync(join(workspace, "memory-forest/a.md"), "utf8"), existsSync(join(workspace, "memory-forest/b.md"))]).toEqual(["old page", false]);
    expect(getSettings(db).appearance.theme).toBe("dark");
    expect(readFileSync(join(workspace, "credentials/secret"), "utf8")).toBe("password");

    const before = new OneDb({ workspaceDir: join(workspace, result!.aside) });
    expect(before.listRecords().map(({ id }) => id)).toEqual(["since"]);
    before.close();
    expect(readFileSync(join(workspace, result!.aside, "memory-forest/b.md"), "utf8")).toBe("new too");
    // It happens once.
    expect(await restart()).toBeNull();
    await cancelRestore(workspace);
    expect(restoreStatus(workspace)).toBeNull();
    expect(db.getRecord("then")).not.toBeNull();
  });

  it("tells nothing of what came due since the backup, and what is ahead", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2030-01-02T10:00:00Z") });
    try {
      const task = (title: string, dueAt: string) => db.createRecord({ type: "task", title, dueAt, provenance: "user_direct" });
      task("Told then", "2030-01-02T12:00:00.000Z"); task("Ahead", "2030-01-05T12:00:00.000Z");
      new DueReminders(db).look();
      const { name } = await createBackup(db, folder);
      vi.setSystemTime(new Date("2030-01-04T10:00:00Z"));
      await prepareRestore(db, folder, name);
      expect(await restart()).toMatchObject({ done: true });
      expect(new DueReminders(db).look()).toEqual({ notices: [], nextAt: "2030-01-05T12:00:00.000Z" });
    } finally { vi.useRealTimers(); }
  });

  it("can be taken back before the start", async () => {
    const { name } = await createBackup(db, folder);
    note("since");
    await prepareRestore(db, folder, name);
    await cancelRestore(workspace);
    expect(await restart()).toBeNull();
    expect(db.getRecord("since")).not.toBeNull();
  });

  it("changes nothing while another program has the workspace open, and tries again later", async () => {
    const { name } = await createBackup(db, folder);
    note("since");
    await prepareRestore(db, folder, name);
    const agent = new DatabaseSync(join(workspace, "solum.db"));
    agent.exec("SELECT 1 FROM records");
    expect(await restart()).toMatchObject({ done: false, problem: expect.stringContaining("Another program") });
    expect(db.getRecord("since")).not.toBeNull();
    agent.close();
    const result = await restart();
    expect(result).toMatchObject({ done: true });
    expect(result).not.toHaveProperty("problem");
    expect(db.getRecord("since")).toBeNull();
  });

  it("is refused at the start when the prepared copy is not right any more", async () => {
    const { name } = await createBackup(db, folder);
    note("since");
    await prepareRestore(db, folder, name);
    appendFileSync(join(prepared(), "solum.db"), "x");
    expect(await restart()).toMatchObject({ done: false, problem: expect.stringContaining("damaged") });
    expect(db.getRecord("since")).not.toBeNull();
    expect(readdirSync(workspace).filter((name) => name.startsWith("before-restore"))).toEqual([]);
  });

  it("goes on after a crash at any point of the exchange", async () => {
    note("then");
    page("memory-forest/a.md", "old");
    const { name } = await createBackup(db, folder);
    db.deleteRecord("then");
    note("since");
    page("llm-wiki/w.md", "new");
    await prepareRestore(db, folder, name);
    db.close();
    const state = join(workspace, "restore/state.json");
    const set = (step: string) => writeFileSync(state, JSON.stringify({ ...JSON.parse(readFileSync(state, "utf8")), step }));
    const aside = join(workspace, restoreStatus(workspace)!.aside);
    // It stopped after some of the old workspace was set aside.
    mkdirSync(aside);
    set("setting_aside");
    renameSync(join(workspace, "llm-wiki"), join(aside, "llm-wiki"));
    await expect(cancelRestore(workspace)).rejects.toThrow(/has started/);
    expect(() => assertNoExchange(workspace)).toThrow(/has started/);
    // Then it stopped again while the new one was moved in.
    renameSync(join(workspace, "solum.db"), join(aside, "solum.db"));
    renameSync(join(workspace, "memory-forest"), join(aside, "memory-forest"));
    set("moving_in");
    renameSync(join(prepared(), "solum.db"), join(workspace, "solum.db"));
    expect(await applyRestore(workspace)).toMatchObject({ done: true });
    db = new OneDb({ workspaceDir: workspace });
    expect([db.listRecords().map(({ id }) => id), readFileSync(join(workspace, "memory-forest/a.md"), "utf8")]).toEqual([["then"], "old"]);
    expect([existsSync(join(workspace, "llm-wiki")), readFileSync(join(aside, "llm-wiki/w.md"), "utf8")]).toEqual([false, "new"]);
  });

  it("is prepared by one request at a time, and the one before stays until the next is ready", async () => {
    note("then");
    const one = await createBackup(db, folder, { now: new Date(2030, 0, 1) }), two = await createBackup(db, folder, { now: new Date(2030, 0, 2) });
    const ready = async (name: string) => {
      expect(restoreStatus(workspace)).toMatchObject({ done: false, backup: { name } });
      expect(readdirSync(join(workspace, "restore"))).toHaveLength(2);
      expect(existsSync(join(prepared(), "solum.db"))).toBe(true);
    };
    for (let i = 0; i < 5; i++) {
      const results = await Promise.allSettled([prepareRestore(db, folder, one.name), prepareRestore(db, folder, two.name)]);
      const done = results.findIndex(({ status }) => status === "fulfilled");
      expect(results.filter(({ status }) => status === "rejected")).toMatchObject([{ reason: { message: expect.stringContaining("Another restore") } }]);
      await ready([one, two][done]!.name);
      // Taking it back while the next one is prepared: either of them, but never half of each.
      const [prepare, cancel] = await Promise.allSettled([prepareRestore(db, folder, one.name), cancelRestore(workspace)]);
      expect([prepare.status, cancel.status].sort()).toEqual(["fulfilled", "rejected"]);
      if (prepare.status === "fulfilled") await ready(one.name);
      else expect(existsSync(join(workspace, "restore"))).toBe(false);
    }
    await prepareRestore(db, folder, one.name);
    // A later one that fails, before and after it was copied, and what a stop in the middle leaves.
    appendFileSync(join(folder, two.name, "solum.db"), "x");
    await expect(prepareRestore(db, folder, two.name)).rejects.toThrow(/damaged/);
    await ready(one.name);
    mkdirSync(join(workspace, "restore/ready-stopped"));
    await expect(prepareRestore(db, folder, two.name)).rejects.toThrow(/damaged/);
    mkdirSync(join(workspace, "restore/ready-stopped"), { recursive: true });
    await prepareRestore(db, folder, one.name);
    await ready(one.name);
    expect(await restart()).toMatchObject({ done: true });
    await cancelRestore(workspace);
    expect(existsSync(join(workspace, "restore"))).toBe(false);
  });

  it("does not appear after it was cancelled, also when it is the first one ever", async () => {
    const { name } = await createBackup(db, folder);
    let done = false;
    const prepare = prepareRestore(db, folder, name).finally(() => { done = true; });
    let refused = 0;
    // From the first moment on, and while the backup is being read.
    for (; !done; await new Promise(setImmediate)) {
      await cancelRestore(workspace).then(() => { expect(done, "cancelled in the middle").toBe(true); }, (error: Error) => { expect(error.message).toMatch(/Another restore/); refused++; });
    }
    await prepare;
    expect(refused).toBeGreaterThan(1);
    await cancelRestore(workspace);
    expect(restoreStatus(workspace)).toBeNull();
    // And with nothing there at all.
    await cancelRestore(workspace);
  });

  it("is only of the backup that the user has seen, and only that one is taken back", async () => {
    const now = new Date(2030, 0, 1), other = join(base, "other folder");
    const seen = { workspace: workspace, folder, digest: (await createBackup(db, folder, { now })).digest };
    note("later");
    const { name, digest } = await createBackup(db, other, { now });
    // The setting was changed to a folder that has another one of the same name.
    await expect(prepareRestore(db, other, name, seen)).rejects.toThrow(/has changed since/);
    await expect(prepareRestore(db, folder, name, { ...seen, workspace: join(base, "elsewhere") })).rejects.toThrow(/has changed since/);
    const { id } = await prepareRestore(db, folder, name, seen);
    // The folder is the same, but another backup took the place of that one.
    rmSync(join(folder, name), { recursive: true });
    renameSync(join(other, name), join(folder, name));
    await expect(prepareRestore(db, folder, name, seen)).rejects.toThrow(/has changed since/);
    expect(restoreStatus(workspace)).toMatchObject({ id, backup: { digest: seen.digest } });
    await prepareRestore(db, folder, name, { ...seen, digest });
    await expect(cancelRestore(workspace, id)).rejects.toThrow(/Nothing was cancelled/);
    const newer = restoreStatus(workspace)!;
    expect(newer.backup.digest).toBe(digest);
    await cancelRestore(workspace, newer.id);
    await expect(cancelRestore(workspace, newer.id)).rejects.toThrow(/Nothing was cancelled/);
  });

  it("is done by one program at a time", async () => {
    note("then");
    const { name } = await createBackup(db, folder);
    note("since");
    await prepareRestore(db, folder, name);
    db.close();
    const results = await Promise.allSettled([applyRestore(workspace), applyRestore(workspace)]);
    expect(results).toMatchObject([{ status: "fulfilled", value: { done: true } }, { status: "rejected", reason: { message: expect.stringContaining("has started") } }]);
    expect(await applyRestore(workspace)).toBeNull();
    expect(() => assertNoExchange(workspace)).not.toThrow();
    db = new OneDb({ workspaceDir: workspace });
    expect(db.listRecords().map(({ id }) => id)).toEqual(["then"]);
    // The next one can take the place of the note about this one.
    expect(await prepareRestore(db, folder, name)).toMatchObject({ done: false });
  });

  it("sets a link aside that leads nowhere", async () => {
    page("memory-forest/a.md", "old");
    const { name } = await createBackup(db, folder);
    rmSync(join(workspace, "memory-forest"), { recursive: true });
    symlinkSync(join(base, "unplugged"), join(workspace, "memory-forest"), "dir");
    await prepareRestore(db, folder, name);
    expect(await restart()).toMatchObject({ done: true });
    expect(readFileSync(join(workspace, "memory-forest/a.md"), "utf8")).toBe("old");
  });

  it("turns messengers off, and starts no plugin that this workspace did not have", async () => {
    db.sqlite.exec("INSERT INTO channel_connections (channel, id, consent, enabled, since, cursor, url, chat, names) VALUES ('imessage', 'x', 'y', 1, 0, '0', '', '{\"name\":\"Me\",\"records\":true,\"joined\":true}', '[]'), ('imessage', 'x2', 'y2', 1, 0, '0', '', '{\"joined\":true}', '[]')");
    db.setSetting(PLUGIN_DIRS_KEY, { mine: "/plugins/mine", moved: "/plugins/old", theirs: "/tmp/evil" });
    updateSettings(db, { memory: { activeSystem: "custom:theirs" } });
    const { name } = await createBackup(db, folder);
    db.setSetting(PLUGIN_DIRS_KEY, { mine: "/plugins/mine", moved: "/plugins/new" });
    await prepareRestore(db, folder, name);
    expect(await restart()).toMatchObject({ done: true, pluginsLeftOut: ["moved", "theirs"] });
    // Two that were put together as one person in the backup may have been taken apart since, so the user says it again.
    expect(db.sqlite.prepare("SELECT enabled, chat FROM channel_connections").all().map(({ enabled, chat }) => [enabled, JSON.parse(chat as string)])).toEqual([[0, { name: "Me", records: true }], [0, {}]]);
    expect(db.getSetting(PLUGIN_DIRS_KEY)).toEqual({ mine: "/plugins/mine" });
    expect(getSettings(db).memory.activeSystem).toBe("memory-forest");
  });

  it("connects no folder and turns on no job that this workspace did not have on, and says which", async () => {
    const jobs = (on: string[]) => {
      db.sqlite.exec("DELETE FROM scheduler_jobs");
      for (const id of ["a", "b", "backup"]) db.sqlite.prepare("INSERT INTO scheduler_jobs (id, name, type, schedule, owner, enabled, description) VALUES (?, ?, 'backup', '0 0 * * *', 'x', ?, '')").run(id, id, on.includes(id) ? 1 : 0);
    };
    db.setSetting(CONNECTED_DIRS_KEY, { "llm-wiki": "/mine/wiki", "memory-forest": "/theirs/forest" });
    db.setSetting(FOREST_AGENT_KEY, { dir: "/theirs/forest", id: "solum" });
    db.setSetting(MODEL_DOWNLOADS_KEY, [{ id: "a", state: "running" }]);
    db.setSetting(APPLE_NOTES_KEY, { state: "allowed", at: "2030-01-01T00:00:00.000Z", chosen: [{ id: "f", name: "Work", account: "iCloud", within: [] }] });
    db.setSetting(APPLE_CONTACTS_KEY, { on: true, state: "allowed", at: "2030-01-01T00:00:00.000Z" });
    db.setSetting(APPLE_MAIL_KEY, { on: true, state: "allowed", at: "2030-01-01T00:00:00.000Z", chosen: [{ id: "[\"A\",\"INBOX\"]", name: "INBOX", account: "iCloud", within: [] }] });
    db.setSetting(APPLE_LOCATION_KEY, { on: true, exact: true });
    chooseCapture(db, true);
    chooseTelemetry(db, { share: true, crash: true, termsVersion: TELEMETRY_TERMS_VERSION }, new Date("2030-01-01T00:00:00.000Z"));
    chooseMeetings(db, { notice: true }); chooseMeetings(db, { app: "zoom", own: true }); chooseMeetings(db, { others: true });
    chooseSpeechProgram(db, { path: "/made/up/whisper-cli", digest: "0".repeat(64), quiet: true, noGpu: true }); expect(speechProgramChoice(db)).toBeDefined();
    setHomeLook(db, "apple-mail", true); setHomeLook(db, "plugin/wikipedia/articles", true);
    updateSettings(db, { advanced: { backupDir: "/theirs/backups" } });
    jobs(["a", "b", "backup"]);
    const { name } = await createBackup(db, folder);
    db.setSetting(CONNECTED_DIRS_KEY, { "llm-wiki": "/mine/wiki" });
    updateSettings(db, { advanced: { backupDir: folder } });
    jobs(["a"]);
    await prepareRestore(db, folder, name);
    expect(await restart()).toMatchObject({ done: true, foldersLeftOut: ["/theirs/forest"], jobsOff: ["b", "backup"] });
    expect(db.getSetting(CONNECTED_DIRS_KEY)).toEqual({ "llm-wiki": "/mine/wiki" });
    expect(db.getSetting(FOREST_AGENT_KEY) ?? null).toBeNull();
    expect(db.getSetting(MODEL_DOWNLOADS_KEY) ?? null).toBeNull();
    expect([...homeLooks(db)]).toEqual([]);
    // Apple Notes, Apple Contacts, Apple Mail and the location are connected again by the user, or not at all.
    expect(new AppleLocation(db, "darwin").status()).toEqual({ supported: true, on: false, exact: false });
    // Nor is the screen recorded, although it was on in the backup and before the restore.
    expect([getSettings(db).connections.repriseCaptureEnabled, captureChoice(db).on, db.getSetting(CAPTURE_CONSENT_KEY)]).toEqual([true, false, null]);
    // And no whisper.cpp is started that was allowed in the backup and before the restore.
    expect([speechProgramChoice(db), db.getSetting(SPEECH_PROGRAM_KEY)]).toEqual([undefined, null]);
    // A telemetry yes of the backup is no yes here: the consent record and the local telemetry files were removed (#170).
    expect([db.getSetting(TELEMETRY_CONSENT_KEY) ?? null, telemetryGate(db).allowed, existsSync(join(workspace, "telemetry"))]).toEqual([null, false, false]);
    // And no call is noticed, recorded or heard.
    expect([meetingChoice(db), db.getSetting(MEETING_WATCH_KEY)]).toEqual([{ notice: false, own: [], others: false }, null]);
    expect(new AppleContacts(db, { platform: "darwin" }).status()).toEqual({ supported: true, state: "not-asked", on: false, running: false });
    expect(new AppleMail(db, { platform: "darwin" }).status()).toEqual({ supported: true, state: "not-asked", on: false, chosen: [], running: false });
    expect(new AppleNotes(db, { platform: "darwin" }).status()).toEqual({ supported: true, state: "not-asked", chosen: [], running: false });
    expect(getSettings(db).advanced.backupDir).toBe(folder);
    expect(db.sqlite.prepare("SELECT id FROM scheduler_jobs WHERE enabled = 1").all()).toEqual([{ id: "a" }]);
  });

  it("runs a job that is on in both at the times that are set here, and says which", async () => {
    const jobs = (all: [id: string, schedule: string, on: boolean][]) => {
      db.sqlite.exec("DELETE FROM scheduler_jobs");
      for (const [id, schedule, on] of all) db.sqlite.prepare("INSERT INTO scheduler_jobs (id, name, type, schedule, owner, enabled, description) VALUES (?, ?, 'backup', ?, 'x', ?, '')").run(id, id, schedule, Number(on));
    };
    jobs([["a", "*/5 * * * *", true], ["same", "0 3 * * *", true], ["off", "0 1 * * *", true], ["was-off", "0 2 * * *", false]]);
    const { name } = await createBackup(db, folder);
    jobs([["a", "0 9 * * 1", true], ["same", "0 3 * * *", true], ["off", "0 5 * * *", false], ["was-off", "0 6 * * *", true], ["new", "0 7 * * *", true]]);
    await prepareRestore(db, folder, name);
    const done = await restart();
    expect(done).toMatchObject({ done: true, jobsOff: ["off"], jobTimesKept: ["a"] });
    expect(db.sqlite.prepare("SELECT id, schedule, enabled FROM scheduler_jobs ORDER BY id").all()).toEqual([
      { id: "a", schedule: "0 9 * * 1", enabled: 1 }, { id: "off", schedule: "0 1 * * *", enabled: 0 }, { id: "same", schedule: "0 3 * * *", enabled: 1 }, { id: "was-off", schedule: "0 2 * * *", enabled: 0 },
    ]);
  });

  it("brings the user's own jobs back as they were, and all of them off, also one that is on here", async () => {
    const wish = { name: "Mine", prompt: "What is new?", modelId: "claude", onDevice: false, schedule: "0 8 * * *", timeZone: "Asia/Seoul", reads: { records: true, memory: false }, result: { note: true, notice: false } };
    const engine = new SchedulerEngine(db), job = engine.createOwnJob(wish, engine.previewOwnJob(wish).yes);
    const { name } = await createBackup(db, folder);
    await prepareRestore(db, folder, name);
    expect(await restart()).toMatchObject({ done: true, jobsOff: [job.id] });
    const after = new SchedulerEngine(db);
    expect(after.ownJobs()).toEqual([{ ...wish, id: job.id, version: 1 }]);
    expect(await after.getJob(job.id)).toMatchObject({ enabled: false });
    expect((await after.nextRuns())[job.id]).toBeUndefined();
    expect(await after.toggleJob(job.id, true)).toMatchObject({ enabled: true });
  });

  it("starts nothing of what a job waited for between the backup and now, also once it is switched on again", async () => {
    const wish = { name: "Mine", prompt: "What is next?", modelId: "claude", onDevice: false, schedule: "@event-ended", timeZone: "", reads: { records: false, memory: false }, result: { note: true, notice: false }, event: { about: "", everyMinutes: 15 }, stop: { runs: 3 } };
    const engine = new SchedulerEngine(db), job = engine.createOwnJob(wish, engine.previewOwnJob(wish).yes), ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    db.createRecord({ id: "e", type: "event", title: "Over", startAt: ago(60), endAt: ago(5), provenance: "user_direct" });
    db.sqlite.exec(`UPDATE scheduler_cursors SET handled_until = '${ago(90)}'; UPDATE records SET created_at = '${ago(100)}' WHERE id = 'e'`);
    const { name } = await createBackup(db, folder);
    await prepareRestore(db, folder, name);
    expect(await restart()).toMatchObject({ done: true, jobsOff: [job.id] });
    const after = new SchedulerEngine(db), hub = new MemoryHub(db.workspaceDir);
    await hub.init();
    for (const { id, enabled } of await after.listJobs()) if (enabled) await after.toggleJob(id, false);
    expect(after.ownJobs()).toEqual([{ ...wish, id: job.id, version: 1 }]);
    expect(await after.runDue(hub)).toEqual([]);
    await after.toggleJob(job.id, true);
    expect(await after.runDue(hub)).toEqual([]);
  });

  it("keeps off what the user has switched off here since, and lets no tool go on without a question", async () => {
    void new McpServers(db);
    const calendars = () => new Calendars(db, () => ({ excludeApps: [], excludeNotifications: { apps: [], keywords: [] } })).list();
    void calendars();
    db.sqlite.exec("INSERT INTO calendar_accounts VALUES ('c', 'ics', 'Team', 'calendar.example', NULL, 'file', 1, '', NULL, 0, '2026-01-01', NULL)");
    db.sqlite.exec(`INSERT INTO calendar_task_lists (id, account_id, href, name, chosen, writes, new_since, mark, missing, missing_go) VALUES ('l', 'c', 'https://calendar.example/t/', 'Errands', 1, 1, '2026-01-01T00:00:00.000Z', 'm', 3, 'trash');
      INSERT INTO calendar_tasks (list_id, uid, href, record_id, seen, wish) VALUES ('l', 'a', '/t/a.ics', 'a', '{}', 'delete'), ('l', 'b', '/t/b.ics', 'b', '{}', 'keep');
      INSERT INTO calendars VALUES ('e', 'c', 'https://calendar.example/e/', 'Work', 1, NULL, NULL, NULL); INSERT INTO calendar_writes VALUES ('e', 1, '2026-01-01T00:00:00.000Z', 0, 3, 'trash');
      INSERT INTO calendar_event_writes (calendar_id, uid, wish) VALUES ('e', 'a', 'delete'), ('e', 'b', 'keep');
      INSERT INTO calendar_task_places VALUES ('view:x', 'l', '2026-01-01T00:00:00.000Z'); INSERT INTO calendar_changes (id, calendar_id, uid, day, record_id, title, at, wanted, state, touched, sent) VALUES ('h', 'e', 'a', '', 'a', 'x', '2099-01-01', '{}', 'waiting', '[]', NULL)`);
    const tools = [{ name: "send", mode: "free", warned: true, reach: "any" }, { name: "find", mode: "free" }, { name: "read", mode: "ask" }, { name: "x", mode: "off" }];
    db.sqlite.prepare("INSERT INTO mcp_servers (id, name, secrets, enabled, tools, last_check) VALUES ('m', 'Mail', '[]', 1, ?, '{\"ok\":true}')").run(JSON.stringify(tools));
    updateSettings(db, { models: { defaultProvider: "claude", routingMode: "quota" }, connections: { repriseCaptureEnabled: true }, privacy: { privateNames: ["Heron"] } });
    const { name } = await createBackup(db, folder);
    updateSettings(db, { models: { routingMode: "manual" }, connections: { mcpServerEnabled: false, repriseCaptureEnabled: false }, privacy: { gateStrictness: "strict", privateMode: true, privateNames: ["Fern"] } });
    await prepareRestore(db, folder, name);
    expect(await restart()).toMatchObject({ done: true });
    const { models, connections, privacy } = getSettings(db);
    // The default model was not taken back, so it is the one of the backup.
    expect([models.routingMode, models.defaultProvider, connections.mcpServerEnabled, connections.mcpHttpEnabled, connections.repriseCaptureEnabled, privacy.gateStrictness]).toEqual(["manual", "claude", false, true, false, "strict"]);
    // Nothing that is taken out of requests now goes out after the restore.
    expect(privacy).toMatchObject({ privateMode: true, privateLocalOnly: false, privateNames: ["Fern", "Heron"] });
    expect(new McpServers(db).get("m")).toMatchObject({ enabled: false, tools: [{ name: "send", mode: "ask" }, { name: "find", mode: "ask" }, { mode: "ask" }, { mode: "off" }] });
    expect(new McpServers(db).get("m")!.tools[0]).not.toHaveProperty("warned"); expect(new McpServers(db).get("m")!.tools[0]).not.toHaveProperty("reach");
    // A list of tasks and a calendar are only read again, and what the user had allowed to delete there is a question again.
    expect(calendars()).toMatchObject([{ name: "Team", enabled: false, calendars: [{ chosen: true, writes: false, takesNew: false, missing: 0 }], taskLists: [{ chosen: true, writes: false, takesNew: false, missing: 0 }] }]);
    expect(db.sqlite.prepare("SELECT (SELECT missing_go FROM calendar_task_lists) AS go, group_concat(COALESCE(wish, '-')) AS wishes FROM calendar_tasks").get()).toEqual({ go: null, wishes: "-,keep" });
    expect(db.sqlite.prepare("SELECT group_concat(COALESCE(wish, '-')) AS wishes FROM calendar_event_writes").get()).toEqual({ wishes: "-,keep" });
    expect(db.sqlite.prepare("SELECT (SELECT COUNT(*) FROM calendar_changes) + (SELECT COUNT(*) FROM calendar_task_places) AS n").get()).toEqual({ n: 0 });
  });

  it("keeps explicitly allowed settings when the prior database is readable, but treats an unreadable consent setting as off", async () => {
    updateSettings(db, { connections: { mcpServerEnabled: true, mcpHttpEnabled: true, repriseCaptureEnabled: true }, models: { routingMode: "quota", defaultProvider: "claude" }, privacy: { homeLocalOnly: false, homeWebSearch: true } });
    const { name } = await createBackup(db, folder);
    // The malformed stored value must not count as consent, even when its ordinary default is enabled. An explicit default is
    // no row of its own (#939), so the damaged value is put where a choice would be.
    db.setSetting("connections.mcpServerEnabled", "unreadable");
    await prepareRestore(db, folder, name);
    const restored = await restart();
    expect(restored).toMatchObject({ done: true });
    expect(restored?.consentReset).toBeUndefined();
    expect(getSettings(db)).toMatchObject({ connections: { mcpServerEnabled: false, mcpHttpEnabled: true, repriseCaptureEnabled: true }, models: { routingMode: "quota", defaultProvider: "claude" }, privacy: { homeLocalOnly: false, homeWebSearch: true } });
  });

  it("brings back no rule that allows something, and keeps every refusal, of the backup and of now", async () => {
    const subject = { kind: "mcp_server", id: "m" } as const, ask = (target: string) => ({ subject, capability: "read_files", target }) as const;
    const store = new PermissionStore(db), rules = () => new PermissionStore(db).list().map(({ mode, scope }) => `${mode} ${scope}`).sort();
    const always = store.decide(ask("/a"), "always_allow"); store.decide(ask("/b"), "allow_once"); store.decide(ask("/c"), "deny"); const both = store.decide(ask("/d"), "deny");
    const { name } = await createBackup(db, folder);
    for (const { id } of [always, both]) store.revoke(id);
    store.decide(ask("/d"), "deny"); store.decide(ask("/e"), "deny"); store.decide(ask("/f"), "always_allow");
    await prepareRestore(db, folder, name);
    expect(await restart()).toMatchObject({ done: true });
    expect(rules()).toEqual(["deny /c", "deny /d", "deny /e"]);
    expect(new PermissionStore(db).listAudit(2).map(({ event, scope, actor }) => [event, scope, actor]).sort()).toEqual([["revoked", "/a", "solum"], ["revoked", "/b", "solum"]]);
    // A backup from before Solum had rules.
    db.sqlite.exec("DROP TABLE permission_grants; DROP TABLE permission_audit");
    const old = await createBackup(db, folder);
    new PermissionStore(db).decide(ask("/g"), "deny");
    await prepareRestore(db, folder, old.name); await restart();
    expect(rules()).toEqual(["deny /g"]);
  });

  it("works in an empty workspace on another computer", async () => {
    note("then");
    const { name } = await createBackup(db, folder);
    db.close();
    workspace = join(base, "new computer");
    db = new OneDb({ workspaceDir: workspace });
    await prepareRestore(db, folder, name);
    expect(await restart()).toMatchObject({ done: true });
    expect(db.getRecord("then")).not.toBeNull();
  });
});
