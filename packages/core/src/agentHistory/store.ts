import type { OneDb } from "../db/oneDb.js";
import type { ForestIdentity } from "./bootstrap.js";
import { sha256Hex, type AgentHistoryProvider } from "./sources.js";

/**
 * Where a first-run bootstrap keeps what it froze and how far it got. Raw records stay here, apart from the derived
 * memory and from conversations: they are evidence that the Memory Forest may file, never turns of Main.
 *
 * These tables are this computer's work (like an import in progress): a backup does not carry them, sync never sends
 * them, and a restore leaves them as they are here.
 */
export const AGENT_HISTORY_SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_history_imports (
  receipt TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  scope TEXT NOT NULL,
  forest TEXT NOT NULL,
  state TEXT NOT NULL,
  total INTEGER NOT NULL,
  handed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS agent_history_records (
  receipt TEXT NOT NULL REFERENCES agent_history_imports(receipt) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  record_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  session_id TEXT NOT NULL,
  at TEXT NOT NULL,
  role TEXT NOT NULL,
  text TEXT NOT NULL,
  locator TEXT NOT NULL,
  digest TEXT NOT NULL,
  redactions INTEGER NOT NULL DEFAULT 0,
  handed_at TEXT,
  project TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (receipt, record_id)
);
CREATE INDEX IF NOT EXISTS idx_agent_history_records_order ON agent_history_records(receipt, position);
CREATE INDEX IF NOT EXISTS idx_agent_history_records_pending ON agent_history_records(receipt, handed_at, position);
CREATE TABLE IF NOT EXISTS agent_history_imported (
  record_id TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  receipt TEXT NOT NULL,
  imported_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_history_runs (
  receipt TEXT PRIMARY KEY REFERENCES agent_history_imports(receipt) ON DELETE CASCADE,
  state TEXT NOT NULL,
  run TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_history_imported_digest ON agent_history_imported(digest);
`;

/** Goes before what the ledger knows of a forest: what is in the memory of Solum is not in there yet, and the other way round. */
export const ledgerOf = ({ real, agent }: Pick<ForestIdentity, "real" | "agent">) => (agent ? `${sha256Hex(JSON.stringify([real, agent])).slice(0, 16)}|` : "");

export type AgentHistoryImportState = "open" | "done";

export interface AgentHistoryImportRow {
  receipt: string;
  createdAt: string;
  updatedAt: string;
  /** The normalized scope, as JSON. */
  scope: string;
  /** The destination Memory Forest identity, as JSON. */
  forest: string;
  state: AgentHistoryImportState;
  total: number;
  handed: number;
}

/** A record of the frozen batch, as it is staged. `text` is redacted and is never executed. */
export interface StagedAgentRecord {
  recordId: string;
  provider: AgentHistoryProvider;
  sessionId: string;
  at: string;
  role: "owner" | "agent" | "tool";
  text: string;
  locator: string;
  digest: string;
  redactions: number;
  /** The folder that the program worked in, or "". */
  project: string;
}

export interface StoredAgentRecord extends StagedAgentRecord {
  position: number;
  handedAt: string | null;
}

export class AgentHistoryStore {
  constructor(private readonly db: OneDb) {}

  get sqlite() {
    return this.db.sqlite;
  }

  get(receipt: string): AgentHistoryImportRow | undefined {
    const row = this.sqlite.prepare("SELECT * FROM agent_history_imports WHERE receipt = ?").get(receipt) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      receipt: row.receipt as string, createdAt: row.created_at as string, updatedAt: row.updated_at as string,
      scope: row.scope as string, forest: row.forest as string, state: row.state as AgentHistoryImportState,
      total: row.total as number, handed: row.handed as number,
    };
  }

  create(receipt: string, scope: string, forest: string, total: number, at: string): void {
    this.sqlite.prepare("INSERT INTO agent_history_imports (receipt, created_at, updated_at, scope, forest, state, total, handed) VALUES (?, ?, ?, ?, ?, 'open', ?, 0)")
      .run(receipt, at, at, scope, forest, total);
  }

  addRecord(receipt: string, position: number, record: StagedAgentRecord): void {
    this.sqlite.prepare(`INSERT INTO agent_history_records (receipt, position, record_id, provider, session_id, at, role, text, locator, digest, redactions, project, handed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`)
      .run(receipt, position, record.recordId, record.provider, record.sessionId, record.at, record.role, record.text, record.locator, record.digest, record.redactions, record.project);
  }

  /** The next records of the frozen batch that were not handed over yet, in their fixed order. */
  pending(receipt: string, limit: number): StoredAgentRecord[] {
    return this.rows("receipt = ? AND handed_at IS NULL ORDER BY position LIMIT ?", receipt, limit);
  }

  /** All that was said in one folder, in the fixed order. */
  ofProject(receipt: string, project: string): StoredAgentRecord[] {
    return this.rows("receipt = ? AND project = ? AND role <> 'tool' ORDER BY position", receipt, project);
  }

  /** The first messages of the user. */
  said(receipt: string): StoredAgentRecord[] {
    return this.rows("receipt = ? AND role = 'owner' ORDER BY position LIMIT 20", receipt);
  }

  private rows(where: string, ...values: (string | number)[]): StoredAgentRecord[] {
    const rows = this.sqlite.prepare(`SELECT position, record_id, provider, session_id, at, role, text, locator, digest, redactions, project, handed_at
      FROM agent_history_records WHERE ${where}`).all(...values) as Record<string, unknown>[];
    return rows.map((row) => ({
      position: row.position as number, recordId: row.record_id as string, provider: row.provider as AgentHistoryProvider, sessionId: row.session_id as string,
      at: row.at as string, role: row.role as StagedAgentRecord["role"], text: row.text as string, locator: row.locator as string,
      digest: row.digest as string, redactions: row.redactions as number, project: row.project as string, handedAt: (row.handed_at as string | null) ?? null,
    }));
  }

  /** Marks a handed-over batch and keeps its records in the ledger, so that a later preview knows what is in the Forest already. */
  markHanded(receipt: string, records: StoredAgentRecord[], at: string, ledger = ""): void {
    const mark = this.sqlite.prepare("UPDATE agent_history_records SET handed_at = ? WHERE receipt = ? AND record_id = ? AND handed_at IS NULL");
    const remember = this.sqlite.prepare("INSERT OR IGNORE INTO agent_history_imported (record_id, digest, receipt, imported_at) VALUES (?, ?, ?, ?)");
    for (const record of records) {
      if (mark.run(at, receipt, record.recordId).changes) remember.run(ledger + record.recordId, ledger + record.digest, receipt, at);
    }
    const handed = (this.sqlite.prepare("SELECT count(*) AS count FROM agent_history_records WHERE receipt = ? AND handed_at IS NOT NULL").get(receipt) as { count: number }).count;
    const total = (this.sqlite.prepare("SELECT total FROM agent_history_imports WHERE receipt = ?").get(receipt) as { total: number }).total;
    this.sqlite.prepare("UPDATE agent_history_imports SET handed = ?, state = ?, updated_at = ? WHERE receipt = ?")
      .run(handed, handed >= total ? "done" : "open", at, receipt);
  }

  /** Takes what still waits and has such a text out of the batch. */
  leaveOut(receipt: string, is: (text: string) => boolean): void {
    const waiting = this.sqlite.prepare("SELECT record_id, text FROM agent_history_records WHERE receipt = ? AND handed_at IS NULL");
    const ids: string[] = [];
    for (const { record_id: id, text } of waiting.iterate(receipt) as Iterable<{ record_id: string; text: string }>) if (is(text)) ids.push(id);
    const remove = this.sqlite.prepare("DELETE FROM agent_history_records WHERE receipt = ? AND record_id = ?");
    this.db.transaction(() => {
      for (const id of ids) remove.run(receipt, id);
      this.sqlite.prepare("UPDATE agent_history_imports SET total = total - ? WHERE receipt = ?").run(ids.length, receipt);
    });
  }

  /** The words of a batch that is over. That it was brought in, and what it was, stays known. */
  dropWords(receipt: string): void {
    this.sqlite.prepare("UPDATE agent_history_records SET text = '', locator = '', project = '' WHERE receipt = ?").run(receipt);
  }

  finish(receipt: string, at: string): void {
    const total = (this.sqlite.prepare("SELECT total FROM agent_history_imports WHERE receipt = ?").get(receipt) as { total: number }).total;
    this.sqlite.prepare("UPDATE agent_history_imports SET state = 'done', handed = ?, updated_at = ? WHERE receipt = ?").run(total, at, receipt);
  }

  /** Whether a record with this stable ID or this scoped content digest was handed over before, in this workspace, to where `ledger` stands for. */
  imported(ledger: string, recordId: string, digest: string): boolean {
    return !!this.sqlite.prepare("SELECT 1 FROM agent_history_imported WHERE record_id = ? OR digest = ? LIMIT 1").get(ledger + recordId, ledger + digest);
  }

  /** Takes a batch out with all that is known of it, so that the same records can come in again. */
  forget(receipt: string): void {
    this.sqlite.prepare("DELETE FROM agent_history_imported WHERE receipt = ?").run(receipt);
    this.sqlite.prepare("DELETE FROM agent_history_imports WHERE receipt = ?").run(receipt);
  }

  counts(receipt: string): { total: number; handed: number; remaining: number } {
    const row = this.sqlite.prepare("SELECT total, handed FROM agent_history_imports WHERE receipt = ?").get(receipt) as { total: number; handed: number } | undefined;
    if (!row) return { total: 0, handed: 0, remaining: 0 };
    return { total: row.total, handed: row.handed, remaining: Math.max(0, row.total - row.handed) };
  }
}
