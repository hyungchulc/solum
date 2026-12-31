import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import type { MemoryHub } from "../memory/memoryHub.js";
import { pageHash } from "../memory/memoryForest.js";
import { AnswerEvalCases, type AskLikeHome } from "./answerEvalCases.js";
import { answerChat } from "./routing.js";

/** Stands in for the daemon in tests of the core: one search, one request, and a page counts as cited when its words are in the answer. */
export const likeHome = (db: OneDb, hub: MemoryHub): AskLikeHome => async ({ question, modelId, onDevice, signal, check }) => {
  const hits = await hub.search(question, { limit: 5 });
  const { reply } = await answerChat(db, {
    message: question, modelId, onDevice, usedFor: "answer_eval", contextSnippets: hits.map(({ excerpt }) => excerpt), recordStats: { total: 0, tasks: 0, projects: 0, events: 0 },
  }, { signal, check });
  return { reply, cited: { recordIds: [], pageIds: hits.filter(({ excerpt }) => reply.includes(excerpt)).map(({ path }) => path) } };
};

/** A question for the search of the memory, as a model has written it for that page. */
export async function searchFor(db: OneDb, hub: MemoryHub, path: string, question: string): Promise<void> {
  void new AnswerEvalCases(db);
  db.sqlite.prepare("INSERT INTO retrieval_questions (id, created_at, system, path, page_hash, question, other_language, made_by) VALUES (?, ?, ?, ?, ?, ?, 0, 'claude')")
    .run(randomUUID(), new Date().toISOString(), hub.activeKind, path, pageHash((await hub.read(path)).content), question);
}
