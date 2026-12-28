import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { getSettings, updateSettings } from "../settings/settings.js";
import { createBackup, listBackups, PLUGIN_DIRS_KEY, removeOldBackups, verifyBackup, type BackupManifest, type BackupSummary } from "./backup.js";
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
const restart = async () => { db.close(); const result = await applyRestore(workspace); db = new OneDb({ workspaceDir: workspace }); return result; };

describe("a backup", () => {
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
      expect(counts.records).toBeGreaterThan(28);
      expect(leftOut.length + counts.attachments).toBeGreaterThan(28);
    }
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
    expect(await removeOldBackups(db, folder, 2)).toBe(1);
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
    expect(await removeOldBackups(db, folder, 2)).toBe(2);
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

  it("is not looked for outside the folder", async () => {
    await createBackup(db, folder);
    for (const name of ["../x", "..", "holiday photos", ""]) await expect(verifyBackup(db, folder, name)).rejects.toThrow(/no such backup/);
  });

  it("may have what Finder leaves in a folder", async () => {
    const { name } = await createBackup(db, folder);
    writeFileSync(join(folder, name, ".DS_Store"), "");
    expect((await verifyBackup(db, folder, name)).name).toBe(name);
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
    appendFileSync(join(workspace, "restore/ready/solum.db"), "x");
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
    const { renameSync } = await import("node:fs");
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
    renameSync(join(workspace, "restore/ready/solum.db"), join(workspace, "solum.db"));
    expect(await applyRestore(workspace)).toMatchObject({ done: true });
    db = new OneDb({ workspaceDir: workspace });
    expect([db.listRecords().map(({ id }) => id), readFileSync(join(workspace, "memory-forest/a.md"), "utf8")]).toEqual([["then"], "old"]);
    expect([existsSync(join(workspace, "llm-wiki")), readFileSync(join(aside, "llm-wiki/w.md"), "utf8")]).toEqual([false, "new"]);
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
    db.sqlite.exec("INSERT INTO channel_connections (channel, id, consent, enabled, since, cursor, url, chat, names) VALUES ('imessage', 'x', 'y', 1, 0, '0', '', '{}', '[]')");
    db.setSetting(PLUGIN_DIRS_KEY, { mine: "/plugins/mine", moved: "/plugins/old", theirs: "/tmp/evil" });
    updateSettings(db, { memory: { activeSystem: "custom:theirs" } });
    const { name } = await createBackup(db, folder);
    db.setSetting(PLUGIN_DIRS_KEY, { mine: "/plugins/mine", moved: "/plugins/new" });
    await prepareRestore(db, folder, name);
    expect(await restart()).toMatchObject({ done: true, pluginsLeftOut: ["moved", "theirs"] });
    expect(db.sqlite.prepare("SELECT enabled FROM channel_connections").get()!.enabled).toBe(0);
    expect(db.getSetting(PLUGIN_DIRS_KEY)).toEqual({ mine: "/plugins/mine" });
    expect(getSettings(db).memory.activeSystem).toBe("memory-forest");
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
