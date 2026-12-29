import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";

// Permissions center — core model (#188). One place that remembers what an MCP server, skill, connector or agent was
// allowed to do, for how long, and when it last did it. Everything stays in One DB. Nothing here sends anything out.
//
// This file is the storage and the decision rule only. A caller that runs a tool asks `evaluate()` before it acts and
// records the user's answer with `decide()`. The provenance gate (`provenanceGate.ts`) still runs beside it: content
// from tools, web pages and messages is data, and a permission never turns untrusted content into an instruction.

const SUBJECT_KINDS = ["mcp_server", "skill", "connector", "agent"] as const;
export type PermissionSubjectKind = typeof SUBJECT_KINDS[number];

export interface PermissionSubject {
  kind: PermissionSubjectKind;
  id: string;
}

export const PERMISSION_CAPABILITIES = [
  "read_files",
  "write_files",
  "network",
  "run_commands",
  "send_messages",
  "outside_action",
] as const;
export type PermissionCapability = typeof PERMISSION_CAPABILITIES[number];

/**
 * Capabilities that act outside Solum (send a message, post, delete, pay). They always ask, unless the person made a
 * standing rule for exactly that action and target. A wildcard never covers them.
 */
export const OUTSIDE_CAPABILITIES: readonly PermissionCapability[] = ["send_messages", "outside_action"];

export const PERMISSION_MODES = ["once", "always", "deny"] as const;
export type PermissionMode = typeof PERMISSION_MODES[number];

export type PermissionDecision = "allow" | "ask" | "deny";

export type PermissionChoice = "allow_once" | "always_allow" | "deny";

export interface PermissionRequest {
  subject: PermissionSubject;
  capability: PermissionCapability;
  /**
   * What the subject wants to reach: a folder (read_files, write_files), a host (network), a command (run_commands) or
   * the exact action plus target of an outside action (for example `email:amy@example.com`).
   */
  target: string;
  /** Who is asking, for the audit entry. */
  actor?: string;
}

export interface PermissionGrant {
  id: string;
  subject: PermissionSubject;
  capability: PermissionCapability;
  /** The folder prefix, host (optionally `*.host`), exact command or exact outside action the grant covers. */
  scope: string;
  mode: PermissionMode;
  createdAt: string;
  lastUsedAt?: string;
  useCount: number;
}

export interface PermissionEvaluation {
  decision: PermissionDecision;
  reason: string;
  request: PermissionRequest;
  /** Set when an existing grant decided the request. */
  grantId?: string;
  /** True when an `allow once` grant was spent by this evaluation. */
  consumedOnce?: boolean;
}

export const PERMISSION_AUDIT_EVENTS = ["granted", "denied", "used", "revoked", "reset"] as const;
export type PermissionAuditEvent = typeof PERMISSION_AUDIT_EVENTS[number];

export interface PermissionAuditEntry {
  id: string;
  at: string;
  event: PermissionAuditEvent;
  subject?: PermissionSubject;
  capability?: PermissionCapability;
  target?: string;
  scope?: string;
  mode?: PermissionMode;
  grantId?: string;
  decision?: PermissionDecision;
  reason: string;
  actor?: string;
}

export interface PermissionFilter {
  subject?: PermissionSubject;
  capability?: PermissionCapability;
}

const TABLE = `
CREATE TABLE IF NOT EXISTS permission_grants (
  id TEXT PRIMARY KEY,
  subject_kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  capability TEXT NOT NULL,
  scope TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('once', 'always', 'deny')),
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  use_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_permission_grants_subject ON permission_grants(subject_kind, subject_id, capability);
CREATE TABLE IF NOT EXISTS permission_audit (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL,
  event TEXT NOT NULL,
  subject_kind TEXT,
  subject_id TEXT,
  capability TEXT,
  target TEXT,
  scope TEXT,
  mode TEXT,
  grant_id TEXT,
  decision TEXT,
  reason TEXT NOT NULL,
  actor TEXT
);
CREATE INDEX IF NOT EXISTS idx_permission_audit_at ON permission_audit(at);
`;

type Row = Record<string, unknown>;
const MAX_ID = 200, MAX_TARGET = 1000, MAX_ACTOR = 200, MAX_REASON = 500, MAX_AUDIT_LIMIT = 500;

const isSubjectKind = (value: unknown): value is PermissionSubjectKind =>
  (SUBJECT_KINDS as readonly unknown[]).includes(value);
const isCapability = (value: unknown): value is PermissionCapability =>
  (PERMISSION_CAPABILITIES as readonly unknown[]).includes(value);
const isOutside = (capability: PermissionCapability) => OUTSIDE_CAPABILITIES.includes(capability);

function cleanText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  const trimmed = value.trim();
  if (!trimmed) throw new TypeError(`${field} must not be empty.`);
  if (trimmed.length > max) throw new TypeError(`${field} must be at most ${max} characters.`);
  return trimmed;
}

function checkSubject(subject: unknown): PermissionSubject {
  if (!subject || typeof subject !== "object") throw new TypeError("A permission needs a subject.");
  const { kind, id } = subject as { kind?: unknown; id?: unknown };
  if (!isSubjectKind(kind)) throw new TypeError(`The subject must be one of: ${SUBJECT_KINDS.join(", ")}.`);
  return { kind, id: cleanText(id, "The subject id", MAX_ID) };
}

function cleanCapability(value: unknown): PermissionCapability {
  if (!isCapability(value)) throw new TypeError(`The capability must be one of: ${PERMISSION_CAPABILITIES.join(", ")}.`);
  return value;
}

/**
 * Paths are compared with forward slashes and without a trailing slash. A path with a Windows drive letter is compared
 * without case, as Windows does; other paths keep their case.
 */
function normalizePath(value: string): string {
  let path = value.replace(/\\/g, "/").replace(/\/{2,}/g, "/");
  if (/^[A-Za-z]:/.test(path)) path = path.toLowerCase();
  if (path.length > 1 && path.endsWith("/") && !/^[A-Za-z]:\/$/.test(path)) path = path.replace(/\/+$/, "");
  if (/^[A-Za-z]:\/$/.test(path)) path = path.slice(0, 2);
  return path;
}

/** A host or host:port becomes its lower-case host name; IPv6 literals in brackets are kept as written. */
function normalizeHost(value: string): string {
  let host = value.trim().toLowerCase().replace(/\.+$/, "");
  if (host.includes("://")) {
    try { host = new URL(host).host.toLowerCase(); } catch { /* Keep the text and let the checks below decide. */ }
  }
  if (host.startsWith("[")) return host;
  host = host.replace(/:\d+$/, "");
  if (!host || /\s/.test(host)) throw new TypeError("A network target must be a host name.");
  if (host.length > 253) throw new TypeError("A host name must be at most 253 characters.");
  return host;
}

function normalizeScope(capability: PermissionCapability, value: string): string {
  if (capability === "read_files" || capability === "write_files") {
    if (value.trim() === "*") return "*";
    return normalizePath(value.trim());
  }
  if (capability === "network") {
    const trimmed = value.trim().toLowerCase();
    if (trimmed === "*") return "*";
    if (trimmed.startsWith("*.")) return "*." + normalizeHost(trimmed.slice(2));
    return normalizeHost(trimmed);
  }
  if (value.trim() === "*") return "*";
  return value.trim();
}

function normalizeTarget(capability: PermissionCapability, value: unknown): string {
  const text = cleanText(value, "The target", MAX_TARGET);
  if (text === "*") throw new TypeError("The target must be an exact folder, host, command or action.");
  if (capability === "read_files" || capability === "write_files") return normalizePath(text);
  if (capability === "network") return normalizeHost(text);
  return text;
}

function cleanScope(capability: PermissionCapability, scope: unknown, target: string, mode: PermissionMode): string {
  const raw = cleanText(scope, "The scope", MAX_TARGET);
  if (raw === "*") {
    if (mode === "always" && isOutside(capability)) {
      throw new TypeError("An outside action can only be allowed for its exact action and target, never with *.");
    }
    return "*";
  }
  const normalized = normalizeScope(capability, raw);
  if (isOutside(capability) && normalized !== target) {
    throw new TypeError("An outside action can only be allowed for its exact action and target.");
  }
  if (normalized.includes("*") && !(capability === "network" && normalized.startsWith("*."))) {
    throw new TypeError("Only network host scopes may use a leading *. wildcard.");
  }
  return normalized;
}

/** Whether a grant scope covers a request target. */
function scopeCovers(capability: PermissionCapability, scope: string, target: string): boolean {
  if (scope === "*") return true;
  if (capability === "read_files" || capability === "write_files") {
    if (target === "*") return scope === "*";
    const prefix = scope.endsWith("/") ? scope : scope + "/";
    return target === scope || target.startsWith(prefix);
  }
  if (capability === "network") {
    const targetHost = normalizeHost(target);
    if (scope.startsWith("*.")) {
      const base = scope.slice(2);
      return targetHost.endsWith("." + base) && targetHost !== base;
    }
    return targetHost === scope;
  }
  // run_commands, send_messages and outside_action match the exact text; outside actions never accept a wildcard.
  return scope === target;
}

function subjectLabel(subject: PermissionSubject): string {
  return `${subject.kind.replace("_", " ")} ${subject.id}`;
}

function grantFromRow(row: Row): PermissionGrant {
  return {
    id: row.id as string,
    subject: { kind: row.subject_kind as PermissionSubjectKind, id: row.subject_id as string },
    capability: row.capability as PermissionCapability,
    scope: row.scope as string,
    mode: row.mode as PermissionMode,
    createdAt: row.created_at as string,
    ...(row.last_used_at !== null && { lastUsedAt: row.last_used_at as string }),
    useCount: Number(row.use_count ?? 0),
  };
}

function auditFromRow(row: Row): PermissionAuditEntry {
  return {
    id: row.id as string,
    at: row.at as string,
    event: row.event as PermissionAuditEvent,
    ...(row.subject_kind !== null && row.subject_id !== null && {
      subject: { kind: row.subject_kind as PermissionSubjectKind, id: row.subject_id as string },
    }),
    ...(row.capability !== null && { capability: row.capability as PermissionCapability }),
    ...(row.target !== null && { target: row.target as string }),
    ...(row.scope !== null && { scope: row.scope as string }),
    ...(row.mode !== null && { mode: row.mode as PermissionMode }),
    ...(row.grant_id !== null && { grantId: row.grant_id as string }),
    ...(row.decision !== null && { decision: row.decision as PermissionDecision }),
    reason: row.reason as string,
    ...(row.actor !== null && { actor: row.actor as string }),
  };
}

/**
 * Remembers what each MCP server, skill, connector and agent may do. Grants are either `once` (spent by the next
 * matching use), `always` (a standing rule for a scope) or `deny` (a standing refusal that wins over any allow).
 */
export class PermissionStore {
  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(TABLE);
  }

  /**
   * Decides a request without asking the person: a standing deny wins, then a matching `once` grant, then a matching
   * standing allow. Anything else is `ask`, and the caller shows the prompt with the exact capability and target.
   * An allowance spends a `once` grant and records a `used` audit entry; a refusal records `denied`.
   */
  evaluate(request: PermissionRequest): PermissionEvaluation {
    const subject = checkSubject(request?.subject);
    const capability = cleanCapability(request?.capability);
    const target = normalizeTarget(capability, request?.target);
    const actor = request?.actor === undefined ? undefined : cleanText(request.actor, "The actor", MAX_ACTOR);
    const clean: PermissionRequest = { subject, capability, target, ...(actor !== undefined && { actor }) };
    const grants = this.grantsFor(subject, capability);

    const deny = grants.find((grant) => grant.mode === "deny" && scopeCovers(capability, grant.scope, target));
    if (deny) {
      const reason = `Denied: ${subjectLabel(subject)} may not ${capability} ${target}. A standing deny rule covers it.`;
      this.recordAudit({ event: "denied", subject, capability, target, scope: deny.scope, mode: "deny", grantId: deny.id, decision: "deny", reason, actor });
      return { decision: "deny", reason, request: clean, grantId: deny.id };
    }

    const allow = grants.find((grant) => grant.mode !== "deny" && scopeCovers(capability, grant.scope, target));
    if (allow) {
      const reason = allow.mode === "once"
        ? `Allowed once: ${subjectLabel(subject)} may ${capability} ${target}.`
        : `Allowed: ${subjectLabel(subject)} may ${capability} ${target} under a standing rule.`;
      if (allow.mode === "once") {
        this.db.sqlite.prepare("DELETE FROM permission_grants WHERE id = ?").run(allow.id);
      } else {
        this.db.sqlite.prepare("UPDATE permission_grants SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?")
          .run(this.now().toISOString(), allow.id);
      }
      this.recordAudit({ event: "used", subject, capability, target, scope: allow.scope, mode: allow.mode, grantId: allow.id, decision: "allow", reason, actor });
      return { decision: "allow", reason, request: clean, grantId: allow.id, ...(allow.mode === "once" && { consumedOnce: true }) };
    }

    const reason = isOutside(capability)
      ? `${subjectLabel(subject)} asks to ${capability} ${target}. Outside actions always ask unless a standing rule names this exact action and target.`
      : `${subjectLabel(subject)} asks to ${capability} ${target}. Nothing covers it yet.`;
    return { decision: "ask", reason, request: clean };
  }

  /**
   * Records the person's answer to a prompt for `request`. `allow_once` covers the next matching use only,
   * `always_allow` makes a standing rule (for `scope`, which must cover the target; outside actions need the exact
   * target), and `deny` makes a standing refusal (a `*` scope refuses the whole capability).
   */
  decide(request: PermissionRequest, choice: PermissionChoice, options: { scope?: string; actor?: string } = {}): PermissionGrant {
    const subject = checkSubject(request?.subject);
    const capability = cleanCapability(request?.capability);
    const target = normalizeTarget(capability, request?.target);
    if (choice !== "allow_once" && choice !== "always_allow" && choice !== "deny") {
      throw new TypeError("The answer must be allow_once, always_allow or deny.");
    }
    const mode: PermissionMode = choice === "allow_once" ? "once" : choice === "always_allow" ? "always" : "deny";
    const actor = options.actor === undefined ? undefined : cleanText(options.actor, "The actor", MAX_ACTOR);
    let scope: string;
    if (choice === "allow_once") {
      scope = target;
    } else {
      const rawScope = options.scope === undefined ? target : options.scope;
      scope = cleanScope(capability, rawScope, target, mode);
      if (mode === "always" && scope !== "*" && !scopeCovers(capability, scope, target)) {
        throw new TypeError("The scope must cover the requested target.");
      }
    }
    const existing = this.grantsFor(subject, capability)
      .find((grant) => grant.mode === mode && grant.scope === scope);
    if (existing) return existing;

    const grant: PermissionGrant = {
      id: randomUUID(), subject, capability, scope, mode, createdAt: this.now().toISOString(), useCount: 0,
    };
    this.db.sqlite.prepare(
      `INSERT INTO permission_grants (id, subject_kind, subject_id, capability, scope, mode, created_at, last_used_at, use_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 0)`,
    ).run(grant.id, subject.kind, subject.id, capability, scope, mode, grant.createdAt);
    const reason = mode === "deny"
      ? `Denied ${subjectLabel(subject)} ${capability} ${scope === "*" ? "everything" : scope}.`
      : mode === "always"
        ? `Allowed ${subjectLabel(subject)} ${capability} ${scope} until revoked.`
        : `Allowed ${subjectLabel(subject)} ${capability} ${target} once.`;
    this.recordAudit({ event: "granted", subject, capability, target, scope, mode, grantId: grant.id, decision: mode === "deny" ? "deny" : "allow", reason, actor });
    return grant;
  }

  get(id: string): PermissionGrant | undefined {
    const row = this.db.sqlite.prepare("SELECT * FROM permission_grants WHERE id = ?").get(id);
    return row ? grantFromRow(row) : undefined;
  }

  /** Every grant, or those of one subject and capability. Newest first. */
  list(filter: PermissionFilter = {}): PermissionGrant[] {
    const clauses: string[] = [];
    const values: string[] = [];
    if (filter.subject !== undefined) {
      const subject = checkSubject(filter.subject);
      clauses.push("subject_kind = ? AND subject_id = ?");
      values.push(subject.kind, subject.id);
    }
    if (filter.capability !== undefined) {
      clauses.push("capability = ?");
      values.push(cleanCapability(filter.capability));
    }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    return (this.db.sqlite.prepare(`SELECT * FROM permission_grants ${where} ORDER BY created_at DESC, rowid DESC`)
      .all(...values) as Row[]).map(grantFromRow);
  }

  /** Removes one grant. The next matching request asks again. */
  revoke(id: string, actor?: string): boolean {
    const grant = this.get(id);
    if (!grant) return false;
    this.db.sqlite.prepare("DELETE FROM permission_grants WHERE id = ?").run(id);
    const cleanActor = actor === undefined ? undefined : cleanText(actor, "The actor", MAX_ACTOR);
    this.recordAudit({
      event: "revoked", subject: grant.subject, capability: grant.capability, scope: grant.scope, mode: grant.mode,
      grantId: grant.id, decision: "deny", reason: `Revoked ${subjectLabel(grant.subject)} ${grant.capability} ${grant.scope}.`, actor: cleanActor,
    });
    return true;
  }

  /** Clears every grant for every subject. */
  resetAll(actor?: string): number {
    const count = this.list().length;
    this.db.sqlite.prepare("DELETE FROM permission_grants").run();
    const cleanActor = actor === undefined ? undefined : cleanText(actor, "The actor", MAX_ACTOR);
    this.recordAudit({ event: "reset", reason: `Reset all permissions (${count} grants removed).`, actor: cleanActor });
    return count;
  }

  /** The permission audit log: grants, denials and uses, newest first. */
  listAudit(limit = 100): PermissionAuditEntry[] {
    const bounded = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), MAX_AUDIT_LIMIT) : 100;
    return (this.db.sqlite.prepare("SELECT * FROM permission_audit ORDER BY rowid DESC LIMIT ?").all(bounded) as Row[]).map(auditFromRow);
  }

  private grantsFor(subject: PermissionSubject, capability: PermissionCapability): PermissionGrant[] {
    return (this.db.sqlite.prepare(
      `SELECT * FROM permission_grants WHERE subject_kind = ? AND subject_id = ? AND capability = ? ORDER BY created_at DESC, rowid DESC`,
    ).all(subject.kind, subject.id, capability) as Row[]).map(grantFromRow);
  }

  private recordAudit(input: Omit<PermissionAuditEntry, "id" | "at"> & { at?: string }): void {
    const id = randomUUID();
    const at = this.now().toISOString();
    const reason = input.reason.length > MAX_REASON ? input.reason.slice(0, MAX_REASON) : input.reason;
    this.db.sqlite.prepare(
      `INSERT INTO permission_audit (id, at, event, subject_kind, subject_id, capability, target, scope, mode, grant_id, decision, reason, actor)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, at, input.event, input.subject?.kind ?? null, input.subject?.id ?? null, input.capability ?? null,
      input.target ?? null, input.scope ?? null, input.mode ?? null, input.grantId ?? null, input.decision ?? null,
      reason, input.actor ?? null,
    );
  }
}
