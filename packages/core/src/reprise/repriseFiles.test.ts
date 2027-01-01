import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { rm, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createBackup } from "../backup/backup.js";
import { applyRestore, prepareRestore } from "../backup/restore.js";
import { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { transcriptOf } from "../meetings/transcript.js";
import { DEFAULT_EXCLUSION_RULES as rules } from "../security/ingestFilter.js";
import { copyRepriseFile } from "./repriseFiles.js";
import { migrateRepriseExport, type RepriseMigrationOptions } from "./repriseMigration.js";
import { withRepriseLibrary } from "./repriseVault.js";
import { clearStaging, openStaging } from "./staging.js";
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

/** With the first bytes of what they say they are. */
const heic = (length: number) => Buffer.concat([Buffer.from("\0\0\0\x18ftypheic", "latin1"), randomBytes(length - 12)]);
const png = (length: number) => Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), randomBytes(length - 8)]);
const m4a = (length: number) => Buffer.concat([Buffer.from("\0\0\0\x1cftypM4A ", "latin1"), randomBytes(length - 12)]);
const put = (path: string, content: Buffer) => writeFileSync(join(root, path), content);
const uploads = () => (existsSync(join(db.workspaceDir, "uploads")) ? readdirSync(join(db.workspaceDir, "uploads")) : []);
/** Through the library, so with the keys that the import itself derives. */
const run = (more: Partial<RepriseMigrationOptions> = {}, withFiles = true) =>
  withRepriseLibrary({ source: root, recoveryKey: recoveryKeyOf(master), db }, (sourcePath, files) =>
    migrateRepriseExport({ sourcePath, db, rules, ...(withFiles && { files }), ...more }));
const library = (rows: string) => writeEncryptedLibrary(join(root, "library.sqlite"), master, `
  ${MOMENTS} ALTER TABLE moments ADD COLUMN transcript_segments TEXT; ALTER TABLE moments ADD COLUMN audio_duration REAL;
  CREATE TABLE meeting_summaries (moment_id TEXT PRIMARY KEY, summary TEXT NOT NULL);
  ${rows}`);
const screen = (id: string, picture: string, more: { url?: string; bookmarked?: number; at?: number } = {}) =>
  `INSERT INTO moments VALUES ('${id}', ${more.at ?? 1900000000}, 'Safari', 'com.apple.Safari', 'Page ${id}', 'Text ${id}', '${picture}', '', NULL, NULL, ${more.bookmarked ?? 0}, 'screen', 0, ${more.url ? `'${more.url}'` : "NULL"}, 1, NULL, NULL);`;
/** A screen whose full-size picture Reprise moved into a movie of old screens: only its thumbnail stays in captures. */
const archived = (id: string, movie: string, offset: number | null, thumbnail: string, more: { at?: number } = {}) =>
  `INSERT INTO moments VALUES ('${id}', ${more.at ?? 1900000000}, 'Safari', 'com.apple.Safari', 'Page ${id}', 'Text ${id}', '', '${thumbnail}', '${movie}', ${offset ?? "NULL"}, 0, 'screen', 0, NULL, 1, NULL, NULL);`;

it("opens a file of several pieces only when each is whole and in its place", async () => {
  const content = heic(150_000), sealed = sealFile(content, master), piece = (1 << 16) + 16;
  let files!: Parameters<typeof copyRepriseFile>[0];
  library("");
  await withRepriseLibrary({ source: root, recoveryKey: recoveryKeyOf(master), db }, async (_, found) => { files = found; });
  const target = join(dir, "out");
  const copy = async (bytes: Buffer, key = files.key) => {
    rmSync(target, { force: true });
    put("captures/a.heic", bytes);
    return copyRepriseFile({ root, key }, "picture", "captures/a.heic", target);
  };
  for (const right of [content, content.subarray(0, 1 << 16), content.subarray(0, 1 << 17)]) {
    expect(await copy(sealFile(right, master))).toEqual({ bytes: right.length, type: "image/heic" });
    expect(readFileSync(target).equals(right)).toBe(true);
  }
  // Reprise had not come to this one yet.
  expect(await copy(content)).toEqual({ bytes: content.length, type: "image/heic" });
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
  await expect(copyRepriseFile({ root }, "picture", "captures/a.heic", join(dir, "other"))).rejects.toThrow("damaged");

  // What is no picture stays out, whatever its name says: other content, nothing, and a sealed file whose first letters are damaged.
  const magic = Buffer.from(sealed);
  magic[0]! ^= 1;
  for (const wrong of [magic, Buffer.from("SQLite format 3\0 and more"), m4a(500), Buffer.alloc(0), sealFile(randomBytes(500), master), sealFile(Buffer.alloc(0), master)]) {
    await expect(copy(wrong)).rejects.toThrow("not a picture or a recording");
  }
});

it("reads nothing outside the folder of Reprise", async () => {
  writeFileSync(join(dir, "secret.png"), png(50));
  symlinkSync(join(dir, "secret.png"), join(root, "captures", "link.png"));
  put("captures/.hidden.png", png(50));
  put("captures/b.png", png(50));
  put("private.png", png(50));
  put("meetings/m.png", png(50));
  mkdirSync(join(root, "captures", "folder.png"));
  mkdirSync(join(root, "elsewhere"));
  put("elsewhere/e.png", png(50));
  // Links that stay in the folder of Reprise.
  symlinkSync(join(root, "private.png"), join(root, "captures", "inside.png"));
  symlinkSync(join(root, "elsewhere"), join(root, "captures", "way"));
  library([["a", "../secret.png"], ["b", "captures/../../secret.png"], ["c", join(dir, "secret.png")], ["d", "captures/link.png"], ["e", "captures/.hidden.png"], ["g", "captures/../captures/b.png"], ["f", "library.sqlite"],
    ["h", "captures/inside.png"], ["i", "captures/way/e.png"], ["j", "private.png"], ["k", "meetings/m.png"], ["l", "captures/folder.png"]]
    .map(([id, path]) => screen(id!, path!)).join("\n"));
  const report = await run();
  expect([report.imported, report.pictures, report.errors.length, uploads()]).toEqual([12, undefined, 12, []]);
  expect(JSON.stringify(report.errors)).not.toContain(dir);
});

it("brings pictures, bookmarks and addresses, each file once", async () => {
  const picture = heic(5000);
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
  const record = db.listRecords({ captures: true }).find(({ title }) => title === "Page a")!;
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
  const sound = m4a(9000), segments = [{ start: 61.5, end: 63, text: "두 번째", speaker: "Dr. A: [1]" }, { start: 0, end: 2, text: "Hello all" }];
  put("meetings/m.m4a", sealFile(sound, master));
  const summary = { overview: "We talked.", keyPoints: ["Ship it"], actionItems: [], decisions: ["Go"] };
  const rows = `INSERT INTO moments VALUES ('m', 1900000000, 'Meetings', '', 'Weekly', 'Hello all 두 번째', '', '', 'meetings/m.m4a', NULL, 0, 'meeting', 0, NULL, 1, '${JSON.stringify(segments)}', 90);
    INSERT INTO meeting_summaries VALUES ('m', '${JSON.stringify(summary)}');`;
  library(rows);
  // One that an earlier version of Solum has brought as a capture becomes the meeting. It is also older than captures are kept.
  await run({}, false);
  const { id } = db.listRecords({ captures: true }).find(({ title }) => title === "Weekly")!;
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
  const { id, properties } = db.listRecords({ captures: true }).find(({ title }) => title === "Weekly")!;
  const { createHash } = await import("node:crypto");
  const hash = createHash("sha256").update(JSON.stringify(["Weekly", "Hello all", "2030-03-17T17:46:40.000Z", "Meetings", undefined])).digest("hex");
  // An earlier version of Solum kept the meeting as a capture record; in this version that is a moment (#957).
  const old = (body: string) => {
    db.sqlite.prepare("DELETE FROM attachments WHERE record_id = ?").run(id);
    db.sqlite.prepare("DELETE FROM records WHERE id = ?").run(id);
    db.moments.create({ id, title: "Weekly", body, at: "2030-03-17T17:46:40.000Z", appName: "Meetings", provenance: "ocr",
      properties: { ...properties, kind: "transcript", repriseSourceHash: hash } });
  };
  old("Hello all");
  expect(await run({}, false)).toMatchObject({ updated: 1, errors: [] });
  expect(db.getRecord(id)).toMatchObject({ type: "event", properties: { kind: "meeting" } });
  old("My own words");
  expect(await run({}, false)).toMatchObject({ errors: [expect.stringContaining("local edits")] });
  expect(db.getRecord(id)).toMatchObject({ type: "capture", body: "My own words" });

});

it("stops where it is, and another import goes on", async () => {
  for (const id of ["a", "b", "c"]) put(`captures/${id}.png`, sealFile(png(3000), master));
  library(["a", "b", "c"].map((id, index) => screen(id, `captures/${id}.png`, { at: 1900000000 + index })).join("\n"));
  const stop = new AbortController();
  expect(await run({ signal: stop.signal, onProgress: ({ pictures }) => { if (pictures === 2) stop.abort(); } })).toMatchObject({ stopped: true, scanned: 2, pictures: 2, errors: [] });
  expect(await run()).toMatchObject({ imported: 1, pictures: 1, errors: [] });
  expect(uploads()).toHaveLength(3);
});

it("stops when the disk is nearly full, and leaves nothing half there", async () => {
  for (const id of ["a", "b"]) put(`captures/${id}.png`, sealFile(png(3000), master));
  const damaged = sealFile(png(200_000), master);
  damaged[190_000]! ^= 1;
  put("captures/bad.png", damaged);
  library(screen("bad", "captures/bad.png") + screen("a", "captures/a.png", { at: 1900000001 }) + screen("b", "captures/b.png", { at: 1900000002 }));
  const real = vi.mocked(statfs).getMockImplementation()!;
  // The copy of the library, and then the first picture.
  let left = 2;
  vi.mocked(statfs).mockImplementation((async (path: string) => ({ ...(await real(path)), ...(path.endsWith(".reprise-import") && left-- <= 0 && { bavail: 10 }) })) as unknown as typeof statfs);
  try {
    expect(await run()).toMatchObject({ scanned: 2, imported: 2, errors: [expect.stringContaining("damaged"), expect.stringContaining("not enough free space")] });
  } finally {
    vi.mocked(statfs).mockImplementation(real);
  }
  expect([uploads(), existsSync(join(db.workspaceDir, ".reprise-import"))]).toEqual([[], false]);
  expect(await run()).toMatchObject({ imported: 1, pictures: 2 });
});

it("removes at the start what did not arrive, wherever it was stopped, and never a file of a record", async () => {
  const { id } = db.createRecord({ type: "note", title: "x", provenance: "user_direct" });
  const left = () => (existsSync(join(db.workspaceDir, ".reprise-import")) ? readdirSync(join(db.workspaceDir, ".reprise-import")).length : 0);
  const name = "ab8f2b1e-6f0a-4d5e-9c1b-2a3d4e5f6a7b.png", inUploads = join(db.workspaceDir, "uploads", name);
  // Only a part of it has come.
  const first = await openStaging(db);
  writeFileSync(first.part, "x");
  expect(await clearStaging(db)).toBe(0);
  expect(left()).toBe(0);

  // It has its place, but the database was not told.
  const second = await openStaging(db);
  writeFileSync(second.part, "x");
  await second.announce(name);
  second.settle(name);
  writeFileSync(join(db.workspaceDir, "uploads", "other.png"), "mine");
  expect(await clearStaging(db)).toBe(0);
  expect([existsSync(inUploads), left(), uploads()]).toEqual([false, 0, ["other.png"]]);

  // The database was told.
  const third = await openStaging(db);
  writeFileSync(third.part, "x");
  await third.announce(name);
  db.transaction(() => {
    db.listFile({ id: "file", name: "a.png", mimeType: "image/png", sizeBytes: 1, relativePath: `uploads/${name}`, kind: "image", uploadedAt: new Date().toISOString() }, id);
    third.settle(name);
  });
  expect(await clearStaging(db)).toBe(0);
  expect([existsSync(inUploads), left()]).toEqual([true, 0]);

  // Another window puts the record into the trash before the mark is emptied. The trash keeps its files.
  const trashed = await openStaging(db), other = name.replace("ab", "cd"), { id: recordOfOther } = db.createRecord({ type: "note", title: "y", provenance: "user_direct" });
  writeFileSync(trashed.part, "x");
  await trashed.announce(other);
  db.transaction(() => {
    db.listFile({ id: "other", name: "a.png", mimeType: "image/png", sizeBytes: 1, relativePath: `uploads/${other}`, kind: "image", uploadedAt: new Date().toISOString() }, recordOfOther);
    trashed.settle(other);
  });
  const trash = new RecordTrash(db);
  trash.put(recordOfOther, "desktop_ui");
  expect(await clearStaging(db)).toBe(0);
  expect(existsSync(join(db.workspaceDir, "uploads", other))).toBe(true);
  // For good is for good.
  trash.purge(trash.list().items[0]!.id);
  expect([existsSync(join(db.workspaceDir, "uploads", other)), left()]).toEqual([false, 0]);

  // Neither another file nor one that is there already is moved.
  const strict = await openStaging(db);
  writeFileSync(strict.part, "x");
  await strict.announce(name);
  expect(() => strict.settle(name)).toThrow("there already");
  writeFileSync(`${strict.part}2`, "y");
  renameSync(`${strict.part}2`, strict.part);
  expect(() => strict.settle(name.replace("ab", "ef"))).toThrow("another file");
  await strict.end();
  expect(existsSync(inUploads)).toBe(true);

  // It goes on being so when the import ends by itself.
  const fourth = await openStaging(db);
  await fourth.end();
  expect([existsSync(inUploads), left()]).toEqual([true, 0]);
});

it("removes nothing by its name alone when another folder has taken the place of the uploads", async () => {
  const name = "ab8f2b1e-6f0a-4d5e-9c1b-2a3d4e5f6a7b.png", uploadsDir = join(db.workspaceDir, "uploads"), aside = join(dir, "aside");
  const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const swap = () => { renameSync(uploadsDir, aside); mkdirSync(uploadsDir); writeFileSync(join(uploadsDir, name), "mine"); };
  const back = () => { rmSync(uploadsDir, { recursive: true }); renameSync(aside, uploadsDir); };
  const begin = async () => {
    const staging = await openStaging(db);
    writeFileSync(staging.part, "x");
    await staging.announce(name);
    return staging;
  };
  // Before it was moved: it is still in the folder of the import, so that goes and nothing else.
  for (const finish of ["discard", "end", "start"] as const) {
    const staging = await begin();
    swap();
    expect(() => staging.settle(name)).toThrow("another folder");
    if (finish === "discard") await staging.discard();
    if (finish === "start") expect(await clearStaging(db)).toBe(0);
    else await staging.end();
    expect([readFileSync(join(uploadsDir, name), "utf8"), existsSync(staging.part), existsSync(join(db.workspaceDir, ".reprise-import"))]).toEqual(["mine", false, false]);
    back();
  }
  // After it was moved: it is elsewhere, so its mark waits until it can be found.
  const staging = await begin();
  staging.settle(name);
  swap();
  await expect(staging.discard()).rejects.toThrow("not where");
  await expect(staging.end()).rejects.toThrow("could not remove");
  expect(await clearStaging(db)).toBe(1);
  expect([readFileSync(join(uploadsDir, name), "utf8"), existsSync(join(aside, name))]).toEqual(["mine", true]);
  back();
  expect(await clearStaging(db)).toBe(0);
  expect([existsSync(join(uploadsDir, name)), existsSync(join(db.workspaceDir, ".reprise-import"))]).toEqual([false, false]);
  expect(said).toHaveBeenCalledTimes(1);
});

it("finds what did not arrive in what a restore has set aside, and leaves there what a record has", async () => {
  const name = "ab8f2b1e-6f0a-4d5e-9c1b-2a3d4e5f6a7b.png", backups = join(dir, "backups"), workspaceDir = db.workspaceDir;
  for (const listed of [false, true, "trashed"] as const) {
    const { id } = db.createRecord({ type: "note", title: "x", provenance: "user_direct" });
    const { name: backup } = await createBackup(db, backups);
    const staging = await openStaging(db);
    writeFileSync(staging.part, "x");
    await staging.announce(name);
    db.transaction(() => {
      if (listed) db.listFile({ id: "file", name: "a.png", mimeType: "image/png", sizeBytes: 1, relativePath: `uploads/${name}`, kind: "image", uploadedAt: new Date().toISOString() }, id);
      staging.settle(name);
    });
    if (listed === "trashed") new RecordTrash(db).put(id, "desktop_ui");
    await prepareRestore(db, backups, backup);
    db.close();
    await applyRestore(workspaceDir);
    db = new OneDb({ workspaceDir });
    const aside = readdirSync(workspaceDir).filter((entry) => entry.startsWith("before-restore-")).sort().at(-1)!;
    expect(existsSync(join(workspaceDir, aside, "uploads", name))).toBe(true);
    expect(await clearStaging(db)).toBe(0);
    expect([existsSync(join(workspaceDir, aside, "uploads", name)), existsSync(join(workspaceDir, ".reprise-import"))]).toEqual([!!listed, false]);
    await rm(join(workspaceDir, aside), { recursive: true });
  }
});

it("brings the address, the bookmark and the end to what an earlier import brought without them", async () => {
  const rows = (url: string, bookmarked: number, seconds: number) => `${screen("a", "", { url, bookmarked })}
    INSERT INTO moments VALUES ('m', 1900000000, 'Meetings', '', 'Weekly', 'Hello all', '', '', NULL, NULL, 0, 'meeting', 0, NULL, 1, NULL, ${seconds});`;
  library(rows("https://a.example/", 1, 60));
  await run({}, false);
  const find = (title: string) => db.listRecords({ captures: true }).find((record) => record.title === title)!;
  // As the version before has left it.
  const { id, properties: { url: _, repriseSeen: __, ...properties } } = find("Page a");
  db.updateOwnRecord(id, { properties: { ...properties, mine: 1 } });
  db.sqlite.prepare("DELETE FROM bookmarks").run();
  db.sqlite.prepare("DELETE FROM record_changes").run();
  const meeting = find("Weekly");
  db.updateOwnRecord(meeting.id, { endAt: null, properties: { ...meeting.properties, repriseSeen: undefined } });
  expect(await run({}, false)).toMatchObject({ imported: 0, errors: [] });
  expect(find("Page a")).toMatchObject({ bookmarkedAt: expect.any(String), properties: { url: "https://a.example/", mine: 1 } });
  expect(find("Weekly").endAt).toBe("2030-03-17T17:47:40.000Z");

  // What Reprise changes comes, and what the user has changed stays.
  library(rows("https://b.example/", 1, 90));
  db.setBookmark(id, false);
  await run({}, false);
  expect(find("Page a")).toMatchObject({ properties: { url: "https://b.example/" } });
  expect(find("Page a").bookmarkedAt).toBeUndefined();
  expect(find("Weekly").endAt).toBe("2030-03-17T17:48:10.000Z");
  db.updateOwnRecord(id, { properties: { ...find("Page a").properties, url: "https://mine.example/", repriseSeen: undefined } });
  db.updateRecord(meeting.id, { endAt: "2030-03-17T18:00:00.000Z" });
  library(rows("https://c.example/", 1, 120));
  await run({}, false);
  expect(find("Page a")).toMatchObject({ properties: { url: "https://mine.example/" } });
  expect([find("Page a").bookmarkedAt, find("Weekly").endAt]).toEqual([undefined, "2030-03-17T18:00:00.000Z"]);
});

it("brings the thumbnail of a screen whose picture is in a movie of old screens, and keeps the place of its frame", async () => {
  const thumb = heic(3200), legacy = Buffer.concat([Buffer.from("\xff\xd8\xff", "latin1"), randomBytes(897)]);
  put("captures/t1-thumb.heic", sealFile(thumb, master));
  put("captures/t2-thumb.jpg", legacy);
  library([
    archived("t1", "archive/2026-12-01/m.mp4", 2, "captures/t1-thumb.heic"),
    archived("t2", "archive/2026-12-01/m.mp4", 5, "captures/t2-thumb.jpg", { at: 1900000001 }),
    // No thumbnail was kept beside these, or it is gone from the folder.
    archived("t3", "archive/2026-12-01/m.mp4", 7, ""),
    archived("t4", "archive/2026-12-01/n.mp4", null, "captures/gone-thumb.heic"),
  ].join("\n"));
  // The movies themselves are not read, so the folder has no archive.
  const report = await run();
  expect(report).toMatchObject({ imported: 4, pictures: 2, inMovies: 2, bytes: 4100, errors: [expect.stringContaining("missing")] });
  const find = (title: string) => db.listRecords({ captures: true }).find((record) => record.title === title)!;
  expect(find("Page t1")).toMatchObject({ type: "capture", properties: { repriseMovie: { path: "archive/2026-12-01/m.mp4", offset: 2 } } });
  const [first] = db.listAttachments(find("Page t1").id);
  expect(first).toMatchObject({ name: "t1-thumb.heic", mimeType: "image/heic", kind: "image", sizeBytes: 3200 });
  expect(readFileSync(join(db.workspaceDir, first!.relativePath)).equals(thumb)).toBe(true);
  expect(find("Page t2")).toMatchObject({ properties: { repriseMovie: { path: "archive/2026-12-01/m.mp4", offset: 5 } } });
  const [second] = db.listAttachments(find("Page t2").id);
  expect(second).toMatchObject({ name: "t2-thumb.jpg", mimeType: "image/jpeg", kind: "image", sizeBytes: 900 });
  expect(readFileSync(join(db.workspaceDir, second!.relativePath)).equals(legacy)).toBe(true);
  expect(find("Page t3")).toMatchObject({ properties: { repriseMovie: { path: "archive/2026-12-01/m.mp4", offset: 7 } } });
  expect(find("Page t4")).toMatchObject({ properties: { repriseMovie: { path: "archive/2026-12-01/n.mp4" } } });
  expect(find("Page t4").properties.repriseMovie).not.toHaveProperty("offset");
  expect(db.listAttachments(find("Page t3").id)).toEqual([]);
  expect(db.listAttachments(find("Page t4").id)).toEqual([]);

  // Neither twice: what came stays, and what is only in a movie stays reported as such.
  const again = await run();
  expect(again).toMatchObject({ imported: 0, inMovies: 2, errors: [expect.stringContaining("missing")] });
  expect([again.pictures, again.bytes, uploads().length]).toEqual([undefined, undefined, 2]);
});

it("gives a record that an earlier import brought without a picture its thumbnail and the place of its frame", async () => {
  const thumb = heic(2400);
  put("captures/old-thumb.heic", sealFile(thumb, master));
  library(archived("old", "archive/2026-11-30/a.mp4", 4, "captures/old-thumb.heic"));
  // Only the text came, at the end of the import that is still in it.
  expect(await run({}, false)).toMatchObject({ imported: 1, errors: [] });
  const before = db.listRecords({ captures: true })[0]!;
  // What a version before this one stored: no place of the frame, and no picture.
  const { repriseMovie: _, ...properties } = before.properties;
  db.updateOwnRecord(before.id, { properties: { ...properties, mine: 1 } });
  expect([db.getRecord(before.id)!.properties.repriseMovie, db.listAttachments(before.id)]).toEqual([undefined, []]);

  const report = await run();
  expect(report).toMatchObject({ imported: 0, pictures: 1, errors: [] });
  expect(report.inMovies).toBeUndefined();
  const record = db.getRecord(before.id)!;
  expect(record.properties).toMatchObject({ mine: 1, repriseMovie: { path: "archive/2026-11-30/a.mp4", offset: 4 } });
  const [file] = db.listAttachments(record.id);
  expect(file).toMatchObject({ name: "old-thumb.heic", mimeType: "image/heic", kind: "image", sizeBytes: 2400 });
  expect(readFileSync(join(db.workspaceDir, file!.relativePath)).equals(thumb)).toBe(true);
});
