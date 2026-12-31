import {
  assertExecutionAllowed, canRetrieveItem, cleanRetrievalMemberships, MemberSessionStore, RETRIEVAL_RBAC_LIMITS, RETRIEVAL_RBAC_REASONS, Team,
  validateRetrievalItemMeta, validateRetrievalPolicy,
  type MemberSessionRefusalReason, type MembershipKeys, type RetrievalAccessPolicy, type RetrievalDecision, type RetrievalItemMeta,
  type RetrievalPrincipal, type ResolvedMemberIdentity, type StoredMembership, type StoredRetrievalPolicy, type TeamHit,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import { InputError, optBoolean, optCount, optStrings, reqString, type Input } from "./validate.js";

/**
 * The daemon's part of the team retrieval policy and each person's role and group keys of #159 (Slice 4). The store
 * and its validation are `Team` in `@solum/core` (`packages/core/src/team/team.ts`); this module only exposes it as the
 * REST API the admin screen reads and changes it with:
 *
 * - `GET /api/team/rbac` — the active policy, every stored policy (active or switched off) with its id and revision,
 *   and the stored role and group keys of each person. Needs the managed owner request (see below); read-only and
 *   not audited; a personal workspace (no team tables) answers `{ teamEnabled: false, policy: null, policies: [], memberships: [] }`. It reads through
 *   `sqlite_schema` probes and direct SELECTs, never through `Team.of` (which installs the team schema), so a legacy
 *   team workspace made before the #159 tables keeps its schema and answers `teamEnabled: true` with no policy or keys.
 * - `PUT /api/team/rbac/policy` — body `{ id, policy }`: saves a policy under that id and makes it the active one
 *   (revision +1 on every save of the same id). Needs the header `X-Solum-Request: 1` (403 without it). The policy is
 *   checked with `validateRetrievalPolicy` — the same reader the retrieval filter uses — before anything is audited
 *   or stored, so a malformed policy, a bad id or any other body is 400 and changes nothing. Audited as the user's
 *   own (`user_direct` `settings_change`) with the policy id and its revision only — never the policy.
 * - `POST /api/team/rbac/policy/active` — body `{ id, active? }`: switches the stored policy on (`active` missing or
 *   true; it becomes the only active one) or off (`active: false`). Needs the header and the managed owner request;
 *   an unknown id is 404. Audited
 *   with the policy id only.
 * - `DELETE /api/team/rbac/policy/:id` — removes a stored policy; an unknown id is 404. Needs the header and the
 *   managed owner request; audited with the policy id only.
 * - `PUT /api/team/rbac/memberships/:personId` — body `{ roles, groups }`: stores the role and group keys of a person
 *   (normalized and checked as the retrieval filter reads them; both lists empty removes the mapping). Needs the
 *   header and the managed owner request; a malformed list or key is 400 and an unknown person is 404. Audited with
 *   the person id only — never the keys.
 * - `DELETE /api/team/rbac/memberships/:personId` — removes the stored keys of a person. Needs the header and the
 *   managed owner request; an unknown person is 404, and a person without stored keys is a no-op that is not audited.
 *   Audited with the person id only.
 * - `POST /api/team/rbac/evaluate` — a dry run of the retrieval gate (Slice 6): `{ policy?, principal?, personId?,
 *   items }` gives back `{ results: [{ id, allowed, reason }], allowedCount, deniedCount, policySource }`. Pure: it
 *   stores nothing, changes no row, writes no audit entry and reads no document or page — only the id, path and tags
 *   the caller passes in each item. Needs the header and the managed owner request. `policy` left out uses the active stored policy (`policySource`
 *   `"provided"`, `"stored"`, or `"none"` when no policy is in effect); `principal` or `personId` names who is asking
 *   (`personId` reads that person's stored role and group keys, as a question does). It uses the same read-only probes
 *   as `GET /api/team/rbac` and installs no team schema on a legacy team workspace.
 * - `POST /api/team/search` — one route with two identities (#607):
 *   - **Owner preview** (managed owner request, no member session): body `{ personId, query, limit? }` (`limit` default
 *     10, clamped to 1–50) answers `{ hits, heldCount, policyId, policyRevision }`. Needs `X-Solum-Request: 1` (403
 *     without it); a personal workspace is 409 and an unknown `personId` is 404. The question is opened as one of the
 *     person's verified channel identities and marked in its log row with agent `team_search_preview`, so `team.ask`
 *     itself loads the stored policy and the person's keys, gates every candidate before any ranking and leaves its
 *     own `team_log` row — no model is called and no filter is copied here. `hits` (and the log's given ids) are
 *     bounded to `limit` in all; `heldCount` never names what was kept back. One `security_audit` entry is written
 *     with action `team_search_preview`, actor `workspace_owner`, the simulated person and the exact returned ids
 *     (never what was withheld); the question's `team_log` row stays the question record.
 *   - **Member search** (a verified member session in the `X-Solum-Member-Session` header, resolved server-side): the
 *     bound active person is the only identity the request can act as. A body `personId` naming anyone else is 403
 *     (impersonation) before any lookup, log or audit; the question is opened as the session's verified channel
 *     identity with agent `team_search_member` and audited as `team_search_member`, actor `team_member`. An invalid,
 *     unknown, expired or revoked session is 401; a switched-off, ambiguous, unbound or unavailable identity is 403;
 *     a personal workspace is 409. The token is never in a response, log or audit row.
 *
 * Every admin route here — the status read, the dry run and the policy and membership writes — needs the same managed,
 * exact-workspace owner authorization that sensitive Task and recovery routes require (#607): a verified managed
 * transport, `X-Solum-Request: 1`, the exact `X-Solum-Workspace` header of the managed workspace, and the workspace
 * of the open database. An unmanaged server, a browser page, another website, a stale workspace, a recovery-only
 * workspace or a shared caller is refused before any policy, person, content, log or schema is read or written. A
 * member session is never an owner: presenting one on an admin route is 403, even with the managed owner proof, so a
 * member cannot read or change the policy, the memberships or the dry run of someone else. This is not a real SSO or
 * shared sign-in — sessions are issued only by server code after a front end verified the channel sender, and there
 * is no sign-in route; a real shared transport stays future work.
 *
 * Every write needs a team in this workspace: in a personal workspace the reads answer `teamEnabled: false` and the
 * writes are 409. The local request boundary (another site's `Origin` 403, another workspace's `X-Solum-Workspace`
 * 409) sits in front of every route as it does for all the others.
 */

const UI_ACTOR = "desktop_ui";
/** The authenticated workspace owner behind the managed transport — never the person a preview simulates. */
const OWNER_ACTOR = "workspace_owner";
/** The initiating actor of a member's own search through a server-bound member session. */
const MEMBER_ACTOR = "team_member";
const HEADER = "X-Solum-Request: 1";
/** The header that carries a verified server-side member session token; the token is resolved server-side, never echoed. */
export const MEMBER_SESSION_HEADER = "X-Solum-Member-Session";

interface TeamRbacCall {
  ctx: SolumContext;
  params: string[];
  body: Input;
  /** The request has the `X-Solum-Request: 1` header of the user's app. */
  asked: boolean;
  /** The managed, exact-workspace owner proof that sensitive Task and recovery routes require. */
  taskAuthorized?: boolean;
  /** The raw value of `X-Solum-Member-Session` when the request carries the header; a session token, never a person id. */
  memberSession?: string;
}

export interface TeamRbacStatus {
  /** Whether this workspace has a team. A personal workspace has neither policies nor keys. */
  teamEnabled: boolean;
  /** The active stored policy, or null when none is stored or all are switched off. */
  policy: StoredRetrievalPolicy | null;
  /** Every stored policy (active or switched off), ordered by id, with its id and revision. */
  policies: StoredRetrievalPolicy[];
  /** The stored role and group keys of each person who has any, ordered by person id. */
  memberships: StoredMembership[];
}

/** Every change here is the user's own, so it goes into the audit log before it is made. Only fixed words and ids are in it. */
function authorize(ctx: SolumContext, target: string): void {
  assertExecutionAllowed(
    { action: "settings_change", target, provenance: "user_direct", actor: UI_ACTOR },
    (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
  );
}

function requireAsked(asked: boolean, what: string): void {
  if (!asked) throw new HttpError(403, `${what} needs the header ${HEADER}.`);
}

/**
 * The same managed, exact-workspace owner authority that sensitive Task and recovery operations require: a verified
 * managed transport, `X-Solum-Request: 1`, the exact `X-Solum-Workspace` header of the managed workspace, and the
 * workspace of the open database (#607). An unmanaged server, a browser page, another website, a stale workspace or a
 * shared caller has no such proof and is refused before any policy, person, content, log or schema is read or written.
 */
function requireOwner(taskAuthorized: boolean | undefined, what: string): void {
  if (taskAuthorized !== true) throw new HttpError(403, `${what} needs the authenticated workspace owner request.`);
}

/** A member session is never an owner: it may not read or change the team policy, memberships or dry run. */
function requireNoMemberSession(memberSession: string | undefined, what: string): void {
  if (memberSession !== undefined) throw new HttpError(403, `A team member session cannot ${what}; only the authenticated workspace owner can.`);
}

const memberSessionStores = new WeakMap<SolumContext, MemberSessionStore>();

/**
 * The server-side member session store of one workspace (#607). Tokens are issued only by server code after a verified
 * channel front end has resolved the sender to an active person (`MemberSessionStore.issue`); no HTTP route here hands
 * out a session, so real SSO and a shared transport stay out of scope. The store lives in this daemon process and ends
 * with it; a session issued in one workspace does not resolve against another workspace's database.
 */
export function teamMemberSessions(ctx: SolumContext): MemberSessionStore {
  let store = memberSessionStores.get(ctx);
  if (store === undefined) { store = new MemberSessionStore(); memberSessionStores.set(ctx, store); }
  return store;
}

/** The HTTP status of a refused member identity: 401 for an unproven session, 409 without a team, 403 for a denied identity. */
function memberRefusalStatus(reason: MemberSessionRefusalReason): number {
  if (reason === "invalid_input" || reason === "unknown_session" || reason === "expired" || reason === "revoked") return 401;
  if (reason === "no_team") return 409;
  return 403;
}

/** Resolves the request's member session token server-side, or refuses before any lookup, retrieval, log or audit. */
function requireMember(ctx: SolumContext, memberSession: string | undefined): ResolvedMemberIdentity {
  const resolution = teamMemberSessions(ctx).resolve(ctx.db, memberSession);
  if (resolution.ok) return resolution;
  throw new HttpError(memberRefusalStatus(resolution.reason), `A verified team member session is required. ${resolution.detail}`);
}

/** Only the named fields are read; anything else in the body is refused rather than ignored. */
function onlyKeys(body: Input, allowed: readonly string[], what: string): void {
  const extra = Object.keys(body).find((key) => !allowed.includes(key));
  if (extra === undefined) return;
  const names = allowed.length > 1 ? `${allowed.slice(0, -1).join(", ")} and ${allowed.at(-1)}` : String(allowed[0]);
  throw new InputError(`${what} accepts only ${names}.`);
}

/** The id of a policy, checked the way `Team` checks it: text without control characters, trimmed, 1 to 200 characters. */
function cleanPolicyId(raw: string): string {
  if (/[\x00-\x1f\x7f]/.test(raw)) throw new InputError("The policy id must not contain control characters.");
  const clean = raw.trim();
  if (!clean) throw new InputError("The policy id must not be empty.");
  if (clean.length > RETRIEVAL_RBAC_LIMITS.id) throw new InputError(`The policy id must be at most ${RETRIEVAL_RBAC_LIMITS.id} characters.`);
  return clean;
}

/** A required list of text values; `optStrings` refuses anything else with 400. */
function reqStrings(body: Input, key: string): string[] {
  const list = optStrings(body, key);
  if (list === undefined) throw new InputError(`${key} is required.`);
  return list;
}

/** The team of this workspace, or null in a personal workspace. */
function teamOf(ctx: SolumContext): Team | null {
  return Team.of(ctx.db, ctx.memoryHub);
}

/** A write needs a team; a personal workspace has nothing to change. */
function requireTeam(ctx: SolumContext, what: string): Team {
  const team = teamOf(ctx);
  if (!team) throw new HttpError(409, `This workspace has no team, so ${what} cannot be changed.`);
  return team;
}

/** Whether the person is known to the team (a row is in `team_people`). */
function personExists(team: Team, personId: string): boolean {
  return team.db.sqlite.prepare("SELECT 1 FROM team_people WHERE id = ?").get(personId) !== undefined;
}

/** Whether a table is in the schema. Reads `sqlite_schema` only — the probe never creates the table. */
function hasTable(ctx: SolumContext, name: string): boolean {
  return ctx.db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

/** A stored policy row read back as `Team.listRetrievalPolicies()` reads it; a policy that cannot be parsed is null (fail-closed). */
function storedPolicy(row: Record<string, unknown>): StoredRetrievalPolicy {
  let policy: RetrievalAccessPolicy | null;
  try { policy = JSON.parse(row.policy as string) as RetrievalAccessPolicy; } catch { policy = null; }
  return { id: row.id as string, revision: row.revision as number, active: row.active === 1, policy: policy as RetrievalAccessPolicy, updatedAt: row.updated_at as string };
}

/** The active stored policy, read without installing the team schema; null when the #159 table or an active row is absent. */
function readActivePolicy(ctx: SolumContext): StoredRetrievalPolicy | null {
  if (!hasTable(ctx, "team_rbac_policies")) return null;
  const row = ctx.db.sqlite.prepare("SELECT id, revision, active, policy, updated_at FROM team_rbac_policies WHERE active = 1 ORDER BY updated_at DESC, id DESC LIMIT 1").get();
  return row ? storedPolicy(row as Record<string, unknown>) : null;
}

/** Every stored policy (active or switched off), read without installing the team schema; empty when its table is absent. */
function readStoredPolicies(ctx: SolumContext): StoredRetrievalPolicy[] {
  if (!hasTable(ctx, "team_rbac_policies")) return [];
  return (ctx.db.sqlite.prepare("SELECT id, revision, active, policy, updated_at FROM team_rbac_policies ORDER BY id").all() as Record<string, unknown>[])
    .map(storedPolicy);
}

/** Parse the role and group keys of one `team_rbac_people` row as `Team.memberships()` does: bad JSON or non-arrays are null. */
function membershipKeys(row: { roles: unknown; groups: unknown }): MembershipKeys | null {
  try {
    const roles: unknown = JSON.parse(row.roles as string), groups: unknown = JSON.parse(row.groups as string);
    if (!Array.isArray(roles) || !Array.isArray(groups)) return null;
    return { roles: roles as string[], groups: groups as string[] };
  } catch { return null; }
}

/** One person's stored role and group keys, read without installing the team schema; null when the table or row is absent. */
function readMembership(ctx: SolumContext, personId: string): MembershipKeys | null {
  if (!hasTable(ctx, "team_rbac_people")) return null;
  const row = ctx.db.sqlite.prepare("SELECT roles, groups FROM team_rbac_people WHERE person_id = ?").get(personId) as { roles: unknown; groups: unknown } | undefined;
  return row ? membershipKeys(row) : null;
}

/** Every person's stored keys, read without installing the team schema; empty when the table is absent, damaged rows left out. */
function readAllMemberships(ctx: SolumContext): StoredMembership[] {
  if (!hasTable(ctx, "team_rbac_people")) return [];
  const rows = ctx.db.sqlite.prepare("SELECT person_id, roles, groups, updated_at FROM team_rbac_people ORDER BY person_id").all() as
    { person_id: unknown; roles: unknown; groups: unknown; updated_at: unknown }[];
  const out: StoredMembership[] = [];
  for (const row of rows) {
    const keys = membershipKeys(row);
    if (keys) out.push({ personId: row.person_id as string, ...keys, updatedAt: row.updated_at as string });
  }
  return out;
}

/**
 * The current policies and keys of the workspace, or the safe empty answer of a personal workspace (#159, Slice 9).
 * Read-only: it probes `sqlite_schema` and SELECTs directly instead of going through `Team.of`, which installs the
 * team schema. A legacy team workspace (made before the #159 tables) answers as a team with no stored policy or keys
 * and keeps its schema untouched.
 */
export function teamRbacStatus(ctx: SolumContext): TeamRbacStatus {
  if (!hasTable(ctx, "team_people")) return { teamEnabled: false, policy: null, policies: [], memberships: [] };
  return { teamEnabled: true, policy: readActivePolicy(ctx), policies: readStoredPolicies(ctx), memberships: readAllMemberships(ctx) };
}

/** `GET /api/team/rbac`: reads the active policy, every stored policy and every person's keys. Writes nothing, audits nothing. Needs the managed owner request. */
export function getTeamRbac({ ctx, taskAuthorized, memberSession }: TeamRbacCall): TeamRbacStatus {
  requireNoMemberSession(memberSession, "read the team retrieval policy");
  requireOwner(taskAuthorized, "Reading the team retrieval policy");
  return teamRbacStatus(ctx);
}

/**
 * `PUT /api/team/rbac/policy`: saves `{ id, policy }` as the active policy. The policy is validated before anything
 * is audited or stored, and the audit target names only the policy id and the revision it gets — never the policy.
 */
export function saveTeamRbacPolicy({ ctx, body, asked, taskAuthorized, memberSession }: TeamRbacCall): TeamRbacStatus {
  requireNoMemberSession(memberSession, "change the team retrieval policy");
  requireAsked(asked, "Saving a team retrieval policy");
  requireOwner(taskAuthorized, "Saving a team retrieval policy");
  onlyKeys(body, ["id", "policy"], "A team RBAC policy save");
  const id = cleanPolicyId(reqString(body, "id"));
  if (body.policy === undefined) throw new InputError("policy is required.");
  const policy = body.policy as RetrievalAccessPolicy;
  // Checked with the same reader the retrieval filter uses: a malformed policy is 400 before anything is audited.
  validateRetrievalPolicy(policy);
  const team = requireTeam(ctx, "a team retrieval policy");
  const earlier = team.listRetrievalPolicies().find((entry) => entry.id === id);
  const revision = (earlier?.revision ?? 0) + 1;
  authorize(ctx, `save the team retrieval policy ${id} (revision ${revision})`);
  team.saveRetrievalPolicy(id, policy);
  return teamRbacStatus(ctx);
}

/**
 * `POST /api/team/rbac/policy/active`: switches the stored policy with this id on (the only active one) or off
 * (`active: false`). Audited with the policy id only.
 */
export function setTeamRbacPolicyActive({ ctx, body, asked, taskAuthorized, memberSession }: TeamRbacCall): TeamRbacStatus {
  requireNoMemberSession(memberSession, "switch the team retrieval policy");
  requireAsked(asked, "Switching a team retrieval policy on or off");
  requireOwner(taskAuthorized, "Switching a team retrieval policy on or off");
  onlyKeys(body, ["id", "active"], "A team RBAC policy switch");
  const id = cleanPolicyId(reqString(body, "id"));
  const active = optBoolean(body, "active") ?? true;
  const team = requireTeam(ctx, "a team retrieval policy");
  if (!team.listRetrievalPolicies().some((entry) => entry.id === id)) throw new HttpError(404, `There is no team retrieval policy ${id}.`);
  authorize(ctx, `${active ? "switch on" : "switch off"} the team retrieval policy ${id}`);
  team.setRetrievalPolicyActive(id, active);
  return teamRbacStatus(ctx);
}

/** `DELETE /api/team/rbac/policy/:id`: removes a stored policy. Audited with the policy id only. */
export function deleteTeamRbacPolicy({ ctx, params, asked, taskAuthorized, memberSession }: TeamRbacCall): TeamRbacStatus {
  requireNoMemberSession(memberSession, "remove the team retrieval policy");
  requireAsked(asked, "Removing a team retrieval policy");
  requireOwner(taskAuthorized, "Removing a team retrieval policy");
  const id = cleanPolicyId(params[0] ?? "");
  const team = requireTeam(ctx, "a team retrieval policy");
  if (!team.listRetrievalPolicies().some((entry) => entry.id === id)) throw new HttpError(404, `There is no team retrieval policy ${id}.`);
  authorize(ctx, `remove the team retrieval policy ${id}`);
  team.deleteRetrievalPolicy(id);
  return teamRbacStatus(ctx);
}

/**
 * `PUT /api/team/rbac/memberships/:personId`: stores `{ roles, groups }` for one person, checked and normalized as
 * the retrieval filter reads them before anything is audited. Both empty removes the mapping. The audit target names
 * the person id only — never the role or group keys.
 */
export function saveTeamRbacMemberships({ ctx, params, body, asked, taskAuthorized, memberSession }: TeamRbacCall): TeamRbacStatus {
  requireNoMemberSession(memberSession, "change the team role and group keys of a person");
  requireAsked(asked, "Saving the team role and group keys of a person");
  requireOwner(taskAuthorized, "Saving the team role and group keys of a person");
  onlyKeys(body, ["roles", "groups"], "A team RBAC membership save");
  const roles = reqStrings(body, "roles"), groups = reqStrings(body, "groups");
  cleanRetrievalMemberships(roles, "The roles");
  cleanRetrievalMemberships(groups, "The groups");
  const personId = params[0] ?? "";
  const team = requireTeam(ctx, "the role and group keys of a person");
  if (!personExists(team, personId)) throw new HttpError(404, "There is no such person.");
  const keys: MembershipKeys = { roles, groups };
  authorize(ctx, `save the team role and group keys of person ${personId}`);
  team.setMemberships(personId, keys);
  return teamRbacStatus(ctx);
}

/**
 * `DELETE /api/team/rbac/memberships/:personId`: removes the stored role and group keys of one person. Someone
 * without stored keys is a no-op that is not audited. The audit target names the person id only.
 */
export function deleteTeamRbacMemberships({ ctx, params, asked, taskAuthorized, memberSession }: TeamRbacCall): TeamRbacStatus {
  requireNoMemberSession(memberSession, "remove the team role and group keys of a person");
  requireAsked(asked, "Removing the team role and group keys of a person");
  requireOwner(taskAuthorized, "Removing the team role and group keys of a person");
  const personId = params[0] ?? "";
  const team = requireTeam(ctx, "the role and group keys of a person");
  if (!personExists(team, personId)) throw new HttpError(404, "There is no such person.");
  const stored = team.db.sqlite.prepare("SELECT 1 FROM team_rbac_people WHERE person_id = ?").get(personId) !== undefined;
  if (stored) {
    authorize(ctx, `remove the team role and group keys of person ${personId}`);
    team.clearMemberships(personId);
  }
  return teamRbacStatus(ctx);
}

/** The most candidates one dry run evaluates; a longer list is refused rather than cut. */
const MAX_EVALUATE_ITEMS = 100;
/** What a candidate may say about itself in a dry run: its id, and its path and tags when it has them. Nothing else is read. */
const ITEM_KEYS = ["id", "path", "tags"] as const;
/** The decision for a candidate when no retrieval policy is in effect (as `Asking.permits` lets every candidate pass). */
const NO_POLICY_REASON = "Allowed: no retrieval policy is in effect.";

/** Where the policy of a dry run came from: the caller's `policy`, the active stored policy, or none (no gate). */
export type TeamRbacPolicySource = "provided" | "stored" | "none";

/** What a dry run decided for one candidate: the id the caller gave, whether it may enter retrieval, and why. */
export interface TeamRbacItemDecision {
  id: string;
  allowed: boolean;
  reason: string;
}

export interface TeamRbacEvaluation {
  /** One decision for each item, in the order the caller gave them. */
  results: TeamRbacItemDecision[];
  allowedCount: number;
  deniedCount: number;
  policySource: TeamRbacPolicySource;
}

/**
 * The `items` of a dry run: at most 100 candidates, each an object with a non-empty string id and, when given, a text
 * path and a list of text tags. Anything else is 400 before anything is decided. A path or tag that the filter itself
 * refuses (a traversal, a wildcard, an over-long tag) is not 400: that candidate is denied as malformed (fail-closed).
 */
function evaluateItems(body: Input): RetrievalItemMeta[] {
  const raw = body.items;
  if (raw === undefined || raw === null) throw new InputError("items is required.");
  if (!Array.isArray(raw)) throw new InputError("items must be a list.");
  if (raw.length > MAX_EVALUATE_ITEMS) throw new InputError(`items must have at most ${MAX_EVALUATE_ITEMS} entries.`);
  return raw.map((entry, index) => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw new InputError(`items[${index}] must be an object.`);
    const item = entry as Record<string, unknown>;
    const extra = Object.keys(item).find((key) => !(ITEM_KEYS as readonly string[]).includes(key));
    if (extra !== undefined) throw new InputError(`items[${index}] accepts only id, path and tags.`);
    if (typeof item.id !== "string" || !item.id.trim()) throw new InputError(`items[${index}].id must be a non-empty string.`);
    const path = item.path ?? undefined, tags = item.tags ?? undefined;
    if (path !== undefined && typeof path !== "string") throw new InputError(`items[${index}].path must be a string.`);
    if (tags !== undefined && (!Array.isArray(tags) || !tags.every((tag) => typeof tag === "string"))) {
      throw new InputError(`items[${index}].tags must be a list of strings.`);
    }
    return {
      id: item.id,
      ...(path !== undefined && { path: path as string }),
      ...(tags !== undefined && { tags: tags as string[] }),
    };
  });
}

/** The decision for one candidate when no policy is in effect: it passes unless its own metadata cannot be read. */
function metadataDecision(item: RetrievalItemMeta): RetrievalDecision {
  try {
    validateRetrievalItemMeta(item);
    return { allowed: true, reason: NO_POLICY_REASON };
  } catch {
    return { allowed: false, reason: RETRIEVAL_RBAC_REASONS.malformedItem };
  }
}

/**
 * `POST /api/team/rbac/evaluate`: a dry run of the retrieval gate for a list of candidates, with the policy and
 * principal the caller names — a provided `policy` or the active stored one, a provided `principal` or the stored
 * role and group keys of `personId`. Pure: nothing is stored, changed or audited, and no record or page is read; the
 * decision of each candidate uses only the id, path and tags the caller passes. Needs the header `X-Solum-Request: 1`
 * and the managed owner request.
 */
export function evaluateTeamRbac({ ctx, body, asked, taskAuthorized, memberSession }: TeamRbacCall): TeamRbacEvaluation {
  requireNoMemberSession(memberSession, "evaluate a team retrieval policy");
  requireAsked(asked, "Evaluating a team retrieval policy");
  requireOwner(taskAuthorized, "Evaluating a team retrieval policy");
  onlyKeys(body, ["policy", "principal", "personId", "items"], "A team RBAC evaluation");
  const items = evaluateItems(body);
  const providedPolicy = body.policy ?? undefined, providedPrincipal = body.principal ?? undefined, providedPerson = body.personId ?? undefined;
  if (providedPrincipal !== undefined && providedPerson !== undefined) throw new InputError("Give either principal or personId, not both.");
  if (providedPrincipal === undefined && providedPerson === undefined) throw new InputError("principal or personId is required.");
  if (providedPerson !== undefined && (typeof providedPerson !== "string" || !providedPerson.trim())) {
    throw new InputError("personId must be a non-empty string.");
  }
  if (providedPrincipal !== undefined && (typeof providedPrincipal !== "object" || providedPrincipal === null || Array.isArray(providedPrincipal))) {
    throw new InputError("principal must be an object.");
  }

  // The team store is probed only when the stored policy or a person's stored keys are needed: a dry run with a provided
  // policy and principal reads nothing from the database at all. Reads go through the read-only probes above, never
  // through `Team.of`, so a legacy team workspace keeps its schema (no DDL).
  const hasTeam = (providedPerson !== undefined || providedPolicy === undefined) && hasTable(ctx, "team_people");

  let policy: RetrievalAccessPolicy | null = null;
  let policySource: TeamRbacPolicySource = "none";
  if (providedPolicy !== undefined) {
    try { validateRetrievalPolicy(providedPolicy); } catch (error) { throw new InputError((error as Error).message); }
    policy = providedPolicy as RetrievalAccessPolicy;
    policySource = "provided";
  } else if (hasTeam) {
    const stored = readActivePolicy(ctx);
    // A stored row that cannot be read back comes as a null policy: it stays "stored" and the filter denies everything.
    if (stored) { policy = stored.policy; policySource = "stored"; }
  }

  let principal: RetrievalPrincipal;
  if (providedPrincipal !== undefined) {
    principal = providedPrincipal as RetrievalPrincipal;
  } else {
    if (!hasTeam) throw new HttpError(409, "This workspace has no team, so a person's stored role and group keys cannot be read.");
    const personId = providedPerson as string;
    const row = ctx.db.sqlite.prepare("SELECT active FROM team_people WHERE id = ?").get(personId) as { active?: unknown } | undefined;
    if (!row) throw new HttpError(404, "There is no such person.");
    // As in a question: a person who is switched off has no keys, so the empty principal keeps everything back.
    const keys = row.active === 1 ? readMembership(ctx, personId) : null;
    principal = { id: personId, roles: keys?.roles ?? [], groups: keys?.groups ?? [] };
  }

  const results = items.map((item): TeamRbacItemDecision => {
    const decision = policySource === "none"
      ? metadataDecision(item)
      : canRetrieveItem(principal, item, policy as RetrievalAccessPolicy);
    return { id: item.id, allowed: decision.allowed, reason: decision.reason };
  });
  const allowedCount = results.filter((result) => result.allowed).length;
  return { results, allowedCount, deniedCount: results.length - allowedCount, policySource };
}

/** The default and the upper bound of `limit` on a team search. A larger value is clamped to the bound. */
const SEARCH_LIMIT_DEFAULT = 10, SEARCH_LIMIT_MAX = 50;
/** The agent noted on the question's log row: a local "search as this person" preview of the workspace's owner, not a message from the person's channel. */
const SEARCH_AGENT = "team_search_preview";
/** The agent noted on the question's log row of a member's own search through their verified server-bound member session. */
const MEMBER_SEARCH_AGENT = "team_search_member";

/** What `POST /api/team/search` answers: the hits of the question, and as a number and ids only what it kept back and the stored policy that applied. */
export interface TeamSearchResult {
  /** What `team.ask` found for the query, best first (memory pages in front, then records); nothing it kept back is in here. */
  hits: TeamHit[];
  /** How many entries the question kept back, from its own `team_log` row. Only the number. */
  heldCount: number;
  /** The id of the stored company retrieval policy that was in effect for the question, or null when none was. */
  policyId: string | null;
  /** The revision of that stored policy, or null when none was in effect. */
  policyRevision: number | null;
}

/**
 * `POST /api/team/search`: one question of a person through the real `team.ask(caller)` search path (#159, Slice 7).
 * Without a member session this is the local owner's **search-as preview** (below, unchanged from #607's first
 * slice); with the `X-Solum-Member-Session` header the request is a member's own search and the identity is the
 * active person the server resolves from that session (`searchTeamAsMember`). A member session is never an owner
 * request: the header wins even when the managed owner proof is also present.
 */
export async function searchTeam(call: TeamRbacCall): Promise<TeamSearchResult> {
  if (call.memberSession !== undefined) return searchTeamAsMember(call);
  return searchTeamAsOwnerPreview(call);
}

/** The local owner's search-as preview: the identity is the `personId` in the body, behind the managed owner proof. */
async function searchTeamAsOwnerPreview({ ctx, body, asked, taskAuthorized }: TeamRbacCall): Promise<TeamSearchResult> {
  requireAsked(asked, "A team search");
  requireOwner(taskAuthorized, "A team search");
  onlyKeys(body, ["personId", "query", "limit"], "A team search");
  const personId = reqString(body, "personId"), query = reqString(body, "query");
  const limit = Math.min(SEARCH_LIMIT_MAX, Math.max(1, optCount(body, "limit") ?? SEARCH_LIMIT_DEFAULT));
  const team = teamOf(ctx);
  if (!team) throw new HttpError(409, "This workspace has no team, so a team search cannot be run.");
  if (!personExists(team, personId)) throw new HttpError(404, "There is no such person.");

  // One of the identities a front end has verified for this person. A person with none linked cannot be opened as
  // anybody, so the question reads as a stranger's and finds nothing, as a question without a verified identity does.
  const identity = team.db.sqlite.prepare(
    "SELECT channel, external_id FROM team_identities WHERE person_id = ? ORDER BY channel, external_id LIMIT 1",
  ).get(personId) as { channel: string; external_id: string } | undefined;
  const asking = await team.ask(identity
    ? { channel: identity.channel, id: identity.external_id, agent: SEARCH_AGENT }
    : { channel: "", id: "", agent: SEARCH_AGENT });
  // The search of the real question, bounded to `limit` entries in all (memory pages first, then records as team.ask
  // orders them), so the question's log lists exactly the entries that are answered.
  const hits = await asking.search(query, { limit, total: limit });
  // The values team.ask itself left in the question's row: how many it kept back, and the stored policy that applied.
  const row = team.db.sqlite.prepare("SELECT held, policy_id, policy_revision FROM team_log WHERE id = ?").get(asking.logId) as
    { held: number; policy_id: string | null; policy_revision: number | null } | undefined;
  const heldCount = row?.held ?? 0, policyId = row?.policy_id ?? null, policyRevision = row?.policy_revision ?? null;
  // The owner's preview is audited apart from the question's own team_log row: the initiating actor is the authenticated
  // workspace owner, distinct from the simulated person, and only the exact entries that were returned are named.
  const returned = hits.map(({ id }) => id).sort();
  const policyText = policyId === null ? "no stored policy" : `policy ${policyId} revision ${policyRevision}`;
  ctx.db.recordAudit({
    allowed: true,
    reason: `Authenticated workspace owner ran a team search-as preview through team.ask (${policyText}).`,
    provenance: "user_direct",
    action: "team_search_preview",
    target: `team search-as preview as person ${personId} (${policyText})`,
    actor: OWNER_ACTOR,
    summary: `Simulated person ${personId}; ${policyText}; returned ${returned.length} entries: ${returned.join(", ") || "(none)"}`,
    checkedAt: new Date().toISOString(),
  });
  return { hits, heldCount, policyId, policyRevision };
}

/**
 * A member's own search through a verified server-bound member session (#607). The request's identity is the active
 * person the server resolves from the `X-Solum-Member-Session` token — never a person id from the body. A body
 * `personId` naming anyone other than the bound person is an impersonation attempt and is refused (403) before any
 * team lookup, retrieval, question, log or audit entry; a body `personId` equal to the bound person is ignored and the
 * server-bound identity is still the one used. The question is opened as the channel identity the session was verified
 * for, with agent `team_search_member`, and the bound person's own `team_log` row is checked before anything is
 * answered. One audit entry records the member (`team_search_member`, actor `team_member`), the session id, the
 * person, the stored policy and only the exact returned ids — never the token and never what was kept back.
 */
async function searchTeamAsMember({ ctx, body, memberSession }: TeamRbacCall): Promise<TeamSearchResult> {
  const member = requireMember(ctx, memberSession);
  // The bound person is the only identity this request can act as: another personId in the body is impersonation.
  if (body.personId !== undefined && body.personId !== member.personId) {
    throw new HttpError(403, "A team member session cannot search as another person.");
  }
  onlyKeys(body, ["personId", "query", "limit"], "A team search");
  const query = reqString(body, "query");
  const limit = Math.min(SEARCH_LIMIT_MAX, Math.max(1, optCount(body, "limit") ?? SEARCH_LIMIT_DEFAULT));
  const team = teamOf(ctx);
  if (!team) throw new HttpError(409, "This workspace has no team, so a team search cannot be run.");

  // Opened as the session's verified channel identity — never a body personId; `team.ask` resolves that identity to the
  // same active person server-side and loads the stored policy and the person's keys itself before any ranking.
  const asking = await team.ask({ channel: member.channel, id: member.externalId, agent: MEMBER_SEARCH_AGENT });
  const hits = await asking.search(query, { limit, total: limit });
  const row = team.db.sqlite.prepare("SELECT person_id, held, policy_id, policy_revision FROM team_log WHERE id = ?").get(asking.logId) as
    { person_id: string | null; held: number; policy_id: string | null; policy_revision: number | null } | undefined;
  // Fail closed if the question was not logged as the bound person's own (the identity moved between resolution and ask).
  if (!row || row.person_id !== member.personId) {
    throw new HttpError(403, "A verified team member session is no longer bound to this person.");
  }
  const heldCount = row.held, policyId = row.policy_id, policyRevision = row.policy_revision;
  const returned = hits.map(({ id }) => id).sort();
  const policyText = policyId === null ? "no stored policy" : `policy ${policyId} revision ${policyRevision}`;
  ctx.db.recordAudit({
    allowed: true,
    reason: `A verified team member session ran a team search through team.ask (${policyText}).`,
    provenance: "user_direct",
    action: "team_search_member",
    target: `team search as person ${member.personId} (${policyText})`,
    actor: MEMBER_ACTOR,
    summary: `Member session ${member.sessionId}; person ${member.personId}; ${policyText}; returned ${returned.length} entries: ${returned.join(", ") || "(none)"}`,
    checkedAt: new Date().toISOString(),
  });
  return { hits, heldCount, policyId, policyRevision };
}
