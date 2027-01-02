/**
 * The plan of Reprise's HEVC archive movies (#16): which old screen stills move into one movie, how
 * their frames and fragments are laid out, when a movie is rewritten without deleted screens, when an
 * old movie is halved, and the wire the native encoder will speak.
 *
 * Ported from `hyungchulc/reprise` `ac7fc332`:
 * - `Sources/RepriseCore/FrameArchive.swift` (1-492): encoder settings, `write`, `rewrite`,
 *   `frameSize`, `frameURL`/`frameReference`, `movieFolder`, `FrameArchiver.archiveDue` (330-376),
 *   `purgeDeletedFrames` (379-400), `compactMovies` (403-422), `reencode` (426-449).
 * - `Sources/RepriseCore/MomentStore.swift` (776-895): `archivableFrames`, `archive`,
 *   `pendingArchivePurges`, `frames(inArchive:)`, `replaceArchive`, `compactableArchives`, `markCompact`.
 * - `Sources/RepriseCore/Models.swift` (130-135) settings defaults and `Models.swift:36` `archivedFrame`.
 * - `Sources/Reprise/AppModel.swift` (728-735, 1522-1542, 1677-1711): delete → purge request,
 *   45 s start, 5 s backlog / 600 s idle cadence, `archiveOnce` order and compact cutoff.
 * - `Sources/Reprise/SettingsView.swift` (205-215): quality presets 0.5 / 0.65 / 0.8.
 *
 * Nothing here reads a file, opens a database or talks to AVFoundation: every decision is a function
 * of plain data. Slice 2 maps a Solum moment (columns + its picture) to `ArchiveMoment` and calls
 * these functions around the SQL and the native encoder (the encoder contract is at the end of this
 * file). `ArchiveMoment` keeps Reprise's field names so each line can be compared with the source:
 * Reprise `kind = "screen"` is a Solum moment with `kind = "frame"`, `at` (ms since epoch) is
 * Reprise's `timestamp: Date`, and the paths are relative to the workspace. Solum keeps pictures
 * under `uploads/` rather than Reprise's `captures/`, so the still prefix is an option that
 * defaults to Reprise's `captures/`.
 */
import { randomUUID } from "node:crypto";

// -------------------------------------------------------------------------------------------------
// Constants — exact values from the Reprise source named on each line.
// -------------------------------------------------------------------------------------------------

/** `FrameArchive.balancedQuality` (FrameArchive.swift:14). */
export const ARCHIVE_BALANCED_QUALITY = 0.65;
/** "Smaller" / "Sharper" presets (SettingsView.swift:208). */
export const ARCHIVE_QUALITY_SMALLER = 0.5;
export const ARCHIVE_QUALITY_SHARPER = 0.8;
/** `min(1, max(0.3, quality.isFinite ? quality : balancedQuality))` (FrameArchive.swift:163). */
export const ARCHIVE_QUALITY_MIN = 0.3;
export const ARCHIVE_QUALITY_MAX = 1;
/** `FrameArchive.keyFrameInterval` — keyframes and fragmented-MP4 segments every 30 frames (FrameArchive.swift:15, 165-170). */
export const ARCHIVE_KEY_FRAME_INTERVAL = 30;
/** `FrameArchive.directory` (FrameArchive.swift:16). */
export const ARCHIVE_DIRECTORY = "archive";
/** `AVVideoExpectedSourceFrameRateKey: 1` — frame i is presented at i seconds (FrameArchive.swift:166, 202). */
export const ARCHIVE_FRAME_RATE = 1;
/** `FrameArchiver.delay = 15 * 60` — recent screens stay stills for instant opening (FrameArchive.swift:317). */
export const ARCHIVE_DELAY_MS = 15 * 60 * 1000;
/** `FrameArchiver.batchFrames = 600` — stills encoded in one pass (FrameArchive.swift:318). */
export const ARCHIVE_BATCH_FRAMES = 600;
/** `FrameArchiver.minimumBatch = 120` — a short recording waits to grow into a fuller movie (FrameArchive.swift:319, 343-344). */
export const ARCHIVE_MINIMUM_BATCH = 120;
/** A short batch goes anyway when its oldest still has waited `delay + 3_600` seconds (FrameArchive.swift:344). */
export const ARCHIVE_BACKLOG_GRACE_MS = 3_600_000;
/** `pendingArchivePurges … LIMIT 64` (MomentStore.swift:814) and `compactableArchives` limit clamp 1…64 (MomentStore.swift:863). */
export const ARCHIVE_PURGE_BATCH = 64;
export const ARCHIVE_COMPACT_QUERY_MAX = 64;
/** `archivableFrames(before:limit:)` binds `max(0, min(limit, 5_000))` (MomentStore.swift:785). */
export const ARCHIVE_SELECT_LIMIT = 5_000;
/** `compactMovies(… minimumLongSide: Int = 1280, limit: Int = 2)` (FrameArchive.swift:403). */
export const ARCHIVE_COMPACT_MINIMUM_LONG_SIDE = 1280;
export const ARCHIVE_COMPACT_LIMIT = 2;
/** `guard … Double(target) < Double(longSide) * 0.9 else { markCompact }` (FrameArchive.swift:416). */
export const ARCHIVE_COMPACT_SHRINK_FLOOR = 0.9;
/** `CaptureSettings.compactAfterDays = 7` (Models.swift:135). */
export const ARCHIVE_COMPACT_AFTER_DAYS = 7;
export const ARCHIVE_DAY_MS = 86_400_000;
/** `startArchiving`: first pass after 45 s; then 5 s while a backlog remains, 600 s when idle, polled every 5 s (AppModel.swift:1526-1540). */
export const ARCHIVE_START_DELAY_MS = 45_000;
export const ARCHIVE_BACKLOG_INTERVAL_MS = 5_000;
export const ARCHIVE_IDLE_INTERVAL_MS = 600_000;
export const ARCHIVE_POLL_STEP_MS = 5_000;
/** Reprise's `image_path LIKE 'captures/%'` (MomentStore.swift:781): only stills the capture path wrote. */
export const ARCHIVE_STILL_PREFIX = "captures/";

export interface PixelSize {
  width: number;
  height: number;
}

export interface ArchivedFrame {
  videoPath: string;
  offset: number;
}

// -------------------------------------------------------------------------------------------------
// Quality, frame geometry and fragments
// -------------------------------------------------------------------------------------------------

/** `min(1, max(0.3, quality.isFinite ? quality : balancedQuality))` — FrameArchive.swift:163. */
export function archiveEncoderQuality(quality: number): number {
  const value = Number.isFinite(quality) ? quality : ARCHIVE_BALANCED_QUALITY;
  return Math.min(ARCHIVE_QUALITY_MAX, Math.max(ARCHIVE_QUALITY_MIN, value));
}

/** `Int(size.width) & ~1, Int(size.height) & ~1` — FrameArchive.swift:43 (an odd edge loses one pixel, no resampling). */
export function evenFrameSize(size: PixelSize): PixelSize | null {
  if (!Number.isFinite(size.width) || !Number.isFinite(size.height)) return null;
  const width = Math.trunc(size.width) & ~1;
  const height = Math.trunc(size.height) & ~1;
  // `Session.init` guards `width >= 2, height >= 2` (FrameArchive.swift:150-151).
  return width >= 2 && height >= 2 ? { width, height } : null;
}

/** `longSide.map { min(1, Double($0) / Double(max(size.width, size.height))) } ?? 1` — FrameArchive.swift:77. */
export function rewriteScale(size: PixelSize, longSide?: number): number {
  if (longSide === undefined || !Number.isFinite(longSide) || !Number.isFinite(size.width) || !Number.isFinite(size.height)) return 1;
  const longest = Math.max(size.width, size.height);
  if (!(longest > 0)) return 1;
  return Math.min(1, longSide / longest);
}

/** Frame size of `rewrite`, `Int(size.width * scale) & ~1` — FrameArchive.swift:78-79. */
export function rewriteFrameSize(size: PixelSize, longSide?: number): PixelSize | null {
  const scale = rewriteScale(size, longSide);
  return evenFrameSize({ width: Math.trunc(size.width * scale), height: Math.trunc(size.height * scale) });
}

/** Presentation time of frame `frame`: `CMTime(value: frame, timescale: 1)` (FrameArchive.swift:237) — frame i at i seconds. */
export function archiveFrameTimeSeconds(frame: number): number {
  return frame;
}

/** The fragmented-MP4 segment holding `frame`: keyframes (and segments) every `keyFrameInterval = 30` frames (FrameArchive.swift:15, 168). */
export function archiveSegmentIndex(frame: number): number {
  return Math.floor(frame / ARCHIVE_KEY_FRAME_INTERVAL);
}

/** How many 30-frame fragments a movie of `frames` frames becomes. */
export function archiveSegmentCount(frames: number): number {
  return frames <= 0 ? 0 : Math.ceil(frames / ARCHIVE_KEY_FRAME_INTERVAL);
}

/** Swift's `Int(value.rounded())` (FrameArchive.swift:80, 85, 440): nearest, halves away from zero. */
function roundedFrame(value: number): number {
  const rounded = Math.sign(value) * Math.round(Math.abs(value));
  return rounded === 0 ? 0 : rounded;
}

// -------------------------------------------------------------------------------------------------
// Paths and frame references
// -------------------------------------------------------------------------------------------------

/** `FrameArchive.movieFolder(for:)` — `archive/%04d-%02d-%02d` from the local calendar day (FrameArchive.swift:136-139). */
export function archiveMovieFolder(atMs: number): string {
  if (!Number.isFinite(atMs)) throw new RangeError("atMs must be a finite number");
  const date = new Date(atMs);
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${ARCHIVE_DIRECTORY}/${year}-${month}-${day}`;
}

/** `movieFolder(for:) + "/\(UUID().uuidString).mp4"` (FrameArchive.swift:347, 432). `id` is the UUID without `.mp4`. */
export function archiveMoviePath(atMs: number, id: string): string {
  return `${archiveMovieFolder(atMs)}/${id}.mp4`;
}

/** `writeMovie`'s partial name beside the destination: `.partial-\(UUID().uuidString).mp4` (FrameArchive.swift:478). */
export function archivePartialMovieName(id: string): string {
  return `.partial-${id}.mp4`;
}

/** Whether a file name is a partial movie left while writing (to sweep, never to serve). */
export function isPartialArchiveMovie(name: string): boolean {
  return /^\.partial-[^/]+\.mp4$/.test(name);
}

/** `FrameArchive.frameURL(movie:offset:)` — `movie#t=offset` (FrameArchive.swift:118-122). */
export function frameURL(movie: string, offset: number): string {
  const hash = movie.indexOf("#");
  return `${hash >= 0 ? movie.slice(0, hash) : movie}#t=${offset}`;
}

/** `FrameArchive.frameReference` — only a file URL with a finite, non-negative `t=` fragment (FrameArchive.swift:124-129). */
export function frameReference(url: string): { movie: string; offset: number } | null {
  const hash = url.indexOf("#");
  if (hash < 0) return null;
  const address = url.slice(0, hash);
  if (!address.startsWith("file://")) return null;
  let pathname = address.slice("file://".length);
  if (pathname.startsWith("localhost/")) pathname = pathname.slice("localhost".length);
  if (!pathname.startsWith("/")) return null;
  const fragment = url.slice(hash + 1);
  if (!fragment.startsWith("t=")) return null;
  const text = fragment.slice(2);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null;
  const offset = Number(text);
  if (!Number.isFinite(offset) || offset < 0) return null;
  let movie: string;
  try {
    movie = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  return { movie, offset };
}

// -------------------------------------------------------------------------------------------------
// What a screen still looks like to the planner (Reprise's `Moment` columns + file facts)
// -------------------------------------------------------------------------------------------------

export interface ArchiveMoment {
  id: string;
  /** Capture time, ms since 1970. Reprise: `timestamp: Date`. */
  at: number;
  /** Reprise `"screen"` or `"meeting"`; Solum passes `"screen"` for `moments.kind === "frame"`. */
  kind: string;
  appName?: string;
  bundleId?: string;
  /** Relative still path (`captures/<name>` in Reprise); empty once the screen lives in a movie. */
  imagePath: string;
  /** Relative thumbnail path that stays after archiving. */
  thumbnailPath?: string;
  videoPath?: string | null;
  /** Frame time in seconds in `videoPath`; 0 is the first frame. */
  videoOffset?: number | null;
  bookmarked?: boolean;
  /** Size of the still file (`fileSize(url)`), missing when it cannot be read. */
  bytes?: number;
  /** Size of the thumbnail file that stays behind (`thumbnailBytes(moment)`); 0 when none. */
  thumbnailBytes?: number;
  /** Pixel size from the image header without decoding (`FrameArchive.pixelSize(of:)`). */
  pixelSize?: PixelSize | null;
}

/** Reprise `Moment.archivedFrame` (Models.swift:36-39): a screen whose pixels moved into a movie. */
export function archivedFrameOf(moment: Pick<ArchiveMoment, "kind" | "imagePath" | "videoPath" | "videoOffset">): ArchivedFrame | null {
  if (moment.kind !== "screen" || moment.imagePath !== "") return null;
  const path = moment.videoPath;
  const offset = moment.videoOffset;
  if (typeof path !== "string" || path.length === 0) return null;
  if (typeof offset !== "number" || !Number.isFinite(offset)) return null;
  return { videoPath: path, offset };
}

/** `SELECT … FROM moments WHERE kind='screen' AND video_path IS NULL AND bookmarked=0 AND timestamp<? AND image_path LIKE 'captures/%'` (MomentStore.swift:779-782). */
export function isArchivableStill(moment: ArchiveMoment, beforeMs: number, stillPrefix = ARCHIVE_STILL_PREFIX): boolean {
  if (moment.kind !== "screen") return false;
  if (moment.videoPath !== null && moment.videoPath !== undefined) return false;
  if (moment.bookmarked) return false;
  if (!(moment.at < beforeMs)) return false;
  // SQLite LIKE is case-insensitive for ASCII, so `captures/` matches `Captures/` too.
  return moment.imagePath.toLowerCase().startsWith(stillPrefix.toLowerCase()) && stillPrefix.length > 0;
}

function compareId(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** `archivableFrames(before:limit:)` — oldest first by `(timestamp, id)`, limit clamped to 0…5000 (MomentStore.swift:778-788). */
export function selectArchivable(stills: readonly ArchiveMoment[], beforeMs: number, limit: number, stillPrefix = ARCHIVE_STILL_PREFIX): ArchiveMoment[] {
  const most = Number.isFinite(limit) ? Math.max(0, Math.min(Math.trunc(limit), ARCHIVE_SELECT_LIMIT)) : 0;
  if (most === 0) return [];
  return stills
    .filter((still) => isArchivableStill(still, beforeMs, stillPrefix))
    .sort((a, b) => a.at - b.at || compareId(a.id, b.id))
    .slice(0, most);
}

// -------------------------------------------------------------------------------------------------
// Archive batch planning (FrameArchiver.archiveDue, FrameArchive.swift:330-376)
// -------------------------------------------------------------------------------------------------

export interface ArchiveGroupPlan {
  /** Pixel size from the stills' headers; every still of the group has this exact size. */
  size: PixelSize;
  /** Even frame size the encoder writes (`Int(w) & ~1`). */
  frame: PixelSize;
  /** `archive/YYYY-MM-DD`, the local day of the group's first still (FrameArchive.swift:347). */
  folder: string;
  /** `archive/YYYY-MM-DD/<uuid>.mp4`, relative to the workspace root. */
  moviePath: string;
  /** In capture order; index i of the encoder result refers to `stills[i]`. */
  stills: ArchiveMoment[];
}

export interface ArchiveBatchPlan {
  /** More stills were due than one batch takes (the next pass runs after 5 s instead of 600 s). */
  backlog: boolean;
  /** Fewer than `minimumBatch` readable stills and the oldest has not yet waited `delay + 1 h`: nothing starts. */
  waitingForMore: boolean;
  groups: ArchiveGroupPlan[];
  /** Stills of the batch whose file size or pixel size could not be read; they stay where they are. */
  unreadable: string[];
}

export interface ArchiveBatchOptions {
  /** Now, ms since epoch. Required so the planner never reads the wall clock. */
  nowMs: number;
  delayMs?: number;
  minimumBatch?: number;
  batchFrames?: number;
  /** Prefix that marks a capture still (default Reprise `captures/`; Solum pictures are under `uploads/`). */
  stillPrefix?: string;
  /** UUID for a new movie, without `.mp4`; injected in tests so paths are stable. */
  newMovieId?: () => string;
}

function readableSize(still: ArchiveMoment): PixelSize | null {
  const size = still.pixelSize;
  if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height)) return null;
  if (!Number.isInteger(size.width) || !Number.isInteger(size.height)) return null;
  if (size.width < 2 || size.height < 2) return null;
  if (typeof still.bytes !== "number" || !Number.isFinite(still.bytes) || still.bytes < 0) return null;
  return { width: size.width, height: size.height };
}

function sameSize(a: PixelSize, b: PixelSize): boolean {
  return a.width === b.width && a.height === b.height;
}

/**
 * What `archiveDue` does before encoding (FrameArchive.swift:330-346):
 * - takes stills older than `delay` (15 min), up to `batchFrames + 1` to notice a backlog of 600;
 * - drops stills whose file size or pixel size cannot be read (they stay as they are);
 * - groups **consecutive** stills of the same pixel size — Reprise splits on resolution only. It does
 *   not split on app or on a calendar day: consecutive same-size screens of different apps, or across
 *   midnight, share one movie; each movie's folder is the local day of its first still;
 * - holds a short batch (`< minimumBatch`) until it grows, unless the oldest readable still has
 *   already waited an extra hour (`delay + 3_600`).
 */
export function planArchiveBatch(stills: readonly ArchiveMoment[], options: ArchiveBatchOptions): ArchiveBatchPlan {
  const delayMs = options.delayMs ?? ARCHIVE_DELAY_MS;
  const minimumBatch = options.minimumBatch ?? ARCHIVE_MINIMUM_BATCH;
  const batchFrames = options.batchFrames ?? ARCHIVE_BATCH_FRAMES;
  const stillPrefix = options.stillPrefix ?? ARCHIVE_STILL_PREFIX;
  const due = selectArchivable(stills, options.nowMs - delayMs, batchFrames + 1, stillPrefix);
  let backlog = due.length > batchFrames;
  const groups: { size: PixelSize; stills: ArchiveMoment[] }[] = [];
  const unreadable: string[] = [];
  for (const still of due.slice(0, batchFrames)) {
    const size = readableSize(still);
    if (!size) {
      unreadable.push(still.id);
      continue;
    }
    const last = groups[groups.length - 1];
    if (!last || !sameSize(last.size, size)) groups.push({ size, stills: [still] });
    else last.stills.push(still);
  }
  const readable = groups.reduce((count, group) => count + group.stills.length, 0);
  const oldest = groups[0]?.stills[0]?.at;
  // FrameArchive.swift:343-344: `guard let oldest …, readable >= minimumBatch || now - oldest > delay + 3_600 else { backlog = false; return }`.
  if (oldest === undefined || !(readable >= minimumBatch || options.nowMs - oldest > delayMs + ARCHIVE_BACKLOG_GRACE_MS)) {
    return { backlog: false, waitingForMore: oldest !== undefined, groups: [], unreadable };
  }
  const newMovieId = options.newMovieId ?? (() => randomUUID());
  return {
    backlog,
    waitingForMore: false,
    unreadable,
    groups: groups.map((group) => {
      const first = group.stills[0]!;
      const frame = evenFrameSize(group.size)!;
      return { size: group.size, frame, folder: archiveMovieFolder(first.at), moviePath: archiveMoviePath(first.at, newMovieId()), stills: group.stills };
    }),
  };
}

// -------------------------------------------------------------------------------------------------
// Committing a movie's frames (FrameArchiver.archiveDue 347-364 + MomentStore.archive 791-811)
// -------------------------------------------------------------------------------------------------

export interface ArchiveEntry {
  id: string;
  imagePath: string;
  /** Frame time in seconds: `written` position = frame number = offset. */
  offset: number;
  /** Thumbnail bytes + an equal share of the movie's bytes. */
  byteCount: number;
}

export interface ArchiveCommitRow {
  kind: string;
  imagePath: string;
  videoPath?: string | null;
  bookmarked?: boolean;
}

export interface ArchiveGroupContext {
  group: ArchiveGroupPlan;
  /** Relative path the movie was written to. */
  moviePath: string;
  /** Size of the finished movie file. */
  movieBytes: number;
  /** Indices into `group.stills` that became frames 0, 1, 2… (FrameArchive.write's `written`). */
  written: readonly number[];
  /** The row as it is right before commit; undefined when it was deleted since selection. */
  current: (id: string) => ArchiveCommitRow | undefined;
  /** Whether any moment still references a path (`isReferenced`); false when nothing can. */
  isReferenced?: (path: string) => boolean;
}

export interface ArchiveGroupOutcome {
  entries: ArchiveEntry[];
  archivedIds: string[];
  /** Nothing in the movie became a frame: remove the new file. */
  discardMovie: boolean;
  /** Some encoded screens were not archived (deleted, bookmarked or changed during encoding): the movie holds them, so queue it for purge. */
  purgeMovie: boolean;
  /** New locations for the memories whose pixels moved: `{ videoPath, offset }`. */
  frames: Record<string, ArchivedFrame>;
  /** Bytes freed: still bytes of archived memories minus their share of the movie. May be negative when a movie is larger than its stills. */
  savedBytes: number;
  /** Stills no moment references any more: remove their files. */
  releasedStills: string[];
}

function thumbnailSize(moment: ArchiveMoment): number {
  return typeof moment.thumbnailBytes === "number" && Number.isFinite(moment.thumbnailBytes) && moment.thumbnailBytes > 0
    ? Math.trunc(moment.thumbnailBytes)
    : 0;
}

/**
 * The entries `archiveDue` hands to `store.archive` (FrameArchive.swift:354-358): one per written frame,
 * `offset` = frame number, `byteCount` = `thumbnailBytes(item) + share` where `share` is the movie's
 * size divided by its frame count (`Int64` division truncates).
 */
export function archiveEntries(group: ArchiveGroupPlan, written: readonly number[], movieBytes: number): ArchiveEntry[] {
  if (!Number.isFinite(movieBytes) || movieBytes < 0) throw new RangeError("movieBytes must be a finite non-negative number");
  const share = Math.trunc(movieBytes / Math.max(1, written.length));
  return written.map((stillIndex, frame) => {
    if (!Number.isInteger(stillIndex) || stillIndex < 0 || stillIndex >= group.stills.length) {
      throw new RangeError(`written index ${stillIndex} is not one of the group's stills`);
    }
    const still = group.stills[stillIndex]!;
    return { id: still.id, imagePath: still.imagePath, offset: frame, byteCount: thumbnailSize(still) + share };
  });
}

/**
 * What happens around one group's movie after encoding: the conditional UPDATE of `MomentStore.archive`
 * (`WHERE id=? AND image_path=? AND video_path IS NULL AND kind='screen' AND bookmarked=0`), releasing
 * unreferenced stills, and `archiveDue`'s report lines (FrameArchive.swift:359-365).
 */
export function settleArchiveGroup(context: ArchiveGroupContext): ArchiveGroupOutcome {
  const { group, moviePath, movieBytes, written, current } = context;
  const isReferenced = context.isReferenced ?? (() => false);
  const entries = archiveEntries(group, written, movieBytes);
  const share = Math.trunc(movieBytes / Math.max(1, written.length));
  const archived: ArchiveEntry[] = [];
  const released = new Set<string>();
  for (const entry of entries) {
    const row = current(entry.id);
    if (!row || row.kind !== "screen" || row.imagePath !== entry.imagePath) continue;
    if (row.videoPath !== null && row.videoPath !== undefined) continue;
    if (row.bookmarked) continue;
    archived.push(entry);
    released.add(entry.imagePath);
  }
  if (archived.length === 0) {
    return { entries, archivedIds: [], discardMovie: true, purgeMovie: false, frames: {}, savedBytes: 0, releasedStills: [] };
  }
  const archivedIds = archived.map((entry) => entry.id);
  const archivedSet = new Set(archivedIds);
  const frames: Record<string, ArchivedFrame> = {};
  for (const entry of archived) frames[entry.id] = { videoPath: moviePath, offset: entry.offset };
  let savedBytes = 0;
  for (const still of group.stills) if (archivedSet.has(still.id)) savedBytes += still.bytes ?? 0;
  savedBytes -= share * archived.length;
  const releasedStills = [...released].filter((path) => !isReferenced(path));
  // FrameArchive.swift:365 / MomentStore.swift:806: a screen skipped at commit may still be inside the movie.
  const purgeMovie = archived.length < entries.length;
  return { entries, archivedIds, discardMovie: false, purgeMovie, frames, savedBytes, releasedStills };
}

// -------------------------------------------------------------------------------------------------
// Deleted screens: purge queue, rewrite and replacement
// (MomentStore.swift:723-753, 813-853; FrameArchive.swift:66-101, 379-400, 426-449)
// -------------------------------------------------------------------------------------------------

/**
 * `AppModel.deleteConfirmed` + `MomentStore.delete(ids:purgeArchivedFrames:)`: a deleted screen must
 * not live on inside an archive movie. Returns the movies to queue in `archive_purges`: a movie that
 * still serves another memory. When the deleted memory was the last one in its movie, the movie file
 * itself is removed as shared media and no purge is queued. Meetings keep their files
 * (`purgeArchivedFrames = !isRecording`).
 */
export function purgeRequestsOnDelete(deleted: readonly ArchiveMoment[], remaining: readonly ArchiveMoment[]): string[] {
  const referenced = new Set<string>();
  for (const moment of remaining) {
    if (moment.imagePath) referenced.add(moment.imagePath);
    if (moment.thumbnailPath) referenced.add(moment.thumbnailPath);
    if (typeof moment.videoPath === "string" && moment.videoPath) referenced.add(moment.videoPath);
  }
  const movies = new Set<string>();
  for (const moment of deleted) {
    if (moment.kind === "meeting") continue;
    const frame = archivedFrameOf(moment);
    if (frame) movies.add(frame.videoPath);
  }
  return [...movies].filter((movie) => referenced.has(movie)).sort(compareId);
}

/** `SELECT path FROM archive_purges ORDER BY requested,path LIMIT 64` (MomentStore.swift:814). */
export function selectPendingPurges(requests: readonly { path: string; requested: number }[], limit = ARCHIVE_PURGE_BATCH): string[] {
  const most = Number.isFinite(limit) ? Math.max(0, Math.trunc(limit)) : 0;
  return [...requests]
    .sort((a, b) => a.requested - b.requested || compareId(a.path, b.path))
    .slice(0, most)
    .map(({ path }) => path);
}

/** `frames(inArchive:)`: screens with an empty image path pointing at this movie, by `(video_offset, id)` (MomentStore.swift:817-823). */
export function framesInArchive(moments: readonly ArchiveMoment[], videoPath: string): ArchiveMoment[] {
  const offsetOf = (moment: ArchiveMoment) => (typeof moment.videoOffset === "number" ? moment.videoOffset : -Infinity);
  return moments
    .filter((moment) => moment.videoPath === videoPath && moment.kind === "screen" && moment.imagePath === "")
    .sort((a, b) => {
      if (a.videoOffset == null && b.videoOffset != null) return -1;
      if (a.videoOffset != null && b.videoOffset == null) return 1;
      return offsetOf(a) - offsetOf(b) || compareId(a.id, b.id);
    });
}

/** `rewrite`'s `wanted = Set(times.map { Int($0.rounded()) })` — FrameArchive.swift:80. */
export function wantedFrameTimes(keeping: readonly number[]): Set<number> {
  return new Set(keeping.filter((time) => Number.isFinite(time)).map(roundedFrame));
}

/**
 * `FrameArchive.rewrite`'s keep step (FrameArchive.swift:80-90): walks the movie's frames in order and
 * keeps each whose rounded presentation time is wanted. Returns the kept frame times (integers) in
 * their new order, so `kept[i]` is now frame i.
 */
export function selectKeptFrames(frameTimes: readonly number[], keeping: readonly number[]): number[] {
  const wanted = wantedFrameTimes(keeping);
  const kept: number[] = [];
  for (const time of frameTimes) {
    if (!Number.isFinite(time)) continue;
    const frame = roundedFrame(time);
    if (wanted.has(frame)) kept.push(frame);
  }
  return kept;
}

export interface ArchiveMove {
  id: string;
  /** Frame time the memory pointed at in the old movie. */
  from: number;
  /** New frame time (frame index) in the rewritten movie. */
  to: number;
  /** Thumbnail bytes + an equal share of the new movie. */
  byteCount: number;
}

/**
 * `reencode`'s move list (FrameArchive.swift:437-443): the new frame index is `position[offset.rounded()]`
 * where `position` maps kept times to their index (first wins when a time repeats).
 */
export function planArchiveMoves(frames: readonly ArchiveMoment[], keptTimes: readonly number[], movieBytes: number): ArchiveMove[] {
  if (!Number.isFinite(movieBytes) || movieBytes < 0) throw new RangeError("movieBytes must be a finite non-negative number");
  const share = Math.trunc(movieBytes / Math.max(1, keptTimes.length));
  const position = new Map<number, number>();
  keptTimes.forEach((time, index) => {
    const key = roundedFrame(time);
    if (!position.has(key)) position.set(key, index);
  });
  const moves: ArchiveMove[] = [];
  for (const moment of frames) {
    const offset = moment.videoOffset;
    if (typeof offset !== "number" || !Number.isFinite(offset)) continue;
    const index = position.get(roundedFrame(offset));
    if (index === undefined) continue;
    moves.push({ id: moment.id, from: offset, to: index, byteCount: thumbnailSize(moment) + share });
  }
  return moves;
}

export interface PurgeMoviePlan {
  movie: string;
  action: "drop" | "reencode";
  /** Offsets to keep for `rewrite` (`frames.compactMap(\.videoOffset)`). */
  keeping: number[];
  /** Local day of the rewritten movie's folder: `frames[0].timestamp` (FrameArchive.swift:432). */
  firstAt: number | null;
}

/**
 * One movie of `purgeDeletedFrames` (FrameArchive.swift:381-399): a movie whose file is gone or that
 * has no screen memories left is dropped (`replaceArchive(movie, nil, moves: [])`); otherwise it is
 * rewritten keeping the frames that still exist.
 */
export function planPurgeMovie(movie: string, frames: readonly ArchiveMoment[], sourceAvailable: boolean): PurgeMoviePlan {
  if (!sourceAvailable || frames.length === 0) return { movie, action: "drop", keeping: [], firstAt: null };
  const keeping = frames.flatMap((moment) => (typeof moment.videoOffset === "number" && Number.isFinite(moment.videoOffset) ? [moment.videoOffset] : []));
  return { movie, action: "reencode", keeping, firstAt: frames[0]!.at };
}

export interface ArchiveReplacementInput {
  oldPath: string;
  /** New movie path, or null when the old one is dropped. */
  newPath: string | null;
  moves: readonly ArchiveMove[];
  /** IDs whose conditional UPDATE matched (`WHERE … video_path=oldPath AND video_offset=from AND image_path=''`). */
  movedIds: readonly string[];
  /** `compact: longSide != nil` — the new movie is reduced now. */
  compact?: boolean;
  /** Any moment still points at `oldPath` after the moves (`isReferenced(oldPath)`). */
  oldReferenced: boolean;
  /** `archive_compact` already held `oldPath` (a reduced movie keeps its mark through a purge). */
  oldCompacted?: boolean;
}

export interface ArchiveReplacementOutcome {
  frames: Record<string, ArchivedFrame>;
  /** A screen deleted during the re-encode is in the new movie too: queue this movie for purge next. */
  purgeNext: string | null;
  /** `DELETE FROM archive_purges WHERE path = oldPath` — the old movie's purge request is settled. */
  settledPurge: string;
  /** No move matched: remove the new movie's file. */
  discardNewMovie: boolean;
  /** `archive_compact` mark to record for the new movie, or null. */
  compactMark: string | null;
  /** `DELETE FROM archive_compact WHERE path = oldPath`. */
  dropOldCompact: boolean;
  /** Remove the old movie's file. */
  removeOldMovie: boolean;
}

/**
 * `MomentStore.replaceArchive` (MomentStore.swift:828-853) and `reencode`'s result handling
 * (FrameArchive.swift:445-449). A reduced movie that is rewritten for a purge stays marked reduced; a
 * compact rewrite marks its replacement.
 */
export function settleArchiveReplacement(input: ArchiveReplacementInput): ArchiveReplacementOutcome {
  const moved = new Set(input.movedIds);
  const movedCount = input.moves.reduce((count, move) => count + (moved.has(move.id) ? 1 : 0), 0);
  const replacement = input.newPath;
  const frames: Record<string, ArchivedFrame> = {};
  if (replacement !== null) {
    for (const move of input.moves) if (moved.has(move.id)) frames[move.id] = { videoPath: replacement, offset: move.to };
  }
  return {
    frames,
    // MomentStore.swift:842: `if !moved.isEmpty, moved.count < moves.count { requestPurge(of: replacement) }`.
    purgeNext: replacement !== null && movedCount > 0 && movedCount < input.moves.length ? replacement : null,
    settledPurge: input.oldPath,
    discardNewMovie: replacement !== null && movedCount === 0,
    // MomentStore.swift:843: `INSERT OR IGNORE INTO archive_compact(path) SELECT ? WHERE ? OR EXISTS (… oldPath)`.
    compactMark: replacement !== null && (input.compact === true || input.oldCompacted === true) ? replacement : null,
    dropOldCompact: !input.oldReferenced,
    removeOldMovie: !input.oldReferenced,
  };
}

// -------------------------------------------------------------------------------------------------
// Halving old movies (FrameArchive.compactMovies 403-422, MomentStore.compactableArchives 855-869)
// -------------------------------------------------------------------------------------------------

/** `AppModel.swift:1691`: `now - Double(max(1, compactAfterDays)) * 86_400` seconds. Days below 1 count as 1. */
export function compactCutoffMs(nowMs: number, compactAfterDays: number): number {
  const days = Number.isFinite(compactAfterDays) ? Math.max(1, Math.trunc(compactAfterDays)) : 1;
  return nowMs - days * ARCHIVE_DAY_MS;
}

export interface CompactableOptions {
  /** Cutoff in ms; a movie whose screens are all older than this is eligible. */
  beforeMs: number;
  compacted?: Iterable<string>;
  pendingPurges?: Iterable<string>;
  /** Raw LIMIT before the SQL clamp 1…64; `compactMovies` passes `limit + 1` (3 by default). */
  limit?: number;
}

/**
 * `compactableArchives(before:limit:)` (MomentStore.swift:857-864): movies whose screens are all older
 * than `beforeMs`, not marked compact and not waiting for a purge, oldest first by their first
 * screen. Returns movie paths. Stale compact marks (movies no moment points at) are ignored here; use
 * `pruneCompactMarks` for the DELETE at MomentStore.swift:858.
 */
export function selectCompactableMovies(moments: readonly ArchiveMoment[], options: CompactableOptions): string[] {
  const compacted = new Set(options.compacted ?? []);
  const purging = new Set(options.pendingPurges ?? []);
  const raw = options.limit ?? ARCHIVE_COMPACT_LIMIT + 1;
  const limit = Math.max(1, Math.min(Number.isFinite(raw) ? Math.trunc(raw) : 1, ARCHIVE_COMPACT_QUERY_MAX));
  const movies = new Map<string, { firstAt: number; lastAt: number }>();
  for (const moment of moments) {
    if (moment.kind !== "screen" || moment.imagePath !== "") continue;
    const path = moment.videoPath;
    if (typeof path !== "string" || path.length === 0) continue;
    if (compacted.has(path) || purging.has(path)) continue;
    const seen = movies.get(path);
    if (seen) {
      if (moment.at < seen.firstAt) seen.firstAt = moment.at;
      if (moment.at > seen.lastAt) seen.lastAt = moment.at;
    } else {
      movies.set(path, { firstAt: moment.at, lastAt: moment.at });
    }
  }
  return [...movies.entries()]
    .filter(([, { lastAt }]) => lastAt < options.beforeMs)
    .sort((a, b) => a[1].firstAt - b[1].firstAt || compareId(a[0], b[0]))
    .slice(0, limit)
    .map(([path]) => path);
}

/** `DELETE FROM archive_compact WHERE path NOT IN (SELECT video_path FROM moments WHERE video_path IS NOT NULL)` — MomentStore.swift:858. */
export function pruneCompactMarks(compacted: Iterable<string>, referencedMovies: Iterable<string>): string[] {
  const referenced = new Set(referencedMovies);
  return [...compacted].filter((path) => !referenced.has(path));
}

export type CompactMoviePlan =
  | { movie: string; action: "mark"; reason: "no-frames" | "large-enough" }
  | { movie: string; action: "reencode"; targetLongSide: number; keeping: number[]; firstAt: number };

/**
 * One movie of `compactMovies` (FrameArchive.swift:409-419): target long side is
 * `max(minimumLongSide, longSide / 2)` (integer division), and the movie is skipped and marked compact
 * when it has no frames or when `target` is not below `longSide * 0.9`.
 */
export function planCompactMovie(
  movie: string,
  frames: readonly ArchiveMoment[],
  size: PixelSize,
  minimumLongSide = ARCHIVE_COMPACT_MINIMUM_LONG_SIDE,
): CompactMoviePlan {
  const longSide = Math.trunc(Math.max(size.width, size.height));
  const target = Math.max(minimumLongSide, Math.trunc(longSide / 2));
  if (frames.length === 0) return { movie, action: "mark", reason: "no-frames" };
  if (!(target < longSide * ARCHIVE_COMPACT_SHRINK_FLOOR)) return { movie, action: "mark", reason: "large-enough" };
  const keeping = frames.flatMap((moment) => (typeof moment.videoOffset === "number" && Number.isFinite(moment.videoOffset) ? [moment.videoOffset] : []));
  return { movie, action: "reencode", targetLongSide: target, keeping, firstAt: frames[0]!.at };
}

// -------------------------------------------------------------------------------------------------
// One archiving pass and its cadence (AppModel.archiveOnce 1677-1711, startArchiving 1522-1542)
// -------------------------------------------------------------------------------------------------

export interface ArchivePassOptions {
  /** `CaptureSettings.archiveOlderFrames` (Models.swift:131, default true). */
  archiveOlderFrames: boolean;
  /** `CaptureSettings.archiveQuality` (Models.swift:132, default 0.65). */
  archiveQuality: number;
  /** `CaptureSettings.compactOlderFrames` (Models.swift:134, default true). */
  compactOlderFrames: boolean;
  /** `CaptureSettings.compactAfterDays` (Models.swift:135, default 7). */
  compactAfterDays: number;
}

export const REPRISE_ARCHIVE_DEFAULTS: Readonly<ArchivePassOptions> = Object.freeze({
  archiveOlderFrames: true,
  archiveQuality: ARCHIVE_BALANCED_QUALITY,
  compactOlderFrames: true,
  compactAfterDays: ARCHIVE_COMPACT_AFTER_DAYS,
});

export interface ArchivePassPlan {
  /** Effective encoder quality (`archiveEncoderQuality`). */
  quality: number;
  /** 1. Purge movies whose screens were deleted; runs even while compression is off (AppModel.swift:1682). */
  purge: true;
  /** 2. Move stills older than 15 min into movies, or null when `archiveOlderFrames` is off. */
  archive: { beforeMs: number; delayMs: number } | null;
  /** 3. Halve old movies, or null when `compactOlderFrames` is off. */
  compact: { beforeMs: number; minimumLongSide: number; limit: number } | null;
}

/** The order and cutoffs of `AppModel.archiveOnce` (AppModel.swift:1677-1711). */
export function archivePassPlan(options: ArchivePassOptions, nowMs: number): ArchivePassPlan {
  return {
    quality: archiveEncoderQuality(options.archiveQuality),
    purge: true,
    archive: options.archiveOlderFrames ? { beforeMs: nowMs - ARCHIVE_DELAY_MS, delayMs: ARCHIVE_DELAY_MS } : null,
    compact: options.compactOlderFrames
      ? { beforeMs: compactCutoffMs(nowMs, options.compactAfterDays), minimumLongSide: ARCHIVE_COMPACT_MINIMUM_LONG_SIDE, limit: ARCHIVE_COMPACT_LIMIT }
      : null,
  };
}

/** `backlog ? 5 : 600` seconds between passes (AppModel.swift:1536). */
export function archiveNextRunDelayMs(backlog: boolean): number {
  return backlog ? ARCHIVE_BACKLOG_INTERVAL_MS : ARCHIVE_IDLE_INTERVAL_MS;
}

/** `while waited < (backlog ? 5 : 600), !archiveRequested { sleep 5 }`: a delete or wake runs the next pass now. */
export function archivePassDue(backlog: boolean, waitedMs: number, requested: boolean): boolean {
  return requested || waitedMs >= archiveNextRunDelayMs(backlog);
}

/** `moved.merge(report.frames) { _, latest in latest }` — a later report (archive, then compact) replaces an earlier one for the same id. */
export function mergeArchivedFrames(...reports: readonly Record<string, ArchivedFrame>[]): Record<string, ArchivedFrame> {
  const merged: Record<string, ArchivedFrame> = {};
  for (const report of reports) Object.assign(merged, report);
  return merged;
}

// -------------------------------------------------------------------------------------------------
// Encoder contract (Slice 2's Swift helper; Reprise's FrameArchive.write / rewrite / frameSize)
//
// One request on stdin as UTF-8 JSON (v1), one answer on stdout as UTF-8 JSON (v1), like the
// existing `movie-frames` helper (native/macos-speech/Sources/SolumMovieFrames/MovieFrames.swift,
// packages/daemon/src/movieFrames.ts): the trusted helper is started by solumd with fixed argv
// (`FRAME_ARCHIVE_COMMAND`) and a 64 KiB input bound. It writes only `destination` beside itself
// (`.partial-<uuid>.mp4`, mode 0600 after the move), verifies the last frame reads back before the
// move as `writeMovie` does (FrameArchive.swift:474-482), and answers indices, never pictures.
// -------------------------------------------------------------------------------------------------

/** argv word for the helper, as `movie-frames` is for MovieFrames (packages/daemon/src/movieFrames.ts:26). */
export const FRAME_ARCHIVE_COMMAND = "frame-archive";
export const FRAME_ARCHIVE_WIRE_VERSION = 1;
/** As `MovieFrames.maximumRequestBytes` (MovieFrames.swift:9). */
export const FRAME_ARCHIVE_REQUEST_MAX_BYTES = 64 * 1024;
export const FRAME_ARCHIVE_ANSWER_MAX_BYTES = 64 * 1024;
/** A movie never holds more frames than one batch (FrameArchive.swift:318). */
export const FRAME_ARCHIVE_MAX_STILLS = ARCHIVE_BATCH_FRAMES;
export const FRAME_ARCHIVE_MAX_KEEPING = ARCHIVE_BATCH_FRAMES;
/** As MovieFrames' offset bound `$0 >= 0 && $0 < 10_000_000` (MovieFrames.swift:24). */
export const FRAME_ARCHIVE_MAX_OFFSET_SECONDS = 10_000_000;
/** Wire guard, not in Reprise: no real display comes near this. */
export const FRAME_ARCHIVE_MAX_DIMENSION = 16_384;
/** Wire guard, not in Reprise. */
export const FRAME_ARCHIVE_MAX_PATH_BYTES = 4096;

export interface FrameArchiveWriteRequest {
  v: 1;
  op: "write";
  /** New movie file (absolute); frame i is still i at i seconds, a keyframe every 30 frames. */
  destination: string;
  /** Pixel size of the group from the stills' headers; the encoder truncates each side to even (`Int(w) & ~1`). */
  width: number;
  height: number;
  /** Clamped by the encoder with `archiveEncoderQuality` (0.3…1; 0.65 when not finite). */
  quality: number;
  /** Absolute still paths in capture order; unreadable stills are skipped and reported in `written`. */
  stills: string[];
}

export interface FrameArchiveRewriteRequest {
  v: 1;
  op: "rewrite";
  /** Absolute old movie; kept frames are re-encoded at `quality` (and `longSide` when given). */
  source: string;
  destination: string;
  /** Frame times in seconds to keep (`frames.compactMap(\.videoOffset)`). */
  keeping: number[];
  quality: number;
  /** Long side of the new frames, at most; omitted keeps the size (FrameArchive.swift:77). */
  longSide?: number;
}

export interface FrameArchiveFrameSizeRequest {
  v: 1;
  op: "frameSize";
  source: string;
}

export type FrameArchiveRequest = FrameArchiveWriteRequest | FrameArchiveRewriteRequest | FrameArchiveFrameSizeRequest;

export interface FrameArchiveWriteAnswer {
  v: 1;
  ok: true;
  op: "write";
  /** Indices into `stills` that became frames 0, 1, 2… (`written`), strictly increasing. */
  written: number[];
}

export interface FrameArchiveRewriteAnswer {
  v: 1;
  ok: true;
  op: "rewrite";
  /** Kept frame times in their new order; `kept[i]` is now frame i (FrameArchive.swift:88-90). */
  kept: number[];
}

export interface FrameArchiveFrameSizeAnswer {
  v: 1;
  ok: true;
  op: "frameSize";
  width: number;
  height: number;
}

export interface FrameArchiveErrorAnswer {
  v: 1;
  ok: false;
  error: string;
}

export type FrameArchiveAnswer = FrameArchiveWriteAnswer | FrameArchiveRewriteAnswer | FrameArchiveFrameSizeAnswer | FrameArchiveErrorAnswer;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const hasOnlyKeys = (record: Record<string, unknown>, allowed: readonly string[]): boolean => Object.keys(record).every((key) => allowed.includes(key));
const byteLength = (text: string): number => Buffer.byteLength(text, "utf8");

function validPath(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("/") && !value.includes("\0") && byteLength(value) <= FRAME_ARCHIVE_MAX_PATH_BYTES;
}

function validDimension(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 2 && value <= FRAME_ARCHIVE_MAX_DIMENSION;
}

function validQuality(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function validOffset(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value < FRAME_ARCHIVE_MAX_OFFSET_SECONDS;
}

function readRequest(value: unknown): FrameArchiveRequest | null {
  if (!isRecord(value) || value.v !== FRAME_ARCHIVE_WIRE_VERSION) return null;
  if (value.op === "write") {
    if (!hasOnlyKeys(value, ["v", "op", "destination", "width", "height", "quality", "stills"])) return null;
    if (!validPath(value.destination) || !validDimension(value.width) || !validDimension(value.height) || !validQuality(value.quality)) return null;
    const stills = value.stills;
    if (!Array.isArray(stills) || stills.length === 0 || stills.length > FRAME_ARCHIVE_MAX_STILLS || !stills.every(validPath)) return null;
    return { v: 1, op: "write", destination: value.destination, width: value.width, height: value.height, quality: value.quality, stills: [...stills] };
  }
  if (value.op === "rewrite") {
    const allowed = value.longSide === undefined ? ["v", "op", "source", "destination", "keeping", "quality"] : ["v", "op", "source", "destination", "keeping", "quality", "longSide"];
    if (!hasOnlyKeys(value, allowed)) return null;
    if (!validPath(value.source) || !validPath(value.destination) || !validQuality(value.quality)) return null;
    const keeping = value.keeping;
    if (!Array.isArray(keeping) || keeping.length > FRAME_ARCHIVE_MAX_KEEPING || !keeping.every(validOffset)) return null;
    if (value.longSide !== undefined && !validDimension(value.longSide)) return null;
    return {
      v: 1, op: "rewrite", source: value.source, destination: value.destination, keeping: [...keeping], quality: value.quality,
      ...(value.longSide !== undefined && { longSide: value.longSide }),
    };
  }
  if (value.op === "frameSize") {
    if (!hasOnlyKeys(value, ["v", "op", "source"]) || !validPath(value.source)) return null;
    return { v: 1, op: "frameSize", source: value.source };
  }
  return null;
}

function readAnswer(value: unknown): FrameArchiveAnswer | null {
  if (!isRecord(value) || value.v !== FRAME_ARCHIVE_WIRE_VERSION) return null;
  if (value.ok === false) {
    if (!hasOnlyKeys(value, ["v", "ok", "error"]) || typeof value.error !== "string" || value.error.length === 0 || value.error.length > 1024) return null;
    return { v: 1, ok: false, error: value.error };
  }
  if (value.ok !== true) return null;
  if (value.op === "write") {
    if (!hasOnlyKeys(value, ["v", "ok", "op", "written"])) return null;
    const written = value.written;
    if (!Array.isArray(written) || written.length === 0 || written.length > FRAME_ARCHIVE_MAX_STILLS) return null;
    let previous = -1;
    for (const index of written) {
      if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index >= FRAME_ARCHIVE_MAX_STILLS || index <= previous) return null;
      previous = index;
    }
    return { v: 1, ok: true, op: "write", written: [...written] };
  }
  if (value.op === "rewrite") {
    if (!hasOnlyKeys(value, ["v", "ok", "op", "kept"])) return null;
    const kept = value.kept;
    if (!Array.isArray(kept) || kept.length === 0 || kept.length > FRAME_ARCHIVE_MAX_KEEPING) return null;
    let previous = -1;
    for (const time of kept) {
      if (typeof time !== "number" || !Number.isInteger(time) || time < 0 || time >= FRAME_ARCHIVE_MAX_OFFSET_SECONDS || time < previous) return null;
      previous = time;
    }
    return { v: 1, ok: true, op: "rewrite", kept: [...kept] };
  }
  if (value.op === "frameSize") {
    if (!hasOnlyKeys(value, ["v", "ok", "op", "width", "height"]) || !validDimension(value.width) || !validDimension(value.height)) return null;
    return { v: 1, ok: true, op: "frameSize", width: value.width, height: value.height };
  }
  return null;
}

function decodeUtf8(input: string | Uint8Array): string | null {
  if (typeof input === "string") return input;
  if (!(input instanceof Uint8Array)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(input);
  } catch {
    return null;
  }
}

/** Reads the request a helper gets on stdin: UTF-8 JSON ≤ 64 KiB, strict fields, or null (the helper answers nothing and exits 1). */
export function parseFrameArchiveRequest(input: string | Uint8Array): FrameArchiveRequest | null {
  const text = decodeUtf8(input);
  if (text === null || byteLength(text) > FRAME_ARCHIVE_REQUEST_MAX_BYTES) return null;
  try {
    return readRequest(JSON.parse(text));
  } catch {
    return null;
  }
}

/** Reads the helper's answer on stdout; null for anything malformed. */
export function parseFrameArchiveAnswer(input: string | Uint8Array): FrameArchiveAnswer | null {
  const text = decodeUtf8(input);
  if (text === null || byteLength(text) > FRAME_ARCHIVE_ANSWER_MAX_BYTES) return null;
  try {
    return readAnswer(JSON.parse(text));
  } catch {
    return null;
  }
}

/** Serializes a checked request; throws TypeError when it is not one, RangeError when it exceeds 64 KiB. */
export function encodeFrameArchiveRequest(request: FrameArchiveRequest): string {
  const checked = readRequest(request);
  if (!checked) throw new TypeError("Not a valid frame archive request.");
  const text = JSON.stringify(checked);
  if (byteLength(text) > FRAME_ARCHIVE_REQUEST_MAX_BYTES) throw new RangeError("The frame archive request is too large.");
  return text;
}

/** Serializes a checked answer; throws TypeError when it is not one, RangeError when it exceeds 64 KiB. */
export function encodeFrameArchiveAnswer(answer: FrameArchiveAnswer): string {
  const checked = readAnswer(answer);
  if (!checked) throw new TypeError("Not a valid frame archive answer.");
  const text = JSON.stringify(checked);
  if (byteLength(text) > FRAME_ARCHIVE_ANSWER_MAX_BYTES) throw new RangeError("The frame archive answer is too large.");
  return text;
}
