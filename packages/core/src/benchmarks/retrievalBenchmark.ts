import { createHash } from "node:crypto";
import { mkdtemp, mkdir, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { MemoryForestAdapter } from "../memory/memoryForest.js";
import type { RetrievalOptions } from "../memory/retrieval.js";

export type BenchmarkFormat = "longmemeval" | "locomo";
export type BenchmarkMode = "keyword" | "hybrid";
export interface BenchmarkSession {
  id: string;
  date: string;
  turns: { speaker: string; text: string }[];
}
export interface BenchmarkCase {
  id: string;
  category: string;
  question: string;
  sessions: BenchmarkSession[];
  evidence: string[];
  abstention: boolean;
}
const MAX_INPUT = 512 * 1024 * 1024;
const LIMIT = 5;
const finiteText = (value: unknown): value is string => typeof value === "string" && value.length <= 1_000_000;
const object = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
const list = (value: unknown, field: string, where: string): unknown[] => {
  if (!Array.isArray(value)) throw new TypeError(`${where}: expected ${field} array.`);
  return value;
};
const str = (value: unknown, field: string, where: string) => {
  if (!finiteText(value) || !value.trim()) throw new TypeError(`${where}: invalid ${field}.`);
  return value;
};
const unique = (ids: string[], where: string) => {
  if (new Set(ids).size !== ids.length) throw new TypeError(`${where}: duplicate identifier.`);
  return ids;
};

function longMemEval(raw: unknown): BenchmarkCase[] {
  return list(raw, "dataset", "LongMemEval").map((value, index) => {
    const row = object(value), where = `LongMemEval row ${index + 1}`;
    const id = str(row.question_id, "question_id", where), category = str(row.question_type, "question_type", where);
    // Upstream S can repeat a distractor session ID at different dates. Keep every occurrence,
    // but grade evidence by its unique annotated source ID.
    const ids = list(row.haystack_session_ids, "haystack_session_ids", where).map(id => str(id, "session id", where));
    const dates = list(row.haystack_dates, "haystack_dates", where);
    const history = list(row.haystack_sessions, "haystack_sessions", where);
    if (!ids.length || ids.length !== dates.length || ids.length !== history.length) throw new TypeError(`${where}: mismatched session arrays.`);
    const sessions = history.map((session, i): BenchmarkSession => ({
      id: ids[i]!, date: str(dates[i], "session date", where),
      turns: list(session, "session turns", where).map(turn => {
        const { role, content } = object(turn);
        if (role !== "user" && role !== "assistant") throw new TypeError(`${where}: invalid turn role.`);
        if (!finiteText(content)) throw new TypeError(`${where}: invalid turn content.`);
        return { speaker: role, text: content };
      }),
    }));
    // Source ids can contain the label "answer_"; never put them, answer_session_ids,
    // has_answer or the gold answer in the retrieval corpus.
    const evidence = [...new Set(list(row.answer_session_ids, "answer_session_ids", where).map(value => str(value, "evidence id", where)))];
    if (evidence.some(e => !ids.includes(e))) throw new TypeError(`${where}: unknown evidence session.`);
    return { id, category, question: str(row.question, "question", where), sessions, evidence, abstention: id.endsWith("_abs") };
  });
}

function loCoMo(raw: unknown): BenchmarkCase[] {
  return list(raw, "dataset", "LoCoMo").flatMap((value, index) => {
    const row = object(value), where = `LoCoMo sample ${index + 1}`, sample = str(row.sample_id, "sample_id", where);
    const conversation = object(row.conversation), byTurn = new Map<string, string>();
    const keys = Object.keys(conversation).filter(key => /^session_[1-9]\d*$/.test(key)).sort((a,b) => Number(a.slice(8)) - Number(b.slice(8)));
    if (!keys.length) throw new TypeError(`${where}: no sessions.`);
    const sessions = keys.map((key): BenchmarkSession => ({
      id: key, date: str(conversation[key + "_date_time"], "session date", where),
      turns: list(conversation[key], "session turns", where).map(turn => {
        const { speaker, dia_id, text } = object(turn), id = str(dia_id, "dialog id", where);
        if (byTurn.has(id)) throw new TypeError(`${where}: duplicate dialog id.`);
        byTurn.set(id, key);
        if (!finiteText(text)) throw new TypeError(`${where}: invalid turn text.`);
        // Text-only first slice: images, image URLs, generated captions, observations
        // and summaries are not loaded or retrieved.
        return { speaker: str(speaker, "speaker", where), text };
      }),
    }));
    return list(row.qa, "qa", where).map((value, i): BenchmarkCase => {
      const qa = object(value);
      if (!Number.isInteger(qa.category) || Number(qa.category) < 1 || Number(qa.category) > 5) throw new TypeError(`${where}: invalid question category.`);
      const annotated = qa.evidence === undefined ? [] : list(qa.evidence, "evidence", where);
      const evidence = [...new Set(annotated.map(value => {
        const id = str(value, "evidence dialog id", where), session = byTurn.get(id);
        if (!session) throw new TypeError(`${where}: unknown evidence dialog.`);
        return session;
      }))];
      return { id: `${sample}:${i + 1}`, category: String(qa.category), question: str(qa.question, "question", where), sessions, evidence, abstention: qa.category === 5 };
    });
  });
}

/** Parse local data only. No automatic downloads, provider calls, or user workspace access. */
export function parseBenchmark(raw: unknown, format: BenchmarkFormat): BenchmarkCase[] {
  const cases = format === "longmemeval" ? longMemEval(raw) : format === "locomo" ? loCoMo(raw) : (() => { throw new TypeError("Unknown benchmark format."); })();
  unique(cases.map(c => c.id), "Benchmark");
  if (!cases.length) throw new TypeError("Benchmark has no questions.");
  return cases;
}

interface Score {
  evidence: number;
  at1: number;
  at3: number;
  at5: number;
  recall5: number;
  all5: number;
  reciprocalRank: number;
  latencyMs: number;
}
interface Row {
  category: string;
  abstention: boolean;
  score?: Score;
}
const round = (n: number) => Math.round(n * 10000) / 10000;

function aggregate(rows: readonly Row[]) {
  const scores = rows.flatMap(row => row.score ? [row.score] : []);
  const mean = (field: keyof Score) => scores.length ? round(scores.reduce((sum,s) => sum + s[field], 0) / scores.length) : null;
  const latency = scores.map(s => s.latencyMs).sort((a,b) => a-b);
  return {
    questions: rows.length,
    evidenceQuestions: scores.length,
    abstentionQuestions: rows.filter(row => row.abstention).length,
    unannotatedQuestions: rows.filter(row => !row.abstention && !row.score).length,
    hitAt1: mean("at1"), hitAt3: mean("at3"), hitAt5: mean("at5"),
    recallAt5: mean("recall5"), allEvidenceAt5: mean("all5"), mrrAt5: mean("reciprocalRank"),
    p50SearchMs: latency.length ? round(latency[Math.ceil(latency.length / 2) - 1]!) : null,
  };
}

const retrievalOptions = (mode: BenchmarkMode): RetrievalOptions => ({
  mode, weights: { keyword: 60, vector: 40, hierarchy: 20 }, rerank: true,
  // Deliberately do not supply similar(): the normal local fallback, no embeddings or external provider.
});

/** Both benchmarks use exactly the same neutral corpus pages and local retrieval path. */
export function renderBenchmarkSession(session: BenchmarkSession, index: number): string {
  const line = (s: string) => s.replace(/[\r\n]+/g, " ");
  return [`# Session ${index + 1}`, "", `Date: ${line(session.date)}`, "", ...session.turns.map(turn => `${line(turn.speaker)}: ${turn.text}`)].join("\n");
}

export async function retrieveBenchmarkHits(entry: BenchmarkCase, mode: BenchmarkMode) {
  const root = await mkdtemp(join(tmpdir(), "solum-retrieval-eval-"));
  try {
    const folder = join(root, "05-daily");
    await mkdir(folder, { mode: 0o700 });
    const byPath = new Map<string, number>();
    for (const [i, session] of entry.sessions.entries()) {
      const name = `session-${String(i+1).padStart(6,"0")}.md`, path = "05-daily/" + name;
      byPath.set(path, i);
      await writeFile(join(folder, name), renderBenchmarkSession(session, i), { mode: 0o600, flag: "wx" });
    }
    const adapter = new MemoryForestAdapter(root);
    await adapter.init();
    const before = performance.now(), hits = await adapter.search(entry.question, { limit: LIMIT, retrieval: retrievalOptions(mode) });
    const latencyMs = performance.now() - before;
    return { hits: hits.map(hit => ({ index: byPath.get(hit.path), excerpt: hit.excerpt })), latencyMs };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function scoreCase(entry: BenchmarkCase, mode: BenchmarkMode): Promise<Row> {
  const { abstention, category, evidence } = entry;
  if (abstention || !evidence.length) return { category, abstention };
  const { hits, latencyMs } = await retrieveBenchmarkHits(entry, mode);
  const correct = new Set(evidence), matches = hits.map(hit => hit.index !== undefined && correct.has(entry.sessions[hit.index]!.id));
  const rank = matches.indexOf(true), found = new Set(hits.flatMap(hit => hit.index === undefined ? [] : [entry.sessions[hit.index]!.id]).filter(id => correct.has(id))).size;
  return { category, abstention: false, score: { evidence: correct.size, at1: Number(rank === 0),
    at3: Number(rank >= 0 && rank < 3), at5: Number(rank >= 0), recall5: found / correct.size,
    all5: Number(found === correct.size), reciprocalRank: rank < 0 ? 0 : 1 / (rank+1), latencyMs } };
}

/** Deterministic retrieval metrics; timings separately describe this machine/run. */
export async function runRetrievalBenchmark(file: string, format: BenchmarkFormat, options: { mode?: BenchmarkMode; limit?: number } = {}) {
  const mode = options.mode ?? "hybrid", limit = options.limit;
  if (mode !== "keyword" && mode !== "hybrid") throw new TypeError("Mode must be keyword or hybrid.");
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new TypeError("Limit must be a positive integer.");
  const { raw, sha256, bytes } = await readBenchmarkJson(file);
  const all = parseBenchmark(raw, format), cases = limit === undefined ? all : all.slice(0, limit), rows: Row[] = [];
  for (const entry of cases) rows.push(await scoreCase(entry, mode));
  return {
    schemaVersion: 1, dataset: { format, sha256, bytes, availableQuestions: all.length, evaluatedQuestions: cases.length },
    retrieval: { adapter: "memory-forest", unit: "session", mode, k: LIMIT, rerank: true, weights: retrievalOptions(mode).weights, embeddings: false },
    metrics: aggregate(rows), byCategory: Object.fromEntries([...new Set(rows.map(row => row.category))].sort().map(category => [category, aggregate(rows.filter(row => row.category === category))])),
  };
}

/** Load an exact bounded local JSON snapshot. */
export async function readBenchmarkJson(file: string, maxBytes = MAX_INPUT) {
  const handle = await open(file, "r");
  let bytes: Buffer;
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes) throw new TypeError(maxBytes === MAX_INPUT ? "Expected a regular benchmark JSON file no larger than 512 MiB (use the S split)." : "Expected a regular JSON file within the response size limit.");
    // Read a bounded snapshot, including one extra byte to detect growth.
    const buffer = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== info.size || (await handle.stat()).size !== info.size) throw new TypeError("Benchmark input changed while reading.");
    bytes = buffer.subarray(0, length);
  } finally { await handle.close(); }
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  let raw: unknown;
  try { raw = JSON.parse(bytes.toString("utf8")); } catch { throw new TypeError("Invalid benchmark JSON."); }
  return { raw, sha256, bytes: bytes.length };
}
