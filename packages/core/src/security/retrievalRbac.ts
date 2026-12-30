/**
 * Retrieval-stage role-based access control (#159): a pure, fail-closed filter that runs while retrieval candidates are
 * collected and before any context is assembled for a model. An item that does not pass the asker's roles and groups
 * and the item's folder and tag metadata is never put in the candidate list, so a summary or a citation cannot leak it
 * (owner requirement on #159: a marketing intern must never have salary documents enter retrieval candidates).
 *
 * The policy is allow-by-rule and default-deny:
 * - an item needs at least one matching `allow` rule;
 * - an item that matches any `explicitDeny` rule is denied, whatever an `allow` rule says (`explicitDeny` wins);
 * - every condition named in a rule must hold (AND); values inside one condition are alternatives (OR).
 *
 * Nothing here reads a database, a file, the clock or a model. Principal, item metadata and policy are validated on
 * every call and a missing, empty or malformed one denies instead of throwing or guessing. The inputs are never
 * changed, and `filterRetrievableItems` returns a new array with only the allowed items, in their original order.
 *
 * Path and tag rules follow the conventions of Memory Forest read grants (`forestGrants.ts`): relative POSIX paths
 * in NFC compared without case, folder rules match at a segment boundary only (so `finance` covers
 * `finance/report.md` and not `finance-archive/report.md`), tags drop a leading `#` and compare without case, and
 * `.` / `..` segments (also percent-encoded ones), backslashes, absolute paths and `.solum-meta` are refused.
 *
 * An item that has neither a path nor tags is denied, and an item that lacks a field the policy speaks about (path
 * when any rule names folders, tags when any rule names tags) is denied rather than treated as "no match": an
 * unstated label cannot be proven harmless against a deny rule. State `tags: []` when an item is known to have none.
 */

export const RETRIEVAL_RBAC_LIMITS = {
  id: 200,
  value: 300,
  tag: 100,
  values: 200,
  path: 1000,
  rules: 100,
  hierarchy: 100,
  memberships: 200,
} as const;

/** The verified person a retrieval runs for. `id` is the directory id the calling front end verified, never a name read from a message. */
export interface RetrievalPrincipal {
  id: string;
  /** Role keys such as `ceo`, `finance_manager`, `marketing_intern`. */
  roles: readonly string[];
  /** Group keys such as `finance`, `marketing`. */
  groups: readonly string[];
}

/** What a retrieval candidate says about itself: its id for logging, where it is, and the tags that classify it. */
export interface RetrievalItemMeta {
  id: string;
  /** Relative POSIX path (for example `finance/payroll/2026.md`). Required when the policy names folders. */
  path?: string;
  /** Tags the item carries. Required when the policy names tags; `[]` means known to carry none. */
  tags?: readonly string[];
}

/**
 * One allow or deny rule. Every field that is present has to hold; a list holds when at least one of its values
 * matches. A rule with no condition is malformed (it would otherwise allow or deny everything by accident).
 */
export interface RetrievalRule {
  /** Folder prefixes: the item's path equals the folder or lies inside it at a `/` boundary. */
  folders?: readonly string[];
  /** Tags: the item carries at least one of them. */
  tags?: readonly string[];
  /** Roles: the principal has at least one of them. */
  allowedRoles?: readonly string[];
  /** Groups: the principal is in at least one of them. */
  allowedGroups?: readonly string[];
  /** Minimum role in `roleHierarchy` (an item of equal or higher rank passes). */
  minRole?: string;
}

/** Allow-by-rule, default-deny. `explicitDeny` is checked before `allow` and always wins. */
export interface RetrievalAccessPolicy {
  /** Roles from least to most privileged, for `minRole`. Required when any rule uses `minRole`. */
  roleHierarchy?: readonly string[];
  /** Rules that may allow an item. An empty list allows nothing. */
  allow: readonly RetrievalRule[];
  /** Rules that deny an item before any allow rule is considered. */
  explicitDeny?: readonly RetrievalRule[];
}

export interface RetrievalDecision {
  allowed: boolean;
  reason: string;
}

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const WILDCARD = /[*?]/;
const POLICY_KEYS = new Set(["roleHierarchy", "allow", "explicitDeny"]);
const RULE_KEYS = new Set(["folders", "tags", "allowedRoles", "allowedGroups", "minRole"]);

/** The fixed wording of every decision the filter gives. No decision carries an id, path, tag or text of an item. */
export const RETRIEVAL_RBAC_REASONS = {
  invalidPrincipal: "Denied: the retrieval principal is missing, empty or malformed.",
  malformedPolicy: "Denied: the retrieval access policy is malformed.",
  malformedItem: "Denied: the item metadata is missing or malformed.",
  missingMetadata: "Denied: the item lacks path or tags metadata that the policy needs.",
  noMetadata: "Denied: the item has neither path nor tags metadata.",
  noAllow: "Denied: no allow rule matched.",
} as const;

interface CleanPrincipal {
  id: string;
  roles: Set<string>;
  groups: Set<string>;
  roleList: string[];
}

interface CleanRule {
  folders?: string[];
  tags?: string[];
  allowedRoles?: string[];
  allowedGroups?: string[];
  minRole?: string;
}

interface CleanPolicy {
  hierarchy: Map<string, number> | undefined;
  allow: CleanRule[];
  explicitDeny: CleanRule[];
  needsPath: boolean;
  needsTags: boolean;
}

interface CleanItem {
  path?: string;
  tags?: Set<string>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const normalize = (text: string) => text.normalize("NFC");
const pathKey = (path: string) => normalize(path).toLowerCase();

function cleanId(value: unknown, field: string): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  if (CONTROL_CHARS.test(value)) throw new TypeError(`${field} must not contain control characters.`);
  const clean = normalize(value).trim();
  if (!clean) throw new TypeError(`${field} must not be empty.`);
  if (clean.length > RETRIEVAL_RBAC_LIMITS.id) throw new TypeError(`${field} must be at most ${RETRIEVAL_RBAC_LIMITS.id} characters.`);
  return clean;
}

/** Identity key of a role or group: NFC, trimmed, without case. */
function cleanKey(value: unknown, field: string): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  if (CONTROL_CHARS.test(value)) throw new TypeError(`${field} must not contain control characters.`);
  const clean = normalize(value).trim().toLowerCase();
  if (!clean) throw new TypeError(`${field} must not be empty.`);
  if (clean.length > RETRIEVAL_RBAC_LIMITS.value) throw new TypeError(`${field} must be at most ${RETRIEVAL_RBAC_LIMITS.value} characters.`);
  return clean;
}

/** Identity key of a tag: NFC, trimmed, without a leading `#`, without case (the same as `forestGrants.tagKey`). */
function cleanTag(value: unknown, field: string): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  if (CONTROL_CHARS.test(value)) throw new TypeError(`${field} must not contain control characters.`);
  const tag = normalize(value).trim().replace(/^#/, "").trim().toLowerCase();
  if (!tag) throw new TypeError(`${field} must not be empty.`);
  if (tag.length > RETRIEVAL_RBAC_LIMITS.tag) throw new TypeError(`${field} must be at most ${RETRIEVAL_RBAC_LIMITS.tag} characters.`);
  return tag;
}

/** One path segment, also refusing traversal hidden behind percent-encoding (decoded up to three times, like `forestGrants`). */
function checkSegment(segment: string, field: string, forbidWildcards: boolean): void {
  let form = segment;
  for (let depth = 0; depth <= 2; depth++) {
    if (!form || form === "." || form === "..") throw new TypeError(`${field} must not contain . or .. segments.`);
    if (/[\\:\x00-\x1f\x7f]|[. ]$/.test(form)) throw new TypeError(`${field} must have valid folder and file names.`);
    if (form.toLowerCase() === ".solum-meta") throw new TypeError(`${field} must not point into Solum's own metadata.`);
    if (forbidWildcards && WILDCARD.test(form)) throw new TypeError(`${field} must not contain wildcards.`);
    let decoded: string;
    try { decoded = decodeURIComponent(form); } catch { return; }
    if (decoded === form) return;
    if (decoded.includes("/") || decoded.includes("\\")) throw new TypeError(`${field} must not contain percent-encoded separators or traversal.`);
    form = decoded;
  }
  throw new TypeError(`${field} must not contain deeply percent-encoded values.`);
}

/** A relative path: forward slashes only, no empty, `.` or `..` segments, no absolute path and no metadata folder. */
function cleanRelativePath(value: unknown, field: string, maxLength: number, forbidWildcards: boolean): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  if (!value || value.length > maxLength) throw new TypeError(`${field} must be 1 to ${maxLength} characters.`);
  if (CONTROL_CHARS.test(value)) throw new TypeError(`${field} must not contain control characters.`);
  if (value.includes("\\")) throw new TypeError(`${field} must use forward slashes.`);
  if (value.startsWith("/") || value.endsWith("/")) throw new TypeError(`${field} must be relative, without a leading or trailing slash.`);
  if (value.includes("//")) throw new TypeError(`${field} must not contain an empty segment.`);
  if (forbidWildcards && WILDCARD.test(value)) throw new TypeError(`${field} must not contain wildcards.`);
  const path = normalize(value);
  if (path.length > maxLength) throw new TypeError(`${field} must be at most ${maxLength} characters.`);
  for (const part of path.split("/")) checkSegment(part, field, forbidWildcards);
  return path;
}

function cleanMemberships(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new TypeError(`${field} must be a list.`);
  if (value.length > RETRIEVAL_RBAC_LIMITS.memberships) throw new TypeError(`${field} must have at most ${RETRIEVAL_RBAC_LIMITS.memberships} entries.`);
  const seen = new Set<string>(), out: string[] = [];
  for (const entry of value) {
    const key = cleanKey(entry, field);
    if (!seen.has(key)) { seen.add(key); out.push(key); }
  }
  return out;
}

function cleanValueList<T>(value: unknown, field: string, clean: (entry: unknown, field: string) => T): T[] {
  if (!Array.isArray(value)) throw new TypeError(`${field} must be a list.`);
  if (value.length === 0) throw new TypeError(`${field} must name at least one entry.`);
  if (value.length > RETRIEVAL_RBAC_LIMITS.values) throw new TypeError(`${field} must name at most ${RETRIEVAL_RBAC_LIMITS.values} entries.`);
  const seen = new Set<string>(), out: T[] = [];
  for (const entry of value) {
    const cleaned = clean(entry, field);
    const key = String(cleaned);
    if (!seen.has(key)) { seen.add(key); out.push(cleaned); }
  }
  return out;
}

function cleanPrincipal(value: unknown): CleanPrincipal | null {
  try {
    if (!isRecord(value)) return null;
    const raw = value as Record<string, unknown>;
    const id = cleanId(raw.id, "The principal id");
    const roles = cleanMemberships(raw.roles, "The principal roles");
    const groups = cleanMemberships(raw.groups, "The principal groups");
    // A principal with a valid id but no role and no group is empty for access purposes: fail closed.
    if (roles.length === 0 && groups.length === 0) return null;
    return { id, roles: new Set(roles), groups: new Set(groups), roleList: roles };
  } catch {
    return null;
  }
}

function cleanRule(value: unknown, hierarchy: Map<string, number> | undefined, field: string): CleanRule {
  if (!isRecord(value)) throw new TypeError(`${field} must be an object.`);
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) if (!RULE_KEYS.has(key)) throw new TypeError(`${field} has an unknown key.`);
  const rule: CleanRule = {};
  let conditions = 0;
  if (raw.folders !== undefined) {
    rule.folders = cleanValueList(raw.folders, `${field}.folders`, (entry, name) => pathKey(cleanRelativePath(entry, name, RETRIEVAL_RBAC_LIMITS.value, true)));
    conditions++;
  }
  if (raw.tags !== undefined) {
    rule.tags = cleanValueList(raw.tags, `${field}.tags`, cleanTag);
    conditions++;
  }
  if (raw.allowedRoles !== undefined) {
    rule.allowedRoles = cleanValueList(raw.allowedRoles, `${field}.allowedRoles`, cleanKey);
    conditions++;
  }
  if (raw.allowedGroups !== undefined) {
    rule.allowedGroups = cleanValueList(raw.allowedGroups, `${field}.allowedGroups`, cleanKey);
    conditions++;
  }
  if (raw.minRole !== undefined) {
    const minRole = cleanKey(raw.minRole, `${field}.minRole`);
    if (!hierarchy) throw new TypeError(`${field}.minRole needs a roleHierarchy.`);
    if (!hierarchy.has(minRole)) throw new TypeError(`${field}.minRole must be a role in the roleHierarchy.`);
    rule.minRole = minRole;
    conditions++;
  }
  if (conditions === 0) throw new TypeError(`${field} must name at least one condition.`);
  return rule;
}

function cleanPolicy(value: unknown): CleanPolicy {
  if (!isRecord(value)) throw new TypeError("The policy must be an object.");
  const raw = value as Record<string, unknown>;
  for (const key of Object.keys(raw)) if (!POLICY_KEYS.has(key)) throw new TypeError("The policy has an unknown key.");
  let hierarchy: Map<string, number> | undefined;
  if (raw.roleHierarchy !== undefined) {
    if (!Array.isArray(raw.roleHierarchy)) throw new TypeError("The role hierarchy must be a list.");
    if (raw.roleHierarchy.length === 0) throw new TypeError("The role hierarchy must name at least one role.");
    if (raw.roleHierarchy.length > RETRIEVAL_RBAC_LIMITS.hierarchy) throw new TypeError(`The role hierarchy must have at most ${RETRIEVAL_RBAC_LIMITS.hierarchy} roles.`);
    hierarchy = new Map();
    for (const role of raw.roleHierarchy) {
      const key = cleanKey(role, "The role hierarchy");
      if (hierarchy.has(key)) throw new TypeError("The role hierarchy must not repeat a role.");
      hierarchy.set(key, hierarchy.size);
    }
  }
  if (!Array.isArray(raw.allow)) throw new TypeError("The policy needs an allow list.");
  if (raw.allow.length > RETRIEVAL_RBAC_LIMITS.rules) throw new TypeError(`The policy may have at most ${RETRIEVAL_RBAC_LIMITS.rules} allow rules.`);
  const allow = raw.allow.map((rule, index) => cleanRule(rule, hierarchy, `allow[${index}]`));
  const denyRaw = raw.explicitDeny === undefined ? [] : raw.explicitDeny;
  if (!Array.isArray(denyRaw)) throw new TypeError("The explicit deny list must be a list.");
  if (denyRaw.length > RETRIEVAL_RBAC_LIMITS.rules) throw new TypeError(`The policy may have at most ${RETRIEVAL_RBAC_LIMITS.rules} explicit deny rules.`);
  const explicitDeny = denyRaw.map((rule, index) => cleanRule(rule, hierarchy, `explicitDeny[${index}]`));
  const all = [...allow, ...explicitDeny];
  return {
    hierarchy,
    allow,
    explicitDeny,
    needsPath: all.some((rule) => rule.folders !== undefined),
    needsTags: all.some((rule) => rule.tags !== undefined),
  };
}

function cleanItem(value: unknown): CleanItem | null {
  try {
    if (!isRecord(value)) return null;
    const raw = value as Record<string, unknown>;
    cleanId(raw.id, "The item id");
    const item: CleanItem = {};
    if (raw.path !== undefined) item.path = pathKey(cleanRelativePath(raw.path, "The item path", RETRIEVAL_RBAC_LIMITS.path, false));
    if (raw.tags !== undefined) {
      if (!Array.isArray(raw.tags)) throw new TypeError("The item tags must be a list.");
      if (raw.tags.length > RETRIEVAL_RBAC_LIMITS.values) throw new TypeError(`The item may carry at most ${RETRIEVAL_RBAC_LIMITS.values} tags.`);
      const tags = new Set<string>();
      for (const tag of raw.tags) tags.add(cleanTag(tag, "The item tags"));
      item.tags = tags;
    }
    return item;
  } catch {
    return null;
  }
}

/** A folder rule covers a folder itself and anything below it, never a sibling with the same start (`finance-archive`). */
const folderCovers = (folder: string, path: string) => path === folder || path.startsWith(folder + "/");

function ruleMatches(rule: CleanRule, principal: CleanPrincipal, item: CleanItem, hierarchy: Map<string, number> | undefined): boolean {
  if (rule.allowedRoles && !rule.allowedRoles.some((role) => principal.roles.has(role))) return false;
  if (rule.allowedGroups && !rule.allowedGroups.some((group) => principal.groups.has(group))) return false;
  if (rule.minRole !== undefined) {
    const required = hierarchy?.get(rule.minRole);
    if (required === undefined || !hierarchy) return false;
    let rank = -1;
    for (const role of principal.roleList) {
      const own = hierarchy.get(role);
      if (own !== undefined && own > rank) rank = own;
    }
    if (rank < required) return false;
  }
  if (rule.folders && (!item.path || !rule.folders.some((folder) => folderCovers(folder, item.path!)))) return false;
  if (rule.tags && (!item.tags || !rule.tags.some((tag) => item.tags!.has(tag)))) return false;
  return true;
}

function decideCleanItem(principal: CleanPrincipal, policy: CleanPolicy, value: unknown): RetrievalDecision {
  const item = cleanItem(value);
  if (!item) return { allowed: false, reason: RETRIEVAL_RBAC_REASONS.malformedItem };
  if (!item.path && !item.tags) return { allowed: false, reason: RETRIEVAL_RBAC_REASONS.noMetadata };
  if (policy.needsPath && !item.path) return { allowed: false, reason: RETRIEVAL_RBAC_REASONS.missingMetadata };
  if (policy.needsTags && !item.tags) return { allowed: false, reason: RETRIEVAL_RBAC_REASONS.missingMetadata };
  for (const [index, rule] of policy.explicitDeny.entries()) {
    if (ruleMatches(rule, principal, item, policy.hierarchy)) return { allowed: false, reason: `Denied: matched explicit deny rule ${index}.` };
  }
  for (const [index, rule] of policy.allow.entries()) {
    if (ruleMatches(rule, principal, item, policy.hierarchy)) return { allowed: true, reason: `Allowed: matched allow rule ${index}.` };
  }
  return { allowed: false, reason: RETRIEVAL_RBAC_REASONS.noAllow };
}

/**
 * Whether one retrieval candidate may enter the candidates for this asker. Pure and fail-closed: an invalid principal,
 * a malformed policy or item metadata, missing metadata or no matching allow rule all deny. `explicitDeny` is checked first.
 */
export function canRetrieveItem(principal: RetrievalPrincipal, itemMeta: RetrievalItemMeta, policy: RetrievalAccessPolicy): RetrievalDecision {
  const cleanP = cleanPrincipal(principal);
  if (!cleanP) return { allowed: false, reason: RETRIEVAL_RBAC_REASONS.invalidPrincipal };
  let cleanPol: CleanPolicy;
  try { cleanPol = cleanPolicy(policy); } catch { return { allowed: false, reason: RETRIEVAL_RBAC_REASONS.malformedPolicy }; }
  return decideCleanItem(cleanP, cleanPol, itemMeta);
}

/**
 * Checks a retrieval policy the way `canRetrieveItem` reads it and throws a TypeError when it could not be read, so that
 * a company policy is refused when it is stored and not only when a question turns nothing up (#159). Nothing is changed.
 */
export function validateRetrievalPolicy(policy: unknown): void {
  cleanPolicy(policy);
}

/**
 * Checks the metadata of one retrieval candidate (its id, and its path and tags when given) the way `canRetrieveItem`
 * reads it and throws a TypeError when it could not be read: a blank or over-long id, a path or tag the filter
 * refuses, or a shape it does not understand. A candidate whose metadata fails this check is kept back by the filter
 * whatever the policy says (#159). Nothing is changed.
 */
export function validateRetrievalItemMeta(itemMeta: unknown): void {
  if (!cleanItem(itemMeta)) throw new TypeError("The item metadata is missing or malformed.");
}

/**
 * Whether any rule of a policy speaks about tags, so that an item needs its tags to be decided (#159). A malformed
 * policy needs none, because it keeps every item back anyway. Nothing is changed.
 */
export function retrievalPolicyNeedsTags(policy: unknown): boolean {
  try { return cleanPolicy(policy).needsTags; } catch { return false; }
}

/**
 * Checks and normalizes role or group keys the way `canRetrieveItem` reads them: NFC, trimmed, without case and without
 * repeats. Throws a TypeError when the list or one of its keys is malformed (#159).
 */
export function cleanRetrievalMemberships(value: unknown, field = "The memberships"): string[] {
  return cleanMemberships(value, field);
}

/**
 * Filters retrieval candidates for this asker before any context is assembled for a model. Returns a new array of the
 * original allowed items in their original order; the principal, items and policy are not modified. A missing
 * principal, malformed policy or non-array items yields an empty list, and each malformed item is dropped.
 */
export function filterRetrievableItems<T extends RetrievalItemMeta>(principal: RetrievalPrincipal, items: readonly T[], policy: RetrievalAccessPolicy): T[] {
  if (!Array.isArray(items)) return [];
  const cleanP = cleanPrincipal(principal);
  if (!cleanP) return [];
  let cleanPol: CleanPolicy;
  try { cleanPol = cleanPolicy(policy); } catch { return []; }
  const kept: T[] = [];
  for (const item of items) {
    if (decideCleanItem(cleanP, cleanPol, item).allowed) kept.push(item);
  }
  return kept;
}
