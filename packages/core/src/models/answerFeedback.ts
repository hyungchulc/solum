import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { getSettings } from "../settings/settings.js";

// A thumbs rating on an answer in a chat, kept in One DB only (issue #230). Nothing here is sent anywhere and
// models never see it. A rating can be turned into an `answer_eval` case and exported, on request, as JSONL.

const TABLE = `
CREATE TABLE IF NOT EXISTS answer_feedback (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  -- The conversation_turns row of the answer. Deleting the chat deletes the turn and, with it, this rating.
  turn_id INTEGER NOT NULL REFERENCES conversation_turns(id) ON DELETE CASCADE,
  rating TEXT NOT NULL CHECK (rating IN ('up', 'down')),
  reason TEXT,
  -- The model that wrote the answer, the task and the rules versions the turn recorded.
  model TEXT NOT NULL,
  task TEXT,
  rules TEXT,
  -- The model_usage and sent_requests rows of that call, when there were any.
  usage_id TEXT,
  sent_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (conversation_id, turn_id)
);
CREATE INDEX IF NOT EXISTS idx_answer_feedback_rating ON answer_feedback(rating, updated_at);
`;

export const FEEDBACK_RATINGS = ["up", "down"] as const;
export type FeedbackRating = typeof FEEDBACK_RATINGS[number];

/** Why an answer was rated down. One of these fixed choices, never text the user wrote. */
export const FEEDBACK_REASONS = ["wrong", "not-from-my-notes", "missed-the-point", "too-long", "other"] as const;
export type FeedbackReason = typeof FEEDBACK_REASONS[number];

export interface NewFeedback {
  conversationId: string;
  /** The `conversation_turns.id` of the answer. */
  turnId: number;
  rating: FeedbackRating;
  /** Only with a down rating. Cleared on an up rating. */
  reason?: FeedbackReason;
  model: string;
  task?: string;
  /** The versions of the user's rules that the turn recorded. */
  rules?: number[];
  usageId?: string;
  sentId?: string;
}

export interface AnswerFeedback {
  id: string;
  conversationId: string;
  turnId: number;
  rating: FeedbackRating;
  reason?: FeedbackReason;
  model: string;
  task?: string;
  rules?: number[];
  usageId?: string;
  sentId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface FeedbackFilter {
  conversationId?: string;
  rating?: FeedbackRating;
  reason?: FeedbackReason;
}

export type AnswerEvalExpectation =
  /** The answer must cite this record or this memory page. */
  | { kind: "cites"; recordIds: string[]; pageIds: string[] }
  /** The answer must say that it does not know. */
  | { kind: "says-it-does-not-know" }
  /** The answer the user says was right. */
  | { kind: "expected-answer"; text: string };

export const EXPECTATION_KINDS = ["cites", "says-it-does-not-know", "expected-answer"] as const;

/** One saved case for the `answer_eval` job, made from a rated answer the user chose to keep. */
export interface AnswerEvalCase {
  version: 1;
  id: string;
  createdAt: string;
  question: string;
  /** The record and memory page ids that the answer cited at that moment. */
  cited: { recordIds: string[]; pageIds: string[] };
  model: string;
  task?: string;
  rules?: number[];
  expectation: AnswerEvalExpectation;
  /** Where it came from. The case keeps its own copy, so it stays when the chat is deleted. */
  source: { feedbackId: string; conversationId: string; turnId: number; rating: FeedbackRating; reason?: FeedbackReason };
}

export interface EvalCaseDetail {
  question: string;
  /** Record ids and memory page ids the answer cited. */
  citedRecords?: readonly string[];
  citedPages?: readonly string[];
  expectation: AnswerEvalExpectation;
}

type Row = Record<string, unknown>;
const MAX_MODEL = 200, MAX_ID = 500;

const textOf = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
};

function ruleVersions(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const versions = value.filter((item): item is number => Number.isInteger(item) && item >= 0);
  return versions.length ? versions : undefined;
}

function toFeedback(row: Row): AnswerFeedback {
  return {
    id: row.id as string, conversationId: row.conversation_id as string, turnId: row.turn_id as number,
    rating: row.rating as FeedbackRating, ...(row.reason !== null && { reason: row.reason as FeedbackReason }),
    model: row.model as string, ...(row.task !== null && { task: row.task as string }),
    ...(row.rules !== null && { rules: JSON.parse(row.rules as string) as number[] }),
    ...(row.usage_id !== null && { usageId: row.usage_id as string }), ...(row.sent_id !== null && { sentId: row.sent_id as string }),
    createdAt: row.created_at as string, updatedAt: row.updated_at as string,
  };
}

function validRating(value: unknown): value is FeedbackRating {
  return (FEEDBACK_RATINGS as readonly unknown[]).includes(value);
}

function validReason(value: unknown): value is FeedbackReason {
  return (FEEDBACK_REASONS as readonly unknown[]).includes(value);
}

/**
 * Ratings of answers in Home chats. Each answer has at most one: rating it again replaces the earlier one.
 * The table has a foreign key to `conversation_turns`, so deleting a chat deletes its ratings with it.
 */
export class AnswerFeedbackStore {
  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(TABLE);
  }

  /** Rates an answer, or replaces its rating. */
  rate(input: NewFeedback): AnswerFeedback {
    if (!validRating(input.rating)) throw new TypeError("A rating is up or down.");
    if (input.rating === "down" && input.reason !== undefined && !validReason(input.reason)) {
      throw new TypeError(`The reason must be one of: ${FEEDBACK_REASONS.join(", ")}.`);
    }
    if (!Number.isInteger(input.turnId) || input.turnId <= 0) throw new TypeError("The turn must be a turn of a chat.");
    const conversationId = textOf(input.conversationId, MAX_ID);
    const model = textOf(input.model, MAX_MODEL);
    if (!conversationId) throw new TypeError("The conversation must be a chat id.");
    if (!model) throw new TypeError("The answer must name its model.");
    const reason = input.rating === "down" && input.reason !== undefined ? input.reason : null;
    const task = textOf(input.task, 100) ?? null;
    const rules = ruleVersions(input.rules);
    const usageId = textOf(input.usageId, MAX_ID) ?? null;
    const sentId = textOf(input.sentId, MAX_ID) ?? null;
    const at = this.now().toISOString();
    this.db.sqlite.prepare(`INSERT INTO answer_feedback (id, conversation_id, turn_id, rating, reason, model, task, rules, usage_id, sent_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (conversation_id, turn_id) DO UPDATE SET rating = excluded.rating, reason = excluded.reason, model = excluded.model,
        task = excluded.task, rules = excluded.rules, usage_id = excluded.usage_id, sent_id = excluded.sent_id, updated_at = excluded.updated_at`)
      .run(randomUUID(), conversationId, input.turnId, input.rating, reason, model, task, rules ? JSON.stringify(rules) : null, usageId, sentId, at, at);
    return this.get(conversationId, input.turnId)!;
  }

  get(conversationId: string, turnId: number): AnswerFeedback | undefined {
    const row = this.db.sqlite.prepare("SELECT * FROM answer_feedback WHERE conversation_id = ? AND turn_id = ?").get(conversationId, turnId);
    return row ? toFeedback(row) : undefined;
  }

  getById(id: string): AnswerFeedback | undefined {
    const row = this.db.sqlite.prepare("SELECT * FROM answer_feedback WHERE id = ?").get(id);
    return row ? toFeedback(row) : undefined;
  }

  /** Newest rating first. */
  list(filter: FeedbackFilter = {}): AnswerFeedback[] {
    const parts: [string, string][] = [];
    if (filter.conversationId !== undefined) parts.push(["conversation_id = ?", filter.conversationId]);
    if (filter.rating !== undefined) parts.push(["rating = ?", filter.rating]);
    if (filter.reason !== undefined) parts.push(["reason = ?", filter.reason]);
    const where = parts.length ? "WHERE " + parts.map(([clause]) => clause).join(" AND ") : "";
    return this.db.sqlite.prepare(`SELECT * FROM answer_feedback ${where} ORDER BY updated_at DESC, rowid DESC`).all(...parts.map(([, value]) => value)).map(toFeedback);
  }

  /** Removes the rating of one answer. */
  remove(conversationId: string, turnId: number): boolean {
    return Number(this.db.sqlite.prepare("DELETE FROM answer_feedback WHERE conversation_id = ? AND turn_id = ?").run(conversationId, turnId).changes) > 0;
  }

  /** The foreign key does this too when a chat is deleted; here for a caller that removes the rows itself. */
  deleteForConversation(conversationId: string): number {
    return Number(this.db.sqlite.prepare("DELETE FROM answer_feedback WHERE conversation_id = ?").run(conversationId).changes);
  }

  /**
   * The chosen ratings as one JSON object per line, with OpenTelemetry GenAI attribute names, for a local
   * observability tool. It returns a string and writes nothing itself. The words of the question and the answer
   * are included only when `privacy.keepSentText` is on (or `keepSentText` is passed as true).
   */
  exportJsonl(ids: readonly string[], { keepSentText }: { keepSentText?: boolean } = {}): string {
    const words = keepSentText ?? getSettings(this.db).privacy.keepSentText;
    const select = this.db.sqlite.prepare(`SELECT f.*, u.input_tokens, u.output_tokens, u.usage_source, t.message, t.reply
      FROM answer_feedback f
      LEFT JOIN model_usage u ON u.id = f.usage_id
      LEFT JOIN conversation_turns t ON t.id = f.turn_id AND t.conversation_id = f.conversation_id
      WHERE f.id = ?`);
    const lines: string[] = [];
    for (const id of ids) {
      const row = select.get(id) as Row | undefined;
      if (!row) continue;
      const feedback = toFeedback(row);
      const attributes: Record<string, string | number | boolean | number[] | { role: string; content: string }[]> = {
        "gen_ai.operation.name": "chat",
        "gen_ai.request.model": feedback.model,
        "solum.feedback.rating": feedback.rating,
      };
      if (feedback.task !== undefined) attributes["solum.task"] = feedback.task;
      if (feedback.reason !== undefined) attributes["solum.feedback.reason"] = feedback.reason;
      if (feedback.rules?.length) attributes["solum.rules.versions"] = feedback.rules;
      if (feedback.usageId !== undefined) attributes["solum.model_usage.id"] = feedback.usageId;
      if (feedback.sentId !== undefined) attributes["solum.sent_request.id"] = feedback.sentId;
      if (typeof row.input_tokens === "number") attributes["gen_ai.usage.input_tokens"] = row.input_tokens;
      if (typeof row.output_tokens === "number") attributes["gen_ai.usage.output_tokens"] = row.output_tokens;
      if (typeof row.usage_source === "string") attributes["solum.usage.source"] = row.usage_source;
      if (words) {
        if (typeof row.message === "string") attributes["gen_ai.input.messages"] = [{ role: "user", content: row.message }];
        if (typeof row.reply === "string") attributes["gen_ai.output.messages"] = [{ role: "assistant", content: row.reply }];
      }
      lines.push(JSON.stringify({ timestamp: feedback.updatedAt, attributes }));
    }
    return lines.length ? lines.join("\n") + "\n" : "";
  }
}

/** Turns a rated answer into an `answer_eval` case. The case keeps its own copy of the question and expectation. */
export function buildAnswerEvalCase(feedback: AnswerFeedback, detail: EvalCaseDetail, now: () => Date = () => new Date()): AnswerEvalCase {
  const question = textOf(detail.question, 10_000);
  if (!question) throw new TypeError("An eval case needs the question.");
  const unique = (values: readonly string[] | undefined) => [...new Set((values ?? []).map((value) => textOf(value, MAX_ID)).filter((value): value is string => !!value))];
  const cited = { recordIds: unique(detail.citedRecords), pageIds: unique(detail.citedPages) };
  const expectation = detail.expectation;
  if (!expectation || !(EXPECTATION_KINDS as readonly string[]).includes(expectation.kind)) throw new TypeError("An eval case needs what a right answer must do.");
  let checked: AnswerEvalExpectation;
  if (expectation.kind === "cites") {
    const recordIds = unique(expectation.recordIds), pageIds = unique(expectation.pageIds);
    if (!recordIds.length && !pageIds.length) throw new TypeError("A case that must cite something needs a record or a page.");
    checked = { kind: "cites", recordIds, pageIds };
  } else if (expectation.kind === "expected-answer") {
    const text = textOf(expectation.text, 20_000);
    if (!text) throw new TypeError("A case with an expected answer needs its text.");
    checked = { kind: "expected-answer", text };
  } else {
    checked = { kind: "says-it-does-not-know" };
  }
  return {
    version: 1, id: randomUUID(), createdAt: now().toISOString(), question, cited, model: feedback.model,
    ...(feedback.task !== undefined && { task: feedback.task }), ...(feedback.rules?.length && { rules: feedback.rules }),
    expectation: checked,
    source: { feedbackId: feedback.id, conversationId: feedback.conversationId, turnId: feedback.turnId, rating: feedback.rating, ...(feedback.reason !== undefined && { reason: feedback.reason }) },
  };
}
