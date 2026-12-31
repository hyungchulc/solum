import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import {
  MEMBER_SESSION_LIMITS, MEMBER_SESSION_REASONS, MemberSessionStore,
  resolveVerifiedChannelPerson, type IssuedMemberSession, type MemberSessionIssueResult, type MemberSessionRefusalReason,
  type RefusedMemberIdentity, type ResolvedMemberIdentity, type VerifiedChannelPersonResolution,
} from "./memberSession.js";
import { Team } from "./team.js";

/**
 * Server-bound member identity (#607): a verified channel sender becomes an opaque, hashed, expiring server-side
 * session token; every resolution re-reads the workspace and fails closed on impersonation, an inactive person, an
 * ambiguous or re-linked identity, an expired or revoked token, a missing team, or another workspace.
 */

let base: string;
const close: (OneDb | DatabaseSync)[] = [];

beforeEach(() => { base = mkdtempSync(join(tmpdir(), "solum member session ")); });
afterEach(() => {
  for (const db of close.splice(0)) try { db.close(); } catch { /* Closed by the test. */ }
  rmSync(base, { recursive: true, force: true });
});

function oneDb(name: string): OneDb {
  const db = new OneDb({ workspaceDir: join(base, name) });
  close.push(db);
  return db;
}

function teamOn(db: OneDb): Team {
  return Team.setUp(db, new MemoryHub(db.workspaceDir));
}

const T0 = 1_800_000_000_000;
const iso = (ms: number) => new Date(ms).toISOString();

const schemaVersion = (sqlite: DatabaseSync) => Number((sqlite.prepare("PRAGMA schema_version").get() as { schema_version: number }).schema_version);
const schemaOf = (sqlite: DatabaseSync) => sqlite.prepare("SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name").all();
const teamTablesOf = (sqlite: DatabaseSync) => sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'team_%' ORDER BY name").all().map((row) => row.name as string);

/** Everything that a write or a DDL statement could change: schema version, schema text and every team row. */
function snapshot(sqlite: DatabaseSync) {
  const tables = teamTablesOf(sqlite);
  const rows = Object.fromEntries(tables.map((table) => [table, sqlite.prepare(`SELECT * FROM ${table}`).all()]));
  return {
    schemaVersion: schemaVersion(sqlite), schema: JSON.stringify(schemaOf(sqlite)), tables, rows: JSON.stringify(rows),
  };
}

function refusal(result: MemberSessionIssueResult | ResolvedMemberIdentity | VerifiedChannelPersonResolution): RefusedMemberIdentity {
  if (result.ok) throw new Error("Expected a refusal, got a resolved member.");
  expect(result.ok).toBe(false);
  return result;
}

function issued(result: MemberSessionIssueResult): IssuedMemberSession {
  if (!result.ok) throw new Error(`Expected an issued session, got ${result.reason}.`);
  return result;
}

/** A hand-built database with the columns the resolver reads, without primary keys or constraints a damaged store may lack. */
function plainStore() {
  const sqlite = new DatabaseSync(":memory:");
  close.push(sqlite);
  sqlite.exec(`
    CREATE TABLE team_people (id TEXT, name TEXT, active INTEGER, created_at TEXT);
    CREATE TABLE team_identities (channel TEXT, external_id TEXT, person_id TEXT, verified_at TEXT);
  `);
  return sqlite;
}
const addRow = {
  person: (sqlite: DatabaseSync, id: string, name: string, active: unknown) =>
    sqlite.prepare("INSERT INTO team_people VALUES (?, ?, ?, '2030-01-01T00:00:00.000Z')").run(id, name, active as number),
  identity: (sqlite: DatabaseSync, channel: string, externalId: string, personId: string) =>
    sqlite.prepare("INSERT INTO team_identities VALUES (?, ?, ?, '2030-01-01T00:00:00.000Z')").run(channel, externalId, personId),
};

/** The raw session map of a store, only to prove that no raw token is kept in it. */
const recordsOf = (store: MemberSessionStore) =>
  (store as unknown as { sessions: Map<string, Record<string, unknown>> }).sessions;

const UNKNOWN_TOKEN = "A".repeat(43);

describe("resolveVerifiedChannelPerson", () => {
  it("resolves a linked, active person and leaves the workspace byte-for-byte unchanged", () => {
    const db = oneDb("resolved"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, { channel: "slack", id: "U-ANA" });
    const before = snapshot(db.sqlite);

    expect(resolveVerifiedChannelPerson(db, { channel: "slack", externalId: "U-ANA" })).toEqual({
      ok: true, personId: ana, channel: "slack", externalId: "U-ANA",
    });
    expect(resolveVerifiedChannelPerson(db.sqlite, { channel: "slack", externalId: "U-ANA" })).toEqual({
      ok: true, personId: ana, channel: "slack", externalId: "U-ANA",
    });
    expect(snapshot(db.sqlite)).toEqual(before);
  });

  it("refuses malformed input before reading the database and a personal workspace as no_team", () => {
    const personal = new DatabaseSync(":memory:");
    close.push(personal);
    for (const bad of [
      { channel: "", externalId: "U-ANA" }, { channel: "slack", externalId: "" },
      { channel: " slack", externalId: "U-ANA" }, { channel: "slack", externalId: "U-ANA\n" },
      { channel: "slack", externalId: "U\u0000ANA" }, { channel: "slack", externalId: "U\u200bANA" },
      { channel: "x".repeat(65), externalId: "U-ANA" }, { channel: "slack", externalId: "x".repeat(201) },
      { channel: 7, externalId: "U-ANA" }, { channel: "slack" }, null, [], "slack",
    ]) {
      expect(refusal(resolveVerifiedChannelPerson(personal, bad as never)).reason, JSON.stringify(bad)).toBe("invalid_input");
    }
    expect(refusal(resolveVerifiedChannelPerson(personal, { channel: "slack", externalId: "U-ANA" })).reason).toBe("no_team");
    // A workspace with team_people but no team_identities is also not a team this can resolve in.
    personal.exec("CREATE TABLE team_people (id TEXT, name TEXT, active INTEGER, created_at TEXT)");
    expect(refusal(resolveVerifiedChannelPerson(personal, { channel: "slack", externalId: "U-ANA" })).reason).toBe("no_team");
  });

  it("refuses an unregistered identity, another channel or case, and an identity pointing to no person", () => {
    const db = oneDb("unknown"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, { channel: "slack", id: "U-ANA" });

    expect(refusal(resolveVerifiedChannelPerson(db, { channel: "slack", externalId: "U-UNKNOWN" })).reason).toBe("unknown");
    expect(refusal(resolveVerifiedChannelPerson(db, { channel: "teams", externalId: "U-ANA" })).reason).toBe("unknown");
    expect(refusal(resolveVerifiedChannelPerson(db, { channel: "Slack", externalId: "U-ANA" })).reason).toBe("unknown");
    expect(refusal(resolveVerifiedChannelPerson(db, { channel: "slack", externalId: "u-ana" })).reason).toBe("unknown");

    const sqlite = plainStore();
    addRow.identity(sqlite, "slack", "U-GHOST", "no-such-person");
    expect(refusal(resolveVerifiedChannelPerson(sqlite, { channel: "slack", externalId: "U-GHOST" })).reason).toBe("unknown");
    addRow.person(sqlite, "bad id", "Bad", 1);
    addRow.identity(sqlite, "slack", "U-BADID", "bad id");
    expect(refusal(resolveVerifiedChannelPerson(sqlite, { channel: "slack", externalId: "U-BADID" })).reason).toBe("unknown");
  });

  it("refuses a switched-off person (anything but the integer 1) and resolves again once active", () => {
    const db = oneDb("inactive"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, { channel: "slack", id: "U-ANA" });
    team.setActive(ana, false);
    expect(refusal(resolveVerifiedChannelPerson(db, { channel: "slack", externalId: "U-ANA" })).reason).toBe("inactive");
    team.setActive(ana, true);
    expect(resolveVerifiedChannelPerson(db, { channel: "slack", externalId: "U-ANA" })).toMatchObject({ ok: true, personId: ana });

    const sqlite = plainStore();
    addRow.person(sqlite, "ana", "Ana", 2); addRow.identity(sqlite, "slack", "U-ANA", "ana");
    expect(refusal(resolveVerifiedChannelPerson(sqlite, { channel: "slack", externalId: "U-ANA" })).reason).toBe("inactive");
  });

  it("fails closed as ambiguous for a duplicated identity or person row and as unavailable for a damaged table", () => {
    const duplicated = plainStore();
    addRow.person(duplicated, "ana", "Ana", 1);
    addRow.identity(duplicated, "slack", "U-ANA", "ana");
    addRow.identity(duplicated, "slack", "U-ANA", "ana");
    expect(refusal(resolveVerifiedChannelPerson(duplicated, { channel: "slack", externalId: "U-ANA" })).reason).toBe("ambiguous");

    const twoPeople = plainStore();
    addRow.person(twoPeople, "ana", "Ana", 1); addRow.person(twoPeople, "ana", "Ana again", 1);
    addRow.identity(twoPeople, "slack", "U-ANA", "ana");
    expect(refusal(resolveVerifiedChannelPerson(twoPeople, { channel: "slack", externalId: "U-ANA" })).reason).toBe("ambiguous");

    const damaged = new DatabaseSync(":memory:");
    close.push(damaged);
    damaged.exec("CREATE TABLE team_people (id TEXT, name TEXT, active INTEGER, created_at TEXT); CREATE TABLE team_identities (channel TEXT, external_id TEXT);");
    expect(refusal(resolveVerifiedChannelPerson(damaged, { channel: "slack", externalId: "U-ANA" })).reason).toBe("unavailable");
  });

  it("names no person, channel id or database error in any refusal", () => {
    const db = oneDb("quiet"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, { channel: "slack", id: "U-ANA" });
    team.setActive(ana, false);
    const text = JSON.stringify([
      resolveVerifiedChannelPerson(db, { channel: "slack", externalId: "U-ANA" }),
      resolveVerifiedChannelPerson(db, { channel: "slack", externalId: "U-NOBODY" }),
    ]);
    for (const secret of [ana, "Ana", "U-ANA", "U-NOBODY", "slack", "no such table"]) expect(text).not.toContain(secret);
    for (const reason of Object.keys(MEMBER_SESSION_REASONS) as MemberSessionRefusalReason[]) {
      expect(typeof MEMBER_SESSION_REASONS[reason]).toBe("string");
    }
  });
});

describe("MemberSessionStore", () => {
  it("issues a one-time opaque token and resolves it to the active person it is bound to, read-only", () => {
    const db = oneDb("bound"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, { channel: "slack", id: "U-ANA" });
    const now = T0, store = new MemberSessionStore({ now: () => now });
    const before = snapshot(db.sqlite);

    const first = issued(store.issue(db, { channel: "slack", externalId: "U-ANA" }));
    expect(first.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first).toMatchObject({ personId: ana, channel: "slack", externalId: "U-ANA", issuedAt: iso(T0), expiresAt: iso(T0 + MEMBER_SESSION_LIMITS.defaultTtlMs) });
    expect(typeof first.sessionId).toBe("string");

    expect(store.resolve(db, first.token)).toEqual({
      ok: true, sessionId: first.sessionId, personId: ana, channel: "slack", externalId: "U-ANA",
      issuedAt: iso(T0), expiresAt: iso(T0 + MEMBER_SESSION_LIMITS.defaultTtlMs),
    });
    // Two sessions of the same person are two different tokens and ids, both bound to that person.
    const second = issued(store.issue(db, { channel: "slack", externalId: "U-ANA" }, { ttlMs: 60_000 }));
    expect(second.token).not.toBe(first.token);
    expect(second.sessionId).not.toBe(first.sessionId);
    expect(second.expiresAt).toBe(iso(T0 + 60_000));
    expect(store.resolve(db, second.token)).toMatchObject({ ok: true, personId: ana });
    expect(store.size()).toBe(2);
    expect(snapshot(db.sqlite)).toEqual(before);
  });

  it("keeps only a hash of each token in the store, never the token itself", () => {
    const db = oneDb("hashed"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, { channel: "slack", id: "U-ANA" });
    const store = new MemberSessionStore({ now: () => T0 });
    const session = issued(store.issue(db, { channel: "slack", externalId: "U-ANA" }));

    const records = recordsOf(store);
    expect(records.size).toBe(1);
    const [hash, record] = [...records.entries()][0]!;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(session.token);
    expect(JSON.stringify(record)).not.toContain(session.token);
    expect(JSON.stringify([...records.entries()])).not.toContain(session.token);
  });

  it("refuses to issue for an unknown, inactive or ambiguous identity and creates no session", () => {
    const db = oneDb("issue-refusals"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, { channel: "slack", id: "U-ANA" });
    team.setActive(ana, false);
    const store = new MemberSessionStore({ now: () => T0 });

    expect(refusal(store.issue(db, { channel: "slack", externalId: "U-ANA" })).reason).toBe("inactive");
    expect(refusal(store.issue(db, { channel: "slack", externalId: "U-NOBODY" })).reason).toBe("unknown");
    expect(refusal(store.issue(db, { channel: " slack", externalId: "U-ANA" })).reason).toBe("invalid_input");
    expect(store.size()).toBe(0);

    const sqlite = plainStore();
    addRow.person(sqlite, "ana", "Ana", 1);
    addRow.identity(sqlite, "slack", "U-ANA", "ana"); addRow.identity(sqlite, "slack", "U-ANA", "ana");
    expect(refusal(store.issue(sqlite, { channel: "slack", externalId: "U-ANA" })).reason).toBe("ambiguous");
    expect(store.size()).toBe(0);

    const personal = new DatabaseSync(":memory:");
    close.push(personal);
    expect(refusal(store.issue(personal, { channel: "slack", externalId: "U-ANA" })).reason).toBe("no_team");
  });

  it("refuses malformed tokens as invalid_input before any lookup and an unknown well-formed token as unknown_session", () => {
    const db = oneDb("tokens"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, { channel: "slack", id: "U-ANA" });
    const store = new MemberSessionStore({ now: () => T0 });
    const session = issued(store.issue(db, { channel: "slack", externalId: "U-ANA" }));

    for (const bad of [undefined, null, 7, "", "short", "A".repeat(MEMBER_SESSION_LIMITS.token + 1), `${session.token} `, `${session.token}, ${session.token}`, `${session.token}\n`, "A".repeat(20) + "!"]) {
      const result = refusal(store.resolve(db, bad));
      expect(result.reason, JSON.stringify(bad)).toBe("invalid_input");
      expect(JSON.stringify(result)).not.toContain(session.token);
    }
    expect(refusal(store.resolve(db, UNKNOWN_TOKEN)).reason).toBe("unknown_session");
    expect(refusal(store.resolve(db, "A".repeat(201))).reason).toBe("invalid_input");
  });

  it("expires a session at its ttl, prunes it, and validates store and per-session ttl options", () => {
    const db = oneDb("expiry"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, { channel: "slack", id: "U-ANA" });
    let now = T0;
    const store = new MemberSessionStore({ now: () => now, ttlMs: 1_000 });
    const session = issued(store.issue(db, { channel: "slack", externalId: "U-ANA" }));

    now = T0 + 999;
    expect(store.resolve(db, session.token)).toMatchObject({ ok: true, personId: ana });
    now = T0 + 1_000;
    expect(refusal(store.resolve(db, session.token)).reason).toBe("expired");
    expect(store.size()).toBe(0);
    // The expired record was dropped: a second try is refused as an unknown session and never resolves.
    expect(refusal(store.resolve(db, session.token)).reason).toBe("unknown_session");

    // A per-session ttl different from the store's; over the maximum is a programmer error, as is a zero ttl.
    const short = issued(store.issue(db, { channel: "slack", externalId: "U-ANA" }, { ttlMs: 10 }));
    expect(short.expiresAt).toBe(iso(T0 + 1_000 + 10));
    for (const bad of [0, -1, 1.5, Number.NaN, MEMBER_SESSION_LIMITS.maxTtlMs + 1]) {
      expect(() => store.issue(db, { channel: "slack", externalId: "U-ANA" }, { ttlMs: bad })).toThrow(TypeError);
    }
    expect(() => new MemberSessionStore({ ttlMs: 0 })).toThrow(TypeError);
    expect(() => new MemberSessionStore({ maxSessions: 0 })).toThrow(TypeError);
    expect(() => new MemberSessionStore({ now: "later" as never })).toThrow(TypeError);
  });

  it("revokes one session, one session by id or every session of a person, and revocation outlasts the token", () => {
    const db = oneDb("revoke"), team = teamOn(db);
    const ana = team.addPerson("Ana"), ben = team.addPerson("Ben");
    team.link(ana, { channel: "slack", id: "U-ANA" }); team.link(ben, { channel: "slack", id: "U-BEN" });
    const store = new MemberSessionStore({ now: () => T0 });
    const a1 = issued(store.issue(db, { channel: "slack", externalId: "U-ANA" }));
    const a2 = issued(store.issue(db, { channel: "slack", externalId: "U-ANA" }));
    const b1 = issued(store.issue(db, { channel: "slack", externalId: "U-BEN" }));

    expect(store.revoke(a1.token)).toBe(true);
    expect(store.revoke(a1.token)).toBe(false);
    expect(store.revoke("not a token")).toBe(false);
    expect(refusal(store.resolve(db, a1.token)).reason).toBe("revoked");
    expect(store.resolve(db, a2.token)).toMatchObject({ ok: true, personId: ana });

    expect(store.revokeSession(a2.sessionId)).toBe(true);
    expect(store.revokeSession(a2.sessionId)).toBe(false);
    expect(refusal(store.resolve(db, a2.token)).reason).toBe("revoked");

    expect(store.revokePerson(ana)).toBe(0);
    expect(store.revokePerson(ben)).toBe(1);
    expect(refusal(store.resolve(db, b1.token)).reason).toBe("revoked");
    expect(store.revokePerson(7)).toBe(0);
  });

  it("re-checks the person and their identity on every resolution: switched off, removed, re-linked or duplicated all fail closed", () => {
    const db = oneDb("recheck"), team = teamOn(db);
    const ana = team.addPerson("Ana"), ben = team.addPerson("Ben");
    team.link(ana, { channel: "slack", id: "U-ANA" }); team.link(ben, { channel: "slack", id: "U-BEN" });
    const store = new MemberSessionStore({ now: () => T0 });
    const session = issued(store.issue(db, { channel: "slack", externalId: "U-ANA" }));

    team.setActive(ana, false);
    expect(refusal(store.resolve(db, session.token)).reason).toBe("inactive");
    team.setActive(ana, true);
    expect(store.resolve(db, session.token)).toMatchObject({ ok: true, personId: ana });

    // The identity is re-linked to another person: the session does not follow it.
    db.sqlite.prepare("UPDATE team_identities SET person_id = ? WHERE channel = 'slack' AND external_id = 'U-ANA'").run(ben);
    expect(refusal(store.resolve(db, session.token)).reason).toBe("ambiguous");
    db.sqlite.prepare("UPDATE team_identities SET person_id = ? WHERE channel = 'slack' AND external_id = 'U-ANA'").run(ana);
    expect(store.resolve(db, session.token)).toMatchObject({ ok: true, personId: ana });

    // The identity row is taken away: unknown, and it works again when the same mapping is restored.
    db.sqlite.prepare("DELETE FROM team_identities WHERE channel = 'slack' AND external_id = 'U-ANA'").run();
    expect(refusal(store.resolve(db, session.token)).reason).toBe("unknown");
    db.sqlite.prepare("INSERT INTO team_identities (channel, external_id, person_id, verified_at) VALUES ('slack', 'U-ANA', ?, '2030-01-01T00:00:00.000Z')").run(ana);
    expect(store.resolve(db, session.token)).toMatchObject({ ok: true, personId: ana });

    // A duplicated identity row is ambiguous; a person row that disappears is unknown.
    const sqlite = plainStore();
    addRow.person(sqlite, "ana", "Ana", 1); addRow.identity(sqlite, "slack", "U-ANA", "ana");
    const plain = new MemberSessionStore({ now: () => T0 });
    const plainSession = issued(plain.issue(sqlite, { channel: "slack", externalId: "U-ANA" }));
    addRow.identity(sqlite, "slack", "U-ANA", "ana");
    expect(refusal(plain.resolve(sqlite, plainSession.token)).reason).toBe("ambiguous");
    sqlite.exec("DELETE FROM team_identities; DELETE FROM team_people;");
    addRow.identity(sqlite, "slack", "U-ANA", "ana");
    expect(refusal(plain.resolve(sqlite, plainSession.token)).reason).toBe("unknown");
  });

  it("does not resolve a session issued in one workspace against another workspace or a personal one", () => {
    const dbA = oneDb("ws-a"), teamA = teamOn(dbA);
    const ana = teamA.addPerson("Ana"); teamA.link(ana, { channel: "slack", id: "U-ANA" });
    const dbB = oneDb("ws-b"), teamB = teamOn(dbB);
    const other = teamB.addPerson("Other"); teamB.link(other, { channel: "slack", id: "U-OTHER" });
    const personal = oneDb("ws-personal");
    const store = new MemberSessionStore({ now: () => T0 });
    const session = issued(store.issue(dbA, { channel: "slack", externalId: "U-ANA" }));

    expect(store.resolve(dbA, session.token)).toMatchObject({ ok: true, personId: ana });
    expect(refusal(store.resolve(dbB, session.token)).reason).toBe("unknown");
    expect(refusal(store.resolve(personal, session.token)).reason).toBe("no_team");
  });

  it("refuses to issue past maxSessions rather than evicting a live session, and prunes expired or revoked ones first", () => {
    const db = oneDb("capacity"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, { channel: "slack", id: "U-ANA" });
    let now = T0;
    const store = new MemberSessionStore({ now: () => now, maxSessions: 2 });
    const first = issued(store.issue(db, { channel: "slack", externalId: "U-ANA" }, { ttlMs: 100 }));
    const second = issued(store.issue(db, { channel: "slack", externalId: "U-ANA" }, { ttlMs: 1_000 }));

    expect(refusal(store.issue(db, { channel: "slack", externalId: "U-ANA" })).reason).toBe("too_many_sessions");
    expect(store.resolve(db, first.token)).toMatchObject({ ok: true });
    expect(store.resolve(db, second.token)).toMatchObject({ ok: true });

    // Revoking frees a slot; both live sessions are still live before the first expires.
    store.revoke(first.token);
    const third = issued(store.issue(db, { channel: "slack", externalId: "U-ANA" }, { ttlMs: 5_000 }));
    expect(store.size()).toBe(2);
    expect(refusal(store.issue(db, { channel: "slack", externalId: "U-ANA" })).reason).toBe("too_many_sessions");

    // Expiry frees a slot too: the second session expired at T0 + 1,000 while the third is still live.
    now = T0 + 1_000;
    expect(refusal(store.resolve(db, second.token)).reason).toBe("expired");
    expect(store.size()).toBe(1);
    expect(store.resolve(db, third.token)).toMatchObject({ ok: true });
    expect(issued(store.issue(db, { channel: "slack", externalId: "U-ANA" })).ok).toBe(true);
    expect(refusal(store.issue(db, { channel: "slack", externalId: "U-ANA" })).reason).toBe("too_many_sessions");
  });

  it("keeps tokens, person ids, channel ids and names out of every refusal", () => {
    const db = oneDb("quiet-2"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, { channel: "slack", id: "U-ANA" });
    team.setActive(ana, false);
    const store = new MemberSessionStore({ now: () => T0 });
    const text = JSON.stringify([
      store.resolve(db, UNKNOWN_TOKEN),
      store.resolve(db, "bad token!"),
      store.issue(db, { channel: "slack", externalId: "U-ANA" }),
      store.issue(db, { channel: "slack", externalId: "U-NOBODY" }),
    ]);
    for (const secret of [UNKNOWN_TOKEN, ana, "Ana", "U-ANA", "U-NOBODY", "slack"]) expect(text).not.toContain(secret);
  });
});
