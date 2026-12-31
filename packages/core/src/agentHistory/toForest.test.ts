import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { ForestAgent, type ForestAnswers } from "../memory/forestAgent.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { updateSettings } from "../settings/settings.js";
import { goOnWithHistoryPages, historyMessages, historyRuns, makeHistoryPages, pauseHistoryPages, previewHistoryPages, startHistoryPages, takeBackHistoryPages, type HistoryAsk } from "./pages.js";
import { sourceIdOf } from "./sources.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, home: string, root: string, db: OneDb, hub: MemoryHub, agent: ForestAgent, computer: { home: string; env: {}; platform: "linux" };
beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "solum-to-forest-")));
  home = join(dir, "home"); root = join(dir, "made up");
  computer = { home, env: {}, platform: "linux" };
  mkdirSync(join(dir, "bin"));
  program();
  vi.stubEnv("PATH", join(dir, "bin"));
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
  agent = new ForestAgent(db);
  await joinForest();
  histories();
});
afterEach(() => { vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const answers = (change: Partial<ForestAnswers> = {}): ForestAnswers => ({ root, name: "Solum", main: true, conversations: "asked", earlier: false, keeper: "nobody", timezone: "Asia/Seoul", ...change });
const setUp = async (change?: Partial<ForestAnswers>) => agent.apply(answers(change), (await agent.preview(answers(change))).digest);
async function joinForest() {
  await setUp();
  hub = new MemoryHub(join(dir, "workspace"));
  await hub.init();
  await hub.connectExisting("memory-forest", root, { reader: () => agent.readerOf(root) });
}

/** A stand-in for `forest` 1.0.0b6: what it answers, and that a lane holds an ID once. `mode` has it behave as on a bad day. */
function program() {
  writeFileSync(join(dir, "bin", "forest"), `#!${process.execPath}
    const fs = require("node:fs"), path = require("node:path"), args = process.argv.slice(2), here = ${JSON.stringify(dir)};
    const flag = (name) => args.find((arg) => arg.startsWith("--" + name + "="))?.slice(name.length + 3) ?? (args.includes("--" + name) ? args[args.indexOf("--" + name) + 1] : undefined);
    const say = (answer, code = 0) => { console.log(JSON.stringify(answer)); process.exit(code); }, refuse = (code, message) => say({ error: { code, message }, ok: false }, 2);
    const file = path.join(here, "mode.json"), mode = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [], root = flag("root"), dry = args.includes("--dry-run");
    fs.appendFileSync(path.join(here, "asked.txt"), args.filter((arg) => !arg.startsWith("--transcript")).join(" ") + "\\n");
    if (args[0] === "agents") say({ agents: [{ id: "solum", name: "Solum" }, { id: "claude-code", name: "Claude Code" }] });
    if (args[0] === "setup") {
      if (!dry) { fs.mkdirSync(path.join(root, ".forest", "setup"), { recursive: true }); fs.writeFileSync(path.join(root, "forest.toml"), ""); fs.writeFileSync(path.join(root, ".forest", "setup", "solum.json"), JSON.stringify({ name: "Solum", at: Date.now() + Math.random(), answers: { main: flag("main"), conversations: flag("conversations"), keeper: flag("keeper") } })); }
      say({ next: "done", agent: { id: "solum", name: "Solum" }, new: true, changed: [] });
    }
    if (args[0] !== "intake") say({ ok: true });
    const now = mode.shift();
    fs.writeFileSync(file, JSON.stringify(mode));
    if (now === "busy") say({ adapter: "jsonl", lock: "busy", ok: true, wrote: 0 });
    if (now === "older") refuse("invalid_arguments", "The command arguments are invalid.");
    if (now === "newer") { console.error("usage: forest"); process.exit(2); }
    if (now?.code) refuse(now.code, "x");
    const transcript = flag("transcript"), lines = fs.readFileSync(transcript, "utf8").trim().split("\\n").map((line) => JSON.parse(line));
    const report = (more) => say({ files: [{ note: "", read_to_end: !dry, transcript: path.basename(transcript), turns: 0, unknown: 0, ...more }], ok: true });
    // It remembers a file by its name, and never takes what it has left out by its settings.
    const out = path.join(here, "left-out.txt"), known = fs.existsSync(out) ? fs.readFileSync(out, "utf8") : "";
    if (now?.note) { if (!dry) fs.appendFileSync(out, path.basename(transcript) + "\\n"); report({ note: now.note }); }
    if (known.includes(path.basename(transcript) + "\\n")) report({});
    const speaks = lines.find((line) => line.role === "owner");
    if (speaks?.text.startsWith("MEMORY_FOREST_INTERNAL")) report({ note: "session carries MEMORY_FOREST_INTERNAL" });
    if (!speaks && lines.length < 12) report({ note: "waiting for the owner turn", read_to_end: false });
    let turns = 0;
    for (const { at, session, role, text, id, source } of lines) {
      const folder = path.join(root, "06 istm", flag("as")), lane = path.join(folder, new Date(Date.parse(at) + 9 * 3600_000).toISOString().slice(0, 10) + ".jsonl"), stored = encodeURIComponent(session) + ":" + encodeURIComponent(id);
      if (fs.existsSync(lane) && fs.readFileSync(lane, "utf8").includes(JSON.stringify(stored))) continue;
      turns++;
      if (dry) continue;
      fs.mkdirSync(folder, { recursive: true });
      fs.appendFileSync(lane, JSON.stringify({ at: at.replace("Z", "000+00:00"), id: stored, origin: "unknown", role, session, source: { adapter: "jsonl", place: source?.place }, text: text.replaceAll("4111 1111 1111 1111", "411* **** **** 1111") }) + "\\n");
      if (now === "cut" && turns === 1) process.kill(process.pid, "SIGKILL");
    }
    report({ turns });`);
  runnable(join(dir, "bin", "forest"));
}
const mode = (...of: unknown[]) => writeFileSync(join(dir, "mode.json"), JSON.stringify(of));
const intakes = () => readFileSync(join(dir, "asked.txt"), "utf8").split("\n").filter((line) => line.startsWith("intake") && !line.includes("--dry-run")).length;

const session = (folder: string, id: string) => join(home, ".claude", "projects", folder, `${id}.jsonl`);
const said = (id: string, uuid: string, at: string, who: "user" | "assistant", text: unknown, cwd = join(home, "work", "app")) =>
  JSON.stringify({ type: who, uuid, sessionId: id, timestamp: at, cwd, message: { role: who, content: who === "user" ? text : [{ type: "text", text }] } }) + "\n";
const put = (path: string, text: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); };
/** Made up: a decision and the later one that changed it, with a key in between and a private word, what a tool said, and a session of the keeper of a forest. */
function histories() {
  put(session("-app", "s1"), said("s1", "u1", "2026-10-01T09:00:01.000Z", "user", "Use tabs. My card is 4111 1111 1111 1111") + said("s1", "a1", "2026-10-01T09:01:00.000Z", "assistant", "The key is sk-test-0123456789abcdef0123456789.")
    + said("s1", "t1", "2026-10-01T09:02:00.000Z", "user", [{ type: "tool_result", tool_use_id: "x", content: "OUTPUT-OF-A-TOOL" }]) + said("s1", "u2", "2026-10-01T20:00:00.000Z", "user", "About MAGPIE only"));
  put(session("-app", "s2"), said("s2", "u3", "2026-11-05T09:00:00.000Z", "user", "No, use spaces from now on") + said("s2", "a3", "2026-11-05T09:00:09.000Z", "assistant", "Spaces it is"));
  put(session("-app", "s3"), said("s3", "u4", "2026-11-06T09:00:00.000Z", "user", "MEMORY_FOREST_INTERNAL\nFile the day") + said("s3", "a4", "2026-11-06T09:01:00.000Z", "assistant", "FILED"));
  put(session("-api", "s4"), said("s4", "u5", "2026-12-02T09:00:00.000Z", "user", "Write the tests", join(home, "work", "api")));
}
const ask = (scope: HistoryAsk["scope"] = {}): HistoryAsk => ({ sources: [{ id: sourceIdOf("claude-code", join(home, ".claude", "projects")) }], scope });
const look = (scope?: HistoryAsk["scope"]) => previewHistoryPages(db, hub, ask(scope), "en", computer);
async function start(scope?: HistoryAsk["scope"]) {
  const { receipt } = await look(scope);
  await startHistoryPages(db, hub, ask(scope), receipt, { language: "en" }, computer);
  return receipt;
}
const make = (receipt: string, signal = new AbortController().signal) => makeHistoryPages(db, hub, receipt, signal, { computer });
const run = async () => (await historyRuns(db, hub))[0]!;
const lanes = (who = "solum") => { const folder = join(root, "06 istm", who); return existsSync(folder) ? readdirSync(folder).sort().flatMap((name) => readFileSync(join(folder, name), "utf8").trim().split("\n").map((line) => ({ day: name, ...JSON.parse(line) as { role: string; text: string; session: string; at: string; source: { place: string } } }))) : []; };
const rows = (table: string) => (db.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
const left = () => { const folder = join(dir, "workspace", "forest"); return existsSync(folder) ? readdirSync(folder) : []; };

it("shows where they go and each message as it goes there, and writes nothing for that", async () => {
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["magpie"] } });
  const shown = await look();
  expect(shown.forest).toEqual({ dir: root, name: "Solum", folder: "06 istm/solum", keeper: { self: false } });
  expect(shown.counts).toMatchObject({ records: 5, owner: 3, agent: 2, data: 1, sessions: 3, excluded: 1, leftOut: 2, redacted: 1 });
  expect(shown.projects.map(({ name, records, requests }) => [name, records, requests])).toEqual([["api", 1, 0], ["app", 4, 0]]);
  const { messages, total } = await historyMessages(db, hub, ask(), shown.receipt, join(home, "work", "app"), 0, computer);
  expect([total, messages.map(({ role, text }) => `${role}: ${text}`)]).toEqual([4, ["owner: Use tabs. My card is 4111 1111 1111 1111", "agent: The key is [redacted].", "owner: No, use spaces from now on", "agent: Spaces it is"]]);
  expect(messages[0]).toEqual({ at: "2026-10-01T09:00:01.000Z", session: "claude-code:s1", role: "owner", text: expect.any(String), id: "claude-code:s1:u1", source: { place: `claude-code:-app/s1.jsonl:1 in ${join(home, "work", "app")}` } });
  expect((await historyMessages(db, hub, ask(), shown.receipt, join(home, "work", "app"), 3, computer)).messages).toHaveLength(1);
  // Something was said since.
  appendFileSync(session("-app", "s2"), said("s2", "u9", "2026-12-05T09:00:00.000Z", "user", "LATER"));
  await expect(historyMessages(db, hub, ask(), shown.receipt, join(home, "work", "app"), 0, computer)).rejects.toThrow("Stale preview");
  await expect(startHistoryPages(db, hub, ask(), shown.receipt, { language: "en" }, computer)).rejects.toThrow("Stale preview");
  expect([rows("agent_history_imports"), rows("agent_history_records"), lanes(), left(), intakes()]).toEqual([0, 0, [], [], 0]);
});

it("brings in exactly that, with its own days and where it is from, and then keeps no words of it", async () => {
  const receipt = await start();
  appendFileSync(session("-app", "s2"), said("s2", "u9", "2026-12-05T09:00:00.000Z", "user", "LATER"));
  await make(receipt);
  expect(await run()).toMatchObject({ state: "done", records: 6, steps: 6, done: 6, pages: [], forest: { dir: root, folder: "06 istm/solum" } });
  // The old decision and the one that replaced it, each at its time, in the days of the forest.
  expect(lanes().map(({ day, role, session: from, text }) => [day, role, from, text])).toEqual([
    ["2026-10-01.jsonl", "owner", "claude-code:s1", "Use tabs. My card is 411* **** **** 1111"], ["2026-10-01.jsonl", "agent", "claude-code:s1", "The key is [redacted]."],
    ["2026-10-02.jsonl", "owner", "claude-code:s1", "About MAGPIE only"], ["2026-11-05.jsonl", "owner", "claude-code:s2", "No, use spaces from now on"], ["2026-11-05.jsonl", "agent", "claude-code:s2", "Spaces it is"],
    ["2026-12-02.jsonl", "owner", "claude-code:s4", "Write the tests"],
  ]);
  expect(readFileSync(join(dir, "asked.txt"), "utf8")).toContain("index build --json --root=" + root);
  expect(db.sqlite.prepare("SELECT DISTINCT text, locator, project FROM agent_history_records").all()).toEqual([{ text: "", locator: "", project: "" }]);
  expect([left(), rows("conversations")]).toEqual([[], 0]);
  // Only what is new since. Nothing of it a second time.
  const again = await look();
  expect(again.counts).toMatchObject({ records: 1, duplicates: 6 });
});

it("leaves out what the agents of the forest have brought there themselves", async () => {
  mkdirSync(join(root, "06 istm", "claude-code"), { recursive: true });
  // In the time of its own zone, with a masked number, and one line that is broken.
  writeFileSync(join(root, "06 istm", "claude-code", "2026-10-01.jsonl"), JSON.stringify({ at: "2026-10-01T18:00:01+09:00", id: "x", role: "owner", session: "s1", text: "Use tabs. My card is 411* **** **** 1111" }) + "\n{broken\n"
    + JSON.stringify({ at: "2026-10-01T18:01:00+09:00", id: "y", role: "agent", session: "s1", text: "Something else at the same moment" }) + "\n");
  const shown = await look();
  expect(shown.counts).toMatchObject({ records: 5, inForest: 1, duplicates: 0 });
  await make(await start());
  expect(lanes().map(({ text }) => text)).not.toContainEqual(expect.stringContaining("Use tabs"));
});

it("goes on after a stop, a crash in the middle and a busy forest, and brings nothing twice", async () => {
  // More than one step, and one that begins with answers only, which the forest would wait with.
  put(session("-long", "l1"), said("l1", "first", "2026-09-01T09:00:00.000Z", "user", "Begin") + Array.from({ length: 204 }, (_, i) => said("l1", `x${i}`, new Date(Date.UTC(2026, 8, 1, 10, 0, i)).toISOString(), "assistant", `Answer ${i}`)).join(""));
  const receipt = await start({ until: "2026-09-02" }), stop = new AbortController();
  mode("busy", "cut");
  await make(receipt);
  expect(await run()).toMatchObject({ state: "failed", done: 0, steps: 205, // Windows has no signals, so there a program that was killed looks like one that ended with an error.
    problem: { error: expect.stringContaining(process.platform === "win32" ? "does not take in messages" : "no readable answer") }, forest: { unsure: true } });
  expect(lanes()).toHaveLength(1);
  goOnWithHistoryPages(db, receipt);
  // Ends after the step that it is in.
  mode({ code: "x" });
  await make(receipt);
  expect(await run()).toMatchObject({ state: "failed", done: 0, problem: { error: "Memory Forest: x" }, forest: { unsure: true } });
  goOnWithHistoryPages(db, receipt);
  stop.abort();
  await make(receipt, stop.signal);
  pauseHistoryPages(db, receipt);
  expect(await run()).toMatchObject({ state: "stopped", done: 0 });
  goOnWithHistoryPages(db, receipt);
  await make(receipt);
  expect(await run()).toMatchObject({ state: "done", done: 205, forest: { unsure: false } });
  expect(new Set(lanes().map(({ text }) => text)).size).toBe(205);
  expect(lanes()).toHaveLength(205);
}, 20_000);

it("says plainly why a forest takes nothing, before anything goes there and in the middle", async () => {
  for (const [bad, words] of [
    ["older", "older or a newer version"], ["newer", "older or a newer version"], [{ code: "recording_off" }, "takes no conversations from Solum"], [{ code: "filesystem_error" }, "cannot write into its folder"],
    [{ code: "access_denied" }, "cannot write into its folder"], [{ code: "lock_busy" }, "Something else is writing"], [{ note: "excluded" }, "did not take these messages: excluded"],
  ] as const) {
    mode(bad);
    await expect(look(), words).rejects.toThrow(words);
  }
  mode();
  const receipt = await start();
  renameSync(root, root + " away");
  await make(receipt);
  expect((await run()).problem!.error).toContain("not the forest any more");
  await expect(look()).rejects.toThrow("The forest is not there right now");
  renameSync(root + " away", root);
  // Settings that keep all of it out: the forest says that it has read all of it, and has taken nothing.
  goOnWithHistoryPages(db, receipt);
  mode({ note: "excluded" });
  await make(receipt);
  expect(await run()).toMatchObject({ state: "failed", done: 0, problem: { error: "The forest did not take these messages: excluded" } });
  goOnWithHistoryPages(db, receipt);
  mode({ code: "filesystem_error" });
  await make(receipt);
  expect(await run()).toMatchObject({ state: "failed", done: 0, problem: { text: { key: expect.stringContaining("cannot write into its folder"), params: { folder: root } } } });
  expect([lanes(), left()]).toEqual([[], []]);
  goOnWithHistoryPages(db, receipt);
  await make(receipt);
  expect([(await run()).state, lanes().length]).toEqual(["done", 6]);
});

it("needs Solum as an agent there, and each yes is for that agent and that memory only", async () => {
  const receipt = await start();
  await setUp({ conversations: "none" });
  await expect(look()).rejects.toThrow("takes no conversations from Solum");
  await make(receipt);
  expect((await run()).problem!.error).toContain("takes no conversations from Solum");
  // The same agent goes on with other answers.
  await setUp({ main: false });
  hub.switchSystem("llm-wiki");
  goOnWithHistoryPages(db, receipt);
  await make(receipt);
  expect((await run()).problem!.error).toBe(`This memory is not the one that these messages are for. Go back to that one first: ${root}`);
  hub.switchSystem("memory-forest");
  agent.leave();
  await expect(look()).rejects.toThrow("Solum is not an agent of it yet");
  await setUp();
  goOnWithHistoryPages(db, receipt);
  await make(receipt);
  expect((await run()).problem!.error).toContain("set Solum up in anew since");
  expect(lanes()).toEqual([]);
});

it("keeps a private word out also where the Finder has written it, before the yes and after it", async () => {
  // A path that was dragged into the terminal has the letters of "은행" in parts.
  appendFileSync(session("-app", "s2"), said("s2", "u9", "2026-12-05T09:00:00.000Z", "user", `Read ${"은행/통장 사본.txt".normalize("NFD")} for me`));
  const receipt = await start();
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["은행"] } });
  await make(receipt);
  expect(lanes().map(({ text }) => text.normalize("NFC")).join()).not.toContain("은행");
  expect(lanes().length).toBeGreaterThan(3);
  const shown = await look();
  const { messages } = await historyMessages(db, hub, ask(), shown.receipt, join(home, "work", "app"), 0, computer);
  expect(messages.map(({ text }) => text.normalize("NFC")).join()).not.toContain("은행");
});

it("holds nothing back for later than the user's word: incognito, a new private word, and the other kind of memory", async () => {
  const receipt = await start(), { receipt: other } = await look();
  beginIncognito(db, false);
  await make(receipt);
  expect([(await run()).state, lanes()]).toEqual(["failed", []]);
  await expect(startHistoryPages(db, hub, ask(), other, { language: "en" }, computer)).rejects.toThrow();
  endIncognito(db);
  updateSettings(db, { privacy: { excludeNotificationKeywords: ["magpie"] } });
  goOnWithHistoryPages(db, receipt);
  await make(receipt);
  expect(await run()).toMatchObject({ state: "done", records: 5, done: 5 });
  expect(lanes().map(({ text }) => text)).not.toContain("About MAGPIE only");
  // A yes to pages is none to the raw lane, and the other way round.
  await takeBackHistoryPages(db, hub, receipt);
  await expect(startHistoryPages(db, hub, ask(), (await look()).receipt, { modelId: "claude", language: "en" }, computer)).rejects.toThrow("Stale preview");
  hub.switchSystem("llm-wiki");
  const pages = await look();
  // What the forest has is not in this memory.
  expect(pages).toMatchObject({ counts: { records: 7 }, readOnly: false });
  expect(pages.forest).toBeUndefined();
  await expect(startHistoryPages(db, hub, ask(), pages.receipt, { language: "en" }, computer)).rejects.toThrow("Stale preview");
});

it("takes back what waits, says what stays, and knows it after that", async () => {
  const receipt = await start(), before = await takeBackHistoryPages(db, hub, receipt);
  expect(before.forest).toEqual({ dir: root, name: "Solum", folder: "06 istm/solum", messages: 0 });
  expect([rows("agent_history_imports"), rows("agent_history_records"), rows("agent_history_runs")]).toEqual([0, 0, 0]);
  const second = await start();
  await make(second);
  const lane = JSON.stringify(lanes());
  // The forest does not have to be there for that.
  renameSync(root, root + " away");
  expect((await takeBackHistoryPages(db, hub, second)).forest).toMatchObject({ messages: 6 });
  renameSync(root + " away", root);
  expect([rows("agent_history_records"), rows("agent_history_imported"), JSON.stringify(lanes()) === lane]).toEqual([0, 0, true]);
  expect((await look()).counts).toMatchObject({ records: 0, inForest: 6 });
});

it("takes nothing without a word of the user, because the forest would wait for one", async () => {
  put(session("-app", "s1"), said("s1", "a1", "2026-10-01T09:01:00.000Z", "assistant", "Only me"));
  const { receipt, counts } = await look({ until: "2026-10-30" });
  expect(counts).toMatchObject({ records: 1, owner: 0 });
  await expect(startHistoryPages(db, hub, ask({ until: "2026-10-30" }), receipt, { language: "en" }, computer)).rejects.toThrow("None of these messages is from you");
  expect(rows("agent_history_imports")).toBe(0);
});

it("gives the words to the forest in a file for the user alone", async () => {
  const seen: number[] = [], receipt = await start();
  const watch = setInterval(() => { for (const name of left()) try { seen.push(statSync(join(dir, "workspace", "forest", name)).mode & 0o777); } catch { /* Gone by now. */ } }, 1);
  await make(receipt);
  clearInterval(watch);
  if (process.platform !== "win32") expect(new Set(seen)).toEqual(new Set([0o600]));
  expect(left()).toEqual([]);
});
