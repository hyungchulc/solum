import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { updateSettings } from "../settings/settings.js";
import type { MemoryAdapter, MemorySystemKind, ProvenanceTag } from "../types.js";
import { pageHash, StalePageError } from "./memoryForest.js";
import { MemoryHub } from "./memoryHub.js";
import type { MemoryVersions } from "./versions.js";

const DAY = 86_400_000, NIGHTLY = "nightly_maintenance";
let dir: string, db: OneDb, hub: MemoryHub;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-versions-"));
  db = new OneDb({ workspaceDir: dir });
  hub = new MemoryHub(dir);
  await hub.init();
});
afterEach(() => { vi.useRealTimers(); db.close(); rmSync(dir, { recursive: true, force: true }); });

const memory = () => hub.active as MemoryAdapter & { versions: MemoryVersions };
const versions = () => memory().versions;
const files = (root = dir): string[] => readdirSync(root, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? files(join(root, entry.name)) : [join(root, entry.name)]));
/** Every file in the workspace, whatever it is, with the pages of SQLite and its log. */
const holding = (word: string) => files().filter((file) => readFileSync(file).includes(word)).map((file) => file.slice(dir.length + 1).replaceAll("\\", "/"));
const text = async (path: string) => (await hub.read(path)).content;

type Options = { mode?: "append" | "replace"; agent?: string; authorModel?: string; provenance?: ProvenanceTag; evidenceRefs?: string[] };
const propose = async (path: string, content: string, { mode = "replace", ...more }: Options = {}) => {
  const kind = path.startsWith("topics/") ? "wiki" : ({ "02": "ltm", "04": "stm", "05": "daily" } as const)[path.slice(0, 2) as "02"];
  return hub.proposeWrite({ path, layer: kind, content, mode, baseRevision: (await hub.status()).currentRevision, authorModel: "gpt", provenance: "agent_service", evidenceRefs: [], ...more });
};
const write = async (path: string, content: string, options?: Options) => {
  const made = await propose(path, content, options);
  if (made.status !== "committed") await hub.commitWrite(made.id, "desktop_ui", "user_direct");
  return (await hub.listProposals()).find(({ id }) => id === made.id)!;
};
const mine: Options = { authorModel: "desktop_ui", provenance: "user_direct" };
const history = async (path: string) => (await versions().list(path)).versions;

describe("earlier versions of a page", () => {
  it("go back and forth, and the history names each step", async () => {
    const path = "02-ltm/plan.md";
    await write(path, "# Plan\n\nWe leave on Monday.\n", mine);
    await write(path, "# Plan\n\nWe leave on Friday.\n", { agent: "codex" });
    const [byAgent, first] = await history(path);
    expect([byAgent, first]).toMatchObject([
      { action: "changed", by: "agent", name: "codex", approved: true, there: true, isNow: true, sameAsNow: false, changedOutside: false },
      { action: "created", by: "user", there: false, isNow: false },
    ]);
    expect(await versions().text(path, byAgent!.revision)).toEqual({ before: "# Plan\n\nWe leave on Monday.\n", after: "# Plan\n\nWe leave on Friday.\n", now: "# Plan\n\nWe leave on Friday.\n", isNow: true });

    const { restoredRevision } = await hub.rollback(byAgent!.revision, "desktop_ui", "user_direct");
    expect(await text(path)).toContain("Monday");
    await hub.rollback(restoredRevision, "desktop_ui", "user_direct");
    expect(await text(path)).toContain("Friday");
    // All of it in a few milliseconds, and in the right order all the same.
    const all = await history(path);
    expect(all.map(({ action, by }) => [action, by])).toEqual([["restored", "user"], ["restored", "user"], ["changed", "agent"], ["created", "user"]]);
    expect(all[1]!.revision).toBe(restoredRevision);
    // The first change made the page, so before it there was none.
    const { now } = await versions().text(path, first!.revision);
    await hub.rollback(first!.revision, "desktop_ui", "user_direct", pageHash(now));
    await expect(text(path)).rejects.toThrow("ENOENT");
    expect((await history(path))[0]).toMatchObject({ action: "deleted", isNow: true });
    expect(await versions().deleted()).toMatchObject([{ path, title: "Plan" }]);
  });

  it("are never put over a page that somebody has changed since without a look at it", async () => {
    const path = "02-ltm/plan.md";
    await write(path, "one\n", mine); await write(path, "two\n", mine);
    const [last] = await history(path);
    await write(path, "three, by an agent\n", { agent: "codex" });
    await expect(hub.rollback(last!.revision, "desktop_ui", "user_direct")).rejects.toThrow("Page changed since");
    const seen = pageHash(await text(path));
    await write(path, "four, by an agent\n", { agent: "codex" });
    const refused = await hub.rollback(last!.revision, "desktop_ui", "user_direct", seen).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(StalePageError);
    expect(refused).toMatchObject({ content: "four, by an agent\n" });
    expect(await text(path)).toBe("four, by an agent\n");
    await hub.rollback(last!.revision, "desktop_ui", "user_direct", pageHash("four, by an agent\n"));
    expect(await text(path)).toBe("one\n");
    for (const tag of ["agent_service", "approved_plan", "web"] as const) await expect(hub.rollback(last!.revision, "agent", tag, pageHash("one\n"))).rejects.toThrow("user_direct");
  });

  it("say when something other than Solum has changed the page, and what nobody knows", async () => {
    const path = "02-ltm/plan.md";
    await write(path, "one\n", mine); await write(path, "two\n", { mode: "append" });
    writeFileSync(join(hub.rootDir, path), "by an editor\n");
    await write(path, "last\n", mine);
    const [last, before, first] = await history(path);
    expect([last!.changedOutside, before!.changedOutside, first!.changedOutside]).toEqual([false, true, false]);
    expect(await versions().text(path, last!.revision)).toMatchObject({ before: "by an editor\n", after: "last\n" });
    // Its text after the change is still there from the proposal, as long as that is kept.
    expect((await versions().text(path, before!.revision)).after).toBe("one\ntwo\n");
    rmSync(join(hub.rootDir, ".solum-meta/texts"), { recursive: true });
    expect(await versions().text(path, before!.revision)).not.toHaveProperty("after");
    await expect(versions().text(path, "00000000-0000-0000-0000-000000000000")).rejects.toThrow("not kept any more");
    await expect(versions().text("02-ltm/other.md", last!.revision)).rejects.toThrow("not kept any more");
  });

  it("name the work of Solum, but not an agent that only calls itself that", async () => {
    const path = "02-ltm/a.md";
    await write(path, "1\n", { authorModel: "solum-local", provenance: "tool_output" });
    await write(path, "2\n", { authorModel: "solum-local", provenance: "agent_service" });
    await write(path, "3\n", { authorModel: "unknown", provenance: "agent_service" });
    await write(path, "4\n", { authorModel: "user", provenance: "agent_service" });
    expect((await history(path)).map(({ by, name }) => [by, name])).toEqual([["unknown", undefined], ["unknown", undefined], ["agent", "solum-local"], ["job", "highlights"]]);
  });

  it("are read from what an earlier version of Solum has written, with the time of the proposal or the file", async () => {
    const path = "02-ltm/a.md", { revisionId, committedAt } = await write(path, "1\n", mine), folder = join(hub.rootDir, ".solum-meta/revisions");
    const { at: _, action: __, ...old } = JSON.parse(readFileSync(join(folder, revisionId + ".json"), "utf8"));
    writeFileSync(join(folder, revisionId + ".json"), JSON.stringify(old));
    const id = "11111111-2222-4333-8444-555555555555";
    writeFileSync(join(folder, id + ".json"), JSON.stringify({ path, before: "0\n", actor: "desktop_ui", provenance: "user_direct", parent: "0", afterHash: pageHash(null) }));
    utimesSync(join(folder, id + ".json"), 1000, 1000);
    writeFileSync(join(folder, "11111111-2222-4333-8444-666666666666.json"), "{");
    hub = new MemoryHub(dir); await hub.init();
    expect(await history(path)).toMatchObject([{ revision: revisionId, at: committedAt, action: "created" }, { revision: id, at: new Date(1_000_000).toISOString(), action: "deleted" }]);
  });
});

describe("a deleted page", () => {
  it("comes back as it was, and only the text that was seen is deleted", async () => {
    const path = "02-ltm/여행.md";
    await write(path, "# 여행\n\nTwo tickets.\n", mine);
    const waiting = await propose(path, "more\n", { mode: "append" });
    await expect(versions().deletePage(path, pageHash("something else"), "desktop_ui")).rejects.toThrow("Nothing was deleted");
    const { revisionId } = await versions().deletePage(path, pageHash(await text(path)), "desktop_ui");
    await expect(text(path)).rejects.toThrow("ENOENT");
    expect(await versions().deleted()).toMatchObject([{ path, title: "여행", revision: revisionId, by: "user" }]);
    // Nothing that was written for the page of before can bring it back in part.
    expect((await hub.listProposals()).find(({ id }) => id === waiting.id)).toMatchObject({ stale: true });
    await expect(versions().deletePage(path, pageHash(""), "desktop_ui")).rejects.toThrow(StalePageError);
    await hub.rollback(revisionId, "desktop_ui", "user_direct");
    expect(await text(path)).toBe("# 여행\n\nTwo tickets.\n");
    expect(await versions().deleted()).toEqual([]);
    // Deleted, and then made anew: it is no page of the trash.
    await versions().deletePage(path, pageHash(await text(path)), "desktop_ui");
    await write(path, "new\n", mine);
    expect(await versions().deleted()).toEqual([]);
  });

  it("is listed with the last deleted one first", async () => {
    for (const name of ["a", "b", "c"]) await write(`02-ltm/${name}.md`, name, mine);
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    for (const name of ["b", "c", "a"]) { vi.advanceTimersByTime(1000); await versions().deletePage(`02-ltm/${name}.md`, pageHash(name), "desktop_ui"); }
    expect((await versions().deleted()).map(({ path }) => path)).toEqual(["02-ltm/a.md", "02-ltm/c.md", "02-ltm/b.md"]);
  });

  it("leaves the index of a wiki, and the pages that Solum writes itself cannot go", async () => {
    await hub.switchSystem("llm-wiki");
    const path = "topics/plan.md";
    await write(path, "# Plan\n", mine);
    expect(await text("index.md")).toContain("topics/plan.md");
    await versions().deletePage(path, pageHash("# Plan\n"), "desktop_ui");
    expect(await text("index.md")).not.toContain("topics/plan.md");
    for (const own of ["index.md", "log.md"]) {
      await expect(versions().deletePage(own, pageHash(await text(own)), "desktop_ui")).rejects.toThrow("Solum writes this page itself");
      expect(versions().mayDelete(own)).toBe(false);
    }
  });
});

describe("removing for good", () => {
  const WORD = "Quetzalcoatlus";

  it.each(["memory-forest", "llm-wiki"] as MemorySystemKind[])("leaves a word of an earlier version in no file of the workspace of a %s", async (kind) => {
    await hub.switchSystem(kind);
    const p = (name: string) => (kind === "llm-wiki" ? `topics/${name}` : `02-ltm/${name}`), path = p("a.md"), other = p("b.md");
    await write(path, `# A\n\nThe ${WORD} is here.\n`, mine);
    await write(path, `The ${WORD} again.\n`, { mode: "append", evidenceRefs: [`They said: the ${WORD} is here`] });
    await hub.rejectWrite((await propose(path, `# A\n\nNo ${WORD} at all.\n`, { evidenceRefs: [`${WORD}, 2098`] })).id, "user_direct");
    await write(path, "# A\n\nNothing is here.\n", mine);
    await write(other, `# B\n\nAnother ${WORD}-like one.\n`, mine); await write(other, "# B\n", mine);
    // Left behind by a save that a crash has cut off, and what a damaged list was put aside as.
    const cut = join(hub.rootDir, p("page.md.11111111-2222-4333-8444-555555555555.tmp")), damaged = join(hub.rootDir, ".solum-meta/state-damaged-2030-01-02T03-04-05.678Z.json");
    writeFileSync(cut, `The ${WORD}`); utimesSync(cut, 1000, 1000);
    writeFileSync(damaged, `{"proposals":[{"path":${JSON.stringify(path)},"content":"The ${WORD}`);
    writeFileSync(join(hub.rootDir, ".solum-meta/texts/22222222-2222-4333-8444-555555555555.txt"), `The ${WORD}`);
    expect(holding(WORD).length).toBeGreaterThan(8);

    const one = await versions().forgetting(path);
    expect(one).toMatchObject({ versions: 3, proposals: 4, pages: 1, deletedPages: 0, damagedLists: 1, otherFiles: 2, waiting: 0 });
    expect(holding(WORD).length).toBeGreaterThan(8);
    await expect(versions().forget("another digest", path)).rejects.toThrow("Stale list");
    expect(await versions().forget(one.digest, path)).toMatchObject({ versions: 3, filesLeft: 0 });
    // The other page keeps its own.
    expect(await history(path)).toEqual([]);
    expect(await history(other)).toHaveLength(2);
    expect(holding(WORD)).toHaveLength(2);

    const all = await versions().forgetting();
    expect(all).toMatchObject({ versions: 2, proposals: 2, pages: 1, damagedLists: 0, otherFiles: 0 });
    await versions().forget(all.digest);
    expect(holding(WORD)).toEqual([]);
    expect(await text(path)).toBe("# A\n\nNothing is here.\n");
    expect(await versions().forgetting()).toMatchObject({ versions: 0, proposals: 0 });
    // The page works as before.
    await write(path, "# A\n\nGoes on.\n", mine);
    await hub.rollback((await history(path))[0]!.revision, "desktop_ui", "user_direct");
    expect(await text(path)).toBe("# A\n\nNothing is here.\n");
  });

  it("refuses what was not in the list, keeps what waits, and what is all still on the page", async () => {
    const path = "02-ltm/a.md";
    await write(path, "one\n", mine);
    const added = await write(path, "by codex\n", { mode: "append", agent: "codex" }), waiting = await propose(path, "the waiting text\n", { mode: "append" });
    const seen = await versions().forgetting(path);
    expect(seen).toMatchObject({ versions: 2, proposals: 1, waiting: 1 });
    await write("02-ltm/b.md", "b\n", mine); await write(path, "one\nby codex\nmore\n", mine);
    await expect(versions().forget(seen.digest, path)).rejects.toThrow("Stale list");
    expect(await history(path)).toHaveLength(3);
    await versions().forget((await versions().forgetting()).digest);
    expect((await hub.listProposals()).find(({ id }) => id === waiting.id)).toMatchObject({ status: "pending", content: "the waiting text\n" });
    // Who wrote the line that is still there is no secret of the past.
    expect((await hub.search("codex"))[0]!.authors).toEqual(["codex"]);
    expect(holding("by codex")).toContain(`memory-forest/.solum-meta/texts/${added.id}.txt`);
  });

  it("takes a page out of the trash, and says so before", async () => {
    const path = "02-ltm/a.md";
    await write(path, WORD, mine);
    await versions().deletePage(path, pageHash(WORD), "desktop_ui");
    const plan = await versions().forgetting(path);
    expect(plan.deletedPages).toBe(1);
    await versions().forget(plan.digest, path);
    expect(await versions().deleted()).toEqual([]);
    expect(holding(WORD)).toEqual([]);
  });

  it("works on nothing outside of the memory", async () => {
    await expect(versions().forgetting("../x.md")).rejects.toThrow("Invalid");
    await expect(versions().forgetting(".solum-meta/x.md")).rejects.toThrow("Invalid");
  });
});

describe("after a number of days", () => {
  /** As if these changes had been made that long ago. */
  const age = async (days: number) => {
    const folder = join(hub.rootDir, ".solum-meta"), back = (at?: string) => at && new Date(Date.parse(at) - days * DAY).toISOString();
    for (const name of readdirSync(join(folder, "revisions"))) {
      const file = join(folder, "revisions", name), revision = JSON.parse(readFileSync(file, "utf8"));
      writeFileSync(file, JSON.stringify({ ...revision, at: back(revision.at) }));
    }
    const state = JSON.parse(readFileSync(join(folder, "state.json"), "utf8"));
    for (const proposal of state.proposals) Object.assign(proposal, { createdAt: back(proposal.createdAt), committedAt: back(proposal.committedAt), rejectedAt: back(proposal.rejectedAt) });
    writeFileSync(join(folder, "state.json"), JSON.stringify(state));
    hub = new MemoryHub(dir, hub.activeKind); await hub.init();
  };
  const night = async () => {
    const engine = new SchedulerEngine(db);
    await engine.init();
    engine.savePipeline(NIGHTLY, engine.pipeline(NIGHTLY)!.version, [{ kind: "old_trash", enabled: true, onFailure: "stop" }]);
    return engine.runJobNow(NIGHTLY, hub);
  };

  it("nothing goes at first, and then only what is older", async () => {
    const path = "02-ltm/a.md";
    await write(path, "the first text\n", mine); await write(path, "the second text\n", mine);
    await age(40);
    await write(path, "the third text\n", mine);
    await night();
    expect(await history(path)).toHaveLength(3);
    updateSettings(db, { advanced: { versionRetentionDays: 30 } });
    expect(await night()).toMatchObject({ status: "ok", metrics: { versionsRemoved: 2 }, summary: expect.stringContaining("Removed 2 earlier versions of memory pages.") });
    // The second text was replaced just now, so it stays for its days.
    expect((await history(path)).map(({ there }) => there)).toEqual([true]);
    expect(holding("the first text")).toEqual([]);
    expect(holding("the second text")).not.toEqual([]);
  });

  it("a deleted page goes by the days of the trash, and its last text is not cut short by those for versions", async () => {
    const path = "02-ltm/a.md", stays = "02-ltm/b.md";
    await write(path, "an old draft\n", mine); await write(path, "the last text\n", mine); await write(stays, "one\n", mine); await write(stays, "two\n", mine);
    await versions().deletePage(path, pageHash("the last text\n"), "desktop_ui");
    await age(40);
    updateSettings(db, { advanced: { versionRetentionDays: 30 } });
    await night();
    expect(await versions().deleted()).toMatchObject([{ path }]);
    expect(holding("an old draft")).toEqual([]);
    updateSettings(db, { advanced: { versionRetentionDays: 0, trashRetentionDays: 60 } });
    await night();
    expect(await versions().deleted()).toHaveLength(1);
    updateSettings(db, { advanced: { trashRetentionDays: 30 } });
    expect(await night()).toMatchObject({ metrics: { trashRemoved: 1 }, summary: "Removed 0 records from the trash.\nRemoved 1 deleted memory pages." });
    expect(await versions().deleted()).toEqual([]);
    expect(holding("the last text")).toEqual([]);
    expect(await text(stays)).toBe("two\n");
  });

  it("also in a memory that is not in use, and in what Solum keeps for a plugin", async () => {
    const plugin = join(dir, "../" + dir.split(/[\\/]/).pop() + "-plugin");
    mkdirSync(plugin);
    try {
      writeFileSync(join(plugin, "solum-memory.json"), JSON.stringify({ id: "box", name: "Box", main: "main.mjs" }));
      writeFileSync(join(plugin, "main.mjs"), "const pages = new Map(); export default () => ({ list: async () => [...pages.keys()], read: async (p) => pages.get(p) ?? null, write: async (p, t) => void pages.set(p, t), remove: async (p) => void pages.delete(p) });");
      const kind = await hub.usePlugin(plugin);
      expect(hub.getAdapter(kind).versions).toBeUndefined();
      await write("02-ltm/a.md", "old in the forest\n", mine); await write("02-ltm/a.md", "new\n", mine);
      await hub.switchSystem(kind);
      await write("02-ltm/a.md", "old in the box\n", mine); await write("02-ltm/a.md", "new\n", mine);
      await hub.switchSystem("llm-wiki");
      updateSettings(db, { advanced: { versionRetentionDays: 1 } });
      vi.useFakeTimers({ now: Date.now() + 3 * DAY, toFake: ["Date"] });
      expect((await night()).metrics).toMatchObject({ versionsRemoved: 4 });
      expect([...holding("old in the forest"), ...holding("old in the box")]).toEqual([]);
    } finally { rmSync(plugin, { recursive: true, force: true }); }
  });
});
