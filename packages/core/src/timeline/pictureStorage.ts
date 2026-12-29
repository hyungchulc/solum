import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, rmSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import type { OneDb } from "../db/oneDb.js";
import { HAPPENED_MS } from "../db/recordSearch.js";

const DAY_MS = 86_400_000;
const UPLOADS_DIR = "uploads";
/** macOS' own image tool, at its fixed path: never found through PATH and never run through a shell. */
const SIPS = "/usr/bin/sips";
const PMSET = "/usr/bin/pmset";
const TIMEOUT_MS = 30_000;

/** Runs a macOS system program directly, without a shell. Injected in tests; the real programs are the default. */
export type PictureRun = (program: string, args: string[]) => { status: number; stdout: string; stderr: string };

export interface PictureCompactionOptions {
  /** `process.platform` by default. The encoding tool is macOS' own, so nothing runs on other systems. */
  platform?: NodeJS.Platform;
  run?: PictureRun;
  now?: Date;
}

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
  /** Why the whole run did nothing, when it did nothing: another system, a recording, battery power. */
  skipped?: "unsupported" | "recording" | "battery";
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
) WITHOUT ROWID;`;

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

/** True on a Mac that runs on its battery, when `pmset -g batt` says so. Other systems are never called a battery. */
export function onBatteryPower(options: PictureCompactionOptions = {}): boolean {
  if ((options.platform ?? process.platform) !== "darwin") return false;
  const result = (options.run ?? runProgram)(PMSET, ["-g", "batt"]);
  return result.status === 0 && /Battery Power/i.test(result.stdout);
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

interface Candidate {
  id: string;
  recordId: string;
  name: string;
  relativePath: string;
  sizeBytes: number;
}

/**
 * Makes old pictures of captures smaller by themselves, with the Mac's own encoder. A picture of a capture older than
 * the chosen days is written anew at half its width and height, read back to confirm it, and only then does the
 * database and the capture point at the new file; the old file is removed after that. Bookmarked captures keep their
 * full picture, a picture that is already compacted is not looked at again, and nothing runs on battery power or
 * during a recording, or anywhere but macOS.
 */
export class CapturePictures {
  constructor(private readonly db: OneDb) {
    db.sqlite.exec(SCHEMA);
  }

  async shrink(days: number, options: PictureCompactionOptions = {}): Promise<PictureCompactionResult> {
    const result: PictureCompactionResult = { compressed: 0, bytesSaved: 0, kept: 0, unchanged: 0, failed: 0 };
    if ((options.platform ?? process.platform) !== "darwin") return { ...result, skipped: "unsupported" };
    if (days <= 0) return result;
    const now = options.now ?? new Date();
    const cutoff = now.getTime() - days * DAY_MS;
    const candidates = this.db.sqlite.prepare(`
      SELECT a.id, a.record_id AS recordId, a.name, a.relative_path AS relativePath, a.size_bytes AS sizeBytes
      FROM attachments a JOIN records r ON r.id = a.record_id
      LEFT JOIN bookmarks b ON b.record_id = r.id
      LEFT JOIN picture_compaction p ON p.attachment_id = a.id
      WHERE r.type = 'capture' AND r.status IN ('inbox', 'archived') AND a.kind = 'image' AND b.record_id IS NULL AND p.attachment_id IS NULL
        AND ${HAPPENED_MS} < ?
      ORDER BY ${HAPPENED_MS}, a.rowid
    `).all(cutoff) as unknown as Candidate[];
    if (!candidates.length) return result;
    if (this.recording()) return { ...result, skipped: "recording" };
    if (onBatteryPower(options)) return { ...result, skipped: "battery" };
    for (const candidate of candidates) {
      // A capture that was bookmarked while the pictures before it were being made smaller stays whole.
      if (this.bookmarked(candidate.recordId)) { result.kept++; continue; }
      const outcome = this.one(candidate, now, cutoff, options);
      if (outcome.outcome === "compressed") { result.compressed++; result.bytesSaved += outcome.saved; }
      else result[outcome.outcome]++;
      // Let the rest of the daemon work between two pictures.
      await setImmediate();
    }
    this.db.removeDeletedFiles();
    return result;
  }

  private recording(): boolean {
    return this.db.sqlite.prepare("SELECT 1 FROM recordings WHERE lane = 1").get() !== undefined;
  }

  private bookmarked(recordId: string): boolean {
    return this.db.sqlite.prepare("SELECT 1 FROM bookmarks WHERE record_id = ?").get(recordId) !== undefined;
  }

  private remember(attachmentId: string, now: Date, originalBytes: number, newBytes: number, before: Dimensions, after: Dimensions): void {
    this.db.sqlite.prepare(
      `INSERT OR REPLACE INTO picture_compaction
       (attachment_id, compacted_at, original_bytes, new_bytes, original_width, original_height, width, height)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(attachmentId, now.toISOString(), originalBytes, newBytes, before.width, before.height, after.width, after.height);
  }

  private one(candidate: Candidate, now: Date, cutoff: number, options: PictureCompactionOptions): { outcome: "compressed"; saved: number } | { outcome: "kept" | "unchanged" | "failed" } {
    // Only files Solum wrote for this workspace, at the path the database has, and still what the database says.
    const relative = candidate.relativePath;
    if (!relative.startsWith(`${UPLOADS_DIR}/`) || relative.includes("..") || relative.includes("\\")) return { outcome: "kept" };
    const source = join(this.db.workspaceDir, relative);
    const info = lstatSync(source, { throwIfNoEntry: false });
    if (!info?.isFile() || info.isSymbolicLink() || info.size === 0) return { outcome: "kept" };
    if (info.size !== candidate.sizeBytes) return { outcome: "kept" };
    const before = dimensions(source, options);
    if (!before) return { outcome: "failed" };
    if (before.width < 2 || before.height < 2) return { outcome: "kept" };
    const width = Math.max(1, Math.floor(before.width / 2)), height = Math.max(1, Math.floor(before.height / 2));
    // A new file of its own: the old picture stays in place until the database points at the new one.
    const newRelative = `${UPLOADS_DIR}/${randomUUID()}-${diskName(candidate.name)}`;
    const target = join(this.db.workspaceDir, newRelative);
    let created = false;
    try {
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      const encoded = (options.run ?? runProgram)(SIPS, ["-z", String(height), String(width), source, "--out", target]);
      created = lstatSync(target, { throwIfNoEntry: false })?.isFile() === true;
      if (encoded.status !== 0 || !created) return { outcome: "failed" };
      const after = lstatSync(target)!;
      if (after.size === 0) return { outcome: "failed" };
      // Read the new file back: it has to be a picture of the size that was asked for.
      const size = dimensions(target, options);
      if (!size || size.width !== width || size.height !== height) return { outcome: "failed" };
      if (after.size >= info.size) {
        // Not smaller: keep the original picture, and remember the picture so the night does not try it again.
        this.db.transaction(() => this.remember(candidate.id, now, info.size, info.size, before, before));
        return { outcome: "unchanged" };
      }
      let switched = false;
      this.db.transaction(() => {
        // Look again: a bookmark, a change or a deletion since the picture was chosen leaves it as it is.
        const still = this.db.sqlite.prepare(`
          SELECT a.relative_path AS relativePath FROM attachments a JOIN records r ON r.id = a.record_id
          WHERE a.id = ? AND r.type = 'capture' AND r.status IN ('inbox', 'archived') AND a.kind = 'image'
            AND NOT EXISTS (SELECT 1 FROM bookmarks b WHERE b.record_id = r.id)
            AND NOT EXISTS (SELECT 1 FROM picture_compaction p WHERE p.attachment_id = a.id)
            AND ${HAPPENED_MS} < ?
        `).get(candidate.id, cutoff) as { relativePath: string } | undefined;
        if (!still || still.relativePath !== candidate.relativePath) return;
        const { changes } = this.db.sqlite.prepare("UPDATE attachments SET relative_path = ?, size_bytes = ? WHERE id = ? AND relative_path = ?")
          .run(newRelative, after.size, candidate.id, candidate.relativePath);
        if (changes !== 1) return;
        // The old file goes only after the database knows the new one. Noted in the same step, so a stop now
        // still removes it later and never loses the picture.
        this.db.sqlite.prepare("INSERT OR IGNORE INTO deleted_files VALUES (?)").run(candidate.relativePath);
        this.remember(candidate.id, now, info.size, after.size, before, size);
        switched = true;
      });
      if (!switched) return { outcome: "kept" };
      created = false;
      return { outcome: "compressed", saved: info.size - after.size };
    } catch {
      return { outcome: "failed" };
    } finally {
      // A new file that the database does not point at is not kept.
      if (created) rmSync(target, { force: true });
    }
  }
}
