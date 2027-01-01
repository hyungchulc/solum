import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import type { ExclusionRules } from "../types.js";
import { bringRepriseFrames, hasFramesLeft, measureRepriseFrames, type ReadFrames } from "./repriseFrames.js";
import { migrateRepriseExport } from "./repriseMigration.js";
import { repriseFilesOf, withRepriseLibrary } from "./repriseVault.js";
import { clearStaging } from "./staging.js";
import { MOMENTS, recoveryKeyOf, sealFile, writeEncryptedLibrary } from "./testVault.js";

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return { ...real, statfs: vi.fn(real.statfs) };
});

const master = randomBytes(32), recoveryKey = recoveryKeyOf(master);
let dir: string, root: string, db: OneDb, rules: ExclusionRules;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-reprise-frames-"));
  root = join(dir, "Reprise");
  mkdirSync(join(root, "captures"), { recursive: true });
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  rules = structuredClone(DEFAULT_EXCLUSION_RULES);
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const put = (path: string, content: Buffer) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), content); };
const heic = (length: number) => Buffer.concat([Buffer.from("\0\0\0\x18ftypheic", "latin1"), randomBytes(length - 12)]);
const jpeg = (offset: number, length = 5000) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, offset]), Buffer.alloc(length - 4, offset)]);
/** What stands in for a movie names the frames that are in it. */
const movie = (...frames: number[]) => Buffer.concat([Buffer.from("\0\0\0\x18ftypiso5", "latin1"), Buffer.from(JSON.stringify(frames)), Buffer.alloc(9000, 0x20)]);
const asked: { path: string; offsets: number[] }[] = [];
/** Reads the file it is given, so it fails when that is still encrypted. */
const read: ReadFrames = async function* (path, offsets) {
  asked.push({ path, offsets });
  const frames = JSON.parse(readFileSync(path).toString("latin1").slice(12)) as number[];
  for (const offset of offsets) yield frames.includes(offset) ? jpeg(offset) : null;
};
const row = (id: string, path: string, offset: number | null, more: { at?: number; thumb?: string; app?: string } = {}) =>
  `INSERT INTO moments VALUES ('${id}', ${1900000000 + (more.at ?? 0)}, '${more.app ?? "Safari"}', 'com.example.${more.app ?? "Safari"}', 'Page ${id}', 'Text ${id}', '', '${more.thumb ?? `captures/${id}-thumb.heic`}', '${path}', ${offset ?? "NULL"}, 0, 'screen', 0, NULL, 1);`;
const library = (...rows: string[]) => writeEncryptedLibrary(join(root, "library.sqlite"), master, `${MOMENTS} ${rows.join("\n")}`);
const importAll = (withFiles = true) => withRepriseLibrary({ source: root, recoveryKey, db }, (sourcePath, files) => migrateRepriseExport({ sourcePath, db, rules, ...(withFiles && { files }) }));
const find = (id: string) => db.listRecords({ captures: true }).find(({ title }) => title === `Page ${id}`)!;
const bytesOf = (id: string) => readFileSync(join(db.workspaceDir, find(id).attachments[0]!.relativePath));
const uploads = () => readdirSync(join(db.workspaceDir, "uploads")).sort();
const measure = async () => measureRepriseFrames({ db, files: await repriseFilesOf(root, recoveryKey), read, rules: () => rules });
const bring = async (more: Partial<Parameters<typeof bringRepriseFrames>[0]> = {}) =>
  bringRepriseFrames({ db, files: await repriseFilesOf(root, recoveryKey), read, rules: () => rules, atMost: 1e9, ...more });

it("puts the full-size picture in the place of the small one, for records that an earlier import brought, and leaves the rest of them alone", async () => {
  for (const id of ["a", "b", "c"]) put(`captures/${id}-thumb.heic`, sealFile(heic(600), master));
  put("archive/2030-03-01/m.mp4", sealFile(movie(0, 1), master, 4096));
  put("archive/2030-03-02/n.mp4", movie(4));
  library(row("a", "archive/2030-03-01/m.mp4", 0), row("b", "archive/2030-03-01/m.mp4", 1, { at: 1 }), row("c", "archive/2030-03-02/n.mp4", 4, { at: 2 }), row("d", "archive/2030-03-02/n.mp4", 4, { at: 3, thumb: "" }));
  expect(hasFramesLeft(db)).toBe(false);
  await importAll();
  expect(hasFramesLeft(db)).toBe(true);
  const [small] = find("a").attachments;
  db.updateRecord(find("a").id, { body: "My own words", properties: { ...find("a").properties, mine: 1 } });
  db.setBookmark(find("a").id, true);

  const size = await measure();
  // Exact for few, with something to spare.
  expect(size).toMatchObject({ count: 4, gone: 0, movies: { count: 2 }, bytes: 4 * 5000 * 1.25, freeBytes: expect.any(Number) });
  expect(uploads()).toHaveLength(3);
  expect(existsSync(join(db.workspaceDir, ".reprise-import"))).toBe(false);

  asked.length = 0;
  const report = await bring();
  expect(report).toMatchObject({ total: 4, scanned: 4, pictures: 4, bytes: 20_000, errors: [] });
  expect([report.gone, report.unread, report.atLimit, report.stopped]).toEqual([undefined, undefined, undefined, undefined]);
  // The movie with the newest screen first, each only once.
  expect(asked.map(({ offsets }) => offsets)).toEqual([[4, 4], [1, 0]]);
  expect(find("a")).toMatchObject({ body: "My own words", bookmarkedAt: expect.any(String), properties: { mine: 1, repriseFrame: { path: "archive/2030-03-01/m.mp4", offset: 0 } } });
  // Under the same id, so what names it still finds it, and the small file is gone.
  expect(find("a").attachments).toEqual([{ ...small, name: "a.jpg", mimeType: "image/jpeg", sizeBytes: 5000, relativePath: expect.not.stringContaining(small!.relativePath) }]);
  expect([bytesOf("a"), bytesOf("b"), bytesOf("c"), bytesOf("d")].map((bytes) => bytes[3])).toEqual([0, 1, 4, 4]);
  expect(find("d").attachments).toHaveLength(1);
  expect(uploads()).toEqual(["a", "b", "c", "d"].map((id) => find(id).attachments[0]!.relativePath.slice("uploads/".length)).sort());
  expect(existsSync(join(db.workspaceDir, ".reprise-import"))).toBe(false);

  // Nothing comes twice, also not the small one with another import.
  expect(hasFramesLeft(db)).toBe(false);
  expect(await bring()).toMatchObject({ total: 0, pictures: 0 });
  expect((await importAll()).pictures).toBeUndefined();
  expect(["a", "d"].map((id) => find(id).attachments.length)).toEqual([1, 1]);
});

it("stops at the size that was shown, and goes on from there", async () => {
  put("archive/x/m.mp4", sealFile(movie(0, 1, 2, 3), master));
  library(...[0, 1, 2, 3].map((n) => row(`s${n}`, "archive/x/m.mp4", n, { at: n, thumb: "" })));
  await importAll();
  const first = await bring({ atMost: 12_000 });
  expect(first).toMatchObject({ pictures: 2, bytes: 10_000, atLimit: true });
  expect([find("s3"), find("s2"), find("s1")].map(({ attachments }) => attachments.length)).toEqual([1, 1, 0]);
  expect(await measure()).toMatchObject({ count: 2 });
  expect(await bring()).toMatchObject({ total: 2, pictures: 2 });
});

it("says what is gone or damaged, and leaves the small picture there", async () => {
  for (const id of ["gone", "torn", "none", "good"]) put(`captures/${id}-thumb.heic`, heic(600));
  const sealed = sealFile(movie(1), master);
  sealed[sealed.length - 30]! ^= 1;
  put("archive/x/torn.mp4", sealed);
  put("archive/x/good.mp4", movie(1));
  put("archive/x/text.mp4", Buffer.from("no movie at all"));
  library(row("gone", "archive/x/gone.mp4", 1), row("torn", "archive/x/torn.mp4", 1), row("none", "archive/x/good.mp4", 7), row("good", "archive/x/good.mp4", 1), row("text", "archive/x/text.mp4", 1, { thumb: "" }),
    row("out", "archive/../library.sqlite", 1, { thumb: "" }), row("where", "archive/x/good.mp4", null, { thumb: "" }));
  await importAll();
  expect(await measure()).toMatchObject({ count: 4, gone: 2 });
  const report = await bring();
  expect(report).toMatchObject({ total: 6, scanned: 6, pictures: 1, gone: 1, unread: 4, errors: [] });
  expect(["gone", "torn", "none"].map((id) => [find(id).attachments[0]!.mimeType, bytesOf(id).length])).toEqual(Array(3).fill(["image/heic", 600]));
  // They are tried again, so a repaired folder helps.
  put("archive/x/torn.mp4", sealFile(movie(1), master));
  expect(await bring()).toMatchObject({ total: 5, pictures: 1 });

  put("archive/x/good.mp4", Buffer.from("broken"));
  rmSync(join(root, "archive/x/torn.mp4"));
  await expect(measure()).rejects.toThrow("No picture could be read");
  expect(existsSync(join(db.workspaceDir, ".reprise-import"))).toBe(false);
});

it("asks for the key of an encrypted library, and says at once when it is another one", async () => {
  library(row("a", "archive/x/m.mp4", 0));
  await expect(repriseFilesOf(root)).rejects.toThrow("is encrypted. Enter its recovery key.");
  await expect(repriseFilesOf(root, recoveryKeyOf(randomBytes(32)))).rejects.toThrow("does not open this library");
  await expect(repriseFilesOf(root, "R1-ABC")).rejects.toThrow("not a recovery key");
  await expect(repriseFilesOf(join(dir, "nowhere"), recoveryKey)).rejects.toThrow("No library of Reprise");
  writeFileSync(join(root, "library.sqlite"), "short");
  await expect(repriseFilesOf(root, recoveryKey)).rejects.toThrow("damaged");
});

it("does not bring back what the user removed, nor what is excluded or deleted by now, also in the middle", async () => {
  const ids = ["seen", "removed", "trashed", "ledger", "late"];
  for (const id of ids) put(`captures/${id}-thumb.heic`, heic(600));
  put("archive/x/m.mp4", movie(0, 1, 2, 3, 4));
  library(...ids.map((id, n) => row(id, "archive/x/m.mp4", n, { at: -n, app: id === "ledger" ? "Ledger" : "Safari" })));
  await importAll();
  db.sqlite.prepare("DELETE FROM attachments WHERE moment_id = ?").run(find("removed").id);
  rules.excludeApps.push("Ledger");
  expect(await measure()).toMatchObject({ count: 3 });
  const trashed = find("trashed").id, late = find("late").id;
  asked.length = 0;
  const report = await bring({ read: async function* (path, offsets) {
    for await (const frame of read(path, offsets)) {
      // While the first is on its way.
      if (db.getRecord(trashed)) { new RecordTrash(db).put(trashed, "user"); db.sqlite.prepare("DELETE FROM attachments WHERE moment_id = ?").run(late); }
      yield frame;
    }
  } });
  // The movie is not even asked for the excluded one.
  expect(asked[0]!.offsets).toEqual([0, 2, 4]);
  expect(report).toMatchObject({ total: 4, scanned: 4, pictures: 1, filteredByExcludeApps: 1 });
  expect([find("seen"), find("removed"), find("ledger"), find("late")].map(({ attachments }) => attachments.map(({ mimeType }) => mimeType))).toEqual([["image/jpeg"], [], ["image/heic"], []]);
});

it("keeps a picture that came before Reprise moved it into a movie", async () => {
  put("captures/p.heic", heic(7000));
  put("captures/p-thumb.heic", heic(600));
  put("archive/x/m.mp4", movie(0));
  library(row("p", "", null).replace("'', 'captures/p-thumb.heic', ''", "'captures/p.heic', 'captures/p-thumb.heic', NULL"));
  await importAll();
  expect(find("p").attachments.map(({ sizeBytes }) => sizeBytes)).toEqual([7000]);
  library(row("p", "archive/x/m.mp4", 0));
  expect((await importAll()).pictures).toBeUndefined();
  expect(find("p").attachments.map(({ sizeBytes }) => sizeBytes)).toEqual([7000]);
  expect(await bring()).toMatchObject({ total: 0 });
});

it("stops when told to or when the disk is full, with what came, and leaves no movie behind", async () => {
  put("archive/x/m.mp4", sealFile(movie(0, 1, 2), master));
  library(...[0, 1, 2].map((n) => row(`s${n}`, "archive/x/m.mp4", n, { at: -n, thumb: "" })));
  await importAll();
  const stop = new AbortController();
  const stopped = await bring({ signal: stop.signal, onProgress: ({ pictures }) => { if (pictures === 1) stop.abort(); } });
  expect(stopped).toMatchObject({ stopped: true, pictures: 1 });
  expect(existsSync(join(db.workspaceDir, ".reprise-import"))).toBe(false);
  vi.mocked(statfs).mockResolvedValueOnce({ bavail: 1, bsize: 4096 } as never);
  await expect(bring()).rejects.toThrow("not enough free space");
  expect([existsSync(join(db.workspaceDir, ".reprise-import")), uploads().length]).toEqual([false, 1]);

  // After a crash the movie without encryption goes at the next start, by the mark of the import.
  const id = "0b8f2b1e-6f0a-4d5e-9c1b-2a3d4e5f6a7b", copies = join(db.workspaceDir, ".reprise-import");
  mkdirSync(copies, { mode: 0o700 });
  writeFileSync(join(copies, `${id}.solum-copy`), "");
  writeFileSync(join(copies, `${id}.mp4`), "movie");
  expect(await clearStaging(db)).toBe(0);
  expect(existsSync(copies)).toBe(false);
});
