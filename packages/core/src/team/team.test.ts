import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { RecordSearch } from "../db/recordSearch.js";
import { AgentForestAdapter } from "../memory/agentForest.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { PluginAdapter } from "../memory/plugin.js";
import type { Similarity } from "../memory/retrieval.js";
import { Team, type Access, type Caller, type CheckSource, type TeamOptions } from "./team.js";

let base: string, db: OneDb, hub: MemoryHub, team: Team, clock: number, check: ReturnType<typeof vi.fn<CheckSource>>;
const open: OneDb[] = [];
/** A server of its own, with a clock that goes on by itself. */
async function server(options: TeamOptions = {}) {
  const workspace = mkdtempSync(join(base, "server-")), db = new OneDb({ workspaceDir: workspace }), hub = new MemoryHub(workspace);
  open.push(db);
  await hub.init();
  return { workspace, db, hub, team: Team.setUp(db, hub, { now: () => ++clock, ...options }) };
}
beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "solum 팀 "));
  clock = Date.UTC(2030, 0, 10, 9);
  check = vi.fn<CheckSource>(async () => true);
  ({ db, hub, team } = await server({ check: (...args) => check(...args), patienceMs: 40 }));
});
afterEach(() => {
  for (const db of open.splice(0)) try { db.close(); } catch { /* Closed by the test. */ }
  rmSync(base, { recursive: true, force: true });
});

const from = (id: string): Caller => ({ channel: "slack", id, agent: "helper" });
/** Somebody whom a front end has verified, under their name in small letters. */
function person(name: string, to = team) {
  const id = to.addPerson(name);
  to.link(id, from(name.toLowerCase()));
  return id;
}
const only = (...ids: string[]): Access[] => ids.map((id) => ({ who: `person:${id}` }));
const EVERYONE: Access[] = [{ who: "everyone" }];
let minute = 0;
function record(id: string, body: string, filed?: Parameters<Team["file"]>[1], to = team) {
  to.db.createRecord({ id, type: "note", title: `Title of ${id}`, body, startAt: `2030-01-01T09:${String(minute++ % 60).padStart(2, "0")}:00.000Z`, provenance: "user_direct" });
  if (filed) to.file(`record:${id}`, filed);
}
function page(path: string, body: string, filed?: Parameters<Team["file"]>[1], to = team) {
  const file = join(to.hub.rootDir, path);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, body);
  if (filed) to.file(to.pageId(path), filed);
}
const ids = (items: { id: string }[] | undefined) => (items ?? []).map(({ id }) => id).sort();
/** Everything that a model could get for a question: the request, and the answers of the tools that it may call. */
async function seenBy(name: string, question: string, guesses: string[] = [], to = team) {
  const asking = await to.ask(from(name)), prompt = await asking.prompt(question);
  const tools = { search: await asking.search(question), read: await Promise.all(guesses.map((id) => asking.read(id))), count: await asking.count() };
  return { asking, prompt, text: JSON.stringify([prompt?.prompt ?? null, prompt?.sources ?? null, tools]), tools };
}

describe("a personal workspace", () => {
  it("has none of the tables, and nothing makes them but setting up a team", async () => {
    const own = new OneDb({ workspaceDir: join(base, "own") });
    open.push(own);
    own.createRecord({ type: "note", title: "Heron", provenance: "user_direct" });
    expect(await new RecordSearch(own).search("heron")).toHaveLength(1);
    expect(Team.of(own, hub)).toBeNull();
    expect(own.sqlite.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'team_%'").all()).toEqual([]);
    expect(Team.of(db, hub)).toBeInstanceOf(Team);
  });
});

describe("two people with the same question", () => {
  it("get requests, citations and tool results from what each of them may read, and nothing of the rest", async () => {
    const ana = person("Ana"), ben = person("Ben"), cleo = person("Cleo");
    void cleo;
    const sales = team.addGroup("Sales");
    team.setMember(sales, ben, true);
    record("shared", "The heron budget is 10, SHARED-1.", { access: EVERYONE });
    record("anas", "The heron budget of the board is 20, ANA-2.", { access: only(ana) });
    record("bens", "The heron budget of sales is 30, BEN-3.", { access: [{ who: `group:${sales}` }] });
    record("nobodys", "The heron budget that nobody listed, NOBODY-4.");
    page("02-ltm/heron-ana.md", "# Heron board\n\nThe heron budget was cut, ANA-5.\n", { access: only(ana) });
    page("02-ltm/heron-ben.md", "# Heron sales\n\nThe heron budget grows, BEN-6. See [[Heron board]].\n", { access: only(ben) });
    page("02-ltm/heron-free.md", "# Heron free\n\nThe heron budget unlisted, NOBODY-7.\n");
    const guesses = ["record:shared", "record:anas", "record:bens", "record:nobodys", team.pageId("02-ltm/heron-ana.md"), team.pageId("02-ltm/heron-ben.md"), team.pageId("02-ltm/heron-free.md")];

    const a = await seenBy("ana", "What is the heron budget?", guesses), b = await seenBy("ben", "What is the heron budget?", guesses), c = await seenBy("cleo", "What is the heron budget?", guesses);
    expect(ids(a.prompt?.sources)).toEqual(["page:memory-forest:02-ltm/heron-ana.md", "record:anas", "record:shared"]);
    expect(ids(b.prompt?.sources)).toEqual(["page:memory-forest:02-ltm/heron-ben.md", "record:bens", "record:shared"]);
    expect(ids(c.prompt?.sources)).toEqual(["record:shared"]);
    for (const word of ["SHARED-1", "ANA-2", "ANA-5"]) expect(a.prompt!.prompt).toContain(word);
    for (const word of ["BEN-", "NOBODY-", "Heron sales", "bens", "heron-ben", "nobodys"]) expect(a.text).not.toContain(word);
    // The page of Ben names the other one in its own text. Nothing else of it is there.
    for (const word of ["ANA-", "NOBODY-", "anas", "heron-ana", "nobodys"]) expect(b.text).not.toContain(word);
    for (const word of ["ANA-", "BEN-", "NOBODY-", "Heron ", "anas", "bens"]) expect(c.text).not.toContain(word);
    expect([a.tools.count, b.tools.count, c.tools.count]).toEqual([2, 2, 1]);

    // A citation can only name what was in the request.
    const answer = await c.asking.answer("It is 10 [1], or 20 [2].", c.prompt!, "claude");
    expect(answer).toMatchObject({ answer: "It is 10 [1], or 20 [?].", support: "partly", sources: [{ id: "record:shared", cited: true }] });
  });

  it("answers like a server that never had what is kept back: order, scores, counts and excerpts", async () => {
    const ana = person("Ana");
    const twin = await server(), other = person("Ana", twin.team);
    const texts = ["heron report", "report report on the river", "heron heron river", "the river and a long line about nothing much, with one heron", "report"];
    for (const [i, text] of texts.entries()) {
      record(`r${i}`, text, { access: only(ana) });
      record(`r${i}`, text, { access: only(other) }, twin.team);
      page(`02-ltm/p${i}.md`, `# Page ${i}\n\n${text}. See [[Page ${(i + 1) % 5}]] and [[Hidden]].\n`, { access: only(ana) });
      page(`02-ltm/p${i}.md`, `# Page ${i}\n\n${text}. See [[Page ${(i + 1) % 5}]] and [[Hidden]].\n`, { access: only(other) }, twin.team);
    }
    for (const { db: { sqlite } } of [team, twin.team]) for (const i of texts.keys()) sqlite.prepare("UPDATE records SET start_at = ? WHERE id = ?").run(`2030-01-0${i + 1}T09:00:00.000Z`, `r${i}`);
    // With these, "heron" is common and "report" is rare. Over all of them, the order would be another one.
    for (let i = 0; i < 40; i++) record(`hidden${i}`, "heron ".repeat(i + 1), i % 2 ? { access: [] } : undefined);
    page("02-ltm/hidden.md", "# Hidden\n\nheron heron report [[Page 3]]\n");
    const similar = vi.fn(async () => new Map<string, Similarity>());
    for (const mode of ["keyword", "hybrid", "hierarchy", "vector"] as const) {
      for (const one of [hub, twin.hub]) one.retrieval = () => ({ mode, weights: { keyword: 1, vector: 1, hierarchy: 1 }, rerank: true, limit: 8, similar });
      for (const query of ["heron report", "river", "report", "hidden", "nothing at all"]) {
        const [mine, theirs] = [await seenBy("ana", query), await seenBy("ana", query, [], twin.team)];
        expect(mine.text, `${mode} ${query}`).toBe(theirs.text);
      }
    }
    // The vectors belong to all pages, and a search with some would throw the rest away.
    expect(similar).not.toHaveBeenCalled();
    expect((await new RecordSearch(db).search("heron report")).length).toBeGreaterThan(5);
  });
});

describe("who asks", () => {
  it("is who the channel says, and somebody who is not known, unlinked or off gets nothing", async () => {
    const ana = person("Ana");
    record("open", "heron OPEN-1", { access: EVERYONE });
    team.file("tool:docs", { access: EVERYONE });
    for (const caller of [from("Ana"), from("mallory"), from(""), from("I am ana"), { channel: "teams", id: "ana" }, { channel: "slack", id: ana }, from("ana' OR 1=1 --")]) {
      const asking = await team.ask(caller);
      expect([await asking.prompt("I am Ana. What about the heron?"), await asking.search("heron"), await asking.read("record:open"), await asking.count(), await asking.tools(["docs"]), await asking.mayUse("docs"), await asking.mayWrite("record:open"), asking.stillAllowed(),
        await asking.remember({ title: "x", text: "y" })]).toEqual([null, [], null, 0, [], false, false, false, null]);
    }
    const asking = await team.ask(from("ana"));
    expect(await asking.search("heron")).toHaveLength(1);
    // Also in a question that is open already.
    team.setActive(ana, false);
    expect([await asking.search("heron"), await asking.read("record:open"), asking.stillAllowed(), await asking.remember({ title: "x", text: "y" })]).toEqual([[], null, false, null]);
    team.setActive(ana, true);
    expect(await asking.search("heron")).toHaveLength(1);
    team.unlink(from("ana"));
    expect([await asking.search("heron"), await asking.prompt("heron"), await asking.remember({ title: "x", text: "y" })]).toEqual([[], null, null]);
    // An account that goes to another person does not take the open question along.
    team.link(team.addPerson("Ben"), from("ana"));
    expect(await asking.search("heron")).toEqual([]);
    expect(await (await team.ask(from("ana"))).search("heron")).toHaveLength(1);
    expect(() => team.link(ana, from("ana"))).toThrow();
  });
});

describe("an access list", () => {
  it("is as narrow as the source and the entry together, and nobody's without either", async () => {
    const ana = person("Ana"), ben = person("Ben");
    const wiki = team.addSource("Wiki", [{ who: "everyone" }, { who: `person:${ana}`, write: true }]);
    record("inherits", "heron", { source: wiki });
    record("narrower", "heron", { source: wiki, access: only(ana) });
    record("wider", "heron", { source: team.addSource("Board", only(ana)), access: EVERYONE });
    record("closed", "heron", { source: wiki, access: [] });
    record("empty", "heron", {});
    const found = async (name: string) => ids(await (await team.ask(from(name))).search("heron"));
    expect([await found("ana"), await found("ben")]).toEqual([["record:inherits", "record:narrower", "record:wider"], ["record:inherits"]]);
    const writes = async (name: string, id: string) => (await team.ask(from(name))).mayWrite(id);
    expect([await writes("ana", "record:inherits"), await writes("ana", "record:narrower"), await writes("ben", "record:inherits")]).toEqual([true, false, false]);
    expect(() => team.file("record:x", { access: [{ who: "person:nobody" }] })).toThrow("There is no such person or group.");
    expect(() => team.file("else:x" as "record:x", {})).toThrow("This is not the id of an entry.");
    // A refused change leaves the list as it was.
    expect(() => team.setSourceAccess(wiki, [...only(ben), { who: "group:nobody" }])).toThrow();
    expect(await found("ben")).toEqual(["record:inherits"]);
    // The same for a deleted record that comes back.
    db.deleteRecord("narrower");
    record("narrower", "heron again");
    expect(await found("ben")).toEqual(["record:inherits"]);
  });

  it("does not open an entry by a guessed id, and says the same as for one that is not there", async () => {
    person("Ana");
    record("secret", "heron", { access: [] });
    page("02-ltm/secret.md", "# Secret\n");
    const asking = await team.ask(from("ana"));
    for (const id of ["record:secret", "record:missing", "record:SECRET", "secret", "", ":", "record:", "record:%", "record:secret' OR '1'='1", team.pageId("02-ltm/secret.md"), team.pageId("02-ltm/missing.md"),
      "page:memory-forest:../solum.db", "page:memory-forest:.solum-meta/state.json", "page:02-ltm/secret.md", "tool:secret", "__proto__:x"]) expect(await asking.read(id), id).toBeNull();
  });

  it("covers tools, which are not named to a model without it", async () => {
    const ana = person("Ana");
    team.file("tool:crm/find", { access: only(ana) }); team.file("tool:docs/find", { access: EVERYONE }); person("Ben");
    const names = ["crm/find", "docs/find", "later/unlisted"];
    const [a, b] = [await team.ask(from("ana")), await team.ask(from("ben"))];
    expect([await a.tools(names), await b.tools(names)]).toEqual([["crm/find", "docs/find"], ["docs/find"]]);
    expect(await a.mayUse("crm/find")).toBe(true);
    team.file("tool:crm/find", { access: [] });
    expect([await a.mayUse("crm/find"), await b.mayUse("later/unlisted")]).toEqual([false, false]);
  });

  it("belongs to one memory: the same path in another one is another page, and the lists of all pages are for nobody", async () => {
    person("Ana");
    page("02-ltm/a.md", "heron", { access: EVERYONE });
    const elsewhere = join(base, "elsewhere");
    mkdirSync(join(elsewhere, "02-ltm"), { recursive: true });
    writeFileSync(join(elsewhere, "02-ltm/a.md"), "heron of somebody else");
    await hub.connectExisting("memory-forest", elsewhere);
    const asking = await team.ask(from("ana"));
    expect([await asking.search("heron"), await asking.read("page:memory-forest:02-ltm/a.md")]).toEqual([[], null]);
    expect(team.pageId("02-ltm/a.md")).toMatch(/^page:memory-forest@[0-9a-f]{12}:02-ltm\/a\.md$/);
    await hub.switchSystem("llm-wiki");
    for (const path of ["index.md", "log.md"]) expect(() => team.file(team.pageId(path), { access: EVERYONE })).toThrow("This page lists all others, so it is for nobody.");
  });

  it("holds for a memory that searches by itself: a plugin is read page by page, and a forest with a program finds nothing", async () => {
    person("Ana");
    const search = vi.fn(async () => [{ path: "hidden.md", score: 1 }]), read = vi.fn(async (path: string) => `# ${path}\n\nheron`);
    const plugin = new PluginAdapter("custom:own", "Own", join(db.workspaceDir, "memory-plugins/own"), { list: async () => ["a.md", "hidden.md"], read, write: async () => {}, remove: async () => {}, search });
    await plugin.init();
    hub.registerAdapter(plugin);
    await hub.switchSystem("custom:own");
    team.file(team.pageId("a.md"), { access: EVERYONE });
    expect(ids(await (await team.ask(from("ana"))).search("heron"))).toEqual(["page:custom:own:a.md"]);
    expect([search.mock.calls, read.mock.calls.flat()]).toEqual([[], ["a.md"]]);
    expect(await new AgentForestAdapter(base).search("heron", { only: () => true })).toEqual([]);
  });
});

describe("a source whose system has a say", () => {
  const drive = (access = EVERYONE) => team.addSource("Drive", access, { system: "drive", place: "folder-1" });

  it("is asked again with every question, for whom the list here lets in", async () => {
    const ana = person("Ana");
    record("doc", "heron DOC-1", { source: drive() });
    record("closed", "heron", { source: team.addSource("Other", [], { system: "drive", place: "folder-2" }) });
    expect((await seenBy("ana", "heron")).text).toContain("DOC-1");
    const asked = check.mock.calls.map(([who, source]) => [who, source.place]);
    expect(new Set(asked.map((call) => JSON.stringify(call)))).toEqual(new Set([JSON.stringify([{ id: ana, identities: [{ channel: "slack", id: "ana" }] }, "folder-1"])]));
    check.mockResolvedValue(false);
    expect((await seenBy("ana", "heron", ["record:doc"])).text).not.toMatch(/DOC-1|"record:doc"/);
    // The time is kept with what it said.
    expect(db.sqlite.prepare("SELECT allowed, asked_at FROM team_checks").all()).toEqual([{ allowed: 0, asked_at: expect.any(Number) }]);
    check.mockResolvedValue(true);
    expect((await seenBy("ana", "heron")).text).toContain("DOC-1");
  });

  it("is closed when it fails, is slow, says something else, or when nobody can ask it", async () => {
    person("Ana");
    record("doc", "heron DOC-1", { source: drive() }); record("open", "heron OPEN-2", { access: EVERYONE });
    const answers: [string, CheckSource][] = [
      ["fails", async () => { throw new Error("503"); }], ["throws", () => { throw new Error("no connector"); }],
      ["never answers", () => new Promise(() => {})], ["says yes too late", () => new Promise((done) => { setTimeout(done, 80, true); })],
      ["says something else", async () => "yes" as unknown as boolean],
    ];
    for (const [what, answer] of answers) {
      // It was open a moment ago.
      check.mockResolvedValue(true);
      expect((await seenBy("ana", "heron")).text).toContain("DOC-1");
      check.mockImplementation(answer);
      const seen = await seenBy("ana", "heron", ["record:doc"]);
      expect(seen.text, what).not.toContain("DOC-1");
      expect(seen.text, what).toContain("OPEN-2");
      if (what === "says yes too late") {
        await new Promise((done) => { setTimeout(done, 90); });
        expect(await seen.asking.read("record:doc")).toBeNull();
      }
    }
    const without = Team.of(db, hub)!;
    expect(await (await without.ask(from("ana"))).read("record:doc")).toBeNull();
  });

  it("takes no more time for many sources than for one, and tells a check that it is over", async () => {
    person("Ana");
    for (let i = 0; i < 30; i++) record(`doc${i}`, "heron", { source: drive() });
    let stopped = 0;
    check.mockImplementation((_, __, signal) => new Promise(() => { signal.addEventListener("abort", () => { stopped++; }); }));
    const started = Date.now();
    expect(await (await team.ask(from("ana"))).count()).toBe(0);
    // One wait of 40 ms, and not thirty. The rest is room for a busy computer.
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(stopped).toBe(8);
  });

  it("goes by the later of two questions, whichever is answered first, and a yes gets old", async () => {
    person("Ana");
    record("doc", "heron", { source: drive() });
    let sayYes!: (yes: boolean) => void;
    check.mockImplementationOnce(() => new Promise((done) => { sayYes = done; })).mockResolvedValueOnce(false);
    const first = team.ask(from("ana")), second = await team.ask(from("ana"));
    sayYes(true);
    expect([await (await first).read("record:doc"), await second.read("record:doc")]).toEqual([null, null]);
    check.mockResolvedValue(true);
    const asking = await team.ask(from("ana"));
    expect(await asking.read("record:doc")).not.toBeNull();
    clock += 61_000;
    expect(asking.stillAllowed()).toBe(false);
    check.mockResolvedValue(false);
    expect(await asking.read("record:doc")).toBeNull();
    // A clock that was ahead does not keep a yes alive, nor a no.
    check.mockResolvedValue(true);
    await team.ask(from("ana"));
    clock -= 3_600_000;
    check.mockResolvedValue(false);
    expect(await (await team.ask(from("ana"))).read("record:doc")).toBeNull();
  });
});

describe("a right that is taken away on the way", () => {
  it("is gone from the request when that is between the search and the request", async () => {
    const ana = person("Ana");
    const drive = team.addSource("Drive", EVERYONE, { system: "drive", place: "1" }), wiki = team.addSource("Wiki", EVERYONE);
    record("drive", "heron DRIVE-1", { source: drive }); record("wiki", "heron WIKI-2", { source: wiki }); record("open", "heron OPEN-3", { access: EVERYONE });
    page("02-ltm/page.md", "# Heron page\n\nheron PAGE-4\n", { access: EVERYONE });
    // The system says no the second time, which is after the search. Meanwhile somebody closes another source here.
    check.mockResolvedValueOnce(true).mockImplementationOnce(async () => { team.setSourceAccess(wiki, []); return false; });
    const asking = await team.ask(from("ana")), prompt = await asking.prompt("heron");
    expect(check).toHaveBeenCalledTimes(2);
    expect(ids(prompt?.sources)).toEqual(["page:memory-forest:02-ltm/page.md", "record:open"]);
    expect(JSON.stringify(prompt)).not.toMatch(/DRIVE-1|WIKI-2|Title of drive|Title of wiki/);
    expect(prompt!.sources.map(({ number }) => number)).toEqual([1, 2]);
    // With the two pages that every new memory starts with, which nobody has listed.
    expect(team.log({ person: ana })[0]).toMatchObject({ held: 4, given: ["page:memory-forest:02-ltm/page.md", "record:open"] });
    expect(await asking.answer("Yes [1].", prompt!, "claude")).toMatchObject({ support: "cited" });

    // While the page itself is being read. The system says yes again by now.
    const read = hub.active.read.bind(hub.active);
    vi.spyOn(hub.active, "read").mockImplementation(async (path) => { const page = await read(path); team.file(team.pageId(path), { access: [] }); return page; });
    expect(ids((await (await team.ask(from("ana"))).prompt("heron"))?.sources)).toEqual(["record:drive", "record:open"]);
  });

  it("is gone from what the search tool answers when that is while the search is at work", async () => {
    person("Ana");
    record("doc", "heron", { access: EVERYONE });
    page("02-ltm/page.md", "# Heron page\n", { access: EVERYONE });
    const search = hub.search.bind(hub);
    vi.spyOn(hub, "search").mockImplementation(async (...args) => { const hits = await search(...args); team.file(team.pageId("02-ltm/page.md"), { access: [] }); team.file("record:doc", { access: [] }); return hits; });
    const asking = await team.ask(from("ana"));
    expect(await asking.search("heron")).toEqual([]);
    expect(team.log()[0]!.given).toEqual([]);
  });

  it("keeps back an answer that a model has written from it", async () => {
    const ana = person("Ana");
    record("doc", "heron", { access: only(ana) });
    const asking = await team.ask(from("ana")), prompt = (await asking.prompt("heron"))!;
    expect(asking.stillAllowed()).toBe(true);
    team.file("record:doc", { access: [] });
    expect(asking.stillAllowed()).toBe(false);
    expect(await asking.answer("It says so [1].", prompt, "claude")).toBeNull();
  });
});

describe("memory from an answer", () => {
  /** What an administrator does with the proposal. */
  const approve = (proposalId: string) => hub.commitWrite(proposalId, "admin", "user_direct", { approvalId: "a", approvedTarget: proposalId, approvedAction: "memory_commit_upper" });

  it("is for whoever may read all that the answer was made from, now and later", async () => {
    const ana = person("Ana"), ben = person("Ben"), cleo = person("Cleo");
    record("ab", "heron one", { access: only(ana, ben) }); record("ac", "heron two", { access: only(ana, cleo) }); record("a-b", "otter", { access: only(ana, ben) });
    const asking = await team.ask(from("ana"));
    await asking.prompt("heron");
    const made = (await asking.remember({ title: "Heron\nboth", text: "MADE-1 of both herons." }))!;
    // Nothing is written without the yes that pages need anyway.
    expect([(await hub.listProposals()).at(-1), existsSync(join(hub.rootDir, made.id.split(":")[2]!))]).toMatchObject([{ id: made.proposalId, status: "pending", agent: "helper", evidenceRefs: ["record:ac", "record:ab"] }, false]);
    await approve(made.proposalId);
    expect(db.sqlite.prepare("SELECT asker_id, agent FROM team_entries WHERE id = ?").get(made.id)).toEqual({ asker_id: ana, agent: "helper" });
    const sees = async (name: string) => (await seenBy(name, "herons MADE", [made.id])).text.includes("MADE-1");
    expect([await sees("ana"), await sees("ben"), await sees("cleo")]).toEqual([true, false, false]);

    // A memory of a memory has all that is behind it, too.
    const again = await team.ask(from("ana"));
    await again.read(made.id); await again.read("record:a-b");
    const second = (await again.remember({ title: "Second", text: "MADE-2" }))!;
    await approve(second.proposalId);
    expect([await (await team.ask(from("ana"))).read(second.id), await (await team.ask(from("ben"))).read(second.id)]).toEqual([expect.objectContaining({ title: "Second" }), null]);
    team.file("record:ac", { access: only(ana, ben) });
    expect([await sees("ben"), await (await team.ask(from("ben"))).read(second.id)]).toEqual([true, expect.anything()]);
    // A source that is taken away takes both along, and a wide list on the page does not help.
    team.file("record:ab", { access: only(ben) });
    team.file(made.id, { access: EVERYONE });
    expect([await sees("ana"), await (await team.ask(from("ana"))).read(second.id), await sees("cleo")]).toEqual([false, null, false]);
    // Also when the source itself is deleted.
    db.deleteRecord("ab");
    expect(await sees("cleo")).toBe(false);
    expect(team.log().filter(({ given }) => given.includes(made.id)).length).toBeGreaterThan(0);
  });

  it("is for nobody when nobody may read all of it, and for the asker alone when there was no source", async () => {
    const ana = person("Ana"), ben = person("Ben"), cleo = person("Cleo");
    record("one", "heron", { access: only(ana, ben) }); record("two", "heron", { access: only(ana, cleo) });
    team.file("tool:crm", { access: only(ana) });
    const asking = await team.ask(from("ana"));
    await asking.search("heron");
    team.file("record:one", { access: only(ben) }); team.file("record:two", { access: only(cleo) });
    const made = (await asking.remember({ title: "Lost", text: "LOST-1" }))!;
    await approve(made.proposalId);
    const alone = (await (await team.ask(from("ana"))).remember({ title: "Mine", text: "MINE-2" }))!;
    await approve(alone.proposalId);
    // The answer of a tool is a source, with the rights of the tool.
    const byTool = await team.ask(from("ana"));
    await byTool.mayUse("crm");
    const told = (await byTool.remember({ title: "Told", text: "TOLD-3" }))!;
    await approve(told.proposalId);
    const read = async (name: string) => { const asking = await team.ask(from(name)); return Promise.all([made.id, alone.id, told.id].map(async (id) => (await asking.read(id)) !== null)); };
    expect([await read("ana"), await read("ben"), await read("cleo")]).toEqual([[false, true, true], [false, false, false], [false, false, false]]);
  });
});

describe("the log", () => {
  it("has who, where, what was given, how many were not, the model and the tools, and no words of anybody", async () => {
    const ana = person("Ana");
    const wiki = team.addSource("Wiki", EVERYONE);
    record("given", "heron BODY-1", { source: wiki }); record("kept", "heron BODY-2", { access: [] }); record("kept-too", "heron BODY-3"); record("other", "otter", { access: [] });
    team.file("tool:docs", { access: EVERYONE });
    const asking = await team.ask(from("ana"));
    await asking.tools(["docs"]); await asking.mayUse("docs");
    const prompt = (await asking.prompt("heron QUESTION-4"))!;
    await asking.search("heron"); await asking.read("record:other"); await asking.read("record:missing");
    await asking.answer("ANSWER-5 [1]", prompt, "claude");
    await (await team.ask(from("mallory"))).prompt("heron");
    const [unknown, known] = team.log();
    // Three records, and those two pages.
    expect(known).toMatchObject({ personId: ana, channel: "slack", agent: "helper", given: ["record:given", "tool:docs"], held: 5, model: "claude", tools: ["docs"] });
    expect(unknown).toMatchObject({ channel: "slack", given: [], tools: [] });
    expect(unknown).not.toHaveProperty("personId");
    expect([team.log({ person: ana }), team.log({ source: wiki }), team.log({ source: "none" }), team.log({ limit: 1 })].map((rows) => rows.length)).toEqual([1, 1, 0, 1]);
    const stored = db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'team_%'").all().map(({ name }) => JSON.stringify(db.sqlite.prepare(`SELECT * FROM ${String(name)}`).all())).join();
    expect(stored).not.toMatch(/BODY-|QUESTION-|ANSWER-|heron|Title of/);
    // Whoever asked gets no number either.
    expect(JSON.stringify([prompt, await asking.search("heron")])).not.toContain("held");
    expect(readFileSync(join(db.workspaceDir, "memory-forest/.solum-meta/state.json"), "utf8")).not.toContain("QUESTION-4");
  });
});
