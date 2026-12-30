import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import type { RetrievalAccessPolicy } from "../security/retrievalRbac.js";
import { Team, type Access, type Caller, type TeamOptions } from "./team.js";

/**
 * The stored policy and the role and group keys of each person (#159): `team.ask` loads them without an explicit `rbac`,
 * and keeps a question that cannot read them back closed.
 */
const folderPolicy: RetrievalAccessPolicy = {
  roleHierarchy: ["guest", "member", "manager", "director", "ceo"],
  allow: [
    { minRole: "ceo" },
    { allowedGroups: ["marketing"], folders: ["02-ltm/marketing"] },
    { folders: ["02-ltm/public"] },
  ],
  explicitDeny: [
    { folders: ["02-ltm/finance/payroll", "02-ltm/hr/salaries"], allowedRoles: ["marketing_intern"] },
    { folders: ["02-ltm/finance/payroll", "02-ltm/hr/salaries"], allowedGroups: ["marketing"] },
  ],
};

const tagPolicy: RetrievalAccessPolicy = {
  roleHierarchy: ["guest", "member", "manager", "director", "ceo"],
  allow: [
    { allowedRoles: ["ceo"] },
    { allowedGroups: ["marketing"], tags: ["marketing"] },
    { tags: ["public"] },
  ],
  explicitDeny: [
    { tags: ["payroll", "salary", "hr-confidential"], allowedRoles: ["marketing_intern"] },
    { tags: ["payroll", "salary", "hr-confidential"], allowedGroups: ["marketing"] },
  ],
};

const ceoOnly: RetrievalAccessPolicy = { allow: [{ allowedRoles: ["ceo"] }] };

const RECORDS = {
  payroll: { title: "2026 salary table", body: "The salary plan for 2026, SALARY-SECRET-A.", tags: ["payroll", "salary", "confidential"] },
  budget: { title: "FY26 budget", body: "The budget plan for the year, FINANCE-B.", tags: ["finance"] },
  campaign: { title: "Q1 campaign", body: "The campaign plan for the quarter, CAMPAIGN-C.", tags: ["marketing"] },
  faq: { title: "Public FAQ", body: "The plan to answer questions publicly, PUBLIC-D.", tags: ["public"] },
} as const;

const PAGES = {
  payroll: { path: "02-ltm/finance/payroll/2026.md", body: "# 2026 salary table\n\nThe salary plan for 2026, SALARY-SECRET-P1.\n" },
  severance: { path: "02-ltm/hr/salaries/severance.md", body: "# Severance policy\n\nThe severance plan for leaving, HR-SECRET-P2.\n" },
  campaign: { path: "02-ltm/marketing/campaigns/q1.md", body: "# Q1 campaign\n\nThe campaign plan for the quarter, CAMPAIGN-P3.\n" },
  launch: { path: "02-ltm/public/launch.md", body: "# Launch note\n\nThe launch plan for everyone, PUBLIC-P4.\n" },
} as const;

const EVERYONE: Access[] = [{ who: "everyone" }];
const CLOCK = Date.UTC(2030, 0, 10, 9);
const from = (id: string): Caller => ({ channel: "slack", id, agent: "helper" });

let base: string, db: OneDb, hub: MemoryHub, team: Team, ceoPerson: string, internPerson: string, unassignedPerson: string;
const open: OneDb[] = [];

async function server(options: TeamOptions = {}) {
  const workspace = mkdtempSync(join(base, "server-")), db = new OneDb({ workspaceDir: workspace }), hub = new MemoryHub(workspace);
  open.push(db);
  await hub.init();
  return { workspace, db, hub, team: Team.setUp(db, hub, { now: () => CLOCK, ...options }) };
}

function person(name: string, to: Team) {
  const id = to.addPerson(name);
  to.link(id, from(name.toLowerCase()));
  return id;
}
function record(to: Team, entry: { title: string; body: string; tags: readonly string[] }, id: string) {
  to.db.createRecord({ id, type: "note", title: entry.title, body: entry.body, tags: [...entry.tags], startAt: "2030-01-01T09:00:00.000Z", provenance: "user_direct" });
  to.file(`record:${id}`, { access: EVERYONE });
}
function page(to: Team, entry: { path: string; body: string }) {
  const file = join(to.hub.rootDir, entry.path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, entry.body);
  to.file(to.pageId(entry.path), { access: EVERYONE });
}
const ids = (items: readonly { id: string }[]) => items.map(({ id }) => id).sort();

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "solum rbac store "));
  ({ db, hub, team } = await server());
  ceoPerson = person("Ceo", team);
  internPerson = person("Intern", team);
  unassignedPerson = person("Guest", team);
  for (const [id, entry] of Object.entries(RECORDS)) record(team, entry, id);
  for (const entry of Object.values(PAGES)) page(team, entry);
  team.setMemberships(ceoPerson, { roles: ["ceo"], groups: ["executive"] });
  team.setMemberships(internPerson, { roles: ["marketing_intern"], groups: ["marketing"] });
});
afterEach(() => {
  for (const db of open.splice(0)) try { db.close(); } catch { /* Closed by the test. */ }
  rmSync(base, { recursive: true, force: true });
});

describe("a stored company policy and the role keys of each person", () => {
  it("is loaded by team.ask without an explicit rbac: the intern is kept from salary and HR, the CEO is not", async () => {
    const saved = team.saveRetrievalPolicy("company-2026", folderPolicy);
    expect(saved).toMatchObject({ id: "company-2026", revision: 1, active: true });
    expect(team.retrievalPolicy()).toMatchObject({ id: "company-2026", revision: 1 });

    const ceo = await team.ask(from("ceo")), intern = await team.ask(from("intern"));
    expect(ids(await ceo.search("plan"))).toEqual(ids([
      { id: team.pageId(PAGES.payroll.path) }, { id: team.pageId(PAGES.severance.path) },
      { id: team.pageId(PAGES.campaign.path) }, { id: team.pageId(PAGES.launch.path) },
    ]));
    expect(ids(await intern.search("plan"))).toEqual(ids([{ id: team.pageId(PAGES.campaign.path) }, { id: team.pageId(PAGES.launch.path) }]));

    const asked = await ceo.prompt("What is the plan?"), kept = await intern.prompt("What is the plan?");
    expect(asked!.prompt).toContain("SALARY-SECRET-P1");
    expect(kept!.prompt).toContain("CAMPAIGN-P3");
    const keptText = JSON.stringify(kept);
    for (const word of ["SALARY", "HR-SECRET", "payroll", "severance", "finance/", "hr/salaries"]) expect(keptText).not.toContain(word);
    expect(await intern.read(team.pageId(PAGES.payroll.path))).toBeNull();
    expect(await intern.read(team.pageId(PAGES.severance.path))).toBeNull();
    expect(await intern.read(team.pageId(PAGES.campaign.path))).toMatchObject({ text: PAGES.campaign.body });
    expect(await ceo.read(team.pageId(PAGES.payroll.path))).toMatchObject({ text: PAGES.payroll.body });

    // The log names the policy that applied, how many were kept back, and never the id, title or text of what was kept back.
    const [row] = team.log({ person: internPerson });
    expect(row).toMatchObject({ policyId: "company-2026", policyRevision: 1 });
    expect(row!.held).toBeGreaterThanOrEqual(2);
    const allowed = new Set(ids(await intern.search("plan")));
    for (const id of row!.given) expect(allowed.has(id)).toBe(true);
    const logged = JSON.stringify(row);
    for (const word of ["SALARY", "HR-SECRET", "severance", "payroll", "02-ltm/finance", "02-ltm/hr"]) expect(logged).not.toContain(word);
  });

  it("keeps a record out by its tags when that is the stored policy", async () => {
    team.saveRetrievalPolicy("company-tags", tagPolicy);
    const ceo = await team.ask(from("ceo")), intern = await team.ask(from("intern"));
    // The pages of this fixture have no front matter, so they carry no tags: the role rule of the policy opens them for the
    // CEO, and the intern has no tag to match.
    expect(ids(await ceo.search("plan"))).toEqual(ids([
      { id: "record:budget" }, { id: "record:campaign" }, { id: "record:faq" }, { id: "record:payroll" },
      { id: team.pageId(PAGES.payroll.path) }, { id: team.pageId(PAGES.severance.path) },
      { id: team.pageId(PAGES.campaign.path) }, { id: team.pageId(PAGES.launch.path) },
    ]));
    expect(ids(await intern.search("plan"))).toEqual(["record:campaign", "record:faq"]);
    expect([await ceo.count(), await intern.count()]).toEqual([4, 2]);
    const kept = await intern.prompt("What is the plan?");
    expect(kept!.prompt).toContain("CAMPAIGN-C");
    for (const word of ["SALARY", "FINANCE-", "payroll", "salary table", "FY26"]) expect(JSON.stringify(kept)).not.toContain(word);
    expect(await intern.read("record:payroll")).toBeNull();
    expect(await intern.read("record:campaign")).toMatchObject({ text: RECORDS.campaign.body });
    const [row] = team.log({ person: internPerson });
    expect(row).toMatchObject({ policyId: "company-tags", policyRevision: 1 });
    expect(JSON.stringify(row)).not.toContain("SALARY");
  });

  it("fails closed for a person with no role key and for a caller the team does not know", async () => {
    team.saveRetrievalPolicy("company-tags", tagPolicy);
    for (const caller of [from("guest"), from("stranger")]) {
      const asking = await team.ask(caller);
      expect([await asking.search("plan"), await asking.count(), await asking.prompt("What is the plan?")]).toEqual([[], 0, null]);
      expect([await asking.read("record:campaign"), await asking.read(team.pageId(PAGES.campaign.path))]).toEqual([null, null]);
    }
    expect(team.memberships(unassignedPerson)).toBeNull();
    // A stored policy with no role key for the unknown caller still applies: the log names it, and no person.
    const unknown = team.log().find((row) => row.channel === "slack" && row.personId === undefined);
    expect(unknown).toMatchObject({ policyId: "company-tags", policyRevision: 1 });
  });

  it("reads as before when no policy is stored, and when every policy is switched off", async () => {
    const before = await team.ask(from("intern"));
    expect((await before.search("plan")).length).toBe(8);
    expect(await before.count()).toBe(4);
    expect((await before.prompt("What is the plan?"))!.prompt).toContain("SALARY-SECRET-A");

    team.saveRetrievalPolicy("company-tags", tagPolicy);
    expect(ids(await (await team.ask(from("intern"))).search("plan"))).toEqual(["record:campaign", "record:faq"]);
    team.setRetrievalPolicyActive("company-tags", false);
    expect(team.retrievalPolicy()).toBeNull();
    const off = await team.ask(from("intern"));
    expect((await off.search("plan")).length).toBe(8);
    expect(await off.count()).toBe(4);
    expect((await off.prompt("What is the plan?"))!.prompt).toContain("SALARY-SECRET-A");
    expect(team.log({ person: internPerson })[0]!.policyId).toBeUndefined();

    team.deleteRetrievalPolicy("company-tags");
    expect(team.retrievalPolicy()).toBeNull();
    expect((await (await team.ask(from("intern"))).search("plan")).length).toBe(8);
  });

  it("has none of the tables in a personal workspace, and no policy to load", async () => {
    const own = new OneDb({ workspaceDir: join(base, "own") });
    open.push(own);
    expect(Team.of(own, hub)).toBeNull();
    expect(own.sqlite.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'team_%'").all()).toEqual([]);
  });

  it("reflects a changed, revoked or deleted policy at once, also in a question that is already open", async () => {
    team.saveRetrievalPolicy("company-tags", tagPolicy);
    const asking = await team.ask(from("intern"));
    expect(ids(await asking.search("plan"))).toEqual(["record:campaign", "record:faq"]);

    // A save of the same id raises the revision and is read by the open question too.
    const changed = team.saveRetrievalPolicy("company-tags", ceoOnly);
    expect(changed.revision).toBe(2);
    expect([await asking.search("plan"), await asking.count(), await asking.prompt("What is the plan?")]).toEqual([[], 0, null]);
    expect(team.log({ person: internPerson })[0]).toMatchObject({ policyId: "company-tags", policyRevision: 2 });

    // Putting the wider policy back opens it again.
    team.saveRetrievalPolicy("company-tags", tagPolicy);
    expect(ids(await asking.search("plan"))).toEqual(["record:campaign", "record:faq"]);

    // Taking the role keys of the person away closes the question at once, and giving them back opens it.
    team.clearMemberships(internPerson);
    expect((await asking.search("plan")).length).toBe(0);
    team.setMemberships(internPerson, { roles: ["marketing_intern"], groups: ["marketing"] });
    expect(ids(await asking.search("plan"))).toEqual(["record:campaign", "record:faq"]);

    // Switching the policy off reads as without one, and switching it on gates again.
    team.setRetrievalPolicyActive("company-tags", false);
    expect((await asking.search("plan")).length).toBe(8);
    expect(team.log({ person: internPerson })[0]!.policyId).toBeUndefined();
    team.setRetrievalPolicyActive("company-tags", true);
    expect(ids(await asking.search("plan"))).toEqual(["record:campaign", "record:faq"]);
  });

  it("keeps the stored policy when an explicit rbac is passed beside it: both have to allow a candidate", async () => {
    team.saveRetrievalPolicy("company-tags", tagPolicy);
    // A looser explicit rbac of the intern — the CEO's role, which the stored policy does not give them — opens nothing new.
    const looser = await team.ask(from("intern"), { rbac: { principal: { id: internPerson, roles: ["ceo"], groups: [] }, policy: tagPolicy } });
    expect(ids(await looser.search("plan"))).toEqual(["record:campaign", "record:faq"]);
    expect(await looser.count()).toBe(2);
    expect(await looser.read("record:payroll")).toBeNull();
    expect(await looser.read("record:campaign")).toMatchObject({ text: RECORDS.campaign.body });
    expect((await looser.prompt("What is the plan?"))!.prompt).not.toContain("SALARY");
    // The stored policy was in effect, so this question's row names it.
    expect(team.log({ person: internPerson })[0]).toMatchObject({ policyId: "company-tags", policyRevision: 1 });

    // The other way round: the stored policy allows the intern's marketing and public records, and an explicit rbac that
    // allows only the CEO role keeps them back.
    const stricter = await team.ask(from("intern"), { rbac: { principal: { id: internPerson, roles: ["marketing_intern"], groups: ["marketing"] }, policy: ceoOnly } });
    expect([await stricter.search("plan"), await stricter.count(), await stricter.prompt("What is the plan?")]).toEqual([[], 0, null]);
    expect(await stricter.read("record:campaign")).toBeNull();

    // Where a stored policy and an explicit rbac both allow a candidate, it goes through.
    const both = await team.ask(from("intern"), { rbac: { principal: { id: internPerson, roles: ["ceo"], groups: [] }, policy: ceoOnly } });
    expect(ids(await both.search("plan"))).toEqual(["record:campaign", "record:faq"]);
  });

  it("intersects a stored folder policy with an explicit tag policy: only what both allow gets through", async () => {
    team.saveRetrievalPolicy("company-folders", folderPolicy);
    // The stored policy allows the intern the two marketing and public pages, the explicit one the campaign and FAQ records.
    const intern = await team.ask(from("intern"), { rbac: { principal: { id: internPerson, roles: ["marketing_intern"], groups: ["marketing"] }, policy: tagPolicy } });
    expect([await intern.search("plan"), await intern.count(), await intern.prompt("What is the plan?")]).toEqual([[], 0, null]);
    // The stored policy allows the CEO the four pages and no record (a record has no folder); the explicit one allows both.
    const ceo = await team.ask(from("ceo"), { rbac: { principal: { id: ceoPerson, roles: ["ceo"], groups: ["executive"] }, policy: tagPolicy } });
    expect(ids(await ceo.search("plan"))).toEqual(ids([
      { id: team.pageId(PAGES.payroll.path) }, { id: team.pageId(PAGES.severance.path) },
      { id: team.pageId(PAGES.campaign.path) }, { id: team.pageId(PAGES.launch.path) },
    ]));
  });

  it("keeps everything back when either gate is malformed, and lets an explicit rbac decide alone when no policy is stored", async () => {
    team.saveRetrievalPolicy("company-tags", tagPolicy);
    const malformed = { principal: { id: ceoPerson, roles: ["ceo"], groups: [] }, policy: { allow: "everything" } as unknown as RetrievalAccessPolicy };
    const broken = await team.ask(from("ceo"), { rbac: malformed });
    expect([await broken.search("plan"), await broken.count(), await broken.prompt("What is the plan?")]).toEqual([[], 0, null]);

    // A stored row that cannot be read back keeps everything back, whatever rbac is passed beside it.
    team.db.sqlite.prepare("UPDATE team_rbac_policies SET policy = 'not json' WHERE id = 'company-tags'").run();
    const beside = await team.ask(from("ceo"), { rbac: { principal: { id: ceoPerson, roles: ["ceo"], groups: [] }, policy: tagPolicy } });
    expect([await beside.search("plan"), await beside.count(), await beside.prompt("What is the plan?")]).toEqual([[], 0, null]);

    // With no active stored policy an explicit rbac decides alone, as before, and the log names no stored policy.
    team.setRetrievalPolicyActive("company-tags", false);
    const alone = await team.ask(from("intern"), { rbac: { principal: { id: internPerson, roles: ["ceo"], groups: [] }, policy: ceoOnly } });
    expect(ids(await alone.search("plan"))).toContain("record:payroll");
    expect(await alone.count()).toBe(4);
    expect(team.log({ person: internPerson })[0]!.policyId).toBeUndefined();
  });

  it("keeps one policy active at a time and gives each save of an id a higher revision", () => {
    team.saveRetrievalPolicy("first", tagPolicy);
    const second = team.saveRetrievalPolicy("second", folderPolicy);
    expect(team.retrievalPolicy()).toMatchObject({ id: "second", revision: 1 });
    expect(second.revision).toBe(1);
    team.setRetrievalPolicyActive("first", true);
    expect(team.retrievalPolicy()).toMatchObject({ id: "first", revision: 1 });
    expect(team.saveRetrievalPolicy("first", folderPolicy).revision).toBe(2);
    expect(team.retrievalPolicy()).toMatchObject({ id: "first", revision: 2 });
    team.deleteRetrievalPolicy("first");
    expect(team.retrievalPolicy()).toBeNull();
    expect(() => team.setRetrievalPolicyActive("first", true)).toThrow("There is no such policy.");
    expect(() => team.deleteRetrievalPolicy("missing")).toThrow("There is no such policy.");
  });

  it("normalizes role and group keys as the filter reads them, and refuses a malformed policy or key list", () => {
    team.setMemberships(unassignedPerson, { roles: ["  CEO  ", "ceo"], groups: ["Marketing"] });
    expect(team.memberships(unassignedPerson)).toEqual({ roles: ["ceo"], groups: ["marketing"] });
    team.setMemberships(unassignedPerson, { roles: [], groups: [] });
    expect(team.memberships(unassignedPerson)).toBeNull();

    const bad: unknown[] = [
      { allow: "everything" },
      { allow: [{ minRole: "ceo" }] },
      { allow: [{ allowedRoles: ["ceo"], extra: true }] },
      { allow: [] , unknown: 1 },
      { allow: [{ tags: [""] }] },
    ];
    for (const policy of bad) expect(() => team.saveRetrievalPolicy("bad", policy as RetrievalAccessPolicy)).toThrow(TypeError);
    expect(team.retrievalPolicy()).toBeNull();
    expect(() => team.saveRetrievalPolicy("  ", tagPolicy)).toThrow("The policy id must not be empty.");
    expect(() => team.saveRetrievalPolicy("x".repeat(201), tagPolicy)).toThrow("at most 200 characters");
    expect(() => team.setMemberships(unassignedPerson, { roles: ["bad\u0000role"], groups: [] })).toThrow(TypeError);
    expect(() => team.setMemberships(unassignedPerson, { roles: "ceo" as unknown as string[], groups: [] })).toThrow(TypeError);
    expect(() => team.setMemberships("no-such-person", { roles: ["ceo"], groups: [] })).toThrow("There is no such person.");
  });

  it("denies everything when the stored policy cannot be read back", async () => {
    team.saveRetrievalPolicy("company-tags", tagPolicy);
    team.db.sqlite.prepare("UPDATE team_rbac_policies SET policy = 'not json' WHERE id = 'company-tags'").run();
    expect(team.retrievalPolicy()!.policy).toBeNull();
    const intern = await team.ask(from("intern"));
    expect([await intern.search("plan"), await intern.count(), await intern.prompt("What is the plan?")]).toEqual([[], 0, null]);
  });

  it("lists every stored policy and each person's keys for the admin API, with a damaged row never shown as rules", () => {
    team.saveRetrievalPolicy("first", tagPolicy);
    team.saveRetrievalPolicy("second", folderPolicy);
    team.saveRetrievalPolicy("first", ceoOnly);
    expect(team.listRetrievalPolicies().map(({ id, revision, active, policy }) => ({ id, revision, active, policy }))).toEqual([
      { id: "first", revision: 2, active: true, policy: ceoOnly },
      { id: "second", revision: 1, active: false, policy: folderPolicy },
    ]);
    team.setRetrievalPolicyActive("second", true);
    expect(team.listRetrievalPolicies().filter(({ active }) => active).map(({ id }) => id)).toEqual(["second"]);
    // A row that cannot be read back is given with a null policy, as retrievalPolicy() does.
    team.db.sqlite.prepare("UPDATE team_rbac_policies SET policy = 'not json' WHERE id = 'second'").run();
    expect(team.listRetrievalPolicies().find(({ id }) => id === "second")!.policy).toBeNull();

    expect(team.listMemberships().map(({ personId, roles, groups }) => ({ personId, roles, groups }))).toEqual([
      { personId: ceoPerson, roles: ["ceo"], groups: ["executive"] },
      { personId: internPerson, roles: ["marketing_intern"], groups: ["marketing"] },
    ].sort((a, b) => a.personId.localeCompare(b.personId)));
    expect(team.listMemberships().every(({ updatedAt }) => !Number.isNaN(Date.parse(updatedAt)))).toBe(true);
    // A damaged membership row is left out instead of being given as keys.
    team.db.sqlite.prepare("UPDATE team_rbac_people SET groups = 'not json' WHERE person_id = ?").run(ceoPerson);
    expect(team.listMemberships().map(({ personId }) => personId)).toEqual([internPerson]);
    team.clearMemberships(internPerson);
    expect(team.listMemberships()).toEqual([]);
  });

  it("keeps a search's hits back when the policy or the person's keys change while the searches are awaited", async () => {
    team.saveRetrievalPolicy("company-tags", tagPolicy);
    const original = hub.search.bind(hub);
    let during: (() => void) | undefined;
    hub.search = async (...args) => {
      const change = during;
      during = undefined;
      change?.();
      return original(...args);
    };
    try {
      const intern = await team.ask(from("intern"));
      // The question opened under the tag policy; it is saved as CEO-only while the memory is searched.
      during = () => team.saveRetrievalPolicy("company-tags", ceoOnly);
      expect(await intern.search("plan")).toEqual([]);
      // Saved back, the same open question reads again under the wider policy.
      team.saveRetrievalPolicy("company-tags", tagPolicy);
      expect(ids(await intern.search("plan"))).toEqual(["record:campaign", "record:faq"]);
      // Taking the person's keys away while the memory is searched keeps that search's hits back too.
      during = () => team.clearMemberships(internPerson);
      expect(await intern.search("plan")).toEqual([]);
      // With the keys given back the question reads again, and the log lists no id that was kept back.
      team.setMemberships(internPerson, { roles: ["marketing_intern"], groups: ["marketing"] });
      expect(ids(await intern.search("plan"))).toEqual(["record:campaign", "record:faq"]);
      const [row] = team.log({ person: internPerson });
      for (const id of row!.given) expect(["record:campaign", "record:faq", team.pageId(PAGES.campaign.path), team.pageId(PAGES.launch.path)]).toContain(id);
    } finally {
      hub.search = original;
    }
  });
});
