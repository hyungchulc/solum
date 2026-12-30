import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import type { RetrievalAccessPolicy, RetrievalPrincipal } from "../security/retrievalRbac.js";
import { MALFORMED_TAGS, pageTagsOf } from "./retrievalGate.js";
import { Team, type Access, type Caller, type TeamOptions } from "./team.js";

/**
 * The company policies of these tests. They follow the two kinds of candidates that the collection layer knows: a memory
 * page has a path in the memory, and a record has tags. A policy that names folders keeps every record back and one that
 * names tags keeps every page back, because neither may be assumed to carry a label it does not have.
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

/** Every document is listed for everybody: only the company policy of the question has anything else to say here. */
const EVERYONE: Access[] = [{ who: "everyone" }];
const CLOCK = Date.UTC(2030, 0, 10, 9);
const from = (id: string): Caller => ({ channel: "slack", id, agent: "helper" });

let base: string, db: OneDb, hub: MemoryHub, team: Team, ceoPerson: string, internPerson: string;
const open: OneDb[] = [];

/** A server of its own, at the same moment, so that two of them can be compared byte for byte. */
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
/** Everything that a model could get for one question: the request, the answers of the tools, and how much there is. */
async function seen(asking: Awaited<ReturnType<Team["ask"]>>, question: string) {
  return JSON.stringify([await asking.prompt(question), await asking.search(question), await asking.count()]);
}
const ids = (items: readonly { id: string }[]) => items.map(({ id }) => id).sort();

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "solum gate "));
  ({ db, hub, team } = await server());
  ceoPerson = person("Ceo", team);
  internPerson = person("Intern", team);
  for (const [id, entry] of Object.entries(RECORDS)) record(team, entry, id);
  for (const entry of Object.values(PAGES)) page(team, entry);
});
afterEach(() => {
  for (const db of open.splice(0)) try { db.close(); } catch { /* Closed by the test. */ }
  rmSync(base, { recursive: true, force: true });
});

const internRbac = (policy: RetrievalAccessPolicy): { principal: RetrievalPrincipal; policy: RetrievalAccessPolicy } => ({ principal: { id: internPerson, roles: ["marketing_intern"], groups: ["marketing"] }, policy });
const ceoRbac = (policy: RetrievalAccessPolicy): { principal: RetrievalPrincipal; policy: RetrievalAccessPolicy } => ({ principal: { id: ceoPerson, roles: ["ceo"], groups: ["executive"] }, policy });

describe("a question with the company's roles and groups", () => {
  it("never offers the marketing intern the salary, HR or finance pages that the CEO's same question reaches", async () => {
    const mine = await team.ask(from("ceo"), { rbac: ceoRbac(folderPolicy) }), theirs = await team.ask(from("intern"), { rbac: internRbac(folderPolicy) });
    expect(ids(await mine.search("plan"))).toEqual(ids([
      { id: team.pageId(PAGES.payroll.path) }, { id: team.pageId(PAGES.severance.path) },
      { id: team.pageId(PAGES.campaign.path) }, { id: team.pageId(PAGES.launch.path) },
    ]));
    expect(ids(await theirs.search("plan"))).toEqual(ids([{ id: team.pageId(PAGES.campaign.path) }, { id: team.pageId(PAGES.launch.path) }]));

    const asked = await mine.prompt("What is the plan?"), kept = await theirs.prompt("What is the plan?");
    expect(asked!.prompt).toContain("SALARY-SECRET-P1");
    expect(kept!.prompt).toContain("CAMPAIGN-P3");
    const theirsText = JSON.stringify(kept);
    for (const word of ["SALARY", "HR-SECRET", "payroll", "severance", "finance/", "hr/salaries"]) expect(theirsText).not.toContain(word);

    // What the policy kept back is counted in the log, and is not in anything that was given out.
    const [row] = team.log({ person: internPerson });
    expect(row!.held).toBeGreaterThanOrEqual(2);
    const given = new Set(ids(await theirs.search("plan")));
    for (const id of row!.given) expect(given.has(id)).toBe(true);
  });

  it("keeps a record out of the search, the count and the request by its tags, and only counts how many", async () => {
    const mine = await team.ask(from("ceo"), { rbac: ceoRbac(tagPolicy) }), theirs = await team.ask(from("intern"), { rbac: internRbac(tagPolicy) });
    // The pages of this fixture have no front matter, so they carry no tags: the role rule opens them for the CEO, and the
    // intern has no tag to match.
    expect(ids(await mine.search("plan"))).toEqual(ids([
      { id: "record:budget" }, { id: "record:campaign" }, { id: "record:faq" }, { id: "record:payroll" },
      { id: team.pageId(PAGES.payroll.path) }, { id: team.pageId(PAGES.severance.path) },
      { id: team.pageId(PAGES.campaign.path) }, { id: team.pageId(PAGES.launch.path) },
    ]));
    expect(ids(await theirs.search("plan"))).toEqual(["record:campaign", "record:faq"]);
    expect([await mine.count(), await theirs.count()]).toEqual([4, 2]);

    const asked = await mine.prompt("What is the plan?"), kept = await theirs.prompt("What is the plan?");
    expect(asked!.prompt).toContain("SALARY-SECRET-A");
    expect(kept!.prompt).toContain("CAMPAIGN-C");
    const theirsText = JSON.stringify(kept);
    for (const word of ["SALARY", "FINANCE-", "payroll", "salary table", "FY26"]) expect(theirsText).not.toContain(word);

    // The log says how many were kept back, and names only what was given out.
    const [row] = team.log({ person: internPerson });
    expect(row!.held).toBeGreaterThanOrEqual(2);
    const allowed = new Set(ids(await theirs.search("plan")));
    for (const id of row!.given) expect(allowed.has(id)).toBe(true);
    expect(JSON.stringify(row)).not.toContain("SALARY");
  });

  it("gives null for a denied page or record that is asked for by its id, and the text for an allowed one", async () => {
    const mine = await team.ask(from("ceo"), { rbac: ceoRbac(folderPolicy) }), theirs = await team.ask(from("intern"), { rbac: internRbac(folderPolicy) });
    expect(await theirs.read(team.pageId(PAGES.payroll.path))).toBeNull();
    expect(await theirs.read(team.pageId(PAGES.severance.path))).toBeNull();
    expect(await theirs.read(team.pageId(PAGES.campaign.path))).toMatchObject({ text: PAGES.campaign.body });
    expect(await mine.read(team.pageId(PAGES.payroll.path))).toMatchObject({ text: PAGES.payroll.body });

    const tagged = await team.ask(from("intern"), { rbac: internRbac(tagPolicy) });
    expect(await tagged.read("record:payroll")).toBeNull();
    expect(await tagged.read("record:budget")).toBeNull();
    expect(await tagged.read("record:campaign")).toMatchObject({ text: RECORDS.campaign.body });
  });

  it("is unchanged without a policy: the same question reads what the lists of the server allow", async () => {
    const theirs = await team.ask(from("intern"));
    expect(ids(await theirs.search("plan"))).toEqual(ids([
      { id: team.pageId(PAGES.payroll.path) }, { id: team.pageId(PAGES.severance.path) },
      { id: team.pageId(PAGES.campaign.path) }, { id: team.pageId(PAGES.launch.path) },
      { id: "record:payroll" }, { id: "record:budget" }, { id: "record:campaign" }, { id: "record:faq" },
    ]));
    expect(await theirs.count()).toBe(4);
    expect((await theirs.prompt("What is the plan?"))!.prompt).toContain("SALARY-SECRET-A");
  });

  it("keeps everything back for an empty principal or a malformed policy", async () => {
    const policies = [
      { principal: { id: internPerson, roles: [], groups: [] }, policy: tagPolicy },
      { principal: { id: internPerson, roles: ["marketing_intern"], groups: ["marketing"] }, policy: { allow: "everything" } },
      { principal: {}, policy: folderPolicy },
    ] as unknown as { principal: RetrievalPrincipal; policy: RetrievalAccessPolicy }[];
    for (const rbac of policies) {
      const asking = await team.ask(from("intern"), { rbac });
      expect([await asking.search("plan"), await asking.count(), await asking.prompt("What is the plan?")]).toEqual([[], 0, null]);
      expect([await asking.read("record:campaign"), await asking.read(team.pageId(PAGES.campaign.path))]).toEqual([null, null]);
    }
  });
});

describe("where the filter sits in the collection", () => {
  /**
   * Documents of the kinds that the policy keeps back, with the word of the question many times over. If they were still
   * counted by the ranking, the scores and the order of the others would differ from a server that never had them.
   */
  function hidden(how: "page" | "record") {
    for (let n = 0; n < 20; n++) {
      const entry = { title: `Payroll ${n}`, body: `# Payroll ${n}\n\n${"plan ".repeat(n + 1)}SALARY-SECRET-P${n}.\n`, tags: ["payroll", "salary"] };
      if (how === "page") page(team, { path: `02-ltm/finance/payroll/plan-${n}.md`, body: entry.body });
      else record(team, entry, `hidden${n}`);
    }
  }

  it("runs before the pages are ranked: a server that never had them answers byte for byte the same", async () => {
    hidden("page");
    const twin = await server();
    person("Intern", twin.team);
    page(twin.team, PAGES.campaign);
    page(twin.team, PAGES.launch);
    const mine = await team.ask(from("intern"), { rbac: internRbac(folderPolicy) }), theirs = await twin.team.ask(from("intern"));
    for (const question of ["plan", "salary", "campaign", "launch plan", "nothing at all"]) {
      expect(await seen(mine, question), question).toBe(await seen(theirs, question));
    }
  });

  it("runs before the records are ranked and counted: a server that never had them answers byte for byte the same", async () => {
    hidden("record");
    const twin = await server();
    person("Intern", twin.team);
    record(twin.team, RECORDS.campaign, "campaign");
    record(twin.team, RECORDS.faq, "faq");
    const mine = await team.ask(from("intern"), { rbac: internRbac(tagPolicy) }), theirs = await twin.team.ask(from("intern"));
    for (const question of ["plan", "salary", "budget", "campaign", "nothing at all"]) {
      expect(await seen(mine, question), question).toBe(await seen(theirs, question));
    }
  });

  it("keeps a collection back that a policy speaks about in metadata it does not have", async () => {
    // A record has tags and no folder: a policy that names folders keeps every record back, for the CEO as well.
    const folders = await team.ask(from("ceo"), { rbac: ceoRbac(folderPolicy) });
    expect((await folders.search("plan")).every(({ id }) => id.startsWith("page:"))).toBe(true);
    expect(await folders.count()).toBe(0);
    // A page without a front matter carries no tags (`tags: []`): a rule that names a tag does not match it, for the CEO
    // too — only what another rule allows by role gets through.
    const tagsOnly = await team.ask(from("ceo"), { rbac: ceoRbac({ allow: [{ tags: ["public"] }] }) });
    const found = await tagsOnly.search("plan");
    expect(found.filter(({ id }) => id.startsWith("page:"))).toEqual([]);
    expect(ids(found)).toEqual(["record:faq"]);
    expect((await tagsOnly.prompt("What is the plan?"))!.sources.every(({ id }) => id === "record:faq")).toBe(true);
  });
});

describe("a policy that names tags on memory pages", () => {
  const TAGGED = {
    public: { path: "02-ltm/public/guide.md", body: "---\ntags: [public, guide]\n---\n# Guide\n\nThe public plan guide, TAGGED-PUBLIC.\n" },
    payroll: { path: "02-ltm/finance/payroll/plan.md", body: "---\ntags:\n  - payroll\n  - finance\n---\n# Payroll plan\n\nThe payroll plan, TAGGED-PAYROLL.\n" },
    finance: { path: "02-ltm/finance/budget/plan.md", body: "---\ntags: finance, budget\n---\n# Finance plan\n\nThe finance plan, TAGGED-FINANCE.\n" },
    untagged: { path: "02-ltm/public/untagged.md", body: "# Untagged\n\nThe untagged plan, TAGGED-NONE.\n" },
    broken: { path: "02-ltm/public/broken.md", body: "---\ntags: [public, payroll\n---\n# Broken\n\nThe broken plan, TAGGED-BROKEN.\n" },
    unclosed: { path: "02-ltm/public/unclosed.md", body: "---\ntags: [public]\n# Unclosed\n\nNo closing line, TAGGED-UNCLOSED.\n" },
  } as const;

  it("lets a public tagged page through and keeps payroll, finance, untagged and unreadable front matter back, before any ranking", async () => {
    for (const entry of Object.values(TAGGED)) page(team, entry);
    const intern = await team.ask(from("intern"), { rbac: internRbac(tagPolicy) });
    const internIds = ids(await intern.search("plan"));
    expect(internIds).toContain(team.pageId(TAGGED.public.path));
    for (const kept of [TAGGED.payroll, TAGGED.finance, TAGGED.untagged, TAGGED.broken, TAGGED.unclosed]) {
      expect(internIds, kept.path).not.toContain(team.pageId(kept.path));
      expect(await intern.read(team.pageId(kept.path)), kept.path).toBeNull();
    }
    expect(await intern.read(team.pageId(TAGGED.public.path))).toMatchObject({ text: TAGGED.public.body });
    expect(await intern.read("record:payroll")).toBeNull();
    // Neither the search nor the request it builds holds a word of what the policy kept back.
    const asked = await intern.prompt("What is the plan?");
    for (const word of ["TAGGED-PAYROLL", "TAGGED-FINANCE", "TAGGED-NONE", "TAGGED-BROKEN", "TAGGED-UNCLOSED", "SALARY-SECRET"]) {
      expect(JSON.stringify([internIds, asked]), word).not.toContain(word);
    }

    // The CEO is allowed by role, so the payroll and finance pages come through; a front matter that cannot be read back is
    // kept back for the CEO too.
    const ceo = await team.ask(from("ceo"), { rbac: ceoRbac(tagPolicy) });
    const ceoIds = ids(await ceo.search("plan"));
    for (const open of [TAGGED.public, TAGGED.payroll, TAGGED.finance, TAGGED.untagged]) expect(ceoIds, open.path).toContain(team.pageId(open.path));
    for (const kept of [TAGGED.broken, TAGGED.unclosed]) {
      expect(ceoIds, kept.path).not.toContain(team.pageId(kept.path));
      expect(await ceo.read(team.pageId(kept.path)), kept.path).toBeNull();
    }
    expect(await ceo.read(team.pageId(TAGGED.payroll.path))).toMatchObject({ text: TAGGED.payroll.body });
  });

  it("runs before the tagged pages are ranked: a server that never had them answers byte for byte the same", async () => {
    for (let n = 0; n < 20; n++) page(team, { path: `02-ltm/finance/payroll/tag-plan-${n}.md`, body: `---\ntags: [payroll, finance]\n---\n# Payroll ${n}\n\n${"plan ".repeat(n + 1)}SALARY-TAG-${n}.\n` });
    const twin = await server();
    person("Intern", twin.team);
    record(twin.team, RECORDS.campaign, "campaign");
    record(twin.team, RECORDS.faq, "faq");
    const mine = await team.ask(from("intern"), { rbac: internRbac(tagPolicy) }), theirs = await twin.team.ask(from("intern"));
    for (const question of ["plan", "salary", "campaign", "launch plan", "nothing at all"]) {
      expect(await seen(mine, question), question).toBe(await seen(theirs, question));
    }
  });

  it("brings no page back from a search when the memory cannot list its pages to prove their tags, while an id still decides by its front matter", async () => {
    page(team, TAGGED.public);
    // A memory without `outlines` cannot say which pages it has, so a search gated by tags cannot know a page's tags before ranking.
    (team.hub.active as { outlines?: unknown }).outlines = undefined;
    const intern = await team.ask(from("intern"), { rbac: internRbac(tagPolicy) });
    expect((await intern.search("plan")).filter(({ id }) => id.startsWith("page:"))).toEqual([]);
    expect(await intern.read("record:campaign")).toMatchObject({ text: RECORDS.campaign.body });
    // A page asked for by its id is read, and its own front matter decides.
    expect(await intern.read(team.pageId(TAGGED.public.path))).toMatchObject({ text: TAGGED.public.body });
    expect(await intern.read(team.pageId(TAGGED.payroll.path))).toBeNull();
  });
});

describe("the front matter tags of a page", () => {
  it("reads the forms a Memory Forest page writes, and a page without front matter carries none", () => {
    expect(pageTagsOf("# A page\n\ntext\n")).toEqual([]);
    expect(pageTagsOf("---\ntitle: x\n---\n# A\n")).toEqual([]);
    expect(pageTagsOf("---\ntags: [Public, finance]\n---\n# A\n")).toEqual(["Public", "finance"]);
    expect(pageTagsOf("---\ntags: public, #finance\n---\n")).toEqual(["public", "finance"]);
    expect(pageTagsOf("---\ntags:\n  - payroll\n  - 'finance'\n---\n")).toEqual(["payroll", "finance"]);
    expect(pageTagsOf("---\ntitle: x\ntags: []\n---\n")).toEqual([]);
    expect(pageTagsOf("\uFEFF---\r\ntags: [public]\r\n---\r\n")).toEqual(["public"]);
  });

  it("gives malformed tags, which keep the page back for everybody, for a front matter it cannot read back", () => {
    const bad = [
      "---\ntags: [public, payroll\n---\n# A\n",
      "---\ntags: {public: true}\n---\n# A\n",
      "---\ntags:\n  what: public\n---\n# A\n",
      "---\ntags: |\n  public\n---\n# A\n",
      "---\ntags: [\"public\", \"\"]\n---\n# A\n",
      "---\ntags: [public]\n# no closing line\n",
      "---\n\ttags: [public]\n---\n# A\n",
      `---\ntags: [${"x".repeat(101)}]\n---\n# A\n`,
      `---\ntags: [public]\n${"a".repeat(17 * 1024)}\n---\n# A\n`,
    ];
    for (const content of bad) expect(pageTagsOf(content), JSON.stringify(content.slice(0, 40))).toEqual(MALFORMED_TAGS);
    expect(MALFORMED_TAGS).toEqual([""]);
  });
});
