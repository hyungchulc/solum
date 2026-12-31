import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { RETRIEVAL_RBAC_LIMITS } from "../security/retrievalRbac.js";
import { CHANNEL_CALLER_LIMITS } from "./channelCaller.js";

/**
 * Server-bound member identity for #607: a verified channel sender is turned into an opaque server-side session token,
 * and every later request resolves that token — never a person id from the request — back to the one active person it
 * is bound to.
 *
 * The layer is fail-closed and read-only against the workspace database: it probes `sqlite_schema` and only `SELECT`s,
 * never creates, alters or writes a table, and never goes through `Team.of` (which installs the team schema). A session
 * is issued only by server code that has verified the channel sender (a verified channel identity, never a name read
 * from a message). The raw token is returned once and only its SHA-256 hash is kept in memory; sessions live in the
 * daemon process and end with it. A person who is switched off, an identity that is duplicated, missing or no longer
 * bound to the session's person, an expired or revoked token, and a workspace without a team are all refused with a
 * fixed reason and fixed wording that echo no token, id, name or database error.
 *
 * Real SSO and a shared transport remain out of scope: nothing here is an HTTP sign-in or a session store on disk.
 */

/** Limits of a member session token and of the in-memory session store. */
export const MEMBER_SESSION_LIMITS = {
  /** Longest token accepted (a generated token is 43 characters: 32 random bytes, base64url). */
  token: 128,
  /** Shortest token considered well formed. Anything else is refused before hashing or lookup. */
  minToken: 16,
  /** How long a session lives unless issued with its own ttl. */
  defaultTtlMs: 12 * 60 * 60 * 1000,
  /** Longest session lifetime a verified front end may ask for. */
  maxTtlMs: 7 * 24 * 60 * 60 * 1000,
  /** How many live sessions one store keeps; when full, issuing refuses instead of evicting a live session. */
  maxSessions: 1024,
} as const;

/** The fixed reason of every refusal. No refusal carries the token, a person, a name or a channel id. */
export type MemberSessionRefusalReason =
  | "invalid_input"
  | "unknown_session"
  | "expired"
  | "revoked"
  | "too_many_sessions"
  | "no_team"
  | "unknown"
  | "inactive"
  | "ambiguous"
  | "unavailable";

/** Fixed wording of each refusal reason, for a caller that shows one. Nothing here echoes the input. */
export const MEMBER_SESSION_REASONS: Readonly<Record<MemberSessionRefusalReason, string>> = {
  invalid_input: "Unresolved: the member session token or channel identity is missing, malformed or too long.",
  unknown_session: "Unresolved: no server-side member session matches this token.",
  expired: "Unresolved: this member session has expired.",
  revoked: "Unresolved: this member session was revoked.",
  too_many_sessions: "Unresolved: the member session store is full.",
  no_team: "Unresolved: this workspace has no team to bind a member session to.",
  unknown: "Unresolved: no active person is bound to this member session.",
  inactive: "Unresolved: the linked person is switched off.",
  ambiguous: "Unresolved: more than one identity or person matches this member session.",
  unavailable: "Unresolved: the team identity store could not be read.",
};

/** A verified channel sender: the channel, and the id the channel uses for the sender. */
export interface MemberChannelInput {
  channel: string;
  externalId: string;
}

/** The one active person a verified channel identity belongs to. */
export interface VerifiedChannelPerson {
  ok: true;
  personId: string;
  channel: string;
  externalId: string;
}

/** A fail-closed refusal: a fixed `reason` code and its fixed wording, and nothing about the input or any person. */
export interface RefusedMemberIdentity {
  ok: false;
  reason: MemberSessionRefusalReason;
  detail: string;
}

export type VerifiedChannelPersonResolution = VerifiedChannelPerson | RefusedMemberIdentity;

/** A newly issued session. The raw `token` is shown once; only its hash is kept. */
export interface IssuedMemberSession {
  ok: true;
  sessionId: string;
  token: string;
  personId: string;
  channel: string;
  externalId: string;
  issuedAt: string;
  expiresAt: string;
}

export type MemberSessionIssueResult = IssuedMemberSession | RefusedMemberIdentity;

/** A session token resolved to the active person it is bound to. */
export interface ResolvedMemberIdentity {
  ok: true;
  sessionId: string;
  personId: string;
  channel: string;
  externalId: string;
  issuedAt: string;
  expiresAt: string;
}

export type MemberIdentityResolution = ResolvedMemberIdentity | RefusedMemberIdentity;

/** Either a One DB workspace handle or its raw SQLite connection. */
export type MemberSessionDb = Pick<OneDb, "sqlite"> | DatabaseSync;

export interface MemberSessionStoreOptions {
  /** Lifetime of a session when `issue` does not give its own (positive integer, at most `maxTtlMs`). */
  ttlMs?: number;
  /** How many live sessions the store keeps (positive integer). */
  maxSessions?: number;
  /** Clock, for tests; epoch milliseconds. */
  now?: () => number;
}

export interface IssueMemberSessionOptions {
  /** Lifetime of this session (positive integer, at most `maxTtlMs`). */
  ttlMs?: number;
}

interface MemberSessionRecord {
  sessionId: string;
  personId: string;
  channel: string;
  externalId: string;
  issuedAtMs: number;
  expiresAtMs: number;
  revoked: boolean;
}

// Whitespace (also tabs and line breaks), control characters and invisible format characters (zero-width, bidi) are not
// part of a token, a channel name or an external id. A token is base64url text, never trimmed or case-folded into a match.
const BAD_CHARS = /[\s\p{Cc}\p{Cf}\p{Z}]/u;
const TOKEN_PATTERN = new RegExp(`^[A-Za-z0-9_-]{${MEMBER_SESSION_LIMITS.minToken},${MEMBER_SESSION_LIMITS.token}}$`);

const refuse = (reason: MemberSessionRefusalReason): RefusedMemberIdentity =>
  ({ ok: false, reason, detail: MEMBER_SESSION_REASONS[reason] });

const validText = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= limit && !BAD_CHARS.test(value);

const sqliteOf = (db: MemberSessionDb): DatabaseSync => ("sqlite" in db ? db.sqlite : db);

const hasTable = (sqlite: DatabaseSync, name: string) =>
  sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name) !== undefined;

function cleanChannelInput(input: unknown): MemberChannelInput | null {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return null;
  const { channel, externalId } = input as Record<string, unknown>;
  if (!validText(channel, CHANNEL_CALLER_LIMITS.channel) || !validText(externalId, CHANNEL_CALLER_LIMITS.externalId)) return null;
  return { channel, externalId };
}

const tokenHash = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");

function validToken(token: unknown): token is string {
  return typeof token === "string" && TOKEN_PATTERN.test(token);
}

function positiveLimit(value: unknown, max: number, what: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0 || value > max) {
    throw new TypeError(`${what} must be a positive integer of at most ${max}.`);
  }
  return value;
}

/**
 * Resolves a channel sender that a front end has verified to the one active person linked to it in `team_identities`.
 *
 * - Input that is not a plain non-empty channel name and external id within `CHANNEL_CALLER_LIMITS`, or that carries
 *   whitespace, a control or format character, is refused with `invalid_input` before the database is read.
 * - A workspace without `team_people` or `team_identities` (a personal workspace) is refused with `no_team`.
 * - No identity row is `unknown`; an identity row naming no valid person id is `unknown`; a missing person row is
 *   `unknown`; a person whose `active` is not the integer `1` is `inactive`. More than one identity row for the same
 *   channel and external id, or more than one person row for the id, is `ambiguous`.
 * - An unexpected read failure is `unavailable`.
 *
 * Read-only: the tables are looked up in `sqlite_schema` first and only `SELECT`ed from; nothing is created, altered
 * or written in any workspace.
 */
export function resolveVerifiedChannelPerson(db: MemberSessionDb, input: MemberChannelInput): VerifiedChannelPersonResolution {
  const clean = cleanChannelInput(input);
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

    return { ok: true, personId, channel, externalId };
  } catch {
    return refuse("unavailable");
  }
}

/**
 * The server-side member sessions of one daemon process/workspace. A session token is opaque random text; only its
 * SHA-256 hash is stored. `issue` is called by server code only, after the channel sender has been verified; this store
 * is not itself reachable over HTTP (there is no sign-in route).
 */
export class MemberSessionStore {
  private readonly sessions = new Map<string, MemberSessionRecord>();
  private readonly ttlMs: number;
  private readonly maxSessions: number;
  private readonly now: () => number;

  constructor(options: MemberSessionStoreOptions = {}) {
    this.ttlMs = positiveLimit(options.ttlMs ?? MEMBER_SESSION_LIMITS.defaultTtlMs, MEMBER_SESSION_LIMITS.maxTtlMs, "ttlMs");
    this.maxSessions = positiveLimit(options.maxSessions ?? MEMBER_SESSION_LIMITS.maxSessions, 100_000, "maxSessions");
    if (options.now !== undefined && typeof options.now !== "function") throw new TypeError("now must be a function.");
    this.now = options.now ?? Date.now;
  }

  private prune(nowMs: number): void {
    for (const [hash, record] of this.sessions) {
      if (record.revoked || nowMs >= record.expiresAtMs) this.sessions.delete(hash);
    }
  }

  /**
   * Binds a verified channel identity to a new opaque session token for the one active person it resolves to.
   * An unknown, ambiguous, switched-off or unlinked identity is refused (the reason of `resolveVerifiedChannelPerson`)
   * and no session is made. When the store is full of live sessions the issue is refused (`too_many_sessions`) rather
   * than evicting one.
   */
  issue(db: MemberSessionDb, verified: MemberChannelInput, options: IssueMemberSessionOptions = {}): MemberSessionIssueResult {
    const ttlMs = positiveLimit(options.ttlMs ?? this.ttlMs, MEMBER_SESSION_LIMITS.maxTtlMs, "ttlMs");
    const bound = resolveVerifiedChannelPerson(db, verified);
    if (!bound.ok) return bound;
    const nowMs = this.now();
    this.prune(nowMs);
    if (this.sessions.size >= this.maxSessions) return refuse("too_many_sessions");

    let token = "", hash = "";
    do {
      token = randomBytes(32).toString("base64url");
      hash = tokenHash(token);
    } while (this.sessions.has(hash));
    const sessionId = randomUUID();
    const expiresAtMs = nowMs + ttlMs;
    this.sessions.set(hash, {
      sessionId, personId: bound.personId, channel: bound.channel, externalId: bound.externalId,
      issuedAtMs: nowMs, expiresAtMs, revoked: false,
    });
    return {
      ok: true, sessionId, token, personId: bound.personId, channel: bound.channel, externalId: bound.externalId,
      issuedAt: new Date(nowMs).toISOString(), expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  /**
   * Resolves a presented token against this store and the workspace database, or refuses with a fixed reason.
   *
   * - A token that is not plain base64url text within `MEMBER_SESSION_LIMITS` is `invalid_input` before any lookup.
   * - A token no session matches is `unknown_session`; a revoked session is `revoked`; a session at or past its
   *   expiry is `expired` and dropped.
   * - The channel identity the session was bound to is resolved again against this workspace on every call: an
   *   identity that is now unknown, switched off, duplicated, in a workspace without a team or no longer bound to the
   *   session's person is refused with that reason (`unknown`, `inactive`, `ambiguous`, `no_team`, `unavailable`).
   *   A session of one workspace does not resolve against another workspace's database.
   */
  resolve(db: MemberSessionDb, token: unknown): MemberIdentityResolution {
    if (!validToken(token)) return refuse("invalid_input");
    const record = this.sessions.get(tokenHash(token));
    if (record === undefined) return refuse("unknown_session");
    if (record.revoked) return refuse("revoked");
    if (this.now() >= record.expiresAtMs) {
      this.sessions.delete(tokenHash(token));
      return refuse("expired");
    }

    const bound = resolveVerifiedChannelPerson(db, { channel: record.channel, externalId: record.externalId });
    if (!bound.ok) return bound;
    // The identity was re-linked to another person (or the binding changed): fail closed rather than follow it.
    if (bound.personId !== record.personId) return refuse("ambiguous");

    return {
      ok: true, sessionId: record.sessionId, personId: record.personId, channel: record.channel, externalId: record.externalId,
      issuedAt: new Date(record.issuedAtMs).toISOString(), expiresAt: new Date(record.expiresAtMs).toISOString(),
    };
  }

  /** Revokes the session of this token. A token with no live session is `false`. */
  revoke(token: unknown): boolean {
    if (!validToken(token)) return false;
    const hash = tokenHash(token);
    const record = this.sessions.get(hash);
    if (record === undefined || record.revoked) return false;
    record.revoked = true;
    return true;
  }

  /** Revokes one session by its id. */
  revokeSession(sessionId: unknown): boolean {
    if (typeof sessionId !== "string" || !sessionId) return false;
    for (const record of this.sessions.values()) {
      if (record.sessionId === sessionId && !record.revoked) {
        record.revoked = true;
        return true;
      }
    }
    return false;
  }

  /** Revokes every live session of one person (for example when they are switched off or leave the team). */
  revokePerson(personId: unknown): number {
    if (typeof personId !== "string" || !personId) return 0;
    let count = 0;
    for (const record of this.sessions.values()) {
      if (record.personId === personId && !record.revoked) {
        record.revoked = true;
        count++;
      }
    }
    return count;
  }

  /** How many live (not revoked, not expired) sessions the store holds now. */
  size(): number {
    this.prune(this.now());
    return this.sessions.size;
  }
}
