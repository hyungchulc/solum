import { appendFileSync, lstatSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { createBackup } from "./backup.js";
import type { StartProgress } from "./progress.js";
import { applyRestore, cancelRestore, prepareRestore, restoreStatus } from "./restore.js";

/** Which files were read from end to end, and what happens before one is. */
const disk = vi.hoisted(() => ({ read: [] as string[], before: (_path: string) => {} }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, createReadStream: (path: string, options: object) => { disk.before(path); disk.read.push(path); return fs.createReadStream(path, options); } };
});

const FILES = 12;
let base: string, workspace: string, db: OneDb, name: string, uploads: string[];
/** Files count as settled only some seconds after they were written, so that nobody has to wait here. */
const later = () => vi.setSystemTime(Date.now() + 10_000);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  base = mkdtempSync(join(tmpdir(), "solum-checked-"));
  workspace = join(base, "workspace");
  db = new OneDb({ workspaceDir: workspace });
  uploads = Array.from({ length: FILES }, (_, n) => {
    const { id } = db.createRecord({ type: "note", title: `Note ${n}`, provenance: "user_direct" });
    return db.addAttachment({ name: `${n}.txt`, bytes: Buffer.from(`Words of note ${n}`), recordId: id }).relativePath;
  });
  ({ name } = await createBackup(db, join(base, "backups")));
  db.createRecord({ type: "note", title: "Since the backup", provenance: "user_direct" });
  Object.assign(disk, { read: [], before: () => {} });
});
afterEach(() => {
  try { db.close(); } catch { /* Closed by the test. */ }
  vi.useRealTimers();
  rmSync(base, { recursive: true, force: true });
});

/** Prepared some time after its copy was written, as with a workspace that is not tiny. Gives the folder of the copy. */
async function prepared(): Promise<string> {
  later();
  const { id } = await prepareRestore(db, join(base, "backups"), name);
  db.close();
  disk.read = [];
  return join(workspace, "restore", id);
}
const titles = () => {
  const opened = new OneDb({ workspaceDir: workspace });
  try { return opened.listRecords({ type: "note" }).map(({ title }) => title); } finally { opened.close(); }
};
const readIn = (copy: string) => disk.read.filter((path) => path.startsWith(copy)).map((path) => relative(copy, path).replaceAll(sep, "/"));
/** Everything in the workspace but the restore itself, byte for byte. */
const print = () => Object.fromEntries(readdirSync(workspace, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name)).filter((path) => !relative(workspace, path).startsWith("restore"))
  .map((path) => [relative(workspace, path), createHash("sha256").update(readFileSync(path)).digest("hex")]));

it("does not read again what the preparation has checked", async () => {
  const copy = await prepared(), seen: StartProgress[] = [];
  expect(await applyRestore(workspace, (news) => seen.push(news))).toMatchObject({ done: true });
  expect(readIn(copy)).toEqual([]);
  expect(titles()).not.toContain("Since the backup");
  expect(readdirSync(join(workspace, "restore"))).toEqual(["state.json"]);
  const checks = seen.filter(({ step }) => step === "restore");
  expect(checks.at(-1)).toMatchObject({ done: FILES + 1, total: FILES + 1, percent: 100 });
  expect(seen.at(-1)).toMatchObject({ step: "exchange", quiet: expect.any(Number) });
});

it("goes on after a start that was cut off in the middle of the check", async () => {
  // Nothing was settled when it was prepared, so the start has everything to read.
  const { id } = await prepareRestore(db, join(base, "backups"), name);
  db.close();
  const copy = join(workspace, "restore", id);
  later();
  disk.read = [];
  disk.before = () => { if (readIn(copy).length === 5) throw new Error("cut off"); };
  const now = vi.spyOn(performance, "now");
  // What was read is written down every second.
  let ms = 0;
  now.mockImplementation(() => (ms += 1000));
  await applyRestore(workspace);
  now.mockRestore();
  const first = readIn(copy);
  expect(first).toHaveLength(5);
  // The old workspace is untouched, and the restore still waits.
  expect(restoreStatus(workspace)).toMatchObject({ done: false });
  Object.assign(disk, { read: [], before: () => {} });
  expect(await applyRestore(workspace)).toMatchObject({ done: true });
  const second = readIn(copy);
  expect(second).toHaveLength(FILES + 1 - 5);
  expect(second.filter((path) => first.includes(path))).toEqual([]);
});

it.each<[string, (path: string, copy: string) => void]>([
  ["with other words of the same length and its old time", (path) => {
    const { atime, mtime, size } = statSync(path);
    writeFileSync(path, "x".repeat(size));
    utimesSync(path, atime, mtime);
  }],
  ["by another file of the same length and time", (path, copy) => {
    const { atime, mtime, size } = statSync(path), other = join(copy, "..", "..", "other");
    writeFileSync(other, "x".repeat(size));
    utimesSync(other, atime, mtime);
    renameSync(other, path);
  }],
])("finds a file that was changed since: %s", async (_, change) => {
  const copy = await prepared(), before = print();
  change(join(copy, uploads[3]!), copy);
  expect(await applyRestore(workspace)).toMatchObject({ done: false, problem: expect.stringMatching(/is not what it was/) });
  expect(readIn(copy)).toEqual([uploads[3]]);
  expect(print()).toEqual(before);
});

it("reads everything again when what is kept is of another restore, or made up", async () => {
  const other = await prepared();
  const lines = readFileSync(`${other}.checked`, "utf8");
  db = new OneDb({ workspaceDir: workspace });
  const copy = await prepared();
  // The very same backup, and still another copy of it.
  writeFileSync(`${copy}.checked`, lines);
  const { size, mtimeNs, ctimeNs, ino } = lstatSync(join(copy, uploads[0]!), { bigint: true });
  appendFileSync(`${copy}.checked`, JSON.stringify(["0".repeat(64), uploads[0], createHash("sha256").update("Words of note 0").digest("hex"), [size, mtimeNs, ctimeNs, ino].join(" ")]) + "\n");
  expect(await applyRestore(workspace)).toMatchObject({ done: true });
  expect(readIn(copy)).toHaveLength(FILES + 1);
});

it("takes half a line for nothing, and the others for what they are", async () => {
  const copy = await prepared(), text = readFileSync(`${copy}.checked`, "utf8");
  writeFileSync(`${copy}.checked`, text.slice(0, text.length - 40));
  expect(await applyRestore(workspace)).toMatchObject({ done: true });
  // The last line is the check of the database that SQLite makes.
  expect(readIn(copy)).toEqual([]);
});

it("keeps nothing of a file that was written only just now", async () => {
  const { id } = await prepareRestore(db, join(base, "backups"), name);
  db.close();
  disk.read = [];
  expect(readdirSync(join(workspace, "restore")).sort()).toEqual([id, "state.json"]);
  expect(await applyRestore(workspace)).toMatchObject({ done: true });
  expect(readIn(join(workspace, "restore", id))).toHaveLength(FILES + 1);
});

it("leaves the old workspace as it was when the restore is cancelled after a start that was cut off", async () => {
  const { id } = await prepareRestore(db, join(base, "backups"), name);
  db.close();
  const before = print();
  disk.before = () => { throw new Error("cut off"); };
  await applyRestore(workspace);
  disk.before = () => {};
  await cancelRestore(workspace, id);
  expect(print()).toEqual(before);
  expect(readdirSync(workspace)).not.toContain("restore");
  expect(titles()).toContain("Since the backup");
});
