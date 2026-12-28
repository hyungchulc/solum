import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createBackup, verifyBackup } from "../backup/backup.js";
import { OneDb } from "../db/oneDb.js";
import { AUDIO, Recordings } from "./recordings.js";

/** A disk that takes at most this much at once, which it may, or nothing. */
const disk = vi.hoisted(() => ({ most: Infinity }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const writeSync = (file: number, bytes: Uint8Array, offset = 0, length = bytes.byteLength - offset, position?: number) => (disk.most ? fs.writeSync(file, bytes, offset, Math.min(length, disk.most), position) : 0);
  return { ...fs, writeSync };
});
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  const open: typeof fs.open = async (...args) => {
    const file = await fs.open(...args), write = file.write.bind(file) as (bytes: Uint8Array, offset: number, length: number) => Promise<{ bytesWritten: number }>;
    file.write = (async (bytes: Uint8Array, offset = 0, length = bytes.byteLength - offset) => (disk.most ? write(bytes, offset, Math.min(length, disk.most)) : { bytesWritten: 0, buffer: bytes })) as typeof file.write;
    return file;
  };
  return { ...fs, open };
});

it("keeps every sample of a recording and of its backup when the disk takes less than it is given", async () => {
  const base = mkdtempSync(join(tmpdir(), "solum-short-")), workspace = join(base, "w"), folder = join(base, "b");
  const db = new OneDb({ workspaceDir: workspace });
  try {
    mkdirSync(folder);
    const sound = Uint8Array.from({ length: 3 * AUDIO.bytesPerSecond }, (_, i) => i % 251);
    disk.most = 777;
    const recordings = new Recordings(db), { record, lease } = recordings.start("Weekly");
    recordings.add(lease, 0, sound.subarray(0, 40_000)); recordings.add(lease, 30_000, sound.subarray(30_000));
    const { name, leftOut } = await createBackup(db, folder);
    expect([leftOut, (await verifyBackup(db, folder, name)).leftOut]).toEqual([[], []]);
    const file = readdirSync(join(folder, name, "recordings"))[0]!, copy = readFileSync(join(folder, name, "recordings", file));
    expect([copy.readUInt32LE(40), copy.subarray(44).equals(sound)]).toEqual([sound.length, true]);
    // A disk that takes nothing makes neither a backup nor a promise.
    disk.most = 0;
    await expect(createBackup(db, folder)).rejects.toThrow("took nothing more");
    expect(() => recordings.add(lease, sound.length, sound.subarray(0, 32_000))).toThrow("took nothing");
    expect([readdirSync(folder), recordings.state()!.ms]).toEqual([[name], 3000]);
    disk.most = 777;
    const { attachments } = recordings.end(record.id)!;
    expect(readFileSync(join(workspace, attachments[0]!.relativePath)).subarray(44).equals(sound)).toBe(true);
  } finally {
    disk.most = Infinity;
    db.close();
    rmSync(base, { recursive: true, force: true });
  }
});
