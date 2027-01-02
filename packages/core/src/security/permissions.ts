import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { scrubSecrets } from "./scrubSecrets.js";

// Permissions center — core model (#188). One place that remembers what an MCP server, skill, connector or agent was
// allowed to do, for how long, and when it last did it. Everything stays in One DB. Nothing here sends anything out.
//
// This file is the storage and the decision rule only. A caller that runs a tool asks `evaluate()` before it acts and
// records the user's answer with `decide()`. The provenance gate (`provenanceGate.ts`) still runs beside it: content
// from tools, web pages and messages is data, and a permission never turns untrusted content into an instruction.
//
// What a feature has a switch of its own for, such as a tool of an MCP server or a connected chat, stays with that switch.
// Only its log is here, so that there is one record of everything that was allowed, refused, taken back and used.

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
 * Only in the log, and no rule allows them. `change_solum`, of an agent over MCP: one change in this workspace, `create_record`, `change_record`,
 * `settings_change` or `run_job:<job>`. `device_right`, of a paired device: one right that the user gave it later or took away.
 */
export type LoggedCapability = PermissionCapability | "change_solum" | "device_right";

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

/** `began` is when Solum first looked at the switches of the features, and `found` each one that was on then. Nobody knows since when. */
export const PERMISSION_AUDIT_EVENTS = ["granted", "denied", "used", "revoked", "reset", "began", "found"] as const;
export type PermissionAuditEvent = typeof PERMISSION_AUDIT_EVENTS[number];

/** Of a feature. `on` is for what has no question of its own. `off` is something that is switched off as a whole, but keeps what it was allowed. */
export type PermissionLevel = "off" | "ask" | "on" | "free";
/** `model` is one that uses tools in a chat or a meeting. `solum` stands for what Solum changed by itself, such as after a restore. */
export type PermissionActor = "user" | "model" | "mcp_http" | "mcp_stdio" | "inbox" | "device" | "solum";
const HEIGHT: Record<PermissionLevel, number> = { off: 0, ask: 1, on: 2, free: 2 };
/** On unless somebody switches it off. A log that is older than its place in the list finds it so later, and nobody has allowed it on that day. */
const FROM_THE_START: ReadonlySet<string> = new Set(["web"]);

/** A switch of a feature. What comes before the first colon of `id` is its area, and the rest names it there. */
export interface FeaturePermission {
  id: string;
  /** Of a server, a tool or a messenger. Never what was asked, sent or answered. */
  name: string;
  level: PermissionLevel;
}

/** For the app. `name` is that of the feature, or the id of the subject of a rule in this store. */
export interface PermissionLogEntry {
  number: number;
  at: string;
  event: PermissionAuditEvent;
  subject: string;
  name: string;
  /** What it was from then on. */
  level?: PermissionLevel | PermissionMode;
  /** Of a rule in this store, or of a change that an agent asked for: what it is about. */
  capability?: LoggedCapability;
  target?: string;
  /** Of a yes to something that goes on: when it ends by itself. */
  until?: string;
  by?: string;
}

export interface PermissionAuditEntry {
  id: string;
  at: string;
  event: PermissionAuditEvent;
  /** For a switch of a feature, `kind` is its area and `target` its name, and there is no capability. */
  subject?: { kind: string; id: string };
  capability?: LoggedCapability;
  target?: string;
  scope?: string;
  mode?: PermissionMode | PermissionLevel;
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
CREATE INDEX IF NOT EXISTS idx_permission_audit_event ON permission_audit(event, subject_kind, subject_id);
`;

type Row = Record<string, unknown>;
const MAX_ID = 200, MAX_TARGET = 1000, MAX_ACTOR = 200, MAX_REASON = 500, MAX_AUDIT_LIMIT = 500;
/** How many uses, and how many refusals, stay for each kind of subject. So nobody pushes out what others did by doing a lot. */
export const PERMISSION_LOG_KEPT = 1000;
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
      subject: { kind: row.subject_kind as string, id: row.subject_id as string },
    }),
    ...(row.capability !== null && { capability: row.capability as LoggedCapability }),
    ...(row.target !== null && { target: row.target as string }),
    ...(row.scope !== null && { scope: row.scope as string }),
    ...(row.mode !== null && { mode: row.mode as PermissionMode | PermissionLevel }),
    ...(row.grant_id !== null && { grantId: row.grant_id as string }),
    ...(row.decision !== null && { decision: row.decision as PermissionDecision }),
    reason: row.reason as string,
    ...(row.actor !== null && { actor: row.actor as string }),
  };
}

const partsOf = (id: string) => { const at = id.indexOf(":"); return at < 0 ? { kind: id, id: "" } : { kind: id.slice(0, at), id: id.slice(at + 1) }; };
const idOf = (kind: unknown, id: unknown) => (id ? `${kind}:${id}` : `${kind ?? ""}`);

/** For showing and for the log: what looks like a key goes, and so does the value of an option or a variable that is called like one. */
export const withoutSecrets = (text: string): string =>
  scrubSecrets(text.replace(/(--?[\w-]*(?:key|token|secret|pass|auth|credential)[\w-]*(?:=|\s+)|\b\w*(?:key|token|secret|passw|credential)\w*=)(?:"[^"]*"|'[^']*'|[^\s"']+)/gi, "$1[redacted]"));

/**
 * What was allowed is written down without what looks like a key, because a command can hold one and nobody decides by the log.
 * Granted, revoked and found stay for good, because they say since when something is as it is. The last use by each of them stays, too.
 */
function writeAudit(sqlite: OneDb["sqlite"], at: string, input: Omit<PermissionAuditEntry, "id" | "at">): void {
  const { event, subject, capability, mode, grantId, decision, actor } = input, clean = (text: string | undefined) => (text === undefined ? null : withoutSecrets(text));
  sqlite.prepare(
    `INSERT INTO permission_audit (id, at, event, subject_kind, subject_id, capability, target, scope, mode, grant_id, decision, reason, actor)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(), at, event, subject?.kind ?? null, subject?.id ?? null, capability ?? null, clean(input.target), clean(input.scope), mode ?? null,
    grantId ?? null, decision ?? null, clean(input.reason)!.slice(0, MAX_REASON), actor ?? null,
  );
  if (event !== "used" && event !== "denied") return;
  sqlite.prepare(`DELETE FROM permission_audit AS old WHERE event = ?1 AND subject_kind = ?2
    AND rowid <= (SELECT rowid FROM permission_audit WHERE event = ?1 AND subject_kind = ?2 ORDER BY rowid DESC LIMIT 1 OFFSET ?3)
    AND EXISTS (SELECT 1 FROM permission_audit WHERE event = ?1 AND subject_kind = ?2 AND subject_id = old.subject_id AND actor IS old.actor AND rowid > old.rowid)`)
    .run(event, subject!.kind, PERMISSION_LOG_KEPT);
}

const hasGrants = (sqlite: OneDb["sqlite"]) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'permission_grants'").get();
/** The standing refusals of a workspace that no engine has open. */
export const refusalsIn = (sqlite: OneDb["sqlite"]): PermissionGrant[] =>
  hasGrants(sqlite) ? sqlite.prepare("SELECT * FROM permission_grants WHERE mode = 'deny'").all().map(grantFromRow) : [];

/** After a restore: a yes counts only where it was given, so none of a backup does. Its refusals stay, together with those of `now`. */
export function restorePermissions(sqlite: OneDb["sqlite"], now: PermissionGrant[], at = new Date().toISOString()): void {
  if (!now.length && !hasGrants(sqlite)) return;
  sqlite.exec(TABLE);
  for (const row of sqlite.prepare("DELETE FROM permission_grants WHERE mode <> 'deny' RETURNING *").all()) {
    const { id: grantId, subject, capability, scope, mode } = grantFromRow(row);
    writeAudit(sqlite, at, { event: "revoked", subject, capability, scope, mode, grantId, decision: "deny", reason: `Revoked ${subjectLabel(subject)} ${capability} ${scope} after a restore.`, actor: "solum" });
  }
  const known = new Set(refusalsIn(sqlite).map(({ subject, capability, scope }) => JSON.stringify([subject, capability, scope])));
  const add = sqlite.prepare("INSERT INTO permission_grants (id, subject_kind, subject_id, capability, scope, mode, created_at) VALUES (?, ?, ?, ?, ?, 'deny', ?)");
  for (const { subject, capability, scope, createdAt } of now) if (!known.has(JSON.stringify([subject, capability, scope]))) add.run(randomUUID(), subject.kind, subject.id, capability, scope, createdAt);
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

  /** Every grant, or those of one subject and capability. Newest first. One for something that this version does not know allows nothing, so it is left out. */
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
      .all(...values) as Row[]).filter(({ capability }) => isCapability(capability)).map(grantFromRow);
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

  private recordAudit(input: Omit<PermissionAuditEntry, "id" | "at">): void {
    writeAudit(this.db.sqlite, this.now().toISOString(), input);
  }

  /** A feature was used through its own switch, or the user or that switch refused it. */
  noteFeature(event: "used" | "denied", { id, name }: Pick<FeaturePermission, "id" | "name">, by: PermissionActor): void {
    this.recordAudit({ event, subject: partsOf(id), target: name.slice(0, 300), decision: event === "used" ? "allow" : "deny", reason: `The switch of the feature ${event === "used" ? "allowed" : "refused"} it.`, actor: by });
  }

  /**
   * The answer of the user to what an agent asked for. It makes no rule. The agent is the way that it came and what it calls itself. A yes counts once,
   * or `until` a moment when it gives a right that goes on, which is in `scope` then.
   */
  noteAnswer(yes: boolean, agent: string, target: string, until?: string): void {
    this.recordAudit({ event: yes ? "granted" : "denied", subject: { kind: "agent", id: agent }, capability: "change_solum", target, ...(yes && (until ? { scope: until } : { mode: "once" })), decision: yes ? "allow" : "deny", reason: `${yes ? "Allowed" : "Refused"} agent ${agent} ${target}${yes && until ? ` until ${until}` : " once"}.`, actor: "user" });
  }

  /** One right of a paired device, after its pairing. It has no capability of a rule, so `follow` leaves it alone. */
  noteDeviceRight(on: boolean, { id, name }: { id: string; name: string }, right: string): void {
    this.recordAudit({ event: on ? "granted" : "revoked", subject: { kind: "device", id }, capability: "device_right", target: name, scope: right, decision: on ? "allow" : "deny", reason: `The right ${right} of a device is ${on ? "on" : "off"}.`, actor: "user" });
  }

  /**
   * A brokered connection decision (#521): only the agent, connector, service, action and verdict. The connector
   * broker builds the draft with `buildConnectionAuditEntry`; nothing here accepts a message body, a token or a secret.
   */
  noteConnection(draft: {
    event: "granted" | "revoked" | "used" | "denied";
    subject: { kind: "connector"; id: string };
    target: string;
    actor: string;
    decision: "allow" | "deny" | "ask";
    reason: string;
    grantId?: string;
  }): void {
    if (!draft || typeof draft !== "object") throw new TypeError("A connection audit entry is required.");
    if (draft.subject?.kind !== "connector") throw new TypeError("A connection audit entry belongs to a connector.");
    if (!["granted", "revoked", "used", "denied"].includes(draft.event)) throw new TypeError("Unknown connection audit event.");
    if (!["allow", "deny", "ask"].includes(draft.decision)) throw new TypeError("Unknown connection audit decision.");
    const subject = checkSubject(draft.subject);
    const target = cleanText(draft.target, "The target", MAX_TARGET);
    const actor = cleanText(draft.actor, "The actor", MAX_ACTOR);
    const reason = cleanText(draft.reason, "The reason", MAX_REASON);
    this.recordAudit({
      event: draft.event as PermissionAuditEvent,
      subject,
      target,
      decision: draft.decision as PermissionDecision,
      reason,
      actor,
      ...(draft.grantId !== undefined && { grantId: cleanText(draft.grantId, "The grant id", MAX_ID) }),
    });
  }

  /** The connector broker's entries in the permission audit log (#521), newest first. */
  listConnectionAudit(limit = 100): PermissionAuditEntry[] {
    const bounded = Number.isFinite(limit) ? Math.min(Math.max(Math.trunc(limit), 1), MAX_AUDIT_LIMIT) : 100;
    return (this.db.sqlite.prepare("SELECT * FROM permission_audit WHERE subject_kind = 'connector' ORDER BY rowid DESC LIMIT ?").all(bounded) as Row[]).map(auditFromRow);
  }

  /**
   * One Memory Forest read or proposal that the per-agent grant of #524 allowed or refused: the agent that asked, the tool, the
   * grant's scope and the decision. Never the page or what is in it. It is only in the log (capability `read_files`):
   * no rule is made, and `list()` and `evaluate()` never read it.
   */
  noteForestRead(event: "used" | "denied", agent: string, { tool, scope, reason, by }: { tool: string; scope?: string; reason?: string; by: PermissionActor }): void {
    const id = agent.slice(0, MAX_ID), decision = event === "used" ? "allow" : "deny";
    this.recordAudit({
      event, subject: { kind: "agent", id }, capability: "read_files", target: tool.slice(0, MAX_TARGET),
      ...(scope !== undefined && { scope: scope.slice(0, MAX_TARGET) }), decision,
      reason: reason?.slice(0, MAX_REASON) ?? `The Memory Forest grant of agent ${id} ${decision === "allow" ? "allowed" : "refused"} the read.`,
      actor: by,
    });
  }

  /** What the log has said last about each switch of a feature, and since when. Nobody asks this what is allowed. */
  noted(): Map<string, FeaturePermission & { at: string; before: boolean }> {
    return new Map(this.db.sqlite.prepare(`SELECT * FROM permission_audit WHERE rowid IN
      (SELECT max(rowid) FROM permission_audit WHERE event IN ('granted', 'revoked', 'found') AND capability IS NULL GROUP BY subject_kind, subject_id)`).all().map((row) => {
      const id = idOf(row.subject_kind, row.subject_id);
      return [id, { id, name: row.target as string, level: row.mode as PermissionLevel, at: row.at as string, before: row.event === "found" }];
    }));
  }

  /** Writes down which switches of features are another than the last time. The first time there is nothing to hold them against. */
  follow(current: readonly FeaturePermission[], by: PermissionActor): void {
    const changes = () => {
      const noted = this.noted(), now = new Set(current.map(({ id }) => id)), was = (id: string) => noted.get(id)?.level ?? "off";
      return [
        ...current.filter(({ id, level }) => level !== was(id)).map((item) => ({ ...item, event: by === "solum" && FROM_THE_START.has(item.id) && !noted.has(item.id) ? "found" as const : HEIGHT[item.level] > HEIGHT[was(item.id)] ? "granted" as const : "revoked" as const })),
        ...[...noted.values()].filter(({ id, level }) => level !== "off" && !now.has(id)).map(({ id, name }) => ({ id, name, level: "off" as const, event: "revoked" as const })),
      ];
    };
    // Most of the time nothing is new, and then nobody has to wait for the database.
    if (this.began() && !changes().length) return;
    this.db.transaction(() => {
      const first = !this.began(), at = this.now().toISOString(), add = (input: Parameters<typeof writeAudit>[2]) => writeAudit(this.db.sqlite, at, input);
      if (first) add({ event: "began", reason: "Solum writes down from now on what is allowed and used.", actor: "solum" });
      for (const { id, name, level, event } of first ? current.map((item) => ({ ...item, event: "found" as const })) : changes()) {
        add({ event, subject: partsOf(id), target: name.slice(0, 300), mode: level, reason: `The switch of the feature is ${level}.`, actor: by });
      }
    });
  }

  /** When Solum began to write down what the features allow. */
  began(): string | undefined {
    return this.db.sqlite.prepare("SELECT at FROM permission_audit WHERE event = 'began' LIMIT 1").get()?.at as string | undefined;
  }

  /** The last use through a switch of a feature: of one, of all whose id begins like that, or by one way in. */
  lastUse(where: { id: string } | { under: string } | { by: PermissionActor }): string | undefined {
    const { kind, id } = partsOf("id" in where ? where.id : "under" in where ? where.under : "");
    const [sql, values] = "by" in where ? ["actor = ?", [where.by]] : "id" in where ? ["subject_kind = ? AND subject_id = ?", [kind, id]] : ["subject_kind = ?1 AND substr(subject_id, 1, length(?2)) = ?2", [kind, id]];
    return this.db.sqlite.prepare(`SELECT at FROM permission_audit WHERE event = 'used' AND capability IS NULL AND ${sql} ORDER BY rowid DESC LIMIT 1`).get(...values)?.at as string | undefined;
  }

  /** The whole log for the app, newest first. What was there when it began is in the list of what is allowed. */
  history({ before, limit = 50 }: { before?: number; limit?: number } = {}): { entries: PermissionLogEntry[]; next?: number } {
    const rows = this.db.sqlite.prepare("SELECT rowid AS number, * FROM permission_audit WHERE event NOT IN ('began', 'found') AND (?1 IS NULL OR rowid < ?1) ORDER BY rowid DESC LIMIT ?2").all(before ?? null, limit + 1);
    const entries = rows.slice(0, limit).map((row): PermissionLogEntry => {
      const { at, event, subject, capability, target, scope, mode, actor } = auditFromRow(row);
      return {
        number: row.number as number, at, event, subject: subject ? idOf(subject.kind, subject.id) : "", name: (capability && capability !== "device_right" ? subject?.id : target) ?? "",
        ...(mode && { level: mode }), ...(capability && { capability, target: capability === "device_right" ? scope : target ?? scope }), ...(capability === "change_solum" && event === "granted" && scope && { until: scope }), ...(actor && { by: actor }),
      };
    });
    return { entries, ...(rows.length > limit && { next: entries.at(-1)!.number }) };
  }
}
