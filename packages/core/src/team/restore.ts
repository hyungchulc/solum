import type { DatabaseSync } from "node:sqlite";
import { hasTeam } from "./team.js";

type Row = Record<string, string | number | null>;
type Rights = Record<"people" | "identities" | "members" | "sources" | "entries" | "madeFrom" | "access", Row[]> & { rbacPeople: Row[]; policies: Row[] };

const all = (sqlite: DatabaseSync, table: string) => sqlite.prepare(`SELECT * FROM ${table}`).all() as Row[];
const exists = (sqlite: DatabaseSync, table: string) => sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table) !== undefined;
const keyOf = (row: Row, ...columns: string[]) => JSON.stringify(columns.map((name) => row[name]));

/** The rights in a workspace that nothing has open. Missing without a team. */
export const rightsIn = (sqlite: DatabaseSync): Rights | undefined => hasTeam(sqlite) ? {
  people: all(sqlite, "team_people"), identities: all(sqlite, "team_identities"), members: all(sqlite, "team_members"), sources: all(sqlite, "team_sources"),
  entries: all(sqlite, "team_entries"), madeFrom: all(sqlite, "team_made_from"), access: all(sqlite, "team_access"),
  // A team made before the policy was stored (#159) has none of these.
  rbacPeople: exists(sqlite, "team_rbac_people") ? all(sqlite, "team_rbac_people") : [],
  policies: exists(sqlite, "team_rbac_policies") ? all(sqlite, "team_rbac_policies") : [],
} : undefined;

/**
 * After a restore, somebody reads only what both the backup and the workspace of before (`now`) let them read. The backup alone would
 * give back what was taken away since. The workspace of before alone would open an older text, which may have been why fewer people had
 * the right then. Where the two cannot be put together, it is for nobody until somebody says who. Without a `now` that has a team,
 * nothing says what was taken away, so everybody is off. The caller holds the transaction. Doing it twice changes nothing more.
 */
export function restoreRights(sqlite: DatabaseSync, now: Rights | undefined): void {
  if (!hasTeam(sqlite)) return;
  // What the systems said then is no answer now.
  sqlite.exec("DELETE FROM team_checks");
  const rbac = exists(sqlite, "team_rbac_people") && exists(sqlite, "team_rbac_policies");
  if (!now) {
    sqlite.exec("UPDATE team_people SET active = 0");
    // A policy and role keys from the backup are a gate that nobody has agreed to since.
    if (rbac) { sqlite.exec("DELETE FROM team_rbac_policies"); sqlite.exec("DELETE FROM team_rbac_people"); }
    return;
  }
  const then = rightsIn(sqlite)!;

  const active = new Set(now.people.filter((row) => row.active === 1).map((row) => row.id));
  for (const { id } of then.people) if (!active.has(id!)) sqlite.prepare("UPDATE team_people SET active = 0 WHERE id = ?").run(id!);
  const known = new Set(now.identities.map((row) => keyOf(row, "channel", "external_id", "person_id")));
  for (const row of then.identities) if (!known.has(keyOf(row, "channel", "external_id", "person_id"))) sqlite.prepare("DELETE FROM team_identities WHERE channel = ? AND external_id = ?").run(row.channel!, row.external_id!);
  const members = new Set(now.members.map((row) => keyOf(row, "group_id", "person_id")));
  for (const row of then.members) if (!members.has(keyOf(row, "group_id", "person_id"))) sqlite.prepare("DELETE FROM team_members WHERE group_id = ? AND person_id = ?").run(row.group_id!, row.person_id!);

  const closed = new Set<string>();
  const sources = new Map(now.sources.map((row) => [row.id, row]));
  for (const row of then.sources) {
    const today = sources.get(row.id!);
    if (!today || (row.system !== null && keyOf(today, "system", "place") !== keyOf(row, "system", "place"))) closed.add(row.id as string);
    // A system that has a say since then keeps it.
    else sqlite.prepare("UPDATE team_sources SET system = ?, place = ? WHERE id = ?").run(today.system!, today.place!, row.id!);
  }
  const entries = new Map(now.entries.map((row) => [row.id, row]));
  for (const row of then.entries) {
    const today = entries.get(row.id!);
    if (today && keyOf(today, "source_id", "own_list") === keyOf(row, "source_id", "own_list")) continue;
    closed.add(row.id as string);
    sqlite.prepare("UPDATE team_entries SET own_list = 1 WHERE id = ?").run(row.id!);
  }
  // More to be able to read is never more rights.
  for (const row of now.madeFrom) sqlite.prepare("INSERT OR IGNORE INTO team_made_from SELECT id, ? FROM team_entries WHERE id = ?").run(row.from_id!, row.entry_id!);

  const lists = (rows: Row[]) => {
    const byObject = new Map<string, Map<string, number>>();
    for (const { object, who, can_write } of rows) byObject.set(object as string, (byObject.get(object as string) ?? new Map<string, number>()).set(who as string, can_write as number));
    return byObject;
  };
  const before = lists(then.access), today = lists(now.access);
  const add = sqlite.prepare("INSERT INTO team_access VALUES (?, ?, ?)");
  sqlite.exec("DELETE FROM team_access");
  for (const [object, old] of before) {
    const current = closed.has(object) ? undefined : today.get(object);
    if (!current) continue;
    for (const who of new Set([...old.keys(), ...current.keys()])) {
      const a = rightOf(old, who), b = rightOf(current, who);
      if (a !== undefined && b !== undefined) add.run(object, who, Math.min(a, b));
    }
  }
  restoreRbac(sqlite, then, now);
}

/**
 * The role keys and the company retrieval policy are a second gate in front of a question (#159). After a restore, a person
 * keeps that gate only as the workspace of before had it: a role or a policy that was changed or taken away since does not come
 * back from the backup, and where the two policies cannot be put together nothing is retrieved until somebody saves one again.
 */
function restoreRbac(sqlite: DatabaseSync, then: Rights, now: Rights): void {
  const activeOf = (rows: Row[]) => rows.find((row) => row.active === 1);
  const was = activeOf(now.policies), back = activeOf(then.policies);
  // No policy on either side: the role keys gate nothing.
  if (!was && !back) return;
  // No policy before the restore: the gate of the backup applies, with the role keys that came with it.
  if (!was) return;
  if (!back) {
    // The backup had no policy, and the workspace of before had one: keep the gate of before as it was.
    sqlite.exec("DELETE FROM team_rbac_policies");
    sqlite.prepare("INSERT INTO team_rbac_policies (id, revision, active, policy, updated_at) VALUES (?, ?, 1, ?, ?)").run(was.id!, was.revision!, was.policy!, was.updated_at!);
    sqlite.exec("DELETE FROM team_rbac_people");
    const put = sqlite.prepare("INSERT INTO team_rbac_people (person_id, roles, groups, updated_at) VALUES (?, ?, ?, ?)");
    for (const row of now.rbacPeople) put.run(row.person_id!, row.roles!, row.groups!, row.updated_at!);
    return;
  }
  if (keyOf(was, "id", "revision", "active", "policy") === keyOf(back, "id", "revision", "active", "policy")) {
    // The same policy: a person keeps their role keys only where the workspace of before had the same.
    const same = new Map(now.rbacPeople.map((row) => [row.person_id as string, keyOf(row, "roles", "groups")]));
    for (const row of then.rbacPeople) if (same.get(row.person_id as string) !== keyOf(row, "roles", "groups")) sqlite.prepare("DELETE FROM team_rbac_people WHERE person_id = ?").run(row.person_id!);
    return;
  }
  // Two policies that cannot be put together: until somebody saves a policy again, every question retrieves nothing.
  sqlite.exec("DELETE FROM team_rbac_policies");
  sqlite.prepare("INSERT INTO team_rbac_policies (id, revision, active, policy, updated_at) VALUES (?, ?, 1, ?, ?)")
    .run("restore-denied", Math.max(Number(was.revision), Number(back.revision)) + 1, JSON.stringify({ allow: [] }), String(back.updated_at ?? was.updated_at ?? ""));
}

/** What a list gives to somebody, also through everybody. */
function rightOf(list: Map<string, number>, who: string): number | undefined {
  const given = [list.get(who), list.get("everyone")].filter((right) => right !== undefined);
  return given.length ? Math.max(...given) : undefined;
}
