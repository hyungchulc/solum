import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type {
  AttachmentMeta,
  DashboardWidgetSpec,
  ExecutionGateDecision,
  LiveDashboardSpec,
  OneDbRecord,
  ProtectedActionType,
  ProvenanceTag,
  RecordStatus,
  RecordType,
} from "../types.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import type { RepeatInput, RepeatScope, TaskRepeat } from "../calendar/repeat.js";
import { LINKS_SCHEMA } from "./recordLinks.js";
import { keepOwnProperties, ownPropertiesOf, withoutOwnProperties } from "./ownProperties.js";
import { EXAMPLE_DASHBOARD_ID, EXAMPLE_SQL, SAMPLE_DASHBOARD } from "./exampleRecord.js";
import { followRepeat, repeatFor, repeatPatch } from "./repeats.js";
import { MEETING_COMPLETION_SCHEMA } from "../meetings/meetingCompletion.js";
import { RECORDINGS_SCHEMA } from "../meetings/recordings.js";
import { TIMELINE_SCHEMA } from "../timeline/captureWindow.js";
import { MomentStore } from "../capture/momentStore.js";
import { migrateCapturesToMoments, MOMENTS_MIGRATION_SCHEMA } from "../capture/momentMigration.js";
import { noteBookmark, noteEdit, TRASH_SCHEMA } from "./recordTrash.js";
import { AGENT_HISTORY_SCHEMA } from "../agentHistory/store.js";
import { FILE_TEXTS_SCHEMA } from "../files/fileTexts.js";
import { rememberBackupFolder } from "./backupFolderPointer.js";
import { wordAt } from "../memory/ranking.js";
import { holds } from "./searchIndex.js";
import { pinWorkspaceIdentity } from "./workspaceIdentity.js";
import { isBusyError, scrubDatabase, scrubInThread, ScrubLater, type SCRUB_WAITS, type ScrubResult } from "./scrub.js";
import { addColumn } from "./addColumn.js";
import { replaceFileSync } from "../replaceFile.js";
import { told } from "../texts.js";
export { addColumn };

// One row, marked in the same transaction as a permanent delete. The generation grows with every mark and the row is
// kept after a scrub with `pending = 0`, so a generation number is never reused: an older scrub that finishes late cannot
// clear the mark of a newer delete (even if something was scrubbed and marked again in between).
const SCRUB_STATE_SCHEMA = `
CREATE TABLE IF NOT EXISTS scrub_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  generation INTEGER NOT NULL,
  pending INTEGER NOT NULL DEFAULT 0,
  marked_at TEXT NOT NULL
);`;

export interface OneDbOptions {
  /** Holds the database and the uploads directory. Created when missing. */
  workspaceDir: string;
  /** Defaults to `<workspaceDir>/solum.db`. */
  dbPath?: string;
  /**
   * For a process that others wait for: a scrub runs in a thread of its own, once nobody has written for a moment. What writes for
   * somebody goes through `writing`.
   */
  scrubLater?: typeof SCRUB_WAITS;
}

export interface CreateRecordInput {
  id?: string;
  type: RecordType;
  title: string;
  /** Required so untrusted content is never stored as trusted by omission. */
  provenance: ProvenanceTag;
  body?: string;
  status?: RecordStatus;
  priority?: OneDbRecord["priority"];
  dueAt?: string;
  startAt?: string;
  endAt?: string;
  /** Of a task. It counts from the due date. */
  repeat?: RepeatInput | TaskRepeat;
  tags?: string[];
  properties?: Record<string, unknown>;
}

/** Omitted fields are unchanged; null clears a date. Provenance is immutable. */
export interface UpdateRecordInput {
  type?: RecordType;
  title?: string;
  body?: string;
  status?: RecordStatus;
  priority?: OneDbRecord["priority"];
  dueAt?: string | null;
  startAt?: string | null;
  endAt?: string | null;
  repeat?: RepeatInput | TaskRepeat | null;
  tags?: string[];
  properties?: Record<string, unknown>;
}

export interface ListRecordsFilter {
  type?: RecordType;
  status?: RecordStatus;
  tag?: string;
  search?: string;
  bookmarked?: boolean;
  /** Only these. */
  ids?: string[];
  /**
   * Whether the moments of the screen history are among what is listed, from their own store (#957). Left out unless asked
   * for, and `type` "capture" or `ids` asks for them. False leaves them out even then.
   */
  captures?: boolean;
  limit?: number;
}

export interface AddAttachmentInput {
  name: string;
  /** What is in it, or where in the workspace it is until now. From there it moves. */
  bytes: Uint8Array | { from: string };
  mimeType?: string;
  kind?: AttachmentMeta["kind"];
  recordId?: string;
}

export interface CreateDashboardInput {
  id?: string;
  drawnBySolum?: true;
  title: string;
  description?: string;
  prompt?: string;
  widgets: DashboardWidgetSpec[];
}

export interface TimelineItem {
  recordId: string;
  title: string;
  type: RecordType;
  status: RecordStatus;
  at: string;
}

export type EvaluatedWidget = { id: string; title: string } & (
  | { kind: "kpi"; metric: NonNullable<DashboardWidgetSpec["metric"]>; value: number }
  | { kind: "status_bar"; total: number; segments: { status: RecordStatus; count: number; percent: number }[] }
  | { kind: "record_list"; total: number; records: OneDbRecord[] }
  | { kind: "timeline"; total: number; items: TimelineItem[] }
);

export interface EvaluatedDashboard {
  dashboard: LiveDashboardSpec;
  widgets: EvaluatedWidget[];
  evaluatedAt: string;
}

export type AuditInput = ExecutionGateDecision & { actor?: string; summary?: string };
export type SecurityAuditEntry = AuditInput & { id: string };

type Row = Record<string, unknown>;

const STATUSES: readonly RecordStatus[] = ["inbox", "todo", "in_progress", "done", "archived"];
const UPLOADS_DIR = "uploads";

/**
 * Whether the file modes keep other accounts on the computer from reading the database. "unknown" on Windows, which has no such
 * modes. Access lists are not looked at.
 */
export type DatabaseRights = "private" | "shared" | "unknown";

/** Notes and screen text are in the database. SQLite gives new side files the same mode. */
function restrict(dbPath: string): { rights:DatabaseRights; created:boolean } {
  // Exclusive creation is a reliable, process-local first-open receipt. An
  // empty but existing database is never mistaken for a new workspace.
  let created=false;
  try { closeSync(openSync(dbPath,"wx",0o600)); created=true; }
  catch(error) {
    if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;
    closeSync(openSync(dbPath,"a",0o600));
  }
  if (process.platform === "win32") return {rights:"unknown",created};
  const modes = [dbPath, dbPath + "-wal", dbPath + "-shm"].filter((path) => existsSync(path)).map((path) => {
    try {
      chmodSync(path, 0o600);
    } catch {
      // Some drives refuse it, or accept it without effect. Either way, the mode that the file has now is what counts.
    }
    return statSync(path, { throwIfNoEntry: false })?.mode ?? 0;
  });
  return {rights:modes.some((mode) => mode & 0o077) ? "shared" : "private",created};
}

const CHANNEL_CONNECTIONS = `(
  channel TEXT NOT NULL,
  id TEXT NOT NULL,
  consent TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  since INTEGER NOT NULL,
  cursor TEXT NOT NULL,
  url TEXT NOT NULL,
  chat TEXT NOT NULL,
  names TEXT NOT NULL,
  PRIMARY KEY (channel, id)
)`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS records (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL,
  priority TEXT NOT NULL,
  due_at TEXT,
  start_at TEXT,
  end_at TEXT,
  -- How a task repeats, as JSON: see calendar/repeat.ts.
  repeats TEXT,
  tags TEXT NOT NULL,
  properties TEXT NOT NULL,
  provenance TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_records_type_status ON records(type, status);
CREATE INDEX IF NOT EXISTS idx_records_updated ON records(updated_at);
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  record_id TEXT REFERENCES records(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  relative_path TEXT NOT NULL,
  kind TEXT NOT NULL,
  uploaded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_attachments_record ON attachments(record_id);
-- Files whose attachment is gone. Noted in the same step, so none is forgotten when removing one fails or Solum stops.
CREATE TABLE IF NOT EXISTS deleted_files (relative_path TEXT PRIMARY KEY) WITHOUT ROWID;
CREATE TRIGGER IF NOT EXISTS attachment_deleted AFTER DELETE ON attachments BEGIN
  INSERT OR IGNORE INTO deleted_files VALUES (old.relative_path);
END;
CREATE TABLE IF NOT EXISTS bookmarks (
  record_id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS dashboards (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  prompt TEXT,
  widgets TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS scheduler_jobs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  schedule TEXT NOT NULL,
  owner TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  description TEXT NOT NULL,
  last_run_at TEXT,
  last_status TEXT,
  last_summary TEXT
);
CREATE TABLE IF NOT EXISTS scheduler_runs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  job_name TEXT NOT NULL,
  job_type TEXT NOT NULL,
  owner TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  status TEXT NOT NULL,
  summary TEXT NOT NULL,
  metrics TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scheduler_runs_job ON scheduler_runs(job_id, started_at);
CREATE TABLE IF NOT EXISTS security_audit (
  id TEXT PRIMARY KEY,
  allowed INTEGER NOT NULL,
  reason TEXT NOT NULL,
  provenance TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  actor TEXT,
  summary TEXT,
  checked_at TEXT NOT NULL
);
-- Each chat that the user connected. A messenger can have more than one.
CREATE TABLE IF NOT EXISTS channel_connections ${CHANNEL_CONNECTIONS};
-- Chats where somebody wrote whom Solum does not answer, for one question to the user. Holds nothing of what was written. After a no, only the digest of the chat stays.
CREATE TABLE IF NOT EXISTS channel_others (
  channel TEXT NOT NULL,
  digest TEXT NOT NULL,
  chat TEXT,
  seen_at TEXT NOT NULL,
  PRIMARY KEY (channel, digest)
);
-- Which messages of a connected chat were answered, and by which connection. Holds none of their text.
CREATE TABLE IF NOT EXISTS channel_messages (
  channel TEXT NOT NULL,
  message_id TEXT NOT NULL,
  received_at TEXT NOT NULL,
  state TEXT NOT NULL,
  PRIMARY KEY (channel, message_id)
);
-- What Solum has sent, only as a digest, to know it again when it comes back. ended_at is null while it is on its way.
CREATE TABLE IF NOT EXISTS channel_sent (
  id INTEGER PRIMARY KEY,
  channel TEXT NOT NULL,
  digest TEXT NOT NULL,
  began_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
-- Which note of a folder became which record, so that the next import of the same notes knows them. It goes with the record.
CREATE TABLE IF NOT EXISTS imported_notes (
  record_id TEXT PRIMARY KEY REFERENCES records(id) ON DELETE CASCADE,
  identity TEXT NOT NULL,
  source TEXT NOT NULL,
  hash TEXT NOT NULL
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_imported_notes_identity ON imported_notes(identity);
CREATE INDEX IF NOT EXISTS idx_imported_notes_source ON imported_notes(source);
`;


function nextBackupTableName(sqlite: DatabaseSync, base: string): string {
  // SQLite tables and views share a name space. Do not overwrite an existing backup or view.
  const exists = (name: string) => Boolean(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(name));
  if (!exists(base)) return base;
  for (let i = 1; ; i++) {
    const candidate = `${base}_${i}`;
    if (!exists(candidate)) return candidate;
  }
}

type LegacySetting = { value: string; updatedAt: string; time: number | null };
/** Only a complete zoned ISO timestamp with a real calendar date and time establishes precedence. Date.parse alone
 * accepts local time and normalizes impossible dates, which can accidentally let an undated restrictive choice lose. */
function reliableLegacyTime(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  if (month < 1 || month > 12 || day < 1 || day > [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!) return null;
  if (Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59) return null;
  if (match[7] !== "Z" && (Number(match[8]) > 23 || Number(match[9]) > 59)) return null;
  // RFC 3339 -00:00 signals unknown local offset, so is not evidence to supersede a restrictive value.
  if (match[7] === "-00:00") return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

const restrictiveLegacyValue: Record<string, unknown> = {
  "connections.repriseCaptureEnabled": false, "reprise.enabled": false,
  "connections.mcpServerEnabled": false, "connections.mcpHttpEnabled": false,
  "connections.tailscaleBridgeEnabled": false, "scheduler.enabled": false,
  "memory.autoIndexCaptures": false, "general.launchAtLogin": false,
  "privacy.homeLocalOnly": true, "privacy.homeWebSearch": false,
  "privacy.meetingAutoSummary": "off",
  "privacy.keepSentText": false, "privacy.skipSecureFields": true,
  "privacy.scrubCaptures": true, "privacy.flagSuspiciousDirectives": true,
  "privacy.gateStrictness": "strict", "models.routingMode": "manual",
  "models.defaultProvider": "solum-local", "models.autoFallbackOnRateLimit": false,
  "models.whenOffline": "tell",
};

const legacyExclusionDefaults: Record<string, readonly string[]> = {
  "privacy.excludeApps": DEFAULT_EXCLUSION_RULES.excludeApps,
  "privacy.excludeNotificationApps": DEFAULT_EXCLUSION_RULES.excludeNotifications.apps,
  "privacy.excludeNotificationKeywords": DEFAULT_EXCLUSION_RULES.excludeNotifications.keywords,
};
const isLegacyExclusion = (key: string) => key === "security.exclusionRules" || Object.hasOwn(legacyExclusionDefaults, key);
function legacyJson(raw: string): unknown { try { return JSON.parse(raw); } catch { return undefined; } }
const legacyField = (value: unknown, key: string): unknown => value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;

/** A valid newer list (including an empty one) wins. Ties union lists. A damaged/missing list cannot erase an older
 * readable exclusion: retain readable strings, older readable lists, and the protective defaults for that field. */
function selectLegacyExclusions(choices: LegacySetting[], all: LegacySetting[], read: (raw: unknown) => unknown, defaults: readonly string[]): string[] {
  const lists = choices.map(({ value }) => read(legacyJson(value)));
  const valid = (list: unknown): list is string[] => Array.isArray(list) && list.every((item) => typeof item === "string");
  const strings = (list: unknown): string[] => Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  const values = lists.every(valid) ? lists.flatMap(strings) : [...defaults, ...all.flatMap(({ value }) => strings(read(legacyJson(value))))];
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort();
}

/** Pick by a reliable timestamp, never row order. Conflicting unknown/equal times do not grant new permissions. */
function selectLegacySetting(key: string, candidates: LegacySetting[], now: string): LegacySetting | undefined {
  if (candidates.length === 0) return undefined;
  const allDated = candidates.every(({ time }) => time !== null);
  const latest = allDated ? candidates.reduce((max, { time }) => Math.max(max, time!), -Infinity) : null;
  const choices = latest === null ? candidates : candidates.filter(({ time }) => time === latest);
  // Legacy aggregate aliases carry all three lists. Merge them before the generic ambiguity branch so distinct
  // protective choices do not disappear merely because the aggregate JSON differs.
  if (isLegacyExclusion(key)) {
    const list = (read: (raw: unknown) => unknown, defaults: readonly string[]) => selectLegacyExclusions(choices, candidates, read, defaults);
    const value = key === "security.exclusionRules" ? {
      excludeApps: list((raw) => legacyField(raw, "excludeApps"), DEFAULT_EXCLUSION_RULES.excludeApps),
      excludeNotifications: {
        apps: list((raw) => legacyField(legacyField(raw, "excludeNotifications"), "apps"), DEFAULT_EXCLUSION_RULES.excludeNotifications.apps),
        keywords: list((raw) => legacyField(legacyField(raw, "excludeNotifications"), "keywords"), DEFAULT_EXCLUSION_RULES.excludeNotifications.keywords),
      },
    } : list((raw) => raw, legacyExclusionDefaults[key]!);
    return { value: JSON.stringify(value), updatedAt: latest !== null ? new Date(latest).toISOString() : now, time: latest };
  }
  if (choices.every(({ value }) => value === choices[0]!.value)) {
    return { ...choices[0]!, updatedAt: latest !== null ? new Date(latest).toISOString() : now };
  }
  // The original rows remain in the backup. Explicit restrictive values avoid a permissive default on ambiguity.
  if (Object.hasOwn(restrictiveLegacyValue, key)) return { value: JSON.stringify(restrictiveLegacyValue[key]), updatedAt: now, time: null };
  // Unknown contradictory choices remain only in their original backup table, rather than selecting arbitrarily.
  return undefined;
}

/**
 * Which form the database has, as its `user_version`. A new table or column needs no other number, because an older Solum leaves alone
 * what it does not know. Raise it by one with a change after which an older version would read something wrongly, lose it, or fail. Then
 * an older one refuses to open the workspace, and going back to it after an update is refused before anything is replaced (#134).
 */
export const DATA_FORMAT = 1;
/** Its name is what the app shows a sentence for when solumd ended with it. */
export class NewerDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NewerDataError";
  }
}
/** 0 for one from before there was such a number. */
const formatOf = (sqlite: Pick<DatabaseSync, "prepare">) => Number(Object.values(sqlite.prepare("PRAGMA user_version").get()!)[0]);
/** Asked before anything is written. */
export function requireKnownFormat(sqlite: Pick<DatabaseSync, "prepare">): void {
  if (formatOf(sqlite) > DATA_FORMAT) throw told(NewerDataError, "This workspace was last used with a newer version of Solum. Install that version again to open it.");
}

/**
 * Forward-migrates legacy `settings` table layouts to the current key/value/timestamp table. Original rows remain
 * in a non-colliding backup table. The schema, not just the presence of two columns, decides if migration is needed.
 */
export function migrateLegacySettingsTable(sqlite: DatabaseSync): void {
  const tableExists = () => Boolean(sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'").get());
  if (!tableExists()) return;
  type Column = { name: string; type: string; pk: number; notnull: number; dflt_value: string | null };
  const columns = (table: string) => sqlite.prepare(`PRAGMA table_info(${table})`).all() as Column[];
  const modern = (cols: Column[]) => {
    const key = cols.find(({ name }) => name === "key"), value = cols.find(({ name }) => name === "value"), at = cols.find(({ name }) => name === "updated_at");
    return !!key && key.type.toUpperCase() === "TEXT" && key.pk === 1 && cols.filter(({ pk }) => pk > 0).length === 1
      && !!value && value.type.toUpperCase() === "TEXT" && value.notnull === 1
      && !!at && at.type.toUpperCase() === "TEXT" && at.notnull === 1
      && !cols.some(({ name, notnull, dflt_value }) => !["key", "value", "updated_at"].includes(name) && notnull === 1 && dflt_value === null);
  };
  if (modern(columns("settings"))) return;

  sqlite.exec("BEGIN IMMEDIATE");
  try {
    const info = columns("settings"), cols = new Set(info.map(({ name }) => name));
    if (modern(info)) { sqlite.exec("COMMIT"); return; }
    const backupTable = nextBackupTableName(sqlite, "settings_legacy_backup");
    sqlite.exec(`ALTER TABLE settings RENAME TO "${backupTable}"`);
    sqlite.exec(`CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
    const insert = sqlite.prepare("INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)");
    const now = new Date().toISOString();
    const collect = (into: Map<string, LegacySetting[]>, key: string, raw: string, at: unknown) => {
      const time = reliableLegacyTime(at);
      const item = { value: raw, updatedAt: typeof at === "string" && at ? at : now, time };
      const list = into.get(key) ?? []; list.push(item); into.set(key, list);
    };
    const flush = (rows: Map<string, LegacySetting[]>) => {
      for (const [key, candidates] of rows) {
        const picked = selectLegacySetting(key, candidates, now);
        if (picked) insert.run(key, picked.value, picked.updatedAt);
      }
    };
    const canonical = new Map<string, LegacySetting[]>();
    const jsonValue = (value: unknown) => typeof value === "string" ? value : JSON.stringify(value ?? null);
    const collectKeyValues = (table: string, names: Set<string>, into: Map<string, LegacySetting[]>) => {
      const at = names.has("updated_at") ? "updated_at" : "'' AS updated_at";
      const rows = sqlite.prepare(`SELECT key, value, ${at} FROM "${table}"`).all();
      for (const row of rows) {
        if (typeof row.key !== "string" || !row.key) continue;
        const raw = jsonValue(row.value);
        // Invalid JSON must not become an active internal preference that later getSetting() cannot read.
        try { JSON.parse(raw); } catch {
          // Exclusion migration needs even damaged candidates to distinguish an unknown list from an explicit empty one.
          if (!isLegacyExclusion(row.key)) { collect(into, `legacy.${row.key}`, raw, row.updated_at); continue; }
        }
        collect(into, row.key, raw, row.updated_at);
      }
    };
    if (cols.has("key") && cols.has("value")) collectKeyValues(backupTable, cols, canonical);
    else if (cols.has("section") && cols.has("value_json")) {
      const at = cols.has("updated_at") ? "updated_at" : "'' AS updated_at";
      for (const row of sqlite.prepare(`SELECT section, value_json, ${at} FROM "${backupTable}"`).all()) {
        const section = typeof row.section === "string" ? row.section.trim() : "";
        if (!section) continue;
        const raw = jsonValue(row.value_json);
        try {
          const parsed: unknown = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            for (const [field, value] of Object.entries(parsed)) if (field) collect(canonical, `${section}.${field}`, JSON.stringify(value), row.updated_at);
            continue;
          }
        } catch { /* Preserve raw in backup and the legacy namespace; never activate it. */ }
        collect(canonical, `legacy.${section}`, raw, row.updated_at);
      }
    }
    flush(canonical);
    // Section/key-value settings are authoritative over internal preferences with the same canonical key. Even when
    // canonical candidates conflict and are left out, an internal preference must not fill that ambiguous key.
    if (sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'internal_preferences'").get()) {
      const prefCols = new Set(columns("internal_preferences").map(({ name }) => name));
      if (prefCols.has("key") && prefCols.has("value")) {
        const prefs = new Map<string, LegacySetting[]>();
        collectKeyValues("internal_preferences", prefCols, prefs);
        for (const key of canonical.keys()) prefs.delete(key);
        flush(prefs);
      }
    }
    sqlite.exec("COMMIT");
  } catch (error) {
    try { sqlite.exec("ROLLBACK"); } catch { /* transaction may already have ended */ }
    throw error;
  }
}

/**
 * A messenger had one chat, and was the key of its table. Now it can have more (#753). Each row goes over as it is, so a chat stays
 * connected, on or off, with its yes and its place. A version from before still finds the first chat of each messenger there.
 */
function allowMoreChats(sqlite: DatabaseSync): void {
  const old = () => {
    const columns = sqlite.prepare("SELECT name, pk FROM pragma_table_info('channel_connections')").all();
    return columns.length === 9 && columns.filter(({ pk }) => pk).map(({ name }) => name).join() === "channel";
  };
  if (!old()) return;
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    // Another process on the workspace can have done it in between.
    if (old()) {
      const columns = "channel, id, consent, enabled, since, cursor, url, chat, names";
      sqlite.exec(`ALTER TABLE channel_connections RENAME TO channel_connections_before;
        CREATE TABLE channel_connections ${CHANNEL_CONNECTIONS};
        INSERT INTO channel_connections (${columns}) SELECT ${columns} FROM channel_connections_before ORDER BY rowid;
        DROP TABLE channel_connections_before;`);
    }
    sqlite.exec("COMMIT");
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  }
}

/** Which chat a message was answered in was plain while there was one. Also for rows that a version from before writes later: it answers in the first one. */
function nameTheConnection(db: OneDb): void {
  for (const table of ["channel_messages", "channel_sent"]) {
    addColumn(db, table, "connection", "TEXT NOT NULL DEFAULT ''");
    if (!db.sqlite.prepare(`SELECT 1 FROM ${table} WHERE connection = '' LIMIT 1`).get()) continue;
    db.sqlite.exec(`UPDATE ${table} SET connection = coalesce((SELECT id FROM channel_connections AS chat WHERE chat.channel = ${table}.channel ORDER BY chat.rowid LIMIT 1), '') WHERE connection = ''`);
  }
}
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Date-only values are local calendar days; `new Date()` would read them as UTC. */
export function toMillis(value: string, endOfDay = false): number {
  const day = DATE_ONLY.exec(value);
  if (!day) return Date.parse(value);
  return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]) + (endOfDay ? 1 : 0)).getTime();
}

function percent(part: number, total: number): number {
  return total === 0 ? 0 : Math.round((part / total) * 100);
}

function baseName(name: string): string {
  return name.split(/[\\/]/).pop()?.replace(/[\u0000-\u001f\u007f]/g, "").trim() ?? "";
}

/** Portable on-disk name, kept well under the common 255-byte filename limit. */
function diskName(name: string): string {
  const safe = name.replace(/[<>:"|?*]/g, "_").replace(/[. ]+$/, "");
  const rawExt = extname(safe);
  const ext = Buffer.byteLength(rawExt) <= 16 ? rawExt : "";
  let stem = "";
  for (const char of safe.slice(0, safe.length - ext.length)) {
    if (Buffer.byteLength(stem + char) > 120) break;
    stem += char;
  }
  return (stem || "file") + ext;
}

/** A widget without a limit lists this many. Its total says how many there are. */
const MOST_LISTED = 200;

function buildWhere(filter: ListRecordsFilter, excludeExamples = false): { where: string; params: SQLInputValue[] } {
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];
  if (excludeExamples) clauses.push(`NOT ${EXAMPLE_SQL}`);
  if (filter.type) {
    clauses.push("type = ?");
    params.push(filter.type);
  }
  if (filter.status) {
    clauses.push("status = ?");
    params.push(filter.status);
  }
  if (filter.tag) {
    clauses.push("EXISTS (SELECT 1 FROM json_each(records.tags) WHERE lower(nfc(value)) = lower(nfc(?)))");
    params.push(filter.tag);
  }
  if (filter.bookmarked !== undefined) clauses.push(`${filter.bookmarked ? "" : "NOT "}EXISTS (SELECT 1 FROM bookmarks WHERE record_id = records.id)`);
  if (filter.ids) {
    clauses.push("id IN (SELECT value FROM json_each(?))");
    params.push(JSON.stringify(filter.ids));
  }
  // In this form SQLite takes the index over the type, and does not read the captures. One DB is for tasks, notes and what goes
  // with them; a capture of the screen is a moment, kept in its own place and found by the Timeline and the search (#957).
  if (filter.captures === false || filter.captures !== true && filter.type !== "capture" && filter.ids === undefined) {
    clauses.push("(type < 'capture' OR type > 'capture')");
  }
  const search = filter.search?.trim();
  if (search) {
    const { pattern, where } = holds(search);
    clauses.push(`(${where("title")} OR ${where("body")} OR EXISTS (SELECT 1 FROM json_each(records.tags) WHERE ${where("value")}))`);
    params.push(pattern, pattern, pattern);
  }
  return { where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
}

/** The columns of the fields that are given, as they are stored. */
/** `record` is what was stored when the change was refused, so the user can look at exactly that. */
export class StaleRecordError extends Error {
  constructor(readonly record: OneDbRecord) {
    super("Stale record: it was changed elsewhere since it was opened. Nothing was saved.");
  }
}

function columnsOf(patch: UpdateRecordInput): [string, SQLInputValue][] {
  const columns: [string, SQLInputValue | undefined][] = [
    ["type", patch.type],
    ["title", patch.title],
    ["body", patch.body],
    ["status", patch.status],
    ["priority", patch.priority],
    ["due_at", patch.dueAt],
    ["start_at", patch.startAt],
    ["end_at", patch.endAt],
    ["repeats", patch.repeat && JSON.stringify(patch.repeat)],
    ["tags", patch.tags && JSON.stringify(patch.tags)],
    ["properties", patch.properties && JSON.stringify(patch.properties)],
  ];
  return columns.filter((entry): entry is [string, SQLInputValue] => entry[1] !== undefined);
}

function limitParam(limit: number | undefined): number {
  // SQLite treats a negative LIMIT as unlimited.
  return limit === undefined ? -1 : Math.max(0, Math.floor(limit));
}

function toAttachment(row: Row): AttachmentMeta {
  return {
    id: row.id as string,
    name: row.name as string,
    mimeType: row.mime_type as string,
    sizeBytes: row.size_bytes as number,
    relativePath: row.relative_path as string,
    kind: row.kind as AttachmentMeta["kind"],
    uploadedAt: row.uploaded_at as string,
  };
}

function toDashboard(row: Row): LiveDashboardSpec {
  return {
    id: row.id as string,
    ...(row.drawn_by_solum === 1 && { drawnBySolum: true as const }),
    title: row.title as string,
    description: row.description as string,
    ...(row.prompt !== null && { prompt: row.prompt as string }),
    widgets: JSON.parse(row.widgets as string) as DashboardWidgetSpec[],
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

/** Rows of `records` with what other tables have about them. Also for a copy or a snapshot of the database. */
export function recordsOf(sqlite: DatabaseSync, rows: Row[]): OneDbRecord[] {
  if (rows.length === 0) return [];
  const ids = JSON.stringify(rows.map((row) => row.id));
  const bookmarks = new Map(sqlite
    .prepare("SELECT record_id, created_at FROM bookmarks WHERE record_id IN (SELECT value FROM json_each(?))")
    .all(ids).map((row) => [row.record_id as string, row.created_at as string]));
  const partOf = new Map<string, string[]>();
  // Links that lead to a moment are kept beside record_links (#957); a record shows them the same way.
  const links = sqlite.prepare(`SELECT part_id, whole_id, created_at FROM record_links WHERE part_id IN (SELECT value FROM json_each(?))
    UNION ALL SELECT part_id, whole_id, created_at FROM moment_links WHERE part_id IN (SELECT value FROM json_each(?))
    ORDER BY created_at, whole_id`);
  for (const row of links.all(ids, ids)) partOf.set(row.part_id as string, [...(partOf.get(row.part_id as string) ?? []), row.whole_id as string]);
  const byRecord = new Map<string, AttachmentMeta[]>();
  const attachmentRows = sqlite
    .prepare("SELECT * FROM attachments WHERE record_id IN (SELECT value FROM json_each(?)) ORDER BY rowid")
    .all(ids);
  for (const row of attachmentRows) {
    const key = row.record_id as string;
    byRecord.set(key, [...(byRecord.get(key) ?? []), toAttachment(row)]);
  }
  return rows.map((row) => ({
    id: row.id as string,
    type: row.type as RecordType,
    title: row.title as string,
    body: row.body as string,
    status: row.status as RecordStatus,
    priority: row.priority as OneDbRecord["priority"],
    ...(row.due_at !== null && { dueAt: row.due_at as string }),
    ...(row.start_at !== null && { startAt: row.start_at as string }),
    ...(row.end_at !== null && { endAt: row.end_at as string }),
    // A backup or a snapshot of an earlier version has no such column.
    ...(typeof row.repeats === "string" && { repeat: JSON.parse(row.repeats) as TaskRepeat }),
    ...(bookmarks.has(row.id as string) && { bookmarkedAt: bookmarks.get(row.id as string)! }),
    ...(partOf.has(row.id as string) && { partOf: partOf.get(row.id as string)! }),
    tags: JSON.parse(row.tags as string) as string[],
    properties: JSON.parse(row.properties as string) as Record<string, unknown>,
    provenance: row.provenance as ProvenanceTag,
    attachments: byRecord.get(row.id as string) ?? [],
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  }));
}

export class OneDb {
  readonly workspaceDir: string;
  readonly dbPath: string;
  /** Raw handle for modules that own their tables, such as the scheduler. */
  readonly sqlite: DatabaseSync;
  /** Whether other accounts can read the files. On Windows it is unknown at first, and `lookAtRights` asks. */
  rights: DatabaseRights = "private";
  /** True only for the opener that exclusively created this database. */
  readonly createdDatabase:boolean;
  /** The store of moments: captures of the screen live here, not in `records` (#957). */
  readonly moments: MomentStore;
  private readonly persistent: boolean;
  private transactionDepth = 0;
  /** Why SQLite has taken back the whole transaction in the middle of an inner one. */
  private lostTransaction?: { error: unknown };
  private readonly later: ScrubLater | undefined;
  private closed = false;
  /**
   * While a scrub runs in its own thread, which has the database for itself for up to a few seconds. SQLite holds up the whole thread
   * of who writes then, so everything that can wait awaits this before it writes. It never fails.
   */
  scrubbing: Promise<unknown> | undefined;
  /** What `writing` has under way, and when the last of it ended. */
  private readonly writes = { open: 0, endedAt: 0 };

  constructor(options: OneDbOptions) {
    this.workspaceDir = resolve(options.workspaceDir);
    this.dbPath = options.dbPath ?? join(this.workspaceDir, "solum.db");
    this.persistent = this.dbPath !== ":memory:";
    mkdirSync(this.workspaceDir, { recursive: true, mode: 0o700 });
    if (this.persistent) {
      mkdirSync(dirname(this.dbPath), { recursive: true, mode: 0o700 });
      const file=restrict(this.dbPath);
      this.rights=file.rights;this.createdDatabase=file.created;
    }else this.createdDatabase=true;
    if (this.persistent && options.scrubLater) this.later = new ScrubLater(() => this.finishScrub(), () => (this.writes.open ? 0 : Date.now() - this.writes.endedAt), options.scrubLater);
    this.sqlite = new DatabaseSync(this.dbPath);
    // The timeout comes before the first read, because also that needs a lock that another program may hold while it opens or closes this.
    try { this.sqlite.exec("PRAGMA busy_timeout = 5000"); requireKnownFormat(this.sqlite); } catch (error) { this.sqlite.close(); throw error; }
    this.sqlite.function("nfc", { deterministic: true }, (text) => (typeof text === "string" ? text.normalize("NFC") : text));
    this.sqlite.function("has_word", { deterministic: true }, (words, text) => (wordAt([...(words as string)], (text as string).normalize("NFC")) < 0 ? 0 : 1));
    this.sqlite.exec(
      // secure_delete overwrites the cells of deleted rows, so their text does not wait in free pages for reuse.
      "PRAGMA secure_delete = ON; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;",
    );
    // A database that could not be brought up to date is let go, so that it can be looked at, moved or replaced.
    try {
      migrateLegacySettingsTable(this.sqlite);
      allowMoreChats(this.sqlite);
    } catch (error) { this.sqlite.close(); throw error; }
    this.sqlite.exec(SCHEMA + TRASH_SCHEMA + LINKS_SCHEMA + MOMENTS_MIGRATION_SCHEMA + TIMELINE_SCHEMA + RECORDINGS_SCHEMA + MEETING_COMPLETION_SCHEMA + SCRUB_STATE_SCHEMA + AGENT_HISTORY_SCHEMA + FILE_TEXTS_SCHEMA);
    // Pictures of a moment are attachments with its id here and no record (`record_id` is NULL).
    addColumn(this, "attachments", "moment_id", "TEXT");
    this.sqlite.exec("CREATE INDEX IF NOT EXISTS idx_attachments_moment ON attachments(moment_id)");
    this.moments = new MomentStore(this);
    addColumn(this, "meeting_completion", "failure_reason", "TEXT");
    addColumn(this, "agent_history_records", "project", "TEXT NOT NULL DEFAULT ''");
    addColumn(this, "meeting_completion", "speech_language", "TEXT");
    addColumn(this, "dashboards", "drawn_by_solum", "INTEGER");
    // Only a widget of the user's own has both, see widgets/store.ts.
    addColumn(this, "dashboards", "version", "INTEGER");
    addColumn(this, "dashboards", "size", "TEXT");
    // What the import wrote, to tell later what the user has changed. And for a deleted record, where it came from.
    addColumn(this, "imported_notes", "written", "TEXT");
    addColumn(this, "trash", "imported", "TEXT");
    addColumn(this, "record_changes", "receipt", "TEXT");
    this.addRepeats();
    // A row written before the pending flag existed only stayed behind while a scrub was needed.
    addColumn(this, "scrub_state", "pending", "INTEGER NOT NULL DEFAULT 1");
    nameTheConnection(this);
    if (formatOf(this.sqlite) < DATA_FORMAT) {
      this.sqlite.exec(`PRAGMA user_version = ${DATA_FORMAT}`);
      // Into the file itself, because the app reads it there while no solumd runs (`app_update.rs`).
      this.sqlite.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
    }
    // Captures of an earlier version move once into their own store (#957), in parts that pick up where a stop left them.
    // What they were stays in `moments_migration_backup`.
    migrateCapturesToMoments(this);
    // Nothing may put a capture of the screen into One DB again; a capture is a moment, in its own store (#957).
    this.sqlite.exec(`
      CREATE TRIGGER IF NOT EXISTS records_no_capture_insert BEFORE INSERT ON records WHEN NEW.type = 'capture'
        BEGIN SELECT RAISE(ABORT, 'A capture is a moment, not a record.'); END;
      CREATE TRIGGER IF NOT EXISTS records_no_capture_update BEFORE UPDATE OF type ON records WHEN NEW.type = 'capture'
        BEGIN SELECT RAISE(ABORT, 'A capture is a moment, not a record.'); END;
    `);
    // A scrub that could not finish last time (the database was busy, or the process stopped) is tried again now.
    if (this.hasPendingScrub) {
      try {
        this.flushScrub();
      } catch (error) {
        console.error(`Deleted data could not be scrubbed from the database yet: ${(error as Error).message}`);
      }
    }
    // Keep the workspace id beside the database too, so a damaged database can still prove which backups are its own (#240).
    if (this.dbPath !== ":memory:") {
      try {
        const id = this.getSetting("workspace.id");
        if (typeof id === "string" && id) pinWorkspaceIdentity(this.workspaceDir, id);
      } catch { /* A damaged database cannot be read here; recovery reads the pin instead. */ }
    }
  }

  /** Tasks that a list outside repeats say so only once the list was read again, so its mark is forgotten when the column is new. */
  private addRepeats(): void {
    const has = (table: string, column: string) => this.sqlite.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column);
    if (has("records", "repeats")) return;
    addColumn(this, "records", "repeats", "TEXT");
    if (has("calendar_task_lists", "mark")) this.sqlite.exec("UPDATE calendar_task_lists SET mark = NULL");
  }

  close(): void {
    this.closed = true;
    this.later?.stop();
    this.sqlite.close();
  }

  /** Whether deleted rows may still be in the database file, its WAL or the search index. */
  get hasPendingScrub(): boolean {
    return this.scrubGeneration() !== null;
  }

  /**
   * Marks that a scrub is needed. Call it inside the same transaction as the delete: the mark commits and rolls back
   * with it, so a crash right after the delete cannot lose it. Every mark raises the generation, which is kept after a
   * scrub, so a generation number is never used twice.
   */
  markScrubNeeded(): void {
    if (!this.persistent) return;
    this.sqlite.prepare(`INSERT INTO scrub_state (id, generation, pending, marked_at) VALUES (1, 1, 1, ?)
      ON CONFLICT(id) DO UPDATE SET generation = generation + 1, pending = 1, marked_at = excluded.marked_at`).run(new Date().toISOString());
  }

  /** The generation of the pending scrub, or null when no scrub is pending. */
  private scrubGeneration(): number | null {
    if (!this.persistent) return null;
    const row = this.sqlite.prepare("SELECT generation FROM scrub_state WHERE id = 1 AND pending = 1").get() as { generation?: number } | undefined;
    return typeof row?.generation === "number" ? row.generation : null;
  }

  private inTransaction(): boolean {
    return this.transactionDepth > 0 || (this.sqlite as { isTransaction?: boolean }).isTransaction === true;
  }

  /** Runs the scrub if one is marked, or has it run soon (`scrubLater`). Returns at once when nothing was deleted for good. */
  flushScrub(): ScrubResult {
    if (this.scrubGeneration() === null) return { scrubbed: true };
    if (this.inTransaction()) return { scrubbed: false, deferred: "transaction" };
    if (!this.later) return this.scrubNow();
    this.cutLog();
    this.later.ask();
    return { scrubbed: false, deferred: "later" };
  }

  /** Runs what may write, after a scrub that has the database now. The next one waits until this is over, for a while. */
  async writing<T>(run: () => Promise<T>): Promise<T> {
    this.writes.open++;
    try {
      await this.scrubbing;
      return await run();
    } finally {
      this.writes.open--;
      this.writes.endedAt = Date.now();
    }
  }

  /** Runs a marked scrub now, and waits for it. With `scrubLater` everything else goes on meanwhile. */
  async finishScrub(): Promise<ScrubResult> {
    if (!this.later) return this.flushScrub();
    while (this.scrubbing) await this.scrubbing;
    const generation = this.closed ? null : this.scrubGeneration();
    if (generation === null) return { scrubbed: true };
    if (this.inTransaction()) return { scrubbed: false, deferred: "transaction" };
    this.later.stop();
    // Who writes all the same waits until it is over, as with a scrub in this thread, instead of failing after a few seconds.
    const timeout = this.setTimeout(60_000);
    const running = scrubInThread(this.sqlite, this.dbPath).finally(() => {
      this.scrubbing = undefined;
      if (!this.closed) this.setTimeout(timeout);
    });
    this.scrubbing = running.catch(() => {});
    let result = await running;
    // The database was closed meanwhile. The mark stays, and the next start does it again.
    if (this.closed) return { scrubbed: false, deferred: "busy" };
    if (result.scrubbed) result = this.clearMark(generation, result);
    this.later.ended(result);
    return result;
  }

  /** Returns what it was. */
  private setTimeout(ms: number): number {
    const { timeout } = this.sqlite.prepare("PRAGMA busy_timeout").get() as { timeout: number };
    this.sqlite.exec(`PRAGMA busy_timeout = ${ms}`);
    return timeout;
  }

  /**
   * Copies the pages in which the deleted text is overwritten into the database and empties the log, which has it as it was. This
   * takes milliseconds, so it does not wait for the scrub. When somebody else has the database, the scrub does this too.
   */
  private cutLog(): void {
    if (this.scrubbing) return;
    const timeout = this.setTimeout(0);
    try {
      this.sqlite.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    } catch (error) {
      if (!isBusyError(error)) throw error;
    } finally {
      this.setTimeout(timeout);
    }
  }

  /**
   * Overwrites deleted content in the database, its WAL and the search index. Never runs inside a transaction: the mark
   * stays and the next flush (or the next start) does it then. A busy database also stays marked; it is not an error.
   * Only the generation read before the scrub is marked as not pending, and only while it is still the pending one: a
   * deletion marked meanwhile (a newer generation) stays pending. The generation itself is kept, never reset.
   */
  scrubNow(): ScrubResult {
    if (!this.persistent) return { scrubbed: true };
    if (this.inTransaction()) return { scrubbed: false, deferred: "transaction" };
    const generation = this.scrubGeneration();
    if (generation === null) return { scrubbed: true };
    const result = this.runScrub();
    return result.scrubbed ? this.clearMark(generation, result) : result;
  }

  private clearMark(generation: number, result: ScrubResult): ScrubResult {
    let cleared: number;
    try {
      cleared = Number(this.sqlite.prepare("UPDATE scrub_state SET pending = 0 WHERE id = 1 AND generation = ? AND pending = 1").run(generation).changes);
    } catch (error) {
      // Another connection took the write lock between the finished scrub and this clear. The scrub is done, the mark
      // stays pending and is retried later; this is a deferral, not an error for the caller after its delete committed.
      if (isBusyError(error)) return { scrubbed: false, deferred: "busy" };
      throw error;
    }
    if (cleared === 0) return { ...result, deferred: "newer" };
    return result;
  }

  /** The VACUUM, the WAL checkpoint and the cleaning of the search index. Kept apart so a test can place a concurrent mark inside a scrub. */
  private runScrub(): ScrubResult {
    return scrubDatabase(this.sqlite);
  }

  // Records

  createRecord(input: CreateRecordInput): OneDbRecord {
    // A capture of the screen is a moment (#957). Callers that still ask OneDb for a capture record get that moment back,
    // kept in `moments`, never as a row of `records` (a trigger refuses that too).
    if (input.type === "capture") {
      const properties = { ...(input.properties ?? {}) };
      delete (properties as Record<string, unknown>)["tags"];
      const moment = this.moments.create({
        ...(input.id !== undefined && { id: input.id }),
        title: input.title, body: input.body ?? "", at: input.startAt ?? new Date().toISOString(),
        ...(input.endAt !== undefined && { endAt: input.endAt }),
        provenance: input.provenance, properties,
      });
      // One that somebody had already marked as work becomes a note of that status, with a link to its moment (#957).
      if (input.status && input.status !== "inbox" && input.status !== "archived") {
        this.promoteMoment(moment.id, { status: input.status, ...(input.priority !== undefined && { priority: input.priority }), ...(input.tags !== undefined && { tags: input.tags }) });
      }
      return moment;
    }
    const now = new Date().toISOString();
    const id = input.id ?? randomUUID();
    this.sqlite
      .prepare(
        `INSERT INTO records (id, type, title, body, status, priority, due_at, start_at, end_at,
           repeats, tags, properties, provenance, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.type,
        input.title,
        input.body ?? "",
        input.status ?? "inbox",
        input.priority ?? "medium",
        input.dueAt ?? null,
        input.startAt ?? null,
        input.endAt ?? null,
        input.repeat && input.type === "task" ? JSON.stringify(repeatFor(id, input.dueAt, input.repeat)) : null,
        JSON.stringify(input.tags ?? []),
        JSON.stringify(input.properties ?? {}),
        input.provenance,
        now,
        now,
      );
    return this.getRecord(id)!;
  }

  getRecord(id: string): OneDbRecord | null {
    const row = this.sqlite.prepare("SELECT * FROM records WHERE id = ?").get(id);
    if (row) return this.hydrate([row])[0]!;
    // A moment is found by its id too: an old link, a source in a chat or a hit of a search names it the same way.
    return this.moments.get(id);
  }

  /** The moments that a record filter asks for, when it asks for captures. */
  private momentsOf(filter: ListRecordsFilter): OneDbRecord[] {
    if (filter.tag !== undefined || (filter.status !== undefined && filter.status !== "inbox")) return [];
    return this.moments.list({
      ...(filter.ids !== undefined && { ids: filter.ids }),
      ...(filter.search !== undefined && { search: filter.search }),
      ...(filter.bookmarked !== undefined && { bookmarked: filter.bookmarked }),
      ...(filter.limit !== undefined && { limit: filter.limit }),
    });
  }

  private countMomentsOf(filter: ListRecordsFilter): number {
    if (filter.tag !== undefined || (filter.status !== undefined && filter.status !== "inbox")) return 0;
    return this.moments.count({
      ...(filter.ids !== undefined && { ids: filter.ids }),
      ...(filter.search !== undefined && { search: filter.search }),
      ...(filter.bookmarked !== undefined && { bookmarked: filter.bookmarked }),
    });
  }

  /** Most recently updated first; unlimited unless `limit` is set. */
  listRecords(filter: ListRecordsFilter = {}): OneDbRecord[] {
    // One DB reads no capture of the screen; asked for by its type ("capture"), or with captures: true, they come from their own store.
    if (filter.type === "capture") return this.momentsOf(filter);
    const { where, params } = buildWhere({ ...filter, captures: false });
    const rows = this.sqlite
      .prepare(`SELECT * FROM records ${where} ORDER BY updated_at DESC, rowid DESC LIMIT ?`)
      .all(...params, limitParam(filter.limit));
    const records = this.hydrate(rows);
    const withMoments = filter.captures === true || filter.ids !== undefined;
    if (!withMoments) return records;
    const moments = this.momentsOf(filter);
    if (!moments.length) return records;
    const merged = [...records, ...moments].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
    return filter.limit === undefined ? merged : merged.slice(0, Math.max(0, Math.floor(filter.limit)));
  }

  countRecords(filter: ListRecordsFilter = {}): number {
    if (filter.type === "capture") return this.countMomentsOf(filter);
    const { where, params } = buildWhere({ ...filter, captures: false });
    const records = this.sqlite.prepare(`SELECT COUNT(*) AS n FROM records ${where}`).get(...params)!.n as number;
    if (filter.captures === true || filter.ids !== undefined) return records + this.countMomentsOf(filter);
    return records;
  }

  /**
   * What the app holds all the time: every record, but of the captures only the newest ones and those that somebody has done something
   * with. The screen is captured every few seconds, and all of them would be read and sent with each refresh.
   */
  recordsAtHand(newest = 300): { records: OneDbRecord[]; captures: { total: number; listed: number } } {
    // Every record of One DB, and of the moments only the newest, those with a star and those a task or note leads to.
    // The screen is captured every few seconds, and all of them would be read and sent with each refresh (#957).
    const records = this.hydrate(this.sqlite.prepare("SELECT * FROM records ORDER BY updated_at DESC, rowid DESC").all());
    const byId = new Map<string, OneDbRecord>();
    for (const moment of [...this.moments.newest(newest), ...this.moments.special()]) byId.set(moment.id, moment);
    const moments = [...byId.values()];
    const all = [...records, ...moments].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
    return { records: all, captures: { total: this.moments.count(), listed: moments.length } };
  }

  /**
   * Changes a record only when these fields still are what the caller has seen. Otherwise it fails, and nothing is written.
   * `seen` has every field of the patch, and can have more. A field without it could be overwritten unseen, so that fails too.
   * For a form that was open while something else could change the record.
   */
  updateRecordIf(id: string, seen: UpdateRecordInput, patch: UpdateRecordInput, actor: string, scope?: RepeatScope): OneDbRecord | null {
    return this.transaction(() => {
      const row = this.sqlite.prepare("SELECT * FROM records WHERE id = ?").get(id);
      if (!row) return null;
      const was = new Map(columnsOf(seen));
      if (columnsOf(patch).some(([name]) => !was.has(name))) throw new Error("seen must hold what each changed field was.");
      const record = this.getRecord(id)!;
      // What Solum keeps for itself is not what the person has seen or can change, so it is not compared either.
      const changed = ([name, value]: [string, SQLInputValue]) => name !== "properties" || !ownPropertiesOf(record).length
        ? row[name] !== value
        : JSON.stringify(withoutOwnProperties(record, JSON.parse(value as string) as Record<string, unknown>)) !== JSON.stringify(withoutOwnProperties(record, record.properties));
      if ([...was].some(changed)) throw new StaleRecordError(record);
      this.editRecord(id, patch, actor, scope);
      return this.getRecord(id);
    });
  }

  private write(id: string, set: [string, SQLInputValue][], actor: string): void {
    // A seeded example that somebody changes is theirs from now on, not an example anymore.
    const all = new Map<string, SQLInputValue>(set);
    const stored = all.has("properties") ? all.get("properties") : (this.sqlite.prepare("SELECT properties FROM records WHERE id = ?").get(id) as { properties?: string } | undefined)?.properties;
    if (typeof stored === "string") {
      const properties = JSON.parse(stored) as Record<string, unknown>;
      if (properties.demo === true) {
        delete properties.demo;
        all.set("properties", JSON.stringify(properties));
      }
    }
    const columns: [string, SQLInputValue][] = [...all, ["updated_at", new Date().toISOString()]];
    const run = () => {
      const before = this.sqlite.prepare("SELECT status, repeats FROM records WHERE id = ?").get(id) as { status: string; repeats: string | null } | undefined;
      this.sqlite.prepare(`UPDATE records SET ${columns.map(([name]) => `${name} = ?`).join(", ")} WHERE id = ?`).run(...columns.map(([, value]) => value), id);
      if (before && set.some(([name]) => name === "status")) followRepeat(this, id, before, actor);
    };
    if (this.inTransaction()) run(); else this.transaction(run);
  }

  /**
   * What a patch says about the series of a task that repeats, and the columns with it. A change from outside Solum's own upkeep
   * keeps Solum's own keys as they were stored (`own` keeps them as the patch has them, for that upkeep).
   */
  private setOf(id: string, patch: UpdateRecordInput, scope?: RepeatScope, own = false): [string, SQLInputValue][] {
    const record = patch.repeat !== undefined || scope || patch.type !== undefined || patch.properties !== undefined ? this.getRecord(id) : null;
    const next = record ? repeatPatch(record, patch, scope) : patch;
    return columnsOf(record && !own && next.properties !== undefined ? { ...next, properties: keepOwnProperties(record, next.properties) } : next);
  }

  /**
   * With an `actor`, the history of the record keeps what it was like before. Solum's own upkeep, such as an import that goes on,
   * names none. What Solum keeps for itself (`OWN_PROPERTIES`) stays as it was stored: a form, a phone or an older app can neither
   * change nor remove it. Only `updateOwnRecord` changes it.
   */
  /**
   * A capture that somebody gives the status of work becomes an ordinary note of that status, with a link to its moment
   * (#957). A moment itself has no status.
   */
  private promoteMoment(id: string, patch: UpdateRecordInput): void {
    const status = patch.status;
    if (!status || status === "inbox" || status === "archived") return;
    const moment = this.moments.get(id);
    if (!moment) return;
    this.transaction(() => {
      const noteId = `moment-note-${id}`;
      if (!this.sqlite.prepare("SELECT 1 FROM records WHERE id = ?").get(noteId)) {
        this.createRecord({
          id: noteId, type: "note", title: moment.title, body: moment.body, status,
          ...(patch.priority !== undefined && { priority: patch.priority }), provenance: moment.provenance,
          tags: patch.tags ?? [], properties: { ...moment.properties, fromMoment: id, ...(moment.startAt ? { momentAt: moment.startAt } : {}) },
        });
      } else {
        this.sqlite.prepare("UPDATE records SET status = ?, updated_at = ? WHERE id = ?").run(status, new Date().toISOString(), noteId);
      }
      this.sqlite.prepare("INSERT OR IGNORE INTO moment_links (part_id, whole_id, created_at) VALUES (?, ?, ?)").run(noteId, id, new Date().toISOString());
    });
  }

  /**
   * A moment that becomes something else than a capture of the screen, such as a meeting that an earlier import kept
   * as one, becomes the record that it is (#957). Its pictures go with it.
   */
  private convertMoment(id: string, type: RecordType, patch: UpdateRecordInput): OneDbRecord | null {
    return this.transaction(() => {
      const row = this.moments.raw(id);
      if (!row) return null;
      const properties = patch.properties ?? (JSON.parse(row.properties as string) as Record<string, unknown>);
      const title = patch.title ?? (row.title as string), body = patch.body ?? (row.body as string);
      const startAt = patch.startAt === null ? null : patch.startAt ?? (row.at as string);
      const endAt = patch.endAt === null ? null : patch.endAt ?? (row.end_at as string | null);
      this.sqlite.prepare(
        `INSERT INTO records (id, type, title, body, status, priority, due_at, start_at, end_at, repeats, tags, properties, provenance, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'inbox', 'medium', NULL, ?, ?, NULL, '[]', ?, ?, ?, ?)`,
      ).run(id, type, title, body, startAt, endAt, JSON.stringify(properties), row.provenance as string, row.created_at as string, new Date().toISOString());
      this.sqlite.prepare("UPDATE attachments SET record_id = ?, moment_id = NULL WHERE moment_id = ?").run(id, id);
      this.sqlite.prepare("DELETE FROM moment_links WHERE part_id = ? OR whole_id = ?").run(id, id);
      if (this.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'saved_moment_hits'").get()) {
        this.sqlite.prepare("DELETE FROM saved_moment_hits WHERE moment_id = ?").run(id);
      }
      this.sqlite.prepare("DELETE FROM moments WHERE id = ?").run(id);
      return this.getRecord(id);
    });
  }

  updateRecord(id: string, patch: UpdateRecordInput, actor?: string, scope?: RepeatScope): OneDbRecord | null {
    // A moment has no status, priority, due date or tags (#957); only its own fields can change, and a status of work makes a note of it.
    if (this.moments.has(id)) {
      if (patch.type !== undefined && patch.type !== "capture") return this.convertMoment(id, patch.type, patch);
      this.promoteMoment(id, patch);
      return this.moments.update(id, {
        ...(patch.title !== undefined && { title: patch.title }),
        ...(patch.body !== undefined && { body: patch.body }),
        ...(patch.startAt !== undefined && { at: patch.startAt }),
        ...(patch.endAt !== undefined && { endAt: patch.endAt }),
        ...(patch.properties !== undefined && { properties: patch.properties }),
      });
    }
    if (actor === undefined) this.write(id, this.setOf(id, patch, scope), "solum");
    else this.transaction(() => this.editRecord(id, patch, actor, scope));
    return this.getRecord(id);
  }

  /**
   * Solum's own upkeep, which may also set or remove the keys that it keeps for finding the record again or for knowing where it
   * came from. Nothing that a save from outside Solum can do.
   */
  updateOwnRecord(id: string, patch: UpdateRecordInput, actor?: string, scope?: RepeatScope): OneDbRecord | null {
    if (this.moments.has(id)) {
      if (patch.type !== undefined && patch.type !== "capture") return this.convertMoment(id, patch.type, patch);
      this.promoteMoment(id, patch);
      return this.moments.update(id, {
        ...(patch.title !== undefined && { title: patch.title }),
        ...(patch.body !== undefined && { body: patch.body }),
        ...(patch.startAt !== undefined && { at: patch.startAt }),
        ...(patch.endAt !== undefined && { endAt: patch.endAt }),
        ...(patch.properties !== undefined && { properties: patch.properties }),
      }, true);
    }
    if (actor === undefined) this.write(id, this.setOf(id, patch, scope, true), "solum");
    else this.transaction(() => this.editRecord(id, patch, actor, scope, true));
    return this.getRecord(id);
  }

  /** The same for a caller that holds the transaction. */
  editRecord(id: string, patch: UpdateRecordInput, actor: string, scope?: RepeatScope, own = false): void {
    const set = this.setOf(id, patch, scope, own);
    noteEdit(this.sqlite, id, actor, set);
    this.write(id, set, actor);
  }

  /** The same for Solum's own upkeep, which may also change the keys that it keeps for itself. */
  editOwnRecord(id: string, patch: UpdateRecordInput, actor: string, scope?: RepeatScope): void {
    this.editRecord(id, patch, actor, scope, true);
  }

  /** A bookmark keeps a capture from being removed when it gets old. Returns null when there is no such record. */
  setBookmark(id: string, bookmarked: boolean, actor = "solum"): OneDbRecord | null {
    // The star of a moment stays at its moment (`moments.bookmarked_at`), not in `bookmarks`, which names records.
    if (this.moments.has(id)) return this.moments.star(id, bookmarked);
    this.transaction(() => {
      const { changes } = bookmarked
        ? this.sqlite.prepare("INSERT OR IGNORE INTO bookmarks SELECT id, ? FROM records WHERE id = ?").run(new Date().toISOString(), id)
        : this.sqlite.prepare("DELETE FROM bookmarks WHERE record_id = ?").run(id);
      if (changes) noteBookmark(this.sqlite, id, actor, bookmarked);
    });
    return this.getRecord(id);
  }

  /** Removes the files of deleted attachments, also those that an earlier try could not remove. Returns how many are left. */
  removeDeletedFiles(options: { scrub?: boolean } = {}): number {
    const done = this.sqlite.prepare("DELETE FROM deleted_files WHERE relative_path = ?");
    let left = 0;
    const removed: string[] = [];
    for (const { relative_path: path } of this.sqlite.prepare("SELECT relative_path FROM deleted_files").all() as { relative_path: string }[]) {
      try {
        rmSync(join(this.workspaceDir, path), { force: true });
        removed.push(path);
      } catch (error) {
        left++;
        console.error(`The file ${path} of a deleted record could not be removed yet: ${(error as Error).message}`);
      }
    }
    if (removed.length > 0) {
      // The rows and the mark commit together, so a crash after this cannot keep the path in the database without a scrub.
      const finish = () => {
        for (const path of removed) done.run(path);
        this.markScrubNeeded();
      };
      if (this.inTransaction()) finish();
      else this.transaction(finish);
      if (options.scrub !== false) this.flushScrub();
    }
    return left;
  }

  /**
   * For good, with its attachments and their files. `RecordTrash.put` is what a user's delete does. The scrub is only
   * marked here, not run: this is called in loops and inside transactions. The next flush (a purge, a cleanup, the next
   * start) scrubs the marked generation.
   */
  deleteRecord(id: string): boolean {
    if (this.moments.has(id)) {
      const deleted = this.moments.remove(id);
      if (deleted) this.removeDeletedFiles({ scrub: false });
      return deleted;
    }
    const remove = () => {
      const changed = this.sqlite.prepare("DELETE FROM records WHERE id = ?").run(id).changes > 0;
      if (changed) this.markScrubNeeded();
      return changed;
    };
    // A caller inside its own transaction (such as a recording whose sound never came) keeps that transaction.
    const deleted = this.inTransaction() ? remove() : this.transaction(remove);
    if (deleted) this.removeDeletedFiles({ scrub: false });
    return deleted;
  }

  // Attachments

  addAttachment(input: AddAttachmentInput): AttachmentMeta {
    if (input.recordId !== undefined && !this.getRecord(input.recordId)) {
      throw new Error(`Record not found: ${input.recordId}`);
    }
    const meta = this.storeFile(input);
    try {
      this.transaction(() => this.listFile(meta, input.recordId));
    } catch (error) {
      this.dropFile(meta);
      throw error;
    }
    return meta;
  }

  /** Puts a file into the workspace. `listFile` has to follow before anything else happens, or it is removed with the deleted files. */
  storeFile(input: Omit<AddAttachmentInput, "recordId">): AttachmentMeta {
    const id = randomUUID(), { bytes } = input;
    const name = baseName(input.name) || "file";
    const mimeType = input.mimeType || "application/octet-stream";
    const meta: AttachmentMeta = {
      id,
      name,
      mimeType,
      sizeBytes: bytes instanceof Uint8Array ? bytes.byteLength : statSync(bytes.from).size,
      // Forward slashes keep stored paths portable across platforms.
      relativePath: `${UPLOADS_DIR}/${id}-${diskName(name)}`,
      kind: input.kind ?? (mimeType.startsWith("image/") ? "image" : "file"),
      uploadedAt: new Date().toISOString(),
    };

    const absolutePath = join(this.workspaceDir, meta.relativePath);
    mkdirSync(dirname(absolutePath), { recursive: true });
    // Until it is listed, it counts as one to be removed. So nothing stays when Solum stops in between.
    this.sqlite.prepare("INSERT OR IGNORE INTO deleted_files VALUES (?)").run(meta.relativePath);
    try {
      if (bytes instanceof Uint8Array) writeFileSync(absolutePath, bytes, { flag: "wx", mode: 0o600 });
      else replaceFileSync(bytes.from, absolutePath);
    } catch (error) {
      this.dropFile(meta);
      throw error;
    }
    return meta;
  }

  /** For a file that did not get listed. */
  dropFile({ relativePath }: Pick<AttachmentMeta, "relativePath">): void {
    rmSync(join(this.workspaceDir, relativePath), { force: true });
    this.sqlite.prepare("DELETE FROM deleted_files WHERE relative_path = ?").run(relativePath);
  }

  /** Makes a stored file an attachment. The caller holds the transaction. */
  listFile({ id, name, mimeType, sizeBytes, relativePath, kind, uploadedAt }: AttachmentMeta, recordId?: string): void {
    // A picture of a moment belongs to the moment (`moment_id`), and is no attachment of a record.
    const moment = recordId !== undefined && this.moments.has(recordId);
    this.sqlite
      .prepare(
        `INSERT INTO attachments (id, record_id, moment_id, name, mime_type, size_bytes, relative_path, kind, uploaded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, moment ? null : recordId ?? null, moment ? recordId : null, name, mimeType, sizeBytes, relativePath, kind, uploadedAt);
    this.sqlite.prepare("DELETE FROM deleted_files WHERE relative_path = ?").run(relativePath);
    if (recordId !== undefined) {
      if (moment) this.sqlite.prepare("UPDATE moments SET updated_at = ? WHERE id = ?").run(uploadedAt, recordId);
      else this.sqlite.prepare("UPDATE records SET updated_at = ? WHERE id = ?").run(uploadedAt, recordId);
    }
  }

  getAttachment(id: string): AttachmentMeta | undefined {
    const row = this.sqlite.prepare("SELECT * FROM attachments WHERE id = ?").get(id);
    return row && toAttachment(row);
  }

  listAttachments(recordId?: string): AttachmentMeta[] {
    const rows =
      recordId === undefined
        ? this.sqlite.prepare("SELECT * FROM attachments ORDER BY rowid").all()
        : this.sqlite.prepare("SELECT * FROM attachments WHERE record_id = ? OR moment_id = ? ORDER BY rowid").all(recordId, recordId);
    return rows.map(toAttachment);
  }

  // Dashboards

  createDashboard(input: CreateDashboardInput): LiveDashboardSpec {
    const now = new Date().toISOString();
    const id = input.id ?? randomUUID();
    this.sqlite
      .prepare(
        `INSERT INTO dashboards (id, title, description, prompt, widgets, created_at, updated_at, drawn_by_solum)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.title, input.description ?? "", input.prompt ?? null, JSON.stringify(input.widgets), now, now, input.drawnBySolum ? 1 : 0);
    return this.getDashboard(id)!;
  }

  /** Without the widgets of the user's own, which are `MadeWidgets`. */
  listDashboards(): LiveDashboardSpec[] {
    return this.sqlite
      .prepare("SELECT * FROM dashboards WHERE version IS NULL ORDER BY updated_at DESC, rowid DESC")
      .all()
      .map(toDashboard);
  }

  getDashboard(id: string): LiveDashboardSpec | null {
    const row = this.sqlite.prepare("SELECT * FROM dashboards WHERE id = ? AND version IS NULL").get(id);
    return row ? toDashboard(row) : null;
  }

  /** Computes widget values from current records. Returns null for an unknown dashboard. */
  evaluateDashboard(id: string, now: Date = new Date()): EvaluatedDashboard | null {
    const dashboard = this.getDashboard(id);
    if (!dashboard) return null;
    return {
      dashboard,
      widgets: dashboard.widgets.map((widget) => this.evaluateWidget(widget, now)),
      evaluatedAt: now.toISOString(),
    };
  }

  // Security audit

  /** Accepts a gate decision as is, so it can back assertExecutionAllowed's onAudit. */
  recordAudit(input: AuditInput): SecurityAuditEntry {
    const entry: SecurityAuditEntry = { ...input, id: randomUUID() };
    this.sqlite
      .prepare(
        `INSERT INTO security_audit (id, allowed, reason, provenance, action, target, actor, summary, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.allowed ? 1 : 0,
        entry.reason,
        entry.provenance,
        entry.action,
        entry.target,
        entry.actor ?? null,
        entry.summary ?? null,
        entry.checkedAt,
      );
    return entry;
  }

  /** Newest first. */
  listAudit(options: { limit?: number; allowed?: boolean } = {}): SecurityAuditEntry[] {
    const where = options.allowed === undefined ? "" : `WHERE allowed = ${options.allowed ? 1 : 0}`;
    return this.sqlite
      .prepare(`SELECT * FROM security_audit ${where} ORDER BY rowid DESC LIMIT ?`)
      .all(limitParam(options.limit))
      .map((row) => ({
        id: row.id as string,
        allowed: row.allowed === 1,
        reason: row.reason as string,
        provenance: row.provenance as ProvenanceTag,
        action: row.action as ProtectedActionType,
        target: row.target as string,
        ...(row.actor !== null && { actor: row.actor as string }),
        ...(row.summary !== null && { summary: row.summary as string }),
        checkedAt: row.checked_at as string,
      }));
  }

  // Settings

  getSetting<T = unknown>(key: string): T | null {
    const row = this.sqlite.prepare("SELECT value FROM settings WHERE key = ?").get(key);
    return row ? (JSON.parse(row.value as string) as T) : null;
  }

  setSetting(key: string, value: unknown): void {
    this.sqlite
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value ?? null), new Date().toISOString());
    // A damaged database cannot be read for this setting later. Keep the folder path beside the workspace as well (#240).
    if (key === "advanced.backupDir" && this.dbPath !== ":memory:") {
      rememberBackupFolder(this.workspaceDir, typeof value === "string" ? value : "");
    }
    if (key === "workspace.id" && this.dbPath !== ":memory:" && typeof value === "string" && value) {
      pinWorkspaceIdentity(this.workspaceDir, value);
    }
  }

  // Demo data

  /** Returns true when sample data was inserted. */
  seedDemoDataIfEmpty(now: Date = new Date()): boolean {
    const at = (dayOffset: number, hour: number, minute = 0) =>
      new Date(now.getFullYear(), now.getMonth(), now.getDate() + dayOffset, hour, minute).toISOString();
    const monday = -((now.getDay() + 6) % 7);

    const samples: Omit<CreateRecordInput, "provenance">[] = [
      {
        type: "project",
        title: "Website refresh",
        body: "Simplify the navigation, rewrite the landing page and publish the new docs section.",
        status: "in_progress",
        priority: "high",
        dueAt: at(21, 17),
        tags: ["website"],
      },
      {
        type: "project",
        title: "Quarterly planning",
        body: "Agree on three goals for next quarter and the metric behind each one.",
        status: "todo",
        dueAt: at(14, 17),
        tags: ["planning"],
      },
      {
        type: "task",
        title: "Draft the landing page copy",
        body: "One headline, three benefits and a single call to action.",
        status: "in_progress",
        priority: "high",
        dueAt: at(1, 17),
        tags: ["website", "writing"],
      },
      {
        type: "task",
        title: "Review navigation prototype",
        body: "Check keyboard access and the mobile menu.",
        status: "todo",
        dueAt: at(3, 12),
        tags: ["website", "design"],
      },
      {
        type: "task",
        title: "Collect goal proposals from the team",
        status: "todo",
        dueAt: at(5, 17),
        tags: ["planning"],
      },
      {
        type: "task",
        title: "Set up automatic backups",
        body: "Back up the workspace folder daily and test one restore.",
        status: "inbox",
        priority: "low",
        tags: ["setup"],
      },
      {
        type: "task",
        title: "Audit existing pages",
        body: "Listed which pages to keep, merge or remove.",
        status: "done",
        dueAt: at(-2, 17),
        tags: ["website"],
      },
      {
        type: "event",
        title: "Weekly kickoff",
        body: "Priorities, blockers and owners for the week.",
        status: "todo",
        startAt: at(monday, 9, 30),
        endAt: at(monday, 10),
        tags: ["planning"],
      },
      {
        type: "event",
        title: "Design review",
        body: "Walk through the navigation prototype.",
        status: "todo",
        startAt: at(monday + 2, 14),
        endAt: at(monday + 2, 15),
        tags: ["website", "design"],
      },
      {
        type: "event",
        title: "Focus block: writing",
        status: "todo",
        startAt: at(monday + 3, 9),
        endAt: at(monday + 3, 11),
        tags: ["writing"],
      },
      {
        type: "event",
        title: "Week in review",
        body: "What shipped, what slipped and what changes next week.",
        status: "todo",
        startAt: at(monday + 4, 16),
        endAt: at(monday + 4, 16, 30),
        tags: ["planning"],
      },
      {
        type: "note",
        title: "Welcome to Solum",
        body: "Tasks, events, notes and projects share one local database. Switch between Table, Calendar, Board and Dashboard to see the same records in different ways.",
        tags: ["getting-started"],
      },
      {
        type: "note",
        title: "Landing page ideas",
        body: "- Lead with the problem, not the feature list\n- Show one real screenshot\n- Keep setup under two minutes",
        tags: ["website", "writing"],
      },
    ];

    return this.transaction(() => {
      // Another process could create a record between first open and seeding.
      // Check under the same write lock that inserts the samples.
      if (this.sqlite.prepare("SELECT 1 FROM records LIMIT 1").get()) return false;
      for (const sample of samples) {
        // Sample text was not written by the user, so it is not tagged as trusted.
        this.createRecord({ ...sample, provenance: "tool_output", properties: { demo: true } });
      }
      if (this.listDashboards().length === 0) {
        this.createDashboard({
          id: EXAMPLE_DASHBOARD_ID,
          title: SAMPLE_DASHBOARD.title,
          description: SAMPLE_DASHBOARD.description,
          prompt: SAMPLE_DASHBOARD.prompt,
          widgets: [
            { id: "tasks-total", kind: "kpi", title: "Tasks", query: { type: "task" }, metric: "count" },
            { id: "tasks-overdue", kind: "kpi", title: "Overdue", query: { type: "task" }, metric: "overdue" },
            { id: "tasks-completed", kind: "kpi", title: "Completed", query: { type: "task" }, metric: "completed_pct" },
            { id: "tasks-by-status", kind: "status_bar", title: "Tasks by status", query: { type: "task" } },
            {
              id: "active-projects",
              kind: "record_list",
              title: "Active projects",
              query: { type: "project", status: "in_progress", limit: 5 },
            },
            { id: "upcoming-events", kind: "timeline", title: "Schedule", query: { type: "event", limit: 6 } },
          ],
        });
      }
      return true;
    });
  }

  // Internals

  /** Takes the write lock first, so what `work` reads cannot change under it in another process. */
  transaction<T>(work: () => T): T {
    // One inside another is a part of it: it can fail alone, and nothing of it stays when the outer one fails.
    const inner = this.transactionDepth > 0;
    this.sqlite.exec(inner ? "SAVEPOINT inner" : "BEGIN IMMEDIATE");
    this.transactionDepth++;
    try {
      const result = work();
      if (this.lostTransaction) throw this.lostTransaction.error;
      this.sqlite.exec(inner ? "RELEASE inner" : "COMMIT");
      return result;
    } catch (error) {
      try {
        this.sqlite.exec(inner ? "ROLLBACK TO inner; RELEASE inner" : "ROLLBACK");
      } catch {
        // On a full disk SQLite takes all of it back by itself. An outer one that went on would then write each statement for good,
        // so it gets a new one to write into, which is never kept.
        if (inner && !this.lostTransaction) {
          this.lostTransaction = { error };
          this.sqlite.exec("BEGIN");
        }
      }
      throw error;
    } finally {
      if (--this.transactionDepth === 0) this.lostTransaction = undefined;
    }
  }

  private hydrate(rows: Row[]): OneDbRecord[] {
    return recordsOf(this.sqlite, rows);
  }

  private countByStatus(query: ListRecordsFilter, excludeExamples = false): Map<RecordStatus, number> {
    const { where, params } = buildWhere(query, excludeExamples);
    const rows = this.sqlite
      .prepare(`SELECT status, COUNT(*) AS n FROM records ${where} GROUP BY status`)
      .all(...params);
    return new Map(rows.map((row) => [row.status as RecordStatus, row.n as number]));
  }

  private countOverdue(query: ListRecordsFilter, now: Date, excludeExamples = false): number {
    const { where, params } = buildWhere(query, excludeExamples);
    return this.sqlite
      .prepare(`SELECT due_at, status FROM records ${where}`)
      .all(...params)
      .filter(
        (row) =>
          typeof row.due_at === "string" &&
          row.status !== "done" &&
          row.status !== "archived" &&
          toMillis(row.due_at, true) <= now.getTime(),
      ).length;
  }

  private evaluateWidget(widget: DashboardWidgetSpec, now: Date): EvaluatedWidget {
    const base = { id: widget.id, title: widget.title };
    // A dashboard in One DB knows no capture, whatever an older widget asked for (#957).
    const query: ListRecordsFilter = { ...widget.query, captures: false };
    // Totals cover every match; `limit` only trims what is listed.
    // The numbers leave out the examples that nobody has made their own; the lists show them with their mark.
    const ownCounts = this.countByStatus(query, true);
    const ownTotal = [...ownCounts.values()].reduce((sum, n) => sum + n, 0);
    const counts = widget.kind === "kpi" || widget.kind === "status_bar" ? ownCounts : this.countByStatus(query);
    const total = [...counts.values()].reduce((sum, n) => sum + n, 0);

    switch (widget.kind) {
      case "kpi": {
        const metric = widget.metric ?? "count";
        let value = ownTotal;
        if (metric === "overdue") value = this.countOverdue(query, now, true);
        if (metric === "completed_pct") {
          value = percent(ownCounts.get("done") ?? 0, ownTotal - (ownCounts.get("archived") ?? 0));
        }
        return { ...base, kind: "kpi", metric, value };
      }
      case "status_bar":
        return {
          ...base,
          kind: "status_bar",
          total: ownTotal,
          segments: STATUSES.map((status) => {
            const count = ownCounts.get(status) ?? 0;
            return { status, count, percent: percent(count, ownTotal) };
          }),
        };
      case "record_list":
        return { ...base, kind: "record_list", total, records: this.listRecords({ ...query, limit: widget.query.limit ?? MOST_LISTED }) };
      case "timeline":
        return { ...base, kind: "timeline", total, items: this.timelineItems(query, now) };
    }
  }

  /** Chronological. When limited, upcoming items win and recent past ones fill the rest. */
  private timelineItems(query: ListRecordsFilter, now: Date): TimelineItem[] {
    const { where, params } = buildWhere(query);
    const items = this.sqlite
      .prepare(
        `SELECT id, title, type, status, COALESCE(start_at, due_at, created_at) AS at FROM records ${where}`,
      )
      .all(...params)
      .map((row) => ({
        recordId: row.id as string,
        title: row.title as string,
        type: row.type as RecordType,
        status: row.status as RecordStatus,
        at: row.at as string,
      }))
      .filter((item) => !Number.isNaN(toMillis(item.at)))
      .sort((a, b) => toMillis(a.at) - toMillis(b.at));
    if (query.limit === undefined) return items;

    const limit = limitParam(query.limit);
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const firstUpcoming = items.findIndex((item) => toMillis(item.at) >= today);
    const split = firstUpcoming === -1 ? items.length : firstUpcoming;
    const start = Math.max(0, Math.min(split, items.length - limit));
    return items.slice(start, start + limit);
  }
}
