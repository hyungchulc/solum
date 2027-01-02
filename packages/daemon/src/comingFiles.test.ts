import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beginIncognito, endIncognito, OneDb } from "@solum/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ComingFiles } from "./comingFiles.js";

let dir: string, db: OneDb;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-coming-")); db = new OneDb({ workspaceDir: dir }); });
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
const there = () => (existsSync(join(dir, "incoming")) ? readdirSync(join(dir, "incoming")) : []);

it("puts the pieces of a large file together and gives it out once, when all of it is there", async () => {
  const files = new ComingFiles(db), { id } = await files.begin("../Trip/Boat on the lake.MP4", 9);
  await files.add(id, 0, Buffer.from("first"));
  expect(() => files.take(id)).toThrow("The file did not come whole. Add it again.");
  await files.add(id, 5, Buffer.from("last"));
  // Nothing of its name but the ending, because macOS goes by that.
  const path = files.take(id);
  expect([there(), path]).toEqual([[`${id}.mp4`], join(dir, "incoming", `${id}.mp4`)]);
  expect(readFileSync(path, "utf8")).toBe("firstlast");
  if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(() => files.take(id)).toThrow("did not come whole");
  await files.close(); expect(there()).toHaveLength(1);
  const empty = await files.begin("nothing", 0); expect(readFileSync(files.take(empty.id))).toHaveLength(0);
});

it.each<[string, (files: ComingFiles, id: string) => Promise<void>]>([
  ["a piece is missing", (files, id) => files.add(id, 3, Buffer.from("abc"))],
  ["more comes than was said", (files, id) => files.add(id, 0, Buffer.from("much more"))],
  ["Solum goes incognito", (files, id) => { beginIncognito(db, true); return files.add(id, 0, Buffer.from("ab")); }],
])("keeps nothing of a file when %s", async (_, wrong) => {
  const files = new ComingFiles(db), { id } = await files.begin("a.wav", 5);
  await expect(wrong(files, id)).rejects.toThrow();
  expect(there()).toEqual([]);
  await expect(files.add(id, 0, Buffer.from("a"))).rejects.toThrow("did not come whole");
});

it("keeps nothing of a file that nobody sends any more, that is not wanted, or that is still on its way when solumd stops", async () => {
  const files = new ComingFiles(db, 20), silent = await files.begin("a.mov", 5);
  await files.add(silent.id, 0, Buffer.from("ab")); expect(there()).toHaveLength(1);
  await vi.waitFor(() => expect(there()).toEqual([]));
  const patient = new ComingFiles(db), one = await patient.begin("b.mov", 5), other = await patient.begin("c.mov", 5);
  await patient.drop(one.id); await patient.drop("unknown"); expect(there()).toEqual([`${other.id}.mov`]);
  await patient.close(); expect(there()).toEqual([]);
});

it("takes none for a chat that is kept nowhere, and none that is larger than the disk", async () => {
  const files = new ComingFiles(db);
  await expect(files.begin("a.mp4", 5, true)).rejects.toThrow("keeps nothing there while it is incognito");
  beginIncognito(db, true); await expect(files.begin("a.mp4", 5)).rejects.toThrow("keeps nothing there while it is incognito"); endIncognito(db);
  await expect(files.begin("a.mp4", Number.MAX_SAFE_INTEGER)).rejects.toThrow("are free.");
  for (const size of [-1, 1.5, "5", undefined]) await expect(files.begin("a.mp4", size)).rejects.toThrow(TypeError);
  expect(there()).toEqual([]);
});
