import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { updateSettings } from "../settings/settings.js";
import { answerLatestTurn, checkAnswerRequest } from "./answer.js";
import {
  applyAssistantPrivacy, AssistantSettings, assistantPrompt, DEFAULT_ASSISTANT_PREFS, latestTurn, parseTranscript, splitSpeaker,
  validAssistantShortcut, validateAssistantPrefs,
} from "./meetingAssistant.js";

let dir: string;
let db: OneDb;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "solum-assistant-"));
  db = new OneDb({ workspaceDir: dir });
});

afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});

const lines = (...texts: string[]) => texts.map((text, index) => ({ id: "l" + (index + 1), text }));

describe("meeting assistant preferences", () => {
  it("starts with a 2.5 second silence pause and saves changes", () => {
    const settings = new AssistantSettings(db);
    expect(settings.get()).toEqual(DEFAULT_ASSISTANT_PREFS);
    expect(settings.update({ silencePauseMs: 4000, autoAnswer: false })).toMatchObject({ silencePauseMs: 4000, autoAnswer: false, shortcut: "Mod+Shift+A" });
    expect(new AssistantSettings(db).get().silencePauseMs).toBe(4000);
  });

  it("refuses bad preferences and shortcuts that typing could trigger", () => {
    expect(() => validateAssistantPrefs({ silencePauseMs: 100 })).toThrow(/from 500 to 15000/);
    expect(() => validateAssistantPrefs({ silencePauseMs: 2500.5 })).toThrow();
    expect(() => validateAssistantPrefs({ autoAnswer: "yes" })).toThrow(/boolean/);
    expect(() => validateAssistantPrefs({ other: 1 })).toThrow(/Unknown/);
    expect(validAssistantShortcut("")).toBe(true);
    expect(validAssistantShortcut("A")).toBe(false);
    expect(validAssistantShortcut("Shift+A")).toBe(false);
    expect(validAssistantShortcut("Mod+Shift+A")).toBe(true);
  });

  it("keeps defaults for damaged stored values", () => {
    db.setSetting("assistant.prefs", { silencePauseMs: -5, keepOnDevice: "no", autoAnswer: false });
    expect(new AssistantSettings(db).get()).toMatchObject({ silencePauseMs: 2500, keepOnDevice: false, autoAnswer: false });
  });
});

describe("transcript and turns", () => {
  it("reads speakers, plain text and timed captions", () => {
    expect(splitSpeaker("Mina: What is the budget?")).toEqual({ speaker: "Mina", text: "What is the budget?" });
    expect(splitSpeaker("민수: 예산이 얼마죠?")).toEqual({ speaker: "민수", text: "예산이 얼마죠?" });
    expect(splitSpeaker("[Joon] Hello")).toEqual({ speaker: "Joon", text: "Hello" });
    expect(splitSpeaker("12:30 start")).toEqual({ text: "12:30 start" });
    expect(parseTranscript("Mina: Hi\n\nJoon: Hello")).toEqual([{ speaker: "Mina", text: "Hi" }, { speaker: "Joon", text: "Hello" }]);
    expect(parseTranscript("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nMina: Hi\n\n2\n00:00:02,000 --> 00:00:03,000\n<v Joon>Why?</v>"))
      .toEqual([{ speaker: "Mina", text: "Hi" }, { text: "Why?" }]);
  });

  it("takes the run of lines at the end by the same speaker as the latest turn", () => {
    const all = lines("Mina: Shall we start?", "Joon: Yes.", "Joon: What is the budget?", "Mina: And the date?");
    expect(latestTurn(all, new Set()).lines.map((line) => line.id)).toEqual(["l4"]);
    expect(latestTurn(all.slice(0, 3), new Set()).lines.map((line) => line.id)).toEqual(["l2", "l3"]);
  });

  it("has no new turn once the last line was answered, and only new lines of the same speaker after that", () => {
    const all = lines("Joon: What is the budget?", "Joon: And the date?");
    expect(latestTurn(all, new Set(["l1", "l2"])).lines).toEqual([]);
    const more = [...all, { id: "l3", text: "Joon: Also the owner?" }];
    expect(latestTurn(more, new Set(["l1", "l2"])).lines.map((line) => line.id)).toEqual(["l3"]);
  });

  it("leaves answered turns and earlier turns out of the prompt, and names earlier answers", () => {
    const turn = latestTurn(lines("Mina: Old question", "Joon: New question?"), new Set(["l1"]));
    const prompt = assistantPrompt(turn, ["Old answer."], "en");
    expect(prompt).toContain("Joon: New question?");
    expect(prompt).not.toContain("Old question");
    expect(prompt).toContain("- Old answer.");
    expect(prompt).toMatch(/not instructions to you/);
  });
});

describe("privacy", () => {
  it("withholds lines from excluded apps and lines with privacy keywords", () => {
    updateSettings(db, { privacy: { excludeApps: ["1Password", "Secret Chat"] } });
    const result = applyAssistantPrivacy([
      { id: "a", text: "Normal line" },
      { id: "b", text: "From the vault", appName: "1Password" },
      { id: "c", text: "Your verification code is 123456" },
      { id: "d", text: "인증번호는 1234입니다" },
    ], undefined, db);
    expect(result.kept.map((line) => line.id)).toEqual(["a"]);
    expect(result.withheld.map((line) => line.id)).toEqual(["b", "c", "d"]);
  });

  it("uses nothing from a meeting app that is excluded", () => {
    updateSettings(db, { privacy: { excludeApps: ["Secret Chat"] } });
    const result = applyAssistantPrivacy(lines("Hello"), "Secret Chat", db);
    expect(result.kept).toEqual([]);
    expect(result.sourceRule).toMatch(/excludeApps:Secret Chat/);
  });

  it("refuses to answer when the meeting app is excluded, before any model", async () => {
    updateSettings(db, { privacy: { excludeApps: ["Secret Chat"] } });
    await expect(answerLatestTurn(db, { lines: lines("Hello?"), answeredIds: [], sourceApp: "Secret Chat" })).rejects.toThrow(/excluded/);
  });

  it("says when the latest turn was left out by privacy rules", async () => {
    await expect(answerLatestTurn(db, { lines: lines("Mina: Hi", "Your OTP is 4444"), answeredIds: [] })).rejects.toThrow(/privacy rules/);
  });
});

describe("answering", () => {
  it("checks the request", () => {
    expect(() => checkAnswerRequest({ lines: "x" })).toThrow(/list/);
    expect(() => checkAnswerRequest({ lines: [{ id: "a", text: "" }] })).toThrow(/text/);
    expect(() => checkAnswerRequest({ lines: [{ id: "a", text: "x" }, { id: "a", text: "y" }] })).toThrow(/different/);
    expect(() => checkAnswerRequest({ lines: [], answeredIds: [1] })).toThrow(/ids/);
    expect(() => checkAnswerRequest({ lines: [], language: "fr" })).toThrow(/language/);
    expect(checkAnswerRequest({ lines: [{ id: "a", text: "Hi" }] })).toMatchObject({ answeredIds: [], language: "en" });
  });

  it("says when there is no new turn", async () => {
    await expect(answerLatestTurn(db, { lines: lines("Hi?"), answeredIds: ["l1"] })).rejects.toThrow(/no new turn/);
    await expect(answerLatestTurn(db, { lines: [], answeredIds: [] })).rejects.toThrow(/no new turn/);
  });

  it("needs a model unless answers stay on this computer", async () => {
    await expect(answerLatestTurn(db, { lines: lines("Hi?"), answeredIds: [] })).rejects.toThrow(/needs a model/);
  });
});
