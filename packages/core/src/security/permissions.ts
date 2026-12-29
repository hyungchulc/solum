import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";

// Permissions center — core model (#188). One place that remembers what an MCP server, skill, connector or agent was
// allowed to do, for how long, and when it last did it. Everything stays in One DB. Nothing here sends anything out.
//
// This file is the storage and the decision rule only. A caller that runs a tool asks `evaluate()` before it acts and
// records the user's answer with `decide()`. The provenance gate (`provenanceGate.ts`) still runs beside it: content
// from tools, web pages and messages is data, and a permission never turns untrusted content into an instruction.

const SUBJECT_KINDS = ["mcp_server", "skill", "connector", "agent"] as const;
export const PERMISSION_SUBJECT_KINDS = SUBJECT_KINDS;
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
   * What the subject wants to reach: an absolute folder (read_files, write_files), a host name (network), a
   * one-line command (run_commands) or `<action>:<target>` for an outside action (for example `email:amy@example.com`).
   */
  target: string;
  /** Who is asking, for the audit entry. */
  actor?: string;
}

export interface PermissionGrant {
  id: string;
  subject: PermissionSubject;
  capability: PermissionCapability;
  /** The absolute folder prefix, host (optionally `*.host`), exact command or exact outside action the grant covers. */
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
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const OUTSIDE_TARGET = /^[a-z][a-z0-9_.-]{0,63}:(.+)$/;
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

const isSubjectKind = (value: unknown): value is PermissionSubjectKind =>
  (SUBJECT_KINDS as readonly unknown[]).includes(value);
const isCapability = (value: unknown): value is PermissionCapability =>
  (PERMISSION_CAPABILITIES as readonly unknown[]).includes(value);
const isOutside = (capability: PermissionCapability) => OUTSIDE_CAPABILITIES.includes(capability);

function cleanText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  if (CONTROL_CHARS.test(value)) throw new TypeError(`${field} must not contain control characters.`);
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
 * Canonical absolute folder path: forward slashes, no trailing slash (a drive root keeps `C:/`), no empty segment,
 * no `.` or `..` segment and no wildcard. Leading/trailing whitespace is refused rather than trimmed, a POSIX path
 * containing a backslash is refused as ambiguous (a backslash is only a separator in a Windows drive path), and a
 * path with a Windows drive letter is compared without case. A relative path or a UNC path is refused.
 */
function normalizePath(value: unknown, field: string): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  if (!value) throw new TypeError(`${field} must not be empty.`);
  if (value.length > MAX_TARGET) throw new TypeError(`${field} must be at most ${MAX_TARGET} characters.`);
  if (value !== value.trim()) throw new TypeError(`${field} must not start or end with whitespace.`);
  if (CONTROL_CHARS.test(value)) throw new TypeError(`${field} must not contain control characters.`);
  if (value.includes("*") || value.includes("?")) throw new TypeError(`${field} must not contain wildcards.`);
  const windows = /^[A-Za-z]:/.test(value);
  let path: string;
  if (windows) {
    if (!/^[A-Za-z]:[\\/]/.test(value)) throw new TypeError(`${field} must be a drive path such as C:/folder.`);
    path = value.toLowerCase().replace(/\\/g, "/");
  } else {
    if (value.includes("\\")) throw new TypeError(`${field} must not contain backslashes; write a POSIX path with /.`);
    if (!value.startsWith("/")) throw new TypeError(`${field} must be an absolute path.`);
    path = value;
  }
  if (path.includes("//")) throw new TypeError(`${field} must not contain an empty path segment.`);
  // A drive root (`c:/`) and the POSIX root (`/`) keep their trailing slash so normalizing them again is a no-op.
  if (path.length > 1 && path.endsWith("/") && !/^[a-z]:\/$/.test(path)) path = path.replace(/\/+$/, "");
  if (path.split("/").some((segment) => segment === "." || segment === "..")) {
    throw new TypeError(`${field} must not contain . or .. segments.`);
  }
  if (windows) {
    // Windows strips trailing dots/spaces, treats `name:stream` as an alternate data stream and reserves device names.
    for (const segment of path.slice(2).split("/")) {
      if (!segment) continue;
      if (segment.includes(":")) throw new TypeError(`${field} must not contain a colon segment.`);
      if (segment.endsWith(".") || segment.endsWith(" ")) throw new TypeError(`${field} must not have a segment ending in a dot or space.`);
      if (WINDOWS_RESERVED.test(segment)) throw new TypeError(`${field} must not use a reserved device name.`);
    }
  }
  return path;
}

/**
 * A lower-case host name without scheme, path, credentials or wildcard; an optional `:port` (1–65535) is checked and
 * dropped. Bracketed IPv6 literals must be plain hexadecimal and colons.
 */
function normalizeHost(value: string, field: string): string {
  if (/\s/.test(value)) throw new TypeError(`${field} must be a host name.`);
  let host = value.toLowerCase();
  if (host.includes("/") || host.includes("@") || host.includes("?") || host.includes("#") || host.includes("\\")) {
    throw new TypeError(`${field} must be a host name without a scheme, path or user name.`);
  }
  if (host.includes("*")) throw new TypeError(`${field} must not contain wildcards.`);
  if (host.startsWith("[")) {
    if (!/^\[[0-9a-f:.]+\]$/.test(host) || host.length > 45) throw new TypeError(`${field} must be a host name.`);
    return host;
  }
  const colon = host.lastIndexOf(":");
  if (colon >= 0) {
    const port = host.slice(colon + 1);
    host = host.slice(0, colon);
    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new TypeError(`${field} has an invalid port.`);
  }
  if (host.endsWith(".")) host = host.slice(0, -1);
  if (host.length === 0 || host.length > 253) throw new TypeError(`${field} must be a host name of at most 253 characters.`);
  if (host.split(".").some((label) => !HOST_LABEL.test(label))) throw new TypeError(`${field} must be a host name.`);
  return host;
}

function normalizeTarget(capability: PermissionCapability, value: unknown): string {
  if (capability === "read_files" || capability === "write_files") return normalizePath(value, "The target");
  const text = cleanText(value, "The target", MAX_TARGET);
  if (text === "*") throw new TypeError("The target must be an exact folder, host, command or action.");
  if (capability === "network") return normalizeHost(text, "The target");
  if (capability === "run_commands") {
    if (/[\r\n]/.test(text)) throw new TypeError("A command target must be one line.");
    return text;
  }
  if (isOutside(capability)) {
    if (/[*?]/.test(text)) throw new TypeError("An outside action target must be exact, without wildcards.");
    const match = OUTSIDE_TARGET.exec(text);
    if (!match || !match[1] || !match[1].trim()) {
      throw new TypeError("An outside action target must be <action>:<target>, for example email:amy@example.com.");
    }
    return text;
  }
  return text;
}

function cleanScope(capability: PermissionCapability, scope: unknown, target: string, mode: PermissionMode): string {
  if (typeof scope !== "string") throw new TypeError("The scope must be text.");
  if (scope === "*") {
    if (mode === "always" && isOutside(capability)) {
      throw new TypeError("An outside action can only be allowed for its exact action and target, never with *.");
    }
    return "*";
  }
  if (capability === "read_files" || capability === "write_files") return normalizePath(scope, "The scope");
  if (capability === "network") {
    if (scope !== scope.trim() || !scope) throw new TypeError("The scope must not be empty or start or end with whitespace.");
    const lowered = scope.toLowerCase();
    if (lowered.startsWith("*.")) return "*." + normalizeHost(lowered.slice(2), "The scope");
    return normalizeHost(lowered, "The scope");
  }
  const raw = cleanText(scope, "The scope", MAX_TARGET);
  if (capability === "run_commands" && /[\r\n]/.test(raw)) throw new TypeError("A command scope must be one line.");
  if (isOutside(capability) && (raw !== target || /[*?]/.test(raw))) {
    throw new TypeError("An outside action can only be allowed for its exact action and target.");
  }
  return raw;
}

/** Whether a grant scope covers a request target. Every target is already canonical. */
function scopeCovers(capability: PermissionCapability, scope: string, target: string): boolean {
  if (scope === "*") return true;
  if (capability === "read_files" || capability === "write_files") {
    const prefix = scope.endsWith("/") ? scope : scope + "/";
    return target === scope || target.startsWith(prefix);
  }
  if (capability === "network") {
    if (scope.startsWith("*.")) {
      const base = scope.slice(2);
      return target.endsWith("." + base) && target !== base;
    }
    return target === scope;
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
 * Every mutation and its audit entry share one transaction, so a failed write leaves neither behind.
 */
export class PermissionStore {
  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(TABLE);
  }

  /**
   * Decides a request without asking the person: a standing deny wins, then a matching `once` grant, then a matching
   * standing allow. Anything else is `ask`, and the caller shows the prompt with the exact capability and target.
   * Spending a `once` grant checks that exactly one row was deleted; if it could not be spent the request is `ask`
   * rather than allowed again. An allowance or refusal writes its audit entry in the same transaction.
   */
  evaluate(request: PermissionRequest): PermissionEvaluation {
    const subject = checkSubject(request?.subject);
    const capability = cleanCapability(request?.capability);
    const target = normalizeTarget(capability, request?.target);
    const actor = request?.actor === undefined ? undefined : cleanText(request.actor, "The actor", MAX_ACTOR);
    const clean: PermissionRequest = { subject, capability, target, ...(actor !== undefined && { actor }) };

    return this.db.transaction(() => {
      const grants = this.grantsFor(subject, capability);
      const deny = grants.find((grant) => grant.mode === "deny" && scopeCovers(capability, grant.scope, target));
      if (deny) {
        const reason = `Denied: ${subjectLabel(subject)} may not ${capability} ${target}. A standing deny rule covers it.`;
        this.recordAudit({ event: "denied", subject, capability, target, scope: deny.scope, mode: "deny", grantId: deny.id, decision: "deny", reason, actor });
        return { decision: "deny", reason, request: clean, grantId: deny.id };
      }

      // A `once` grant is always tried before a standing allow, whichever was created first. A `once` grant covers
      // only its exact target (never a child folder or another host); a standing allow covers its scope.
      const matching = grants
        .filter((grant) => grant.mode !== "deny" && (grant.mode === "once" ? grant.scope === target : scopeCovers(capability, grant.scope, target)))
        .sort((a, b) => (a.mode === "once" ? 0 : 1) - (b.mode === "once" ? 0 : 1));
      const allow = matching[0];
      if (allow) {
        if (allow.mode === "once") {
          const { changes } = this.db.sqlite.prepare("DELETE FROM permission_grants WHERE id = ? AND mode = 'once'").run(allow.id);
          if (Number(changes) !== 1) {
            return { decision: "ask", reason: `The allow-once grant for ${subjectLabel(subject)} ${capability} ${target} could not be spent. Ask again.`, request: clean };
          }
        } else {
          this.db.sqlite.prepare("UPDATE permission_grants SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?")
            .run(this.now().toISOString(), allow.id);
        }
        const reason = allow.mode === "once"
          ? `Allowed once: ${subjectLabel(subject)} may ${capability} ${target}.`
          : `Allowed: ${subjectLabel(subject)} may ${capability} ${target} under a standing rule.`;
        this.recordAudit({ event: "used", subject, capability, target, scope: allow.scope, mode: allow.mode, grantId: allow.id, decision: "allow", reason, actor });
        return { decision: "allow", reason, request: clean, grantId: allow.id, ...(allow.mode === "once" && { consumedOnce: true }) };
      }

      const reason = isOutside(capability)
        ? `${subjectLabel(subject)} asks to ${capability} ${target}. Outside actions always ask unless a standing rule names this exact action and target.`
        : `${subjectLabel(subject)} asks to ${capability} ${target}. Nothing covers it yet.`;
      return { decision: "ask", reason, request: clean };
    });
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

    return this.db.transaction(() => {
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
    });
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

  /** Removes one grant. The next matching request asks again. The actor is checked before anything changes. */
  revoke(id: string, actor?: string): boolean {
    const cleanId = cleanText(id, "The grant id", MAX_ID);
    const cleanActor = actor === undefined ? undefined : cleanText(actor, "The actor", MAX_ACTOR);
    return this.db.transaction(() => {
      const grant = this.get(cleanId);
      if (!grant) return false;
      this.db.sqlite.prepare("DELETE FROM permission_grants WHERE id = ?").run(cleanId);
      this.recordAudit({
        event: "revoked", subject: grant.subject, capability: grant.capability, scope: grant.scope, mode: grant.mode,
        grantId: grant.id, decision: "deny", reason: `Revoked ${subjectLabel(grant.subject)} ${grant.capability} ${grant.scope}.`, actor: cleanActor,
      });
      return true;
    });
  }

  /** Clears every grant for every subject. The actor is checked before anything changes. */
  resetAll(actor?: string): number {
    const cleanActor = actor === undefined ? undefined : cleanText(actor, "The actor", MAX_ACTOR);
    return this.db.transaction(() => {
      const count = this.list().length;
      this.db.sqlite.prepare("DELETE FROM permission_grants").run();
      this.recordAudit({ event: "reset", reason: `Reset all permissions (${count} grants removed).`, actor: cleanActor });
      return count;
    });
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
