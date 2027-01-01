import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { updateSettings } from "../settings/settings.js";
import { answerChat } from "./routing.js";
import { PERSONAL_TOUCHES_RULE, personalTouchesOn, personalTouchesRule } from "./personalTouches.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

let dir: string, db: OneDb;
/** More than sixty characters, without a word for code or analysis: an ordinary message in the main conversation. */
const ORDINARY = "Our long kitchen renovation that took almost a year is finally finished today, and I would like to hear what you think we should do next.";
const KOREAN = "우리 집 부엌 리모델링이 드디어 다 끝났어요. 오늘 저녁에는 무엇을 해야 할지 같이 생각해 주세요.";
const QUICK = "What time is it?";
const now = new Date(2030, 0, 10, 12);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-touches-"));
  db = new OneDb({ workspaceDir: dir });
  vi.stubEnv("PATH", dir);
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  // Answers with the instructions that it got, so that what the model saw can be read back.
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
require("node:fs").readFileSync(0);
console.log(JSON.stringify({ type: "result", is_error: false, result: require("node:fs").readFileSync("instructions.txt", "utf8"), usage: { input_tokens: 1, output_tokens: 1 } }));`);
  runnable(join(dir, "claude"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const ask = (message: string, more: Partial<Parameters<typeof answerChat>[1]> = {}) => answerChat(db, {
  message, modelId: "claude", contextSnippets: [], recordStats: { total: 0, tasks: 0, projects: 0, events: 0 }, ...more,
}, { now: () => now });

describe("personal touches (#952)", () => {
  it("is on from the start, off when the person turns it off, and never for a quick question", () => {
    expect(personalTouchesOn(db)).toBe(true);
    expect(personalTouchesRule(db)).toBe(PERSONAL_TOUCHES_RULE);
    expect(personalTouchesRule(db, "chat")).toBe(PERSONAL_TOUCHES_RULE);
    // A quick question (a short message) never gets the sentence.
    expect(personalTouchesRule(db, "quick_lookup")).toBeUndefined();
    updateSettings(db, { general: { personalTouches: false } });
    expect(personalTouchesOn(db)).toBe(false);
    expect(personalTouchesRule(db, "chat")).toBeUndefined();
  });

  it("gives the one sentence to an ordinary message in the main conversation, with the facts of this moment", async () => {
    const { reply } = await ask(ORDINARY, { moment: "The user's last message in this conversation was at 2026-12-18 09:00, 23 days ago." });
    expect(reply).toContain(PERSONAL_TOUCHES_RULE);
    expect(reply).toContain("The user's last message in this conversation was at 2026-12-18 09:00, 23 days ago.");
    // The sentence is the one of #952: no month, no date and no word of an occasion is in it.
    expect(PERSONAL_TOUCHES_RULE).not.toMatch(/\b(?:January|February|March|April|June|July|August|September|October|November|December)\b/);
  });

  it("never gives it to a quick question, a text for somebody else or an evaluation, in any language", async () => {
    for (const message of [QUICK, "지금 몇 시지?"]) expect((await ask(message)).reply).not.toContain(PERSONAL_TOUCHES_RULE);
    for (const usedFor of ["channel", "answer_eval"] as const) expect((await ask(ORDINARY, { usedFor })).reply).not.toContain(PERSONAL_TOUCHES_RULE);
    // Quick Ask shares the conversation, so its question is told apart by the window that sent it.
    expect((await ask(ORDINARY, { quick: true })).reply).not.toContain(PERSONAL_TOUCHES_RULE);
    // Nor are the facts of the moment sent with a quick question.
    expect((await ask(QUICK, { moment: "The user's last message in this conversation was at 2026-12-18 09:00, 23 days ago." })).reply).not.toContain("The user's last message in this conversation");
  });

  it("gives nothing when the person switched it off, in any language", async () => {
    updateSettings(db, { general: { personalTouches: false } });
    for (const message of [ORDINARY, KOREAN]) {
      const { reply } = await ask(message, { moment: "The user's last message in this conversation was at 2026-12-18 09:00, 23 days ago." });
      expect(reply).not.toContain(PERSONAL_TOUCHES_RULE);
      expect(reply).not.toMatch(/Sometimes a person at the next desk/);
    }
  });
});
