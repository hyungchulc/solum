import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import type { GateStrictness, MemorySystemKind, ModelRoutingMode, ReasoningEffort, SettingsPatch, TaskCategory } from "../types.js";
import { MAX_RULES_LENGTH, EVERY_MODEL, TASK_SCOPES } from "../models/harness.js";
import { canAsk } from "../models/providers.js";
import { told } from "../texts.js";

// Project profiles — core model (#187).
//
// A named profile holds what a project changes: model routing and task routes, allowed providers, enabled skills and
// MCP servers, memory settings and scope, a System Harness overlay and privacy choices. A profile inherits from the
// default and overrides only what it sets. A folder can be bound to one profile, and the longest matching binding
// chooses the profile for a path. Profiles are stored in One DB of the workspace; export/import is a JSON file.
//
// This file is the storage and the rule of resolution. profileInUse.ts says what a chat with a profile may do, and profileFile.ts
// takes a profile out to a file and back in.

export const DEFAULT_PROFILE_ID = "default";
const MAX_NAME = 100;
const MAX_TEXT = 200;
const MAX_LIST = 500;
const MAX_HARNESS_SCOPES = 100;
const MAX_TASKS: readonly TaskCategory[] = ["chat", "coding", "analysis", "quick_lookup", "local_private"];
const ROUTING_MODES: readonly ModelRoutingMode[] = ["auto", "manual"];
const EFFORTS: readonly ReasoningEffort[] = ["auto", "low", "medium", "high"];
const RETRIEVAL_MODES = ["hybrid", "keyword", "vector", "hierarchy"] as const;
const GATE_STRICTNESS: readonly GateStrictness[] = ["strict", "standard"];
/** A harness scope is one safe word-like key: no leading punctuation, no whitespace, no prototype names. */
const HARNESS_SCOPE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
const MAX_IMPORT_CHARS = 5_000_000;
const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

/** A harness scope Solum actually uses: global, a task:<category> scope, a provider id or ollama:<model>. */
function isHarnessScope(scope: string): boolean {
  return scope === EVERY_MODEL || TASK_SCOPES.includes(scope) || canAsk(scope);
}
const EXPORT_KEYS = ["format", "version", "name", "overrides"] as const;

export type MemoryScope =
  | { kind: "workspace" }
  | { kind: "folder"; folder: string }
  | { kind: "plugin"; pluginId: string };

export interface ProfileModels {
  routingMode?: ModelRoutingMode;
  defaultProvider?: string;
  reasoningEffort?: ReasoningEffort;
  taskOverrides?: Partial<Record<TaskCategory, string>>;
  monthlyBudgetUsd?: number;
}

export interface ProfileMemory {
  /** With false, a chat gets nothing from any memory. */
  read?: boolean;
  activeSystem?: MemorySystemKind;
  retrievalMode?: typeof RETRIEVAL_MODES[number];
}

export interface ProfilePrivacy {
  gateStrictness?: GateStrictness;
  keepSentText?: boolean;
  flagSuspiciousDirectives?: boolean;
  /** With true, only models on this computer are asked, whatever the chat says. */
  onDeviceOnly?: boolean;
  /** With false, no model may search the web. */
  webSearch?: boolean;
}

/** What a profile sets. Anything left out is inherited. */
export interface ProfileOverrides {
  models?: ProfileModels;
  /** Provider ids this project may use. The whole list is replaced when set. */
  allowedProviders?: string[];
  /** Skill ids enabled in this project. The whole list is replaced when set. */
  enabledSkills?: string[];
  /** MCP server ids enabled in this project. The whole list is replaced when set. */
  enabledMcpServers?: string[];
  /** The names of the tools that it may use of a server. All that are on for a server that is not here. Replaced as a whole when set. */
  mcpTools?: Record<string, string[]>;
  memory?: ProfileMemory;
  /** Which memory this project sees. Replaced as a whole when set. */
  memoryScope?: MemoryScope;
  /** Rules by System Harness scope (for example `global`, `task:coding`). Each scope is replaced on its own. */
  harness?: Record<string, string>;
  privacy?: ProfilePrivacy;
}

export interface ProjectProfile {
  id: string;
  name: string;
  /** The profile this one inherits from. Absent on the default profile. */
  extends?: string;
  overrides: ProfileOverrides;
  createdAt: string;
  updatedAt: string;
}

export interface ResolvedProfile {
  profileId: string;
  /** From this profile up to the root it inherits from (`[profileId, parent, …, "default"]`). */
  chain: string[];
  /** Merged values. */
  values: ProfileOverrides;
  /** Dotted path (for example `models.routingMode`, `privacy.keepSentText`, `harness.global`) → the profile id that set it. */
  sources: Record<string, string>;
}

export interface FolderBinding {
  folder: string;
  profileId: string;
  createdAt: string;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS project_profiles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  extends_id TEXT,
  overrides TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS project_profile_folders (
  folder TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`;

type Row = Record<string, unknown>;

function cleanText(value: unknown, field: string, max = MAX_TEXT): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  if (/[\x00-\x1f\x7f]/.test(value)) throw new TypeError(`${field} must not contain control characters.`);
  const trimmed = value.trim();
  if (!trimmed) throw new TypeError(`${field} must not be empty.`);
  if (trimmed.length > max) throw new TypeError(`${field} must be at most ${max} characters.`);
  return trimmed;
}

function cleanName(value: unknown): string {
  if (typeof value === "string" && !value.trim()) throw told(TypeError, "The profile name must not be empty.");
  if (typeof value === "string" && value.trim().length > MAX_NAME) throw told(TypeError, "The profile name must be at most {count} characters.", { count: MAX_NAME });
  return cleanText(value, "The profile name", MAX_NAME);
}

function cleanList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new TypeError(`${field} must be a list.`);
  if (value.length > MAX_LIST) throw new TypeError(`${field} can have at most ${MAX_LIST} entries.`);
  const seen = new Set<string>();
  const list: string[] = [];
  for (const item of value) {
    const text = cleanText(item, `${field} entry`);
    if (seen.has(text)) continue;
    seen.add(text);
    list.push(text);
  }
  return list;
}

function cleanBool(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw new TypeError(`${field} must be true or false.`);
  return value;
}

function cleanEnum<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (!allowed.includes(value as T)) throw new TypeError(`${field} must be one of: ${allowed.join(", ")}.`);
  return value as T;
}

/**
 * Canonical absolute folder path: forward slashes, no trailing slash (a drive root is kept as `C:/` and normalising it
 * again is a no-op), no empty segment, no `.` or `..` segment and no wildcard. Leading/trailing whitespace is refused
 * rather than trimmed; a POSIX path containing a backslash is refused as ambiguous (a backslash is only a separator in
 * a Windows drive path); a Windows path refuses a colon segment (alternate data stream), a segment ending in a dot or
 * space, and reserved device names (CON, NUL, COM1, …). A drive path is compared without case.
 */
export function normalizeProfileFolder(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("The folder must be text.");
  if (!value) throw new TypeError("The folder must not be empty.");
  if (value.length > 1000) throw new TypeError("The folder must be at most 1000 characters.");
  if (value !== value.trim()) throw new TypeError("The folder must not start or end with whitespace.");
  if (/[\x00-\x1f\x7f]/.test(value)) throw new TypeError("The folder must not contain control characters.");
  if (value.includes("*") || value.includes("?")) throw new TypeError("The folder must not contain wildcards.");
  const windows = /^[A-Za-z]:/.test(value);
  let path: string;
  if (windows) {
    if (!/^[A-Za-z]:[\\/]/.test(value)) throw new TypeError("The folder must be a drive path such as C:/folder.");
    path = value.toLowerCase().replace(/\\/g, "/");
  } else {
    if (value.includes("\\")) throw new TypeError("The folder must not contain backslashes; write a POSIX path with /.");
    if (!value.startsWith("/")) throw new TypeError("The folder must be an absolute path.");
    path = value;
  }
  if (path.includes("//")) throw new TypeError("The folder must not contain an empty path segment.");
  // A drive root (`c:/`) and the POSIX root (`/`) keep their trailing slash so normalizing them again is a no-op.
  if (path.length > 1 && path.endsWith("/") && !/^[a-z]:\/$/.test(path)) path = path.replace(/\/+$/, "");
  const body = windows ? path.slice(2) : path;
  for (const segment of body.split("/")) {
    if (segment === "." || segment === "..") throw new TypeError("The folder must not contain . or .. segments.");
    if (windows && segment) {
      if (segment.includes(":")) throw new TypeError("The folder must not contain a colon segment.");
      if (segment.endsWith(".") || segment.endsWith(" ")) throw new TypeError("The folder must not have a segment ending in a dot or space.");
      if (WINDOWS_RESERVED.test(segment)) throw new TypeError("The folder must not use a reserved device name.");
    }
  }
  return path;
}

function onlyKeys(record: Record<string, unknown>, allowed: readonly string[], field: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new TypeError(`Unknown ${field}: ${key}.`);
  }
}

function cleanMemoryScope(value: unknown): MemoryScope {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("memoryScope must be an object.");
  const record = value as Record<string, unknown>;
  if (record.kind === "workspace") { onlyKeys(record, ["kind"], "memoryScope setting"); return { kind: "workspace" }; }
  if (record.kind === "folder") {
    onlyKeys(record, ["kind", "folder"], "memoryScope setting");
    return { kind: "folder", folder: normalizeProfileFolder(record.folder) };
  }
  if (record.kind === "plugin") {
    onlyKeys(record, ["kind", "pluginId"], "memoryScope setting");
    return { kind: "plugin", pluginId: cleanText(record.pluginId, "The memory plugin id") };
  }
  throw new TypeError("memoryScope.kind must be workspace, folder or plugin.");
}

/** Validates and copies profile overrides; unknown keys and wrong types throw. */
export function validateProfileOverrides(input: unknown): ProfileOverrides {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) throw new TypeError("The profile settings must be an object.");
  const record = input as Record<string, unknown>;
  onlyKeys(record, ["models", "allowedProviders", "enabledSkills", "enabledMcpServers", "mcpTools", "memory", "memoryScope", "harness", "privacy"], "profile setting");
  const out: ProfileOverrides = {};

  if (record.models !== undefined) {
    if (!record.models || typeof record.models !== "object" || Array.isArray(record.models)) throw new TypeError("models must be an object.");
    const models = record.models as Record<string, unknown>;
    onlyKeys(models, ["routingMode", "defaultProvider", "reasoningEffort", "taskOverrides", "monthlyBudgetUsd"], "models setting");
    const cleaned: ProfileModels = {};
    if (models.routingMode !== undefined) cleaned.routingMode = cleanEnum(models.routingMode, ROUTING_MODES, "models.routingMode");
    if (models.defaultProvider !== undefined) cleaned.defaultProvider = cleanText(models.defaultProvider, "models.defaultProvider");
    if (models.reasoningEffort !== undefined) cleaned.reasoningEffort = cleanEnum(models.reasoningEffort, EFFORTS, "models.reasoningEffort");
    if (models.monthlyBudgetUsd !== undefined) {
      const budget = models.monthlyBudgetUsd;
      if (typeof budget !== "number" || !Number.isFinite(budget) || budget < 0 || budget > 1_000_000) {
        throw new TypeError("models.monthlyBudgetUsd must be a number from 0 to 1000000.");
      }
      cleaned.monthlyBudgetUsd = budget;
    }
    if (models.taskOverrides !== undefined) {
      if (!models.taskOverrides || typeof models.taskOverrides !== "object" || Array.isArray(models.taskOverrides)) throw new TypeError("models.taskOverrides must be an object.");
      const tasks: Partial<Record<TaskCategory, string>> = {};
      for (const [task, model] of Object.entries(models.taskOverrides as Record<string, unknown>)) {
        if (!MAX_TASKS.includes(task as TaskCategory)) throw new TypeError(`Unknown task in models.taskOverrides: ${task}.`);
        if (model === "") { tasks[task as TaskCategory] = ""; continue; }
        tasks[task as TaskCategory] = cleanText(model, `models.taskOverrides.${task}`);
      }
      cleaned.taskOverrides = tasks;
    }
    if (Object.keys(cleaned).length > 0) out.models = cleaned;
  }

  if (record.allowedProviders !== undefined) out.allowedProviders = cleanList(record.allowedProviders, "allowedProviders");
  if (record.enabledSkills !== undefined) out.enabledSkills = cleanList(record.enabledSkills, "enabledSkills");
  if (record.enabledMcpServers !== undefined) out.enabledMcpServers = cleanList(record.enabledMcpServers, "enabledMcpServers");
  if (record.mcpTools !== undefined) {
    if (!record.mcpTools || typeof record.mcpTools !== "object" || Array.isArray(record.mcpTools)) throw new TypeError("mcpTools must be an object of server to tools.");
    const servers = Object.entries(record.mcpTools as Record<string, unknown>);
    if (servers.length > MAX_LIST) throw new TypeError(`mcpTools can have at most ${MAX_LIST} entries.`);
    // From entries, so that no name can be more than a name.
    out.mcpTools = Object.fromEntries(servers.map(([server, tools]) => [cleanText(server, "An MCP server"), cleanList(tools, "mcpTools")]));
  }

  if (record.memory !== undefined) {
    if (!record.memory || typeof record.memory !== "object" || Array.isArray(record.memory)) throw new TypeError("memory must be an object.");
    const memory = record.memory as Record<string, unknown>;
    onlyKeys(memory, ["read", "activeSystem", "retrievalMode"], "memory setting");
    const cleaned: ProfileMemory = {};
    if (memory.read !== undefined) cleaned.read = cleanBool(memory.read, "memory.read");
    if (memory.activeSystem !== undefined) {
      const system = cleanText(memory.activeSystem, "memory.activeSystem");
      if (system !== "memory-forest" && system !== "llm-wiki" && !/^custom:[^:\s][^:]{0,190}$/.test(system)) {
        throw new TypeError("memory.activeSystem must be memory-forest, llm-wiki or custom:<id>.");
      }
      cleaned.activeSystem = system as MemorySystemKind;
    }
    if (memory.retrievalMode !== undefined) cleaned.retrievalMode = cleanEnum(memory.retrievalMode, RETRIEVAL_MODES, "memory.retrievalMode");
    if (Object.keys(cleaned).length > 0) out.memory = cleaned;
  }

  if (record.memoryScope !== undefined) out.memoryScope = cleanMemoryScope(record.memoryScope);


  if (record.harness !== undefined) {
    if (!record.harness || typeof record.harness !== "object" || Array.isArray(record.harness)) throw new TypeError("harness must be an object of scope to rules text.");
    const entries = Object.entries(record.harness as Record<string, unknown>);
    if (entries.length > MAX_HARNESS_SCOPES) throw new TypeError(`harness can have at most ${MAX_HARNESS_SCOPES} scopes.`);
    const harness: Record<string, string> = {};
    for (const [scope, text] of entries) {
      const name = cleanText(scope, "A harness scope", 100);
      if (!HARNESS_SCOPE.test(name) || !isHarnessScope(name)) {
        throw new TypeError(`harness scope "${name}" is not a harness scope (use global, task:<category>, a provider id or ollama:<model>).`);
      }
      if (typeof text !== "string") throw new TypeError(`harness.${name} must be text.`);
      if (text.length > MAX_RULES_LENGTH) throw new TypeError(`harness.${name} must be at most ${MAX_RULES_LENGTH} characters.`);
      harness[name] = text;
    }
    out.harness = harness;
  }

  if (record.privacy !== undefined) {
    if (!record.privacy || typeof record.privacy !== "object" || Array.isArray(record.privacy)) throw new TypeError("privacy must be an object.");
    const privacy = record.privacy as Record<string, unknown>;
    onlyKeys(privacy, ["gateStrictness", "keepSentText", "flagSuspiciousDirectives", "onDeviceOnly", "webSearch"], "privacy setting");
    const cleaned: ProfilePrivacy = {};
    if (privacy.gateStrictness !== undefined) cleaned.gateStrictness = cleanEnum(privacy.gateStrictness, GATE_STRICTNESS, "privacy.gateStrictness");
    if (privacy.keepSentText !== undefined) cleaned.keepSentText = cleanBool(privacy.keepSentText, "privacy.keepSentText");
    if (privacy.flagSuspiciousDirectives !== undefined) cleaned.flagSuspiciousDirectives = cleanBool(privacy.flagSuspiciousDirectives, "privacy.flagSuspiciousDirectives");
    if (privacy.onDeviceOnly !== undefined) cleaned.onDeviceOnly = cleanBool(privacy.onDeviceOnly, "privacy.onDeviceOnly");
    if (privacy.webSearch !== undefined) cleaned.webSearch = cleanBool(privacy.webSearch, "privacy.webSearch");
    if (Object.keys(cleaned).length > 0) out.privacy = cleaned;
  }
  return out;
}

function profileFromRow(row: Row): ProjectProfile {
  return {
    id: row.id as string,
    name: row.name as string,
    ...(row.extends_id !== null && { extends: row.extends_id as string }),
    overrides: JSON.parse(row.overrides as string) as ProfileOverrides,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

/** Replaces arrays, memoryScope and harness scopes as units; merges nested objects key by key. */
function mergeInto(values: ProfileOverrides, sources: Record<string, string>, next: ProfileOverrides, from: string): void {
  if (next.models) {
    values.models ??= {};
    const models = values.models, incoming = next.models;
    if (incoming.routingMode !== undefined) { models.routingMode = incoming.routingMode; sources["models.routingMode"] = from; }
    if (incoming.defaultProvider !== undefined) { models.defaultProvider = incoming.defaultProvider; sources["models.defaultProvider"] = from; }
    if (incoming.reasoningEffort !== undefined) { models.reasoningEffort = incoming.reasoningEffort; sources["models.reasoningEffort"] = from; }
    if (incoming.monthlyBudgetUsd !== undefined) { models.monthlyBudgetUsd = incoming.monthlyBudgetUsd; sources["models.monthlyBudgetUsd"] = from; }
    if (incoming.taskOverrides) {
      models.taskOverrides = { ...(models.taskOverrides ?? {}) };
      for (const [task, model] of Object.entries(incoming.taskOverrides)) {
        models.taskOverrides[task as TaskCategory] = model;
        sources[`models.taskOverrides.${task}`] = from;
      }
    }
  }
  if (next.allowedProviders !== undefined) { values.allowedProviders = [...next.allowedProviders]; sources.allowedProviders = from; }
  if (next.enabledSkills !== undefined) { values.enabledSkills = [...next.enabledSkills]; sources.enabledSkills = from; }
  if (next.enabledMcpServers !== undefined) { values.enabledMcpServers = [...next.enabledMcpServers]; sources.enabledMcpServers = from; }
  if (next.mcpTools !== undefined) { values.mcpTools = next.mcpTools; sources.mcpTools = from; }
  if (next.memory) {
    values.memory ??= {};
    if (next.memory.read !== undefined) { values.memory.read = next.memory.read; sources["memory.read"] = from; }
    if (next.memory.activeSystem !== undefined) { values.memory.activeSystem = next.memory.activeSystem; sources["memory.activeSystem"] = from; }
    if (next.memory.retrievalMode !== undefined) { values.memory.retrievalMode = next.memory.retrievalMode; sources["memory.retrievalMode"] = from; }
  }
  if (next.memoryScope) { values.memoryScope = { ...next.memoryScope }; sources.memoryScope = from; }
  if (next.harness) {
    values.harness ??= {};
    for (const [scope, text] of Object.entries(next.harness)) {
      values.harness[scope] = text;
      sources[`harness.${scope}`] = from;
    }
  }
  if (next.privacy) {
    values.privacy ??= {};
    if (next.privacy.gateStrictness !== undefined) { values.privacy.gateStrictness = next.privacy.gateStrictness; sources["privacy.gateStrictness"] = from; }
    if (next.privacy.keepSentText !== undefined) { values.privacy.keepSentText = next.privacy.keepSentText; sources["privacy.keepSentText"] = from; }
    if (next.privacy.flagSuspiciousDirectives !== undefined) { values.privacy.flagSuspiciousDirectives = next.privacy.flagSuspiciousDirectives; sources["privacy.flagSuspiciousDirectives"] = from; }
    if (next.privacy.onDeviceOnly !== undefined) { values.privacy.onDeviceOnly = next.privacy.onDeviceOnly; sources["privacy.onDeviceOnly"] = from; }
    if (next.privacy.webSearch !== undefined) { values.privacy.webSearch = next.privacy.webSearch; sources["privacy.webSearch"] = from; }
  }
}

/**
 * The project profiles of a workspace. The default profile always exists; every other profile inherits from it unless
 * it names another parent. Folders can be bound to a profile.
 */
export class ProjectProfileStore {
  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(SCHEMA);
    if (!this.get(DEFAULT_PROFILE_ID)) {
      const at = this.now().toISOString();
      db.sqlite.prepare("INSERT INTO project_profiles (id, name, extends_id, overrides, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?)")
        .run(DEFAULT_PROFILE_ID, "Default", "{}", at, at);
    }
  }

  get(id: string): ProjectProfile | undefined {
    const row = this.db.sqlite.prepare("SELECT * FROM project_profiles WHERE id = ?").get(id);
    return row ? profileFromRow(row) : undefined;
  }

  /** Every profile, default first then by name. */
  list(): ProjectProfile[] {
    return (this.db.sqlite.prepare("SELECT * FROM project_profiles ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, name COLLATE NOCASE, rowid").all(DEFAULT_PROFILE_ID) as Row[])
      .map(profileFromRow);
  }

  /** Creates a profile that inherits from the default unless `extends` names another profile or is `null`. */
  createProfile(input: { name: string; extends?: string | null; overrides?: unknown }): ProjectProfile {
    const name = cleanName(input.name);
    let parent: string | null;
    if (input.extends === null) parent = null;
    else if (input.extends === undefined) parent = DEFAULT_PROFILE_ID;
    else parent = cleanText(input.extends, "extends");
    const overrides = validateProfileOverrides(input.overrides);
    return this.db.transaction(() => {
      if (parent !== null) this.requireProfile(parent);
      const id = randomUUID(), at = this.now().toISOString();
      this.db.sqlite.prepare("INSERT INTO project_profiles (id, name, extends_id, overrides, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(id, name, parent, JSON.stringify(overrides), at, at);
      return this.get(id)!;
    });
  }

  /** Changes the name, parent or overrides of a profile (not the default's parent). A cycle is refused before writing. */
  updateProfile(id: string, changes: { name?: string; extends?: string | null; overrides?: unknown }): ProjectProfile {
    const cleanId = cleanText(id, "The profile id");
    const nextName = changes.name === undefined ? undefined : cleanName(changes.name);
    const nextOverrides = changes.overrides === undefined ? undefined : validateProfileOverrides(changes.overrides);
    let nextParent: string | null | undefined;
    if (changes.extends !== undefined) {
      if (cleanId === DEFAULT_PROFILE_ID) throw new TypeError("The default profile cannot inherit from another profile.");
      if (changes.extends === null) nextParent = null;
      else {
        nextParent = cleanText(changes.extends, "extends");
        if (nextParent === cleanId) throw told(TypeError, "A profile cannot inherit from itself.");
      }
    }
    return this.db.transaction(() => {
      const current = this.requireProfile(cleanId);
      if (nextParent !== undefined && nextParent !== null) {
        // Walk the new parent's chain before writing; any loop or missing profile refuses the whole update.
        let seen: string | undefined = nextParent;
        const visited = new Set<string>();
        while (seen !== undefined) {
          if (seen === cleanId) throw told(TypeError, "A profile cannot inherit from itself.");
          if (visited.has(seen)) throw told(TypeError, "A profile cannot inherit from itself.");
          visited.add(seen);
          const parentProfile = this.get(seen);
          if (!parentProfile) throw new Error(`There is no profile ${seen}.`);
          seen = parentProfile.extends;
        }
      }
      const name = nextName ?? current.name;
      const parent = nextParent === undefined ? current.extends : nextParent;
      const overrides = nextOverrides ?? current.overrides;
      this.db.sqlite.prepare("UPDATE project_profiles SET name = ?, extends_id = ?, overrides = ?, updated_at = ? WHERE id = ?")
        .run(name, parent ?? null, JSON.stringify(overrides), this.now().toISOString(), cleanId);
      return this.get(cleanId)!;
    });
  }

  renameProfile(id: string, name: string): ProjectProfile {
    return this.updateProfile(id, { name });
  }

  /** Copies a profile, its parent and its own overrides under a new id. Bindings are not copied. */
  duplicateProfile(id: string, name?: string): ProjectProfile {
    const source = this.requireProfile(id);
    return this.createProfile({
      name: name ?? `${source.name} copy`,
      ...(id !== DEFAULT_PROFILE_ID && { extends: source.extends ?? null }),
      overrides: source.overrides,
    });
  }

  /** Deletes a profile. The default profile and any parent of another profile cannot be deleted. One transaction. */
  deleteProfile(id: string): boolean {
    const cleanId = cleanText(id, "The profile id");
    if (cleanId === DEFAULT_PROFILE_ID) throw new TypeError("The default profile cannot be deleted.");
    return this.db.transaction(() => {
      const profile = this.get(cleanId);
      if (!profile) return false;
      const dependent = this.db.sqlite.prepare("SELECT name FROM project_profiles WHERE extends_id = ? LIMIT 1").get(cleanId) as { name: string } | undefined;
      if (dependent) throw told(Error, "This profile is inherited by {name}. Change or delete that profile first.", { name: dependent.name });
      this.db.sqlite.prepare("DELETE FROM project_profile_folders WHERE profile_id = ?").run(cleanId);
      this.db.sqlite.prepare("DELETE FROM project_profiles WHERE id = ?").run(cleanId);
      return true;
    });
  }

  /** The merged view of a profile: its own overrides over its parent chain, and which profile set each value. */
  resolve(id: string): ResolvedProfile {
    const cleanId = cleanText(id, "The profile id");
    const chain: string[] = [];
    const seen = new Set<string>();
    let current: string | undefined = cleanId;
    while (current !== undefined) {
      if (seen.has(current)) throw new Error("A profile cannot inherit from itself.");
      const profile = this.get(current);
      if (!profile) throw new Error(current === cleanId ? `There is no profile ${cleanId}.` : `Profile ${chain[chain.length - 1] ?? cleanId} inherits from a missing profile ${current}.`);
      seen.add(current);
      chain.push(current);
      current = profile.extends;
    }
    const values: ProfileOverrides = {}, sources: Record<string, string> = {};
    for (const profileId of [...chain].reverse()) {
      mergeInto(values, sources, this.get(profileId)!.overrides, profileId);
    }
    return { profileId: cleanId, chain, values, sources };
  }

  /** Binds a folder to a profile. The longest bound folder covering a path wins. */
  bindFolder(folder: string, profileId: string): FolderBinding {
    const normalized = normalizeProfileFolder(folder);
    const cleanProfileId = cleanText(profileId, "The profile id");
    return this.db.transaction(() => {
      this.requireProfile(cleanProfileId);
      this.db.sqlite.prepare(
        `INSERT INTO project_profile_folders (folder, profile_id, created_at) VALUES (?, ?, ?)
         ON CONFLICT (folder) DO UPDATE SET profile_id = excluded.profile_id, created_at = excluded.created_at`,
      ).run(normalized, cleanProfileId, this.now().toISOString());
      return this.bindings().find((binding) => binding.folder === normalized)!;
    });
  }

  unbindFolder(folder: string): boolean {
    return Number(this.db.sqlite.prepare("DELETE FROM project_profile_folders WHERE folder = ?").run(normalizeProfileFolder(folder)).changes) > 0;
  }
  /** Every folder binding, longest folder first. */
  bindings(): FolderBinding[] {
    return (this.db.sqlite.prepare("SELECT folder, profile_id, created_at FROM project_profile_folders ORDER BY length(folder) DESC, folder")
      .all() as Row[]).map((row) => ({ folder: row.folder as string, profileId: row.profile_id as string, createdAt: row.created_at as string }));
  }

  /** The profile a path belongs to: the longest bound folder that covers it, or the default profile. */
  profileForFolder(folder: string): string {
    const normalized = normalizeProfileFolder(folder);
    for (const binding of this.bindings()) {
      const prefix = binding.folder.endsWith("/") ? binding.folder : binding.folder + "/";
      if (normalized === binding.folder || normalized.startsWith(prefix)) return binding.profileId;
    }
    return DEFAULT_PROFILE_ID;
  }

  /**
   * A JSON file of the profile's effective values (own overrides over its parents), for sharing with a team. The
   * flattened values are checked against the exact import schema first (for example, a parent and child that together
   * hold more than 100 harness scopes cannot be one portable profile) and the serialized text against the import size
   * bound, so an export is always something `importProfile` accepts. `change` takes out what means nothing elsewhere.
   */
  exportProfile(id: string, change = (values: ProfileOverrides) => values): string {
    const profile = this.requireProfile(id);
    const chosen = change(this.resolve(id).values);
    let values: ProfileOverrides;
    try {
      values = validateProfileOverrides(chosen);
    } catch (error) {
      throw new TypeError(`Profile ${profile.name} cannot be exported as one portable profile: ${(error as Error).message}`);
    }
    const json = JSON.stringify({ format: "solum-project-profile", version: 1, name: profile.name, overrides: values }, null, 2);
    if (json.length > MAX_IMPORT_CHARS) {
      throw new TypeError(`Profile ${profile.name} is larger than 5 MB when written out and could not be imported; shorten its harness rules.`);
    }
    return json;
  }

  /**
   * Creates a profile from an exported file. By default it is a **portable snapshot**: an independent profile that
   * carries the exported effective values and does not inherit this workspace's default profile (so the destination
   * default's broader model, memory or privacy settings are not picked up silently). Pass `inheritDefault: true` to
   * make it a child of this workspace's default instead.
   */
  importProfile(json: string, options: { name?: string; inheritDefault?: boolean } = {}): ProjectProfile {
    const { name, overrides } = readProfile(json, options.name);
    return this.createProfile({ name, ...(options.inheritDefault === true ? {} : { extends: null }), overrides });
  }

  private requireProfile(id: string): ProjectProfile {
    const profile = this.get(id);
    if (!profile) throw new Error(`There is no profile ${id}.`);
    return profile;
  }
}

/** What an exported file holds, checked. Nothing is stored. `as` takes the place of its name. */
export function readProfile(json: string, as?: string): { name: string; overrides: ProfileOverrides } {
  if (typeof json !== "string") throw new TypeError("The profile file must be text.");
  if (json.length > MAX_IMPORT_CHARS) throw new TypeError("The profile file is larger than 5 MB.");
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { throw new TypeError("The profile file is not valid JSON."); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("The profile file must be a JSON object.");
  const record = parsed as Record<string, unknown>;
  onlyKeys(record, EXPORT_KEYS, "profile file field");
  if (record.format !== "solum-project-profile" || record.version !== 1) throw new TypeError("The file is not a Solum project profile.");
  if (!record.overrides || typeof record.overrides !== "object" || Array.isArray(record.overrides)) {
    throw new TypeError("The profile file needs an overrides object.");
  }
  return { overrides: validateProfileOverrides(record.overrides), name: cleanName(as ?? record.name) };
}

/**
 * The part of a resolved profile that is a Solum settings patch (models, memory, privacy). The other fields
 * (allowed providers, enabled skills and MCP servers, memory scope, harness overlay) are read from
 * `ResolvedProfile.values` by the caller that needs them.
 */
export function settingsPatchFor(values: ProfileOverrides): SettingsPatch {
  const patch: SettingsPatch = {};
  if (values.models) patch.models = { ...values.models };
  const { read: _, ...memory } = values.memory ?? {}, { onDeviceOnly: __, webSearch: ___, ...privacy } = values.privacy ?? {};
  if (Object.keys(memory).length) patch.memory = memory;
  if (Object.keys(privacy).length) patch.privacy = privacy;
  return patch;
}
