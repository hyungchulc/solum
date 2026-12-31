import type { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import type { MemoryLayer, MemoryProposal } from "../types.js";
import { cleanAgentId, cleanAgentName, cleanForestPagePath, FOREST_GRANT_LIMITS } from "./forestGrants.js";

/**
 * The review queue of Memory Forest proposals that cloud agents made with a `propose` grant (#524, Slice 5).
 *
 * A proposal from `memory_propose_write` is created in the Memory Forest (`.solum-meta/state.json`) and waits there
 * for the user's yes. This store keeps the same proposal as a row of One DB, so the app can list the waiting
 * proposals page by page, approve or reject one with an atomic state change, and see which agent asked — without
 * reading the Memory Forest's own state file. The row is keyed by the Memory Forest proposal id, so there is one id
 * for both.
 *
 *   pending -> approved | rejected
 *
 * `claim` moves a row out of `pending` exactly once (`UPDATE ... WHERE status = 'pending'`), so two approvals of the
 * same proposal cannot both go through. The proposed text is kept only while the proposal waits: when it is decided
 * the text is dropped from this table (the Memory Forest keeps the revision or the rejected text). A decision made
 * through the generic memory API (`/api/memory/commit`, `/api/memory/reject`) is applied to the row by
 * `syncFromMemory`, which only ever moves a row that still waits.
 *
 * These rows are neither exported nor synced (`LEFT_TABLES`, `NOT_SYNCED`): approval counts only on the device where
 * it was given, and a restore clears the queue (`clearRestoredForestProposals`). No row is allowed to hold an invalid
 * page path: the same path rule as the grant store is applied, and the agent id and name are the same cleaned text.
 */
const TABLE = `
CREATE TABLE IF NOT EXISTS forest_proposals (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  proposal_id TEXT NOT NULL UNIQUE,
  agent_id TEXT NOT NULL,
  agent_name TEXT,
  page_path TEXT NOT NULL,
  layer TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('append', 'replace')),
  content TEXT,
  author_model TEXT NOT NULL,
  session TEXT,
  evidence_refs TEXT NOT NULL,
  base_revision TEXT NOT NULL,
  created_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_at TEXT,
  decided_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_forest_proposals_status ON forest_proposals(status, seq);`;

export const FOREST_PROPOSAL_STATUSES = ["pending", "approved", "rejected"] as const;
export type ForestProposalStatus = typeof FOREST_PROPOSAL_STATUSES[number];
export type ForestProposalDecision = Exclude<ForestProposalStatus, "pending">;
export const FOREST_PROPOSAL_MODES = ["append", "replace"] as const;
export type ForestProposalMode = typeof FOREST_PROPOSAL_MODES[number];
export const FOREST_PROPOSAL_LAYERS: readonly MemoryLayer[] = ["xltm", "ltm", "mtm", "stm", "daily", "wiki"];

/** How many rows a listing returns by default and at most, and the bounds of what a row may hold. */
export const FOREST_PROPOSAL_LIMITS = {
  list: { default: 50, max: 200 },
  /** In characters. The same text that the memory page editor accepts. */
  content: 1_000_000,
  line: 200,
  evidence: 100,
  ref: 1000,
} as const;

const DAY_MS = 86_400_000;

/**
 * Safe bounds for pruning decided proposals: a call never deletes a waiting proposal, a proposal decided less than a
 * day ago, or cuts the kept decided history below the newest 100 rows (the same bounds as the routing audit log,
 * #517). Each bound is clamped into its range.
 */
export const FOREST_PROPOSAL_PRUNE_LIMITS = {
  olderThanMs: { default: 90 * DAY_MS, min: DAY_MS, max: 36_500 * DAY_MS },
  maxRows: { default: 10_000, min: 100, max: 1_000_000 },
} as const;

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

/** Who decided a row. `memory_forest` is a decision that was made through another memory route and applied here. */
export const FOREST_PROPOSAL_DECIDED_BY_MEMORY = "memory_forest";

/** One waiting (or decided) Memory Forest proposal, as a row of the queue. */
export interface ForestProposal {
  /** The Memory Forest proposal id this row stands for. */
  id: string;
  /** The agent the grant was checked for. */
  agentId: string;
  agentName?: string;
  path: string;
  layer: MemoryLayer;
  mode: ForestProposalMode;
  /** The proposed text. Kept only while the proposal waits. */
  content?: string;
  authorModel: string;
  session?: string;
  evidenceRefs: string[];
  baseRevision: string;
  createdAt: string;
  status: ForestProposalStatus;
  decidedAt?: string;
  decidedBy?: string;
  /** Row order: a newer proposal has a higher seq. `before` in a listing is a seq. */
  seq: number;
}

/** What `enqueue` takes: the proposal as the Memory Forest made it and the agent the grant was checked for. */
export interface ForestProposalInput {
  id: string;
  agentId: string;
  agentName?: string;
  path: string;
  layer: MemoryLayer;
  mode: ForestProposalMode;
  content: string;
  authorModel: string;
  session?: string;
  evidenceRefs?: readonly string[];
  baseRevision: string;
  createdAt: string | Date;
}

export interface ForestProposalListOptions {
  /** Only the rows in this state. All states when omitted. */
  status?: ForestProposalStatus;
  /** Newest first. Defaults to 50 and is bounded to 1..200. */
  limit?: number;
  /** Page cursor: only rows with a smaller seq than this are returned. Pass the `nextBefore` of the previous page. */
  before?: number;
}

export interface ForestProposalPage {
  proposals: ForestProposal[];
  /** The seq to pass as `before` for the next, older page. Absent on the last page. */
  nextBefore?: number;
}

export interface ForestProposalPruneOptions {
  /** Delete decided proposals decided more than this many milliseconds before `now`. Defaults to 90 days; clamped to 1 day..36,500 days. */
  olderThanMs?: number;
  /** Keep at most the newest this many decided proposals and delete older ones. Defaults to 10,000; clamped to 100..1,000,000. */
  maxRows?: number;
  /** Defaults to the store's clock. */
  now?: string | Date;
}

export interface ForestProposalPruneResult {
  /** How many decided rows were deleted. A waiting row is never deleted. */
  deleted: number;
}

/** How many rows the queue holds in each state, and when it was last decided. No path, text or secret. */
export interface ForestProposalCounts {
  pending: number;
  approved: number;
  rejected: number;
  /** The most recent decision time of a decided row. Absent when nothing has been decided. */
  lastDecidedAt?: string;
}

function clampedPruneValue(value: unknown, range: { default: number; min: number; max: number }): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return range.default;
  return Math.min(range.max, Math.max(range.min, Math.floor(value)));
}

type Row = Record<string, unknown>;

function cleanProposalId(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("A proposal id must be text.");
  const clean = value.trim();
  if (!clean || clean.length > FOREST_GRANT_LIMITS.agent) throw new TypeError(`A proposal id must be 1 to ${FOREST_GRANT_LIMITS.agent} characters.`);
  if (CONTROL_CHARS.test(clean)) throw new TypeError("A proposal id must not contain control characters.");
  return clean;
}

function cleanLayer(value: unknown): MemoryLayer {
  if (typeof value !== "string" || !(FOREST_PROPOSAL_LAYERS as readonly string[]).includes(value)) {
    throw new TypeError(`The layer must be one of: ${FOREST_PROPOSAL_LAYERS.join(", ")}.`);
  }
  return value as MemoryLayer;
}

function cleanMode(value: unknown): ForestProposalMode {
  if (value !== "append" && value !== "replace") throw new TypeError(`The mode must be one of: ${FOREST_PROPOSAL_MODES.join(", ")}.`);
  return value;
}

function cleanContent(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("The proposed content must be text.");
  if (value.length > FOREST_PROPOSAL_LIMITS.content) throw new TypeError(`The proposed content must be at most ${FOREST_PROPOSAL_LIMITS.content} characters.`);
  return value;
}

/** One line of text: no control characters, not empty, bounded. */
function cleanLine(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  const clean = value.normalize("NFC").trim();
  if (!clean) throw new TypeError(`${field} must not be empty.`);
  if (clean.length > max) throw new TypeError(`${field} must be at most ${max} characters.`);
  if (CONTROL_CHARS.test(clean)) throw new TypeError(`${field} must not contain control characters.`);
  return clean;
}

function cleanOptionalLine(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  if (!value.trim()) return undefined;
  return cleanLine(value, field, max);
}

function cleanEvidence(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new TypeError("The evidence references must be a list of text.");
  if (value.length > FOREST_PROPOSAL_LIMITS.evidence) throw new TypeError(`There can be at most ${FOREST_PROPOSAL_LIMITS.evidence} evidence references.`);
  return value.map((item) => {
    if (typeof item !== "string") throw new TypeError("The evidence references must be a list of text.");
    const clean = item.normalize("NFC").trim();
    if (clean.length > FOREST_PROPOSAL_LIMITS.ref) throw new TypeError(`An evidence reference must be at most ${FOREST_PROPOSAL_LIMITS.ref} characters.`);
    if (CONTROL_CHARS.test(clean)) throw new TypeError("An evidence reference must not contain control characters.");
    return clean;
  });
}

function isoTime(value: string | Date | undefined): string {
  const date = value === undefined ? new Date() : value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError("The proposal time is not a valid date.");
  return date.toISOString();
}

function rowOf(row: Row): ForestProposal {
  const raw = row.evidence_refs;
  let evidence: string[] = [];
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) evidence = parsed.filter((item): item is string => typeof item === "string");
    } catch { evidence = []; }
  }
  return {
    seq: Number(row.seq),
    id: row.proposal_id as string,
    agentId: row.agent_id as string,
    ...(row.agent_name !== null && row.agent_name !== undefined && { agentName: row.agent_name as string }),
    path: row.page_path as string,
    layer: row.layer as MemoryLayer,
    mode: row.mode as ForestProposalMode,
    ...(typeof row.content === "string" && { content: row.content }),
    authorModel: row.author_model as string,
    ...(row.session !== null && row.session !== undefined && { session: row.session as string }),
    evidenceRefs: evidence,
    baseRevision: row.base_revision as string,
    createdAt: row.created_at as string,
    status: row.status as ForestProposalStatus,
    ...(row.decided_at !== null && row.decided_at !== undefined && { decidedAt: row.decided_at as string }),
    ...(row.decided_by !== null && row.decided_by !== undefined && { decidedBy: row.decided_by as string }),
  };
}

/** The review queue of Memory Forest proposals from agents with a `propose` grant, in One DB. */
export class ForestProposals {
  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(TABLE);
  }

  /**
   * Records an agent's proposal as waiting for the user. The same proposal id twice is one row: the first record
   * stands. Every value is checked before anything is written, so an invalid path, layer, mode or agent id is
   * refused and nothing is stored.
   */
  enqueue(input: ForestProposalInput): ForestProposal {
    if (!input || typeof input !== "object") throw new TypeError("A proposal is needed.");
    const id = cleanProposalId(input.id);
    const agentId = cleanAgentId(input.agentId);
    const agentName = cleanAgentName(input.agentName);
    const path = cleanForestPagePath(input.path);
    const layer = cleanLayer(input.layer);
    const mode = cleanMode(input.mode);
    const content = cleanContent(input.content);
    const authorModel = cleanLine(input.authorModel, "The author model", FOREST_PROPOSAL_LIMITS.line);
    const session = cleanOptionalLine(input.session, "The session", FOREST_PROPOSAL_LIMITS.line);
    const evidenceRefs = cleanEvidence(input.evidenceRefs);
    const baseRevision = cleanLine(input.baseRevision, "The base revision", FOREST_PROPOSAL_LIMITS.line);
    const createdAt = isoTime(input.createdAt);
    return this.db.transaction(() => {
      const existing = this.get(id);
      if (existing) return existing;
      this.db.sqlite.prepare(`INSERT INTO forest_proposals
        (proposal_id, agent_id, agent_name, page_path, layer, mode, content, author_model, session, evidence_refs, base_revision, created_at, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`)
        .run(id, agentId, agentName ?? null, path, layer, mode, content, authorModel, session ?? null, JSON.stringify(evidenceRefs), baseRevision, createdAt);
      return this.get(id)!;
    });
  }

  /** One row by its Memory Forest proposal id, in whatever state it is. Read from the database as it is now. */
  get(proposalId: string): ForestProposal | undefined {
    const id = cleanProposalId(proposalId);
    const row = this.db.sqlite.prepare("SELECT * FROM forest_proposals WHERE proposal_id = ?").get(id);
    return row ? rowOf(row as Row) : undefined;
  }

  /**
   * One page of the queue, newest first. `status` narrows it to one state; `before` returns only rows with a smaller
   * seq than that cursor; `nextBefore` is present when an older page exists. Fails on a bad cursor or status instead
   * of guessing.
   */
  list(options: ForestProposalListOptions = {}): ForestProposalPage {
    const raw = options.limit;
    const limit = typeof raw === "number" && Number.isFinite(raw)
      ? Math.min(FOREST_PROPOSAL_LIMITS.list.max, Math.max(1, Math.floor(raw))) : FOREST_PROPOSAL_LIMITS.list.default;
    const status = options.status;
    if (status !== undefined && !(FOREST_PROPOSAL_STATUSES as readonly string[]).includes(status)) {
      throw new TypeError(`The status must be one of: ${FOREST_PROPOSAL_STATUSES.join(", ")}.`);
    }
    const before = options.before;
    if (before !== undefined && (typeof before !== "number" || !Number.isSafeInteger(before) || before < 0)) {
      throw new TypeError("The before cursor must be a non-negative whole number.");
    }
    const where: string[] = [], values: (string | number)[] = [];
    if (status !== undefined) { where.push("status = ?"); values.push(status); }
    if (before !== undefined) { where.push("seq < ?"); values.push(before); }
    const clause = where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`;
    // One extra row says whether an older page exists without counting the rest of the table.
    const rows = this.db.sqlite.prepare(`SELECT * FROM forest_proposals ${clause} ORDER BY seq DESC LIMIT ?`)
      .all(...values, limit + 1) as Row[];
    const proposals = rows.slice(0, limit).map(rowOf);
    return { proposals, ...(rows.length > limit && { nextBefore: proposals.at(-1)!.seq }) };
  }

  /**
   * The one atomic state change `pending -> approved | rejected`: only a row that still waits moves, and only one
   * caller wins the move. Returns the row as it was claimed (with its text), or undefined when the row is unknown or
   * was already decided — then nothing was changed.
   */
  claim(proposalId: string, decision: ForestProposalDecision, actor: string, at: string | Date = this.now()): ForestProposal | undefined {
    if (decision !== "approved" && decision !== "rejected") throw new TypeError("A decision is approved or rejected.");
    const id = cleanProposalId(proposalId), by = cleanLine(actor, "The actor", FOREST_PROPOSAL_LIMITS.line), when = isoTime(at);
    const changed = this.db.sqlite.prepare("UPDATE forest_proposals SET status = ?, decided_at = ?, decided_by = ? WHERE proposal_id = ? AND status = 'pending'")
      .run(decision, when, by, id).changes;
    return Number(changed) === 1 ? this.get(id) : undefined;
  }

  /**
   * Puts the claim of `actor` back to waiting, when the Memory Forest could not make the change. Only the claim of
   * that actor with that decision is put back; a row decided through the Memory Forest stays as it is.
   */
  release(proposalId: string, decision: ForestProposalDecision, actor: string): boolean {
    const id = cleanProposalId(proposalId), by = cleanLine(actor, "The actor", FOREST_PROPOSAL_LIMITS.line);
    const changed = this.db.sqlite.prepare("UPDATE forest_proposals SET status = 'pending', decided_at = NULL, decided_by = NULL WHERE proposal_id = ? AND status = ? AND decided_by = ?")
      .run(id, decision, by).changes;
    return Number(changed) === 1;
  }

  /** Drops the proposed text once the proposal is decided. True when a text was there. */
  discardContent(proposalId: string): boolean {
    const id = cleanProposalId(proposalId);
    const changed = this.db.sqlite.prepare("UPDATE forest_proposals SET content = NULL WHERE proposal_id = ? AND content IS NOT NULL").run(id).changes;
    return Number(changed) === 1;
  }

  /**
   * How many rows the queue holds in each state, and the most recent decision time. Never a path, a text or a
   * secret: only counts and a time, for a badge or a dashboard.
   */
  counts(): ForestProposalCounts {
    const rows = this.db.sqlite.prepare("SELECT status, COUNT(*) AS n, MAX(decided_at) AS last FROM forest_proposals GROUP BY status").all() as Row[];
    const counts: Record<ForestProposalStatus, number> = { pending: 0, approved: 0, rejected: 0 };
    let lastDecidedAt: string | undefined;
    for (const row of rows) {
      const status = row.status as ForestProposalStatus;
      if (!(FOREST_PROPOSAL_STATUSES as readonly string[]).includes(status)) continue;
      counts[status] = Number(row.n);
      if (status !== "pending" && typeof row.last === "string" && (lastDecidedAt === undefined || row.last > lastDecidedAt)) {
        lastDecidedAt = row.last;
      }
    }
    return { ...counts, ...(lastDecidedAt !== undefined && { lastDecidedAt }) };
  }

  /**
   * Deletes old rows that were already decided (`approved` or `rejected`): those decided more than `olderThanMs`
   * before `now`, and those beyond the newest `maxRows` decided rows. Both bounds are clamped to
   * `FOREST_PROPOSAL_PRUNE_LIMITS` (90 days and 10,000 rows by default), so a call never removes a recent decision or
   * the newest decided rows. A waiting (`pending`) row is never deleted, whatever its age or the row bound. Only
   * rows of `forest_proposals` are touched and only the number deleted is returned.
   */
  pruneResolved(options: ForestProposalPruneOptions = {}): ForestProposalPruneResult {
    const at = options.now === undefined ? this.now() : options.now;
    const now = Date.parse(isoTime(at));
    const olderThanMs = clampedPruneValue(options.olderThanMs, FOREST_PROPOSAL_PRUNE_LIMITS.olderThanMs);
    const maxRows = clampedPruneValue(options.maxRows, FOREST_PROPOSAL_PRUNE_LIMITS.maxRows);
    const cutoff = new Date(now - olderThanMs).toISOString();
    const resolved = "status IN ('approved', 'rejected')";
    const deleted = this.db.transaction(() => {
      // Only a row already decided can go by age; a waiting row is never deleted.
      const byAge = Number(this.db.sqlite.prepare(
        `DELETE FROM forest_proposals WHERE ${resolved} AND COALESCE(decided_at, created_at) < ?`,
      ).run(cutoff).changes);
      // The oldest decided row among the newest maxRows decided rows; NULL when there are fewer, so nothing is deleted then.
      const byRows = Number(this.db.sqlite.prepare(
        `DELETE FROM forest_proposals WHERE ${resolved} AND seq < (SELECT seq FROM forest_proposals WHERE ${resolved} ORDER BY seq DESC LIMIT 1 OFFSET ?)`,
      ).run(maxRows - 1).changes);
      return byAge + byRows;
    });
    return { deleted };
  }

  /**
   * Applies what the Memory Forest itself already decided through another route (the generic memory commit or
   * reject): a waiting row whose proposal is committed there becomes approved, and one rejected there becomes
   * rejected; in both cases the text is dropped. A row whose proposal still waits there, or that the forest no longer
   * lists, stays waiting. Returns how many rows changed.
   */
  syncFromMemory(proposals: readonly Pick<MemoryProposal, "id" | "status" | "committedAt">[]): number {
    const byId = new Map((Array.isArray(proposals) ? proposals : []).map((proposal) => [proposal.id, proposal]));
    const update = this.db.sqlite.prepare("UPDATE forest_proposals SET status = ?, decided_at = ?, decided_by = ?, content = NULL WHERE proposal_id = ? AND status = 'pending'");
    return this.db.transaction(() => {
      let changed = 0;
      for (const raw of this.db.sqlite.prepare("SELECT * FROM forest_proposals WHERE status = 'pending'").all() as Row[]) {
        const row = rowOf(raw), proposal = byId.get(row.id);
        if (!proposal) continue;
        if (proposal.status === "committed") {
          const at = proposal.committedAt ? isoTime(proposal.committedAt) : this.now().toISOString();
          changed += Number(update.run("approved", at, FOREST_PROPOSAL_DECIDED_BY_MEMORY, row.id).changes);
        } else if (proposal.status === "rejected") {
          changed += Number(update.run("rejected", this.now().toISOString(), FOREST_PROPOSAL_DECIDED_BY_MEMORY, row.id).changes);
        }
      }
      return changed;
    });
  }
}

/** These have no text in the memory any more, so the queue keeps none of it either: a text that is left, and what the agent gave as evidence. */
export function forgetProposalTexts(db: OneDb, proposalIds: readonly string[]): void {
  if (!proposalIds.length || !hasTable(db.sqlite, "forest_proposals")) return;
  const forget = db.sqlite.prepare("UPDATE forest_proposals SET content = NULL, evidence_refs = '[]' WHERE proposal_id = ?");
  db.transaction(() => { for (const id of proposalIds) forget.run(id); });
}

const hasTable = (sqlite: DatabaseSync, name: string) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(name);

/**
 * In a database that a restore has put in place: the queue of proposals belongs to the grants and to this device, so
 * nothing of the backup's waits here. The proposals in the Memory Forest are the folder's own and stay.
 */
export function clearRestoredForestProposals(sqlite: DatabaseSync): void {
  if (hasTable(sqlite, "forest_proposals")) sqlite.exec("DELETE FROM forest_proposals");
}
