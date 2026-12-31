import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { beginIncognito } from "../incognito/session.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { SentLog } from "../models/sentLog.js";
import { updateSettings } from "../settings/settings.js";
import { isOtherPersons } from "./bootstrap.js";
import { goOnWithHistoryPages, historyRuns, makeHistoryPages, pauseHistoryPages, previewHistoryPages, startHistoryPages, takeBackHistoryPages, type HistoryAsk, type HistoryMaker } from "./pages.js";
import { sourceIdOf } from "./sources.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, home: string, db: OneDb, hub: MemoryHub, computer: { home: string; env: {}; platform: "linux" };
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-history-pages-"));
  home = join(dir, "home");
  computer = { home, env: {}, platform: "linux" };
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  hub = new MemoryHub(join(dir, "workspace"));
  await hub.init();
  vi.stubEnv("PATH", dir);
  histories();
});
afterEach(() => { vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const app = () => join(home, "work", "app"), api = () => join(home, "work", "api");
const session = (folder: string, id: string) => join(home, ".claude", "projects", folder, `${id}.jsonl`);
const said = (id: string, uuid: string, at: string, who: "user" | "assistant", text: unknown, cwd = app()) =>
  JSON.stringify({ type: who, uuid, sessionId: id, timestamp: at, cwd, message: { role: who, content: who === "user" ? text : [{ type: "text", text }] } }) + "\n";
const put = (path: string, text: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); };

/** Made up: two conversations in one project with Claude Code, one there and one elsewhere with Codex, and one in the home of somebody else. */
function histories() {
  put(session("-app", "s1"), said("s1", "u0", "2026-10-01T09:00:00.000Z", "user", "<command-name>/clear</command-name>")
    + said("s1", "u1", "2026-10-01T09:00:01.000Z", "user", "Use tabs [here](http://x.test)") + said("s1", "a1", "2026-10-01T09:01:00.000Z", "assistant", "The key is sk-test-0123456789abcdef0123456789.")
    + said("s1", "t1", "2026-10-01T09:02:00.000Z", "user", [{ type: "tool_result", tool_use_id: "x", content: "OUTPUT-OF-A-TOOL" }]));
  put(session("-app", "s2"), said("s2", "u2", "2026-11-05T09:00:00.000Z", "user", "No, use spaces from now on") + said("s2", "u3", "2026-11-05T09:01:00.000Z", "user", "About MAGPIE only"));
  put(session("-other", "s3"), said("s3", "u4", "2026-11-06T09:00:00.000Z", "user", "NOT-MINE", "/Users/somebody-else/work"));
  const line = (at: string, type: string, payload: object) => JSON.stringify({ timestamp: at, type, payload }) + "\n";
  const words = (at: string, role: string, text: string) => line(at, "response_item", { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text }] });
  put(join(home, ".codex", "sessions", "2026", "12", "rollout-1.jsonl"), line("2026-12-01T09:00:00.000Z", "session_meta", { id: "c1", cwd: app() }) + words("2026-12-01T09:00:00.000Z", "user", "<environment_context>x</environment_context>") + words("2026-12-01T09:00:01.000Z", "user", "Ship it in May"));
  put(join(home, ".codex", "sessions", "2026", "12", "rollout-2.jsonl"), line("2026-12-02T09:00:00.000Z", "session_meta", { id: "c2", cwd: api() }) + words("2026-12-02T09:00:01.000Z", "user", "Write the tests"));
}

const ask = (scope: HistoryAsk["scope"] = {}): HistoryAsk => ({ sources: [{ id: sourceIdOf("claude-code", join(home, ".claude", "projects")) }, { id: sourceIdOf("codex", join(home, ".codex")) }], scope });
const plain: HistoryMaker = { modelId: "solum-local", language: "en" }, byModel: HistoryMaker = { modelId: "claude", language: "en" };
const look = (scope?: HistoryAsk["scope"]) => previewHistoryPages(db, hub, ask(scope), "en", computer);
async function start(maker = plain, scope?: HistoryAsk["scope"]) {
  const { receipt } = await look(scope);
  await startHistoryPages(db, hub, ask(scope), receipt, maker, computer);
  return receipt;
}
const make = (receipt: string, signal = new AbortController().signal) => makeHistoryPages(db, hub, receipt, signal, { computer });
const state = async () => (await historyRuns(db, hub))[0]!;
const proposals = () => hub.active.listProposals();
const approve = async () => { for (const { id, status } of await proposals()) if (status === "pending") await hub.commitWrite(id, "user", "user_direct"); };
const rows = (table: string) => (db.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
const everything = () => JSON.stringify(db.sqlite.prepare("SELECT * FROM agent_history_records").all()) + JSON.stringify(db.sqlite.prepare("SELECT * FROM agent_history_runs").all());

/** A stand-in for Claude that answers with these in turn, and then with nothing that can be read. */
function claude(...replies: string[]) {
  writeFileSync(join(dir, "replies.json"), JSON.stringify(replies));
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
    const fs = require("node:fs"), file = ${JSON.stringify(join(dir, "asked.json"))};
    const asked = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
    fs.writeFileSync(file, JSON.stringify([...asked, fs.readFileSync(0, "utf8")]));
    console.log(JSON.stringify({ type: "result", is_error: false, result: JSON.parse(fs.readFileSync(${JSON.stringify(join(dir, "replies.json"))}, "utf8"))[asked.length] ?? "?", usage: { input_tokens: 5, output_tokens: 1 } }));`);
  runnable(join(dir, "claude"));
}
const asked = () => (existsSync(join(dir, "asked.json")) ? JSON.parse(readFileSync(join(dir, "asked.json"), "utf8")) as string[] : []);
const items = (...list: [string, string, unknown][]) => JSON.stringify({ items: list.map(([kind, text, from]) => ({ kind, text, from })) });

it("shows exactly what would come in, and writes nothing for that", async () => {
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["magpie"] } });
  const shown = await look();
  expect(shown.counts).toEqual({ records: 5, owner: 4, agent: 1, data: 1, sessions: 4, excluded: 1, private: 0, leftOut: 2, duplicates: 0, malformed: 0, unreadable: 0, redacted: 1, otherPeople: 1 });
  expect(shown).toMatchObject({ since: "2026-10-01T09:00:01.000Z", until: "2026-12-02T09:00:01.000Z", readOnly: false, settingTerms: 1, shortened: 0 });
  expect(shown.projects.map(({ name, folder, sessions, requests }) => [name, folder, sessions, requests])).toEqual([["api", api(), 1, 1], ["app", app(), 3, 1]]);
  expect((await look({ excludeProjects: [api()] })).projects.map(({ name }) => name)).toEqual(["app"]);
  for (const table of ["agent_history_imports", "agent_history_records", "agent_history_runs"]) expect(rows(table)).toBe(0);
  expect(await proposals()).toEqual([]);
});

it("knows whose home a folder is in", () => {
  expect([["/Users/ana", false], ["/Users/ana/x", false], ["/Users/anabel/x", true], ["/Users/Shared/x", false], ["/work/x", false], ["", false]].map(([folder, other]) => isOtherPersons(folder as string, "/Users/ana") === other)).toEqual(Array(6).fill(true));
  expect([isOtherPersons("C:\\Users\\Bo\\x", "C:\\Users\\Ana"), isOtherPersons("c:/users/ana/x", "C:\\Users\\Ana")]).toEqual([true, false]);
});

it("makes a page for each folder without any model, and the memory holds none before a yes to it", async () => {
  claude();
  const receipt = await start();
  const texts = everything();
  for (const kept of ["OUTPUT-OF-A-TOOL", "NOT-MINE", "sk-test-0123456789abcdef0123456789", "<command-name>", "environment_context"]) expect(texts).not.toContain(kept);
  await make(receipt);
  expect(asked()).toEqual([]);
  const [first, second] = await proposals();
  expect([first, second].map((proposal) => [proposal!.path, proposal!.status, proposal!.mode, proposal!.provenance])).toEqual([["03-mtm/earlier-work/api.md", "pending", "replace", "file"], ["03-mtm/earlier-work/app.md", "pending", "replace", "file"]]);
  expect(second!.content).toBe(`# app

Made by Solum from earlier conversations with Claude Code, Codex on this computer. No model was used: this is only what was worked on, and when.

- Folder: ~${sep}work${sep}app
- First conversation: 2026-10-01
- Last conversation: 2026-12-01

## Conversations

1. 2026-10-01 Claude Code, 2 messages: “Use tabs \\[here\\](http://x.test)”
2. 2026-11-05 Claude Code, 2 messages: “No, use spaces from now on”
3. 2026-12-01 Codex, 1 messages: “Ship it in May”
`);
  expect(second!.evidenceRefs[1]).toMatch(/^claude-code:-app\/s1\.jsonl:2$/);
  await expect(hub.read("03-mtm/earlier-work/app.md")).rejects.toThrow("ENOENT");
  await hub.commitWrite(first!.id, "user", "user_direct");
  await hub.rejectWrite(second!.id, "user_direct");
  expect(await state()).toMatchObject({ state: "done", records: 6, steps: 2, done: 2, modelsUsed: [], pages: [{ name: "api", state: "saved" }, { name: "app", state: "rejected" }] });
  // Everything of it is known now, also what the user did not want.
  expect((await look()).counts).toMatchObject({ records: 0, duplicates: 6 });
  await expect(start()).rejects.toThrow("Nothing of these conversations is left");
  expect(rows("agent_history_imports")).toBe(1);
});

it("gives a model what was said and nothing else, and keeps every line with its conversation", async () => {
  claude(items(["open", "Write the tests", [1]]), items(["preference", "Spaces", [2]], ["preference", "Tabs", [1]], ["fact", "Made up", []], ["fact", "Nor this", [99]], ["order", "What is this", [1]], ["decision", "Release in [May]", [3, 3]]));
  const receipt = await start(byModel);
  await make(receipt);
  expect(asked()).toHaveLength(2);
  expect(asked()[1]).toContain('Folder: \\"app\\"'.replaceAll("\\", ""));
  expect(asked()[1]).toContain("[1] 2026-10-01 user: Use tabs");
  for (const never of ["OUTPUT-OF-A-TOOL", "NOT-MINE", "sk-test-0123456789abcdef0123456789"]) expect(asked().join()).not.toContain(never);
  const page = (await proposals())[1]!.content;
  expect(page).toContain("Written by claude. The number behind each line leads to its conversation. A later line can replace an earlier one. Left out, because no conversation was named for it: 3.");
  // What was corrected later stands below what was said before, and neither is gone.
  expect(page).toContain("## Decisions\n\n- 2026-12-01: Release in \\[May\\] (3)\n\n## Preferences\n\n- 2026-10-01: Tabs (1)\n- 2026-11-05: Spaces (2)\n\n## Conversations\n");
  expect(page).not.toContain("Made up");
  expect(new SentLog(db).list().entries.map(({ usedFor, name, parts }) => [usedFor, name, parts])).toEqual(expect.arrayContaining([["agent_history", "claude", [{ kind: "earlier", count: 5, names: ["app"] }]]]));
  expect(await state()).toMatchObject({ state: "done", modelsUsed: ["claude"], steps: 4, done: 4 });
});

it("refuses when the histories, the choice, the words left out or the memory are others than those shown", async () => {
  const { receipt } = await look();
  const refused = (more: Partial<HistoryAsk> = {}) => expect(startHistoryPages(db, hub, { ...ask(), ...more }, receipt, plain, computer)).rejects.toThrow("Stale preview");
  await refused({ scope: { since: "2026-11-01" } });
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["magpie"] } });
  await refused();
  updateSettings(db, { privacy: { excludeNotificationKeywords: [] } });
  hub.switchSystem("llm-wiki");
  await refused();
  hub.switchSystem("memory-forest");
  appendFileSync(session("-app", "s2"), said("s2", "u9", "2026-12-20T09:00:00.000Z", "user", "NEWER"));
  await refused();
  expect([rows("agent_history_imports"), rows("agent_history_records"), rows("agent_history_runs")]).toEqual([0, 0, 0]);
});

it("goes on after a stop and after a crash with the same conversations, and asks and proposes nothing twice", async () => {
  // Three requests for one page: each message has about the size of a part.
  put(session("-app", "s1"), Array.from({ length: 14 }, (_, i) => said("s1", `m${i}`, `2026-10-01T09:00:${10 + i}.000Z`, "user", `${i} ` + "w".repeat(5000))).join(""));
  claude(items(["open", "Tests", [1]]), items(["fact", "One", [1]]), items(["fact", "Two", [1]]), items(["fact", "Three", [2]]));
  const shown = await look();
  expect([shown.projects[1]!.requests, shown.shortened]).toEqual([3, 14]);
  const receipt = await start(byModel), abort = new AbortController();
  const prepared = db.sqlite.prepare("SELECT json_extract(run, '$.pages[1].read') AS n FROM agent_history_runs");
  const watch = setInterval(() => { if ((prepared.get() as { n: number }).n >= 1) abort.abort(); }, 5);
  await make(receipt, abort.signal);
  clearInterval(watch);
  // As a crash leaves it: still at work by the database, and nobody works on it.
  expect((await state()).state).toBe("working");
  pauseHistoryPages(db, receipt);
  await make(receipt);
  expect((await state()).state).toBe("stopped");
  // What has come since is not in what the user has seen.
  appendFileSync(session("-app", "s2"), said("s2", "u9", "2026-12-20T09:00:00.000Z", "user", "NEWER"));
  goOnWithHistoryPages(db, receipt);
  await startHistoryPages(db, hub, ask(), receipt, byModel, computer);
  // The second page is proposed, and solumd ends before it can note that.
  db.sqlite.exec("CREATE TRIGGER cut BEFORE INSERT ON agent_history_imported WHEN new.record_id LIKE '%s2%' BEGIN SELECT RAISE(ABORT, 'cut off'); END");
  await make(receipt);
  expect(await state()).toMatchObject({ state: "failed", problem: { error: "cut off" } });
  db.sqlite.exec("DROP TRIGGER cut");
  goOnWithHistoryPages(db, receipt);
  await make(receipt);
  expect((await state()).state).toBe("done");
  expect((await proposals()).map(({ path }) => path)).toEqual(["03-mtm/earlier-work/api.md", "03-mtm/earlier-work/app.md"]);
  expect((await proposals())[1]!.content).toMatch(/One \(1\)[^]*Two \(1\)[^]*Three \(2\)/);
  expect(asked().join()).not.toContain("NEWER");
  // A request that was cut off can go out again, and no other.
  expect(asked().length).toBeLessThanOrEqual(5);
  expect(everything()).not.toContain("NEWER");
  expect((await look()).counts).toMatchObject({ records: 1 });
});

it("stops when a model fails or answers something else, and goes on with another choice", async () => {
  claude("I cannot do that");
  const receipt = await start(byModel);
  await make(receipt);
  expect(await state()).toMatchObject({ state: "failed", done: 0, problem: { error: "claude did not answer in a form that Solum can read." } });
  expect(await proposals()).toEqual([]);
  // Nothing is tried again by itself, and no second one begins beside it.
  await make(receipt);
  expect(asked()).toHaveLength(1);
  const other = await look({ since: "2026-12-01" });
  await expect(startHistoryPages(db, hub, ask({ since: "2026-12-01" }), other.receipt, plain, computer)).rejects.toThrow("still being made");
  goOnWithHistoryPages(db, receipt, { modelId: "solum-local" });
  await make(receipt);
  expect(await state()).toMatchObject({ state: "done", modelsUsed: [], steps: 2 });
  expect(asked()).toHaveLength(1);
  expect(() => goOnWithHistoryPages(db, receipt)).toThrow("nothing here to go on with");
});

it("puts nothing into another memory, and nothing at all while Solum is incognito", async () => {
  const receipt = await start();
  hub.switchSystem("llm-wiki");
  await make(receipt);
  expect(await state()).toMatchObject({ state: "failed", problem: { text: { key: "This memory is not the one that these pages are for. Go back to that one first: {folder}" } } });
  expect(await proposals()).toEqual([]);
  hub.switchSystem("memory-forest");
  goOnWithHistoryPages(db, receipt);
  beginIncognito(db, false);
  await make(receipt);
  expect((await state()).state).toBe("failed");
  expect(await proposals()).toEqual([]);
  expect(() => goOnWithHistoryPages(db, receipt)).toThrow("incognito");
});

it("takes a page name that is free, and never writes over a page", async () => {
  await hub.importEntries([{ path: "03-mtm/earlier-work/app.md", title: "app", content: "MINE", layer: "mtm", updatedAt: "2026-01-01T00:00:00.000Z" }], "test");
  await make(await start());
  await approve();
  expect((await hub.read("03-mtm/earlier-work/app.md")).content).toBe("MINE");
  expect((await hub.read("03-mtm/earlier-work/app-2.md")).content).toContain("Ship it in May");
});

it("is taken back as a whole, but for a page that somebody has changed since, and can come in again", async () => {
  const before = (await hub.exportEntries()).map(({ path }) => path), receipt = await start();
  await make(receipt);
  await hub.commitWrite((await proposals())[0]!.id, "user", "user_direct");
  expect(await takeBackHistoryPages(db, hub, receipt)).toEqual({ removed: 2, kept: [] });
  expect((await hub.exportEntries()).map(({ path }) => path)).toEqual(before);
  expect((await proposals()).filter(({ status }) => status === "pending")).toEqual([]);
  for (const table of ["agent_history_imports", "agent_history_records", "agent_history_imported", "agent_history_runs"]) expect(rows(table), table).toBe(0);

  const again = await start();
  await make(again);
  // The same receipt, and still new proposals: those of the first time are over.
  await approve();
  const path = "03-mtm/earlier-work/app.md", { content, revision } = await hub.read(path);
  await hub.proposeWrite({ path, layer: "mtm", content: content + "\nMy own line", mode: "replace", baseRevision: revision, authorModel: "user", provenance: "user_direct", evidenceRefs: [] });
  await approve();
  expect(await takeBackHistoryPages(db, hub, again)).toEqual({ removed: 1, kept: [path] });
  expect((await hub.read(path)).content).toContain("My own line");
  await expect(takeBackHistoryPages(db, hub, again)).rejects.toThrow("nothing here");
});

it("leaves a page whose earlier version the user has removed for good, and names it, instead of failing halfway", async () => {
  const receipt = await start();
  await make(receipt);
  await approve();
  const versions = hub.active.versions!, one = "03-mtm/earlier-work/app.md";
  await versions.forget((await versions.forgetting(one)).digest, one);
  const { removed, kept } = await takeBackHistoryPages(db, hub, receipt);
  expect([removed, kept]).toEqual([1, [one]]);
  expect((await hub.read(one)).content).toContain("Ship it in May");
});
