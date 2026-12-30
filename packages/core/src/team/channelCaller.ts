import type { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { cleanRetrievalMemberships, RETRIEVAL_RBAC_LIMITS } from "../security/retrievalRbac.js";

/**
 * Channel identity resolution for #159 (Slice 8): turns the sender that a channel front end verified — a channel name and
 * the id there, never a name read from a message — into the one active person it is linked to, with that person's stored
 * role and group keys, so that a question can be opened with `team.ask` under that person's rights.
 *
 * The helper is pure and fail-closed: it only reads (`sqlite_schema` checks and `SELECT`s), never creates, alters or
 * writes a table, and never goes through `Team.of` (which installs the team schema). A personal workspace, a legacy team
 * workspace made before the #159 tables, a damaged row, a duplicate mapping or any input that is not a plain id is
 * refused with a fixed reason. A refusal carries no id, name, policy text or database error, and a resolved caller
 * carries only the person's own id, channel, active flag and normalized role and group keys.
 */

/** Limits of a channel name and its external id. Over-long values are refused before any query. */
export const CHANNEL_CALLER_LIMITS = { channel: 64, externalId: RETRIEVAL_RBAC_LIMITS.id } as const;

/** The fixed reason of every refusal. No refusal carries the input, a person, a name, a key or a policy. */
export type ChannelCallerRefusalReason =
  | "invalid_input"
  | "no_team"
  | "unknown"
  | "inactive"
  | "ambiguous"
  | "membership_missing"
  | "membership_malformed"
  | "unavailable";

/** Fixed wording of each refusal reason, for a caller that shows one. Nothing here echoes the input. */
export const CHANNEL_CALLER_REASONS: Readonly<Record<ChannelCallerRefusalReason, string>> = {
  invalid_input: "Unresolved: the channel or external id is missing, malformed or too long.",
  no_team: "Unresolved: this workspace has no team to resolve a channel caller in.",
  unknown: "Unresolved: no person is linked to this channel identity.",
  inactive: "Unresolved: the linked person is switched off.",
  ambiguous: "Unresolved: more than one mapping matches this channel identity.",
  membership_missing: "Unresolved: the linked person has no stored role or group keys.",
  membership_malformed: "Unresolved: the stored role or group keys of the linked person cannot be read.",
  unavailable: "Unresolved: the team identity store could not be read.",
};

/** A verified channel sender: the channel, and the id the channel uses for the sender. */
export interface ChannelCallerInput {
  channel: string;
  externalId: string;
}

/** One active, linked person with their stored role and group keys, normalized as the retrieval filter reads them. */
export interface ResolvedChannelCaller {
  ok: true;
  personId: string;
  channel: string;
  active: true;
  roles: readonly string[];
  groups: readonly string[];
}

/** A fail-closed refusal: a fixed `reason` code and its fixed wording, and nothing about the input or any person. */
export interface RefusedChannelCaller {
  ok: false;
  reason: ChannelCallerRefusalReason;
  detail: string;
}

export type ChannelCallerResolution = ResolvedChannelCaller | RefusedChannelCaller;

/** Either a One DB workspace handle or its raw SQLite connection. */
export type ChannelCallerDb = Pick<OneDb, "sqlite"> | DatabaseSync;

// Whitespace (also tabs and line breaks), control characters and invisible format characters (zero-width, bidi) are not
// part of a channel name or an external id, and neither is anything over its limit. A value is matched as given, as
// `team.ask` matches it: it is never trimmed or case-folded into a match the stored identity does not have.
const BAD_CHARS = /[\s\p{Cc}\p{Cf}\p{Z}]/u;

const refuse = (reason: ChannelCallerRefusalReason): RefusedChannelCaller =>
  ({ ok: false, reason, detail: CHANNEL_CALLER_REASONS[reason] });

const validText = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= limit && !BAD_CHARS.test(value);

const sqliteOf = (db: ChannelCallerDb): DatabaseSync => ("sqlite" in db ? db.sqlite : db);

const hasTable = (sqlite: DatabaseSync, name: string) =>
  sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name) !== undefined;

function cleanInput(input: unknown): ChannelCallerInput | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const { channel, externalId } = input as Record<string, unknown>;
  if (!validText(channel, CHANNEL_CALLER_LIMITS.channel) || !validText(externalId, CHANNEL_CALLER_LIMITS.externalId)) return null;
  return { channel, externalId };
}

/**
 * Resolves a channel sender that a front end has verified to the one active person it is linked to in `team_identities`,
 * with the role and group keys stored for that person in `team_rbac_people` (#159).
 *
 * - Input that is not a non-empty string, carries whitespace, a control or format character, or is longer than
 *   `CHANNEL_CALLER_LIMITS` is refused with `invalid_input` before the database is read.
 * - A workspace without the team's people and identity tables (a personal workspace) is refused with `no_team`.
 * - No identity row is `unknown`; a person row that is missing is `unknown`; a person whose `active` is not `1` is
 *   `inactive`. More than one matching identity row — whether it names two people or repeats one mapping — and more
 *   than one person row for the id are `ambiguous`.
 * - A workspace without `team_rbac_people` (a legacy team made before #159), a person without a stored row, and a row
 *   whose keys are both empty are `membership_missing`; stored keys that cannot be read back as valid role or group
 *   lists (bad JSON, wrong shape, an invalid key) are `membership_malformed`. A missing, damaged or empty key set is
 *   never turned into an empty principal that would pass the gate.
 * - An unexpected read failure is `unavailable`.
 *
 * Read-only: the tables are looked up in `sqlite_schema` first and only `SELECT`ed from; nothing is created, altered
 * or written in any workspace.
 */
export function resolveChannelCaller(db: ChannelCallerDb, input: ChannelCallerInput): ChannelCallerResolution {
  const clean = cleanInput(input);
  if (!clean) return refuse("invalid_input");
  const { channel, externalId } = clean;

  try {
    const sqlite = sqliteOf(db);
    if (!hasTable(sqlite, "team_people") || !hasTable(sqlite, "team_identities")) return refuse("no_team");

    let identities: { person_id?: unknown }[];
    try {
      identities = sqlite.prepare("SELECT person_id FROM team_identities WHERE channel = ? AND external_id = ?").all(channel, externalId) as { person_id?: unknown }[];
    } catch {
      return refuse("unavailable");
    }
    if (identities.length === 0) return refuse("unknown");
    if (identities.length > 1) return refuse("ambiguous");
    const personId = identities[0]!.person_id;
    if (!validText(personId, RETRIEVAL_RBAC_LIMITS.id)) return refuse("unknown");

    let people: { active?: unknown }[];
    try {
      people = sqlite.prepare("SELECT active FROM team_people WHERE id = ?").all(personId) as { active?: unknown }[];
    } catch {
      return refuse("unavailable");
    }
    if (people.length === 0) return refuse("unknown");
    if (people.length > 1) return refuse("ambiguous");
    if (people[0]!.active !== 1) return refuse("inactive");

    if (!hasTable(sqlite, "team_rbac_people")) return refuse("membership_missing");
    let rows: { roles?: unknown; groups?: unknown }[];
    try {
      rows = sqlite.prepare("SELECT roles, groups FROM team_rbac_people WHERE person_id = ?").all(personId) as { roles?: unknown; groups?: unknown }[];
    } catch {
      return refuse("membership_malformed");
    }
    if (rows.length === 0) return refuse("membership_missing");
    if (rows.length > 1) return refuse("ambiguous");

    let roles: string[], groups: string[];
    try {
      const { roles: rawRoles, groups: rawGroups } = rows[0]!;
      if (typeof rawRoles !== "string" || typeof rawGroups !== "string") return refuse("membership_malformed");
      roles = cleanRetrievalMemberships(JSON.parse(rawRoles) as unknown, "The roles");
      groups = cleanRetrievalMemberships(JSON.parse(rawGroups) as unknown, "The groups");
    } catch {
      return refuse("membership_malformed");
    }
    // As `cleanPrincipal` reads a principal: no role and no group is an empty principal, which is a denial.
    if (roles.length === 0 && groups.length === 0) return refuse("membership_missing");

    return { ok: true, personId, channel, active: true, roles, groups };
  } catch {
    return refuse("unavailable");
  }
}
