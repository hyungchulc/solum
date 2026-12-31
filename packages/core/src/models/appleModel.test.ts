import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { updateSettings } from "../settings/settings.js";
import { presetSettings } from "../settings/presets.js";
import { getSettings } from "../settings/settings.js";
import { APPLE_NOTES, appleState, useAppleModel } from "./appleModel.js";
import { AppleStandIn } from "./appleModel.testProgram.js";
import { APPLE_MODEL } from "./modelsHere.js";
import { modelWindow } from "./modelWindow.js";
import { askModel, canAsk, canUseTools, detectAvailableModels, effortsOf, forgets, placeOf, type ModelError } from "./providers.js";
import { answerChat, modelsHere } from "./routing.js";
import { SentLog } from "./sentLog.js";
import { countsForCap, UsageLog } from "./usage.js";

let apple: AppleStandIn, dir: string, db: OneDb;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-apple-db-"));
  // Nothing else of this computer can answer.
  for (const [key, value] of [["PATH", dir], ["HOME", dir], ["USERPROFILE", dir], ["OLLAMA_HOST", "127.0.0.1:9"]] as const) vi.stubEnv(key, value);
  apple = new AppleStandIn();
  db = new OneDb({ workspaceDir: join(dir, "workspace") });
});
afterEach(() => { db.close(); apple.end(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const row = async () => (await detectAvailableModels()).find(({ id }) => id === APPLE_MODEL);
const failure = (asked: Promise<unknown>) => asked.then(() => { throw new Error("It answered."); }, (error: ModelError) => error);
const chat = (message: string, more: object = {}, options: object = {}) => answerChat(db, { message, contextSnippets: [], modelId: APPLE_MODEL, recordStats: { total: 0, tasks: 0, projects: 0, events: 0 }, ...more }, options);

describe("what the Mac can do", () => {
  it.each(Object.entries(APPLE_NOTES).filter(([is]) => is !== "broken"))("says that it is %s", async (state, note) => {
    apple.state({ state, window: 8192 });
    expect(await row()).toEqual({ id: APPLE_MODEL, name: "Apple Intelligence", kind: "local", available: state === "ready", note });
    expect(apple.log()).toMatchObject([{ args: ["apple-model"], request: [1, "state"] }]);
    // It needs nothing of what solumd was started with.
    expect(apple.log()[0]!.env).not.toContain("OLLAMA_HOST");
  });
  it("shows nothing where there is no such program, as on Windows and Linux, and asks nobody then", async () => {
    useAppleModel(undefined);
    expect(await row()).toBeUndefined();
    expect(await failure(askModel(APPLE_MODEL, { system: "", prompt: "Hi" }))).toMatchObject({ message: "Apple Intelligence: It answers only in the Solum app on a Mac.", unsent: true });
    expect(await modelWindow(APPLE_MODEL)).toBe(4096);
  });
  it("starts no program that is not the one of the app any more", async () => {
    apple.ours = false;
    expect(await row()).toMatchObject({ available: false, note: APPLE_NOTES.broken });
    expect(await failure(askModel(APPLE_MODEL, { system: "", prompt: "Hi" }))).toMatchObject({ unsent: true });
    expect(apple.log()).toEqual([]);
  });
  it("does not take an answer that it does not know for a yes", async () => {
    for (const line of [{ state: "toString" }, { state: 7 }, {}]) { apple.state(line); expect(await appleState()).toEqual({ is: "unknown" }); }
  });
  it("is asked anew after a while, and once for all that ask meanwhile", async () => {
    apple.state({ state: "switchedOff" });
    await Promise.all([row(), row(), row()]);
    expect(apple.log()).toHaveLength(1);
    const now = performance.now();
    vi.spyOn(performance, "now").mockReturnValue(now + 6000);
    try { await row(); } finally { vi.restoreAllMocks(); }
    expect(apple.log()).toHaveLength(2);
  });
  it("is a model of this computer, without levels, tools or an account", async () => {
    expect([canAsk(APPLE_MODEL), canUseTools(APPLE_MODEL), effortsOf(APPLE_MODEL), forgets(APPLE_MODEL), countsForCap(APPLE_MODEL)]).toEqual([true, false, [], true, false]);
    expect(await placeOf(APPLE_MODEL)).toEqual({ at: "here" });
    expect(await modelsHere(db)).toEqual([APPLE_MODEL]);
    apple.state({ state: "ready", window: 8192 });
    expect(await modelWindow(APPLE_MODEL)).toBe(8192);
  });
});

describe("an answer", () => {
  it("is shown while it is written, and says what it took", async () => {
    apple.does(`say({ window: 4096, input: 120 }); say({ more: "안" }); say({ more: "녕" }); say({ text: "안녕하세요" }); say({ done: true, output: 7 });`);
    const shown: (string | undefined)[] = [];
    const answer = await askModel(APPLE_MODEL, { system: "Rules", prompt: "Hi", effort: "high" }, { localOnly: true, live: { text: (read) => { shown.push(read?.()); }, doing() {}, acts() {} } });
    expect(answer).toEqual({ text: "안녕하세요", usage: { inputTokens: 120, cachedInputTokens: 0, outputTokens: 7 } });
    expect(shown.at(-1)).toBe("안녕하세요");
    expect(apple.asked()).toEqual([{ system: "Rules", prompt: "Hi" }]);
    // Never where other programs can see it.
    expect(apple.log()[0]!.args).toEqual(["apple-model"]);
  });
  it("is stopped with its program", async () => {
    apple.does(`note({ pid: process.pid }); say({ more: "Half" }); setInterval(() => {}, 1000);`);
    const stop = new AbortController(), asked = failure(askModel(APPLE_MODEL, { system: "", prompt: "Hi" }, { signal: stop.signal, live: { text: () => stop.abort(), doing() {}, acts() {} } }));
    expect(await asked).toMatchObject({ kind: "stopped", message: "Apple Intelligence was stopped." });
    expect(() => process.kill(apple.log().find(({ pid }) => pid)!.pid as number, 0)).toThrow();
  });
  it.each([
    [`say({ failed: "switchedOff" })`, APPLE_NOTES.switchedOff, true],
    [`say({ window: 4096, input: 3900, failed: "tooLong" })`, "This is too long for it: 3900 of the 4096 tokens that it can take in, together with its answer. Ask for less at once, or choose another model.", true],
    [`say({ more: "A long" }); say({ failed: "tooLong" })`, "This is too long for it. Ask for less at once, or choose another model.", undefined],
    [`say({ failed: "declined" })`, "It declined to answer this. Say it in other words, or choose another model.", undefined],
    [`say({ failed: "busy" })`, "macOS does not let it answer right now. Try again in a moment.", undefined],
    [`say({ failed: "constructor" })`, "It broke off without an answer. Try again.", undefined],
    [`say({ more: "Half" })`, "It broke off without an answer. Try again.", undefined],
    [`say({ done: true })`, "It broke off without an answer. Try again.", undefined],
    [`process.exit(1)`, "It broke off without an answer. Try again.", undefined],
  ])("that does not come has its reason: %s", async (does, reason, unsent) => {
    apple.does(does);
    const error = await failure(askModel(APPLE_MODEL, { system: "", prompt: "Hi" }));
    expect([error.message, error.unsent]).toEqual([`Apple Intelligence: ${reason}`, unsent]);
  });
  it("comes one at a time, and one that waits can be stopped", async () => {
    apple.does(`note({ begins: prompt }); setTimeout(() => { note({ ends: prompt }); say({ more: prompt }); say({ done: true }); }, prompt === "one" ? 300 : 0);`);
    const one = askModel(APPLE_MODEL, { system: "", prompt: "one" }), stop = new AbortController();
    const two = failure(askModel(APPLE_MODEL, { system: "", prompt: "two" }, { signal: stop.signal })), three = askModel(APPLE_MODEL, { system: "", prompt: "three" });
    stop.abort();
    expect(await two).toMatchObject({ kind: "stopped", unsent: true });
    expect([(await one).text, (await three).text]).toEqual(["one", "three"]);
    expect(apple.log().flatMap(({ begins, ends }) => begins ?? ends ?? [])).toEqual(["one", "one", "three", "three"]);
  });
});

describe("in a chat", () => {
  it("stays here in the logs, costs nothing, and goes on where only this computer may answer", async () => {
    updateSettings(db, { privacy: { privateMode: true, privateLocalOnly: true } });
    expect(await chat("Hi")).toMatchObject({ reply: "Hello", modelUsed: APPLE_MODEL, usage: { inputTokens: 120, outputTokens: 7 } });
    const [sent] = new SentLog(db).list().entries;
    expect(sent).toMatchObject({ name: APPLE_MODEL, place: { at: "here" }, status: "ok" });
    expect(sent!.allowed ?? []).toEqual([]);
    const [total] = new UsageLog(db).totals(new Date(Date.now() - 60_000));
    expect(total).toMatchObject({ model: APPLE_MODEL, calls: 1, inputTokens: 120, outputTokens: 7 });
    expect(total!.costUsd ?? 0).toBe(0);
  });
  it("may answer in incognito, and the logs keep nothing of the words", async () => {
    expect(await chat("A secret", {}, { incognito: true })).toMatchObject({ reply: "Hello" });
    const [sent] = new SentLog(db).list().entries;
    expect(sent).toMatchObject({ name: APPLE_MODEL, usedFor: "incognito", place: { at: "here" } });
    expect(JSON.stringify(sent)).not.toMatch(/secret|Hello/);
  });
  it("has nobody in its place when it was picked", async () => {
    apple.does(`say({ failed: "declined" })`);
    expect((await failure(chat("Hi"))).message).toMatch(/declined/);
    expect(new SentLog(db).list().entries.map(({ name }) => name)).toEqual([APPLE_MODEL]);
  });
  it("is asked by Auto only where the user has put it in the list", async () => {
    expect((await failure(chat("Hi", { modelId: "auto" }))).message).not.toMatch(/Apple/);
    expect(apple.asked()).toEqual([]);
    updateSettings(db, { models: { providerPriority: [APPLE_MODEL] } });
    expect(await chat("Hi", { modelId: "auto" })).toMatchObject({ reply: "Hello", modelUsed: APPLE_MODEL });
    expect(presetSettings("here", getSettings(db).models).providerPriority).toEqual(["ollama", APPLE_MODEL]);
  });
});
