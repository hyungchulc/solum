import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChannelRuntime } from "../adapters/channelRuntime.js";
import type { ChannelConnector, ChannelMessage } from "../adapters/channels.js";
import { createBackup } from "../backup/backup.js";
import { applyRestore, prepareRestore } from "../backup/restore.js";
import { OneDb } from "../db/oneDb.js";
import { RecordSearch } from "../db/recordSearch.js";
import { Recordings } from "../meetings/recordings.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { VectorIndex } from "../memory/vectors.js";
import { SentLog } from "../models/sentLog.js";
import { UsageLog } from "../models/usage.js";
import { NativeCaptureWriter, SECURE_SKIPS_KEY, type NativeCaptureContext } from "../reprise/nativeCaptureWriter.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { resetSettings, updateSettings } from "../settings/settings.js";
import { AnswerEvalCases, runEvalCases } from "../models/answerEvalCases.js";
import { answerChat } from "../models/routing.js";
import { forgets } from "../models/providers.js";
import { AnswerFeedbackStore } from "../models/answerFeedback.js";
import { Conversations, messageFor } from "../db/conversations.js";
import { MeetingCompletion } from "../meetings/meetingCompletion.js";
import { prepareHomeContinuity } from "../models/homeContinuity.js";
import { INCOGNITO_FILE_BYTES, IncognitoChats } from "./chats.js";
import { beginIncognito, endIncognito, IncognitoError, incognitoSession, isIncognito } from "./session.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, workspace: string, db: OneDb;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-incognito-core-")); workspace = join(dir, "workspace");
  db = new OneDb({ workspaceDir: workspace });
});
afterEach(() => { vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

it("is on for every program on the workspace, survives a restart and a reset, and is on when its row is damaged", () => {
  const { id, since } = beginIncognito(db, true, new Date("2030-01-01T00:00:00Z"));
  const other = new OneDb({ workspaceDir: workspace });
  expect(incognitoSession(other)).toEqual({ id, since: "2030-01-01T00:00:00.000Z", reads: true });
  // Only the choice changes. It is the same session.
  expect(beginIncognito(other, false)).toEqual({ id, since, reads: false });
  other.close(); db.close();
  db = new OneDb({ workspaceDir: workspace });
  resetSettings(db);
  expect(incognitoSession(db)).toEqual({ id, since, reads: false });
  db.sqlite.exec("UPDATE settings SET value = 'null' WHERE key = 'incognito.session'");
  expect([isIncognito(db), incognitoSession(db)?.reads]).toEqual([true, false]);
  endIncognito(db);
  expect(incognitoSession(db)).toBeNull();
});

it("is about now after a restore, whatever it was when the backup was made", async () => {
  const folder = join(dir, "backups"), restart = async () => { db.close(); await applyRestore(workspace); db = new OneDb({ workspaceDir: workspace }); };
  mkdirSync(folder);
  new SchedulerEngine(db);
  await new SchedulerEngine(db).init();
  const open = await createBackup(db, folder);
  const session = beginIncognito(db, false), secret = await createBackup(db, folder);
  await prepareRestore(db, folder, open.name);
  await restart();
  expect(incognitoSession(db)).toEqual(session);
  endIncognito(db);
  await prepareRestore(db, folder, secret.name);
  await restart();
  expect(incognitoSession(db)).toBeNull();
});

const window: NativeCaptureContext = {
  activeApp: { name: "Editor", bundleId: "org.example.editor" }, windowTitle: "Draft", windowIdentity: "w1", displayId: 1, visibleApps: [{ name: "Editor", bundleId: "org.example.editor" }],
  visibleNotificationApps: [], visibleWindowTitles: ["Draft"], hasCompleteSourceInventory: true, secureFieldActive: false,
};

it("takes no capture, not even one that began before it or that is finished after it", () => {
  updateSettings(db, { connections: { repriseCaptureEnabled: true } });
  const writer = new NativeCaptureWriter(db, () => true), commit = (ticket: string) => writer.commit(ticket, { context: window, text: "words", capturedAt: new Date().toISOString() });
  writer.arm();
  const during = writer.begin(window)!;
  beginIncognito(db, true);
  expect(commit(during)).toBeNull();
  expect(writer.begin(window)).toBeNull();
  // Not even the number of skipped password fields goes up.
  expect(writer.begin({ ...window, secureFieldActive: true })).toBeNull();
  expect(db.getSetting(SECURE_SKIPS_KEY)).toBeNull();
  endIncognito(db);
  const across = writer.begin(window)!;
  expect(across).toEqual(expect.any(String));
  beginIncognito(db, true); endIncognito(db);
  expect(commit(across)).toBeNull();
  expect(commit(writer.begin(window)!)).toMatchObject({ type: "capture" });
  expect(db.countRecords({ type: "capture" })).toBe(1);
});

it("records no sound, and what was recorded before can still be ended", () => {
  const recordings = new Recordings(db), { lease, record } = recordings.start("Standup");
  recordings.add(lease, 0, Buffer.alloc(32_000, 1));
  beginIncognito(db, true);
  expect(() => recordings.add(lease, 32_000, Buffer.alloc(32_000, 1))).toThrow(IncognitoError);
  expect(() => recordings.start("Another")).toThrow(IncognitoError);
  expect(recordings.end(record.id)!.attachments).toMatchObject([{ sizeBytes: 32_044 }]);
});

it("begins no job, ends one in the middle, and catches up once afterwards", async () => {
  const bin = join(dir, "bin"), hub = new MemoryHub(workspace), engine = new SchedulerEngine(db), NIGHTLY = "nightly_maintenance";
  mkdirSync(bin); vi.stubEnv("PATH", bin); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  writeFileSync(join(bin, "claude"), `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(join(bin, "asked"))}, ""); setInterval(() => {}, 1000);`);
  runnable(join(bin, "claude"));
  await hub.init(); await engine.init();
  const prompt = { kind: "prompt", enabled: true, onFailure: "continue", prompt: { name: "Mine", prompt: "One kind sentence.", modelId: "claude", onDevice: false } };
  engine.savePipeline(NIGHTLY, engine.pipeline(NIGHTLY)!.version, [prompt, prompt, prompt]);
  const running = engine.runJobNow(NIGHTLY, hub);
  await vi.waitFor(() => { if (!existsSync(join(bin, "asked"))) throw new Error("not yet"); }, { timeout: 5000 });
  beginIncognito(db, true);
  expect(engine.rest()).toBe(1);
  const run = await running;
  expect(run).toMatchObject({ status: "stopped", summary: "Solum went incognito in the middle of this run.\nFinished steps: 0 of 3." });
  expect(engine.runDetail(NIGHTLY, run.id)!.steps.map(({ state }) => state)).toEqual(["stopped", "stopped", "not_run"]);
  const later = new Date(Date.now() + 2 * 86_400_000);
  expect(await engine.runDue(hub, later)).toEqual([]);
  await expect(engine.runJobNow("brief", hub)).rejects.toThrow(IncognitoError);
  endIncognito(db);
  engine.savePipeline(NIGHTLY, engine.pipeline(NIGHTLY)!.version, []);
  expect((await engine.runDue(hub, later)).map(({ jobId }) => jobId).sort()).toEqual(["answer_eval", "brief", NIGHTLY, "retrieval_eval"]);
  expect(await engine.runDue(hub, later)).toEqual([]);
});

it("answers no message in a connected chat, not even one that is being answered, and all of them afterwards", async () => {
  const rows: ChannelMessage[] = [], sent: string[] = [];
  let looked = 0, during = () => {};
  const connector: ChannelConnector = {
    url: "", echoes: false, chats: async () => [{ id: "chat", name: "Me", people: ["me"] }], people: async () => ["me"], start: async () => String(rows.length),
    receive: async (_chat, cursor) => { looked++; return { messages: rows.slice(Number(cursor)), cursor: String(rows.length) }; }, send: async (_chat, text) => { sent.push(text); },
  };
  const runtime = new ChannelRuntime(db, async ({ text }) => { during(); return { reply: `To ${text}` }; }, { imessage: () => connector }), check = () => runtime.run(new AbortController().signal);
  await runtime.connect("imessage", { url: "", password: "x" }, "chat", ["me"]);
  for (const text of ["one", "two"]) rows.push({ id: text, sender: "me", text, sentAt: Date.now() + 1000 });
  during = () => { beginIncognito(db, true); };
  await check();
  await check();
  expect([looked, sent]).toEqual([1, []]);
  during = () => {};
  endIncognito(db);
  await check();
  expect(sent).toEqual(["To one\ntwo"]);
});

it("keeps neither a search nor a vector, and still finds by what is there", async () => {
  const hits = await new RecordSearch(db).search("x"), pages = [{ path: "a.md", title: "A", content: "heron" }, { path: "b.md", title: "B", content: "boat" }];
  const index = new VectorIndex(db, async (_model, texts) => texts.map((text) => (text.includes("heron") ? [1, 0] : [0, 1])), () => true, () => !isIncognito(db));
  await index.similar("llm-wiki", "m", "heron", pages.slice(0, 1));
  const stored = () => db.sqlite.prepare("SELECT page_hash FROM memory_vectors").all();
  const before = stored();
  beginIncognito(db, true);
  expect(new RecordSearch(db).save("secret", {}, hits)).toBeNull();
  // The page that changed keeps its old vector, and the new one gets none.
  expect([...(await index.similar("llm-wiki", "m", "heron", pages))!.keys()]).toEqual(["a.md"]);
  expect(await index.similar("llm-wiki", "m", "heron", pages.slice(1))).toBeNull();
  expect(stored()).toEqual(before);
});

it("notes only the minimum of a request that began incognito, also when the session has ended by then", () => {
  updateSettings(db, { privacy: { keepSentText: true } });
  const log = new SentLog(db), usage = new UsageLog(db);
  const entry = log.begin({ usedFor: "chat", name: "claude", place: { at: "provider", name: "Claude" }, task: "coding", reason: "secret", parts: [{ kind: "files", names: ["secret.txt"] }], web: true, text: { prompt: "secret" }, incognito: true });
  const { id } = usage.record({ at: new Date().toISOString(), model: "claude", task: "coding", reason: "secret", why: [{ key: "secret" as never }], mode: "auto", status: "error", error: "secret", rules: [1], inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, usageSource: "measured", durationMs: 1 }, true);
  log.more(entry, "secret.md", "secret words");
  log.end(entry, "ok", { usageId: id, searched: ["secret"] });
  expect(JSON.stringify([log.list().entries, log.export("csv"), usage.list()])).not.toMatch(/secret|coding/);
  expect(log.list({ usedFor: "incognito" }).entries).toMatchObject([{ name: "claude", parts: [], characters: 0, web: false, status: "ok", hasText: false, tokens: { input: 1, output: 1 } }]);
  expect(log.text(entry)).toBeNull();
});

it("holds chats and files only for as long as they are wanted", () => {
  let now = 0;
  const chats = new IncognitoChats(() => now), turn = { message: "First line\nmore", reply: "Yes", modelUsed: "claude", onDevice: false, context: [], files: [] as { id: string; name: string }[] };
  const file = chats.attach({ name: "a.txt", bytes: Buffer.from("a") })!, shared = chats.attach({ name: "b.txt", bytes: Buffer.from("b") })!;
  const one = chats.ask().answer({ ...turn, files: [file, shared] })!, two = chats.ask().answer({ ...turn, files: [shared], modelId: "claude" })!;
  expect([one.title, one.incognito, two.modelId]).toEqual(["First line", true, "claude"]);
  expect(chats.history(one.id, false)).toEqual([{ from: "user", text: messageFor(turn.message, [file, shared]) }, { from: "assistant", text: "Yes" }]);
  // A file that another chat has too stays for that one.
  expect(chats.discard(one.id)).toEqual({ chats: 1, turns: 1, files: 1, unanswered: 0 });
  expect([chats.file(file.id), chats.file(shared.id)?.meta.name]).toEqual([null, "b.txt"]);
  // One that nobody has sent goes after an hour. One in a chat does not.
  const left = chats.attach({ name: "c.txt", bytes: Buffer.from("c") })!;
  now = 2 * 3_600_000;
  expect(chats.attach({ name: "big", bytes: Buffer.alloc(INCOGNITO_FILE_BYTES) })).toBeNull();
  expect([chats.file(left.id), chats.file(shared.id)?.meta.name]).toEqual([null, "b.txt"]);
  const late = chats.ask(two.id), fresh = chats.ask(), period = chats.signal;
  expect(chats.discardAll()).toEqual({ chats: 1, turns: 1, files: 1, unanswered: 2 });
  expect([late.signal.aborted, fresh.signal.aborted, period.aborted, chats.signal.aborted]).toEqual([true, true, true, false]);
  expect([late.answer(turn), fresh.answer(turn), chats.list()]).toEqual([null, null, []]);
});

it("makes no rolling summary, no meeting completion and no Task proposal or receipt while it is on", async () => {
  const chats = new Conversations(db);
  const long = (seed: string) => seed.repeat(2500);
  const make = (name: string) => {
    const id = chats.touch(undefined, name, "claude", false)!;
    for (let i = 0; i < 4; i++) chats.add(id, { message: `${name} ${i}`, reply: long(`${name}${i} `), modelUsed: "claude", onDevice: false, context: [], files: [] });
    return id;
  };
  const prepared = make("before"), made = make("later");
  const summary = prepareHomeContinuity(db, prepared, false)!;
  expect(summary.compact).toBeDefined();
  const kept = summary.save("An earlier synopsis", "claude");
  expect(kept).toBeDefined();
  const later = prepareHomeContinuity(db, made, false)!;
  expect(later.compact).toBeDefined();
  const rows = () => db.sqlite.prepare("SELECT * FROM home_conversation_summaries ORDER BY conversation_id").all();
  const before = rows();

  beginIncognito(db, true);
  // The rolling summary: none is prepared, saved or removed.
  expect(prepareHomeContinuity(db, made, false)).toBeUndefined();
  expect(later.save("A synopsis that must not be kept", "claude")).toBeUndefined();
  expect(rows()).toEqual(before);
  // Meeting completion: nothing is claimed, renewed, completed, retried, cancelled or announced.
  const completion = new MeetingCompletion(db);
  expect([completion.status("r"), completion.cancel("r"), completion.retry("r"), completion.pendingSource("r"), completion.claimNotice("r"), completion.canRetry("r")]).toEqual([null, null, null, null, false, false]);
  expect(completion.renew({} as never)).toBe(false);
  await expect(completion.claim("r", "a".repeat(64), true)).resolves.toBeNull();
  expect(completion.complete({} as never, { version: 1, status: "transcribed", text: "secret" }, true)).toBeNull();
  endIncognito(db);
  const after = prepareHomeContinuity(db, made, false);
  expect(after?.compact).toBeDefined();
  expect(after?.save("A synopsis after the session", "claude")).toBeDefined();
});

it("takes no rating, save and run of an answer eval case while it is on", async () => {
  const feedback = new AnswerFeedbackStore(db), cases = new AnswerEvalCases(db), empty = { cases: 0, passed: 0, failed: 0, errors: 0, log: "" };
  beginIncognito(db, true);
  expect(() => feedback.rate({ conversationId: "c", turnId: 1, rating: "up" })).toThrow(IncognitoError);
  expect(() => feedback.remove("c", 1)).toThrow(IncognitoError);
  expect(() => cases.remove("any")).toThrow(IncognitoError);
  expect(cases.note({ id: "any", updatedAt: "x" } as never, { at: "", outcome: "pass", model: "m", answer: "a" })).toBe(false);
  expect(await runEvalCases({ db, ask: () => { throw new Error("asked"); } })).toEqual(empty);
  expect(db.sqlite.prepare("SELECT * FROM answer_eval_results").all()).toEqual([]);
  endIncognito(db);
});

it("goes by the program and not by the name of one of its models", () => {
  expect(["claude", "claude/opus", "codex", "codex/gpt-5/fast", "ollama/small", "ollama", "auto"].filter((id) => !forgets(id))).toEqual([]);
  expect(["agy", "agy/gemini-3-pro", "grok", "grok/grok-5", "opencode", "opencode/big-pickle", "opencode/new-one", "agy/a/b"].filter(forgets)).toEqual([]);
});

it("sends nothing to a program that keeps a history when the session begins while the request gets ready", async () => {
  vi.stubEnv("PATH", dir); vi.stubEnv("TMPDIR", dir); vi.stubEnv("TEMP", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  writeFileSync(join(dir, "opencode"), `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(join(dir, "started"))}, "");`); runnable(join(dir, "opencode"));
  const request = { message: "Hello", modelId: "opencode/deepseek-v4.1-flash-free", contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 } };
  await expect(answerChat(db, request, { check: () => { beginIncognito(db, true); } })).rejects.toThrow("so it gets nothing in incognito");
  expect([existsSync(join(dir, "started")), new SentLog(db).list().entries]).toEqual([false, []]);
});
