import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, rm } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import type { OneDb } from "../db/oneDb.js";
import { RecordTrash } from "../db/recordTrash.js";
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import { cleanCaptureUrl, removeSecrets, scrubSecrets } from "../security/scrubSecrets.js";
import { copyRepriseFile, NoRoomError, type RepriseFiles } from "./repriseFiles.js";
import { meetingText } from "./repriseMeeting.js";
import { repriseLibraryAt } from "./repriseVault.js";
import { openStaging, type Staging } from "./staging.js";
import type { Language } from "../languages.js";
import type { ExclusionRules, OneDbRecord, RepriseMigrationReport } from "../types.js";

export interface RepriseMigrationOptions {
  sourcePath: string;
  db: OneDb;
  /** Read again for every capture, because a large import takes a while. */
  rules: ExclusionRules;
  /** Takes keys and passwords out of captures, unless it is false. Read again for every capture, too. */
  scrubCaptures?: boolean;
  /** Leaves out captures from before this time, which the next cleanup would remove again. */
  notBefore?: Date;
  /** Identifies the destination memory, so switching adapters does not suppress native refreshes. */
  memoryIndexKey?: string;
  /** Where the pictures and recordings are, to bring them too. Without it, only what is in the library itself comes over. */
  files?: RepriseFiles;
  /** Of the headings in the text of a meeting. */
  language?: Language;
  signal?: AbortSignal;
  /** Called with the same report while it grows. */
  onProgress?: (report: RepriseMigrationReport) => void;
  /** Resolves to false when it wrote no page, so that a later import can still do it. */
  onMemoryIndex?: (entry: {
    title: string;
    content: string;
    appName?: string;
    capturedAt: string;
    nativeMoment?: { recordId: string; previousPageHash?: string; copiedPageHashes?: string[] };
  }) => Promise<void | false | { pageHash: string }>;
}

interface CaptureItem {
  source: string;
  sourceId?: string;
  nativeMomentId?: string;
  appName?: string;
  bundleId?: string;
  windowTitle?: string;
  ocrText?: string;
  transcript?: string;
  capturedAt?: string;
  /** Only Reprise itself has the rest. */
  meeting?: { segments?: string; summary?: string; seconds?: number; sound?: string };
  picture?: string;
  /**
   * Reprise moved the full-size picture of this old screen into a movie of one frame per second, and only the thumbnail stays
   * beside it. `picture`, when there is one, is that thumbnail; the full-size frame is at `offset` seconds of `path`.
   */
  movie?: { path: string; offset?: number };
  bookmarked?: boolean;
  url?: string;
}

type Row = Record<string, unknown>;

/** What was last brought besides the text, to see what is new and what the user has changed since. */
interface Seen {
  url?: string;
  endAt?: string;
  bookmarked?: true;
}

/** Reprise names the small picture of a screen after the large one. */
export const isThumbnail = (path: string) => /-thumb\.[^./]+$/.test(path);

const EXTENSIONS: Record<string, string> = {
  "image/heic": ".heic", "image/jpeg": ".jpg", "image/png": ".png", "image/gif": ".gif", "image/webp": ".webp",
  "audio/mp4": ".m4a", "audio/wav": ".wav", "audio/mpeg": ".mp3", "audio/ogg": ".ogg", "audio/flac": ".flac",
};

const SQLITE_HEADER = "SQLite format 3\0";
const DB_EXTENSIONS = new Set([".db", ".sqlite", ".sqlite3"]);
// Reprise itself stores both screen OCR and meeting transcripts in `moments`.
export const CAPTURE_TABLES = ["moments", "captures", "frames", "transcripts"] as const;

// Export layouts vary, so each field takes the first column that exists and has a value.
const COLUMNS = {
  id: ["id"],
  app: ["app_name", "application_name", "app", "application"],
  bundle: ["bundle_id", "app_bundle_id", "bundle_identifier"],
  window: ["window_title", "window_name", "title"],
  capturedAt: ["captured_at", "timestamp", "started_at", "start_time", "created_at"],
  ocr: ["ocr_text", "recognized_text"],
  transcript: ["transcript", "transcript_text"],
  genericText: ["text", "content"],
};

const PARENT_LINKS = [
  { column: "capture_id", table: "captures" },
  { column: "frame_id", table: "frames" },
] as const;

function pick(row: Row, names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = row[name];
    if (typeof value === "number" || typeof value === "bigint") return String(value);
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
}

/** Seconds into a movie of old screens, or none for a value that is not a place in it. */
function secondsOf(raw: unknown): number | undefined {
  const value = typeof raw === "number" ? raw : typeof raw === "bigint" ? Number(raw) : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

function normalizeTimestamp(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let millis: number;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    // Magnitude separates epoch seconds, milliseconds and microseconds.
    millis = n < 1e11 ? n * 1000 : n < 1e14 ? n : n / 1000;
  } else {
    // SQLite's "YYYY-MM-DD HH:MM:SS" is UTC, but Date.parse would read it as local time.
    millis = Date.parse(/^\d{4}-\d{2}-\d{2} [\d:.]+$/.test(raw) ? `${raw.replace(" ", "T")}Z` : raw);
  }
  const date = new Date(millis);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function detectFormat(path: string): Promise<"sqlite" | "jsonl" | "unreadable"> {
  const file = await open(path, "r");
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(4096), 0, 4096, 0);
    const head = buffer.subarray(0, bytesRead);
    if (head.toString("latin1", 0, 16) === SQLITE_HEADER) return "sqlite";
    if (DB_EXTENSIONS.has(extname(path).toLowerCase()) || head.includes(0)) return "unreadable";
    return "jsonl";
  } finally {
    await file.close();
  }
}

async function* readJsonl(path: string, report: RepriseMigrationReport): AsyncGenerator<CaptureItem> {
  const lines = createInterface({ input: createReadStream(path, "utf8"), crlfDelay: Infinity });
  let lineNumber = 0;
  for await (const rawLine of lines) {
    lineNumber += 1;
    const line = rawLine.replace(/^\uFEFF/, "").trim();
    if (!line) continue;
    report.scanned += 1;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      row = undefined;
    }
    if (typeof row !== "object" || row === null || Array.isArray(row)) {
      // Captured text stays out of errors: the line may come from an excluded app.
      report.errors.push(`Line ${lineNumber}: not a valid JSON object.`);
      continue;
    }
    const data = row as Row;
    yield {
      source: `Line ${lineNumber}`,
      sourceId: pick(data, COLUMNS.id),
      appName: pick(data, COLUMNS.app),
      bundleId: pick(data, COLUMNS.bundle),
      windowTitle: pick(data, COLUMNS.window),
      ocrText: pick(data, COLUMNS.ocr),
      transcript: pick(data, COLUMNS.transcript),
      capturedAt: normalizeTimestamp(pick(data, COLUMNS.capturedAt)),
    };
  }
}

function lowerKeys(row: Row): Row {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key.toLowerCase(), value]));
}

function* readSqlite(path: string, report: RepriseMigrationReport): Generator<CaptureItem> {
  const source = new DatabaseSync(path, { readOnly: true });
  try {
    const present = new Set(
      source
        .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')")
        .all()
        .map((row) => String(row.name).toLowerCase()),
    );
    const tables = CAPTURE_TABLES.filter((table) => present.has(table));
    if (tables.length === 0) {
      report.errors.push("No captures, frames, transcripts or moments table found.");
      return;
    }

    const columnsOf = (table: string) =>
      new Set(
        source
          .prepare(`PRAGMA table_info("${table}")`)
          .all()
          .map((row) => String(row.name).toLowerCase()),
      );

    const parentStatements = new Map(
      PARENT_LINKS.filter(({ table }) => present.has(table) && columnsOf(table).has("id")).map(({ table }) => [
        table as string,
        source.prepare(`SELECT * FROM "${table}" WHERE id = ?`),
      ]),
    );

    /** The row followed by the captures or frames it belongs to, nearest first. */
    const withParents = (row: Row): { chain: Row[]; linked: boolean } => {
      const chain = [row];
      const visited = new Set<string>();
      let linked = false;
      for (let i = 0; i < chain.length; i += 1) {
        for (const { column, table } of PARENT_LINKS) {
          const id = pick(chain[i]!, [column]);
          if (id === undefined) continue;
          linked = true;
          if (visited.has(`${table}:${id}`)) continue;
          visited.add(`${table}:${id}`);
          const parent = parentStatements.get(table)?.get(id);
          if (parent) chain.push(lowerKeys(parent));
        }
      }
      return { chain, linked };
    };

    const summaries = present.has("meeting_summaries") ? source.prepare("SELECT summary FROM meeting_summaries WHERE moment_id = ?") : undefined;
    report.total = tables.reduce((sum, table) => sum + (source.prepare(`SELECT count(*) AS n FROM "${table}"`).get()!.n as number), 0);
    for (const table of tables) {
      const columns = columnsOf(table);
      const has = (names: readonly string[]) => names.some((name) => columns.has(name));
      if (!has([...COLUMNS.app, ...COLUMNS.bundle]) && !has(PARENT_LINKS.map((link) => link.column))) {
        report.errors.push(
          `Table ${table} has no app information; app exclusions could only be checked against window titles.`,
        );
      }

      let index = 0;
      for (const rawRow of source.prepare(`SELECT * FROM "${table}"`).iterate()) {
        index += 1;
        report.scanned += 1;
        const row = lowerKeys(rawRow);
        const { chain, linked } = withParents(row);
        const inherit = (names: readonly string[]) => {
          for (const candidate of chain) {
            const value = pick(candidate, names);
            if (value !== undefined) return value;
          }
          return undefined;
        };

        const appName = inherit(COLUMNS.app);
        const bundleId = inherit(COLUMNS.bundle);
        const label = `${table} row ${index}`;
        if (linked && !appName && !bundleId) {
          // It belongs to an app we cannot name, so exclusions cannot be honoured.
          report.errors.push(`${label}: skipped because its source app could not be determined.`);
          continue;
        }

        const text = pick(row, COLUMNS.genericText);
        const isTranscript = table === "transcripts" ||
          (table === "moments" && pick(row, ["kind"]) === "meeting");
        const native = table === "moments" && pick(row, COLUMNS.id) !== undefined, id = pick(row, COLUMNS.id);
        const screen = native && !isTranscript;
        const imagePath = screen ? pick(row, ["image_path"]) : undefined;
        // A screen whose picture Reprise archived: no still, only a frame of a movie. Reprise keeps the thumbnail of it.
        const videoPath = screen ? pick(row, ["video_path"]) : undefined;
        const offset = secondsOf(row.video_offset);
        const movie = !imagePath && videoPath ? { path: videoPath, ...(offset !== undefined && { offset }) } : undefined;
        const thumbnail = movie ? pick(row, ["thumbnail_path"]) : undefined;
        yield {
          source: label,
          ...(native && isTranscript && { meeting: {
            segments: pick(row, ["transcript_segments"]), summary: summaries && pick(summaries.get(id!) ?? {}, ["summary"]),
            seconds: Number(pick(row, ["audio_duration"])) || undefined, sound: pick(row, ["video_path"]),
          } }),
          ...(imagePath && { picture: imagePath }),
          ...(movie && { movie, ...(thumbnail && { picture: thumbnail }) }),
          ...(native && Number(row.bookmarked) === 1 && { bookmarked: true }),
          ...(native && pick(row, ["url"]) && { url: pick(row, ["url"]) }),
          sourceId: `${table}:${pick(row, COLUMNS.id) ?? index}`,
          ...(table === "moments" && { nativeMomentId: pick(row, COLUMNS.id) }),
          appName,
          bundleId,
          windowTitle: inherit(COLUMNS.window),
          ocrText: pick(row, COLUMNS.ocr) ?? (isTranscript ? undefined : text),
          transcript: pick(row, COLUMNS.transcript) ?? (isTranscript ? text : undefined),
          capturedAt: normalizeTimestamp(inherit(COLUMNS.capturedAt)),
        };
      }
    }
  } finally {
    source.close();
  }
}

/** Stable across runs, so importing the same export twice does not duplicate records. */
function recordIdFor(item: CaptureItem): string {
  const key = JSON.stringify(item.nativeMomentId ? ["moments", item.nativeMomentId] : [
    item.sourceId,
    item.appName,
    item.windowTitle,
    item.ocrText,
    item.transcript,
    item.capturedAt,
  ]);
  return `reprise-${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
}

/**
 * An id from a text with a password in it would let somebody who has the rest of the text try passwords on it. So it comes from the
 * text without. A record that an earlier import, or one with the other setting, has made under the other id is still found.
 */
function idFor(item: CaptureItem, title: string, body: string, hasSecrets: boolean, scrub: boolean, db: OneDb): string {
  const id = recordIdFor(item);
  if (item.nativeMomentId || !hasSecrets || db.getRecord(id)) return id;
  const without = recordIdFor({ ...item, windowTitle: title, ocrText: body, transcript: undefined });
  return scrub || db.getRecord(without) ? without : id;
}

function sourceHash(title: string, body: string, capturedAt: string | undefined,
                    appName: unknown, bundleId: unknown): string {
  return createHash("sha256").update(JSON.stringify([title, body, capturedAt, appName, bundleId])).digest("hex");
}

type NativeIndexState = Partial<Record<string, { sourceHash: string; pageHash?: string }>>;

async function importItem(
  item: CaptureItem,
  options: RepriseMigrationOptions,
  report: RepriseMigrationReport,
  staging?: Staging,
): Promise<void> {
  const { db, rules, onMemoryIndex, scrubCaptures: scrub = true } = options;
  const { meeting } = item;
  const rawBody = meeting ? meetingText({ ...meeting, text: item.transcript ?? "" }, options.language ?? "en")
    : [item.ocrText, item.transcript].filter(Boolean).join("\n\n");

  // Exclusions are checked on the raw candidate, before any scrubbing, as at the native capture boundary.
  const verdict = evaluateIngestFilter(
    { kind: "capture", appName: item.appName, bundleId: item.bundleId, title: item.windowTitle, body: rawBody, site: item.url && (URL.canParse(item.url) ? new URL(item.url).host : item.url) },
    rules,
  );
  if (!verdict.allowed) {
    report.filteredByExcludeApps += 1;
    return;
  }
  // Captures get old. A meeting is a record like those that Solum makes, and stays.
  if (!meeting && options.notBefore && item.capturedAt && Date.parse(item.capturedAt) < options.notBefore.getTime()) {
    report.tooOld = (report.tooOld ?? 0) + 1;
    return;
  }
  const rawTitle = item.windowTitle ?? item.appName ?? "Imported capture";
  // Screen text is captured without the user typing it, so credential-shaped strings never reach storage or the index.
  // A meeting is what was said, and keeps its text as it is.
  const cleanBody = removeSecrets(meeting ? "" : rawBody), cleanTitle = removeSecrets(meeting ? "" : rawTitle);
  const kept = meeting || !scrub;
  const body = kept ? rawBody : cleanBody.text, title = kept ? rawTitle : cleanTitle.text;
  if (!body && !item.windowTitle && !item.picture && !meeting?.sound) {
    report.errors.push(`${item.source}: skipped because it has no text.`);
    return;
  }

  // An address with a token or a password in it is not kept as a link that would no longer work.
  const url = scrub ? cleanCaptureUrl(item.url) : item.url;
  const secretsRemoved = (kept ? 0 : cleanBody.removed + cleanTitle.removed) + Number(url !== item.url);
  const id = idFor(item, cleanTitle.text, cleanBody.text, cleanBody.removed + cleanTitle.removed > 0, scrub, db);
  const native = !!item.nativeMomentId;
  const incomingHash = sourceHash(title, body, item.capturedAt, item.appName, item.bundleId);
  const sourceProps = {
    source: "reprise",
    ...(item.sourceId && { sourceId: item.sourceId }),
    ...(item.appName && { appName: item.appName }),
    ...(item.bundleId && { bundleId: item.bundleId }),
    ...(item.capturedAt && { capturedAt: item.capturedAt }),
    // Something that was said, with no screen to it.
    ...(meeting ? { kind: "meeting" } : item.transcript && !item.ocrText && { kind: "transcript" }),
    ...(url && { url }),
    ...(secretsRemoved && { secretsRemoved }),
    ...(item.movie && { repriseMovie: item.movie }),
    ...(native && { repriseSourceHash: incomingHash }),
  };
  const type = meeting ? "event" : "capture";
  const endAt = meeting?.seconds && item.capturedAt ? new Date(Date.parse(item.capturedAt) + meeting.seconds * 1000).toISOString() : undefined;
  let record = db.getRecord(id);
  if (!record) {
    // A capture of the screen goes straight into the moments store (#957); a meeting is an ordinary record.
    const properties = { ...sourceProps, ...(native && { repriseSeen: { ...(url && { url }), ...(endAt && { endAt }) } }) };
    record = type === "capture"
      ? db.moments.create({
          id, title, body, at: item.capturedAt ?? new Date().toISOString(), ...(endAt && { endAt }),
          provenance: "ocr", properties,
        })
      : db.createRecord({ id, type, title, body, provenance: "ocr", startAt: item.capturedAt, endAt, tags: ["reprise"], properties });
    report.imported += 1;
    if (secretsRemoved) report.secretsRemoved = (report.secretsRemoved ?? 0) + secretsRemoved;
    // An earlier version brought meetings as captures.
  } else if (native && (record.type !== type && record.type !== "capture" || record.properties.sourceId !== item.sourceId)) {
    report.errors.push(`${item.source}: existing record does not match this Reprise capture; not overwritten.`);
    return;
  } else if (native && (record.type !== type || record.properties.repriseSourceHash !== incomingHash)) {
    const previous = sourceHash(record.title, record.body, record.properties.capturedAt as string | undefined,
      record.properties.appName, record.properties.bundleId);
    if (previous !== record.properties.repriseSourceHash) {
      report.errors.push(`${item.source}: existing capture has local edits; not overwritten.`);
      return;
    }
    const properties = { ...record.properties };
    for (const key of ["appName", "bundleId", "capturedAt", "secretsRemoved"]) delete properties[key];
    const { url: _, ...text } = sourceProps;
    record = db.updateOwnRecord(id, {
      type, title, body, startAt: item.capturedAt ?? null,
      properties: { ...properties, ...text, memoryIndexed: false },
    })!;
    report.updated = (report.updated ?? 0) + 1;
    if (secretsRemoved) report.secretsRemoved = (report.secretsRemoved ?? 0) + secretsRemoved;
  }
  if (native) bringRest(record, { ...(url && { url }), ...(endAt && { endAt }), ...(item.bookmarked && { bookmarked: true }) }, secretsRemoved, scrub, db);
  if (native && item.movie) keepMovie(record.id, item.movie, db);

  const file = await bringFile(record.id, item, options, staging, report);
  // A picture that is still only in a movie of old screens stays without one when Reprise kept no thumbnail beside it, or it is gone.
  if (item.movie && options.files && file !== "brought" && file !== "already") report.inMovies = (report.inMovies ?? 0) + 1;
  if (!onMemoryIndex) return;
  const indexKey = options.memoryIndexKey ?? "default";
  const priorIndexes = (record.properties.nativeMemoryIndexes ?? {}) as NativeIndexState;
  const indexed = priorIndexes[indexKey];
  if (native ? indexed?.sourceHash === incomingHash : record.properties.memoryIndexed === true) return;
  let indexResult: void | false | { pageHash: string };
  // A title stored before the scrubber (or edited by hand) still goes to a new index callback only scrubbed, for a capture.
  const indexedTitle = native ? title : kept ? record.title : scrubSecrets(record.title);
  try {
    indexResult = await onMemoryIndex({
      title: indexedTitle,
      content: body || indexedTitle,
      ...(item.appName && { appName: item.appName }),
      capturedAt: item.capturedAt ?? record.createdAt,
      ...(native && { nativeMoment: { recordId: id, previousPageHash: indexed?.pageHash,
        ...(!indexed && { copiedPageHashes: Object.values(priorIndexes).flatMap(index => index?.pageHash ?? []) }),
      } }),
    });
  } catch (error) {
    report.errors.push(`${item.source}: imported, but memory indexing failed: ${message(error)}`);
    return;
  }
  if (indexResult === false) return;
  const latest = db.getRecord(id);
  // A newer concurrent import must not be marked indexed by an older callback.
  if (latest && (!native || latest.properties.repriseSourceHash === incomingHash)) {
    const indexes = (latest.properties.nativeMemoryIndexes ?? {}) as NativeIndexState;
    db.updateOwnRecord(id, { properties: { ...latest.properties, memoryIndexed: true,
      ...(native && { nativeMemoryIndexes: { ...indexes, [indexKey]: {
        sourceHash: incomingHash, ...(indexResult?.pageHash && { pageHash: indexResult.pageHash }),
      } } }),
    } });
  }
  report.indexedInMemory += 1;
}

/** The address, the end and the bookmark, also for a record that an earlier import brought without them. What the user has changed stays. */
function bringRest({ id }: OneDbRecord, now: Seen, secretsRemoved: number, scrub: boolean, db: OneDb): void {
  const { properties, endAt, bookmarkedAt } = db.getRecord(id)!, seen = (properties.repriseSeen ?? {}) as Seen;
  // An address stored by an earlier import that carries a credential is taken out too, when nothing of it changed otherwise.
  const unsafeUrl = scrub && typeof properties.url === "string" && scrubSecrets(properties.url) !== properties.url;
  if (now.url === seen.url && now.endAt === seen.endAt && now.bookmarked === seen.bookmarked && properties.repriseSeen && !unsafeUrl) return;
  // Somebody who took the bookmark off does not want it back. A moment keeps that on itself; a record in its history.
  const unstarred = properties.starCleared === true || new RecordTrash(db).history(id).some(({ action }) => action === "unbookmark");
  if (now.bookmarked && !seen.bookmarked && !bookmarkedAt && !unstarred) db.setBookmark(id, true);
  const next: Record<string, unknown> = { ...properties, repriseSeen: now };
  if (properties.url === seen.url || unsafeUrl) {
    delete next.url;
    if (now.url) next.url = now.url;
  }
  delete next.secretsRemoved;
  if (secretsRemoved) next.secretsRemoved = secretsRemoved;
  db.updateOwnRecord(id, { properties: next, ...((endAt ?? undefined) === seen.endAt && now.endAt !== seen.endAt && { endAt: now.endAt ?? null }) });
}

/** Where the full-size screen is in a movie of Reprise, also for a record that an earlier import brought without it. */
function keepMovie(id: string, movie: { path: string; offset?: number }, db: OneDb): void {
  const { properties } = db.getRecord(id)!;
  const kept = properties.repriseMovie as { path?: unknown; offset?: unknown } | undefined;
  if (kept?.path === movie.path && kept?.offset === movie.offset) return;
  db.updateOwnRecord(id, { properties: { ...properties, repriseMovie: movie } });
}

/**
 * The picture or the recording of a record, once. A file that the user has removed since does not come back, and a record that got
 * only its text in an earlier import gets it now. Tells what became of it, so that a picture still only in a movie can be named.
 */
async function bringFile(recordId: string, item: CaptureItem, { db, files, signal }: RepriseMigrationOptions, staging: Staging | undefined, report: RepriseMigrationReport): Promise<"none" | "already" | "missing" | "brought"> {
  const from = item.meeting ? item.meeting.sound : item.picture;
  if (!files || !staging || !from) return "none";
  const before = db.getRecord(recordId)?.properties;
  // A picture that came before Reprise moved it into a movie, or out of that movie, is larger than the thumbnail that is left there.
  if (before?.repriseFile === from || (item.movie && (before?.repriseFrame || (typeof before?.repriseFile === "string" && !isThumbnail(before.repriseFile))))) return "already";
  try {
    const found = await copyRepriseFile(files, item.meeting ? "sound" : "picture", from, staging.part, signal);
    if (!found) {
      report.errors.push(`${item.source}: its file is missing in the folder of Reprise.`);
      return "missing";
    }
    const id = randomUUID(), extension = EXTENSIONS[found.type]!;
    const name = id + extension;
    await staging.announce(name);
    db.transaction(() => {
      // It can have been deleted, or changed, during the copy.
      const record = db.getRecord(recordId);
      if (!record) throw new Error("the record was deleted meanwhile.");
      const relativePath = `uploads/${name}`;
      db.listFile({
        id, name: basename(from, extname(from)) + extension, mimeType: found.type, sizeBytes: found.bytes, relativePath,
        kind: item.meeting ? "file" : "image", uploadedAt: new Date().toISOString(),
      }, recordId);
      db.updateOwnRecord(recordId, { properties: { ...record.properties, repriseFile: from } });
      staging.settle(name);
    });
    await staging.arrived();
    const count = item.meeting ? "recordings" : "pictures";
    report[count] = (report[count] ?? 0) + 1;
    report.bytes = (report.bytes ?? 0) + found.bytes;
    return "brought";
  } catch (error) {
    await staging.discard();
    throw error;
  }
}

/** Problems are collected in `report.errors`; one bad item does not stop the import. */
export async function migrateRepriseExport(options: RepriseMigrationOptions): Promise<RepriseMigrationReport> {
  const report: RepriseMigrationReport = {
    sourcePath: options.sourcePath,
    scanned: 0,
    imported: 0,
    filteredByExcludeApps: 0,
    indexedInMemory: 0,
    errors: [],
  };

  let staging: Staging | undefined;
  try {
    const sourcePath = await repriseLibraryAt(options.sourcePath);
    const format = await detectFormat(sourcePath);
    if (format === "unreadable") {
      report.errors.push(
        "Not a readable SQLite database or JSONL file. If it is an encrypted library of Reprise, enter its recovery key.",
      );
      return report;
    }
    const items =
      format === "sqlite" ? readSqlite(sourcePath, report) : readJsonl(sourcePath, report);
    if (options.files) staging = await openStaging(options.db);
    let rested = Date.now();
    for await (const item of items) {
      // The user goes on working meanwhile, and may want to stop it.
      if (Date.now() - rested > 30) {
        await setImmediate();
        rested = Date.now();
      }
      if (options.signal?.aborted) break;
      try {
        await importItem(item, options, report, staging);
      } catch (error) {
        if (options.signal?.aborted) break;
        report.errors.push(`${item.source}: ${message(error)}`);
        // Every other file would fail in the same way. What is there stays, and another import goes on from it.
        if (error instanceof NoRoomError) break;
      }
      options.onProgress?.(report);
      if (options.signal?.aborted) break;
    }
    if (options.signal?.aborted) report.stopped = true;
  } catch (error) {
    report.errors.push(`Could not read the export: ${message(error)}`);
  } finally {
    await staging?.end();
  }
  return report;
}
