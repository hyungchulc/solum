import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  backupDirectory, createBackup, getBackupSettings, listBackups, OneDb, previewRestore, pruneBackups, restoreBackup, saveBackupSettings,
  verifyBackup,
} from "../index.js";

let base: string;
let workspace: string;
let db: OneDb;

beforeEach(async () => {
  // Spaces and non-ASCII characters in the path.
  base = await mkdtemp(path.join(os.tmpdir(), "solum backup 백업 "));
  workspace = path.join(base, "작업 공간");
  db = new OneDb({ workspaceDir: workspace });
});

afterEach(async () => {
  try { db.close(); } catch { /* closed */ }
  await rm(base, { recursive: true, force: true });
});

async function fill() {
  const record = db.createRecord({ type: "task", title: "백업 메모", body: "hello", provenance: "user_direct" });
  db.addAttachment({ recordId: record.id, name: "그림 1.png", mimeType: "image/png", bytes: new Uint8Array([1, 2, 3, 4]) });
  db.setSetting("general.language", "ko");
  await mkdir(path.join(workspace, "memory-forest", "04-stm"), { recursive: true });
  await writeFile(path.join(workspace, "memory-forest", "04-stm", "note.md"), "# Memory page\n");
  await mkdir(path.join(workspace, "credentials"), { recursive: true });
  await writeFile(path.join(workspace, "credentials", "secret"), "pw");
  return record;
}

describe("workspace backup", () => {
  it("creates a backup with a manifest and checksums, verifies it, and leaves credentials out", async () => {
    await fill();
    const backup = await createBackup(db);
    expect(backup.manifest.formatVersion).toBe(1);
    expect(backup.manifest.counts).toMatchObject({ records: 1, attachments: 1, memoryPages: 1 });
    const paths = backup.manifest.files.map((file) => file.path);
    expect(paths).toContain("workspace/solum.db");
    expect(paths).toContain("workspace/memory-forest/04-stm/note.md");
    expect(paths.some((p) => p.includes("credentials"))).toBe(false);
    expect(backup.manifest.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256))).toBe(true);
    const verified = await verifyBackup(db, backup.id);
    expect(verified.problems).toEqual([]);
    expect(verified.ok).toBe(true);
    expect(backupDirectory(db)).toBe(path.join(workspace, "backups"));
    if (process.platform !== "win32") {
      expect((await stat(path.join(backup.path, "workspace", "solum.db"))).mode & 0o077).toBe(0);
    }
  });

  it("takes a consistent snapshot while another connection writes", async () => {
    await fill();
    const other = new DatabaseSync(db.dbPath);
    other.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE; UPDATE records SET title = 'written during backup'");
    // The backup finishes while the other connection still writes, and sees the state before that write.
    const backup = await createBackup(db);
    expect(other.prepare("SELECT COUNT(*) AS n FROM records WHERE title = 'written during backup'").get()).toEqual({ n: 1 });
    other.exec("COMMIT");
    other.close();
    expect((await verifyBackup(db, backup.id)).ok).toBe(true);
    const copy = new DatabaseSync(path.join(backup.path, "workspace", "solum.db"), { readOnly: true });
    expect((copy.prepare("SELECT COUNT(*) AS n FROM records WHERE title = 'written during backup'").get() as { n: number }).n).toBe(0);
    expect((copy.prepare("SELECT COUNT(*) AS n FROM records").get() as { n: number }).n).toBe(1);
    copy.close();
  });

  it("writes to a chosen folder and keeps only the chosen number of backups", async () => {
    await fill();
    const folder = path.join(base, "외장 백업 disk");
    saveBackupSettings(db, { directory: folder, keep: 2 });
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await createBackup(db, { kind: "scheduled", now: new Date(Date.UTC(2026, 11, 20 + i)) })).id);
    const { directory, backups } = await listBackups(db);
    expect(directory).toBe(folder);
    expect(backups.map((b) => b.id)).toEqual([ids[3], ids[2]]);
    expect(await pruneBackups(folder, 0)).toEqual([]);
  });

  it("refuses bad settings", () => {
    expect(() => saveBackupSettings(db, { keep: -1 })).toThrow();
    expect(() => saveBackupSettings(db, { schedule: "not cron" })).toThrow();
    expect(() => saveBackupSettings(db, { directory: "relative/path" })).toThrow();
    expect(getBackupSettings(db).keep).toBe(7);
  });

  it("detects a damaged or changed backup", async () => {
    await fill();
    const backup = await createBackup(db);
    const page = path.join(backup.path, "workspace", "memory-forest", "04-stm", "note.md");
    await writeFile(page, "# Changed\n");
    let result = await verifyBackup(db, backup.id);
    expect(result.ok).toBe(false);
    expect(result.problems.join(" ")).toMatch(/Changed|Checksum|Size/);

    const second = await createBackup(db);
    const file = path.join(second.path, "workspace", "solum.db");
    const bytes = await readFile(file);
    await writeFile(file, bytes.subarray(0, Math.floor(bytes.length / 2)));
    result = await verifyBackup(db, second.id);
    expect(result.ok).toBe(false);

    const third = await createBackup(db);
    await appendFile(path.join(third.path, "workspace", "extra.txt"), "x");
    expect((await verifyBackup(db, third.id)).ok).toBe(false);
    await expect(verifyBackup(db, "../../etc")).rejects.toThrow(/Unknown backup/);
  });

  it("refuses a manifest with a path that leaves the backup", async () => {
    await fill();
    const backup = await createBackup(db);
    const manifestPath = path.join(backup.path, "manifest.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    manifest.files[0].path = "workspace/../../outside";
    await writeFile(manifestPath, JSON.stringify(manifest));
    const result = await verifyBackup(db, backup.id);
    expect(result.ok).toBe(false);
    expect(result.problems.join(" ")).toContain("Unsafe path");
    manifest.formatVersion = 99;
    await writeFile(manifestPath, JSON.stringify(manifest));
    expect((await verifyBackup(db, backup.id)).problems.join(" ")).toContain("newer");
  });

  it("restores records, attachments, memory pages and settings after saving the current state", async () => {
    const record = await fill();
    const backup = await createBackup(db);
    db.updateRecord(record.id, { title: "changed" });
    db.createRecord({ type: "task", title: "later", body: "", provenance: "user_direct" });
    db.setSetting("general.language", "en");
    await writeFile(path.join(workspace, "memory-forest", "04-stm", "note.md"), "# Edited\n");
    await rm(path.join(workspace, "uploads"), { recursive: true, force: true });

    const preview = await previewRestore(db, backup.id);
    expect(preview.ok).toBe(true);
    expect(preview.current.records).toBe(2);
    await expect(restoreBackup(db, backup.id)).rejects.toThrow(/Confirm/);
    expect(db.listRecords().length).toBe(2);

    const result = await restoreBackup(db, backup.id, { confirm: true });
    expect(db.listRecords().map((r) => r.title)).toEqual(["백업 메모"]);
    expect(db.getSetting("general.language")).toBe("ko");
    expect(await readFile(path.join(workspace, "memory-forest", "04-stm", "note.md"), "utf8")).toBe("# Memory page\n");
    const [attachment] = db.listAttachments();
    expect([...(await readFile(path.join(workspace, attachment!.relativePath)))]).toEqual([1, 2, 3, 4]);
    // The state from before the restore is kept as a backup of its own.
    const safety = (await listBackups(db)).backups.find((b) => b.id === result.safetyBackup);
    expect(safety?.kind).toBe("before-restore");
    expect(safety?.counts?.records).toBe(2);
    expect(await readdir(workspace)).not.toContainEqual(expect.stringMatching(/^\.restore-/));
    // The database still takes writes.
    db.createRecord({ type: "task", title: "after", body: "", provenance: "user_direct" });
    expect(db.listRecords().length).toBe(2);
  });

  it("refuses a damaged backup without touching the workspace", async () => {
    await fill();
    const backup = await createBackup(db);
    db.createRecord({ type: "task", title: "keep me", body: "", provenance: "user_direct" });
    await writeFile(path.join(backup.path, "workspace", "memory-forest", "04-stm", "note.md"), "damaged");
    await expect(restoreBackup(db, backup.id, { confirm: true })).rejects.toThrow(/damaged/);
    expect(db.listRecords().map((r) => r.title).sort()).toEqual(["keep me", "백업 메모"]);
    expect((await listBackups(db)).backups.some((b) => b.kind === "before-restore")).toBe(false);
  });
});
