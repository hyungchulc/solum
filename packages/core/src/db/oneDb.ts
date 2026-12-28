import { validateMemoryPluginManifest } from "../memory/memoryManifest.js";
import { createDefaultSystemHarness, validateSystemHarness } from "../harness/systemHarness.js";
import type { SystemHarnessOverlay, SystemHarnessState, SystemHarnessVersion } from "../types.js";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { DEFAULT_SOLUM_SETTINGS, SETTINGS_SECTIONS, mergeSettings, settingsToExclusionRules, validateSettingsPatch } from "../settings/settings.js";
import type {
  CustomMemoryBackendManifest, SettingsPatch, SettingsSection, SolumSettings, ModelUsageEntry, RoutingDecisionRecord,
  AttachmentMeta,
  DashboardWidgetSpec,
  ExclusionRules,
  ExecutionGateDecision,
  LiveDashboardSpec,
  OneDbRecord,
  ProtectedActionType,
  ProvenanceTag,
  RecordStatus,
  RecordType,
} from "../types.js";

export interface OneDbOptions {
  /** Holds the database and the uploads directory. Created when missing. */
  workspaceDir: string;
  /** Defaults to `<workspaceDir>/solum.db`. */
  dbPath?: string;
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
  tags?: string[];
  properties?: Record<string, unknown>;
}

export interface ListRecordsFilter {
  type?: RecordType;
  status?: RecordStatus;
  tag?: string;
  search?: string;
  limit?: number;
}

export interface AddAttachmentInput {
  name: string;
  bytes: Uint8Array;
  mimeType?: string;
  kind?: AttachmentMeta["kind"];
  recordId?: string;
}

export interface CreateDashboardInput {
  id?: string;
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
const EXCLUSION_RULES_KEY = "security.exclusionRules";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS system_harness_versions (
  version INTEGER PRIMARY KEY AUTOINCREMENT,
  global_content TEXT NOT NULL,
  overlays_json TEXT NOT NULL,
  note TEXT NOT NULL,
  restored_from_version INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS memory_backends (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  version TEXT NOT NULL,
  root_dir TEXT NOT NULL,
  template_kind TEXT NOT NULL,
  default_layer TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS model_usage (
  id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, model_name TEXT NOT NULL, task_category TEXT NOT NULL,
  input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cost_usd REAL NOT NULL,
  provenance TEXT NOT NULL, latency_ms INTEGER NOT NULL, status TEXT NOT NULL, error_note TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_model_usage_created ON model_usage(created_at, provider_id);
CREATE TABLE IF NOT EXISTS routing_decisions (
  id TEXT PRIMARY KEY, task_category TEXT NOT NULL, routing_mode TEXT NOT NULL, requested_provider TEXT,
  selected_provider TEXT NOT NULL, fallback_from TEXT, reason TEXT NOT NULL, candidates_json TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_routing_decisions_created ON routing_decisions(created_at);
CREATE TABLE IF NOT EXISTS provider_cooldowns (
  provider_id TEXT PRIMARY KEY, cooldown_until TEXT NOT NULL, reason TEXT NOT NULL, updated_at TEXT NOT NULL
);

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
CREATE TABLE IF NOT EXISTS settings (
  section TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS internal_preferences (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Date-only values are local calendar days; `new Date()` would read them as UTC. */
function toMillis(value: string, endOfDay = false): number {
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

function buildWhere(filter: ListRecordsFilter): { where: string; params: SQLInputValue[] } {
  const clauses: string[] = [];
  const params: SQLInputValue[] = [];
  if (filter.type) {
    clauses.push("type = ?");
    params.push(filter.type);
  }
  if (filter.status) {
    clauses.push("status = ?");
    params.push(filter.status);
  }
  if (filter.tag) {
    clauses.push("EXISTS (SELECT 1 FROM json_each(records.tags) WHERE lower(value) = lower(?))");
    params.push(filter.tag);
  }
  const search = filter.search?.trim();
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
    clauses.push(
      `(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM json_each(records.tags) WHERE value LIKE ? ESCAPE '\\'))`,
    );
    params.push(pattern, pattern, pattern);
  }
  return { where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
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

function toMemoryBackend(row: Row): CustomMemoryBackendManifest {
  return validateMemoryPluginManifest({ id: row.id, name: row.name, description: row.description,
    version: row.version, rootDir: row.root_dir, templateKind: row.template_kind,
    ...(row.default_layer !== null && { defaultLayer: row.default_layer }), createdAt: row.created_at });
}

function toDashboard(row: Row): LiveDashboardSpec {
  return {
    id: row.id as string,
    title: row.title as string,
    description: row.description as string,
    ...(row.prompt !== null && { prompt: row.prompt as string }),
    widgets: JSON.parse(row.widgets as string) as DashboardWidgetSpec[],
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string");
}

export class OneDb {
  readonly workspaceDir: string;
  readonly dbPath: string;
  /** Raw handle for modules that own their tables, such as the scheduler. */
  readonly sqlite: DatabaseSync;

  constructor(options: OneDbOptions) {
    this.workspaceDir = resolve(options.workspaceDir);
    this.dbPath = options.dbPath ?? join(this.workspaceDir, "solum.db");
    mkdirSync(this.workspaceDir, { recursive: true });
    if (this.dbPath !== ":memory:") mkdirSync(dirname(this.dbPath), { recursive: true });
    this.sqlite = new DatabaseSync(this.dbPath);
    this.sqlite.exec(
      "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;",
    );
    // Earlier builds used settings for arbitrary internal keys. Preserve them during migration.
    this.transaction(() => {
      const columns = this.sqlite.prepare("PRAGMA table_info(settings)").all();
      if (columns.some(column => column.name === "key")) {
        this.sqlite.exec("ALTER TABLE settings RENAME TO internal_preferences");
      }
      this.sqlite.exec(SCHEMA);
    });
    if (!this.sqlite.prepare("SELECT 1 FROM settings LIMIT 1").get()) {
      const rules = this.getSetting<ExclusionRules>(EXCLUSION_RULES_KEY);
      const activeSystem = this.getSetting<SolumSettings["memory"]["activeSystem"]>("memory.active");
      const enabled = this.getSetting<boolean>("reprise.enabled");
      this.updateSettings({
        ...(rules && { privacy: { excludeApps: rules.excludeApps, excludeNotificationApps: rules.excludeNotifications.apps, excludeNotificationKeywords: rules.excludeNotifications.keywords } }),
        ...(activeSystem && { memory: { activeSystem } }),
        ...(typeof enabled === "boolean" && { connections: { repriseCaptureEnabled: enabled } }),
      });
    }
  }

  close(): void {
    this.sqlite.close();
  }

  getSystemHarness(): SystemHarnessState {
    const initial = createDefaultSystemHarness();
    // One atomic statement also handles simultaneous first reads on separate connections.
    this.sqlite.prepare(`INSERT INTO system_harness_versions (global_content, overlays_json, note, created_at)
      SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM system_harness_versions)`)
      .run(initial.globalContent, JSON.stringify(initial.overlays), initial.versions[0]!.note, initial.updatedAt);
    const versions: SystemHarnessVersion[] = this.sqlite.prepare("SELECT * FROM system_harness_versions ORDER BY version DESC").all().map(row => ({
      version: Number(row.version), globalContent: String(row.global_content),
      overlays: JSON.parse(String(row.overlays_json)) as SystemHarnessOverlay[], note: String(row.note), createdAt: String(row.created_at),
      ...(row.restored_from_version !== null && { restoredFromVersion: Number(row.restored_from_version) }),
    }));
    const current = versions[0]!;
    return { currentVersion: current.version, globalContent: current.globalContent, overlays: structuredClone(current.overlays), updatedAt: current.createdAt, versions };
  }

  saveSystemHarness(input: { globalContent: string; overlays: SystemHarnessOverlay[]; note?: string }): SystemHarnessState {
    validateSystemHarness(input);
    this.getSystemHarness();
    this.sqlite.prepare(`INSERT INTO system_harness_versions (global_content, overlays_json, note, created_at) VALUES (?, ?, ?, ?)`)
      .run(input.globalContent, JSON.stringify(input.overlays), input.note ?? "", new Date().toISOString());
    return this.getSystemHarness();
  }

  rollbackSystemHarness(targetVersion: number): SystemHarnessState {
    if (!Number.isSafeInteger(targetVersion) || targetVersion < 1) throw new TypeError("version must be a positive integer.");
    const target = this.getSystemHarness().versions.find(item => item.version === targetVersion);
    if (!target) throw new RangeError(`Harness version ${targetVersion} does not exist.`);
    this.sqlite.prepare(`INSERT INTO system_harness_versions (global_content, overlays_json, note, restored_from_version, created_at) VALUES (?, ?, ?, ?, ?)`)
      .run(target.globalContent, JSON.stringify(target.overlays), `Rolled back to v${targetVersion}`, targetVersion, new Date().toISOString());
    return this.getSystemHarness();
  }

  recordModelUsage(input: Omit<ModelUsageEntry, "id" | "createdAt"> & Partial<Pick<ModelUsageEntry, "id" | "createdAt">>): ModelUsageEntry {
    const entry = { ...input, id: input.id ?? randomUUID(), createdAt: input.createdAt ?? new Date().toISOString() };
    for (const key of ["inputTokens", "outputTokens", "costUsd", "latencyMs"] as const) {
      if (!Number.isFinite(entry[key]) || entry[key] < 0) throw new TypeError(`${key} must be non-negative and finite.`);
    }
    this.sqlite.prepare(`INSERT INTO model_usage VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      entry.id, entry.providerId, entry.modelName, entry.taskCategory, entry.inputTokens, entry.outputTokens,
      entry.costUsd, entry.provenance, entry.latencyMs, entry.status, entry.errorNote ?? null, entry.createdAt,
    );
    return entry;
  }

  listModelUsage(options: { providerId?: string; since?: string; until?: string; limit?: number } = {}): ModelUsageEntry[] {
    const clauses: string[] = [], params: SQLInputValue[] = [];
    for (const [column, operator, value] of [["provider_id", "=", options.providerId], ["created_at", ">=", options.since], ["created_at", "<=", options.until]]) {
      if (value !== undefined) { clauses.push(`${column} ${operator} ?`); params.push(value); }
    }
    return this.sqlite.prepare(`SELECT id, provider_id AS providerId, model_name AS modelName, task_category AS taskCategory,
      input_tokens AS inputTokens, output_tokens AS outputTokens, cost_usd AS costUsd, provenance, latency_ms AS latencyMs,
      status, error_note AS errorNote, created_at AS createdAt FROM model_usage
      ${clauses.length ? "WHERE " + clauses.join(" AND ") : ""} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(...params, limitParam(options.limit)).map(row => ({ ...row, errorNote: row.errorNote ?? undefined })) as unknown as ModelUsageEntry[];
  }

  recordRoutingDecision(input: Omit<RoutingDecisionRecord, "id" | "createdAt"> & Partial<Pick<RoutingDecisionRecord, "id" | "createdAt">>): RoutingDecisionRecord {
    const entry = { ...input, id: input.id ?? randomUUID(), createdAt: input.createdAt ?? new Date().toISOString() };
    this.sqlite.prepare(`INSERT INTO routing_decisions VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      entry.id, entry.taskCategory, entry.routingMode, entry.requestedProvider ?? null, entry.selectedProvider,
      entry.fallbackFrom ?? null, entry.reason, JSON.stringify(entry.candidates), entry.createdAt,
    );
    return entry;
  }

  listRoutingDecisions(limit?: number): RoutingDecisionRecord[] {
    return this.sqlite.prepare(`SELECT id, task_category AS taskCategory, routing_mode AS routingMode,
      requested_provider AS requestedProvider, selected_provider AS selectedProvider, fallback_from AS fallbackFrom,
      reason, candidates_json AS candidates, created_at AS createdAt FROM routing_decisions
      ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(limitParam(limit)).map(row => ({
        ...row, requestedProvider: row.requestedProvider ?? undefined, fallbackFrom: row.fallbackFrom ?? undefined,
        candidates: JSON.parse(String(row.candidates)),
      })) as unknown as RoutingDecisionRecord[];
  }

  setProviderCooldown(providerId: string, cooldownUntil: string, reason: string): void {
    if (!Number.isFinite(Date.parse(cooldownUntil))) throw new TypeError("Invalid cooldown date.");
    this.sqlite.prepare(`INSERT INTO provider_cooldowns VALUES (?, ?, ?, ?)
      ON CONFLICT(provider_id) DO UPDATE SET cooldown_until=excluded.cooldown_until, reason=excluded.reason, updated_at=excluded.updated_at`)
      .run(providerId, new Date(cooldownUntil).toISOString(), reason, new Date().toISOString());
  }

  clearProviderCooldown(providerId: string): void {
    this.sqlite.prepare("DELETE FROM provider_cooldowns WHERE provider_id = ?").run(providerId);
  }

  listProviderCooldowns(nowIso = new Date().toISOString()): { providerId: string; cooldownUntil: string; reason: string; updatedAt: string }[] {
    return this.sqlite.prepare(`SELECT provider_id AS providerId, cooldown_until AS cooldownUntil, reason, updated_at AS updatedAt
      FROM provider_cooldowns WHERE cooldown_until > ? ORDER BY provider_id`).all(nowIso) as unknown as { providerId: string; cooldownUntil: string; reason: string; updatedAt: string }[];
  }

  // Records

  createRecord(input: CreateRecordInput): OneDbRecord {
    const now = new Date().toISOString();
    const id = input.id ?? randomUUID();
    this.sqlite
      .prepare(
        `INSERT INTO records (id, type, title, body, status, priority, due_at, start_at, end_at,
           tags, properties, provenance, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
    return row ? this.hydrate([row])[0]! : null;
  }

  /** Most recently updated first; unlimited unless `limit` is set. */
  listRecords(filter: ListRecordsFilter = {}): OneDbRecord[] {
    const { where, params } = buildWhere(filter);
    const rows = this.sqlite
      .prepare(`SELECT * FROM records ${where} ORDER BY updated_at DESC, rowid DESC LIMIT ?`)
      .all(...params, limitParam(filter.limit));
    return this.hydrate(rows);
  }

  updateRecord(id: string, patch: UpdateRecordInput): OneDbRecord | null {
    const columns: [string, SQLInputValue | undefined][] = [
      ["type", patch.type],
      ["title", patch.title],
      ["body", patch.body],
      ["status", patch.status],
      ["priority", patch.priority],
      ["due_at", patch.dueAt],
      ["start_at", patch.startAt],
      ["end_at", patch.endAt],
      ["tags", patch.tags && JSON.stringify(patch.tags)],
      ["properties", patch.properties && JSON.stringify(patch.properties)],
      ["updated_at", new Date().toISOString()],
    ];
    const set = columns.filter((entry): entry is [string, SQLInputValue] => entry[1] !== undefined);
    this.sqlite
      .prepare(`UPDATE records SET ${set.map(([name]) => `${name} = ?`).join(", ")} WHERE id = ?`)
      .run(...set.map(([, value]) => value), id);
    return this.getRecord(id);
  }

  /** Also deletes the record's attachments, including their files. */
  deleteRecord(id: string): boolean {
    const attachments = this.listAttachments(id);
    const deleted = this.sqlite.prepare("DELETE FROM records WHERE id = ?").run(id).changes > 0;
    if (deleted) {
      for (const attachment of attachments) {
        rmSync(join(this.workspaceDir, attachment.relativePath), { force: true });
      }
    }
    return deleted;
  }

  // Attachments

  addAttachment(input: AddAttachmentInput): AttachmentMeta {
    if (input.recordId !== undefined && !this.getRecord(input.recordId)) {
      throw new Error(`Record not found: ${input.recordId}`);
    }
    const id = randomUUID();
    const name = baseName(input.name) || "file";
    const mimeType = input.mimeType || "application/octet-stream";
    const meta: AttachmentMeta = {
      id,
      name,
      mimeType,
      sizeBytes: input.bytes.byteLength,
      // Forward slashes keep stored paths portable across platforms.
      relativePath: `${UPLOADS_DIR}/${id}-${diskName(name)}`,
      kind: input.kind ?? (mimeType.startsWith("image/") ? "image" : "file"),
      uploadedAt: new Date().toISOString(),
    };

    const absolutePath = join(this.workspaceDir, meta.relativePath);
    mkdirSync(dirname(absolutePath), { recursive: true });
    try {
      writeFileSync(absolutePath, input.bytes, { flag: "wx", mode: 0o600 });
      this.transaction(() => {
        this.sqlite
          .prepare(
            `INSERT INTO attachments (id, record_id, name, mime_type, size_bytes, relative_path, kind, uploaded_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id,
            input.recordId ?? null,
            name,
            mimeType,
            meta.sizeBytes,
            meta.relativePath,
            meta.kind,
            meta.uploadedAt,
          );
        if (input.recordId !== undefined) {
          this.sqlite
            .prepare("UPDATE records SET updated_at = ? WHERE id = ?")
            .run(meta.uploadedAt, input.recordId);
        }
      });
    } catch (error) {
      rmSync(absolutePath, { force: true });
      throw error;
    }
    return meta;
  }

  listAttachments(recordId?: string): AttachmentMeta[] {
    const rows =
      recordId === undefined
        ? this.sqlite.prepare("SELECT * FROM attachments ORDER BY rowid").all()
        : this.sqlite.prepare("SELECT * FROM attachments WHERE record_id = ? ORDER BY rowid").all(recordId);
    return rows.map(toAttachment);
  }

  // Dashboards

  createDashboard(input: CreateDashboardInput): LiveDashboardSpec {
    const now = new Date().toISOString();
    const id = input.id ?? randomUUID();
    this.sqlite
      .prepare(
        `INSERT INTO dashboards (id, title, description, prompt, widgets, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.title, input.description ?? "", input.prompt ?? null, JSON.stringify(input.widgets), now, now);
    return this.getDashboard(id)!;
  }

  listDashboards(): LiveDashboardSpec[] {
    return this.sqlite
      .prepare("SELECT * FROM dashboards ORDER BY updated_at DESC, rowid DESC")
      .all()
      .map(toDashboard);
  }

  getDashboard(id: string): LiveDashboardSpec | null {
    const row = this.sqlite.prepare("SELECT * FROM dashboards WHERE id = ?").get(id);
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

  // Custom backend registration is independent of settings and page storage.
  saveMemoryBackend(input: CustomMemoryBackendManifest): void {
    const m = validateMemoryPluginManifest(input);
    this.sqlite.prepare(`INSERT INTO memory_backends
      (id, name, description, version, root_dir, template_kind, default_layer, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name, description=excluded.description,
        version=excluded.version, root_dir=excluded.root_dir, template_kind=excluded.template_kind,
        default_layer=excluded.default_layer, updated_at=excluded.updated_at`)
      .run(m.id, m.name, m.description, m.version, m.rootDir, m.templateKind, m.defaultLayer ?? null, m.createdAt, new Date().toISOString());
  }

  listMemoryBackends(): CustomMemoryBackendManifest[] {
    return this.sqlite.prepare("SELECT * FROM memory_backends ORDER BY created_at, id").all().map(toMemoryBackend);
  }

  getMemoryBackend(id: string): CustomMemoryBackendManifest | null {
    const row = this.sqlite.prepare("SELECT * FROM memory_backends WHERE id = ?").get(id);
    return row ? toMemoryBackend(row) : null;
  }

  deleteMemoryBackend(id: string): boolean {
    return this.sqlite.prepare("DELETE FROM memory_backends WHERE id = ?").run(id).changes > 0;
  }

  // Settings

  getSetting<T = unknown>(key: string): T | null {
    const row = this.sqlite.prepare("SELECT value FROM internal_preferences WHERE key = ?").get(key);
    return row ? (JSON.parse(row.value as string) as T) : null;
  }

  setSetting(key: string, value: unknown): void {
    this.sqlite
      .prepare(
        `INSERT INTO internal_preferences (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value ?? null), new Date().toISOString());
  }

  getSettings(): SolumSettings {
    let settings = structuredClone(DEFAULT_SOLUM_SETTINGS);
    for (const row of this.sqlite.prepare("SELECT section, value_json FROM settings").all()) {
      settings = mergeSettings(settings, validateSettingsPatch({ [row.section as string]: JSON.parse(row.value_json as string) }));
    }
    return settings;
  }

  updateSettings(patch: SettingsPatch): SolumSettings {
    const valid = validateSettingsPatch(patch);
    let next!: SolumSettings;
    this.transaction(() => {
      next = mergeSettings(this.getSettings(), valid);
      const statement = this.sqlite.prepare(`INSERT INTO settings (section, value_json, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(section) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`);
      for (const section of SETTINGS_SECTIONS) statement.run(section, JSON.stringify(next[section]), new Date().toISOString());
      this.setSetting(EXCLUSION_RULES_KEY, settingsToExclusionRules(next));
      this.setSetting("memory.active", next.memory.activeSystem);
      this.setSetting("reprise.enabled", next.connections.repriseCaptureEnabled);
    });
    return next;
  }

  resetSettings(section?: SettingsSection): SolumSettings {
    if (section !== undefined && !SETTINGS_SECTIONS.includes(section)) throw new TypeError("Unknown settings section.");
    return this.updateSettings(section ? { [section]: DEFAULT_SOLUM_SETTINGS[section] } : DEFAULT_SOLUM_SETTINGS);
  }

  getExclusionRules(): ExclusionRules {
    return settingsToExclusionRules(this.getSettings());
  }

  setExclusionRules(rules: ExclusionRules): ExclusionRules {
    // Reject bad shapes here: rules that fail to load later would silently stop filtering.
    if (
      !isStringArray(rules?.excludeApps) ||
      !isStringArray(rules.excludeNotifications?.apps) ||
      !isStringArray(rules.excludeNotifications.keywords)
    ) {
      throw new TypeError("Invalid exclusion rules: expected lists of strings.");
    }
    const clean = (list: string[]) => [...new Set(list.map((item) => item.trim()).filter(Boolean))];
    const next: ExclusionRules = {
      excludeApps: clean(rules.excludeApps),
      excludeNotifications: {
        apps: clean(rules.excludeNotifications.apps),
        keywords: clean(rules.excludeNotifications.keywords),
      },
    };
    this.updateSettings({ privacy: { excludeApps: next.excludeApps, excludeNotificationApps: next.excludeNotifications.apps, excludeNotificationKeywords: next.excludeNotifications.keywords } });
    return next;
  }

  // Demo data

  /** Returns true when sample data was inserted. */
  seedDemoDataIfEmpty(now: Date = new Date()): boolean {
    if (this.sqlite.prepare("SELECT 1 FROM records LIMIT 1").get()) return false;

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

    this.transaction(() => {
      for (const sample of samples) {
        // Sample text was not written by the user, so it is not tagged as trusted.
        this.createRecord({ ...sample, provenance: "tool_output", properties: { demo: true } });
      }
      if (this.listDashboards().length === 0) {
        this.createDashboard({
          title: "This week",
          description: "Open work, progress and what is coming up.",
          prompt: "Show my open tasks, active projects and upcoming events.",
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
    });
    return true;
  }

  // Internals

  private transaction(work: () => void): void {
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      work();
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }

  private hydrate(rows: Row[]): OneDbRecord[] {
    if (rows.length === 0) return [];
    const byRecord = new Map<string, AttachmentMeta[]>();
    const attachmentRows = this.sqlite
      .prepare("SELECT * FROM attachments WHERE record_id IN (SELECT value FROM json_each(?)) ORDER BY rowid")
      .all(JSON.stringify(rows.map((row) => row.id)));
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
      tags: JSON.parse(row.tags as string) as string[],
      properties: JSON.parse(row.properties as string) as Record<string, unknown>,
      provenance: row.provenance as ProvenanceTag,
      attachments: byRecord.get(row.id as string) ?? [],
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    }));
  }

  private countByStatus(query: ListRecordsFilter): Map<RecordStatus, number> {
    const { where, params } = buildWhere(query);
    const rows = this.sqlite
      .prepare(`SELECT status, COUNT(*) AS n FROM records ${where} GROUP BY status`)
      .all(...params);
    return new Map(rows.map((row) => [row.status as RecordStatus, row.n as number]));
  }

  private countOverdue(query: ListRecordsFilter, now: Date): number {
    const { where, params } = buildWhere(query);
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
    // Totals cover every match; `limit` only trims what is listed.
    const counts = this.countByStatus(widget.query);
    const total = [...counts.values()].reduce((sum, n) => sum + n, 0);

    switch (widget.kind) {
      case "kpi": {
        const metric = widget.metric ?? "count";
        let value = total;
        if (metric === "overdue") value = this.countOverdue(widget.query, now);
        if (metric === "completed_pct") {
          value = percent(counts.get("done") ?? 0, total - (counts.get("archived") ?? 0));
        }
        return { ...base, kind: "kpi", metric, value };
      }
      case "status_bar":
        return {
          ...base,
          kind: "status_bar",
          total,
          segments: STATUSES.map((status) => {
            const count = counts.get(status) ?? 0;
            return { status, count, percent: percent(count, total) };
          }),
        };
      case "record_list":
        return { ...base, kind: "record_list", total, records: this.listRecords(widget.query) };
      case "timeline":
        return { ...base, kind: "timeline", total, items: this.timelineItems(widget.query, now) };
    }
  }

  /** Chronological. When limited, upcoming items win and recent past ones fill the rest. */
  private timelineItems(query: DashboardWidgetSpec["query"], now: Date): TimelineItem[] {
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
