import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import type { MemoryHub } from "../memory/memoryHub.js";
import { assertNotIncognito, isIncognito } from "../incognito/session.js";
import { inEnglish, textOf, told, type SolumText } from "../texts.js";
import { AnswerFeedbackStore, buildAnswerEvalCase, checkedExpectation, MAX_QUESTION, type AnswerEvalCase, type AnswerEvalExpectation, type AnswerFeedback } from "./answerFeedback.js";
import { LOCAL_MODEL } from "./modelRouter.js";
import { canAsk, ModelError, placeOf } from "./providers.js";
import { answerChat } from "./routing.js";
import { budgetStatus } from "./usage.js";

const TABLES = `
CREATE TABLE IF NOT EXISTS answer_eval_cases (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- Counts up with every edit. A result of a run that began before an edit is told apart by it, also when the edit fell in the same
  -- tick of the clock that the run read the case in (#230).
  revision INTEGER NOT NULL DEFAULT 1,
  question TEXT NOT NULL,
  -- What the answer was made from at that moment, by id.
  cited TEXT NOT NULL,
  -- Who wrote the answer that was rated, the kind of message it was and the rules that it had.
  model TEXT NOT NULL,
  task TEXT,
  rules TEXT,
  expectation TEXT NOT NULL,
  -- The rated answer. It can be gone by now, because a case stays when its chat is deleted.
  source TEXT NOT NULL,
  -- Who answers when the case runs. The user picks that for each case.
  run_with TEXT NOT NULL,
  -- The question was asked for this computer only, so no run may take it anywhere else.
  on_device INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS answer_eval_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id TEXT NOT NULL REFERENCES answer_eval_cases(id) ON DELETE CASCADE,
  at TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('pass', 'fail', 'error')),
  model TEXT NOT NULL,
  -- The answer, or why there is none.
  answer TEXT NOT NULL,
  problem TEXT
);
CREATE INDEX IF NOT EXISTS idx_answer_eval_results ON answer_eval_results(case_id, id);
`;

/** More would make a run take very long, and each one that a service answers costs something. */
export const MAX_EVAL_CASES = 100;
/** How many results are kept for each case. */
const RESULTS_KEPT = 20;
const NOTES = 5;

export type EvalOutcome = "pass" | "fail" | "error";
export interface AnswerEvalResult {
  at: string;
  outcome: EvalOutcome;
  model: string;
  answer: string;
  /** Why there is no answer. */
  problem?: SolumText;
}

export interface SavedEvalCase extends AnswerEvalCase {
  updatedAt: string;
  /** Rises with every edit of the case, wherever it is edited. */
  revision: number;
  runWith: string;
  onDevice: boolean;
  /** Newest first. */
  results: AnswerEvalResult[];
}

export interface NewEvalCase {
  /** As the user wants it asked. A follow-up says little without the chat before it, so it can be put into other words. */
  question?: string;
  expectation: AnswerEvalExpectation;
  runWith?: string;
}

type Row = Record<string, unknown>;

/** Only a model by name. Whoever picks for each message could take a case to somebody the user did not think of. */
function runner(value: string | undefined): string {
  const id = value || LOCAL_MODEL;
  if (id !== LOCAL_MODEL && !canAsk(id)) throw told(TypeError, "Solum cannot run the model \"{model}\".", { model: id });
  return id;
}

/** The questions that the user saved from rated answers, with what a right answer has to do, and how each went. Never leaves One DB by itself. */
export class AnswerEvalCases {
  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(TABLES);
    // A database from before the revision has no column for it: its cases start at one edit, as a new one does.
    if (!(db.sqlite.prepare("PRAGMA table_info(answer_eval_cases)").all() as { name: string }[]).some(({ name }) => name === "revision")) {
      db.sqlite.exec("ALTER TABLE answer_eval_cases ADD COLUMN revision INTEGER NOT NULL DEFAULT 1");
    }
  }

  /** From a rating that still belongs to the answer it was given to. */
  add(ratingId: string, { question, expectation, runWith }: NewEvalCase): SavedEvalCase {
    const feedback: AnswerFeedback | undefined = new AnswerFeedbackStore(this.db).getById(ratingId);
    if (!feedback) throw told(TypeError, "This answer has changed since you rated it. Rate it again first.");
    return this.db.transaction(() => {
      assertNotIncognito(this.db);
      if (Number(this.db.sqlite.prepare("SELECT COUNT(*) AS n FROM answer_eval_cases").get()!.n) >= MAX_EVAL_CASES) {
        throw told(TypeError, "There are {count} saved cases already. Delete one first.", { count: MAX_EVAL_CASES });
      }
      const turn = this.db.sqlite.prepare("SELECT message, pages, on_device FROM conversation_turns WHERE id = ?").get(feedback.turnId)!;
      const made = buildAnswerEvalCase(feedback, { question: question ?? turn.message as string, citedPages: turn.pages === null ? [] : JSON.parse(turn.pages as string) as string[], expectation }, this.now);
      this.db.sqlite.prepare("INSERT INTO answer_eval_cases (id, created_at, updated_at, revision, question, cited, model, task, rules, expectation, source, run_with, on_device) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(made.id, made.createdAt, made.createdAt, made.question, JSON.stringify(made.cited), made.model,
        made.task ?? null, made.rules ? JSON.stringify(made.rules) : null, JSON.stringify(made.expectation), JSON.stringify(made.source), runner(runWith), turn.on_device as number);
      return this.get(made.id)!;
    });
  }

  get(id: string): SavedEvalCase | undefined {
    const row = this.db.sqlite.prepare("SELECT * FROM answer_eval_cases WHERE id = ?").get(id);
    return row && this.toCase(row);
  }

  /** Newest first. */
  list(): SavedEvalCase[] {
    return this.db.sqlite.prepare("SELECT * FROM answer_eval_cases ORDER BY created_at DESC, rowid DESC").all().map((row) => this.toCase(row));
  }

  /** What it was tested against before says nothing about the changed case, so those results go. */
  update(id: string, { question, expectation, runWith }: Partial<NewEvalCase>): SavedEvalCase | undefined {
    const text = question?.trim();
    if (question !== undefined && (!text || text.length > MAX_QUESTION)) throw new TypeError(`A case needs a question of at most ${MAX_QUESTION} characters.`);
    return this.db.transaction(() => {
      assertNotIncognito(this.db);
      const changed = this.db.sqlite.prepare("UPDATE answer_eval_cases SET question = coalesce(?, question), expectation = coalesce(?, expectation), run_with = coalesce(?, run_with), updated_at = ?, revision = revision + 1 WHERE id = ?")
        .run(text ?? null, expectation === undefined ? null : JSON.stringify(checkedExpectation(expectation)), runWith === undefined ? null : runner(runWith), this.now().toISOString(), id).changes;
      if (!changed) return undefined;
      this.db.sqlite.prepare("DELETE FROM answer_eval_results WHERE case_id = ?").run(id);
      this.db.markScrubNeeded();
      return this.get(id);
    });
  }

  remove(id: string): boolean {
    return this.db.transaction(() => {
      assertNotIncognito(this.db);
      const gone = this.db.sqlite.prepare("DELETE FROM answer_eval_cases WHERE id = ?").run(id).changes > 0;
      if (gone) this.db.markScrubNeeded();
      return gone;
    });
  }

  /** Nothing when the case was changed or deleted while the model answered: the result is about another case then. */
  note(tested: SavedEvalCase, { at, outcome, model, answer, problem }: AnswerEvalResult): boolean {
    return this.db.transaction(() => {
      // An evaluation that was under way when a session began keeps nothing of its result, nor of the answer it got.
      if (isIncognito(this.db)) return false;
      // The revision of the case, not the clock: an edit can fall in the same tick of the clock that the snapshot was read in.
      const row = this.db.sqlite.prepare("SELECT revision FROM answer_eval_cases WHERE id = ?").get(tested.id) as { revision: number } | undefined;
      if (!row || Number(row.revision) !== tested.revision) return false;
      this.db.sqlite.prepare("INSERT INTO answer_eval_results (case_id, at, outcome, model, answer, problem) VALUES (?, ?, ?, ?, ?, ?)")
        .run(tested.id, at, outcome, model, answer, problem ? JSON.stringify(problem) : null);
      this.db.sqlite.prepare(`DELETE FROM answer_eval_results WHERE case_id = ?1 AND id NOT IN (SELECT id FROM answer_eval_results WHERE case_id = ?1 ORDER BY id DESC LIMIT ${RESULTS_KEPT})`).run(tested.id);
      return true;
    });
  }

  private toCase(row: Row): SavedEvalCase {
    return {
      version: 1, id: row.id as string, createdAt: row.created_at as string, updatedAt: row.updated_at as string, revision: Number(row.revision), question: row.question as string, cited: JSON.parse(row.cited as string) as AnswerEvalCase["cited"],
      model: row.model as string, ...(row.task !== null && { task: row.task as string }), ...(row.rules !== null && { rules: JSON.parse(row.rules as string) as number[] }),
      expectation: JSON.parse(row.expectation as string) as AnswerEvalExpectation, source: JSON.parse(row.source as string) as AnswerEvalCase["source"], runWith: row.run_with as string, onDevice: row.on_device === 1,
      results: this.db.sqlite.prepare("SELECT at, outcome, model, answer, problem FROM answer_eval_results WHERE case_id = ? ORDER BY id DESC").all(row.id as string).map(({ problem, ...result }) =>
        ({ ...result, ...(problem !== null && { problem: JSON.parse(problem as string) as SolumText }) }) as unknown as AnswerEvalResult),
    };
  }
}

const plain = (text: string) => text.normalize("NFKC").toLowerCase();
const wordsOf = (text: string) => [...new Set(plain(text).match(/[\p{L}\p{N}]+(?:[.,:]\p{N}+)*/gu) ?? [])];
/** Han, kana and Hangul have no spaces between words or put endings on them, so these count by pairs of characters. */
const piecesOf = (word: string) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(word) && word.length > 2
  ? Array.from({ length: word.length - 1 }, (_, at) => word.slice(at, at + 2)) : [word];

/** Which share of the words of `wanted` is in `text`. A number has to be there as it is. */
function shareOf(wanted: string, text: string): { words: number; numbers: boolean } {
  const there = plain(text), have = new Set(wordsOf(text)), words = wordsOf(wanted);
  const numbers = words.filter((word) => /\p{N}/u.test(word)), others = words.filter((word) => !/\p{N}/u.test(word)).flatMap(piecesOf);
  return {
    numbers: numbers.every((number) => have.has(number) || [...have].some((word) => word.startsWith(number) && !/^[\p{N}.,:]/u.test(word.slice(number.length)))),
    words: others.length ? others.filter((piece) => piece.length > 1 || piece !== plain(piece) ? there.includes(piece) : have.has(piece)).length / others.length : 1,
  };
}

const DOES_NOT_KNOW = new RegExp([
  "(?:do(?:es)? ?n[o’']t|cannot|can ?n[o’']t|could ?n[o’']t|could not|did ?n[o’']t|unable to) (?:\\w+ ){0,2}(?:know|find|see|tell|say|answer|have (?:any|enough|that|this)|contain|mention)",
  "(?:no|not enough|without) (?:\\w+ ){0,2}(?:information|notes?|record|mention|details?|data)", "not (?:sure|mentioned|in (?:your|the|these|my) (?:notes|workspace|records))", "nothing (?:\\w+ ){0,3}(?:about|on|says)",
  "모르|모릅|알 수 없|알 수가 없|찾지 못|찾을 수 없|확인할 수 없|(?:정보|내용|기록|노트|자료|언급)(?:가|이|은|는|도)? ?(?:\\S+ ){0,2}(?:없|부족)",
  "(?:分|わ)かりません|(?:分|わ)からない|知りません|見つかりません|見つけられません|見当たりません|(?:情報|記録|記載|メモ|ノート|内容)(?:が|は|も)?(?:\\S{0,6})(?:ありません|ない|不足)",
].join("|"), "iu");

/** Out of 100. A user's own words for the right answer are rarely the ones that a model picks. */
const ENOUGH = 0.6;

/**
 * Whether an answer does what the user expects of it, by simple rules that can be explained, and by no other model:
 * - it says that it does not know,
 * - it holds the numbers of the expected answer and most of its words,
 * - it was given each page that it has to go by, and words of each are in it that the question does not have.
 */
export function meetsExpectation(expectation: AnswerEvalExpectation, { question, reply, pages }: { question: string; reply: string; pages: readonly { path: string; excerpt: string }[] }): boolean {
  if (expectation.kind === "says-it-does-not-know") return DOES_NOT_KNOW.test(reply.normalize("NFKC"));
  if (expectation.kind === "expected-answer") {
    const { words, numbers } = shareOf(expectation.text, reply);
    return numbers && words >= ENOUGH;
  }
  const asked = plain(question), said = plain(reply);
  return [...expectation.pageIds, ...expectation.recordIds].every((id) => {
    const page = pages.find(({ path }) => path === id);
    const own = page ? wordsOf(page.excerpt).filter((word) => word.length > 2 || /\p{N}/u.test(word)).flatMap(piecesOf).filter((word) => !asked.includes(word)) : [];
    return own.filter((word) => said.includes(word)).length >= Math.min(3, own.length) && own.length > 0;
  });
}

export interface CasesRun { cases: number; passed: number; failed: number; errors: number; log: string }

/**
 * Asks each saved question again, the way a chat does: with the rules and the memory of now, without the chat it is from. A case goes to
 * the model that the user picked for it and to nobody else, and stays on this computer when the question was asked for that.
 */
export async function runEvalCases({ db, hub, signal, now = () => new Date() }: { db: OneDb; hub: MemoryHub; signal?: AbortSignal; now?: () => Date }): Promise<CasesRun> {
  const empty: CasesRun = { cases: 0, passed: 0, failed: 0, errors: 0, log: "" };
  // While Solum is incognito no saved case is asked: the answer would be a model request that nothing of may be kept.
  if (isIncognito(db)) return empty;
  const store = new AnswerEvalCases(db, now), run: CasesRun = { cases: 0, passed: 0, failed: 0, errors: 0, log: "" }, log: string[] = [];
  for (const { id } of store.list().reverse()) {
    signal?.throwIfAborted();
    // The user can have changed or deleted it while the ones before it were at work.
    const saved = store.get(id);
    if (!saved) continue;
    const { question, runWith, onDevice, expectation } = saved, base = { at: now().toISOString(), model: runWith };
    let result: AnswerEvalResult;
    try {
      const hits = (await hub.search(question, { limit: NOTES })).filter(({ excerpt }) => excerpt);
      const count = (type?: "task" | "project" | "event") => db.countRecords(type && { type });
      const here = runWith === LOCAL_MODEL || (await placeOf(runWith)).at === "here";
      const { reply } = await answerChat(db, {
        message: question, modelId: runWith, onDevice, usedFor: "answer_eval", contextSnippets: hits.map(({ excerpt }) => excerpt), about: [{ kind: "memory", names: hits.map(({ title }) => title) }],
        recordStats: { total: count(), tasks: count("task"), projects: count("project"), events: count("event") },
      }, { signal, now, check: () => {
        // Nobody is there to go on in spite of the budget.
        const { usedUp, limitUsd } = budgetStatus(db);
        if (usedUp && !here) throw told(ModelError, "This month's budget of ${limit} is used up.", { limit: limitUsd });
      } });
      result = { ...base, outcome: meetsExpectation(expectation, { question, reply, pages: hits }) ? "pass" : "fail", answer: reply };
    } catch (error) {
      signal?.throwIfAborted();
      const problem = textOf(error);
      result = { ...base, outcome: "error", answer: (error as Error).message, ...(problem && { problem }) };
    }
    if (!store.note(saved, result)) continue;
    run.cases++;
    run[result.outcome === "pass" ? "passed" : result.outcome === "fail" ? "failed" : "errors"]++;
    log.push(`${result.outcome.toUpperCase()} (${result.model}): ${question}\n${result.problem ? inEnglish(result.problem) : result.answer}`);
  }
  return { ...run, log: log.join("\n\n") };
}
