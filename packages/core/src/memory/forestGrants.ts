import type { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import type { MemoryLayer } from "../types.js";
import { showableAgentId } from "./forestAgentName.js";
import { validatePath } from "./memoryForest.js";

/**
 * Per-agent read permission for the Memory Forest (#524). A cloud agent (Pickle, Muse, a named MCP client or a local
 * CLI agent) reads Memory Forest pages only while the user has explicitly said yes to that agent, for one scope
 * (`all`, a list of folders, of tags, or of layers) and in one mode (`read-only` or `propose`). Nothing is allowed by
 * default: a missing, switched-off, revoked or expired grant closes memory, and every check reads the database again
 * so that a revoke takes effect before the next read, also for a read that is already waiting.
 *
 * This file is the store and the enforcement rule only. The daemon calls `authorize` / `assertAllowed` before
 * `memory_read`, `memory_search`, MCP memory resources and change notifications (#163/#398), and calls
 * `requestPrompt` when a new agent connects so that the user is asked once. A yes is a row in One DB of this
 * workspace, never exported or synced: a yes counts only on the device where it was given.
 *
 * The prompt follows the owner's direction of 2026-12-30: the agent asks first. `requestPrompt` records `asked` for
 * that agent so it is not asked a second time, and `declinePrompt` records `declined` so a declined agent is not
 * asked again until the user re-opens it (`reopenPrompt`) or grants it explicitly (`grant`).
 */
const TABLE = `
CREATE TABLE IF NOT EXISTS forest_read_grants (
  agent_id TEXT PRIMARY KEY,
  agent_name TEXT,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('all', 'folders', 'tags', 'layers')),
  scope_values TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('read-only', 'propose')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS forest_read_prompts (
  agent_id TEXT PRIMARY KEY,
  agent_name TEXT,
  state TEXT NOT NULL CHECK (state IN ('asked', 'declined')),
  asked_at TEXT NOT NULL,
  declined_at TEXT
);`;

export const FOREST_GRANT_SCOPES = ["all", "folders", "tags", "layers"] as const;
export type ForestGrantScopeKind = typeof FOREST_GRANT_SCOPES[number];
export const FOREST_GRANT_MODES = ["read-only", "propose"] as const;
export type ForestGrantMode = typeof FOREST_GRANT_MODES[number];
export const FOREST_PROMPT_STATES = ["asked", "declined"] as const;
export type ForestPromptState = typeof FOREST_PROMPT_STATES[number];
/** What an agent may do with a page: read it, or also propose a change (which still waits for the user's yes). */
export type ForestGrantAction = "read" | "propose";

/** The layers of a memory, from what stays for good to the notes of a day. `wiki` is every page outside of them. */
export const FOREST_LAYERS = ["xltm", "ltm", "mtm", "stm", "daily", "wiki"] as const satisfies readonly MemoryLayer[];

/** Where a grant applies. Folders and tags are relative to the Memory Forest; `all` covers every page. */
export type ForestGrantScope =
  | { kind: "all" }
  | { kind: "folders"; folders: string[] }
  | { kind: "tags"; tags: string[] }
  | { kind: "layers"; layers: MemoryLayer[] };

/** Why a prompt was not shown (or will not be shown again). */
export type ForestPromptBlock = "granted" | "asked" | "declined" | "revoked" | "disabled" | "name" | "full";

export interface ForestReadGrant {
  agentId: string;
  /** What the agent calls itself, for the screen. A name proves nothing by itself. */
  agentName?: string;
  enabled: boolean;
  scope: ForestGrantScope;
  mode: ForestGrantMode;
  createdAt: string;
  updatedAt: string;
  /** After this moment the grant closes by itself. */
  expiresAt?: string;
  revokedAt?: string;
}

export interface ForestPrompt {
  agentId: string;
  agentName?: string;
  state: ForestPromptState;
  askedAt: string;
  declinedAt?: string;
}

/** What the caller should show. `show` is true only when the one-time prompt is due (or was just recorded as asked). */
export interface ForestPromptDecision {
  show: boolean;
  state?: ForestPromptState;
  blockedBy?: ForestPromptBlock;
}

/** A page as a memory adapter lists or reads it. Tags may be given directly or read from a YAML front matter block. */
export interface ForestPage {
  /** Relative path inside the memory folder, as the adapter gives it (for example `02-ltm/projects/solum.md`). */
  path: string;
  /** Tags the page carries, when the index knows them. Missing means none, so a `tags` grant allows nothing. */
  tags?: readonly string[];
  /** The layer that the memory in use has the page in. Missing means none, so a `layers` grant allows nothing. */
  layer?: MemoryLayer;
  /** When `tags` is missing and content is given, tags are read from a front matter `tags:` block. */
  content?: string;
}

export interface ForestReadDecision {
  allowed: boolean;
  reason: string;
  grant?: ForestReadGrant;
}

/** Whether an agent has a grant that opens Memory Forest at all right now, before any page is looked at. */
export type ForestAccessState =
  | { active: true; grant: ForestReadGrant }
  | { active: false; state: "missing" | "revoked" | "disabled" | "expired"; grant?: ForestReadGrant };

/** Thrown by `assertAllowed` and `guardedRead`; carries no page content. */
export class ForestReadDeniedError extends Error {
  constructor(message: string, readonly agentId?: string, readonly path?: string) {
    super(message);
    this.name = "ForestReadDeniedError";
  }
}

export const FOREST_GRANT_LIMITS = {
  agent: 200, name: 200, value: 300, tag: 100, values: 200, path: 1000,
  /** Agents that wait for an answer at once. A name costs nothing, so one program could ask under any number of them. */
  asking: 20,
} as const;

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
// Memory page paths are POSIX relative paths (memoryForest.validatePath): no backslash, colon, control character,
// trailing dot or space in a segment. On top of that a scope never contains wildcards or Solum's own metadata.
const WILDCARD = /[*?]/;

type Row = Record<string, unknown>;

const normalize = (text: string) => text.normalize("NFC");
/** Identity key of a tag: NFC, without a leading #, lower case. */
export const tagKey = (tag: string) => normalize(tag).trim().replace(/^#/, "").toLowerCase();
/** A path is compared in NFC and without case, the same way names on macOS and Windows behave. */
const pathKey = (path: string) => normalize(path).toLowerCase();

function cleanText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  if (CONTROL_CHARS.test(value)) throw new TypeError(`${field} must not contain control characters.`);
  const clean = normalize(value).trim();
  if (!clean) throw new TypeError(`${field} must not be empty.`);
  if (clean.length > max) throw new TypeError(`${field} must be at most ${max} characters.`);
  return clean;
}

export function cleanAgentId(value: unknown): string {
  return cleanText(value, "The agent id", FOREST_GRANT_LIMITS.agent);
}

export function cleanAgentName(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new TypeError("The agent name must be text.");
  if (CONTROL_CHARS.test(value)) throw new TypeError("The agent name must not contain control characters.");
  const clean = normalize(value).trim();
  if (!clean) return undefined;
  if (clean.length > FOREST_GRANT_LIMITS.name) throw new TypeError(`The agent name must be at most ${FOREST_GRANT_LIMITS.name} characters.`);
  return clean;
}

/** Refuses `.` / `..` segments, also when a segment would decode to one or to a separator. */
function assertNoTraversal(parts: readonly string[], field: string): void {
  for (const part of parts) {
    if (part === "." || part === "..") throw new TypeError(`${field} must not contain . or .. segments.`);
    let decoded: string;
    try { decoded = decodeURIComponent(part); } catch { continue; }
    if (decoded === part) continue;
    const pieces = decoded.split(/[\\/]/);
    if (pieces.length > 1 || pieces.some((piece) => piece === "." || piece === "..")) {
      throw new TypeError(`${field} must not contain percent-encoded separators or traversal.`);
    }
  }
}

/** A relative Memory Forest page path: no traversal, no absolute path, no backslash, and only `.md` pages. */
export function cleanForestPagePath(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("A memory page path must be text.");
  if (!value || value.length > FOREST_GRANT_LIMITS.path) throw new TypeError(`A memory page path must be 1 to ${FOREST_GRANT_LIMITS.path} characters.`);
  if (CONTROL_CHARS.test(value)) throw new TypeError("A memory page path must not contain control characters.");
  if (value.includes("\\")) throw new TypeError("A memory page path must use forward slashes.");
  if (value.startsWith("/")) throw new TypeError("A memory page path must be relative to the memory folder.");
  if (value.includes("//")) throw new TypeError("A memory page path must not contain an empty segment.");
  const path = normalize(value);
  try { validatePath(path); } catch { throw new TypeError("A memory page path must have valid folder and file names."); }
  const parts = path.split("/");
  assertNoTraversal(parts, "A memory page path");
  if (parts.includes(".solum-meta")) throw new TypeError("A memory page path must not point into Solum's own metadata.");
  if (!path.toLowerCase().endsWith(".md")) throw new TypeError("A memory page path must end in .md.");
  return path;
}

function cleanFolder(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("A folder scope value must be text.");
  if (!value || value.length > FOREST_GRANT_LIMITS.value) throw new TypeError(`A folder scope value must be 1 to ${FOREST_GRANT_LIMITS.value} characters.`);
  if (value !== value.trim()) throw new TypeError("A folder scope value must not start or end with whitespace.");
  if (CONTROL_CHARS.test(value)) throw new TypeError("A folder scope value must not contain control characters.");
  if (value.includes("\\")) throw new TypeError("A folder scope value must use forward slashes.");
  if (value.startsWith("/") || value.endsWith("/")) throw new TypeError("A folder scope value must be relative, without a leading or trailing slash.");
  if (value.includes("//")) throw new TypeError("A folder scope value must not contain an empty segment.");
  if (WILDCARD.test(value)) throw new TypeError("A folder scope value must not contain wildcards.");
  const folder = normalize(value);
  try { validatePath(folder); } catch { throw new TypeError("A folder scope value must have valid folder names."); }
  const parts = folder.split("/");
  assertNoTraversal(parts, "A folder scope value");
  if (parts.includes(".solum-meta")) throw new TypeError("A folder scope value must not point into Solum's own metadata.");
  return folder;
}

function cleanTag(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("A tag scope value must be text.");
  if (CONTROL_CHARS.test(value)) throw new TypeError("A tag scope value must not contain control characters.");
  const tag = normalize(value).trim().replace(/^#/, "").trim();
  if (!tag) throw new TypeError("A tag scope value must not be empty.");
  if (tag.length > FOREST_GRANT_LIMITS.tag) throw new TypeError(`A tag scope value must be at most ${FOREST_GRANT_LIMITS.tag} characters.`);
  return tag;
}

function cleanScope(scope: unknown): ForestGrantScope {
  if (!scope || typeof scope !== "object") throw new TypeError("A scope is required.");
  const kind = (scope as { kind?: unknown }).kind;
  if (kind === "all") return { kind: "all" };
  if (kind === "folders") {
    const raw = (scope as { folders?: unknown }).folders;
    if (!Array.isArray(raw) || raw.length === 0) throw new TypeError("A folders scope needs at least one folder.");
    if (raw.length > FOREST_GRANT_LIMITS.values) throw new TypeError(`A scope may name at most ${FOREST_GRANT_LIMITS.values} folders.`);
    const folders = new Map<string, string>();
    for (const item of raw) { const folder = cleanFolder(item); if (!folders.has(pathKey(folder))) folders.set(pathKey(folder), folder); }
    return { kind: "folders", folders: [...folders.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, folder]) => folder) };
  }
  if (kind === "tags") {
    const raw = (scope as { tags?: unknown }).tags;
    if (!Array.isArray(raw) || raw.length === 0) throw new TypeError("A tags scope needs at least one tag.");
    if (raw.length > FOREST_GRANT_LIMITS.values) throw new TypeError(`A scope may name at most ${FOREST_GRANT_LIMITS.values} tags.`);
    const tags = new Map<string, string>();
    for (const item of raw) { const tag = cleanTag(item); if (!tags.has(tagKey(tag))) tags.set(tagKey(tag), tag); }
    return { kind: "tags", tags: [...tags.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, tag]) => tag) };
  }
  if (kind === "layers") {
    const raw = (scope as { layers?: unknown }).layers;
    if (!Array.isArray(raw) || raw.length === 0) throw new TypeError("A layers scope needs at least one layer.");
    if (!raw.every((item) => (FOREST_LAYERS as readonly unknown[]).includes(item))) throw new TypeError(`A layer must be one of: ${FOREST_LAYERS.join(", ")}.`);
    return { kind: "layers", layers: FOREST_LAYERS.filter((layer) => raw.includes(layer)) };
  }
  throw new TypeError(`The scope kind must be one of: ${FOREST_GRANT_SCOPES.join(", ")}.`);
}

function cleanMode(mode: unknown): ForestGrantMode {
  if (mode === undefined) return "read-only";
  if (mode !== "read-only" && mode !== "propose") throw new TypeError(`The mode must be one of: ${FOREST_GRANT_MODES.join(", ")}.`);
  return mode;
}

function cleanExpiresAt(value: unknown, at: Date): string | undefined {
  if (value === undefined || value === null) return undefined;
  let ms: number;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === "string" && value.trim()) ms = Date.parse(value.trim());
  else throw new TypeError("The expiry must be a date.");
  if (!Number.isFinite(ms)) throw new TypeError("The expiry must be a date.");
  if (ms <= at.getTime()) throw new TypeError("The expiry must be later than now.");
  return new Date(ms).toISOString();
}

/** Also for the screen and the log. */
export function scopeValues(scope: ForestGrantScope): string[] {
  return scope.kind === "all" ? [] : scope.kind === "folders" ? scope.folders : scope.kind === "tags" ? scope.tags : scope.layers;
}

function grantFromRow(row: Row): ForestReadGrant {
  let values: string[] = [];
  try { const parsed: unknown = JSON.parse(row.scope_values as string); if (Array.isArray(parsed)) values = parsed.filter((item): item is string => typeof item === "string"); } catch { values = []; }
  const kind = row.scope_kind as ForestGrantScopeKind;
  const scope: ForestGrantScope = kind === "all" ? { kind: "all" } : kind === "folders" ? { kind: "folders", folders: values }
    : kind === "layers" ? { kind: "layers", layers: FOREST_LAYERS.filter((layer) => values.includes(layer)) } : { kind: "tags", tags: values };
  return {
    agentId: row.agent_id as string,
    ...(row.agent_name !== null && row.agent_name !== undefined && { agentName: row.agent_name as string }),
    enabled: Number(row.enabled) === 1,
    scope, mode: row.mode as ForestGrantMode,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    ...(row.expires_at !== null && row.expires_at !== undefined && { expiresAt: row.expires_at as string }),
    ...(row.revoked_at !== null && row.revoked_at !== undefined && { revokedAt: row.revoked_at as string }),
  };
}

function promptFromRow(row: Row): ForestPrompt {
  return {
    agentId: row.agent_id as string,
    ...(row.agent_name !== null && row.agent_name !== undefined && { agentName: row.agent_name as string }),
    state: row.state as ForestPromptState,
    askedAt: row.asked_at as string,
    ...(row.declined_at !== null && row.declined_at !== undefined && { declinedAt: row.declined_at as string }),
  };
}

/** Whether a page path lies inside the grant's scope. Paths and tags are compared in NFC, without case. */
function scopeCovers(scope: ForestGrantScope, path: string, tags: readonly string[], layer?: MemoryLayer): boolean {
  if (scope.kind === "all") return true;
  if (scope.kind === "layers") return layer !== undefined && scope.layers.includes(layer);
  const key = pathKey(path);
  if (scope.kind === "folders") {
    return scope.folders.some((folder) => {
      const prefix = pathKey(folder);
      return key === prefix || key.startsWith(prefix + "/");
    });
  }
  const wanted = new Set(scope.tags.map(tagKey));
  return tags.some((tag) => wanted.has(tagKey(tag)));
}

/**
 * Tags of a page from a YAML front matter block (`tags: [a, b]`, `tags: a, b`, or a `- a` list below `tags:`).
 * A page without one has no tags. Kept small on purpose: reading a page is not how the scope is decided.
 */
export function tagsOfPage(content: string): string[] {
  const text = normalize(content).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!text.startsWith("---\n")) return [];
  const end = text.indexOf("\n---", 4);
  if (end < 0) return [];
  const lines = text.slice(4, end).split("\n");
  const found: string[] = [], seen = new Set<string>();
  const add = (raw: string) => {
    let tag = raw.trim().replace(/^["']|["']$/g, "").trim();
    if (tag.startsWith("#")) tag = tag.slice(1).trim();
    if (!tag || CONTROL_CHARS.test(tag)) return;
    let key: string;
    try { key = tagKey(cleanTag(tag)); } catch { return; }
    if (!seen.has(key)) { seen.add(key); found.push(tag); }
  };
  for (let i = 0; i < lines.length; i++) {
    const match = /^\s*tags\s*:\s*(.*)$/.exec(lines[i]!);
    if (!match) continue;
    const inline = match[1]!.trim();
    if (inline.startsWith("[") && inline.endsWith("]")) {
      for (const item of inline.slice(1, -1).split(",")) add(item);
    } else if (inline) {
      for (const item of inline.split(",")) add(item);
    } else {
      let j = i + 1;
      for (; j < lines.length; j++) {
        const item = /^\s*-\s+(.+)$/.exec(lines[j]!);
        if (!item) break;
        add(item[1]!);
      }
      i = j - 1;
    }
  }
  return found;
}

/** A page descriptor for `authorize`: path plus tags, from the caller or from the page's front matter. */
export function forestPage(path: string, options: { tags?: readonly string[]; content?: string } = {}): ForestPage {
  return { path, ...(options.tags !== undefined && { tags: options.tags }), ...(options.content !== undefined && { content: options.content }) };
}

/**
 * Remembers per-agent Memory Forest read grants and their one-time prompts, and decides every read from the
 * database as it is at that moment. One grant per agent: a new `grant` replaces the earlier scope and mode.
 */
export class ForestReadGrants {
  private there = false;

  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {}

  /** The tables come with the first ask or yes, so a look at them changes nothing in a database that has neither. */
  private exists(): boolean {
    return this.there ||= hasTable(this.db.sqlite, "forest_read_prompts");
  }

  private create(): void {
    if (!this.exists()) return this.db.sqlite.exec(TABLE);
    // Made before there were layers. SQLite cannot change what a column may hold, so the table is made anew with all that is in it.
    const old = () => !this.db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'forest_read_grants' AND sql LIKE '%''layers''%'").get();
    if (old()) this.db.transaction(() => {
      // Another process on the workspace can have done it in between.
      if (old()) this.db.sqlite.exec(`ALTER TABLE forest_read_grants RENAME TO forest_read_grants_before;${TABLE}
        INSERT INTO forest_read_grants SELECT agent_id, agent_name, enabled, scope_kind, scope_values, mode, created_at, updated_at, expires_at, revoked_at FROM forest_read_grants_before;
        DROP TABLE forest_read_grants_before;`);
    });
  }

  /** The grant stored for an agent, in whatever state it is. Read fresh from the database. */
  get(agentId: string): ForestReadGrant | undefined {
    return this.find(cleanAgentId(agentId));
  }

  /** Every grant, newest first. */
  list(): ForestReadGrant[] {
    if (!this.exists()) return [];
    return (this.db.sqlite.prepare("SELECT * FROM forest_read_grants ORDER BY created_at DESC, rowid DESC").all() as Row[]).map(grantFromRow);
  }

  /**
   * The user's explicit yes for one agent: enabled at once, for the scope and mode given, replacing any earlier
   * grant of that agent. Clears an open prompt. `expiresAt` is optional and must be later than now.
   */
  grant(agentId: string, input: { scope: ForestGrantScope; mode?: ForestGrantMode; expiresAt?: string | Date | null; agentName?: string }): ForestReadGrant {
    const id = cleanAgentId(agentId);
    if (!input || typeof input !== "object") throw new TypeError("A grant needs a scope.");
    const scope = cleanScope(input.scope);
    const mode = cleanMode(input.mode);
    const name = cleanAgentName(input.agentName);
    const at = this.now(), createdAt = at.toISOString();
    const expiresAt = cleanExpiresAt(input.expiresAt, at) ?? null;
    const values = JSON.stringify(scopeValues(scope));
    this.create();
    return this.db.transaction(() => {
      const existing = this.get(id);
      if (existing) {
        this.db.sqlite.prepare(`UPDATE forest_read_grants SET agent_name = ?, enabled = 1, scope_kind = ?, scope_values = ?,
          mode = ?, created_at = ?, updated_at = ?, expires_at = ?, revoked_at = NULL WHERE agent_id = ?`)
          .run(name ?? existing.agentName ?? null, scope.kind, values, mode, createdAt, createdAt, expiresAt, id);
      } else {
        this.db.sqlite.prepare(`INSERT INTO forest_read_grants
          (agent_id, agent_name, enabled, scope_kind, scope_values, mode, created_at, updated_at, expires_at, revoked_at)
          VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, NULL)`).run(id, name ?? null, scope.kind, values, mode, createdAt, createdAt, expiresAt);
      }
      this.db.sqlite.prepare("DELETE FROM forest_read_prompts WHERE agent_id = ?").run(id);
      return this.get(id)!;
    });
  }

  /**
   * Switches an existing grant back on. False when there is none, it was revoked, or it has expired, because none of
   * those becomes a yes again without an explicit `grant`.
   */
  enable(agentId: string): boolean {
    const id = cleanAgentId(agentId), grant = this.get(id);
    if (!grant || grant.revokedAt || this.expired(grant)) return false;
    if (!grant.enabled) this.db.sqlite.prepare("UPDATE forest_read_grants SET enabled = 1, updated_at = ? WHERE agent_id = ?").run(this.now().toISOString(), id);
    return true;
  }

  /** Switches an existing grant off at once, keeping its scope. False when there is no grant. */
  disable(agentId: string): boolean {
    const id = cleanAgentId(agentId), grant = this.get(id);
    if (!grant) return false;
    if (grant.enabled) this.db.sqlite.prepare("UPDATE forest_read_grants SET enabled = 0, updated_at = ? WHERE agent_id = ?").run(this.now().toISOString(), id);
    return true;
  }

  /**
   * Revokes the agent's grant for good; the next read is refused and `enable` cannot bring it back. What the agent
   * still asks for goes with it, also when it never had a grant, such as an inbox agent that is removed.
   */
  revoke(agentId: string): boolean {
    const id = cleanAgentId(agentId), grant = this.get(id);
    if (this.exists()) this.db.sqlite.prepare("DELETE FROM forest_read_prompts WHERE agent_id = ? AND state = 'asked'").run(id);
    if (!grant || grant.revokedAt) return false;
    const at = this.now().toISOString();
    this.db.sqlite.prepare("UPDATE forest_read_grants SET enabled = 0, revoked_at = ?, updated_at = ? WHERE agent_id = ?").run(at, at, id);
    return true;
  }

  /** Revokes every grant and returns how many were still revocable. */
  revokeAll(): number {
    if (!this.exists()) return 0;
    const at = this.now().toISOString();
    return Number(this.db.sqlite.prepare("UPDATE forest_read_grants SET enabled = 0, revoked_at = ?, updated_at = ? WHERE revoked_at IS NULL").run(at, at).changes);
  }

  /**
   * Whether the agent has an active grant right now (enabled, not revoked, not expired), read fresh from the database.
   * Used by callers that decide about a whole request (a list, a search, a subscription) before any page is looked at.
   */
  accessState(agentId: string): ForestAccessState {
    const at = this.now();
    let id: string;
    try { id = cleanAgentId(agentId); } catch { return { active: false, state: "missing" }; }
    const grant = this.find(id);
    if (!grant) return { active: false, state: "missing" };
    if (grant.revokedAt) return { active: false, state: "revoked", grant };
    if (!grant.enabled) return { active: false, state: "disabled", grant };
    if (this.expired(grant, at)) return { active: false, state: "expired", grant };
    return { active: true, grant };
  }

  /**
   * Decides one read or proposal from the database as it is now. Fail-closed: an unknown agent, a switched-off or
   * revoked or expired grant, an invalid path, or a page outside the scope is refused. Never reads a cache.
   */
  authorize(agentId: string, page: ForestPage, action: ForestGrantAction = "read"): ForestReadDecision {
    if (action !== "read" && action !== "propose") throw new TypeError("The action must be read or propose.");
    let id: string;
    try { id = cleanAgentId(agentId); } catch { return { allowed: false, reason: "Invalid agent id." }; }
    let path: string;
    try { path = cleanForestPagePath(page?.path); } catch (error) { return { allowed: false, reason: `Invalid memory page path: ${(error as Error).message}` }; }
    const found = this.accessState(id);
    if (!found.active) {
      if (found.state === "missing") return { allowed: false, reason: `No Memory Forest permission for agent ${id}.` };
      if (found.state === "revoked") return { allowed: false, reason: `The Memory Forest permission of agent ${id} was revoked.` };
      if (found.state === "disabled") return { allowed: false, reason: `The Memory Forest permission of agent ${id} is switched off.` };
      return { allowed: false, reason: `The Memory Forest permission of agent ${id} has expired.` };
    }
    const grant = found.grant;
    if (action === "propose" && grant.mode !== "propose") return { allowed: false, reason: `Agent ${id} may only read Memory Forest pages, not propose changes.` };
    const rawTags = page.tags !== undefined ? page.tags : typeof page.content === "string" ? tagsOfPage(page.content) : [];
    const tags = Array.isArray(rawTags) ? rawTags.filter((tag): tag is string => typeof tag === "string") : [];
    if (!scopeCovers(grant.scope, path, tags, page.layer)) {
      return { allowed: false, reason: `Memory page ${path} is outside the granted ${grant.scope.kind} of agent ${id}.` };
    }
    return { allowed: true, reason: `Allowed by the Memory Forest grant for agent ${id}.`, grant };
  }

  canRead(agentId: string, page: ForestPage): boolean {
    return this.authorize(agentId, page, "read").allowed;
  }

  canPropose(agentId: string, page: ForestPage): boolean {
    return this.authorize(agentId, page, "propose").allowed;
  }

  /** Like `authorize`, but throws `ForestReadDeniedError` so that a caller cannot accidentally go on and read. */
  assertAllowed(agentId: string, page: ForestPage, action: ForestGrantAction = "read"): ForestReadGrant | undefined {
    const decision = this.authorize(agentId, page, action);
    if (!decision.allowed) {
      throw new ForestReadDeniedError(decision.reason, typeof agentId === "string" ? agentId : undefined, typeof page?.path === "string" ? page.path : undefined);
    }
    return decision.grant;
  }

  /** Keeps only the pages the agent may read now (for `resources/list`, search hits and change notifications). */
  filterPages<T extends ForestPage>(agentId: string, pages: readonly T[], action: ForestGrantAction = "read"): T[] {
    return pages.filter((page) => this.authorize(agentId, page, action).allowed);
  }

  /**
   * Runs a read only while the agent is allowed to read the page: before the read, and once more after it returns.
   * A revoke, switch-off or expiry while the read was waiting discards its result and throws.
   */
  async guardedRead<T>(agentId: string, page: ForestPage, read: () => Promise<T>): Promise<T> {
    this.assertAllowed(agentId, page, "read");
    const value = await read();
    this.assertAllowed(agentId, page, "read");
    return value;
  }

  /** The one-time prompt stored for an agent, if any. Read fresh from the database. */
  promptOf(agentId: string): ForestPrompt | undefined {
    const id = cleanAgentId(agentId);
    const row = this.exists() && this.db.sqlite.prepare("SELECT * FROM forest_read_prompts WHERE agent_id = ?").get(id);
    return row ? promptFromRow(row as Row) : undefined;
  }

  listPrompts(): ForestPrompt[] {
    if (!this.exists()) return [];
    return (this.db.sqlite.prepare("SELECT * FROM forest_read_prompts ORDER BY asked_at DESC, rowid DESC").all() as Row[]).map(promptFromRow);
  }

  /**
   * Whether the one-time prompt is due now, without recording anything. Not due when the agent has an active or
   * switched-off grant, when its grant was revoked, when it was asked already, or when it declined, nor under a name
   * that the app does not show or while too many agents wait. After a grant expired the agent may be asked again.
   */
  promptStatus(agentId: string): ForestPromptDecision {
    const id = cleanAgentId(agentId), found = this.accessState(id);
    if (found.active) return { show: false, blockedBy: "granted" };
    if (found.state === "revoked") return { show: false, blockedBy: "revoked" };
    if (found.state === "disabled") return { show: false, blockedBy: "disabled" };
    const prompt = this.promptOf(id);
    if (prompt?.state === "declined") return { show: false, state: "declined", blockedBy: "declined" };
    if (prompt?.state === "asked") return { show: false, state: "asked", blockedBy: "asked" };
    // The app does not show such a name, so the user could not answer it.
    if (!showableAgentId(id)) return { show: false, blockedBy: "name" };
    if (this.listPrompts().filter(({ state }) => state === "asked").length >= FOREST_GRANT_LIMITS.asking) return { show: false, blockedBy: "full" };
    return { show: true };
  }

  /**
   * Called when a new agent connects or asks for access. If a prompt is due, records `asked` for that agent and
   * returns `show: true` for the caller to display it. After that, the same agent is not prompted again until the
   * user re-opens it (`reopenPrompt`) or grants it.
   */
  requestPrompt(agentId: string, options: { agentName?: string } = {}): ForestPromptDecision {
    const id = cleanAgentId(agentId), decision = this.promptStatus(id);
    if (!decision.show) return decision;
    const name = cleanAgentName(options.agentName);
    this.create();
    this.db.sqlite.prepare(`INSERT INTO forest_read_prompts (agent_id, agent_name, state, asked_at, declined_at)
      VALUES (?, ?, 'asked', ?, NULL)
      ON CONFLICT(agent_id) DO UPDATE SET agent_name = COALESCE(excluded.agent_name, forest_read_prompts.agent_name),
        state = 'asked', asked_at = excluded.asked_at, declined_at = NULL`).run(id, name ?? null, this.now().toISOString());
    return { show: true, state: "asked" };
  }

  /**
   * The user said no. Records `declined` so the agent is not prompted again, and revokes any grant the agent had
   * (declining keeps memory closed).
   */
  declinePrompt(agentId: string, options: { agentName?: string } = {}): ForestPrompt {
    const id = cleanAgentId(agentId), name = cleanAgentName(options.agentName), at = this.now().toISOString();
    this.create();
    return this.db.transaction(() => {
      const existing = this.promptOf(id);
      this.db.sqlite.prepare("UPDATE forest_read_grants SET enabled = 0, revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE agent_id = ?").run(at, at, id);
      this.db.sqlite.prepare(`INSERT INTO forest_read_prompts (agent_id, agent_name, state, asked_at, declined_at)
        VALUES (?, ?, 'declined', ?, ?)
        ON CONFLICT(agent_id) DO UPDATE SET agent_name = COALESCE(excluded.agent_name, forest_read_prompts.agent_name),
          state = 'declined', declined_at = excluded.declined_at`).run(id, name ?? null, existing?.askedAt ?? at, at);
      return this.promptOf(id)!;
    });
  }

  /** Lets the one-time prompt be shown again for this agent (the user chose to reconsider). True when one existed. */
  reopenPrompt(agentId: string): boolean {
    return this.exists() && Number(this.db.sqlite.prepare("DELETE FROM forest_read_prompts WHERE agent_id = ?").run(cleanAgentId(agentId)).changes) > 0;
  }

  private find(agentId: string): ForestReadGrant | undefined {
    const row = this.exists() && this.db.sqlite.prepare("SELECT * FROM forest_read_grants WHERE agent_id = ?").get(agentId);
    return row ? grantFromRow(row as Row) : undefined;
  }

  private expired(grant: ForestReadGrant, at: Date = this.now()): boolean {
    if (!grant.expiresAt) return false;
    const until = Date.parse(grant.expiresAt);
    return !Number.isFinite(until) || until <= at.getTime();
  }
}

const hasTable = (sqlite: DatabaseSync, name: string) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(name);

/**
 * In a database that a restore has put in place: a yes counts only where it was given, so every grant and prompt of
 * the backup goes. The agent asks again.
 */
export function clearRestoredForestGrants(sqlite: DatabaseSync): void {
  if (hasTable(sqlite, "forest_read_grants")) sqlite.exec("DELETE FROM forest_read_grants");
  if (hasTable(sqlite, "forest_read_prompts")) sqlite.exec("DELETE FROM forest_read_prompts");
}
