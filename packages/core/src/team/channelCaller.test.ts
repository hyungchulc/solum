import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import type { RetrievalAccessPolicy } from "../security/retrievalRbac.js";
import {
  CHANNEL_CALLER_LIMITS, CHANNEL_CALLER_REASONS, resolveChannelCaller, type ChannelCallerResolution, type RefusedChannelCaller,
} from "./channelCaller.js";
import { Team, type Caller } from "./team.js";

/**
 * Channel identity resolution (#159, Slice 8): a verified `(channel, externalId)` resolves to one active person with
 * their stored role and group keys, read-only, and every doubt is refused with a fixed reason and nothing else.
 */

const POLICY: RetrievalAccessPolicy = {
  allow: [{ allowedRoles: ["ceo"] }, { allowedGroups: ["marketing"], tags: ["POLICY_SECRET_TAG"] }],
  explicitDeny: [{ tags: ["POLICY_SECRET_DENY"] }],
};

let base: string;
const close: (OneDb | DatabaseSync)[] = [];

beforeEach(() => { base = mkdtempSync(join(tmpdir(), "solum 채널 ")); });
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

const from = (id: string, channel = "slack"): Caller => ({ channel, id, agent: "helper" });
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

function refusal(result: ChannelCallerResolution): RefusedChannelCaller {
  if (result.ok) throw new Error("Expected a refusal, got a resolved caller.");
  expect(result.ok).toBe(false);
  return result;
}

/** A hand-built database with the columns the helper reads, without primary keys or constraints that a damaged or older store may lack. */
function plainStore() {
  const sqlite = new DatabaseSync(":memory:");
  close.push(sqlite);
  sqlite.exec(`
    CREATE TABLE team_people (id TEXT, name TEXT, active INTEGER, created_at TEXT);
    CREATE TABLE team_identities (channel TEXT, external_id TEXT, person_id TEXT, verified_at TEXT);
    CREATE TABLE team_rbac_people (person_id TEXT, roles TEXT, groups TEXT, updated_at TEXT);
  `);
  return sqlite;
}
const addRow = {
  person: (sqlite: DatabaseSync, id: string, name: string, active: number) =>
    sqlite.prepare("INSERT INTO team_people VALUES (?, ?, ?, '2030-01-01T00:00:00.000Z')").run(id, name, active),
  identity: (sqlite: DatabaseSync, channel: string, externalId: string, personId: string) =>
    sqlite.prepare("INSERT INTO team_identities VALUES (?, ?, ?, '2030-01-01T00:00:00.000Z')").run(channel, externalId, personId),
  membership: (sqlite: DatabaseSync, personId: string, roles: string, groups: string) =>
    sqlite.prepare("INSERT INTO team_rbac_people VALUES (?, ?, ?, '2030-01-01T00:00:00.000Z')").run(personId, roles, groups),
};

describe("a linked, active person with stored keys", () => {
  it("resolves to their person id, channel, active flag and normalized role and group keys", () => {
    const db = oneDb("server"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, from("U-ANA"));
    team.setMemberships(ana, { roles: ["CEO", "ceo"], groups: ["Marketing"] });
    const before = snapshot(db.sqlite);

    expect(resolveChannelCaller(db, { channel: "slack", externalId: "U-ANA" })).toEqual({
      ok: true, personId: ana, channel: "slack", active: true, roles: ["ceo"], groups: ["marketing"],
    });
    expect(snapshot(db.sqlite)).toEqual(before);
  });

  it("reads the same through a raw SQLite handle, normalizes stored keys and accepts only one side of the keys", () => {
    const db = oneDb("server"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, from("U-ANA"));
    // A row written by hand: the helper reads it back with the same normalization as the retrieval filter.
    db.sqlite.prepare("INSERT INTO team_rbac_people (person_id, roles, groups, updated_at) VALUES (?, ?, ?, '2030-01-01T00:00:00.000Z')").run(ana, '[" CEO ", "ceo"]', "[]");
    expect(resolveChannelCaller(db.sqlite, { channel: "slack", externalId: "U-ANA" })).toEqual({
      ok: true, personId: ana, channel: "slack", active: true, roles: ["ceo"], groups: [],
    });
  });

  it("keeps other people, names, policy text and policy ids out of the answer", () => {
    const db = oneDb("server"), team = teamOn(db);
    const ana = team.addPerson("Ana"), ben = team.addPerson("Ben");
    team.link(ana, from("U-ANA")); team.link(ben, from("U-BEN"));
    team.setMemberships(ana, { roles: ["ceo"], groups: ["marketing"] });
    team.setMemberships(ben, { roles: ["finance_intern"], groups: ["finance"] });
    team.saveRetrievalPolicy("policy-secret-id", POLICY);

    const result = resolveChannelCaller(db, { channel: "slack", externalId: "U-ANA" });
    expect(result.ok).toBe(true);
    const text = JSON.stringify(result);
    for (const secret of [ben, "Ana", "Ben", "policy-secret-id", "POLICY_SECRET_TAG", "POLICY_SECRET_DENY", "explicitDeny", "finance_intern", "U-BEN"]) {
      expect(text).not.toContain(secret);
    }
    expect(refusal(resolveChannelCaller(db, { channel: "slack", externalId: "U-NOBODY" })).reason).toBe("unknown");
  });
});

describe("refusals", () => {
  it("refuses an unregistered identity, another channel's id and an identity that points to no person", () => {
    const db = oneDb("server"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, from("U-ANA"));
    team.setMemberships(ana, { roles: ["ceo"], groups: [] });

    expect(refusal(resolveChannelCaller(db, { channel: "slack", externalId: "U-UNKNOWN" })).reason).toBe("unknown");
    expect(refusal(resolveChannelCaller(db, { channel: "teams", externalId: "U-ANA" })).reason).toBe("unknown");
    expect(refusal(resolveChannelCaller(db, { channel: "Slack", externalId: "U-ANA" })).reason).toBe("unknown");

    const sqlite = plainStore();
    addRow.identity(sqlite, "slack", "U-GHOST", "no-such-person");
    expect(refusal(resolveChannelCaller(sqlite, { channel: "slack", externalId: "U-GHOST" })).reason).toBe("unknown");
  });

  it("refuses a person who is switched off, and resolves again once they are switched back on", () => {
    const db = oneDb("server"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, from("U-ANA"));
    team.setMemberships(ana, { roles: ["ceo"], groups: [] });
    team.setActive(ana, false);
    const before = snapshot(db.sqlite);
    expect(refusal(resolveChannelCaller(db, { channel: "slack", externalId: "U-ANA" })).reason).toBe("inactive");
    expect(snapshot(db.sqlite)).toEqual(before);
    team.setActive(ana, true);
    expect(resolveChannelCaller(db, { channel: "slack", externalId: "U-ANA" })).toMatchObject({ ok: true, personId: ana });
  });

  it("refuses an active value that is not the integer 1", () => {
    const sqlite = plainStore();
    addRow.person(sqlite, "ana", "Ana", 2);
    addRow.identity(sqlite, "slack", "U-ANA", "ana");
    addRow.membership(sqlite, "ana", '["ceo"]', "[]");
    expect(refusal(resolveChannelCaller(sqlite, { channel: "slack", externalId: "U-ANA" })).reason).toBe("inactive");
  });

  it("fails closed as ambiguous when one identity maps to two people, is duplicated, or matches two person rows — without naming either", () => {
    const twoPeople = plainStore();
    addRow.person(twoPeople, "ana", "Ana", 1); addRow.person(twoPeople, "ben", "Ben", 1);
    addRow.identity(twoPeople, "slack", "U-DUP", "ana"); addRow.identity(twoPeople, "slack", "U-DUP", "ben");
    addRow.membership(twoPeople, "ana", '["ceo"]', "[]"); addRow.membership(twoPeople, "ben", '["finance_intern"]', "[]");
    const dup = refusal(resolveChannelCaller(twoPeople, { channel: "slack", externalId: "U-DUP" }));
    expect(dup.reason).toBe("ambiguous");
    expect(JSON.stringify(dup)).not.toContain("ana");
    expect(JSON.stringify(dup)).not.toContain("ben");

    const samePersonTwice = plainStore();
    addRow.person(samePersonTwice, "ana", "Ana", 1);
    addRow.identity(samePersonTwice, "slack", "U-TWICE", "ana"); addRow.identity(samePersonTwice, "slack", "U-TWICE", "ana");
    addRow.membership(samePersonTwice, "ana", '["ceo"]', "[]");
    expect(refusal(resolveChannelCaller(samePersonTwice, { channel: "slack", externalId: "U-TWICE" })).reason).toBe("ambiguous");

    const twoPersonRows = plainStore();
    addRow.person(twoPersonRows, "ana", "Ana", 1); addRow.person(twoPersonRows, "ana", "Ana again", 1);
    addRow.identity(twoPersonRows, "slack", "U-ANA", "ana");
    addRow.membership(twoPersonRows, "ana", '["ceo"]', "[]");
    expect(refusal(resolveChannelCaller(twoPersonRows, { channel: "slack", externalId: "U-ANA" })).reason).toBe("ambiguous");
  });

  it("refuses a person without stored keys, a row with both lists empty and two membership rows, never returning empty keys", () => {
    const db = oneDb("server"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, from("U-ANA"));
    expect(refusal(resolveChannelCaller(db, { channel: "slack", externalId: "U-ANA" })).reason).toBe("membership_missing");

    db.sqlite.prepare("INSERT INTO team_rbac_people (person_id, roles, groups, updated_at) VALUES (?, '[]', '[]', '2030-01-01T00:00:00.000Z')").run(ana);
    const empty = refusal(resolveChannelCaller(db, { channel: "slack", externalId: "U-ANA" }));
    expect(empty.reason).toBe("membership_missing");
    expect(JSON.stringify(empty)).not.toContain("ceo");

    const twoRows = plainStore();
    addRow.person(twoRows, "ana", "Ana", 1); addRow.identity(twoRows, "slack", "U-ANA", "ana");
    addRow.membership(twoRows, "ana", '["ceo"]', "[]"); addRow.membership(twoRows, "ana", '["intern"]', "[]");
    expect(refusal(resolveChannelCaller(twoRows, { channel: "slack", externalId: "U-ANA" })).reason).toBe("ambiguous");
  });

  it.each([
    ["not JSON", "not-json", "[]"],
    ["a JSON object", '{"ceo":true}', "[]"],
    ["a JSON string", '"ceo"', "[]"],
    ["a list with a non-string", "[1]", "[]"],
    ["a list with an empty key", '[""]', "[]"],
    ["a list with a control character", '["ce\\u0000o"]', "[]"],
    ["a non-array groups value", '["ceo"]', '{"finance":true}'],
    ["a non-text column value", null, "[]"],
  ])("fails closed as membership_malformed for %s in the stored keys", (_name, roles, groups) => {
    const sqlite = plainStore();
    addRow.person(sqlite, "ana", "Ana", 1); addRow.identity(sqlite, "slack", "U-ANA", "ana");
    if (roles === null) addRow.membership(sqlite, "ana", "[]", groups);
    else addRow.membership(sqlite, "ana", roles, groups);
    if (roles === null) sqlite.prepare("UPDATE team_rbac_people SET roles = NULL WHERE person_id = 'ana'").run();
    const result = refusal(resolveChannelCaller(sqlite, { channel: "slack", externalId: "U-ANA" }));
    expect(result.reason).toBe("membership_malformed");
    expect(result.detail).toBe(CHANNEL_CALLER_REASONS.membership_malformed);
  });
});

describe("input pollution", () => {
  const invalid: [string, unknown][] = [
    ["an empty channel", { channel: "", externalId: "U-ANA" }],
    ["a blank channel", { channel: "   ", externalId: "U-ANA" }],
    ["a leading space in the channel", { channel: " slack", externalId: "U-ANA" }],
    ["a trailing space in the external id", { channel: "slack", externalId: "U-ANA " }],
    ["an inner space in the external id", { channel: "slack", externalId: "U ANA" }],
    ["a tab in the channel", { channel: "sla\tck", externalId: "U-ANA" }],
    ["a line break in the external id", { channel: "slack", externalId: "U-ANA\n" }],
    ["a NUL in the external id", { channel: "slack", externalId: "U-ANA\u0000" }],
    ["a DEL in the channel", { channel: "slack\u007f", externalId: "U-ANA" }],
    ["a zero-width space in the channel", { channel: "slac\u200bk", externalId: "U-ANA" }],
    ["a bidi override in the external id", { channel: "slack", externalId: "U-\u202eANA" }],
    ["a non-breaking space in the channel", { channel: "sla\u00a0ck", externalId: "U-ANA" }],
    ["an over-long channel", { channel: "c".repeat(CHANNEL_CALLER_LIMITS.channel + 1), externalId: "U-ANA" }],
    ["an over-long external id", { channel: "slack", externalId: "e".repeat(CHANNEL_CALLER_LIMITS.externalId + 1) }],
    ["a numeric channel", { channel: 1, externalId: "U-ANA" }],
    ["a numeric external id", { channel: "slack", externalId: 1 }],
    ["a missing external id", { channel: "slack" }],
    ["null", null],
    ["a list", []],
    ["a string", "slack:U-ANA"],
  ];

  it.each(invalid)("refuses %s as invalid_input with fixed wording and no echo", (_name, input) => {
    const db = oneDb("personal");
    const before = snapshot(db.sqlite);
    const result = refusal(resolveChannelCaller(db, input as { channel: string; externalId: string }));
    expect(result.reason).toBe("invalid_input");
    expect(result.detail).toBe(CHANNEL_CALLER_REASONS.invalid_input);
    expect(Object.keys(result).sort()).toEqual(["detail", "ok", "reason"]);
    expect(snapshot(db.sqlite)).toEqual(before);
  });

  it("refuses invalid input before reading the database at all", () => {
    // No team tables: a valid input is no_team, an invalid one is still invalid_input.
    const db = oneDb("personal");
    expect(refusal(resolveChannelCaller(db, { channel: "slack", externalId: "U-ANA" })).reason).toBe("no_team");
    expect(refusal(resolveChannelCaller(db, { channel: "slack\n", externalId: "U-ANA" })).reason).toBe("invalid_input");
  });

  it("accepts values at the limits and refuses one character over", () => {
    const db = oneDb("server"), team = teamOn(db);
    const channel = "c".repeat(CHANNEL_CALLER_LIMITS.channel), externalId = "e".repeat(CHANNEL_CALLER_LIMITS.externalId);
    const ana = team.addPerson("Ana"); team.link(ana, from(externalId, channel));
    team.setMemberships(ana, { roles: ["ceo"], groups: [] });
    expect(resolveChannelCaller(db, { channel, externalId })).toMatchObject({ ok: true, personId: ana, channel });
    expect(refusal(resolveChannelCaller(db, { channel: `${channel}c`, externalId })).reason).toBe("invalid_input");
    expect(refusal(resolveChannelCaller(db, { channel, externalId: `${externalId}e` })).reason).toBe("invalid_input");
  });
});

describe("read-only in every workspace", () => {
  it("creates no team table and changes nothing in a personal workspace", () => {
    const db = oneDb("personal");
    const before = snapshot(db.sqlite);
    expect(before.tables).toEqual([]);
    expect(refusal(resolveChannelCaller(db, { channel: "slack", externalId: "U-ANA" })).reason).toBe("no_team");
    expect(snapshot(db.sqlite)).toEqual(before);
    expect(teamTablesOf(db.sqlite)).toEqual([]);
  });

  it("creates no #159 table and changes nothing in a legacy team workspace", () => {
    const db = oneDb("legacy"), team = teamOn(db);
    const ana = team.addPerson("Ana"); team.link(ana, from("U-ANA"));
    db.sqlite.exec("DROP TABLE team_rbac_people");
    const before = snapshot(db.sqlite);
    expect(before.tables).not.toContain("team_rbac_people");

    const result = refusal(resolveChannelCaller(db, { channel: "slack", externalId: "U-ANA" }));
    expect(result.reason).toBe("membership_missing");
    expect(snapshot(db.sqlite)).toEqual(before);
    expect(teamTablesOf(db.sqlite)).not.toContain("team_rbac_people");
  });

  it("fails closed as no_team when a partial legacy workspace lacks one of the identity tables, and writes nothing", () => {
    const db = oneDb("partial");
    db.sqlite.exec("CREATE TABLE team_people (id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)");
    const before = snapshot(db.sqlite);
    expect(refusal(resolveChannelCaller(db, { channel: "slack", externalId: "U-ANA" })).reason).toBe("no_team");
    expect(snapshot(db.sqlite)).toEqual(before);
  });

  it("does not write on the refusal paths of a damaged store", () => {
    const sqlite = plainStore();
    addRow.person(sqlite, "ana", "Ana", 1); addRow.identity(sqlite, "slack", "U-ANA", "ana");
    addRow.membership(sqlite, "ana", "not-json", "[]");
    const before = snapshot(sqlite);
    expect(refusal(resolveChannelCaller(sqlite, { channel: "slack", externalId: "U-ANA" })).reason).toBe("membership_malformed");
    expect(refusal(resolveChannelCaller(sqlite, { channel: "slack", externalId: "U-X" })).reason).toBe("unknown");
    expect(snapshot(sqlite)).toEqual(before);
  });

  it("fails closed as unavailable when the identity table cannot be read", () => {
    const sqlite = new DatabaseSync(":memory:");
    close.push(sqlite);
    sqlite.exec("CREATE TABLE team_people (id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL); CREATE TABLE team_identities (wrong_column TEXT);");
    const before = snapshot(sqlite);
    const result = refusal(resolveChannelCaller(sqlite, { channel: "slack", externalId: "U-ANA" }));
    expect(result.reason).toBe("unavailable");
    expect(result.detail).toBe(CHANNEL_CALLER_REASONS.unavailable);
    expect(snapshot(sqlite)).toEqual(before);
  });
});
