import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { transcriptOf } from "../meetings/transcript.js";
import { DEFAULT_EXCLUSION_RULES as rules } from "../security/ingestFilter.js";
import { copyRepriseFile } from "./repriseFiles.js";
import { migrateRepriseExport, removeArrivingFile, type RepriseMigrationOptions } from "./repriseMigration.js";
import { withRepriseLibrary } from "./repriseVault.js";
import { MOMENTS, recoveryKeyOf, sealFile, writeEncryptedLibrary } from "./testVault.js";

vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return { ...real, statfs: vi.fn(real.statfs) };
});

const master = randomBytes(32);
let dir: string, root: string, db: OneDb;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-reprise-files-"));
  root = join(dir, "Reprise");
  for (const name of ["captures", "meetings"]) mkdirSync(join(root, name), { recursive: true });
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

const put = (path: string, content: Buffer) => writeFileSync(join(root, path), content);
const uploads = () => (existsSync(join(db.workspaceDir, "uploads")) ? readdirSync(join(db.workspaceDir, "uploads")) : []);
/** Through the library, so with the keys that the import itself derives. */
const run = (more: Partial<RepriseMigrationOptions> = {}, withFiles = true) =>
  withRepriseLibrary({ source: root, recoveryKey: recoveryKeyOf(master), workspaceDir: db.workspaceDir }, (sourcePath, files) =>
    migrateRepriseExport({ sourcePath, db, rules, ...(withFiles && { files }), ...more }));
const library = (rows: string) => writeEncryptedLibrary(join(root, "library.sqlite"), master, `
  ${MOMENTS} ALTER TABLE moments ADD COLUMN transcript_segments TEXT; ALTER TABLE moments ADD COLUMN audio_duration REAL;
  CREATE TABLE meeting_summaries (moment_id TEXT PRIMARY KEY, summary TEXT NOT NULL);
  ${rows}`);
const screen = (id: string, picture: string, more: { url?: string; bookmarked?: number; at?: number } = {}) =>
  `INSERT INTO moments VALUES ('${id}', ${more.at ?? 1900000000}, 'Safari', 'com.apple.Safari', 'Page ${id}', 'Text ${id}', '${picture}', '', NULL, NULL, ${more.bookmarked ?? 0}, 'screen', 0, ${more.url ? `'${more.url}'` : "NULL"}, 1, NULL, NULL);`;

it("opens a file of several pieces only when each is whole and in its place", async () => {
  const content = randomBytes(150_000), sealed = sealFile(content, master), piece = (1 << 16) + 16;
  let files!: Parameters<typeof copyRepriseFile>[0];
  library("");
  await withRepriseLibrary({ source: root, recoveryKey: recoveryKeyOf(master), workspaceDir: db.workspaceDir }, async (_, found) => { files = found; });
  const target = join(dir, "out");
  const copy = async (bytes: Buffer, key = files.key) => {
    rmSync(target, { force: true });
    put("captures/a.heic", bytes);
    return copyRepriseFile({ root, key }, "captures/a.heic", target);
  };
  for (const right of [content, content.subarray(0, 1 << 16), content.subarray(0, 1 << 17), Buffer.alloc(0)]) {
    expect(await copy(sealFile(right, master))).toBe(right.length);
    expect(readFileSync(target).equals(right)).toBe(true);
  }
  // Reprise had not come to this one yet.
  expect(await copy(content)).toBe(content.length);
  expect(readFileSync(target).equals(content)).toBe(true);

  const flipped = Buffer.from(sealed);
  flipped[100_000]! ^= 1;
  const header = Buffer.from(sealed);
  header[13]! ^= 1;
  const [first, second, last] = [sealed.subarray(32, 32 + piece), sealed.subarray(32 + piece, 32 + 2 * piece), sealed.subarray(32 + 2 * piece)];
  const swapped = Buffer.concat([sealed.subarray(0, 32), second, first, last]);
  for (const wrong of [flipped, header, swapped, sealed.subarray(0, 32 + 2 * piece), sealed.subarray(0, -1), sealed.subarray(0, 32), sealed.subarray(0, 20)]) {
    await expect(copy(wrong)).rejects.toThrow("damaged");
  }
  await expect(copy(sealed, randomBytes(32))).rejects.toThrow("damaged");
  await expect(copyRepriseFile({ root }, "captures/a.heic", join(dir, "other"))).rejects.toThrow("damaged");
});

it("reads nothing outside the folder of Reprise", async () => {
  writeFileSync(join(dir, "secret.png"), "secret");
  symlinkSync(join(dir, "secret.png"), join(root, "captures", "link.png"));
  put("captures/.hidden.png", Buffer.from("x"));
  put("captures/b.png", Buffer.from("x"));
  library([["a", "../secret.png"], ["b", "captures/../../secret.png"], ["c", join(dir, "secret.png")], ["d", "captures/link.png"], ["e", "captures/.hidden.png"], ["g", "captures/../captures/b.png"], ["f", "library.sqlite"]]
    .map(([id, path]) => screen(id!, path!)).join("\n"));
  const report = await run();
  expect([report.imported, report.pictures, report.errors.length, uploads()]).toEqual([7, undefined, 7, []]);
  expect(JSON.stringify(report.errors)).not.toContain(dir);
});

it("brings pictures, bookmarks and addresses, each file once", async () => {
  const picture = randomBytes(5000);
  put("captures/a.heic", sealFile(picture, master));
  put("captures/bank.heic", sealFile(picture, master));
  library(`INSERT INTO moments VALUES ('old', 1800000000, 'Notes', '', 'Old', 'Old text', '', '', 'archive/1.mp4', 3.5, 0, 'screen', 0, NULL, 1, NULL, NULL);` + screen("a", "captures/a.heic", { url: "https://example.com/plan", bookmarked: 1 }) + screen("b", "captures/gone.heic", { at: 1900000001 })
    + screen("c", "captures/bank.heic", { url: "https://bank.example/account" }));
  const strict = { ...rules, excludeApps: [...rules.excludeApps, "bank.example"] };
  // First only what is in the library.
  expect(await run({ rules: strict }, false)).toMatchObject({ total: 4, imported: 3, filteredByExcludeApps: 1, errors: [] });
  expect(uploads()).toEqual([]);

  const report = await run({ rules: strict });
  expect(report).toMatchObject({ imported: 0, pictures: 1, inMovies: 1, bytes: 5000, errors: [expect.stringContaining("missing")] });
  const record = db.listRecords().find(({ title }) => title === "Page a")!;
  expect(record).toMatchObject({ type: "capture", properties: { url: "https://example.com/plan" }, bookmarkedAt: expect.any(String) });
  const [file] = db.listAttachments(record.id);
  expect(file).toMatchObject({ name: "a.heic", mimeType: "image/heic", kind: "image", sizeBytes: 5000 });
  expect(readFileSync(join(db.workspaceDir, file!.relativePath)).equals(picture)).toBe(true);

  // Neither twice, nor again after its record has lost it.
  expect((await run({ rules: strict })).pictures).toBeUndefined();
  db.sqlite.prepare("DELETE FROM attachments").run();
  db.removeDeletedFiles();
  expect((await run({ rules: strict })).pictures).toBeUndefined();
  expect(uploads()).toEqual([]);
});

it("brings a meeting as one of Solum, with its recording, times, speakers and summary", async () => {
  const sound = randomBytes(9000), segments = [{ start: 61.5, end: 63, text: "두 번째", speaker: "Dr. A: [1]" }, { start: 0, end: 2, text: "Hello all" }];
  put("meetings/m.m4a", sealFile(sound, master));
  const summary = { overview: "We talked.", keyPoints: ["Ship it"], actionItems: [], decisions: ["Go"] };
  const rows = `INSERT INTO moments VALUES ('m', 1900000000, 'Meetings', '', 'Weekly', 'Hello all 두 번째', '', '', 'meetings/m.m4a', NULL, 0, 'meeting', 0, NULL, 1, '${JSON.stringify(segments)}', 90);
    INSERT INTO meeting_summaries VALUES ('m', '${JSON.stringify(summary)}');`;
  library(rows);
  // One that an earlier version of Solum has brought as a capture becomes the meeting. It is also older than captures are kept.
  await run({}, false);
  const { id } = db.listRecords().find(({ title }) => title === "Weekly")!;
  const report = await run({ notBefore: new Date("2100-01-01") });
  expect(report).toMatchObject({ recordings: 1, bytes: 9000, errors: [] });
  const record = db.getRecord(id)!;
  expect(record).toMatchObject({ type: "event", startAt: "2030-03-17T17:46:40.000Z", endAt: "2030-03-17T17:48:10.000Z", properties: { kind: "meeting" } });
  expect(record.body).toMatch(/^## Summary\n\nWe talked\.\n\n\*\*Decisions\*\*\n\n- Go\n\n\*\*Main points\*\*\n\n- Ship it\n\n## Transcript/);
  expect(transcriptOf(record.body)).toEqual([{ ms: 0, speaker: "", text: "Hello all" }, { ms: 61_000, speaker: expect.stringContaining("Dr. A"), text: "두 번째" }]);
  const [file] = db.listAttachments(id);
  expect(file).toMatchObject({ mimeType: "audio/mp4", kind: "file" });
  expect(readFileSync(join(db.workspaceDir, file!.relativePath)).equals(sound)).toBe(true);
});

it("turns a meeting that came as a capture into an event, unless the user has changed it", async () => {
  library(`INSERT INTO moments VALUES ('m', 1900000000, 'Meetings', '', 'Weekly', 'Hello all', '', '', NULL, NULL, 0, 'meeting', 0, NULL, 1, NULL, NULL);`);
  await run({}, false);
  const { id, properties } = db.listRecords().find(({ title }) => title === "Weekly")!;
  const old = (body: string) => db.updateRecord(id, { type: "capture", body, properties: { ...properties, kind: "transcript", repriseSourceHash: hash } });
  const { createHash } = await import("node:crypto");
  const hash = createHash("sha256").update(JSON.stringify(["Weekly", "Hello all", "2030-03-17T17:46:40.000Z", "Meetings", undefined])).digest("hex");
  old("Hello all");
  expect(await run({}, false)).toMatchObject({ updated: 1, errors: [] });
  expect(db.getRecord(id)).toMatchObject({ type: "event", properties: { kind: "meeting" } });
  old("My own words");
  expect(await run({}, false)).toMatchObject({ errors: [expect.stringContaining("local edits")] });
  expect(db.getRecord(id)).toMatchObject({ type: "capture", body: "My own words" });
});

it("stops where it is, and another import goes on", async () => {
  for (const id of ["a", "b", "c"]) put(`captures/${id}.png`, sealFile(randomBytes(3000), master));
  library(["a", "b", "c"].map((id, index) => screen(id, `captures/${id}.png`, { at: 1900000000 + index })).join("\n"));
  const stop = new AbortController();
  expect(await run({ signal: stop.signal, onProgress: ({ pictures }) => { if (pictures === 2) stop.abort(); } })).toMatchObject({ stopped: true, scanned: 2, pictures: 2, errors: [] });
  expect(await run()).toMatchObject({ imported: 1, pictures: 1, errors: [] });
  expect(uploads()).toHaveLength(3);
});

it("stops when the disk is nearly full, and leaves nothing half there", async () => {
  for (const id of ["a", "b"]) put(`captures/${id}.png`, sealFile(randomBytes(3000), master));
  const damaged = sealFile(randomBytes(200_000), master);
  damaged[190_000]! ^= 1;
  put("captures/bad.png", damaged);
  library(screen("bad", "captures/bad.png") + screen("a", "captures/a.png", { at: 1900000001 }) + screen("b", "captures/b.png", { at: 1900000002 }));
  const real = vi.mocked(statfs).getMockImplementation()!;
  let left = 1;
  vi.mocked(statfs).mockImplementation((async (path: string) => ({ ...(await real(path)), ...(path.endsWith("uploads") && left-- <= 0 && { bavail: 10 }) })) as unknown as typeof statfs);
  try {
    expect(await run()).toMatchObject({ scanned: 2, imported: 2, errors: [expect.stringContaining("damaged"), expect.stringContaining("not enough free space")] });
  } finally {
    vi.mocked(statfs).mockImplementation(real);
  }
  expect([uploads(), db.getSetting("reprise.arrivingFile")]).toEqual([[], null]);
  expect(await run()).toMatchObject({ imported: 1, pictures: 2 });
});

it("removes at the start only the file that did not arrive", async () => {
  const name = (letter: string) => `uploads/${letter}b8f2b1e-6f0a-4d5e-9c1b-2a3d4e5f6a7b.png`;
  const { id } = db.createRecord({ type: "note", title: "x", provenance: "user_direct" });
  const kept = db.addAttachment({ name: "a.png", mimeType: "image/png", bytes: Buffer.from("x"), recordId: id }).relativePath;
  for (const path of [name("a"), name("b")]) writeFileSync(join(db.workspaceDir, path), "x");
  for (const path of [name("a"), kept, "../library.sqlite", "solum.db", 7]) {
    db.setSetting("reprise.arrivingFile", path);
    await removeArrivingFile(db);
    expect(db.getSetting("reprise.arrivingFile")).toBe(null);
  }
  expect(uploads().map((file) => `uploads/${file}`).sort()).toEqual([name("b"), kept].sort());
  expect(existsSync(db.dbPath)).toBe(true);
});
