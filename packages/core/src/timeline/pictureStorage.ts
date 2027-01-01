import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, linkSync, lstatSync, mkdirSync, realpathSync, rmSync, type BigIntStats } from "node:fs";
import { dirname, extname, join, posix } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { OneDb } from "../db/oneDb.js";
import { MOMENT_MS } from "../db/recordSearch.js";
import { lockJob } from "../scheduler/jobLock.js";
import { getSettings } from "../settings/settings.js";

const DAY_MS = 86_400_000;
const UPLOADS_DIR = "uploads";
/** macOS' own image tool, at its fixed path: never found through PATH and never run through a shell. */
const SIPS = "/usr/bin/sips";
const PMSET = "/usr/bin/pmset";
const TIMEOUT_MS = 30_000;
/** The name of a temporary folder inside `uploads/` that only this run made and only it removes. */
const TEMP_DIR = /^\.shrink-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Runs a macOS system program directly, without a shell. Injected in tests; the real programs are the default. */
export type PictureRun = (program: string, args: string[]) => { status: number; stdout: string; stderr: string };

export interface PictureCompactionOptions {
  /** `process.platform` by default. The encoding tool is macOS' own, so nothing runs on other systems. */
  platform?: NodeJS.Platform;
  run?: PictureRun;
  now?: Date;
  /** The setting as it is right now. Read before every picture and again before it is taken over, so turning it off stops a run that is going on. */
  currentDays?: () => number;
}

/** Why a run did nothing or stopped: another system, the setting turned off, a recording, battery power, power that could not be confirmed, or another run already going on. */
export type PictureSkip = "unsupported" | "off" | "recording" | "battery" | "power-unknown" | "busy";

export interface PictureCompactionResult {
  /** Pictures half the size that are now the file of their capture. */
  compressed: number;
  bytesSaved: number;
  /** Pictures left whole because they are bookmarked, in use or no longer as Solum wrote them. */
  kept: number;
  /** Pictures that the encoder did not make smaller; they are remembered and not tried again. */
  unchanged: number;
  /** Pictures that could not be changed now. The original stays, and the next night tries again. */
  failed: number;
  /** Why the run stopped or did nothing, when it did: another system, the setting off, a recording, battery, unconfirmed power or another run holding the pictures. */
  skipped?: PictureSkip;
}

/** One picture that was looked at, once: this is what keeps the night from trying it again. */
const SCHEMA = `CREATE TABLE IF NOT EXISTS picture_compaction (
  attachment_id TEXT PRIMARY KEY,
  compacted_at TEXT NOT NULL,
  original_bytes INTEGER NOT NULL,
  new_bytes INTEGER NOT NULL,
  original_width INTEGER NOT NULL,
  original_height INTEGER NOT NULL,
  width INTEGER NOT NULL,
  height INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS picture_compaction_pending (
  output_path TEXT PRIMARY KEY,
  temp_dir TEXT NOT NULL,
  run_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'encoding',
  temp_dev TEXT,
  temp_ino TEXT,
  file_dev TEXT,
  file_ino TEXT,
  file_size INTEGER,
  source_path TEXT,
  source_dev TEXT,
  source_ino TEXT,
  source_size INTEGER
) WITHOUT ROWID;`;

/** Columns added to a note written by an earlier version of this feature; they stay nullable, and a note without an identity never authorises removing anything. */
const PENDING_COLUMNS: readonly [name: string, definition: string][] = [
  ["phase", "TEXT NOT NULL DEFAULT 'encoding'"],
  ["temp_dev", "TEXT"],
  ["temp_ino", "TEXT"],
  ["file_dev", "TEXT"],
  ["file_ino", "TEXT"],
  ["file_size", "INTEGER"],
  ["source_path", "TEXT"],
  ["source_dev", "TEXT"],
  ["source_ino", "TEXT"],
  ["source_size", "INTEGER"],
];

interface PendingRow {
  outputPath: string;
  tempDir: string;
  runId: string;
  createdAt: string;
  phase: string;
  tempDev: string | null;
  tempIno: string | null;
  fileDev: string | null;
  fileIno: string | null;
  fileSize: number | null;
  sourcePath: string | null;
  sourceDev: string | null;
  sourceIno: string | null;
  sourceSize: number | null;
}

function runProgram(program: string, args: string[]): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(program, args, { encoding: "utf8", timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    const failure = error as { status?: number | null; stdout?: string | Buffer; stderr?: string | Buffer };
    return typeof failure.status === "number"
      ? { status: failure.status, stdout: String(failure.stdout ?? ""), stderr: String(failure.stderr ?? "") }
      : { status: -1, stdout: "", stderr: "" };
  }
}

export type PowerSource = "ac" | "battery" | "unknown";

/**
 * What `pmset -g batt` says right now. Anything besides a clear "AC Power" — a failure, an empty or unfamiliar answer,
 * a UPS — is `unknown`, and nothing runs then: guessing wrong would spend a battery the user meant to keep.
 */
export function powerSource(options: PictureCompactionOptions = {}): PowerSource {
  if ((options.platform ?? process.platform) !== "darwin") return "ac";
  const result = (options.run ?? runProgram)(PMSET, ["-g", "batt"]);
  if (result.status !== 0) return "unknown";
  if (/Battery Power/i.test(result.stdout)) return "battery";
  if (/AC Power/i.test(result.stdout)) return "ac";
  return "unknown";
}

/** True unless the Mac is clearly on wall power: on battery, or when the power source cannot be confirmed. */
export function onBatteryPower(options: PictureCompactionOptions = {}): boolean {
  return powerSource(options) !== "ac";
}

/** A portable on-disk name, kept well under the common 255-byte filename limit. The same rule OneDb uses for uploads. */
function diskName(name: string): string {
  const base = name.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f\u007f]/g, "").trim() ?? "";
  const safe = base.replace(/[<>:"|?*]/g, "_").replace(/[. ]+$/, "");
  const rawExt = extname(safe);
  const ext = Buffer.byteLength(rawExt) <= 16 ? rawExt : "";
  let stem = "";
  for (const char of safe.slice(0, safe.length - ext.length)) {
    if (Buffer.byteLength(stem + char) > 120) break;
    stem += char;
  }
  return (stem || "file") + ext;
}

interface Dimensions { width: number; height: number }

function dimensions(path: string, options: PictureCompactionOptions): Dimensions | undefined {
  const result = (options.run ?? runProgram)(SIPS, ["-g", "pixelWidth", "-g", "pixelHeight", path]);
  if (result.status !== 0) return undefined;
  const width = Number(result.stdout.match(/pixelWidth:\s*(\d+)/)?.[1]);
  const height = Number(result.stdout.match(/pixelHeight:\s*(\d+)/)?.[1]);
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 ? { width, height } : undefined;
}

/** The canonical `uploads/` folder of a workspace and the identity of the folder itself. */
interface Uploads {
  dir: string;
  dev: bigint;
  ino: bigint;
}

/**
 * `uploads/` inside the workspace, through its real path. It has to be a real folder directly inside the workspace:
 * a link, also one of its ancestors, could lead outside or back somewhere else, so nothing is touched then.
 */
function uploadsDir(workspaceDir: string): Uploads | undefined {
  try {
    const workspace = realpathSync(workspaceDir);
    const dir = join(workspace, UPLOADS_DIR);
    const info = lstatSync(dir, { bigint: true, throwIfNoEntry: false });
    if (!info || info.isSymbolicLink() || !info.isDirectory()) return undefined;
    if (dirname(dir) !== workspace || realpathSync(dir) !== dir) return undefined;
    return { dir, dev: info.dev, ino: info.ino };
  } catch {
    return undefined;
  }
}

/** A path Solum itself writes for an upload: exactly `uploads/<one name>`, with no way out of that folder. */
function uploadFileName(relativePath: string): string | undefined {
  if (!relativePath.startsWith(`${UPLOADS_DIR}/`)) return undefined;
  const fileName = relativePath.slice(UPLOADS_DIR.length + 1);
  if (!fileName || fileName === "." || fileName === "..") return undefined;
  if (/[/\\\u0000-\u001f\u007f]/.test(fileName)) return undefined;
  if (posix.normalize(relativePath) !== relativePath || posix.basename(relativePath) !== fileName) return undefined;
  return fileName;
}

interface OwnedFile {
  path: string;
  info: BigIntStats;
  uploads: Uploads;
}

interface Candidate {
  id: string;
  recordId: string;
  name: string;
  relativePath: string;
  sizeBytes: number;
  happened: number;
}

type OneOutcome =
  | { outcome: "compressed"; saved: number }
  | { outcome: "kept" | "unchanged" | "failed" }
  | { outcome: "stopped"; skipped: PictureSkip };

/**
 * Makes old pictures of captures smaller by themselves, with the Mac's own encoder. A picture of a capture older than
 * the chosen days is written anew at half its width and height in a private folder of its own, read back to confirm it,
 * and only then does the database and the capture point at the new file; the old file is removed after that. Bookmarked
 * captures keep their full picture, a picture that is already compacted is not looked at again, and nothing runs on
 * battery power (or when the power source cannot be confirmed) or during a recording, or anywhere but macOS. Every
 * picture checks those conditions again, and so does the step that takes the picture over, so a recording or a changed
 * setting stops a run that is already going on.
 *
 * Only one run at a time works on a workspace, across processes: it holds an SQLite write transaction on a lock file of
 * its own, which the operating system drops however the process ends. A second run fails closed with `busy` and touches
 * nothing. Before anything can be removed, the note a run leaves names the identity (device and inode) of the private
 * temporary folder it made and of the encoded file it wrote, and the phase the picture has reached; cleanup, here or on
 * a later run, removes a path only when it is still exactly the recorded one, and leaves the note in place whenever a
 * path was replaced, collides with something else or cannot be inspected.
 */
export class CapturePictures {
  constructor(private readonly db: OneDb) {
    db.sqlite.exec(SCHEMA);
    const columns = new Set((db.sqlite.prepare("PRAGMA table_info(picture_compaction_pending)").all() as { name: string }[]).map((column) => column.name));
    for (const [name, definition] of PENDING_COLUMNS) {
      if (!columns.has(name)) db.sqlite.exec(`ALTER TABLE picture_compaction_pending ADD COLUMN ${name} ${definition}`);
    }
  }

  async shrink(days: number, options: PictureCompactionOptions = {}): Promise<PictureCompactionResult> {
    const result: PictureCompactionResult = { compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 };
    if ((options.platform ?? process.platform) !== "darwin") return { ...result, skipped: "unsupported" };
    // One run at a time for this workspace, across processes and connections. While another run holds the lock,
    // nothing is touched at all: its temporary folder and note belong to it until it finishes or dies.
    let release: (() => void) | null;
    try {
      release = lockJob(this.db, "picture-compaction");
    } catch {
      release = null;
    }
    if (!release) return { ...result, skipped: "busy" };
    try {
      // Whatever an interrupted run left behind before a picture was taken over is removed first.
      this.clearInterrupted();
      // A file of a run that stopped right after taking a picture over is removed here, even when nothing is left to shrink.
      this.db.removeDeletedFiles();
      if (!Number.isFinite(days) || days <= 0) return result;
      const now = (options.now ?? new Date()).getTime();
      const currentDays = options.currentDays ?? (() => getSettings(this.db).advanced.shrinkCapturePicturesDays);
      const cutoff = now - days * DAY_MS;
      // Pictures of moments live in their own store (#957); a starred moment keeps its full picture.
      const candidates = this.db.sqlite.prepare(`
        SELECT a.id, a.moment_id AS recordId, a.name, a.relative_path AS relativePath, a.size_bytes AS sizeBytes, ${MOMENT_MS} AS happened
        FROM attachments a JOIN moments m ON m.id = a.moment_id
        LEFT JOIN picture_compaction p ON p.attachment_id = a.id
        WHERE a.kind = 'image' AND m.bookmarked_at IS NULL AND p.attachment_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM moment_links l WHERE l.part_id = m.id OR l.whole_id = m.id)
          AND ${MOMENT_MS} < ?
        ORDER BY ${MOMENT_MS}, a.rowid
      `).all(cutoff) as unknown as Candidate[];
      if (!candidates.length) return result;
      const runId = randomUUID();
      for (const candidate of candidates) {
        // A moment that was starred or linked from a record while the pictures before it were being made smaller stays whole.
        if (this.bookmarked(candidate.recordId) || this.linked(candidate.recordId)) {
          result.kept++;
          await setImmediate();
          continue;
        }
        // Look at the conditions again for every picture: a recording, the battery or a changed setting stops the run here.
        const gate = this.gate(now, options, currentDays);
        if ("stopped" in gate) { result.skipped = gate.stopped; break; }
        if (!(candidate.happened < gate.cutoff)) break;
        const outcome = this.one(candidate, now, runId, options, currentDays);
        if (outcome.outcome === "stopped") { result.skipped = outcome.skipped; break; }
        if (outcome.outcome === "compressed") { result.compressed++; result.bytesSaved += outcome.saved; }
        else result[outcome.outcome]++;
        // Let the rest of the daemon work between two pictures.
        await setImmediate();
      }
      this.db.removeDeletedFiles();
      this.clearInterrupted();
      return result;
    } finally {
      release();
    }
  }

  /** Where the run must stop right now, or the moment under which captures are old enough. */
  private gate(now: number, options: PictureCompactionOptions, currentDays: () => number): { cutoff: number } | { stopped: PictureSkip } {
    const days = currentDays();
    if (!Number.isFinite(days) || days <= 0) return { stopped: "off" };
    if (this.recording()) return { stopped: "recording" };
    const power = powerSource(options);
    if (power === "battery") return { stopped: "battery" };
    if (power !== "ac") return { stopped: "power-unknown" };
    return { cutoff: now - days * DAY_MS };
  }

  private recording(): boolean {
    return this.db.sqlite.prepare("SELECT 1 FROM recordings WHERE lane = 1").get() !== undefined;
  }

  private bookmarked(momentId: string): boolean {
    return this.db.sqlite.prepare("SELECT 1 FROM moments WHERE id = ? AND bookmarked_at IS NOT NULL").get(momentId) !== undefined;
  }

  private linked(momentId: string): boolean {
    return this.db.sqlite.prepare("SELECT 1 FROM moment_links WHERE part_id = ? OR whole_id = ? LIMIT 1").get(momentId, momentId) !== undefined;
  }

  private uploads(): Uploads | undefined {
    return uploadsDir(this.db.workspaceDir);
  }

  /** A file the database points at in `uploads/`, through its real path, with its identity as it is now. */
  private ownedUpload(relativePath: string): OwnedFile | undefined {
    try {
      const uploads = this.uploads();
      if (!uploads) return undefined;
      const fileName = uploadFileName(relativePath);
      if (!fileName) return undefined;
      const path = join(uploads.dir, fileName);
      if (dirname(path) !== uploads.dir) return undefined;
      const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (!info || info.isSymbolicLink() || !info.isFile() || info.size <= 0n) return undefined;
      if (realpathSync(path) !== path) return undefined;
      return { path, info, uploads };
    } catch {
      return undefined;
    }
  }

  /** True when the source is still the very same file, at the very same place, with the very same bytes. */
  private sourceUnchanged(source: OwnedFile): boolean {
    try {
      const uploads = this.uploads();
      if (!uploads || uploads.dir !== source.uploads.dir || uploads.dev !== source.uploads.dev || uploads.ino !== source.uploads.ino) return false;
      if (dirname(source.path) !== uploads.dir) return false;
      const info = lstatSync(source.path, { bigint: true, throwIfNoEntry: false });
      if (!info || info.isSymbolicLink() || !info.isFile()) return false;
      if (info.dev !== source.info.dev || info.ino !== source.info.ino || info.size !== source.info.size || info.mtimeNs !== source.info.mtimeNs) return false;
      return realpathSync(source.path) === source.path;
    } catch {
      return false;
    }
  }

  /** True when the new file at its final name is still the very file that was made and put there. */
  private publishedUnchanged(target: string, published: BigIntStats, uploads: Uploads): boolean {
    try {
      const current = this.uploads();
      if (!current || current.dir !== uploads.dir || current.dev !== uploads.dev || current.ino !== uploads.ino) return false;
      if (dirname(target) !== current.dir) return false;
      const info = lstatSync(target, { bigint: true, throwIfNoEntry: false });
      if (!info || info.isSymbolicLink() || !info.isFile()) return false;
      if (info.dev !== published.dev || info.ino !== published.ino || info.size !== published.size) return false;
      return realpathSync(target) === target;
    } catch {
      return false;
    }
  }

  private pathInUse(relativePath: string): boolean {
    if (this.db.sqlite.prepare("SELECT 1 FROM attachments WHERE relative_path = ?").get(relativePath) !== undefined) return true;
    return this.db.sqlite.prepare("SELECT 1 FROM trash, json_each(trash.attachments) WHERE json_extract(value, '$.relative_path') = ? LIMIT 1").get(relativePath) !== undefined;
  }

  /**
   * Removes the new files and temporary folders that a run stopped before it took a picture over has left. A path is
   * removed only while it is still the exact folder or file whose identity the note recorded; a path that was replaced
   * (for instance by a symlink), holds something else, or cannot be inspected is left untouched and its note stays.
   */
  private clearInterrupted(): void {
    const rows = this.db.sqlite.prepare(`
      SELECT output_path AS outputPath, temp_dir AS tempDir, run_id AS runId, created_at AS createdAt, phase,
             temp_dev AS tempDev, temp_ino AS tempIno, file_dev AS fileDev, file_ino AS fileIno, file_size AS fileSize,
             source_path AS sourcePath, source_dev AS sourceDev, source_ino AS sourceIno, source_size AS sourceSize
      FROM picture_compaction_pending ORDER BY created_at, output_path
    `).all() as unknown as PendingRow[];
    if (!rows.length) return;
    const uploads = this.uploads();
    // Without the canonical uploads folder nothing can be identified: every note and every file waits for a later run.
    if (!uploads) return;
    const remove = this.db.sqlite.prepare("DELETE FROM picture_compaction_pending WHERE output_path = ? AND run_id = ?");
    for (const row of rows) {
      try {
        if (this.recoverRow(row, uploads)) remove.run(row.outputPath, row.runId);
      } catch {
        // Not verifiable now: the note stays, and the next run tries again.
      }
    }
  }

  /** True only when everything the note owns is gone (or the database has taken the picture over) and nothing is left unresolved. */
  private recoverRow(row: PendingRow, uploads: Uploads): boolean {
    // The temporary folder: it is removed only when it is the very folder whose identity was recorded before any file was written into it.
    const tempName = row.tempDir.startsWith(`${UPLOADS_DIR}/`) ? row.tempDir.slice(UPLOADS_DIR.length + 1) : "";
    if (!TEMP_DIR.test(tempName)) return false;
    const tempPath = join(uploads.dir, tempName);
    if (dirname(tempPath) !== uploads.dir) return false;
    const tempInfo = lstatSync(tempPath, { bigint: true, throwIfNoEntry: false });
    if (row.tempDev === null || row.tempIno === null) {
      // No folder was ever recorded as this run's own: an existing one is not ours to touch.
      if (tempInfo) return false;
    } else if (tempInfo) {
      const mine = !tempInfo.isSymbolicLink() && tempInfo.isDirectory()
        && tempInfo.dev.toString() === row.tempDev && tempInfo.ino.toString() === row.tempIno
        && realpathSync(tempPath) === tempPath;
      if (!mine) return false;
      rmSync(tempPath, { recursive: true, force: true });
      if (lstatSync(tempPath, { bigint: true, throwIfNoEntry: false })) return false;
    }

    // The final file. Once the database took the picture over the attachment owns that path and it is never removed here.
    const fileName = uploadFileName(row.outputPath);
    if (!fileName) return false;
    const outputPath = join(uploads.dir, fileName);
    if (dirname(outputPath) !== uploads.dir) return false;
    if (row.phase === "committed") return this.recoverCommitted(row, uploads, outputPath);
    const outInfo = lstatSync(outputPath, { bigint: true, throwIfNoEntry: false });
    if (!outInfo) return true;
    // Before the database took it over, a file at the final name is this run's own only when it is the recorded inode.
    if (row.fileDev === null || row.fileIno === null || row.fileSize === null) return false;
    const mine = !outInfo.isSymbolicLink() && outInfo.isFile()
      && outInfo.dev.toString() === row.fileDev && outInfo.ino.toString() === row.fileIno
      && Number(outInfo.size) === row.fileSize && realpathSync(outputPath) === outputPath;
    if (!mine) return false;
    if (this.pathInUse(row.outputPath)) return false;
    rmSync(outputPath, { force: true });
    return !lstatSync(outputPath, { bigint: true, throwIfNoEntry: false });
  }

  /**
   * A note that the database has already taken a picture over: the recorded original is removed only while an
   * attachment still points at the recorded final file and that file is still the very file the note recorded.
   * When the final file is gone or was replaced, the original stays as the only intact picture and the note stays
   * unresolved: a missing output is never taken as permission to delete the original.
   */
  private recoverCommitted(row: PendingRow, uploads: Uploads, outputPath: string): boolean {
    // Nothing was to be removed (the encoder made no smaller file): the attachment kept its original picture.
    if (row.sourcePath === null) return true;
    if (this.db.sqlite.prepare("SELECT 1 FROM attachments WHERE relative_path = ?").get(row.outputPath) === undefined) return false;
    const outInfo = lstatSync(outputPath, { bigint: true, throwIfNoEntry: false });
    if (!outInfo || outInfo.isSymbolicLink() || !outInfo.isFile()) return false;
    if (row.fileDev === null || row.fileIno === null || row.fileSize === null) return false;
    const published = outInfo.dev.toString() === row.fileDev && outInfo.ino.toString() === row.fileIno
      && Number(outInfo.size) === row.fileSize && realpathSync(outputPath) === outputPath;
    if (!published) return false;
    return this.recoverSource(row, uploads);
  }

  /**
   * Removes the old picture of a note that the database has already taken over, and only while the file at the recorded
   * path is still the very file whose identity the note recorded. A path that was moved away, replaced by an unrelated
   * file, used by someone else or cannot be inspected is left untouched, and its note stays.
   */
  private recoverSource(row: PendingRow, uploads: Uploads): boolean {
    // Written before the original was removed (or nothing was to be removed, as when the encoder made no smaller file).
    if (row.sourcePath === null) return true;
    const fileName = uploadFileName(row.sourcePath);
    if (!fileName) return false;
    const sourcePath = join(uploads.dir, fileName);
    if (dirname(sourcePath) !== uploads.dir) return false;
    const info = lstatSync(sourcePath, { bigint: true, throwIfNoEntry: false });
    if (!info) return true;
    if (row.sourceDev === null || row.sourceIno === null || row.sourceSize === null) return false;
    const mine = !info.isSymbolicLink() && info.isFile()
      && info.dev.toString() === row.sourceDev && info.ino.toString() === row.sourceIno
      && Number(info.size) === row.sourceSize && realpathSync(sourcePath) === sourcePath;
    if (!mine) return false;
    if (this.pathInUse(row.sourcePath)) return false;
    rmSync(sourcePath, { force: true });
    return !lstatSync(sourcePath, { bigint: true, throwIfNoEntry: false });
  }

  private remember(attachmentId: string, now: Date, originalBytes: number, newBytes: number, before: Dimensions, after: Dimensions): void {
    this.db.sqlite.prepare(
      `INSERT OR REPLACE INTO picture_compaction
       (attachment_id, compacted_at, original_bytes, new_bytes, original_width, original_height, width, height)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(attachmentId, now.toISOString(), originalBytes, newBytes, before.width, before.height, after.width, after.height);
  }

  private one(candidate: Candidate, now: number, runId: string, options: PictureCompactionOptions, currentDays: () => number): OneOutcome {
    // Only files Solum wrote for this workspace, at the canonical path the database has, and still what the database says.
    const source = this.ownedUpload(candidate.relativePath);
    if (!source || Number(source.info.size) !== candidate.sizeBytes) return { outcome: "kept" };
    const before = dimensions(source.path, options);
    if (!before) return { outcome: "failed" };
    if (before.width < 2 || before.height < 2) return { outcome: "kept" };
    const width = Math.max(1, Math.floor(before.width / 2));
    const height = Math.max(1, Math.floor(before.height / 2));
    const uploads = this.uploads();
    if (!uploads || uploads.dir !== source.uploads.dir || uploads.dev !== source.uploads.dev || uploads.ino !== source.uploads.ino) return { outcome: "kept" };

    const fileName = `${randomUUID()}-${diskName(candidate.name)}`;
    const newRelative = `${UPLOADS_DIR}/${fileName}`;
    const target = join(uploads.dir, fileName);
    const tempName = `.shrink-${randomUUID()}`;
    const tempDirRelative = `${UPLOADS_DIR}/${tempName}`;
    const tempDir = join(uploads.dir, tempName);
    const tempOut = join(tempDir, fileName);

    let journaled = false;
    let tempMine = false;
    let tempIdentity: { dev: string; ino: string } | undefined;
    let fileIdentity: { dev: string; ino: string; size: number } | undefined;
    let linked: BigIntStats | undefined;
    let done = false;
    let pendingSource = false;
    try {
      // The folder of this run alone comes first: `mkdir` without `recursive` fails when anything is already there,
      // so a folder that was already at this name is never recorded as this run's own.
      mkdirSync(tempDir, { mode: 0o700 });
      tempMine = true;
      const tempInfo = lstatSync(tempDir, { bigint: true, throwIfNoEntry: false });
      if (!tempInfo || tempInfo.isSymbolicLink() || !tempInfo.isDirectory()
        || dirname(tempDir) !== uploads.dir || realpathSync(tempDir) !== tempDir) {
        tempMine = false;
        return { outcome: "failed" };
      }
      tempIdentity = { dev: tempInfo.dev.toString(), ino: tempInfo.ino.toString() };
      // The note records this folder's identity before a single file is written into it: a later run removes this
      // folder only while its inode is still the recorded one, never a folder that merely has the same name.
      this.db.sqlite.prepare(
        `INSERT INTO picture_compaction_pending (output_path, temp_dir, run_id, created_at, phase, temp_dev, temp_ino)
         VALUES (?, ?, ?, ?, 'encoding', ?, ?)`,
      ).run(newRelative, tempDirRelative, runId, new Date(now).toISOString(), tempIdentity.dev, tempIdentity.ino);
      journaled = true;

      const encoded = (options.run ?? runProgram)(SIPS, ["-z", String(height), String(width), source.path, "--out", tempOut]);
      if (encoded.status !== 0) return { outcome: "failed" };
      const made = lstatSync(tempOut, { bigint: true, throwIfNoEntry: false });
      if (!made || made.isSymbolicLink() || !made.isFile() || made.size === 0n) return { outcome: "failed" };
      if (dirname(tempOut) !== tempDir || realpathSync(tempOut) !== tempOut) return { outcome: "failed" };
      // Read the new file back: it has to be a picture of the size that was asked for.
      const size = dimensions(tempOut, options);
      if (!size || size.width !== width || size.height !== height) return { outcome: "failed" };
      chmodSync(tempOut, 0o600);

      // Record the encoded file's identity before it can be given its final name; a hard link shares this inode,
      // so a later run can tell this run's file at the final name from any other file that happens to be there.
      fileIdentity = { dev: made.dev.toString(), ino: made.ino.toString(), size: Number(made.size) };
      const encodedNote = this.db.sqlite.prepare(
        "UPDATE picture_compaction_pending SET file_dev = ?, file_ino = ?, file_size = ?, phase = 'encoded' WHERE output_path = ? AND run_id = ? AND phase = 'encoding'",
      ).run(fileIdentity.dev, fileIdentity.ino, fileIdentity.size, newRelative, runId);
      if (encodedNote.changes !== 1) return { outcome: "failed" };

      const smaller = made.size < source.info.size;
      if (smaller) {
        // Give it its final name without ever replacing or following something that is already there; the new file
        // stays this run's own file, the same inode that was just written and read back.
        linkSync(tempOut, target);
        const published = lstatSync(target, { bigint: true, throwIfNoEntry: false });
        if (!published || published.isSymbolicLink() || !published.isFile()
          || published.dev !== made.dev || published.ino !== made.ino || published.size !== made.size
          || realpathSync(target) !== target) {
          if (published && !published.isSymbolicLink() && published.dev === made.dev && published.ino === made.ino) rmSync(target, { force: true });
          return { outcome: "failed" };
        }
        linked = published;
        const linkedNote = this.db.sqlite.prepare(
          "UPDATE picture_compaction_pending SET phase = 'linked' WHERE output_path = ? AND run_id = ? AND phase = 'encoded'",
        ).run(newRelative, runId);
        if (linkedNote.changes !== 1) return { outcome: "failed" };
      }

      const decision = this.db.transaction((): OneOutcome => {
        // Look at everything once more right before the picture is taken over: conditions, source file, new file.
        const live = this.gate(now, options, currentDays);
        if ("stopped" in live) return { outcome: "stopped", skipped: live.stopped };
        if (!(candidate.happened < live.cutoff)) return { outcome: "kept" };
        if (!this.sourceUnchanged(source)) return { outcome: "kept" };
        if (linked && !this.publishedUnchanged(target, linked, uploads)) return { outcome: "kept" };

        const still = this.db.sqlite.prepare(`
          SELECT a.relative_path AS relativePath, a.size_bytes AS sizeBytes FROM attachments a JOIN moments m ON m.id = a.moment_id
          WHERE a.id = ? AND a.kind = 'image' AND m.bookmarked_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM moment_links l WHERE l.part_id = m.id OR l.whole_id = m.id)
            AND NOT EXISTS (SELECT 1 FROM picture_compaction p WHERE p.attachment_id = a.id)
            AND ${MOMENT_MS} < ?
        `).get(candidate.id, live.cutoff) as { relativePath: string; sizeBytes: number } | undefined;
        if (!still || still.relativePath !== candidate.relativePath || still.sizeBytes !== candidate.sizeBytes) return { outcome: "kept" };

        if (!smaller) {
          // Not smaller: keep the original picture, and remember the picture so the night does not try it again.
          this.remember(candidate.id, new Date(now), Number(source.info.size), Number(source.info.size), before, before);
          const settled = this.db.sqlite.prepare(
            "UPDATE picture_compaction_pending SET phase = 'committed' WHERE output_path = ? AND run_id = ? AND phase = 'encoded'",
          ).run(newRelative, runId);
          if (settled.changes !== 1) throw new Error("The picture compaction note is no longer there.");
          return { outcome: "unchanged" };
        }
        const { changes } = this.db.sqlite.prepare(
          "UPDATE attachments SET relative_path = ?, size_bytes = ? WHERE id = ? AND relative_path = ? AND size_bytes = ?",
        ).run(newRelative, Number(made.size), candidate.id, candidate.relativePath, candidate.sizeBytes);
        if (changes !== 1) return { outcome: "kept" };
        this.remember(candidate.id, new Date(now), Number(source.info.size), Number(made.size), before, size);
        // The old file's identity is recorded in the same transaction as the database taking the new picture over.
        // The old file is removed later only while the file at its path is still that recorded inode: a file that was
        // moved away and something else put in its place is never removed by its pathname alone.
        const settled = this.db.sqlite.prepare(
          "UPDATE picture_compaction_pending SET phase = 'committed', source_path = ?, source_dev = ?, source_ino = ?, source_size = ? WHERE output_path = ? AND run_id = ? AND phase = 'linked'",
        ).run(candidate.relativePath, source.info.dev.toString(), source.info.ino.toString(), Number(source.info.size), newRelative, runId);
        if (settled.changes !== 1) throw new Error("The picture compaction note is no longer there.");
        return { outcome: "compressed", saved: Number(source.info.size - made.size) };
      });
      if (decision.outcome === "compressed" || decision.outcome === "unchanged") done = true;
      if (decision.outcome === "compressed") pendingSource = true;
      return decision;
    } catch {
      return { outcome: "failed" };
    } finally {
      let clean = true;
      // The temporary folder goes only while it is still the very folder this run made (same device and inode).
      if (tempMine && tempIdentity) {
        try {
          const current = lstatSync(tempDir, { bigint: true, throwIfNoEntry: false });
          if (current) {
            const mine = !current.isSymbolicLink() && current.isDirectory()
              && current.dev.toString() === tempIdentity.dev && current.ino.toString() === tempIdentity.ino
              && realpathSync(tempDir) === tempDir;
            if (mine) {
              rmSync(tempDir, { recursive: true, force: true });
              if (lstatSync(tempDir, { bigint: true, throwIfNoEntry: false })) clean = false;
            } else {
              clean = false;
            }
          }
        } catch {
          clean = false;
        }
      }
      // A final file that the database does not point at is removed again, but only while it is still the very file made here.
      if (linked && !done) {
        try {
          const current = lstatSync(target, { bigint: true, throwIfNoEntry: false });
          if (current) {
            const mine = !current.isSymbolicLink() && current.isFile() && fileIdentity !== undefined
              && current.dev.toString() === fileIdentity.dev && current.ino.toString() === fileIdentity.ino && Number(current.size) === fileIdentity.size
              && realpathSync(target) === target;
            if (mine) rmSync(target, { force: true });
            else clean = false;
          }
        } catch {
          clean = false;
        }
      } else if (!linked && !done) {
        // An unowned file that took the final name before the link (an exclusive link refuses to replace it): the
        // collision is unresolved, so the note stays instead of being dropped as if nothing were left behind.
        try {
          if (lstatSync(target, { bigint: true, throwIfNoEntry: false })) clean = false;
        } catch {
          clean = false;
        }
      }
      // The note goes only once this run's leftovers are gone. After a picture was taken over it stays until the
      // recorded original has also been removed, which the checked cleanup does with the identities in this note.
      if (journaled && clean && !pendingSource) {
        try {
          this.db.sqlite.prepare("DELETE FROM picture_compaction_pending WHERE output_path = ? AND run_id = ?").run(newRelative, runId);
        } catch {
          // The note stays, and the next run removes what is left.
        }
      }
    }
  }
}
