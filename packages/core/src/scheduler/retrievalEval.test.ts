import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { Conversations } from "../db/conversations.js";
import { OneDb } from "../db/oneDb.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { AnswerEvalCases } from "../models/answerEvalCases.js";
import { AnswerFeedbackStore } from "../models/answerFeedback.js";
import { SentLog } from "../models/sentLog.js";
import { UsageLog } from "../models/usage.js";
import { getSettings, updateSettings } from "../settings/settings.js";
import { RetrievalQuestions, textOfPage } from "./retrievalEval.js";
import { SchedulerEngine } from "./scheduler.js";

/** Pages of a small memory, each with a question in other words. */
const PAGES: Record<string, [content: string, question: string]> = {
  "03-mtm/heron.md": ["# Heron\nThe grey heron flies over the harbour on Friday at 7:40, and its nest is in the third oak.", "Which tree has the nest of that grey bird?"],
  "03-mtm/kiln.md": ["---\ntitle: Kiln settings\ntags: [clay, studio]\n---\n# Kiln\nGlaze loads are fired at cone 5 since May, because cone 6 cracked the bowls.", "How hot do we fire glaze loads now?"],
  "03-mtm/boat.md": ["# Boat\nThe blue boat needs a new rudder before the regatta, and the shipyard in Hamina has one.", "Where can I buy a rudder?"],
  "03-mtm/bread.md": ["# Bread\nThe sourdough starter wants rye flour every second morning, or it turns to vinegar.", "What does my sourdough eat?"],
  "03-mtm/piano.md": ["# Piano\nThe piano tuner Ilse comes in October and asks for ninety euros, paid in cash.", "How much does the tuner cost?"],
  "03-mtm/garden.md": ["# Garden\nTomatoes go outside after the ice saints, and beans one week later, next to the shed.", "When may the tomatoes go out?"],
  "03-mtm/trip.md": ["# Trip\nThe night train to Umeå leaves from platform nine, and the cabin has two beds.", "Which platform is the night train on?"],
  "03-mtm/roof.md": ["# Roof\nThe roofer found two broken slates above the kitchen, and wants to come back in spring.", "What did the roofer find above the kitchen?"],
};
let dir: string, bin: string, db: OneDb, hub: MemoryHub, engine: SchedulerEngine;
const put = (path: string, content: string) => writeFileSync(join(dir, "workspace", "memory-forest", path), content);
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-questions-")); bin = join(dir, "bin"); mkdirSync(bin);
  vi.stubEnv("PATH", bin); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  db = new OneDb({ workspaceDir: join(dir, "workspace") }); hub = new MemoryHub(join(dir, "workspace")); engine = new SchedulerEngine(db);
  await hub.init(); await engine.init();
  for (const [path, [content]] of Object.entries(PAGES)) put(path, content);
});
afterEach(() => { db.close(); vi.unstubAllEnvs(); vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

/** Keeps what it was given, and has a question for each page that is in `questions`. */
function claude(questions: Record<string, string>, then = "") {
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
    const fs = require("node:fs"), dir = ${JSON.stringify(bin)};
    if (["auth", "login"].includes(process.argv[2])) process.exit(0);
    const system = fs.readFileSync(process.argv[process.argv.indexOf("--system-prompt-file") + 1], "utf8"), input = fs.readFileSync(0, "utf8");
    fs.appendFileSync(dir + "/asked", JSON.stringify({ system, input }) + "\\n"); ${then}
    const question = ${JSON.stringify(questions)}[JSON.parse(input).path] ?? "";
    console.log(JSON.stringify({ type: "result", is_error: false, result: JSON.stringify({ question }), usage: { input_tokens: 3, output_tokens: 4 } }));`);
  runnable(join(bin, "claude"));
}
const QUESTIONS = Object.fromEntries(Object.entries(PAGES).map(([path, [, question]]) => [path, question]));
const asked = () => existsSync(join(bin, "asked")) ? readFileSync(join(bin, "asked"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { system: string; input: string }) : [];
const pick = (questionModel = "claude") => updateSettings(db, { scheduler: { questionModel } });
const run = () => engine.runJobNow("retrieval_eval", hub);
const list = () => new RetrievalQuestions(db).list();
const COUNT = Object.keys(PAGES).length;

function saveCase(pageIds: string[], question = "When does the heron fly?", onDevice = false) {
  const conversation = new Conversations(db).add(undefined, { message: question, reply: "On Monday.", modelUsed: "claude", onDevice, context: [], files: [], pages: pageIds, rules: [] })!;
  const rating = new AnswerFeedbackStore(db).rate({ conversationId: conversation.id, turnId: new Conversations(db).lastTurn(conversation.id)!, rating: "down" });
  return new AnswerEvalCases(db).add(rating.id, { expectation: { kind: "cites", recordIds: [], pageIds } });
}

describe("the questions of the retrieval eval", () => {
  it("are written by nobody before a model is picked, and the run says that there are none", async () => {
    claude(QUESTIONS);
    expect(await run()).toMatchObject({ status: "ok", summary: expect.stringMatching(/^Skipped\. There are no questions yet\./), metrics: {} });
    expect(asked()).toEqual([]);
    for (const nobody of ["auto", "quota", "solum-local"]) expect(() => pick(nobody)).toThrow("Solum cannot run the model");
  });

  it("are written once for each page by the model that was picked, and asked again in every run", async () => {
    claude(QUESTIONS); pick();
    const first = await run();
    expect(first).toMatchObject({ status: "ok", metrics: { cases: COUNT, top1Pct: 100, hit5Pct: 100, fromCases: 0, leftOut: 0 } });
    expect(first.summary).toContain(`across ${COUNT} queries.\n0 of them from your saved cases, ${COUNT} written by a model`);
    expect(list().map(({ path, question, madeBy, rank }) => [path, question, madeBy, rank]).sort()).toEqual(Object.entries(QUESTIONS).map(([path, question]) => [path, question, "claude", 1]).sort());
    // Also the two pages that a new memory begins with, about which it had nothing to ask. No page goes out a second time.
    const once = asked().length;
    expect(once).toBeGreaterThanOrEqual(COUNT); expect(once).toBeLessThanOrEqual(COUNT + 2);
    expect(await run()).toMatchObject({ metrics: { cases: COUNT, top1Pct: 100 } });
    expect(asked()).toHaveLength(once);
    // What went out is in the log as what it is, and in no chat.
    expect(new Set(new SentLog(db).list().entries.map(({ usedFor }) => usedFor))).toEqual(new Set(["retrieval_eval"]));
    expect(new UsageLog(db).list().length).toBe(asked().length);
    expect(new Conversations(db).list()).toEqual([]);
  });

  it("ask about the text of a page and not about the settings above it", async () => {
    claude(QUESTIONS); pick();
    await run();
    const { text } = JSON.parse(asked().map(({ input }) => input).find((input) => input.includes("03-mtm/kiln.md"))!) as { text: string };
    expect(text).toMatch(/^# Kiln\nGlaze loads/);
    expect(textOfPage("---\r\na: 1\r\n---\r\n\r\nText")).toBe("Text");
    // A line is no such block when nothing ends it.
    expect(textOfPage("---\nText")).toBe("---\nText");
  });

  it("are partly asked for in another language, and count as such only when they are", async () => {
    claude({ ...QUESTIONS, "03-mtm/boat.md": "방향타는 어디에서 사나요?" }); pick();
    const { metrics } = await run(), languages = asked().map(({ system }) => /in (the language of the page|\w+), in one line/.exec(system)![1]);
    expect(languages.filter((language) => language === "Korean").length).toBeGreaterThanOrEqual(2);
    expect(metrics.otherLanguage).toBe(1);
    expect(list().filter(({ otherLanguage }) => otherLanguage).map(({ path }) => path)).toEqual(["03-mtm/boat.md"]);
    // The words of the page are not in it, so it is not found, and the score and the list say so.
    expect(metrics.top1Pct).toBe(87.5);
    expect(list().find(({ path }) => path === "03-mtm/boat.md")).toMatchObject({ rank: 0 });
  });

  it("leave the count when their page changes or goes, and are written anew only while a model is picked", async () => {
    claude(QUESTIONS); pick(); await run();
    pick("");
    put("03-mtm/heron.md", "# Heron\nThe heron has moved to the lighthouse and flies on Sunday."); rmSync(join(dir, "workspace", "memory-forest", "03-mtm/boat.md"));
    const less = await run();
    expect(less).toMatchObject({ metrics: { cases: COUNT - 2, leftOut: 2, top1Pct: 100 } });
    expect(less.summary).toContain("Left out 2, because their page has changed or is gone.");
    expect(list()).toHaveLength(COUNT - 2);
    claude({ ...QUESTIONS, "03-mtm/heron.md": "On which day does that bird fly?" }); pick();
    expect(await run()).toMatchObject({ metrics: { cases: COUNT - 1, leftOut: 0 } });
    expect(list().find(({ path }) => path === "03-mtm/heron.md")!.question).toBe("On which day does that bird fly?");
  });

  it("take no reply that is no question, or that is copied from the page", async () => {
    claude({ "03-mtm/heron.md": "The grey heron flies over the harbour", "03-mtm/boat.md": "a\nb", "03-mtm/bread.md": "?!", "03-mtm/piano.md": "x".repeat(301), "03-mtm/trip.md": "Which platform is it?" }); pick();
    expect(await run()).toMatchObject({ metrics: { cases: 1 } });
    expect(list().map(({ path }) => path)).toEqual(["03-mtm/trip.md"]);
  });

  it("can be deleted when a model has written a bad one", async () => {
    claude(QUESTIONS); pick(); await run();
    const store = new RetrievalQuestions(db), [one] = store.list();
    expect([store.remove(one!.id), store.remove(one!.id)]).toEqual([true, false]);
    expect(store.list()).toHaveLength(COUNT - 1);
  });
});

describe("the score", () => {
  it("falls clearly when the search is turned around", async () => {
    claude(QUESTIONS); pick();
    // Notes of a week that name everything in passing, as real ones do. They come after the page that is about it.
    for (const week of [1, 2]) put(`03-mtm/week-${week}.md`, `# Week ${week}\nMany things in this week: the nest, the glaze loads, a rudder, some sourdough, the tuner, the tomatoes, a night train and the roofer. Nothing about them was decided, and the rest of the week went by with letters, laundry, two walks and a long visit by the neighbours.`);
    expect((await run()).metrics).toMatchObject({ top1Pct: 100 });
    // Everything that was found, the worst first.
    const search = hub.active.search.bind(hub.active);
    vi.spyOn(hub.active, "search").mockImplementation(async (query, { limit, ...options } = {}) => (await search(query, options)).reverse().slice(0, limit));
    const worse = (await run()).metrics;
    expect(worse.cases).toBe(COUNT);
    expect(worse.top1Pct as number).toBeLessThan(30);
  });

  it("is made of saved cases alone without a model, and says so", async () => {
    saveCase(["03-mtm/heron.md"]); saveCase(["03-mtm/piano.md"], "What is the wifi password?");
    const { metrics, summary } = await run();
    expect(metrics).toMatchObject({ cases: 2, top1Pct: 50, fromCases: 2 });
    expect(summary).toContain("2 of them from your saved cases, 0 written by a model");
    expect(summary).toContain("The right page was not found for 1.");
    expect(new SentLog(db).list().entries).toEqual([]);
  });

  it("leaves a saved case out once its page has changed, until the case is saved again, and forgets it with the case", async () => {
    const made = saveCase(["03-mtm/heron.md"]); await run();
    put("03-mtm/heron.md", "# Heron\nThe heron flies on Sunday now.");
    for (let time = 0; time < 2; time++) expect((await run()).metrics).toMatchObject({ cases: 0, leftOut: 1 });
    expect(list()).toMatchObject([{ leftOut: "changed", caseId: made.id }]);
    expect(new RetrievalQuestions(db).remove(list()[0]!.id)).toBe(false);
    new AnswerEvalCases(db).update(made.id, { question: "On which day does the heron fly?" });
    expect((await run()).metrics).toMatchObject({ cases: 1, top1Pct: 100, leftOut: 0 });
    expect(list()).toMatchObject([{ question: "On which day does the heron fly?", rank: 1 }]);
    new AnswerEvalCases(db).remove(made.id);
    expect(list()).toEqual([]);
  });

  it("does not take a page of another memory for one that is gone", async () => {
    saveCase(["03-mtm/heron.md"]); await run();
    await hub.switchSystem("llm-wiki");
    expect((await run()).summary).toMatch(/^Skipped\. There are no questions yet/);
    await hub.switchSystem("memory-forest");
    expect((await run()).metrics).toMatchObject({ cases: 1, top1Pct: 100, leftOut: 0 });
  });
});

describe("a run at night", () => {
  it("sends no page while private mode or Home keeps everything on this computer, and asks what is there", async () => {
    claude(QUESTIONS); pick(); saveCase(["03-mtm/heron.md"]);
    for (const only of [{ privateMode: true, privateLocalOnly: true }, { privateMode: false, privateLocalOnly: false, homeLocalOnly: true }]) {
      updateSettings(db, { privacy: only });
      const { status, metrics, summary } = await run();
      expect([status, metrics.cases]).toEqual(["ok", 1]);
      expect(summary).toMatch(/The model wrote no more questions\. .*\n.*on this computer/);
    }
    expect(asked()).toEqual([]);
  });

  it("sends nothing once the budget is used up, and fails with the reason when there is nothing to ask", async () => {
    claude(QUESTIONS); pick();
    updateSettings(db, { models: { monthlyBudgetUsd: 1 } });
    new UsageLog(db).record({ at: new Date().toISOString(), model: "claude", task: "chat", reason: "", inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, usageSource: "measured", costUsd: 2, durationMs: 1, status: "ok" } as Parameters<UsageLog["record"]>[0]);
    expect(await run()).toMatchObject({ status: "error", summary: "This month's budget of $1 is used up." });
    expect(asked()).toEqual([]);
  });

  it("stops writing when the user takes the choice back in the middle, and keeps what it has", async () => {
    claude(QUESTIONS, `while (fs.existsSync(dir + "/hold")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);`); pick();
    writeFileSync(join(bin, "hold"), "");
    const running = run();
    await vi.waitFor(() => expect(asked()).toHaveLength(1), { timeout: 20_000 });
    pick(""); rmSync(join(bin, "hold"));
    const { status, summary } = await running;
    expect(asked()).toHaveLength(1);
    expect(list().length).toBeLessThanOrEqual(1);
    if (list().length) expect(summary).toContain("The model wrote no more questions."); else expect(status).toBe("error");
  });

  it("can be stopped, and keeps nothing once Solum is incognito", async () => {
    claude(QUESTIONS, `if (fs.existsSync(dir + "/hold")) setInterval(() => {}, 1000); if (fs.existsSync(dir + "/hold")) return;`); pick();
    writeFileSync(join(bin, "hold"), "");
    const running = run();
    await vi.waitFor(() => expect(asked()).toHaveLength(1), { timeout: 20_000 });
    expect(engine.runningJobs()).toMatchObject([{ id: "retrieval_eval", stoppable: true }]);
    beginIncognito(db, true); engine.rest();
    expect(await running).toMatchObject({ status: "stopped" });
    expect(db.sqlite.prepare("SELECT count(*) AS n FROM retrieval_questions").get()).toEqual({ n: 0 });
    expect(() => new RetrievalQuestions(db).remove("x")).toThrow();
    endIncognito(db);
    expect(getSettings(db).scheduler.questionModel).toBe("claude");
  });

  it("measures nothing in a memory that was switched to in the middle", async () => {
    saveCase(["03-mtm/heron.md"]); saveCase(["03-mtm/boat.md"], "rudder");
    const search = hub.search.bind(hub);
    vi.spyOn(hub, "search").mockImplementation(async (...args) => { const found = await search(...args); await hub.switchSystem("llm-wiki"); return found; });
    expect(await run()).toMatchObject({ status: "error", summary: expect.stringContaining("its search was not measured") });
    expect(list().every(({ rank }) => rank === undefined)).toBe(true);
  });
});
