import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBackup } from "../backup/backup.js";
import { applyRestore, prepareRestore } from "../backup/restore.js";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { restoreRights, rightsIn } from "./restore.js";
import { Team, type Access } from "./team.js";
import type { RetrievalAccessPolicy } from "../security/retrievalRbac.js";

let base: string, workspace: string, db: OneDb, team: Team, says: boolean;
const start = async () => {
  db = new OneDb({ workspaceDir: workspace });
  const hub = new MemoryHub(workspace);
  await hub.init();
  return hub;
};
const options = { check: async () => says };
beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "solum-team-restore-"));
  workspace = join(base, "server");
  says = true;
  const hub = await start();
  team = Team.setUp(db, hub, options);
});
afterEach(() => { db.close(); rmSync(base, { recursive: true, force: true }); });

const person = (name: string) => { const id = team.addPerson(name); team.link(id, { channel: "slack", id: name }); return id; };
const only = (...ids: string[]): Access[] => ids.map((id) => ({ who: `person:${id}` }));
const record = (id: string, filed: Parameters<Team["file"]>[1]) => { db.createRecord({ id, type: "note", title: id, provenance: "user_direct" }); team.file(`record:${id}`, filed); };
const reads = async (name: string, ...ids: string[]) => {
  const asking = await team.ask({ channel: "slack", id: name }), found: string[] = [];
  for (const id of ids) if (await asking.read(id.includes(":") ? id : `record:${id}`)) found.push(id);
  return found;
};
/** Goes back to a backup of now, after `since` has changed things. */
async function back(since: () => void | Promise<void>, before?: () => void) {
  const { name } = await createBackup(db, join(base, "backups"));
  await since();
  await prepareRestore(db, join(base, "backups"), name);
  db.close();
  before?.();
  expect(await applyRestore(workspace)).toMatchObject({ done: true });
  const hub = await start();
  team = Team.of(db, hub, options)!;
}

describe("a restore on a server with a team", () => {
  it("gives nobody back what was taken away since the backup, and nobody what was only given after it", async () => {
    const [ana, ben, cleo, dora] = ["ana", "ben", "cleo", "dora"].map(person) as [string, string, string, string], staff = team.addGroup("Staff");
    for (const id of [ana, ben]) team.setMember(staff, id, true);
    const wiki = team.addSource("Wiki", [{ who: "everyone", write: true }]), drive = team.addSource("Drive", [{ who: "everyone" }], { system: "drive", place: "1" }), later = team.addSource("Later", [{ who: "everyone" }]);
    record("same", { access: [{ who: `group:${staff}` }] }); record("narrowed", { access: only(ana, ben) }); record("widened", { access: only(ana) });
    record("group", { access: [{ who: "everyone" }] }); record("wiki", { source: wiki }); record("drive", { source: drive }); record("later", { source: later }); record("moved", { source: wiki });
    await back(() => {
      team.setActive(cleo, false); team.unlink({ channel: "slack", id: "dora" }); team.setMember(staff, ben, false); team.setMember(staff, cleo, true);
      team.file("record:narrowed", { access: only(ana) }); team.file("record:widened", { access: [{ who: "everyone" }] }); team.file("record:group", { access: only(ben) });
      team.setSourceAccess(wiki, [{ who: "everyone" }]); team.file("record:moved", { source: drive });
      db.sqlite.prepare("UPDATE team_sources SET system = 'drive', place = '2' WHERE id = ?").run(later);
      db.deleteRecord("same");
    });
    const all = ["same", "narrowed", "widened", "group", "wiki", "drive", "later", "moved"];
    // Of `group`, Ben is all that both lists let in. `moved` was under another source, so it waits for somebody to say who.
    expect(await reads("ana", ...all)).toEqual(["same", "narrowed", "widened", "wiki", "drive", "later"]);
    expect(await reads("ben", ...all)).toEqual(["group", "wiki", "drive", "later"]);
    expect([await reads("cleo", ...all), await reads("dora", ...all)]).toEqual([[], []]);
    void dora;
    expect(await (await team.ask({ channel: "slack", id: "ana" })).mayWrite("record:wiki")).toBe(false);
    // What a system said is asked again, also where it had no say yet when the backup was made.
    says = false;
    expect(await reads("ana", ...all)).toEqual(["same", "narrowed", "widened", "wiki"]);

    // Going on after a stop does it a second time.
    const now = rightsIn(db.sqlite)!;
    restoreRights(db.sqlite, now);
    expect(rightsIn(db.sqlite)).toEqual(now);
  });

  it("keeps what a memory was made from", async () => {
    const ana = person("ana"), ben = person("ben");
    record("source", { access: only(ana, ben) });
    const asking = await team.ask({ channel: "slack", id: "ana" });
    await asking.read("record:source");
    const made = (await asking.remember({ title: "Made", text: "of it" }))!;
    await team.hub.commitWrite(made.proposalId, "admin", "user_direct", { approvalId: "a", approvedTarget: made.proposalId, approvedAction: "memory_commit_upper" });
    await back(() => { team.file("record:source", { access: only(ana) }); });
    expect([await reads("ana", made.id), await reads("ben", made.id)]).toEqual([[made.id], []]);
  });

  it("switches everybody off when nothing says what was taken away since: no team here, or a damaged database", async () => {
    const ana = person("ana");
    record("doc", { access: only(ana) });
    await back(() => {}, () => { for (const end of ["", "-wal", "-shm"]) rmSync(join(workspace, `solum.db${end}`), { force: true }); writeFileSync(join(workspace, "solum.db"), "x".repeat(8192)); });
    expect(await reads("ana", "doc")).toEqual([]);
    team.setActive(ana, true);
    expect(await reads("ana", "doc")).toEqual(["doc"]);
    await back(() => { for (const { name } of db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'team_%' ORDER BY name IN ('team_people', 'team_groups', 'team_sources', 'team_log')").all()) db.sqlite.exec(`DROP TABLE ${String(name)}`); });
    expect(await reads("ana", "doc")).toEqual([]);
  });
});

describe("a restore with a stored retrieval policy and role keys (#159)", () => {
  const ceoLists: RetrievalAccessPolicy = {
    roleHierarchy: ["intern", "ceo"],
    allow: [{ minRole: "ceo" }, { allowedRoles: ["intern"], tags: ["public"] }],
  };
  const ceoOnly: RetrievalAccessPolicy = { allow: [{ allowedRoles: ["ceo"] }] };
  const tagged = (id: string, tags: string[]) => {
    db.createRecord({ id, type: "note", title: `Title of ${id}`, body: `The body of ${id}`, tags, provenance: "user_direct" });
    team.file(`record:${id}`, { access: [{ who: "everyone" }] });
  };

  it("retrieves nothing until somebody saves a policy again when the backup and the workspace of before had different ones", async () => {
    const ana = person("ana"), ceo = person("ceo");
    team.setMemberships(ana, { roles: ["intern"], groups: [] });
    team.setMemberships(ceo, { roles: ["ceo"], groups: [] });
    tagged("pub", ["public"]);
    tagged("salary", ["salary"]);
    team.saveRetrievalPolicy("company", ceoLists);
    expect([await reads("ana", "pub", "salary"), await reads("ceo", "pub", "salary")]).toEqual([["pub"], ["pub", "salary"]]);
    await back(() => { team.saveRetrievalPolicy("company", ceoOnly); });
    expect(team.retrievalPolicy()).toMatchObject({ id: "restore-denied", policy: { allow: [] } });
    expect([await reads("ana", "pub", "salary"), await reads("ceo", "pub", "salary")]).toEqual([[], []]);

    // Once somebody saves one again, the role keys of both are still there.
    team.saveRetrievalPolicy("company", ceoLists);
    expect([await reads("ana", "pub", "salary"), await reads("ceo", "pub", "salary")]).toEqual([["pub"], ["pub", "salary"]]);
  });

  it("keeps the role keys of a person only where the workspace of before had the same", async () => {
    const ana = person("ana"), ceo = person("ceo");
    team.setMemberships(ana, { roles: ["ceo"], groups: [] });
    team.setMemberships(ceo, { roles: ["ceo"], groups: [] });
    tagged("pub", ["public"]);
    tagged("salary", ["salary"]);
    team.saveRetrievalPolicy("company", ceoLists);
    await back(() => { team.setMemberships(ana, { roles: ["intern"], groups: [] }); });
    expect(team.retrievalPolicy()).toMatchObject({ id: "company", revision: 1 });
    expect([team.memberships(ana), team.memberships(ceo)]).toEqual([null, { roles: ["ceo"], groups: [] }]);
    expect([await reads("ana", "pub", "salary"), await reads("ceo", "pub", "salary")]).toEqual([[], ["pub", "salary"]]);
  });

  it("keeps a policy that only one side had: before the backup, or since the backup", async () => {
    const ana = person("ana"), ceo = person("ceo");
    tagged("pub", ["public"]);
    tagged("salary", ["salary"]);
    // The backup had no policy, and the workspace of before had one: the gate of before stays.
    await back(() => {
      team.setMemberships(ana, { roles: ["intern"], groups: [] });
      team.setMemberships(ceo, { roles: ["ceo"], groups: [] });
      team.saveRetrievalPolicy("company", ceoLists);
    });
    expect(team.retrievalPolicy()).toMatchObject({ id: "company", revision: 1 });
    expect([await reads("ana", "pub", "salary"), await reads("ceo", "pub", "salary")]).toEqual([["pub"], ["pub", "salary"]]);

    // The backup had a policy, and the workspace of before had none: the gate of the backup stays too.
    await back(() => { team.deleteRetrievalPolicy("company"); });
    expect(team.retrievalPolicy()).toMatchObject({ id: "company", revision: 1 });
    expect([await reads("ana", "pub", "salary"), await reads("ceo", "pub", "salary")]).toEqual([["pub"], ["pub", "salary"]]);
  });
});
