import {
  assertExecutionAllowed, cleanRetrievalMemberships, RETRIEVAL_RBAC_LIMITS, Team, validateRetrievalPolicy,
  type MembershipKeys, type RetrievalAccessPolicy, type StoredMembership, type StoredRetrievalPolicy,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import { InputError, optBoolean, optStrings, reqString, type Input } from "./validate.js";

/**
 * The daemon's part of the team retrieval policy and each person's role and group keys of #159 (Slice 4). The store
 * and its validation are `Team` in `@solum/core` (`packages/core/src/team/team.ts`); this module only exposes it as the
 * REST API the admin screen reads and changes it with:
 *
 * - `GET /api/team/rbac` — the active policy, every stored policy (active or switched off) with its id and revision,
 *   and the stored role and group keys of each person. Read-only and not audited; a personal workspace (no team
 *   tables) answers `{ teamEnabled: false, policy: null, policies: [], memberships: [] }`.
 * - `PUT /api/team/rbac/policy` — body `{ id, policy }`: saves a policy under that id and makes it the active one
 *   (revision +1 on every save of the same id). Needs the header `X-Solum-Request: 1` (403 without it). The policy is
 *   checked with `validateRetrievalPolicy` — the same reader the retrieval filter uses — before anything is audited
 *   or stored, so a malformed policy, a bad id or any other body is 400 and changes nothing. Audited as the user's
 *   own (`user_direct` `settings_change`) with the policy id and its revision only — never the policy.
 * - `POST /api/team/rbac/policy/active` — body `{ id, active? }`: switches the stored policy on (`active` missing or
 *   true; it becomes the only active one) or off (`active: false`). Needs the header; an unknown id is 404. Audited
 *   with the policy id only.
 * - `DELETE /api/team/rbac/policy/:id` — removes a stored policy; an unknown id is 404. Needs the header; audited
 *   with the policy id only.
 * - `PUT /api/team/rbac/memberships/:personId` — body `{ roles, groups }`: stores the role and group keys of a person
 *   (normalized and checked as the retrieval filter reads them; both lists empty removes the mapping). Needs the
 *   header; a malformed list or key is 400 and an unknown person is 404. Audited with the person id only — never the
 *   keys.
 * - `DELETE /api/team/rbac/memberships/:personId` — removes the stored keys of a person. Needs the header; an unknown
 *   person is 404, and a person without stored keys is a no-op that is not audited. Audited with the person id only.
 *
 * Every write needs a team in this workspace: in a personal workspace the reads answer `teamEnabled: false` and the
 * writes are 409. The local request boundary (another site's `Origin` 403, another workspace's `X-Solum-Workspace`
 * 409) sits in front of every route as it does for all the others.
 */

const UI_ACTOR = "desktop_ui";
const HEADER = "X-Solum-Request: 1";

interface TeamRbacCall {
  ctx: SolumContext;
  params: string[];
  body: Input;
  /** The request has the `X-Solum-Request: 1` header of the user's app. */
  asked: boolean;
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

/** Only the named fields are read; anything else in the body is refused rather than ignored. */
function onlyKeys(body: Input, allowed: readonly string[], what: string): void {
  const extra = Object.keys(body).find((key) => !allowed.includes(key));
  if (extra !== undefined) throw new InputError(`${what} accepts only ${allowed.join(" and ")}.`);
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

/** The current policies and keys of the workspace, or the safe empty answer of a personal workspace. */
export function teamRbacStatus(ctx: SolumContext): TeamRbacStatus {
  const team = teamOf(ctx);
  if (!team) return { teamEnabled: false, policy: null, policies: [], memberships: [] };
  return { teamEnabled: true, policy: team.retrievalPolicy(), policies: team.listRetrievalPolicies(), memberships: team.listMemberships() };
}

/** `GET /api/team/rbac`: reads the active policy, every stored policy and every person's keys. Writes nothing, audits nothing. */
export function getTeamRbac({ ctx }: TeamRbacCall): TeamRbacStatus {
  return teamRbacStatus(ctx);
}

/**
 * `PUT /api/team/rbac/policy`: saves `{ id, policy }` as the active policy. The policy is validated before anything
 * is audited or stored, and the audit target names only the policy id and the revision it gets — never the policy.
 */
export function saveTeamRbacPolicy({ ctx, body, asked }: TeamRbacCall): TeamRbacStatus {
  requireAsked(asked, "Saving a team retrieval policy");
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
export function setTeamRbacPolicyActive({ ctx, body, asked }: TeamRbacCall): TeamRbacStatus {
  requireAsked(asked, "Switching a team retrieval policy on or off");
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
export function deleteTeamRbacPolicy({ ctx, params, asked }: TeamRbacCall): TeamRbacStatus {
  requireAsked(asked, "Removing a team retrieval policy");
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
export function saveTeamRbacMemberships({ ctx, params, body, asked }: TeamRbacCall): TeamRbacStatus {
  requireAsked(asked, "Saving the team role and group keys of a person");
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
export function deleteTeamRbacMemberships({ ctx, params, asked }: TeamRbacCall): TeamRbacStatus {
  requireAsked(asked, "Removing the team role and group keys of a person");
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
