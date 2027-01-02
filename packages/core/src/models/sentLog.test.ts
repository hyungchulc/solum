import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { answerTurn } from "../captions/answer.js";
import { translateCaptions } from "../captions/translate.js";
import { OneDb } from "../db/oneDb.js";
import { summarizeMeeting } from "../meetings/summary.js";
import { updateSettings } from "../settings/settings.js";
import { answerChatFromWeb } from "./chatSources.js";
import { answerFromRecords } from "./recordAnswers.js";
import { answerChat, type ChatRequest } from "./routing.js";
import { SentLog, type SentEntry } from "./sentLog.js";
import { ending, removeProgram, runnable, unstartable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, db: OneDb, log: SentLog;
const stats = { total: 0, tasks: 0, projects: 0, events: 0 };
/** Answers with this, and writes down that it ran. `then` is more of the program. */
function install(name: string, answer: string, then = "") {
  writeFileSync(join(dir, name), `#!${process.execPath}
    if (process.argv[2] === "auth") process.exit(0);
    const fs = require("node:fs"), input = fs.readFileSync(0, "utf8"), web = process.argv.includes("WebSearch"); fs.appendFileSync(${JSON.stringify(join(dir, "ran"))}, ${JSON.stringify(name)} + "\\n"); ${then}
    if (web) console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "WebSearch", input: { query: "heron flight" } }] } }));
    console.log(JSON.stringify({ type: "result", is_error: false, result: web ? '{"answer":"On Friday","pages":[{"title":"Birds","url":"https://birds.example/heron"}]}' : ${JSON.stringify(answer)}, usage: { input_tokens: 7, output_tokens: 3 } }));`);
  runnable(join(dir, name));
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-sent-")); db = new OneDb({ workspaceDir: join(dir, "workspace") }); log = new SentLog(db);
  vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:9");
  install("claude", "Fine");
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });
const entries = () => log.list().entries.reverse(), of = ({ usedFor, parts }: SentEntry) => [usedFor, parts.map(({ kind, count, names }) => [kind, count ?? null, names ?? null])];
const ask = (extra: Partial<ChatRequest> = {}) => answerChat(db, { message: "SECRET QUESTION", modelId: "claude", contextSnippets: [], recordStats: stats, ...extra });

it("writes down each request with what was in it, where it went and what came of it, but not the words", async () => {
  await ask({ history: [{ from: "user", text: "SECRET BEFORE" }], contextSnippets: ["SECRET NOTE", "SECRET FILE"], about: [{ kind: "files", names: ["plan.pdf"] }, { kind: "memory", names: ["Heron"] }] });
  const [entry] = entries();
  expect(entry).toMatchObject({ name: "claude", place: { at: "provider", name: "Claude Code" }, task: "quick_lookup", reason: "Chosen by you.", web: false, status: "ok", tokens: { input: 7, output: 3, source: "measured" }, hasText: false });
  expect(of(entry!)).toEqual(["chat", [["message", null, null], ["earlier", 1, null], ["files", null, ["plan.pdf"]], ["memory", null, ["Heron"]]]]);
  expect(entry!.characters).toBeGreaterThan(40);
  expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM sent_requests").all())).not.toContain("SECRET");
  expect(log.text(entry!.id)).toBeNull();
});

it("has one for every feature that asks a model", async () => {
  db.createRecord({ type: "note", title: "Heron plan", body: "The heron flies on Friday.", provenance: "user_direct" });
  await answerChatFromWeb(db, { message: "When does the heron fly?", modelId: "claude", contextSnippets: [], recordStats: stats });
  install("claude", '{"queries":["heron"]}'); await answerFromRecords(db, { question: "When does the heron fly?", modelId: "claude" });
  install("claude", '["안녕"]'); await translateCaptions(db, { lines: ["Hello"], to: "ko-KR", modelId: "claude" });
  await answerTurn(db, { lines: ["When does the heron fly?"], modelId: "claude", records: true, web: true });
  install("claude", '{"decisions":[],"todos":[],"points":[]}'); await summarizeMeeting(db, { title: "Weekly", lines: [{ speaker: "", text: "Hello" }], modelId: "claude" });
  expect(entries().map(of)).toEqual([
    ["web_search", [["message", null, null]]],
    ["chat", [["message", null, null], ["web", null, ["https://birds.example/heron"]]]],
    ["record_plan", [["message", null, null]]],
    ["record_answer", [["message", null, null], ["records", null, ["Heron plan"]]]],
    ["captions", [["said", 1, null]]],
    ["web_search", [["said", 1, null]]],
    ["meeting_answer", [["said", 1, null], ["records", null, ["Heron plan"]], ["web", null, ["https://birds.example/heron"]]]],
    ["meeting_summary", [["transcript", 1, ["Weekly"]]]],
  ]);
  expect(entries()[0]).toMatchObject({ web: true, searched: ["heron flight"] });
  expect(readFileSync(join(dir, "ran"), "utf8").trim().split("\n")).toHaveLength(8);
});

it("is the only way to a model", () => {
  const sources = readdirSync(join(import.meta.dirname, ".."), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
  const calls = sources.filter((file) => /\baskModel\(/.test(readFileSync(join(import.meta.dirname, "..", file), "utf8"))).map((file) => file.replaceAll("\\", "/"));
  expect(calls.sort()).toEqual(["models/providers.ts", "models/routing.ts"]);
  // The same for a model with a key of the user: `ApiKeys.ask` is the one that calls `askApi`, and only routing.ts calls that.
  const having = (pattern: RegExp) => sources.filter((file) => pattern.test(readFileSync(join(import.meta.dirname, "..", file), "utf8"))).map((file) => file.replaceAll("\\", "/")).sort();
  expect(having(/\baskApi\(/)).toEqual(["models/apiKeys.ts", "models/apiProviders.ts"]);
  expect(having(/new ApiKeys\([^)]*\)\.ask\(/)).toEqual(["models/routing.ts"]);
});

it("has it before the answer is there, and also what failed, was stopped or never came back", async () => {
  const seen = join(dir, "seen");
  install("claude", "Fine", `const { DatabaseSync } = require("node:sqlite"); fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify(new DatabaseSync(${JSON.stringify(db.dbPath)}).prepare("SELECT status FROM sent_requests").all()));`);
  await ask(); expect(JSON.parse(readFileSync(seen, "utf8"))).toEqual([{ status: "running" }]);
  install("claude", "", "console.error('Broken'); process.exit(1);"); await expect(ask()).rejects.toThrow("Broken");
  install("claude", "", "setTimeout(() => {}, 60_000); return;");
  const gone = new AbortController(), waits = answerChat(db, { message: "a", modelId: "claude", contextSnippets: [], recordStats: stats }, { signal: gone.signal });
  await vi.waitFor(() => expect(entries()).toHaveLength(3)); gone.abort(); await expect(waits).rejects.toThrow("stopped");
  expect(entries().map(({ status }) => status)).toEqual(["ok", "error", "stopped"]);
  // Nothing went anywhere, so there is nothing to tell.
  removeProgram(join(dir, "claude" + ending)); await expect(ask()).rejects.toThrow("not found"); await ask({ modelId: "solum-local" });
  expect(entries()).toHaveLength(3);
});

it("says that nothing was sent only when that is certain", async () => {
  updateSettings(db, { privacy: { keepSentText: true } });
  unstartable(join(dir, "codex"));
  await expect(ask({ modelId: "codex" })).rejects.toThrow("could not start");
  // Nobody listens at this port any more. The second time, somebody takes the request and hangs up.
  const taken = createServer(); await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(taken.address() as { port: number }).port}`); await new Promise((resolve) => taken.close(resolve));
  await expect(ask({ modelId: "ollama/small" })).rejects.toThrow("not running");
  vi.stubGlobal("fetch", async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } }); });
  await expect(ask({ modelId: "ollama/small" })).rejects.toThrow("not running");
  expect(entries().map(({ name, status }) => [name, status])).toEqual([["codex", "unsent"], ["ollama/small", "unsent"], ["ollama/small", "error"]]);
  expect(entries().map(({ outcome }) => outcome)).toEqual(["not_sent", "not_sent", "not_known"]);
  expect(log.list({ left: true }).entries.map(({ status }) => status)).toEqual(["error"]);
});

it("sends nothing that it cannot write down", async () => {
  db.sqlite.exec("CREATE TRIGGER full BEFORE INSERT ON sent_requests BEGIN SELECT RAISE(FAIL, 'disk is full'); END");
  await expect(ask()).rejects.toThrow("disk is full");
  expect(existsSync(join(dir, "ran"))).toBe(false);
});

it("has every try of a choice of Solum", async () => {
  install("claude", "", "console.error('Broken'); process.exit(1);");
  writeFileSync(join(dir, "codex"), `#!${process.execPath}\nif (process.argv[2] === "login") process.exit(0);\nconsole.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "Yes" } })); console.log(JSON.stringify({ type: "turn.completed" }));`); runnable(join(dir, "codex"));
  updateSettings(db, { models: { providerPriority: ["claude", "codex"] } });
  await ask({ modelId: "auto" });
  expect(entries().map(({ name, status, place }) => [name, status, place])).toEqual([["claude", "error", { at: "provider", name: "Claude Code" }], ["codex", "ok", { at: "provider", name: "Codex" }]]);
});

it("says whether a model of Ollama runs on this computer", async () => {
  const tags = vi.fn(async () => ({ models: [{ name: "small" }, { name: "big", remote_host: "https://ollama.example" }] }) as object);
  vi.stubGlobal("fetch", async (url: URL) => new Response(JSON.stringify(url.pathname === "/api/tags" ? await tags() : { message: { content: "Hi" } })));
  for (const modelId of ["ollama/small", "ollama/big", "ollama/unheard"]) await ask({ modelId });
  tags.mockRejectedValue(new Error("down")); await ask({ modelId: "ollama/small" });
  vi.stubEnv("OLLAMA_HOST", "http://studio.local:11434"); await ask({ modelId: "ollama/small" });
  expect(entries().map(({ place }) => place)).toEqual([{ at: "here" }, { at: "provider", name: "Ollama" }, { at: "unknown" }, { at: "unknown" }, { at: "host", name: "studio.local" }]);
  // What stayed here is in the log, and left out of what has left.
  expect(log.list({ left: true }).entries).toHaveLength(4);
});

it("keeps the exact words only while the user wants that, and forgets by age", async () => {
  await ask(); updateSettings(db, { privacy: { keepSentText: true } }); await ask();
  const [before, after] = entries();
  expect([before!.hasText, log.text(before!.id), after!.hasText]).toEqual([false, null, true]);
  expect(log.text(after!.id)).toEqual({ system: expect.stringContaining("Solum"), prompt: "SECRET QUESTION" });
  expect(log.export("json")).toContain("SECRET QUESTION");
  updateSettings(db, { privacy: { keepSentText: false } }); log.tidy();
  expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM sent_requests").all())).not.toContain("SECRET");

  const later = (days: number) => new SentLog(db, () => new Date(Date.now() + days * 86_400_000));
  expect(later(29).list().entries).toHaveLength(2);
  updateSettings(db, { privacy: { sentRetentionDays: 0 } }); expect(later(4000).list().entries).toHaveLength(2);
  updateSettings(db, { privacy: { sentRetentionDays: 7 } }); expect(later(8).list().entries).toEqual([]);
});

it("finds, pages, exports and forgets them", () => {
  let now = 0;
  const at = new SentLog(db, () => new Date(Date.UTC(2026, 11, 29, 0, now++)));
  updateSettings(db, { privacy: { sentRetentionDays: 0 } });
  for (const [usedFor, name] of [["chat", "claude"], ["tool", "Mail: find"], ["chat", "codex"], ["chat", "claude"]] as const) {
    at.end(at.begin({ usedFor, name, place: name.includes(":") ? { at: "program", name: "npx" } : { at: "provider", name }, parts: [{ kind: "memory", names: ["=cmd()", 'a "b"'] }, { kind: "files", names: [] }], text: { input: { q: 1 } } }), "ok");
  }
  const names = ({ entries }: { entries: SentEntry[] }) => entries.map(({ name }) => name);
  expect([names(at.list({ usedFor: "chat" })), names(at.list({ name: "claude" })), names(at.list({ since: "2026-12-29T00:01:00.000Z", until: "2026-12-29T00:03:00.000Z" }))]).toEqual([["claude", "codex", "claude"], ["claude", "claude"], ["codex", "Mail: find"]]);
  const first = at.list({}, { limit: 3 }), second = at.list({}, { limit: 3, before: first.next });
  expect([names(first), names(second), second.next, first.names]).toEqual([["claude", "codex", "Mail: find"], ["claude"], undefined, ["Mail: find", "claude", "codex"]]);

  expect((JSON.parse(at.export("json")) as object[])[1]).toEqual({ id: expect.any(String), at: "2026-12-29T00:01:00.000Z", usedFor: "tool", name: "Mail: find", place: { at: "program", name: "npx" }, parts: [{ kind: "memory", names: ["=cmd()", 'a "b"'] }], characters: 7, web: false, status: "ok", outcome: "sent" });
  expect((JSON.parse(at.export("json", { usedFor: "chat", name: "codex" })) as object[])).toHaveLength(1);
  const [head, , tool] = at.export("csv").split("\r\n");
  expect(head).toMatch(/^\ufeffat,used_for,name,place/);
  expect(tool).toBe('2026-12-29T00:01:00.000Z,tool,Mail: find,program: npx,,,ok,sent,7,,,,no,,"memory: =cmd(); a ""b""",,,');
  db.sqlite.exec("UPDATE sent_requests SET name = '=1+1'"); expect(at.export("csv")).toContain(",'=1+1,");
  expect([at.clear(), at.list().entries, at.clear()]).toEqual([4, [], 0]);
});

it("keeps a summary-only entry with the characters it was given and no exact text at all", () => {
  updateSettings(db, { privacy: { keepSentText: true } });
  const only = new SentLog(db, () => new Date(Date.UTC(2026, 11, 30, 5, 0, 0)));
  const id = only.begin({
    usedFor: "annotation", name: "claude", place: { at: "here" }, parts: [{ kind: "crop", includesImage: true, regionAreaRatio: 0.125, destination: "local" }],
    characters: 4321,
  });
  only.end(id, "ok");
  expect(only.list().entries).toEqual([expect.objectContaining({
    id, at: "2026-12-30T05:00:00.000Z", usedFor: "annotation", name: "claude", place: { at: "here" }, characters: 4321, web: false, status: "ok", hasText: false,
    parts: [{ kind: "crop", includesImage: true, regionAreaRatio: 0.125, destination: "local" }],
  })]);
  expect(only.text(id)).toBeNull();
  expect(db.sqlite.prepare("SELECT text FROM sent_requests WHERE id = ?").get(id)).toEqual({ text: null });
  expect(() => only.begin({ usedFor: "annotation", name: "claude", place: { at: "here" }, parts: [], characters: -1 })).toThrow(TypeError);
  expect(() => only.begin({ usedFor: "annotation", name: "claude", place: { at: "here" }, parts: [], characters: 1.5 })).toThrow(/non-negative whole number/);
  // Without the explicit count, the length of what is sent is still the count.
  const counted = only.begin({ usedFor: "tool", name: "Mail: find", place: { at: "program", name: "npx" }, parts: [{ kind: "input" }], text: { input: "abcd" } });
  expect(only.list().entries[0]).toMatchObject({ id: counted, characters: 4, hasText: true });
  expect(only.list().entries).toHaveLength(2);
});

it("has the thinking level and what the user has said yes to, for each kind of request", async () => {
  // As it was made before these two columns.
  db.sqlite.exec("DROP TABLE sent_requests; CREATE TABLE sent_requests (id TEXT PRIMARY KEY, at TEXT NOT NULL, used_for TEXT NOT NULL, name TEXT NOT NULL, place TEXT NOT NULL, task TEXT, reason TEXT, parts TEXT NOT NULL, characters INTEGER NOT NULL, web INTEGER NOT NULL, searched TEXT, status TEXT NOT NULL, usage_id TEXT, text TEXT)");
  db.sqlite.prepare("INSERT INTO sent_requests (id, at, used_for, name, place, parts, characters, web, status) VALUES ('old', ?, 'chat', 'claude', '{\"at\":\"provider\",\"name\":\"Claude\"}', '[]', 1, 0, 'ok')").run(new Date().toISOString());
  const now = new SentLog(db), newest = () => now.list().entries[0]!, ask = (more: Partial<ChatRequest>) => answerChat(db, { modelId: "claude", message: "Hello", contextSnippets: [], recordStats: stats, ...more });
  expect(newest()).not.toHaveProperty("allowed"); expect(newest()).not.toHaveProperty("effort");
  await ask({ effort: "high" });
  expect(newest()).toMatchObject({ effort: "high", allowed: [{ yes: "model" }] });
  updateSettings(db, { models: { providerPriority: ["claude"] } });
  await ask({ modelId: "auto" });
  expect(newest()).toMatchObject({ name: "claude", allowed: [{ yes: "list" }] });
  expect(now.export("csv").split("\r\n")[0]).toMatch(/,text,effort,allowed$/);
  // Incognito says nothing of it.
  now.begin({ usedFor: "chat", name: "claude", place: { at: "provider", name: "Claude" }, parts: [], effort: "high", allowed: [{ yes: "model" }], incognito: true });
  expect(newest()).toMatchObject({ usedFor: "incognito" }); expect(newest()).not.toHaveProperty("allowed"); expect(newest()).not.toHaveProperty("effort");
});
