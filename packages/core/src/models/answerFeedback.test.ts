import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Conversations } from "../db/conversations.js";
import { OneDb } from "../db/oneDb.js";
import { updateSettings } from "../settings/settings.js";
import { AnswerFeedbackStore, buildAnswerEvalCase, FEEDBACK_REASONS } from "./answerFeedback.js";
import { UsageLog } from "./usage.js";

let dir: string, db: OneDb, conversations: Conversations, store: AnswerFeedbackStore, workspace: string;
const now = { at: new Date("2026-12-29T05:00:00.000Z") };
const clock = () => now.at;

function chat(question = "When does the heron fly?", answer = "The heron flies on Friday.", model = "claude") {
  conversations.add(undefined, { message: question, reply: answer, modelUsed: model, onDevice: false, context: [], files: [] });
  const conversation = conversations.list()[0]!;
  const turnId = (db.sqlite.prepare("SELECT max(id) AS id FROM conversation_turns WHERE conversation_id = ?").get(conversation.id) as { id: number }).id;
  return { conversationId: conversation.id, turnId };
}

function modelUsage(model = "claude") {
  return new UsageLog(db).record({
    at: now.at.toISOString(), model, task: "chat", reason: "Chosen by you.", status: "ok", inputTokens: 111, cachedInputTokens: 0,
    outputTokens: 22, usageSource: "measured", durationMs: 5,
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum-feedback-"));
  workspace = join(dir, "workspace");
  db = new OneDb({ workspaceDir: workspace });
  conversations = new Conversations(db, clock);
  store = new AnswerFeedbackStore(db, clock);
});
afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

describe("answer feedback", () => {
  it("keeps a thumbs up or down on an answer and survives a restart", () => {
    const { conversationId, turnId } = chat();
    const up = store.rate({ conversationId, turnId, rating: "up", model: "claude", task: "chat", rules: [2] });
    expect(up).toMatchObject({ conversationId, turnId, rating: "up", model: "claude", task: "chat", rules: [2], createdAt: now.at.toISOString(), updatedAt: now.at.toISOString() });
    expect(up.reason).toBeUndefined();
    expect(store.get(conversationId, turnId)).toEqual(up);

    // Rating the same answer again replaces it; a reason belongs to a down rating only.
    now.at = new Date("2026-12-29T05:01:00.000Z");
    const down = store.rate({ conversationId, turnId, rating: "down", reason: "not-from-my-notes", model: "claude", task: "chat", rules: [2] });
    expect(down.id).toBe(up.id);
    expect(down).toMatchObject({ rating: "down", reason: "not-from-my-notes", createdAt: up.createdAt, updatedAt: now.at.toISOString() });
    expect(store.list()).toHaveLength(1);
    const again = store.rate({ conversationId, turnId, rating: "up", reason: "wrong", model: "claude" });
    expect(again.rating).toBe("up");
    expect(again.reason).toBeUndefined();

    // Close and open the workspace again: the rating is still there.
    store.rate({ conversationId, turnId, rating: "down", reason: "wrong", model: "claude", task: "chat", rules: [2] });
    const saved = store.get(conversationId, turnId)!;
    db.close();
    db = new OneDb({ workspaceDir: workspace });
    const reopened = new AnswerFeedbackStore(db, clock);
    expect(reopened.get(conversationId, turnId)).toEqual(saved);
  });

  it("refuses a rating that is not a fixed choice or not a real answer", () => {
    const { conversationId, turnId } = chat();
    expect(() => store.rate({ conversationId, turnId, rating: "meh" as never, model: "claude" })).toThrow("up or down");
    expect(() => store.rate({ conversationId, turnId, rating: "down", reason: "too vague" as never, model: "claude" })).toThrow(FEEDBACK_REASONS.join(", "));
    expect(() => store.rate({ conversationId, turnId: 0, rating: "up", model: "claude" })).toThrow("turn");
    expect(() => store.rate({ conversationId: "", turnId, rating: "up", model: "claude" })).toThrow("chat id");
    expect(() => store.rate({ conversationId, turnId, rating: "up", model: "  " })).toThrow("model");
    expect(() => store.rate({ conversationId, turnId: 9999, rating: "up", model: "claude" })).toThrow();
    expect(store.list()).toHaveLength(0);
    for (const reason of FEEDBACK_REASONS) {
      expect(store.rate({ conversationId, turnId, rating: "down", reason, model: "claude" }).reason).toBe(reason);
    }
  });

  it("lists, filters and removes ratings, newest first", () => {
    const first = chat("First question");
    const second = chat("Second question");
    const third = chat("Third question");
    now.at = new Date("2026-12-29T05:00:00.000Z"); const a = store.rate({ ...first, rating: "up", model: "claude" });
    now.at = new Date("2026-12-29T05:02:00.000Z"); const b = store.rate({ ...second, rating: "down", reason: "too-long", model: "codex" });
    now.at = new Date("2026-12-29T05:03:00.000Z"); const c = store.rate({ ...third, rating: "down", reason: "wrong", model: "claude" });
    expect(store.list().map(({ id }) => id)).toEqual([c.id, b.id, a.id]);
    expect(store.list({ rating: "down" }).map(({ id }) => id)).toEqual([c.id, b.id]);
    expect(store.list({ reason: "wrong" }).map(({ id }) => id)).toEqual([c.id]);
    expect(store.list({ conversationId: first.conversationId }).map(({ id }) => id)).toEqual([a.id]);
    expect(store.remove(first.conversationId, first.turnId)).toBe(true);
    expect(store.remove(first.conversationId, first.turnId)).toBe(false);
    expect(store.getById(a.id)).toBeUndefined();
    expect(store.list()).toHaveLength(2);
  });

  it("deletes the ratings of a chat when the chat is deleted, and only those", () => {
    const one = chat("Chat one");
    const two = chat("Chat two");
    store.rate({ ...one, rating: "down", reason: "wrong", model: "claude" });
    store.rate({ ...two, rating: "up", model: "claude" });
    expect(store.list()).toHaveLength(2);
    expect(conversations.delete(one.conversationId)).toBe(true);
    expect(store.get(one.conversationId, one.turnId)).toBeUndefined();
    expect(store.list().map(({ conversationId }) => conversationId)).toEqual([two.conversationId]);
    expect(store.deleteForConversation(two.conversationId)).toBe(1);
    expect(store.list()).toHaveLength(0);
  });

  it("exports chosen ratings as JSONL with OpenTelemetry GenAI attribute names and keeps words only with keepSentText", () => {
    const { conversationId, turnId } = chat("SECRET QUESTION about the blue heron", "SECRET ANSWER on Friday");
    const usage = modelUsage();
    const rating = store.rate({ conversationId, turnId, rating: "down", reason: "wrong", model: "claude", task: "chat", rules: [3, 4], usageId: usage.id, sentId: "sent-1" });
    const other = chat("Another question", "Another answer", "codex");
    const otherRating = store.rate({ ...other, rating: "up", model: "codex" });

    const hidden = store.exportJsonl([rating.id, otherRating.id], { keepSentText: false });
    expect(hidden.trim().split("\n")).toHaveLength(2);
    expect(hidden).not.toContain("SECRET");
    expect(hidden).not.toContain("gen_ai.input.messages");
    expect(hidden).not.toContain("gen_ai.output.messages");
    const trace = JSON.parse(hidden.split("\n")[0]!) as { timestamp: string; attributes: Record<string, unknown> };
    expect(trace.timestamp).toBe(rating.updatedAt);
    expect(trace.attributes).toMatchObject({
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "claude",
      "gen_ai.usage.input_tokens": 111,
      "gen_ai.usage.output_tokens": 22,
      "solum.usage.source": "measured",
      "solum.feedback.rating": "down",
      "solum.feedback.reason": "wrong",
      "solum.rules.versions": [3, 4],
      "solum.task": "chat",
      "solum.model_usage.id": usage.id,
      "solum.sent_request.id": "sent-1",
    });
    expect(JSON.parse(hidden.split("\n")[1]!).attributes).not.toHaveProperty("gen_ai.usage.input_tokens");

    // Only the chosen ones, and without words by default while privacy.keepSentText is off.
    expect(store.exportJsonl([rating.id]).trim().split("\n")).toHaveLength(1);
    expect(store.exportJsonl([rating.id])).not.toContain("SECRET");
    expect(store.exportJsonl(["missing-id"])).toBe("");

    // Turning the setting on adds the words; turning it off takes them away again. It writes no file itself.
    updateSettings(db, { privacy: { keepSentText: true } });
    const shown = store.exportJsonl([rating.id, otherRating.id]);
    expect(shown).toContain("SECRET QUESTION about the blue heron");
    expect(shown).toContain("SECRET ANSWER on Friday");
    const withWords = JSON.parse(shown.split("\n")[0]!) as { attributes: Record<string, unknown> };
    expect(withWords.attributes["gen_ai.input.messages"]).toEqual([{ role: "user", content: "SECRET QUESTION about the blue heron" }]);
    expect(withWords.attributes["gen_ai.output.messages"]).toEqual([{ role: "assistant", content: "SECRET ANSWER on Friday" }]);
    // An explicit false wins over the setting.
    expect(store.exportJsonl([rating.id], { keepSentText: false })).not.toContain("SECRET");
    updateSettings(db, { privacy: { keepSentText: false } });
    expect(store.exportJsonl([rating.id])).not.toContain("SECRET");
  });

  it("makes an answer_eval case from a rated answer that keeps its own copy", () => {
    const { conversationId, turnId } = chat("SECRET QUESTION about the blue heron", "Wrong answer");
    const rating = store.rate({ conversationId, turnId, rating: "down", reason: "wrong", model: "claude", task: "chat", rules: [5] });
    const caseOne = buildAnswerEvalCase(rating, {
      question: "When does the heron fly?", citedRecords: ["rec-1", "rec-1", " rec-2 "], citedPages: ["notes/heron.md"],
      expectation: { kind: "cites", recordIds: ["rec-1"], pageIds: ["notes/heron.md"] },
    }, clock);
    expect(caseOne).toMatchObject({
      version: 1, question: "When does the heron fly?", model: "claude", task: "chat", rules: [5],
      cited: { recordIds: ["rec-1", "rec-2"], pageIds: ["notes/heron.md"] },
      expectation: { kind: "cites", recordIds: ["rec-1"], pageIds: ["notes/heron.md"] },
      source: { feedbackId: rating.id, conversationId, turnId, rating: "down", reason: "wrong" },
      createdAt: now.at.toISOString(),
    });
    expect(JSON.parse(JSON.stringify(caseOne))).toEqual(caseOne);

    const unknown = buildAnswerEvalCase(rating, { question: "Which bird?", expectation: { kind: "says-it-does-not-know" } }, clock);
    expect(unknown.expectation).toEqual({ kind: "says-it-does-not-know" });
    const corrected = buildAnswerEvalCase(rating, { question: "Which bird?", expectation: { kind: "expected-answer", text: " It flies on Friday. " } }, clock);
    expect(corrected.expectation).toEqual({ kind: "expected-answer", text: "It flies on Friday." });

    // The case keeps the question and expectation when the chat is deleted.
    expect(conversations.delete(conversationId)).toBe(true);
    expect(store.list()).toHaveLength(0);
    expect(caseOne.question).toBe("When does the heron fly?");
    expect(caseOne.expectation).toEqual({ kind: "cites", recordIds: ["rec-1"], pageIds: ["notes/heron.md"] });

    expect(() => buildAnswerEvalCase(rating, { question: "  ", expectation: { kind: "says-it-does-not-know" } })).toThrow("question");
    expect(() => buildAnswerEvalCase(rating, { question: "Q", expectation: { kind: "cites", recordIds: [], pageIds: [] } })).toThrow("cite");
    expect(() => buildAnswerEvalCase(rating, { question: "Q", expectation: { kind: "expected-answer", text: " " } })).toThrow("expected answer");
    expect(() => buildAnswerEvalCase(rating, { question: "Q", expectation: { kind: "other" } as never })).toThrow("right answer");
  });
});
