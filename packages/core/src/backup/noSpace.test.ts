import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DiskSpace, spacePauses, type DiskRoom } from "../db/diskSpace.js";
import { OneDb } from "../db/oneDb.js";
import { createBackup, workspaceBytes } from "./backup.js";
import { encryptBackups } from "./encryption.js";
import { applyRestore, prepareRestore, restoreStatus } from "./restore.js";

/** How many copies of a file still work. The one after them is cut off in the middle, as on a full disk. */
const disk = vi.hoisted(() => ({ copies: Infinity, made: 0 }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, copyFile: (async (from: string, to: string) => {
    if (disk.made++ < disk.copies) return fs.copyFile(from, to);
    const bytes = await fs.readFile(from);
    await fs.writeFile(to, bytes.subarray(0, bytes.length / 2));
    throw Object.assign(new Error("ENOSPC: no space left on device, copyfile"), { code: "ENOSPC" });
  }) as typeof fs.copyFile };
});

const GB = 1e9;
let base: string, workspace: string, folder: string, db: OneDb, free: number | null;
const read = async (): Promise<DiskRoom | null> => (free === null ? null : { free, total: 500 * GB });
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "solum-full-")); workspace = join(base, "w"); folder = join(base, "b");
  Object.assign(disk, { copies: Infinity, made: 0 }); free = 100 * GB;
  db = new OneDb({ workspaceDir: workspace });
  for (const id of ["one", "two"]) {
    db.createRecord({ id, type: "note", title: id, provenance: "user_direct" });
    db.addAttachment({ name: `${id}.bin`, bytes: Buffer.alloc(600_000, id), recordId: id });
  }
});
afterEach(() => { if (db.sqlite.isOpen) db.close(); rmSync(base, { recursive: true, force: true }); });

const KEEP = 0.3 * GB;

it("refuses a backup that does not fit, and leaves nothing of it", async () => {
  const { files, database } = await workspaceBytes(db, []);
  free = KEEP + files;
  await expect(createBackup(db, folder, { read })).rejects.toThrow(/^This needs 30\d(\.\d)? MB, and 301\.2 MB are free\.$/);
  expect(readdirSync(folder)).toEqual([]);
  free = KEEP + files + database;
  await createBackup(db, folder, { read });
  // To be encrypted, the database is there twice for a while.
  await encryptBackups(db, "a long passphrase of mine", null);
  await expect(createBackup(db, folder, { read })).rejects.toThrow("This needs");
  // One by the schedule must not be what fills the disk.
  await expect(createBackup(db, folder, { read, scheduled: true })).rejects.toThrow("This needs 2 GB");
  free = null;
  await createBackup(db, folder, { read, scheduled: true });
  expect(readdirSync(folder)).toHaveLength(2);
});

it("throws away a backup for which the disk was full in the middle, and a scheduled one once the disk is almost full", async () => {
  disk.copies = 1;
  await expect(createBackup(db, folder, { read })).rejects.toThrow("The disk was full, so this backup was thrown away.");
  expect(disk.made).toBe(2);
  disk.copies = Infinity;
  const space = new DiskSpace(db, read);
  await space.look();
  // It fills up after the look at the start, which is what the next look says.
  const making = createBackup(db, folder, { read, scheduled: true, wanted: () => { if (free !== GB) { free = GB; void space.look(); } return true; } });
  await expect(making).rejects.toThrow("The disk became almost full while this backup was made");
  expect([readdirSync(folder), db.sqlite.prepare("PRAGMA integrity_check").get()]).toEqual([[], { integrity_check: "ok" }]);
});

it("refuses a restore that does not fit before the first file is copied", async () => {
  const { name, bytes } = await createBackup(db, folder, { read });
  disk.made = 0; free = KEEP + bytes - 1;
  await expect(prepareRestore(db, folder, name, undefined, undefined, { read })).rejects.toThrow(/^This needs .* are free\.$/);
  expect([disk.made, readdirSync(workspace).includes("restore"), restoreStatus(workspace)]).toEqual([0, false, null]);
  free = KEEP + bytes;
  expect(await prepareRestore(db, folder, name, undefined, undefined, { read })).toMatchObject({ done: false });
});

it("leaves the workspace whole and no half file when the disk is full in the middle of a restore", async () => {
  const space = new DiskSpace(db, read);
  free = GB; await space.look(new Date("2026-12-30T10:00:00Z"));
  free = 100 * GB;
  const { name } = await createBackup(db, folder, { read, now: new Date("2026-12-30T11:00:00Z") });
  db.updateRecord("one", { title: "since" });
  Object.assign(disk, { made: 0, copies: 1 });
  await expect(prepareRestore(db, folder, name, undefined, undefined, { read })).rejects.toThrow("The disk is full, so this could not be done.");
  expect([restoreStatus(workspace), readdirSync(join(workspace, "restore")), db.getRecord("one")!.title]).toEqual([null, [], "since"]);
  disk.copies = Infinity;
  await prepareRestore(db, folder, name, undefined, undefined, { read });
  db.close();
  expect(await applyRestore(workspace)).toMatchObject({ done: true });
  db = new OneDb({ workspaceDir: workspace });
  expect(db.getRecord("one")!.title).toBe("one");
  expect(readFileSync(join(workspace, db.listAttachments("two")[0]!.relativePath)).length).toBe(600_000);
  // A pause of the backup is not one of now.
  expect(spacePauses(db, 0, Date.now() * 2)).toEqual([{ from: Date.parse("2026-12-30T10:00:00Z"), until: Date.parse("2026-12-30T11:00:00Z") }]);
});
