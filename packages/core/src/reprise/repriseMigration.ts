import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { extname } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import { repriseLibraryAt } from "./repriseVault.js";
import type { ExclusionRules, RepriseMigrationReport } from "../types.js";

export interface RepriseMigrationOptions {
  sourcePath: string;
  db: OneDb;
  /** Read again for every capture, because a large import takes a while. */
  rules: ExclusionRules;
  /** Leaves out captures from before this time, which the next cleanup would remove again. */
  notBefore?: Date;
  /** Identifies the destination memory, so switching adapters does not suppress native refreshes. */
  memoryIndexKey?: string;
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
}

type Row = Record<string, unknown>;

const SQLITE_HEADER = "SQLite format 3\0";
const DB_EXTENSIONS = new Set([".db", ".sqlite", ".sqlite3"]);
// Reprise itself stores both screen OCR and meeting transcripts in `moments`.
const CAPTURE_TABLES = ["moments", "captures", "frames", "transcripts"] as const;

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

async function detectFormat(path: string): Promise<"sqlite" | "jsonl" | "unreadable"> {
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
        yield {
          source: label,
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

function sourceHash(title: string, body: string, capturedAt: string | undefined,
                    appName: unknown, bundleId: unknown): string {
  return createHash("sha256").update(JSON.stringify([title, body, capturedAt, appName, bundleId])).digest("hex");
}

type NativeIndexState = Partial<Record<string, { sourceHash: string; pageHash?: string }>>;

async function importItem(
  item: CaptureItem,
  options: RepriseMigrationOptions,
  report: RepriseMigrationReport,
): Promise<void> {
  const { db, rules, onMemoryIndex } = options;
  const body = [item.ocrText, item.transcript].filter(Boolean).join("\n\n");

  const verdict = evaluateIngestFilter(
    { kind: "capture", appName: item.appName, bundleId: item.bundleId, title: item.windowTitle, body },
    rules,
  );
  if (!verdict.allowed) {
    report.filteredByExcludeApps += 1;
    return;
  }
  if (options.notBefore && item.capturedAt && Date.parse(item.capturedAt) < options.notBefore.getTime()) {
    report.tooOld = (report.tooOld ?? 0) + 1;
    return;
  }
  if (!body && !item.windowTitle) {
    report.errors.push(`${item.source}: skipped because it has no text.`);
    return;
  }

  const id = recordIdFor(item);
  const title = item.windowTitle ?? item.appName ?? "Imported capture";
  const native = !!item.nativeMomentId;
  const incomingHash = sourceHash(title, body, item.capturedAt, item.appName, item.bundleId);
  const sourceProps = {
    source: "reprise",
    ...(item.sourceId && { sourceId: item.sourceId }),
    ...(item.appName && { appName: item.appName }),
    ...(item.bundleId && { bundleId: item.bundleId }),
    ...(item.capturedAt && { capturedAt: item.capturedAt }),
    // Something that was said, with no screen to it.
    ...(item.transcript && !item.ocrText && { kind: "transcript" }),
    ...(native && { repriseSourceHash: incomingHash }),
  };
  let record = db.getRecord(id);
  if (!record) {
    record = db.createRecord({
      id, type: "capture", title, body, provenance: "ocr", startAt: item.capturedAt,
      tags: ["reprise"], properties: sourceProps,
    });
    report.imported += 1;
  } else if (native && (record.type !== "capture" || record.properties.sourceId !== item.sourceId)) {
    report.errors.push(`${item.source}: existing record does not match this Reprise capture; not overwritten.`);
    return;
  } else if (native && record.properties.repriseSourceHash !== incomingHash) {
    const previous = sourceHash(record.title, record.body, record.startAt,
      record.properties.appName, record.properties.bundleId);
    if (previous !== record.properties.repriseSourceHash) {
      report.errors.push(`${item.source}: existing capture has local edits; not overwritten.`);
      return;
    }
    const properties = { ...record.properties };
    for (const key of ["appName", "bundleId", "capturedAt"]) delete properties[key];
    record = db.updateRecord(id, {
      title, body, startAt: item.capturedAt ?? null,
      properties: { ...properties, ...sourceProps, memoryIndexed: false },
    })!;
    report.updated = (report.updated ?? 0) + 1;
  }

  if (!onMemoryIndex) return;
  const indexKey = options.memoryIndexKey ?? "default";
  const priorIndexes = (record.properties.nativeMemoryIndexes ?? {}) as NativeIndexState;
  const indexed = priorIndexes[indexKey];
  if (native ? indexed?.sourceHash === incomingHash : record.properties.memoryIndexed === true) return;
  let indexResult: void | false | { pageHash: string };
  try {
    indexResult = await onMemoryIndex({
      title: native ? title : record.title,
      content: body || title,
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
    db.updateRecord(id, { properties: { ...latest.properties, memoryIndexed: true,
      ...(native && { nativeMemoryIndexes: { ...indexes, [indexKey]: {
        sourceHash: incomingHash, ...(indexResult?.pageHash && { pageHash: indexResult.pageHash }),
      } } }),
    } });
  }
  report.indexedInMemory += 1;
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
    for await (const item of items) {
      try {
        await importItem(item, options, report);
      } catch (error) {
        report.errors.push(`${item.source}: ${message(error)}`);
      }
    }
  } catch (error) {
    report.errors.push(`Could not read the export: ${message(error)}`);
  }
  return report;
}
