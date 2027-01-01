import { randomUUID } from "node:crypto";
import { lstat, open, realpath, statfs } from "node:fs/promises";
import { basename, extname } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { OneDb } from "../db/oneDb.js";
import { mediaType } from "../mediaType.js";
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import { told } from "../texts.js";
import type { ExclusionRules, OneDbRecord, RepriseFramesSize, RepriseMigrationReport } from "../types.js";
import { copyRepriseFile, NoRoomError, placeOf, requireRoom, ROOM, type RepriseFiles } from "./repriseFiles.js";
import { isThumbnail } from "./repriseMigration.js";
import { openStaging, type Staging } from "./staging.js";

/**
 * Reads single frames out of a movie: one JPEG for each of `offsets` (in seconds), in their order, or null for one that it could not
 * read. Only macOS can, so solumd has one there and none elsewhere.
 */
export type ReadFrames = (movie: string, offsets: number[], signal?: AbortSignal) => AsyncIterable<Buffer | null>;

interface Frame { id: string; offset: number }
interface Request {
  db: OneDb;
  files: RepriseFiles;
  read: ReadFrames;
  /** Asked again for every picture, because a large run takes a while. */
  rules: () => ExclusionRules;
  signal?: AbortSignal;
}

/** How many movies are looked into before the user is asked, and how many frames of each. */
const LOOKS = 4, OF_EACH = 3;
/** Screens differ, so a few of them can only say about how large all are. */
const SPARE = 1.25;
// Old screens that Reprise moved into a movie are moments, in their own store (#957).
const RECORDS = "FROM moments WHERE id >= 'reprise-' AND id < 'reprise.' AND json_extract(properties, '$.repriseMovie.path') IS NOT NULL AND json_extract(properties, '$.repriseFrame') IS NULL";

/** Whether an old screen may still have only its small picture. It does not look at each, which can take a while. */
export const hasFramesLeft = (db: OneDb) => !!db.sqlite.prepare(`SELECT 1 ${RECORDS} LIMIT 1`).get();

/** The picture that the import has brought for this record. Its name is the one in Reprise, and its ending comes from what it is. */
function smallOf(record: OneDbRecord) {
  const from = record.properties.repriseFile;
  const stem = (name: string) => basename(name, extname(name));
  return typeof from === "string" ? record.attachments.find(({ kind, name }) => kind === "image" && stem(name) === stem(from)) : undefined;
}

/** Only for a screen that has no larger picture, and whose picture the user has not removed. */
function wants(record: OneDbRecord): boolean {
  const { repriseFile: from, repriseFrame } = record.properties;
  return !repriseFrame && (from === undefined || (typeof from === "string" && isThumbnail(from) && !!smallOf(record)));
}

function isExcluded({ title, body, properties: { appName, bundleId, url } }: OneDbRecord, rules: ExclusionRules): boolean {
  const text = (value: unknown) => (typeof value === "string" ? value : undefined), address = text(url);
  return !evaluateIngestFilter({
    kind: "capture", appName: text(appName), bundleId: text(bundleId), title, body, site: address && (URL.canParse(address) ? new URL(address).host : address),
  }, rules).allowed;
}

/** Those that are missing, by their movie, with the newest first: they are what a run that is stopped should have brought. */
async function framesLeft(db: OneDb, signal?: AbortSignal): Promise<Map<string, Frame[]>> {
  const movies = new Map<string, Frame[]>();
  let rested = Date.now();
  const rows = db.sqlite.prepare(`SELECT id, json_extract(properties, '$.repriseMovie.path') AS path, json_extract(properties, '$.repriseMovie.offset') AS offset ${RECORDS} ORDER BY at DESC`);
  for (const { id, path, offset } of rows.all()) {
    // Years of screens take a while, and the user goes on working.
    if (Date.now() - rested > 30) { await setImmediate(); signal?.throwIfAborted(); rested = Date.now(); }
    if (typeof path !== "string" || typeof offset !== "number" || offset < 0) continue;
    const record = db.getRecord(String(id));
    if (!record || !wants(record)) continue;
    const frames = movies.get(path) ?? [];
    movies.set(path, frames);
    frames.push({ id: record.id, offset });
  }
  return movies;
}

/** What it would take. It reads a few frames out of a few movies, and keeps none. */
export async function measureRepriseFrames({ db, files, read, rules, signal }: Request): Promise<RepriseFramesSize> {
  const root = await realpath(files.root), found: { path: string; frames: Frame[]; bytes: number }[] = [];
  let gone = 0;
  for (const [path, all] of await framesLeft(db, signal)) {
    signal?.throwIfAborted();
    const frames = all.filter(({ id }) => { const record = db.getRecord(id); return record && !isExcluded(record, rules()); });
    if (!frames.length) continue;
    const place = await placeOf(root, "movie", path).catch(() => null), info = place && await lstat(place).catch(() => null);
    if (info && info.isFile()) found.push({ path, frames, bytes: info.size });
    else gone += frames.length;
  }
  const count = found.reduce((sum, { frames }) => sum + frames.length, 0), movieBytes = found.reduce((sum, { bytes }) => sum + bytes, 0);
  const some = <T>(list: T[], most: number) => list.filter((_, index) => index % Math.ceil(list.length / most) === 0);
  let seen = 0, total = 0;
  if (found.length) {
    const staging = await openStaging(db);
    try {
      for (const { path, frames } of some(found, LOOKS)) {
        // One that is damaged says nothing about the others.
        if (!(await unseal(files, path, staging, signal))) continue;
        for await (const frame of read(staging.movie, some(frames, OF_EACH).map(({ offset }) => offset), signal)) {
          if (frame) { seen += 1; total += frame.length; }
        }
        await staging.dropMovie();
      }
    } finally {
      await staging.end();
    }
    signal?.throwIfAborted();
    if (!seen) throw told(Error, "No picture could be read out of the movies of Reprise. They may be damaged, or this Mac cannot play them.");
  }
  const bytes = seen ? Math.ceil((total / seen) * count * SPARE) : 0;
  return {
    count, gone, movies: { count: found.length, bytes: movieBytes }, bytes,
    needs: bytes + found.reduce((most, movie) => Math.max(most, movie.bytes), 0) + ROOM,
    freeBytes: await statfs(db.workspaceDir).then(({ bavail, bsize }) => bavail * bsize, () => null),
  };
}

/** A copy without encryption for the reader. False when there is none, so its frames cannot come. */
async function unseal(files: RepriseFiles, path: string, staging: Staging, signal?: AbortSignal): Promise<boolean> {
  try {
    return !!(await copyRepriseFile(files, "movie", path, staging.movie, signal));
  } catch (error) {
    if (signal?.aborted || error instanceof NoRoomError) throw error;
    await staging.dropMovie();
    return false;
  }
}

/**
 * Brings the full-size pictures of old screens, up to `atMost` bytes, which is what the user has seen and agreed to. Each takes the
 * place of the small one under the same id, so whatever names that picture shows the large one. Nothing else of the record changes.
 */
export async function bringRepriseFrames({ db, files, read, signal, atMost, onProgress, rules }: Request & {
  atMost: number; onProgress?: (report: RepriseMigrationReport) => void;
}): Promise<RepriseMigrationReport> {
  const movies = await framesLeft(db);
  const report: RepriseMigrationReport = {
    sourcePath: files.root, scanned: 0, imported: 0, filteredByExcludeApps: 0, indexedInMemory: 0, errors: [],
    total: [...movies.values()].reduce((sum, { length }) => sum + length, 0), pictures: 0, bytes: 0,
  };
  // Asked right before each step: the user can delete a record, remove its picture or exclude an app during a long run.
  const still = (id: string): "yes" | "no" | "excluded" => {
    const record = db.getRecord(id);
    return !record || !wants(record) ? "no" : isExcluded(record, rules()) ? "excluded" : "yes";
  };
  const pass = (count: number, as?: "gone" | "unread" | "filteredByExcludeApps") => {
    report.scanned += count;
    if (as) report[as] = (report[as] ?? 0) + count;
    onProgress?.(report);
  };
  const staging = await openStaging(db);
  try {
    for (const [path, all] of movies) {
      if (signal?.aborted || report.atLimit) break;
      const frames = all.filter(({ id }) => {
        const answer = still(id);
        if (answer !== "yes") pass(1, answer === "excluded" ? "filteredByExcludeApps" : undefined);
        return answer === "yes";
      });
      if (!frames.length) continue;
      if (await placeOf(await realpath(files.root), "movie", path).catch(() => "") === null) { pass(frames.length, "gone"); continue; }
      if (!(await unseal(files, path, staging, signal))) { pass(frames.length, "unread"); continue; }
      let next = 0;
      for await (const picture of read(staging.movie, frames.map(({ offset }) => offset), signal)) {
        const { id, offset } = frames[next++]!;
        if (signal?.aborted) break;
        if (!picture || mediaType("picture", picture) !== "image/jpeg") { pass(1, "unread"); continue; }
        const answer = still(id);
        if (answer !== "yes") { pass(1, answer === "excluded" ? "filteredByExcludeApps" : undefined); continue; }
        if (report.bytes! + picture.length > atMost) { report.atLimit = true; break; }
        if (await put(db, staging, id, { path, offset }, picture)) {
          report.pictures! += 1;
          report.bytes! += picture.length;
        }
        pass(1);
      }
      await staging.dropMovie();
      // The small ones whose place was taken.
      db.removeDeletedFiles({ scrub: false });
    }
  } catch (error) {
    if (!signal?.aborted) throw error;
  } finally {
    await staging.end();
  }
  if (signal?.aborted) report.stopped = true;
  return report;
}

/** False when the record went, or its picture did, while the file was written. */
async function put(db: OneDb, staging: Staging, recordId: string, frame: { path: string; offset: number }, picture: Buffer): Promise<boolean> {
  await requireRoom(db.workspaceDir, picture.length);
  try {
    const file = await open(staging.part, "wx", 0o600);
    try {
      await file.writeFile(picture);
      await file.sync();
    } finally {
      await file.close();
    }
    const id = randomUUID(), name = `${id}.jpg`, relativePath = `uploads/${name}`;
    await staging.announce(name);
    const came = db.transaction(() => {
      const record = db.getRecord(recordId);
      if (!record || !wants(record)) return false;
      const small = smallOf(record);
      if (small) {
        db.sqlite.prepare("UPDATE attachments SET name = ?, mime_type = 'image/jpeg', size_bytes = ?, relative_path = ? WHERE id = ?")
          .run(`${basename(small.name, extname(small.name)).replace(/-thumb$/, "")}.jpg`, picture.length, relativePath, small.id);
        db.sqlite.prepare("INSERT OR IGNORE INTO deleted_files VALUES (?)").run(small.relativePath);
        // The night may make old pictures smaller, once each. This is another one.
        if (db.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name = 'picture_compaction'").get()) db.sqlite.prepare("DELETE FROM picture_compaction WHERE attachment_id = ?").run(small.id);
      } else {
        db.listFile({ id, name: `${basename(frame.path, extname(frame.path))}-${frame.offset}.jpg`, mimeType: "image/jpeg", sizeBytes: picture.length, relativePath, kind: "image", uploadedAt: new Date().toISOString() }, recordId);
      }
      db.updateOwnRecord(recordId, { properties: { ...record.properties, repriseFrame: frame } });
      staging.settle(name);
      return true;
    });
    await (came ? staging.arrived() : staging.discard());
    return came;
  } catch (error) {
    await staging.discard();
    throw error;
  }
}
