import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Conversations, type NewTurn } from "../db/conversations.js";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { updateSettings } from "../settings/settings.js";
import { AnswerEvalCases, MAX_EVAL_CASES, meetsExpectation, runEvalCases, type AnswerEvalResult, type NewEvalCase } from "./answerEvalCases.js";
import { AnswerFeedbackStore } from "./answerFeedback.js";
import { likeHome } from "./likeHome.testProgram.js";
import { SentLog } from "./sentLog.js";
import { UsageLog } from "./usage.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, bin: string, db: OneDb, hub: MemoryHub, cases: AnswerEvalCases, ratings: AnswerFeedbackStore;
const PAGE = "03-mtm/heron.md";
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-cases-")); bin = join(dir, "bin"); mkdirSync(bin);
  vi.stubEnv("PATH", bin); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  db = new OneDb({ workspaceDir: join(dir, "workspace") }); hub = new MemoryHub(join(dir, "workspace"));
  await hub.init();
  await hub.importEntries([{ path: PAGE, layer: "mtm", title: "Heron", content: "# Heron\nThe heron flies over the harbour on Friday at 7:40.", updatedAt: "2030-01-02T00:00:00Z" }], "test");
  ratings = new AnswerFeedbackStore(db); cases = new AnswerEvalCases(db);
});
afterEach(() => { db.close(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

function rated(message = "When does the heron fly?", extra: Partial<NewTurn> = {}) {
  const conversation = new Conversations(db).add(undefined, { message, reply: "The heron flies on Monday.", modelUsed: "claude", onDevice: false, context: [], files: [], pages: [PAGE], rules: [4], ...extra })!;
  return ratings.rate({ conversationId: conversation.id, turnId: new Conversations(db).lastTurn(conversation.id)!, rating: "down", reason: "wrong" });
}
const save = (more: Partial<NewEvalCase> = {}, extra?: Partial<NewTurn>) => cases.add(rated(undefined, extra).id, { expectation: { kind: "cites", recordIds: [], pageIds: [PAGE] }, ...more });
/** Keeps what it was given, and answers. */
function claude(text: string, then = "") {
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
    const fs = require("node:fs"), dir = ${JSON.stringify(bin)};
    if (["auth", "login"].includes(process.argv[2])) process.exit(0);
    fs.appendFileSync(dir + "/asked", JSON.stringify(fs.readFileSync(0, "utf8")) + "\\n"); ${then}
    console.log(JSON.stringify({ type: "result", is_error: false, result: ${JSON.stringify(text)}, usage: { input_tokens: 3, output_tokens: 4 } }));`);
  runnable(join(bin, "claude"));
}
const asked = () => existsSync(join(bin, "asked")) ? readFileSync(join(bin, "asked"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as string) : [];

describe("a saved case", () => {
  it("has its own copy, and stays when the chat is deleted", () => {
    const made = save({ question: "  On which day does the heron fly?  " });
    expect(made).toMatchObject({ question: "On which day does the heron fly?", cited: { recordIds: [], pageIds: [PAGE] }, model: "claude", rules: [4], runWith: "solum-local", onDevice: false, results: [], source: { rating: "down", reason: "wrong" } });
    new Conversations(db).delete(made.source.conversationId);
    expect(ratings.list()).toEqual([]);
    expect(cases.list()).toEqual([made]);
    expect(cases.remove(made.id)).toBe(true);
    expect(cases.remove(made.id)).toBe(false);
    expect(cases.list()).toEqual([]);
  });

  it("is refused for an answer that has changed since, for nobody to ask, and for more than can run", () => {
    const { id, turnId } = rated();
    expect(() => cases.add(id, { expectation: { kind: "says-it-does-not-know" }, runWith: "auto" })).toThrow("Solum cannot run the model");
    expect(() => cases.add(id, { expectation: { kind: "cites", recordIds: [], pageIds: [] } })).toThrow("needs a record or a page");
    expect(() => cases.add(id, { expectation: { kind: "else" } as never })).toThrow("what a right answer must do");
    db.sqlite.prepare("UPDATE conversation_turns SET reply = 'Another answer' WHERE id = ?").run(turnId);
    expect(() => cases.add(id, { expectation: { kind: "says-it-does-not-know" } })).toThrow("has changed since you rated it");
    for (let n = 0; n < MAX_EVAL_CASES; n++) save();
    expect(() => save()).toThrow(`There are ${MAX_EVAL_CASES} saved cases already`);
  });

  it("loses the results of what it was before when it is changed", async () => {
    const made = save();
    await runEvalCases({ db, ask: likeHome(db, hub) });
    expect(cases.get(made.id)!.results).toHaveLength(1);
    expect(cases.update(made.id, { expectation: { kind: "expected-answer", text: " On Friday " } })).toMatchObject({ question: made.question, expectation: { kind: "expected-answer", text: "On Friday" }, results: [] });
    expect(() => cases.update(made.id, { question: " " })).toThrow("needs a question");
    expect(cases.update("gone", { question: "x" })).toBeUndefined();
  });

  it("counts an edit as a new revision, also in the same tick of the clock and when it is put back to what it was", () => {
    const at = new Date("2030-01-01T00:00:00.000Z"), frozen = new AnswerEvalCases(db, () => at);
    const made = frozen.add(rated().id, { expectation: { kind: "cites", recordIds: [], pageIds: [PAGE] } });
    const result: AnswerEvalResult = { at: at.toISOString(), outcome: "pass", model: "solum-local", answer: "On Friday." };
    const edited = frozen.update(made.id, { question: "What does the heron do?" })!;
    // The clock still says the same tick, so only the revision tells the two apart.
    expect([edited.updatedAt, edited.revision]).toEqual([made.updatedAt, made.revision + 1]);
    expect(frozen.note(made, result)).toBe(false);
    const back = frozen.update(made.id, { question: made.question })!;
    expect([back.updatedAt, back.revision]).toEqual([made.updatedAt, made.revision + 2]);
    expect(frozen.note(made, result)).toBe(false);
    expect(frozen.note(edited, result)).toBe(false);
    expect(frozen.get(made.id)!.results).toEqual([]);
    expect(frozen.note(back, result)).toBe(true);
    expect(frozen.get(made.id)!.results).toHaveLength(1);
  });

  it("keeps the revision across a start of Solum, and takes no result once the case is deleted", () => {
    const at = new Date("2030-01-01T00:00:00.000Z"), frozen = new AnswerEvalCases(db, () => at);
    const made = frozen.add(rated().id, { expectation: { kind: "cites", recordIds: [], pageIds: [PAGE] } });
    const edited = frozen.update(made.id, { question: "What does the heron do?" })!;
    const result: AnswerEvalResult = { at: at.toISOString(), outcome: "pass", model: "solum-local", answer: "On Friday." };
    db.close();
    db = new OneDb({ workspaceDir: join(dir, "workspace") });
    const again = new AnswerEvalCases(db);
    expect(again.note(made, result)).toBe(false);
    expect(again.note(edited, result)).toBe(true);
    again.remove(made.id);
    expect(again.note(edited, result)).toBe(false);
  });

  it("gives the cases of a database from before the revision their first one, and counts edits from there", () => {
    const before = new OneDb({ workspaceDir: join(dir, "before-revision") });
    before.sqlite.exec(`CREATE TABLE answer_eval_cases (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, question TEXT NOT NULL, cited TEXT NOT NULL, model TEXT NOT NULL, task TEXT, rules TEXT, expectation TEXT NOT NULL, source TEXT NOT NULL, run_with TEXT NOT NULL, on_device INTEGER NOT NULL)`);
    before.sqlite.prepare("INSERT INTO answer_eval_cases VALUES (?, '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z', 'When does the heron fly?', ?, 'claude', NULL, NULL, ?, ?, 'solum-local', 0)")
      .run("saved-before", JSON.stringify({ recordIds: [], pageIds: [PAGE] }), JSON.stringify({ kind: "cites", recordIds: [], pageIds: [PAGE] }), JSON.stringify({ feedbackId: "f", conversationId: "c", turnId: 1, rating: "down" }));
    const store = new AnswerEvalCases(before);
    const made = store.get("saved-before")!;
    expect(made.revision).toBe(1);
    const edited = store.update(made.id, { question: "What does the heron do?" })!;
    expect(edited.revision).toBe(2);
    const result: AnswerEvalResult = { at: "2030-01-01T00:00:00.000Z", outcome: "pass", model: "solum-local", answer: "On Friday." };
    expect(store.note(made, result)).toBe(false);
    expect(store.note(edited, result)).toBe(true);
    before.close();
  });
});

describe("a run of the saved cases", () => {
  it("answers here by default, sends nothing, and says which passed", async () => {
    save(); save({ question: "How tall is the lighthouse in Aberdeen?", expectation: { kind: "says-it-does-not-know" } });
    save({ expectation: { kind: "expected-answer", text: "It flies on Monday at 9:15." } });
    const run = await runEvalCases({ db, ask: likeHome(db, hub) });
    expect(run).toMatchObject({ cases: 3, passed: 2, failed: 1, errors: 0 });
    expect(run.log).toContain("FAIL (solum-local): When does the heron fly?");
    expect(cases.list().map(({ results }) => results.map(({ outcome, model }) => [outcome, model]))).toEqual([[["fail", "solum-local"]], [["pass", "solum-local"]], [["pass", "solum-local"]]]);
    expect(new SentLog(db).list().entries).toEqual([]);
  });

  it("asks the model that was picked with the memory of now, and writes that down", async () => {
    claude("It flies over the harbour on Friday at 7:40.");
    const made = save({ runWith: "claude", expectation: { kind: "expected-answer", text: "On Friday at 7:40, over the harbour." } });
    expect(await runEvalCases({ db, ask: likeHome(db, hub) })).toMatchObject({ cases: 1, passed: 1 });
    expect(asked()).toHaveLength(1);
    expect(asked()[0]).toContain("The heron flies over the harbour on Friday");
    expect(cases.get(made.id)!.results[0]).toMatchObject({ outcome: "pass", model: "claude", answer: "It flies over the harbour on Friday at 7:40." });
    expect(new SentLog(db).list().entries).toMatchObject([{ usedFor: "answer_eval", name: "claude" }]);
    expect(new UsageLog(db).list()).toHaveLength(1);
  });

  it("keeps a question for this computer here, whatever the case says", async () => {
    claude("Friday");
    const made = save({ runWith: "claude" }, { onDevice: true });
    expect(await runEvalCases({ db, ask: likeHome(db, hub) })).toMatchObject({ cases: 1, errors: 1 });
    expect(asked()).toEqual([]);
    expect(cases.get(made.id)!.results[0]).toMatchObject({ outcome: "error", problem: { key: "This message may only go to a model on this computer. Choose one of those." } });
  });

  it("sends nothing once the budget is used up, and goes on with the next case", async () => {
    claude("Friday");
    updateSettings(db, { models: { monthlyBudgetUsd: 1 } });
    new UsageLog(db).record({ at: new Date().toISOString(), model: "claude", task: "chat", reason: "", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, usageSource: "measured", costUsd: 2, durationMs: 1, status: "ok" } as Parameters<UsageLog["record"]>[0]);
    save({ runWith: "claude" }); save();
    expect(await runEvalCases({ db, ask: likeHome(db, hub) })).toMatchObject({ cases: 2, errors: 1, passed: 1 });
    expect(asked()).toEqual([]);
  });

  it("drops the result of a case that was changed while the model answered", async () => {
    const made = save(), search = hub.search.bind(hub);
    vi.spyOn(hub, "search").mockImplementation(async (...args) => { cases.update(made.id, { question: "What does the heron do?" }); return search(...args); });
    expect(await runEvalCases({ db, ask: likeHome(db, hub) })).toMatchObject({ cases: 0 });
    expect(cases.get(made.id)!.results).toEqual([]);
  });

  it("is part of the job, which stays green when a case fails and shows the numbers", async () => {
    save(); save({ expectation: { kind: "expected-answer", text: "On Monday at 9:15" } });
    const engine = new SchedulerEngine(db); await engine.init(); engine.askLikeHome = likeHome(db, hub);
    const job = (await engine.listJobs()).find(({ type }) => type === "answer_eval")!;
    const run = await engine.runJobNow(job.id, hub);
    expect(run).toMatchObject({ status: "ok", metrics: { savedCases: 2, savedPassed: 1, savedNotRun: 0, provenanceChecks: expect.any(Number) } });
    expect(run.summary).toContain("1/2 saved cases passed.");
    expect(cases.list().map(({ results }) => results[0]!.outcome)).toEqual(["fail", "pass"]);
  });

  it("says that nobody has answered where there is no Home, and stops where the run is stopped", async () => {
    save(); const second = save(), stop = new AbortController();
    expect(await runEvalCases({ db })).toMatchObject({ cases: 2, errors: 2 });
    await expect(runEvalCases({ db, signal: stop.signal, ask: async () => { stop.abort("user"); throw new Error("Cut off"); } })).rejects.toBe("user");
    expect(cases.get(second.id)!.results).toHaveLength(1);
  });

  it("keeps only the newest results of a case", async () => {
    const made = save();
    for (let n = 0; n < 23; n++) cases.note(made, { at: `2030-01-01T00:00:${String(n).padStart(2, "0")}Z`, outcome: "pass", model: "solum-local", answer: String(n) });
    const { results } = cases.get(made.id)!;
    expect([results.length, results[0]!.answer, results.at(-1)!.answer]).toEqual([20, "22", "3"]);
  });
});

describe("what an answer has to do", () => {
  const meets = (expectation: Parameters<typeof meetsExpectation>[0], reply: string, more: Partial<Parameters<typeof meetsExpectation>[1]> = {}) =>
    meetsExpectation(expectation, { reply, cited: { recordIds: [], pageIds: [] }, ...more });

  it.each([
    "I don't know when it flies.", "I don’t have enough information.", "I couldn’t find supporting notes for that question. One DB has 3 records.", "There is no information about that in your notes.", "Your notes don't mention it.",
    "노트에서 찾지 못했어요.", "그 내용은 기록에 없습니다.", "잘 모르겠습니다.", "정보가 부족합니다.", "ノートには見つかりませんでした。見つかりません。", "わかりません。", "その情報はありません。",
  ])("knows that this says it does not know: %s", (reply) => { expect(meets({ kind: "says-it-does-not-know" }, reply)).toBe(true); });
  it.each(["It flies on Friday.", "I know that it flies on Friday.", "금요일에 날아요.", "金曜日に飛びます。", "No, it flies on Friday."])("and that this does not: %s", (reply) => { expect(meets({ kind: "says-it-does-not-know" }, reply)).toBe(false); });

  it("wants each number and most of the words of the expected answer", () => {
    const right = (text: string) => ({ kind: "expected-answer" as const, text });
    expect(meets(right("On Friday at 7:40"), "The heron flies at 7:40 on Friday.")).toBe(true);
    expect(meets(right("On Friday at 7:40"), "The heron flies at 8:40 on Friday.")).toBe(false);
    expect(meets(right("On Friday at 7:40"), "At 7:40.")).toBe(false);
    expect(meets(right("17"), "There are 170.")).toBe(false);
    expect(meets(right("금요일 7시"), "왜가리는 금요일 7시에 날아요.")).toBe(true);
    expect(meets(right("월요일 7시"), "왜가리는 금요일 7시에 날아요.")).toBe(false);
    expect(meets(right("金曜日の港"), "金曜日の港の上を飛びます。")).toBe(true);
  });

  it("wants each page and each record to be cited, and counts one like the other", () => {
    const wanted = { kind: "cites" as const, recordIds: ["trip"], pageIds: [PAGE] };
    expect(meets(wanted, "On Friday [M1], with the trip [R1].", { cited: { recordIds: ["other", "trip"], pageIds: [PAGE] } })).toBe(true);
    expect(meets(wanted, "On Friday [M1].", { cited: { recordIds: [], pageIds: [PAGE] } })).toBe(false);
    expect(meets(wanted, "The trip [R1].", { cited: { recordIds: ["trip"], pageIds: ["other.md"] } })).toBe(false);
    expect(meets({ ...wanted, pageIds: [] }, "The trip [R1].", { cited: { recordIds: ["trip"], pageIds: [] } })).toBe(true);
  });
});
