import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Conversations, type NewTurn } from "../db/conversations.js";
import { OneDb } from "../db/oneDb.js";
import { beginIncognito, endIncognito } from "../incognito/session.js";
import { updateSettings } from "../settings/settings.js";
import { AnswerFeedbackStore, buildAnswerEvalCase, FEEDBACK_REASONS, type NewFeedback } from "./answerFeedback.js";
import type { Routing } from "./routing.js";

let dir: string, db: OneDb, conversations: Conversations, store: AnswerFeedbackStore, workspace: string;
const now = { at: new Date("2026-12-29T05:00:00.000Z") };
const clock = () => now.at;

const routing = (task: Routing["task"] = "chat"): Routing => ({ task, reason: "Chosen by you.", skipped: [] });

function chat(question = "When does the heron fly?", answer = "The heron flies on Friday.", model = "claude", extra: Partial<Pick<NewTurn, "routing" | "rules">> = {}) {
  conversations.add(undefined, { message: question, reply: answer, modelUsed: model, onDevice: false, context: [], files: [], ...extra });
  const conversation = conversations.list()[0]!;
  const turnId = (db.sqlite.prepare("SELECT max(id) AS id FROM conversation_turns WHERE conversation_id = ?").get(conversation.id) as { id: number }).id;
  return { conversationId: conversation.id, turnId };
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
  it("is not taken while Solum is incognito", () => {
    const { conversationId, turnId } = chat();
    beginIncognito(db, true);
    expect(() => store.rate({ conversationId, turnId, rating: "up" })).toThrow("Solum is incognito");
    endIncognito(db);
    expect(store.list()).toEqual([]);
    expect(store.rate({ conversationId, turnId, rating: "up" }).rating).toBe("up");
  });

  it("keeps a thumbs up or down on an answer and survives a restart", () => {
    const { conversationId, turnId } = chat();
    const up = store.rate({ conversationId, turnId, rating: "up" });
    expect(up).toMatchObject({ conversationId, turnId, rating: "up", model: "claude", createdAt: now.at.toISOString(), updatedAt: now.at.toISOString() });
    expect(up.reason).toBeUndefined();
    expect(up.task).toBeUndefined();
    expect(up.rules).toBeUndefined();
    expect(up).not.toHaveProperty("usageId");
    expect(up).not.toHaveProperty("sentId");
    expect(store.get(conversationId, turnId)).toEqual(up);

    // Rating the same answer again replaces it; a reason belongs to a down rating only.
    now.at = new Date("2026-12-29T05:01:00.000Z");
    const down = store.rate({ conversationId, turnId, rating: "down", reason: "not-from-my-notes" });
    expect(down.id).toBe(up.id);
    expect(down).toMatchObject({ rating: "down", reason: "not-from-my-notes", createdAt: up.createdAt, updatedAt: now.at.toISOString() });
    expect(store.list()).toHaveLength(1);
    const again = store.rate({ conversationId, turnId, rating: "up", reason: "wrong" });
    expect(again.rating).toBe("up");
    expect(again.reason).toBeUndefined();

    // Close and open the workspace again: the rating is still there.
    store.rate({ conversationId, turnId, rating: "down", reason: "wrong" });
    const saved = store.get(conversationId, turnId)!;
    db.close();
    db = new OneDb({ workspaceDir: workspace });
    const reopened = new AnswerFeedbackStore(db, clock);
    expect(reopened.get(conversationId, turnId)).toEqual(saved);
  });

  it("derives model, task and rules from the rated turn and never from the caller", () => {
    const { conversationId, turnId } = chat("Write a sort", "Here is a sort.", "codex", { routing: routing("coding"), rules: [2] });
    const forged = store.rate({
      conversationId, turnId, rating: "up",
      model: "forged-model", task: "forged-task", rules: [999], usageId: "forged-usage", sentId: "forged-sent",
    } as unknown as NewFeedback);
    expect(forged).toMatchObject({ conversationId, turnId, model: "codex", task: "coding", rules: [2] });
    expect(forged).not.toHaveProperty("usageId");
    expect(forged).not.toHaveProperty("sentId");
    expect(store.getById(forged.id)).toEqual(forged);

    // A turn without routing or rules keeps the rating without them; unknown task names and bad rule entries are dropped.
    const plain = chat("A plain question", "A plain answer", "claude");
    expect(store.rate({ ...plain, rating: "up" })).toMatchObject({ model: "claude" });
    expect(store.get(plain.conversationId, plain.turnId)!.task).toBeUndefined();
    expect(store.get(plain.conversationId, plain.turnId)!.rules).toBeUndefined();
    const odd = chat("Odd routing", "Odd answer", "claude", { routing: { task: "nonsense", reason: "x", skipped: [] } as unknown as Routing, rules: [3, -1, 1.5, 2.5] as unknown as number[] });
    const oddRating = store.rate({ ...odd, rating: "down", reason: "wrong" });
    expect(oddRating.task).toBeUndefined();
    expect(oddRating.rules).toEqual([3]);
  });

  it("refuses a rating that is not a fixed choice, not a real answer, or not of that chat", () => {
    const one = chat("Chat one", "Answer one");
    const two = chat("Chat two", "Answer two");
    expect(() => store.rate({ conversationId: one.conversationId, turnId: one.turnId, rating: "meh" as never })).toThrow("up or down");
    expect(() => store.rate({ conversationId: one.conversationId, turnId: one.turnId, rating: "down", reason: "too vague" as never })).toThrow(FEEDBACK_REASONS.join(", "));
    expect(() => store.rate({ conversationId: one.conversationId, turnId: 0, rating: "up" })).toThrow("turn");
    expect(() => store.rate({ conversationId: "", turnId: one.turnId, rating: "up" })).toThrow("chat id");
    expect(() => store.rate({ conversationId: one.conversationId, turnId: 9999, rating: "up" })).toThrow("not an answer");
    // The turn exists, but in the other chat: refused, and nothing is kept under either chat.
    expect(() => store.rate({ conversationId: two.conversationId, turnId: one.turnId, rating: "up" })).toThrow("not an answer");
    // A turn with no written answer cannot be rated.
    const blank = chat("No answer yet", "");
    expect(() => store.rate({ ...blank, rating: "down", reason: "wrong" })).toThrow("no answer");
    expect(store.list()).toHaveLength(0);
    for (const reason of FEEDBACK_REASONS) {
      expect(store.rate({ conversationId: one.conversationId, turnId: one.turnId, rating: "down", reason }).reason).toBe(reason);
    }
  });

  it("keeps one rating per turn, bound to its own chat, and follows the chat when it is deleted", () => {
    const one = chat("Chat one", "Answer one");
    const two = chat("Chat two", "Answer two");
    const rating = store.rate({ conversationId: one.conversationId, turnId: one.turnId, rating: "down", reason: "wrong" });
    expect(() => store.rate({ conversationId: two.conversationId, turnId: one.turnId, rating: "up" })).toThrow("not an answer");
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM answer_feedback WHERE turn_id = ?").get(one.turnId)).toEqual({ n: 1 });
    // Deleting the other chat leaves this rating and its turn alone; no orphan appears for the other chat.
    expect(conversations.delete(two.conversationId)).toBe(true);
    expect(store.get(one.conversationId, one.turnId)).toEqual(rating);
    expect(store.list().map(({ id }) => id)).toEqual([rating.id]);
    // Deleting the owning chat deletes the turn and, with it, the rating.
    expect(conversations.delete(one.conversationId)).toBe(true);
    expect(store.list()).toHaveLength(0);
    expect(db.sqlite.prepare("SELECT COUNT(*) AS n FROM answer_feedback").get()).toEqual({ n: 0 });
  });

  it("lists, filters and removes ratings, newest first", () => {
    const first = chat("First question");
    const second = chat("Second question");
    const third = chat("Third question");
    now.at = new Date("2026-12-29T05:00:00.000Z"); const a = store.rate({ ...first, rating: "up" });
    now.at = new Date("2026-12-29T05:02:00.000Z"); const b = store.rate({ ...second, rating: "down", reason: "too-long" });
    now.at = new Date("2026-12-29T05:03:00.000Z"); const c = store.rate({ ...third, rating: "down", reason: "wrong" });
    expect(store.list().map(({ id }) => id)).toEqual([c.id, b.id, a.id]);
    expect(store.list({ rating: "down" }).map(({ id }) => id)).toEqual([c.id, b.id]);
    expect(store.list({ reason: "wrong" }).map(({ id }) => id)).toEqual([c.id]);
    expect(store.list({ conversationId: first.conversationId }).map(({ id }) => id)).toEqual([a.id]);
    expect(store.remove(first.conversationId, first.turnId)).toBe(true);
    expect(store.remove(first.conversationId, first.turnId)).toBe(false);
    expect(store.getById(a.id)).toBeUndefined();
    expect(store.list()).toHaveLength(2);
    expect(store.deleteForConversation(second.conversationId)).toBe(1);
    expect(store.list().map(({ id }) => id)).toEqual([c.id]);
  });

  it("deletes the ratings of a chat when the chat is deleted, and only those", () => {
    const one = chat("Chat one");
    const two = chat("Chat two");
    store.rate({ ...one, rating: "down", reason: "wrong" });
    store.rate({ ...two, rating: "up" });
    expect(store.list()).toHaveLength(2);
    expect(conversations.delete(one.conversationId)).toBe(true);
    expect(store.get(one.conversationId, one.turnId)).toBeUndefined();
    expect(store.list().map(({ conversationId }) => conversationId)).toEqual([two.conversationId]);
    expect(store.deleteForConversation(two.conversationId)).toBe(1);
    expect(store.list()).toHaveLength(0);
  });

  it("exports chosen ratings as JSONL with OpenTelemetry GenAI names, no unverified ids, and words only while the setting is on", () => {
    const { conversationId, turnId } = chat("SECRET QUESTION about the blue heron", "SECRET ANSWER on Friday", "claude", { routing: routing("chat"), rules: [3, 4] });
    const rating = store.rate({ conversationId, turnId, rating: "down", reason: "wrong" });
    const other = chat("Another question", "Another answer", "codex");
    const otherRating = store.rate({ ...other, rating: "up" });

    const hidden = store.exportJsonl([rating.id, otherRating.id]);
    expect(hidden.trim().split("\n")).toHaveLength(2);
    expect(hidden).not.toContain("SECRET");
    expect(hidden).not.toContain("gen_ai.input.messages");
    expect(hidden).not.toContain("gen_ai.output.messages");
    const trace = JSON.parse(hidden.split("\n")[0]!) as { timestamp: string; attributes: Record<string, unknown> };
    expect(trace.timestamp).toBe(rating.updatedAt);
    expect(trace.attributes).toEqual({
      "gen_ai.operation.name": "chat",
      "gen_ai.request.model": "claude",
      "solum.feedback.rating": "down",
      "solum.feedback.reason": "wrong",
      "solum.task": "chat",
      "solum.rules.versions": [3, 4],
    });
    // No token counts or trace ids: a rating has no durable link to a model_usage or sent_requests row.
    expect(hidden).not.toContain("gen_ai.usage");
    expect(hidden).not.toContain("solum.model_usage");
    expect(hidden).not.toContain("solum.sent_request");
    expect(JSON.parse(hidden.split("\n")[1]!).attributes).not.toHaveProperty("solum.task");

    // Only the chosen ones, and without words while privacy.keepSentText is off.
    expect(store.exportJsonl([rating.id]).trim().split("\n")).toHaveLength(1);
    expect(store.exportJsonl([rating.id])).not.toContain("SECRET");
    // The option can narrow, never widen: an explicit true does not add words while the setting is off.
    expect(store.exportJsonl([rating.id], { keepSentText: true })).not.toContain("SECRET");
    expect(store.exportJsonl(["missing-id"])).toBe("");

    // Turning the setting on adds the words; an explicit false still leaves them out. It writes no file itself.
    updateSettings(db, { privacy: { keepSentText: true } });
    const shown = store.exportJsonl([rating.id, otherRating.id]);
    expect(shown).toContain("SECRET QUESTION about the blue heron");
    expect(shown).toContain("SECRET ANSWER on Friday");
    const withWords = JSON.parse(shown.split("\n")[0]!) as { attributes: Record<string, unknown> };
    expect(withWords.attributes["gen_ai.input.messages"]).toEqual([{ role: "user", content: "SECRET QUESTION about the blue heron" }]);
    expect(withWords.attributes["gen_ai.output.messages"]).toEqual([{ role: "assistant", content: "SECRET ANSWER on Friday" }]);
    expect(store.exportJsonl([rating.id], { keepSentText: false })).not.toContain("SECRET");
    updateSettings(db, { privacy: { keepSentText: false } });
    expect(store.exportJsonl([rating.id])).not.toContain("SECRET");
    expect(store.exportJsonl([rating.id], { keepSentText: true })).not.toContain("SECRET");
  });

  it("exports from a fresh workspace that has no model_usage table yet", () => {
    const fresh = mkdtempSync(join(tmpdir(), "solum-feedback-fresh-"));
    const freshDb = new OneDb({ workspaceDir: join(fresh, "workspace") });
    try {
      const conv = new Conversations(freshDb, clock);
      const s = new AnswerFeedbackStore(freshDb, clock);
      expect(freshDb.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'model_usage'").get()).toBeUndefined();
      conv.add(undefined, { message: "Fresh question", reply: "Fresh answer", modelUsed: "claude", onDevice: false, context: [], files: [] });
      const conversation = conv.list()[0]!;
      const turnId = (freshDb.sqlite.prepare("SELECT max(id) AS id FROM conversation_turns WHERE conversation_id = ?").get(conversation.id) as { id: number }).id;
      const rating = s.rate({ conversationId: conversation.id, turnId, rating: "up" });
      const out = s.exportJsonl([rating.id]);
      expect(out.trim().split("\n")).toHaveLength(1);
      expect(JSON.parse(out).attributes).toEqual({ "gen_ai.operation.name": "chat", "gen_ai.request.model": "claude", "solum.feedback.rating": "up" });
    } finally {
      freshDb.close();
      rmSync(fresh, { recursive: true, force: true });
    }
  });

  it("invalidates a rating when an imported answer changes in place, and refreshes metadata on an explicit new rating", () => {
    const chatId = "imported-chat-1";
    const turn = (reply: string, modelUsed: string, context: string[] = []) => ({ message: "Imported question", reply, modelUsed, context, files: [], createdAt: "2026-12-01T00:00:00.000Z" });
    conversations.bring(chatId, {
      from: "claude", id: "theirs-1", title: "Imported chat", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z",
      turns: [turn("OLD REPLY never rated", "claude-opus")],
    });
    const turnId = (db.sqlite.prepare("SELECT max(id) AS id FROM conversation_turns WHERE conversation_id = ?").get(chatId) as { id: number }).id;
    const rating = store.rate({ conversationId: chatId, turnId, rating: "up" });
    expect(rating).toMatchObject({ model: "claude-opus", rating: "up" });
    updateSettings(db, { privacy: { keepSentText: true } });
    expect(store.exportJsonl([rating.id])).toContain("OLD REPLY never rated");

    // The other app's export changes the answer of the same imported turn: same chat and turn id, new reply and model.
    conversations.bring(chatId, {
      from: "claude", id: "theirs-1", title: "Imported chat", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-02T00:00:00.000Z", here: 1,
      turns: [turn("NEW REPLY was never rated", "claude-sonnet")],
    });
    expect(db.sqlite.prepare("SELECT reply, model_used FROM conversation_turns WHERE id = ?").get(turnId)).toEqual({ reply: "NEW REPLY was never rated", model_used: "claude-sonnet" });
    // The old rating is no longer current: not shown, not listed and not exported against the new answer or old model.
    expect(store.get(chatId, turnId)).toBeUndefined();
    expect(store.getById(rating.id)).toBeUndefined();
    expect(store.list()).toHaveLength(0);
    expect(store.exportJsonl([rating.id])).toBe("");
    expect(store.exportJsonl([rating.id])).not.toContain("NEW REPLY was never rated");
    expect(store.exportJsonl([rating.id])).not.toContain("claude-opus");

    // An explicit new rating is about the answer as it is now: metadata and revision refresh, words are the new reply.
    const rerated = store.rate({ conversationId: chatId, turnId, rating: "down", reason: "wrong" });
    expect(rerated.id).toBe(rating.id);
    expect(rerated).toMatchObject({ model: "claude-sonnet", rating: "down", reason: "wrong" });
    expect(store.get(chatId, turnId)).toEqual(rerated);
    expect(store.list().map(({ id }) => id)).toEqual([rating.id]);
    const out = store.exportJsonl([rating.id]);
    expect(out).toContain("NEW REPLY was never rated");
    expect(out).not.toContain("OLD REPLY never rated");
    expect((JSON.parse(out) as { attributes: Record<string, unknown> }).attributes["gen_ai.request.model"]).toBe("claude-sonnet");
    // An import that only refreshes context or attached names, with the same reply and model, leaves the rating current.
    conversations.bring(chatId, {
      from: "claude", id: "theirs-1", title: "Imported chat", createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-03T00:00:00.000Z", here: 1,
      turns: [turn("NEW REPLY was never rated", "claude-sonnet", ["refreshed context"])],
    });
    expect(db.sqlite.prepare("SELECT context FROM conversation_turns WHERE id = ?").get(turnId)).toEqual({ context: JSON.stringify(["refreshed context"]) });
    expect(store.get(chatId, turnId)).toEqual(rerated);
    expect(store.exportJsonl([rating.id])).toContain("NEW REPLY was never rated");
  });

  it("makes an answer_eval case from a rated answer that keeps its own copy and refuses text over the limit", () => {
    const { conversationId, turnId } = chat("SECRET QUESTION about the blue heron", "Wrong answer", "claude", { routing: routing("chat"), rules: [5] });
    const rating = store.rate({ conversationId, turnId, rating: "down", reason: "wrong" });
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
    // The case copied the rules: changing the rating's array afterwards does not change the case.
    rating.rules!.push(99);
    expect(caseOne.rules).toEqual([5]);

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

    // Text over a limit is refused, not cut; the exact limit is accepted.
    expect(() => buildAnswerEvalCase(rating, { question: "q".repeat(10_001), expectation: { kind: "says-it-does-not-know" } })).toThrow("question");
    expect(buildAnswerEvalCase(rating, { question: "q".repeat(10_000), expectation: { kind: "says-it-does-not-know" } }).question).toHaveLength(10_000);
    expect(() => buildAnswerEvalCase(rating, { question: "Q", expectation: { kind: "expected-answer", text: "a".repeat(20_001) } })).toThrow("expected answer");
    expect(buildAnswerEvalCase(rating, { question: "Q", expectation: { kind: "expected-answer", text: "a".repeat(20_000) } }).expectation).toMatchObject({ text: "a".repeat(20_000) });
    expect(() => buildAnswerEvalCase(rating, { question: "Q", citedRecords: ["r".repeat(501)], expectation: { kind: "says-it-does-not-know" } })).toThrow("too long");
  });
});
