import { randomUUID } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import type { AttachmentMeta, OneDbRecord, ProvenanceTag, RecordStatus } from "../types.js";
import type { OneDb } from "../db/oneDb.js";
import { holds } from "../db/searchIndex.js";

/**
 * A moment is one capture of the screen, or one thing that was said. It has a store of its own beside `records`
 * (#957): the time, the app, the title of the window, the address, the text, the picture and the star.
 *
 * It is not a record of One DB, so it has no status, priority, due date or tags. What a task or a note was made of
 * stays on that record, and links lead back to the moment. The table sits in the database of the workspace.
 */
export const MOMENTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS moments (
  id TEXT PRIMARY KEY,
  -- When it was captured, as UTC ISO 8601. Replaces start_at of an old capture record.
  at TEXT NOT NULL,
  -- 'frame' for a screen, 'transcript' for what was said (below the frames of the Timeline).
  kind TEXT NOT NULL DEFAULT 'frame',
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  app_name TEXT NOT NULL DEFAULT '',
  bundle_id TEXT NOT NULL DEFAULT '',
  url TEXT,
  source TEXT NOT NULL DEFAULT '',
  source_id TEXT,
  provenance TEXT NOT NULL DEFAULT 'ocr',
  -- Everything else that the capture carried (secretsRemoved, reprise*, memoryIndexed...), as JSON.
  properties TEXT NOT NULL DEFAULT '{}',
  bookmarked_at TEXT,
  end_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_moments_at ON moments(at, id);
CREATE INDEX IF NOT EXISTS idx_moments_kind_at ON moments(kind, at, id);
CREATE INDEX IF NOT EXISTS idx_moments_bookmarked ON moments(bookmarked_at) WHERE bookmarked_at IS NOT NULL;
`;

/** The fields that a moment has. Some come from an old capture record and from the native writer unchanged. */
export interface MomentInput {
  id?: string;
  title: string;
  body?: string;
  /** When it was captured, as UTC ISO 8601. */
  at: string;
  kind?: "frame" | "transcript";
  appName?: string;
  bundleId?: string;
  url?: string;
  source?: string;
  sourceId?: string;
  endAt?: string;
  provenance?: ProvenanceTag;
  properties?: Record<string, unknown>;
  bookmarkedAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface MomentPatch {
  title?: string;
  body?: string;
  at?: string | null;
  kind?: "frame" | "transcript";
  appName?: string | null;
  bundleId?: string | null;
  url?: string | null;
  source?: string | null;
  sourceId?: string | null;
  endAt?: string | null;
  properties?: Record<string, unknown>;
  bookmarkedAt?: string | null;
}

export interface MomentFilter {
  ids?: string[];
  /** Only what was said (below the frames), or only frames. */
  kind?: "frame" | "transcript";
  app?: string;
  bookmarked?: boolean;
  search?: string;
  /** Moments linked from or to a record (a task or a note made from it). */
  linked?: true;
  limit?: number;
  order?: "updated" | "at";
}

type Row = Record<string, unknown>;

const isSpokenInput = (kind: string | undefined, properties: Record<string, unknown> | undefined): boolean =>
  kind === "transcript" || properties?.kind === "transcript" || (typeof properties?.sourceId === "string" && properties.sourceId.startsWith("transcripts:"));

/** What an old capture record held, as the columns of a moment. */
export function momentFieldsOfRecord(row: { id: string; title: string; body: string; start_at?: unknown; end_at?: unknown; provenance: string; properties: string; created_at: string; updated_at: string }): MomentInput {
  let properties: Record<string, unknown> = {};
  try { properties = JSON.parse(row.properties) as Record<string, unknown>; } catch { properties = {}; }
  const str = (value: unknown) => (typeof value === "string" ? value : "");
  const at = str(row.start_at) || str(properties.capturedAt) || row.created_at;
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    at,
    kind: isSpokenInput(undefined, properties) ? "transcript" : "frame",
    appName: str(properties.appName),
    bundleId: str(properties.bundleId),
    ...(str(properties.url) && { url: str(properties.url) }),
    source: str(properties.source),
    ...(str(properties.sourceId) && { sourceId: str(properties.sourceId) }),
    ...(str(row.end_at) && { endAt: str(row.end_at) }),
    provenance: row.provenance as ProvenanceTag,
    properties,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** The moments of a workspace. Every write of a capture goes here, never into `records` (#957). */
export class MomentStore {
  constructor(private readonly db: OneDb) {
    db.sqlite.exec(MOMENTS_SCHEMA);
  }

  private str(value: unknown): string {
    return typeof value === "string" ? value : "";
  }

  private propertiesOf(row: Row): Record<string, unknown> {
    try { return JSON.parse(row.properties as string) as Record<string, unknown>; } catch { return {}; }
  }

  /** The properties as they are kept and read: every field that the columns hold is in them too. */
  private mergedProperties(row: Row, properties: Record<string, unknown>): Record<string, unknown> {
    const next = { ...properties };
    const appName = this.str(row.app_name), bundleId = this.str(row.bundle_id), url = this.str(row.url), source = this.str(row.source), sourceId = this.str(row.source_id);
    if (appName) next.appName = appName; else delete next.appName;
    if (bundleId) next.bundleId = bundleId; else delete next.bundleId;
    if (url) next.url = url; else delete next.url;
    if (source) next.source = source;
    if (sourceId) next.sourceId = sourceId; else delete next.sourceId;
    if (row.kind === "transcript") next.kind = "transcript";
    return next;
  }

  private attachmentsByIds(ids: string[]): Map<string, AttachmentMeta[]> {
    const map = new Map<string, AttachmentMeta[]>();
    if (!ids.length) return map;
    const rows = this.db.sqlite
      .prepare("SELECT * FROM attachments WHERE moment_id IN (SELECT value FROM json_each(?)) ORDER BY rowid")
      .all(JSON.stringify(ids));
    for (const row of rows) {
      const id = row.moment_id as string;
      map.set(id, [...(map.get(id) ?? []), {
        id: row.id as string, name: row.name as string, mimeType: row.mime_type as string, sizeBytes: row.size_bytes as number,
        relativePath: row.relative_path as string, kind: row.kind as AttachmentMeta["kind"], uploadedAt: row.uploaded_at as string,
      }]);
    }
    return map;
  }

  /** One moment as the app and the search see it, shaped as the record that an old capture was. */
  private toRecord(row: Row, attachments: AttachmentMeta[]): OneDbRecord {
    const properties = this.mergedProperties(row, this.propertiesOf(row));
    // A moment has no tags (#957): the old source tag only said where the picture came from, which `source` says.
    const tags: string[] = [];
    return {
      id: row.id as string,
      type: "capture",
      title: row.title as string,
      body: row.body as string,
      status: "inbox",
      priority: "medium",
      startAt: row.at as string,
      ...(typeof row.end_at === "string" && row.end_at ? { endAt: row.end_at } : {}),
      ...(typeof row.bookmarked_at === "string" && row.bookmarked_at ? { bookmarkedAt: row.bookmarked_at } : {}),
      tags,
      properties,
      provenance: row.provenance as ProvenanceTag,
      attachments,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    };
  }

  /** Rows of `moments` (from this table or a snapshot) as records. */
  recordsOf(sqlite: Pick<OneDb["sqlite"], "prepare">, rows: Row[]): OneDbRecord[] {
    if (!rows.length) return [];
    const ids = rows.map((row) => row.id as string);
    const attachments = new Map<string, AttachmentMeta[]>();
    const found = sqlite.prepare("SELECT * FROM attachments WHERE moment_id IN (SELECT value FROM json_each(?)) ORDER BY rowid").all(JSON.stringify(ids));
    for (const row of found) {
      const id = row.moment_id as string;
      attachments.set(id, [...(attachments.get(id) ?? []), {
        id: row.id as string, name: row.name as string, mimeType: row.mime_type as string, sizeBytes: row.size_bytes as number,
        relativePath: row.relative_path as string, kind: row.kind as AttachmentMeta["kind"], uploadedAt: row.uploaded_at as string,
      }]);
    }
    return rows.map((row) => this.toRecord(row, attachments.get(row.id as string) ?? []));
  }

  has(id: string): boolean {
    return this.db.sqlite.prepare("SELECT 1 FROM moments WHERE id = ?").get(id) !== undefined;
  }

  raw(id: string): Row | undefined {
    return this.db.sqlite.prepare("SELECT * FROM moments WHERE id = ?").get(id) as Row | undefined;
  }

  get(id: string): OneDbRecord | null {
    const row = this.raw(id);
    return row ? this.toRecord(row, this.attachmentsByIds([id]).get(id) ?? []) : null;
  }

  create(input: MomentInput): OneDbRecord {
    const now = new Date().toISOString();
    const id = input.id ?? randomUUID();
    const properties = { ...(input.properties ?? {}) };
    const appName = input.appName ?? (typeof properties.appName === "string" ? properties.appName : "");
    const bundleId = input.bundleId ?? (typeof properties.bundleId === "string" ? properties.bundleId : "");
    const url = input.url ?? (typeof properties.url === "string" ? properties.url : undefined);
    const source = input.source ?? (typeof properties.source === "string" ? properties.source : "");
    const sourceId = input.sourceId ?? (typeof properties.sourceId === "string" ? properties.sourceId : undefined);
    const kind = isSpokenInput(input.kind, properties) ? "transcript" : "frame";
    const createdAt = input.createdAt ?? now, updatedAt = input.updatedAt ?? createdAt;
    // A capture never keeps a credential-shaped string that the writer did not hold back. The caller scrubs; here nothing is added.
    this.db.sqlite.prepare(
      `INSERT INTO moments (id, at, kind, title, body, app_name, bundle_id, url, source, source_id, provenance, properties, bookmarked_at, end_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, input.at, kind, input.title, input.body ?? "", appName, bundleId, url ?? null, source, sourceId ?? null,
      input.provenance ?? "ocr", JSON.stringify(properties), input.bookmarkedAt ?? null, input.endAt ?? null, createdAt, updatedAt,
    );
    return this.get(id)!;
  }

  update(id: string, patch: MomentPatch, own = false): OneDbRecord | null {
    const row = this.raw(id);
    if (!row) return null;
    const properties = patch.properties !== undefined ? { ...patch.properties } : this.propertiesOf(row);
    const next = {
      title: patch.title ?? (row.title as string),
      body: patch.body ?? (row.body as string),
      at: patch.at === null ? (row.at as string) : patch.at ?? (row.at as string),
      kind: patch.kind ?? (row.kind as string),
      app_name: patch.appName === null ? "" : patch.appName ?? (row.app_name as string),
      bundle_id: patch.bundleId === null ? "" : patch.bundleId ?? (row.bundle_id as string),
      url: patch.url === null ? null : patch.url ?? (row.url as string | null),
      source: patch.source === null ? "" : patch.source ?? (row.source as string),
      source_id: patch.sourceId === null ? null : patch.sourceId ?? (row.source_id as string | null),
      end_at: patch.endAt === null ? null : patch.endAt ?? (row.end_at as string | null),
      bookmarked_at: patch.bookmarkedAt === null ? null : patch.bookmarkedAt ?? (row.bookmarked_at as string | null),
    };
    if (patch.properties !== undefined) {
      // The columns say what the properties say, as they do for a moment that the writer made.
      const strProp = (key: string) => (typeof properties[key] === "string" ? properties[key] as string : undefined);
      if (patch.appName === undefined) next.app_name = strProp("appName") ?? "";
      if (patch.bundleId === undefined) next.bundle_id = strProp("bundleId") ?? "";
      if (patch.url === undefined) next.url = strProp("url") ?? null;
      if (patch.source === undefined) next.source = strProp("source") ?? "";
      if (patch.sourceId === undefined) next.source_id = strProp("sourceId") ?? null;
      if (patch.kind === undefined) next.kind = isSpokenInput(undefined, properties) ? "transcript" : "frame";
    }
    // Keep the properties in step with the fields that were given as fields.
    if (patch.title === undefined && patch.body === undefined) {
      if (patch.appName !== undefined) { if (next.app_name) properties.appName = next.app_name; else delete properties.appName; }
      if (patch.bundleId !== undefined) { if (next.bundle_id) properties.bundleId = next.bundle_id; else delete properties.bundleId; }
      if (patch.url !== undefined) { if (next.url) properties.url = next.url; else delete properties.url; }
      if (patch.source !== undefined) { if (next.source) properties.source = next.source; else delete properties.source; }
      if (patch.sourceId !== undefined) { if (next.source_id) properties.sourceId = next.source_id; else delete properties.sourceId; }
    }
    const updatedAt = new Date().toISOString();
    this.db.sqlite.prepare(
      `UPDATE moments SET title = ?, body = ?, at = ?, kind = ?, app_name = ?, bundle_id = ?, url = ?, source = ?, source_id = ?,
         properties = ?, bookmarked_at = ?, end_at = ?, updated_at = ? WHERE id = ?`,
    ).run(next.title, next.body, next.at, next.kind, next.app_name, next.bundle_id, next.url, next.source, next.source_id,
      JSON.stringify(properties), next.bookmarked_at, next.end_at, updatedAt, id);
    return this.get(id);
  }

  /** The star stays at its moment. */
  star(id: string, bookmarked: boolean): OneDbRecord | null {
    // A star does not change the moment itself, and starring it again keeps the first time (as a bookmark of a record does).
    const row = this.db.sqlite.prepare("SELECT bookmarked_at, properties FROM moments WHERE id = ?").get(id) as { bookmarked_at?: string | null; properties: string } | undefined;
    if (!row) return null;
    const properties = this.propertiesOf(row as Row);
    if (bookmarked) delete properties.starCleared;
    // Taking the star off is remembered, so an import of old screens does not put it back (a record keeps that in its history).
    else properties.starCleared = true;
    if (bookmarked && !row.bookmarked_at) this.db.sqlite.prepare("UPDATE moments SET bookmarked_at = ?, properties = ? WHERE id = ?").run(new Date().toISOString(), JSON.stringify(properties), id);
    else if (!bookmarked && row.bookmarked_at) this.db.sqlite.prepare("UPDATE moments SET bookmarked_at = NULL, properties = ? WHERE id = ?").run(JSON.stringify(properties), id);
    return this.get(id);
  }

  /**
   * Removes a moment for good, with its pictures. Its files are noted for removal in `deleted_files` by the trigger of
   * `attachments`; the caller's `removeDeletedFiles` takes them. Links, stars in saved searches and the search index go too.
   */
  remove(id: string, options: { mark?: boolean } = {}): boolean {
    return this.db.transaction(() => {
      if (!this.has(id)) return false;
      this.db.sqlite.prepare("DELETE FROM attachments WHERE moment_id = ?").run(id);
      this.db.sqlite.prepare("DELETE FROM moment_links WHERE part_id = ? OR whole_id = ?").run(id, id);
      if (this.db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'saved_moment_hits'").get()) {
        this.db.sqlite.prepare("DELETE FROM saved_moment_hits WHERE moment_id = ?").run(id);
      }
      this.db.sqlite.prepare("DELETE FROM moments WHERE id = ?").run(id);
      // A loop that removes many (the cleanup of captures) marks once for its whole batch.
      if (options.mark !== false) this.db.markScrubNeeded();
      return true;
    });
  }

  private where(filter: MomentFilter): { where: string; params: SQLInputValue[] } {
    const clauses: string[] = [], params: SQLInputValue[] = [];
    if (filter.ids) {
      clauses.push("m.id IN (SELECT value FROM json_each(?))");
      params.push(JSON.stringify(filter.ids));
    }
    if (filter.kind) { clauses.push("m.kind = ?"); params.push(filter.kind); }
    if (filter.app !== undefined) {
      clauses.push("(lower(m.app_name) IN (lower(?), lower(?)) OR lower(json_extract(m.properties, '$.appName')) IN (lower(?), lower(?)))");
      params.push(filter.app.normalize("NFC"), filter.app.normalize("NFD"), filter.app.normalize("NFC"), filter.app.normalize("NFD"));
    }
    if (filter.bookmarked !== undefined) clauses.push(filter.bookmarked ? "m.bookmarked_at IS NOT NULL" : "m.bookmarked_at IS NULL");
    if (filter.linked) clauses.push("EXISTS (SELECT 1 FROM moment_links l WHERE l.part_id = m.id OR l.whole_id = m.id)");
    const search = filter.search?.trim();
    if (search) {
      const { pattern, where } = holds(search);
      clauses.push(`(${where("m.title")} OR ${where("m.body")} OR ${where("m.app_name")})`);
      params.push(pattern, pattern, pattern);
    }
    return { where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
  }

  list(filter: MomentFilter = {}): OneDbRecord[] {
    const { where, params } = this.where(filter);
    const order = filter.order === "at" ? "m.at DESC, m.id DESC" : "m.updated_at DESC, m.rowid DESC";
    const limit = filter.limit === undefined ? -1 : Math.max(0, Math.floor(filter.limit));
    const rows = this.db.sqlite.prepare(`SELECT m.* FROM moments m ${where} ORDER BY ${order} LIMIT ?`).all(...params, limit);
    return this.recordsOf(this.db.sqlite, rows);
  }

  count(filter: MomentFilter = {}): number {
    const { where, params } = this.where(filter);
    return this.db.sqlite.prepare(`SELECT COUNT(*) AS n FROM moments m ${where}`).get(...params)!.n as number;
  }

  /** The newest moments by their time, or a given number for a record-shaped list. */
  newest(limit: number): OneDbRecord[] {
    const rows = this.db.sqlite.prepare("SELECT * FROM moments ORDER BY at DESC, id DESC LIMIT ?").all(Math.max(0, Math.floor(limit)));
    return this.recordsOf(this.db.sqlite, rows);
  }

  /** Moments with a star, or that a task or note leads to. */
  special(): OneDbRecord[] {
    const rows = this.db.sqlite.prepare(`SELECT * FROM moments m WHERE m.bookmarked_at IS NOT NULL
      OR EXISTS (SELECT 1 FROM moment_links l WHERE l.part_id = m.id OR l.whole_id = m.id) ORDER BY updated_at DESC, rowid DESC`).all();
    return this.recordsOf(this.db.sqlite, rows);
  }

  /** The status of a moment for callers that only know records: every moment is inbox, and has no other. */
  static statusMatches(status: RecordStatus | undefined): boolean {
    return status === undefined || status === "inbox";
  }
}
