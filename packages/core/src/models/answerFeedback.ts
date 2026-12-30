import { createHash, randomUUID } from "node:crypto";
import { Conversations } from "../db/conversations.js";
import type { OneDb } from "../db/oneDb.js";
import { assertNotIncognito } from "../incognito/session.js";
import { getSettings } from "../settings/settings.js";
import { UsageLog } from "./usage.js";

// A thumbs rating on an answer in a chat, kept in One DB only (issue #230). Nothing here is sent anywhere and
// models never see it. A rating can be turned into an `answer_eval` case and exported, on request, as JSONL.

const TABLE = `
CREATE TABLE IF NOT EXISTS answer_feedback (
  id TEXT PRIMARY KEY,
  -- The chat that owns the rated turn. Both keys are checked together in one transaction before a rating is kept.
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  -- The conversation_turns row of the answer: one rating per turn. Deleting the chat deletes the turn and this row.
  turn_id INTEGER NOT NULL UNIQUE REFERENCES conversation_turns(id) ON DELETE CASCADE,
  rating TEXT NOT NULL CHECK (rating IN ('up', 'down')),
  reason TEXT,
  -- Copied from the rated turn when it was rated: the model that wrote the answer, the task of its routing and
  -- the rules versions it recorded. Never taken from the caller.
  model TEXT NOT NULL,
  task TEXT,
  rules TEXT,
  -- Hash of the answer as it was when rated (message, reply, model_used, routing, rules). A turn that changes
  -- afterwards (an imported chat refreshed in place) no longer matches, so its old rating is not current.
  answer_revision TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_answer_feedback_rating ON answer_feedback(rating, updated_at);
`;

export const FEEDBACK_RATINGS = ["up", "down"] as const;
export type FeedbackRating = typeof FEEDBACK_RATINGS[number];

/** Why an answer was rated down. One of these fixed choices, never text the user wrote. */
export const FEEDBACK_REASONS = ["wrong", "not-from-my-notes", "missed-the-point", "too-long", "other"] as const;
export type FeedbackReason = typeof FEEDBACK_REASONS[number];

const MODEL_TASKS = ["chat", "quick_lookup", "analysis", "coding"] as const;

export interface NewFeedback {
  /** The chat the turn belongs to. A turn of another chat is refused. */
  conversationId: string;
  /** The `conversation_turns.id` of the answer. It must exist in that chat and have a written answer. */
  turnId: number;
  rating: FeedbackRating;
  /** Only with a down rating. Cleared on an up rating. */
  reason?: FeedbackReason;
}

export interface AnswerFeedback {
  id: string;
  conversationId: string;
  turnId: number;
  rating: FeedbackRating;
  reason?: FeedbackReason;
  /** From the rated turn: the model that wrote it (`model_used`). */
  model: string;
  /** From the rated turn's routing, when it has a known task. */
  task?: string;
  /** From the rated turn: the versions of the user's rules that the answer was written with. */
  rules?: number[];
  /** The call that wrote it, in `model_usage`. What went out for it is in `sent_requests` under the same id. */
  usageId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RatedAnswer extends AnswerFeedback {
  /** The title of its chat. */
  chat: string;
  question: string;
  answer: string;
  context: string[];
  /** The memory pages that went along, by path. Empty for an answer from before Solum wrote that down. */
  pages: string[];
  onDevice: boolean;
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
export const MAX_QUESTION = 10_000;
const MAX_EXPECTED_ANSWER = 20_000;

function ruleVersions(value: unknown): number[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const versions = value.filter((item): item is number => Number.isInteger(item) && item >= 0);
  return versions.length ? versions : undefined;
}

/** A turn's routing is JSON text written with the turn. Only a known task name is kept from it. */
function taskOf(routing: unknown): string | undefined {
  if (typeof routing !== "string") return undefined;
  try {
    const parsed = JSON.parse(routing) as unknown;
    const task = (parsed as { task?: unknown } | null)?.task;
    return (MODEL_TASKS as readonly unknown[]).includes(task) ? task as string : undefined;
  } catch {
    return undefined;
  }
}

function rulesOf(rules: unknown): number[] | undefined {
  if (typeof rules !== "string") return undefined;
  try {
    return ruleVersions(JSON.parse(rules) as unknown);
  } catch {
    return undefined;
  }
}

/**
 * The identity of an answer as it is written in its turn. An imported chat refreshed in place keeps its turn id
 * but can change the reply or the model, so the hash changes with it and an older rating stops matching.
 */
function revisionOf(turn: { message: unknown; reply: unknown; model_used: unknown; routing: unknown; rules: unknown }): string {
  return createHash("sha256")
    .update(JSON.stringify([turn.message ?? null, turn.reply ?? null, turn.model_used ?? null, turn.routing ?? null, turn.rules ?? null]))
    .digest("hex");
}

const SELECT = `SELECT f.*, t.message AS turn_message, t.reply AS turn_reply, t.model_used AS turn_model, t.routing AS turn_routing, t.rules AS turn_rules, t.usage_id AS turn_usage
  FROM answer_feedback f LEFT JOIN conversation_turns t ON t.id = f.turn_id AND t.conversation_id = f.conversation_id`;

/** A rating is current only while its answer is the one that was rated. A changed or missing turn invalidates it. */
function isCurrent(row: Row): boolean {
  if (typeof row.turn_reply !== "string" || typeof row.turn_message !== "string") return false;
  return revisionOf({ message: row.turn_message, reply: row.turn_reply, model_used: row.turn_model, routing: row.turn_routing, rules: row.turn_rules }) === row.answer_revision;
}

function toFeedback(row: Row): AnswerFeedback {
  return {
    id: row.id as string, conversationId: row.conversation_id as string, turnId: row.turn_id as number,
    rating: row.rating as FeedbackRating, ...(row.reason !== null && { reason: row.reason as FeedbackReason }),
    model: row.model as string, ...(row.task !== null && { task: row.task as string }),
    ...(row.rules !== null && { rules: JSON.parse(row.rules as string) as number[] }), ...(typeof row.turn_usage === "string" && { usageId: row.turn_usage }),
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
 * A rating is only kept for a turn of the chat it names, in the same transaction as the check, and the table
 * has keys to the chat and to `conversation_turns`, so deleting a chat deletes its ratings with it.
 */
export class AnswerFeedbackStore {
  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    // The turns that the ratings belong to.
    new Conversations(db);
    db.sqlite.exec(TABLE);
  }

  /** Rates an answer, or replaces its rating. Model, task and rules come from the turn itself. */
  rate(input: NewFeedback): AnswerFeedback {
    if (!validRating(input.rating)) throw new TypeError("A rating is up or down.");
    if (input.rating === "down" && input.reason !== undefined && !validReason(input.reason)) {
      throw new TypeError(`The reason must be one of: ${FEEDBACK_REASONS.join(", ")}.`);
    }
    if (!Number.isInteger(input.turnId) || input.turnId <= 0) throw new TypeError("The turn must be a turn of a chat.");
    const conversationId = typeof input.conversationId === "string" ? input.conversationId.trim() : "";
    if (!conversationId) throw new TypeError("The conversation must be a chat id.");
    const reason = input.rating === "down" && input.reason !== undefined ? input.reason : null;
    const at = this.now().toISOString();
    return this.db.transaction(() => {
      assertNotIncognito(this.db);
      // The answer must be a turn of this same chat, with a reply that was actually written. Checked in the
      // same step as the write, so a deleted chat or another chat's turn cannot be rated.
      const turn = this.db.sqlite.prepare("SELECT message, model_used, reply, routing, rules FROM conversation_turns WHERE id = ? AND conversation_id = ?")
        .get(input.turnId, conversationId) as Row | undefined;
      if (!turn) throw new TypeError("The turn is not an answer of that chat.");
      if (typeof turn.reply !== "string" || !turn.reply.trim()) throw new TypeError("The turn has no answer to rate.");
      const model = typeof turn.model_used === "string" && turn.model_used.trim() ? turn.model_used.trim().slice(0, MAX_MODEL) : "unknown";
      const task = taskOf(turn.routing) ?? null;
      const rules = rulesOf(turn.rules);
      const revision = revisionOf({ message: turn.message, reply: turn.reply, model_used: turn.model_used, routing: turn.routing, rules: turn.rules });
      // An explicit rating is about the answer as it is now: it refreshes the metadata and the revision as well.
      this.db.sqlite.prepare(`INSERT INTO answer_feedback (id, conversation_id, turn_id, rating, reason, model, task, rules, answer_revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (turn_id) DO UPDATE SET rating = excluded.rating, reason = excluded.reason, model = excluded.model, task = excluded.task, rules = excluded.rules, answer_revision = excluded.answer_revision, updated_at = excluded.updated_at`)
        .run(randomUUID(), conversationId, input.turnId, input.rating, reason, model, task, rules ? JSON.stringify(rules) : null, revision, at, at);
      return this.get(conversationId, input.turnId)!;
    });
  }

  /** Undefined when the rating is not there, or its answer has changed since it was rated. */
  get(conversationId: string, turnId: number): AnswerFeedback | undefined {
    const row = this.db.sqlite.prepare(`${SELECT} WHERE f.conversation_id = ? AND f.turn_id = ?`).get(conversationId, turnId);
    return row && isCurrent(row) ? toFeedback(row) : undefined;
  }

  /** Undefined when the rating is not there, or its answer has changed since it was rated. */
  getById(id: string): AnswerFeedback | undefined {
    const row = this.db.sqlite.prepare(`${SELECT} WHERE f.id = ?`).get(id);
    return row && isCurrent(row) ? toFeedback(row) : undefined;
  }

  /** Newest rating first. Ratings whose answer has changed since are left out. */
  list(filter: FeedbackFilter = {}): AnswerFeedback[] {
    const parts: [string, string][] = [];
    if (filter.conversationId !== undefined) parts.push(["f.conversation_id = ?", filter.conversationId]);
    if (filter.rating !== undefined) parts.push(["f.rating = ?", filter.rating]);
    if (filter.reason !== undefined) parts.push(["f.reason = ?", filter.reason]);
    const where = parts.length ? "WHERE " + parts.map(([clause]) => clause).join(" AND ") : "";
    return this.db.sqlite.prepare(`${SELECT} ${where} ORDER BY f.updated_at DESC, f.rowid DESC`).all(...parts.map(([, value]) => value))
      .filter(isCurrent).map(toFeedback);
  }

  /** With what was asked and answered, and what the answer was made from, so that the user sees what went wrong. Newest rating first. */
  review(filter: FeedbackFilter = {}): RatedAnswer[] {
    const turn = this.db.sqlite.prepare("SELECT t.message, t.reply, t.context, t.pages, t.on_device, c.title FROM conversation_turns t JOIN conversations c ON c.id = t.conversation_id WHERE t.id = ?");
    return this.list(filter).map((feedback) => {
      const row = turn.get(feedback.turnId)!;
      return {
        ...feedback, chat: row.title as string, question: row.message as string, answer: row.reply as string, context: JSON.parse(row.context as string) as string[],
        pages: row.pages === null ? [] : JSON.parse(row.pages as string) as string[], onDevice: row.on_device === 1,
      };
    });
  }

  /** Removes the rating of one answer. */
  remove(conversationId: string, turnId: number): boolean {
    return this.db.transaction(() => {
      assertNotIncognito(this.db);
      return Number(this.db.sqlite.prepare("DELETE FROM answer_feedback WHERE conversation_id = ? AND turn_id = ?").run(conversationId, turnId).changes) > 0;
    });
  }

  /** The foreign key does this too when a chat is deleted; here for a caller that removes the rows itself. */
  deleteForConversation(conversationId: string): number {
    return Number(this.db.sqlite.prepare("DELETE FROM answer_feedback WHERE conversation_id = ?").run(conversationId).changes);
  }

  /**
   * The chosen ratings as one JSON object per line, with OpenTelemetry GenAI attribute names, for a local
   * observability tool. It returns a string and writes nothing itself. A rating whose answer has changed
   * since it was rated is skipped rather than exported against the new answer. Only values recorded on the
   * rating, its turn and the call that wrote the answer are written, and token counts only when the provider
   * reported them. The words of the question and the answer are included only when
   * `privacy.keepSentText` is on: passing `keepSentText: false` leaves them out even then, and `true` never
   * adds them while it is off.
   */
  exportJsonl(ids: readonly string[], { keepSentText }: { keepSentText?: boolean } = {}): string {
    const words = getSettings(this.db).privacy.keepSentText === true && keepSentText !== false;
    const select = this.db.sqlite.prepare(`${SELECT} WHERE f.id = ?`);
    new UsageLog(this.db);
    const usage = this.db.sqlite.prepare("SELECT usage_source, input_tokens, output_tokens FROM model_usage WHERE id = ?");
    const lines: string[] = [];
    for (const id of ids) {
      const row = select.get(id) as Row | undefined;
      // A rating whose answer has changed since (an imported chat refreshed in place) is not exported: its old
      // model and reason would otherwise be attached to text that was never rated.
      if (!row || !isCurrent(row)) continue;
      const feedback = toFeedback(row);
      const attributes: Record<string, string | number | boolean | number[] | { role: string; content: string }[]> = {
        "gen_ai.operation.name": "chat",
        "gen_ai.request.model": feedback.model,
        "solum.feedback.rating": feedback.rating,
      };
      if (feedback.task !== undefined) attributes["solum.task"] = feedback.task;
      if (feedback.reason !== undefined) attributes["solum.feedback.reason"] = feedback.reason;
      if (feedback.rules?.length) attributes["solum.rules.versions"] = [...feedback.rules];
      const call = feedback.usageId === undefined ? undefined : usage.get(feedback.usageId);
      if (call?.usage_source === "measured") {
        attributes["gen_ai.usage.input_tokens"] = call.input_tokens as number;
        attributes["gen_ai.usage.output_tokens"] = call.output_tokens as number;
      }
      if (words) {
        if (typeof row.turn_message === "string") attributes["gen_ai.input.messages"] = [{ role: "user", content: row.turn_message }];
        if (typeof row.turn_reply === "string") attributes["gen_ai.output.messages"] = [{ role: "assistant", content: row.turn_reply }];
      }
      lines.push(JSON.stringify({ timestamp: feedback.updatedAt, attributes }));
    }
    return lines.length ? lines.join("\n") + "\n" : "";
  }
}

const unique = (values: readonly string[] | undefined, what: string) => {
  const seen = new Set<string>();
  for (const value of Array.isArray(values) ? values : []) {
    if (typeof value !== "string") continue;
    const id = value.trim();
    if (!id) continue;
    if (id.length > MAX_ID) throw new TypeError(`${what} is too long for an eval case (at most ${MAX_ID} characters).`);
    seen.add(id);
  }
  return [...seen];
};

/** What a right answer must do, with only what is known of it. */
export function checkedExpectation(expectation: AnswerEvalExpectation): AnswerEvalExpectation {
  if (!expectation || !(EXPECTATION_KINDS as readonly string[]).includes(expectation.kind)) throw new TypeError("An eval case needs what a right answer must do.");
  let checked: AnswerEvalExpectation;
  if (expectation.kind === "cites") {
    const recordIds = unique(expectation.recordIds, "A record id"), pageIds = unique(expectation.pageIds, "A page id");
    if (!recordIds.length && !pageIds.length) throw new TypeError("A case that must cite something needs a record or a page.");
    checked = { kind: "cites", recordIds, pageIds };
  } else if (expectation.kind === "expected-answer") {
    if (typeof expectation.text !== "string" || !expectation.text.trim()) throw new TypeError("A case with an expected answer needs its text.");
    const text = expectation.text.trim();
    if (text.length > MAX_EXPECTED_ANSWER) throw new TypeError(`The expected answer is too long for an eval case (at most ${MAX_EXPECTED_ANSWER} characters).`);
    checked = { kind: "expected-answer", text };
  } else {
    checked = { kind: "says-it-does-not-know" };
  }
  return checked;
}

/**
 * Turns a rated answer into an `answer_eval` case. The case keeps its own copy of the question, the cited ids,
 * the rules and the expectation, so it stays when the chat is deleted. Text over a limit is refused, never cut.
 */
export function buildAnswerEvalCase(feedback: AnswerFeedback, detail: EvalCaseDetail, now: () => Date = () => new Date()): AnswerEvalCase {
  if (typeof detail.question !== "string" || !detail.question.trim()) throw new TypeError("An eval case needs the question.");
  const question = detail.question.trim();
  if (question.length > MAX_QUESTION) throw new TypeError(`The question is too long for an eval case (at most ${MAX_QUESTION} characters).`);
  const cited = { recordIds: unique(detail.citedRecords, "A record id"), pageIds: unique(detail.citedPages, "A page id") };
  const checked = checkedExpectation(detail.expectation);
  return {
    version: 1, id: randomUUID(), createdAt: now().toISOString(), question, cited, model: feedback.model,
    ...(feedback.task !== undefined && { task: feedback.task }),
    ...(feedback.rules?.length ? { rules: [...feedback.rules] } : {}),
    expectation: checked,
    source: { feedbackId: feedback.id, conversationId: feedback.conversationId, turnId: feedback.turnId, rating: feedback.rating, ...(feedback.reason !== undefined && { reason: feedback.reason }) },
  };
}
