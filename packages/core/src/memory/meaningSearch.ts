import { createHash } from "node:crypto";
import { excludedNow } from "../captions/withheld.js";
import type { OneDb } from "../db/oneDb.js";
import { isIncognito } from "../incognito/session.js";
import { ApiKeys } from "../models/apiKeys.js";
import { API_VENDORS } from "../models/apiVendors.js";
import { SentLog } from "../models/sentLog.js";
import { budgetStatus, UsageLog } from "../models/usage.js";
import { privateMode, tryPrivateMode } from "../privacy/privateMode.js";
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import { getSettings, settingsToExclusionRules } from "../settings/settings.js";
import type { MemoryAdapter, SolumSettings } from "../types.js";
import type { SearchablePage } from "./ranking.js";
import type { Similarity } from "./retrieval.js";
import { EMBEDDING_PRICE_DATE, MEANING_SOURCES, meaningAgreed, meaningPriceOf, meaningSources, estimateTokens, type MeaningProblem, type MeaningSource } from "./meaningOptions.js";

export * from "./meaningOptions.js";

const ORIGIN = `https://api.openai.com`;
const MODEL_PREFIX = `openai-api/`;
const INDEX_MODEL_PREFIX = `openai/`;
/** Short enough to cite as the excerpt of a hit, as for the vectors of a model on this computer. */
const PASSAGE = 600;
/** How many texts one request carries at most. */
const BATCH = 32;
/** A search does not wait longer than this for the index to answer. */
const QUERY_TIMEOUT_MS = 15_000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meaning_embeddings (
  model TEXT NOT NULL,
  text_hash TEXT NOT NULL,
  dims INTEGER NOT NULL,
  vector BLOB NOT NULL,
  PRIMARY KEY (model, text_hash)
);
CREATE TABLE IF NOT EXISTS meaning_items (
  model TEXT NOT NULL,
  source TEXT NOT NULL,
  item_id TEXT NOT NULL,
  -- The hash of the text before anything was left out of it: it says whether the item is still the same.
  source_hash TEXT NOT NULL,
  -- The hash of the passages that were sent: it says whether what goes out has changed.
  item_hash TEXT NOT NULL,
  parts TEXT NOT NULL,
  PRIMARY KEY (model, source, item_id)
);
CREATE TABLE IF NOT EXISTS meaning_builds (
  model TEXT PRIMARY KEY,
  completed_at TEXT
);
`;

/** What the settings and the one line under a search show of the search by meaning with OpenAI. */
export interface MeaningStatus {
  /** The model that was configured, or empty when it is off. */
  model: string;
  /** "off" when nothing is configured; "not-agreed" while nothing may go out; "building"; "ready"; "paused"; "error". */
  state: "off" | "not-agreed" | "no-key" | "paused" | "building" | "ready" | "error";
  /** The model whose vectors answer searches now: the configured one, or the earlier one until the new index is complete. */
  searchModel?: string;
  /** How many of the items that belong to it have vectors for the configured model. */
  ready: number;
  total: number;
  /** Texts sent to OpenAI for this index since this process began. */
  sent: number;
  requests: number;
  tokens: number;
  costUsd: number;
  /** Whether a build pass is running. */
  running: boolean;
  problem?: string;
  problemCode?: MeaningProblem;
}

/** What the estimate in the settings says, before the user agrees. */
export interface MeaningEstimate {
  model: string;
  sources: MeaningSource[];
  items: number;
  passages: number;
  characters: number;
  tokens: number;
  usd: number;
  usdPerMillionTokens: number;
  priceDate: string;
  /** Texts that are already in the index of this model and would not be sent again. */
  already: number;
}

export interface MeaningPassage { text: string; hash: string; line: number; start: number; end: number }

/** A record as the filter of a search by meaning sees it. */
export interface MeaningRecord {
  id: string; title: string; body: string; type: string; properties: string;
  status: string; start_at: string | null; due_at: string | null; created_at: string;
}

export interface MeaningItem {
  source: MeaningSource;
  id: string;
  title: string;
  /** The hash of `${title}\n${content}` before anything was left out, to tell whether the item still is as it was. */
  sourceHash: string;
  /** Passages that may go out: what stays on this computer is not among them. */
  passages: MeaningPassage[];
  itemHash: string;
}

/** What the OpenAI embeddings endpoint returns, or a stand-in of the tests. */
export type MeaningEmbed = (model: string, texts: string[], signal?: AbortSignal) => Promise<{ vectors: number[][]; tokens?: number }>;

export interface MeaningIndexOptions {
  /** The OpenAI API keys of the user. Not needed when `embed` stands in for the service. */
  keys?: ApiKeys;
  /** A stand-in for the service, for tests. It gets the model and the texts exactly as they would be sent. */
  embed?: MeaningEmbed;
  /** The built-in memory adapter whose pages belong to the index. Missing, or a plugin, has no pages here. */
  pages?: () => MemoryAdapter | undefined;
  now?: () => Date;
  batchSize?: number;
  /** How long after a wake another pass may start. */
  wakeMs?: number;
}

/** A failure that says why nothing could be sent or stored. */
export class MeaningError extends Error {
  constructor(message: string, readonly code: MeaningProblem, readonly unsent = false) {
    super(message);
    this.name = "MeaningError";
  }
}

/** The same size together for every vector, whatever the model. */
function unit(vector: readonly number[]): Float32Array {
  const length = Math.hypot(...vector) || 1;
  return Float32Array.from(vector, (value) => value / length);
}
const floats = (bytes: Uint8Array) => new Float32Array(bytes.slice().buffer);
function dot(a: Float32Array, b: Float32Array) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const sourceHashOf = (title: string, content: string) => sha(`${title}\n${content}`);

/** How much of a text to take: up to the last sentence or word that ends in it, unless it is the rest of the line. */
function cut(text: string, last: boolean): number {
  if (last) return text.length;
  for (const end of [/^[^]*[.!?。！？]\s/u, /^[^]*\s/u]) {
    const length = end.exec(text)?.[0].length ?? 0;
    if (length > PASSAGE / 4) return length;
  }
  return /[\ud800-\udbff]$/.test(text) ? text.length - 1 : text.length;
}

/**
 * Cuts an item at line ends and long lines into passages, leaving out the lines that stay on this computer (`held`).
 * `line` and `start`/`end` point into the original content, so that a hit can cite what it found.
 */
function passagesOf(title: string, content: string, held: ReadonlySet<number>, redact?: (text: string) => string): MeaningPassage[] {
  const pieces: { line: number; start: number; end: number; body: string }[] = [];
  let current: (typeof pieces)[number] | undefined, line = 0, from = 0;
  for (const full of content.split("\n")) {
    if (held.has(line)) { from += full.length + 1; line++; continue; }
    for (let at = 0; at < full.length;) {
      const length = cut(full.slice(at, at + PASSAGE), at + PASSAGE >= full.length);
      const text = full.slice(at, at + length), start = from + at;
      at += length;
      if (!text.trim()) continue;
      if (current && current.body.length + text.length > PASSAGE) current = undefined;
      if (!current) pieces.push(current = { line, start, end: start, body: "" });
      if (/^(#{1,6} .*\n)+$/.test(current.body)) Object.assign(current, { line, start });
      current.body += text + "\n";
      current.end = start + text.length;
    }
    from += full.length + 1;
    line++;
  }
  if (!pieces.length && content.trim()) pieces.push({ line: 0, start: 0, end: content.length, body: content });
  return pieces.map((piece) => {
    const raw = `${title}\n${piece.body}`;
    const text = redact ? redact(raw) : raw;
    return { text, hash: sha(text), line: piece.line, start: piece.start, end: piece.end };
  });
}

/** Runs `embed` on OpenAI's own address with a stored key, and says in a word why it could not. */
export function createOpenAiEmbed(keys: ApiKeys): MeaningEmbed {
  return async (model, texts, signal) => {
    const slot = keys.openAiKeySlot();
    if (!slot) throw new MeaningError("There is no OpenAI API key. Add one under Models in the settings.", "no-key", true);
    try {
      return await keys.withKey(slot, async (key, stopped) => {
      const timeout = AbortSignal.timeout(120_000);
      const combined = signal ? AbortSignal.any([stopped, signal, timeout]) : AbortSignal.any([stopped, timeout]);
      let response: Response;
      try {
        response = await fetch(`${ORIGIN}/v1/embeddings`, {
          method: "POST", redirect: "error",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
          body: JSON.stringify({ model, input: texts, encoding_format: "float" }),
          signal: combined,
        });
      } catch (error) {
        if (stopped.aborted) throw new MeaningError("The request was stopped because the key changed or went away.", "key-failed");
        if (timeout.aborted) throw new MeaningError("OpenAI did not answer in time.", "offline");
        throw new MeaningError(`OpenAI could not be reached: ${(error as Error).message}`, "offline");
      }
      const body = await response.json().catch(() => null) as { data?: { index: number; embedding: number[] }[]; usage?: { prompt_tokens?: number; total_tokens?: number }; error?: { message?: string } } | null;
      if (!response.ok) {
        const reason = body?.error?.message ?? `status ${response.status}`;
        if (response.status === 401 || response.status === 403) throw new MeaningError(`The OpenAI key was not accepted: ${reason}`, "key-failed");
        if (response.status === 429) throw new MeaningError(`OpenAI refused the request for now: ${reason}`, "error");
        throw new MeaningError(`OpenAI answered with ${response.status}: ${reason}`, "error");
      }
      const rows = [...(body?.data ?? [])].sort((a, b) => a.index - b.index);
      if (rows.length !== texts.length || rows.some((row) => !Array.isArray(row.embedding) || row.embedding.length === 0)) {
        throw new MeaningError(`OpenAI returned ${rows.length} vectors for ${texts.length} texts.`, "error");
      }
      return { vectors: rows.map((row) => row.embedding), ...(typeof body?.usage?.prompt_tokens === "number" && { tokens: body.usage.prompt_tokens }), ...(typeof body?.usage?.total_tokens === "number" && body.usage.prompt_tokens === undefined && { tokens: body.usage.total_tokens }) };
      }, signal);
    } catch (error) {
      if (error instanceof MeaningError) throw error;
      const message = (error as Error).message;
      if (/no key|not on this computer|There is no key/i.test(message)) throw new MeaningError(message, "no-key", true);
      if (/Agree|What Solum says about the bill/i.test(message)) throw new MeaningError(message, "not-agreed", true);
      throw new MeaningError(message, "key-failed");
    }
  };
}

/**
 * The index of the search by meaning with OpenAI's embeddings, for those who want it. Nothing is sent before the user agreed to
 * exactly this (model, places, wording), and nothing at all while Solum is incognito, only this computer may be used, or the
 * monthly budget is used up. Each text is paid for once: what was stored is kept, and a stop, a restart or a lost connection
 * continues where it was. A new model is built beside the old index, which answers until the new one is complete.
 */
export class MeaningIndex {
  private readonly embed: MeaningEmbed;
  private readonly now: () => Date;
  private readonly batch: number;
  private readonly wakeMs: number;
  private running?: Promise<void>;
  private stopping = false;
  private lastWake = 0;
  private sent = 0;
  private requests = 0;
  private tokens = 0;
  private costUsd = 0;
  private problem?: { code: MeaningProblem; message: string };

  constructor(private readonly db: OneDb, private readonly options: MeaningIndexOptions = {}) {
    this.embed = options.embed ?? (options.keys ? createOpenAiEmbed(options.keys) : (() => { throw new MeaningError("No OpenAI key store was given.", "no-key", true); }));
    this.now = options.now ?? (() => new Date());
    this.batch = options.batchSize ?? BATCH;
    this.wakeMs = options.wakeMs ?? 30_000;
    db.sqlite.exec(SCHEMA);
  }

  /** The model as the index names it, to keep its vectors apart from every other model. */
  private indexModel(model: string) { return `${INDEX_MODEL_PREFIX}${model}`; }

  private settings(): SolumSettings { return getSettings(this.db); }

  /** Whether the configured model and what the user agreed to are still the same. Asked before each request. */
  private wanted(): { model: string; sources: MeaningSource[] } | undefined {
    const settings = this.settings();
    if (!settings.memory.openaiEmbedding || !meaningAgreed(settings)) return undefined;
    return { model: settings.memory.openaiEmbedding, sources: meaningSources(settings) };
  }

  /** What stops every request right now, or nothing. */
  private stoppedBy(): { code: MeaningProblem; message: string } | undefined {
    const { privacy } = this.settings();
    if (isIncognito(this.db)) return { code: "incognito", message: "Solum is incognito, so nothing goes to OpenAI for the search by meaning." };
    if (privateMode(this.db).localOnly) return { code: "private", message: "Private mode keeps this on the computer, so nothing goes to OpenAI for the search by meaning." };
    const budget = budgetStatus(this.db, this.now());
    if (budget.usedUp) return { code: "budget", message: "The monthly budget is used up, so nothing goes to OpenAI for the search by meaning." };
    return undefined;
  }

  private setProblem(code: MeaningProblem, message: string) { this.problem = { code, message }; }

  /** All items that belong to OpenAI now, with the lines that stay here left out. */
  private async items(sources: readonly MeaningSource[]): Promise<MeaningItem[]> {
    const out: MeaningItem[] = [];
    if (sources.includes("pages")) {
      const adapter = this.options.pages?.();
      // A plugin memory is not read here: nobody knows what its pages are, and its program can send what it gets.
      if (adapter && hasMeaningPages(adapter)) {
        const outlines = await adapter.outlines!().catch(() => []);
        for (const outline of outlines) {
          if (outline.path.startsWith(".")) continue;
          const page = await adapter.read(outline.path).catch(() => null);
          if (!page) continue;
          const item = this.pageItem(outline.path, outline.title, page.content);
          if (item) out.push(item);
        }
      }
    }
    if (sources.includes("records")) {
      const rows = this.db.sqlite.prepare("SELECT id, title, body FROM records WHERE type <> 'capture' ORDER BY id").all() as { id: string; title: string; body: string }[];
      for (const row of rows) {
        const item = this.recordItem("records", row.id, row.title, row.body);
        if (item) out.push(item);
      }
    }
    if (sources.includes("captures")) {
      const rules = settingsToExclusionRules(this.settings());
      const rows = this.db.sqlite.prepare("SELECT id, title, body, properties FROM records WHERE type = 'capture' ORDER BY id").all() as { id: string; title: string; body: string; properties: string }[];
      for (const row of rows) {
        let says: Record<string, unknown> = {};
        try { says = JSON.parse(row.properties || "{}") as Record<string, unknown>; } catch { /* a row that cannot be read is left out */ }
        const field = (name: string) => typeof says[name] === "string" && says[name] ? says[name] as string : undefined;
        // A capture of an app that the user excludes now never goes out, also not one from before the rule.
        const allowed = evaluateIngestFilter({ kind: "capture", appName: field("appName"), bundleId: field("bundleId"), site: field("site"), title: row.title }, rules).allowed;
        if (!allowed) continue;
        const item = this.recordItem("captures", row.id, row.title, row.body);
        if (item) out.push(item);
      }
    }
    return out;
  }

  private redactor(): ((text: string) => string) | undefined {
    // Private mode takes personal data out of every request to a model that does not run on this computer.
    return privateMode(this.db).on ? (text) => tryPrivateMode(this.db, text).text : undefined;
  }

  private pageItem(path: string, title: string, content: string): MeaningItem | undefined {
    const excluded = excludedNow(this.db);
    if (!content.trim() || excluded.has(title)) return undefined;
    const held = excluded.written(content.split(/\r?\n/));
    const passages = passagesOf(title, content, held, this.redactor());
    if (!passages.length) return undefined;
    return { source: "pages", id: path, title, sourceHash: sourceHashOf(title, content), passages, itemHash: sha(passages.map(({ hash }) => hash).join(",")) };
  }

  private recordItem(source: "records" | "captures", id: string, title: string, body: string): MeaningItem | undefined {
    const excluded = excludedNow(this.db);
    if (!`${title}${body}`.trim() || excluded.has(title)) return undefined;
    const held = excluded.written(body.split(/\r?\n/));
    const passages = passagesOf(title, body, held, this.redactor());
    if (!passages.length) return undefined;
    return { source, id, title, sourceHash: sourceHashOf(title, body), passages, itemHash: sha(passages.map(({ hash }) => hash).join(",")) };
  }

  /** What the estimate in the settings says: the real amount of text that is still to be sent for this model. */
  async estimate(model = this.settings().memory.openaiEmbedding, sources = meaningSources(this.settings())): Promise<MeaningEstimate> {
    const price = meaningPriceOf(model) ?? { usdPerMillionTokens: 0, priceDate: EMBEDDING_PRICE_DATE };
    const indexModel = this.indexModel(model);
    const items = await this.items(sources);
    const known = this.db.sqlite.prepare("SELECT 1 FROM meaning_embeddings WHERE model = ? AND text_hash = ?");
    const seen = new Set<string>();
    let passages = 0, characters = 0, tokens = 0, already = 0, families = 0;
    for (const item of items) {
      families++;
      for (const passage of item.passages) {
        passages++;
        if (known.get(indexModel, passage.hash) || seen.has(passage.hash)) { already++; continue; }
        seen.add(passage.hash);
        characters += passage.text.length;
        tokens += estimateTokens(passage.text) + 1;
      }
    }
    return { model, sources: [...sources], items: families, passages, characters, tokens, usd: Math.round((tokens / 1_000_000) * price.usdPerMillionTokens * 1e6) / 1e6, usdPerMillionTokens: price.usdPerMillionTokens, priceDate: price.priceDate, already };
  }

  status(): MeaningStatus {
    const settings = this.settings(), model = settings.memory.openaiEmbedding;
    const base = { model: model ? `${MODEL_PREFIX}${model}` : "", sent: this.sent, requests: this.requests, tokens: this.tokens, costUsd: Math.round(this.costUsd * 1e6) / 1e6, running: !!this.running };
    if (!model) return { ...base, state: "off", ready: 0, total: 0, ...(this.problem && { problem: this.problem.message, problemCode: this.problem.code }) };
    const indexModel = this.indexModel(model), dbs = this.db.sqlite;
    const ready = dbs.prepare("SELECT COUNT(*) AS n FROM meaning_items WHERE model = ?").get(indexModel)?.n as number ?? 0;
    const searchModel = this.searchModel(model);
    const state: MeaningStatus["state"] = !meaningAgreed(settings) ? (this.problem?.code === "no-key" ? "no-key" : "not-agreed")
      : this.problem && this.problem.code !== "preparing" ? (this.problem.code === "error" || this.problem.code === "key-failed" ? "error" : "paused")
        : this.running ? "building" : this.hasCompletion(indexModel) ? "ready" : "building";
    return {
      ...base, state, ...(searchModel && { searchModel }), ready, total: Math.max(ready, this.lastTotal ?? 0),
      ...(this.problem && { problem: this.problem.message, problemCode: this.problem.code }),
    };
  }
  private lastTotal?: number;

  private hasCompletion(indexModel: string): boolean {
    return this.db.sqlite.prepare("SELECT 1 FROM meaning_builds WHERE model = ? AND completed_at IS NOT NULL").get(indexModel) !== undefined;
  }

  /** Which model answers searches now: the configured one once its index was complete, else the earlier complete one while the new one is built. */
  searchModel(configured = this.settings().memory.openaiEmbedding): string | undefined {
    if (!configured) return undefined;
    const target = this.indexModel(configured);
    if (this.hasCompletion(target)) return target;
    const previous = this.db.sqlite.prepare("SELECT model FROM meaning_builds WHERE model <> ? AND completed_at IS NOT NULL ORDER BY completed_at DESC LIMIT 1").get(target)?.model as string | undefined;
    return previous;
  }

  /** Starts a build pass in the background if it is wanted and not running. */
  wake(force = false): void {
    if (!this.wanted()) return;
    if (!force && this.now().getTime() - this.lastWake < this.wakeMs) return;
    this.lastWake = this.now().getTime();
    this.start();
  }

  /** Starts a build pass. Returns at once; `done` waits for it. A stop lets the request that is out answer, so nothing is paid twice. */
  start(): { done: Promise<void>; stop: () => void } {
    this.stopping = false;
    const run = this.running ??= this.pass().catch((error: unknown) => {
      if (!(error instanceof MeaningError && error.code === "stopped")) console.error("Search by meaning could not go on:", error);
    }).finally(() => { this.running = undefined; });
    return { done: run, stop: () => { this.stopping = true; } };
  }

  /** Waits for the pass that runs now, or starts one and waits for it. */
  async run(): Promise<void> {
    if (!this.wanted()) return;
    const { done } = this.start();
    await done;
  }

  stop() { this.stopping = true; }

  /** Deletes every vector of the search by meaning, as when it is switched off. */
  deleteAll(): void {
    this.stopping = true;
    this.db.sqlite.exec("DELETE FROM meaning_embeddings; DELETE FROM meaning_items; DELETE FROM meaning_builds;");
    this.problem = undefined;
    this.lastTotal = undefined;
  }

  /** One pass: every item that belongs to it, each text sent once. */
  private async pass(): Promise<void> {
    const wanted = this.wanted();
    if (!wanted) { this.setProblem("not-agreed", "The search by meaning with OpenAI is off or was not agreed to."); return; }
    const blocked = this.stoppedBy();
    if (blocked) { this.setProblem(blocked.code, blocked.message); return; }
    if (!this.options.embed && !this.options.keys?.openAiKeySlot()) { this.setProblem("no-key", "There is no OpenAI API key. Add one under Models in the settings."); return; }
    this.problem = undefined;
    const indexModel = this.indexModel(wanted.model);
    const price = meaningPriceOf(wanted.model);
    if (!price) { this.setProblem("error", `OpenAI has no such embedding model: ${wanted.model}`); return; }
    const items = await this.items(wanted.sources);
    this.lastTotal = items.length;
    const { sqlite } = this.db;
    const storedItem = sqlite.prepare("SELECT source_hash, item_hash FROM meaning_items WHERE model = ? AND source = ? AND item_id = ?");
    const storedEmbedding = sqlite.prepare("SELECT dims, vector FROM meaning_embeddings WHERE model = ? AND text_hash = ?");
    const insertEmbedding = sqlite.prepare("INSERT OR REPLACE INTO meaning_embeddings (model, text_hash, dims, vector) VALUES (?, ?, ?, ?)");
    const insertItem = sqlite.prepare("INSERT OR REPLACE INTO meaning_items (model, source, item_id, source_hash, item_hash, parts) VALUES (?, ?, ?, ?, ?, ?)");
    const current = new Set(items.map(({ source, id }) => `${source}\0${id}`));

    for (const item of items) {
      if (this.stopping) throw new MeaningError("The pass was stopped.", "stopped");
      // Settings, incognito and the budget are asked again before each item, because all of them can change on the way.
      const now = this.wanted();
      if (!now || now.model !== wanted.model || !now.sources.includes(item.source)) { this.setProblem("not-agreed", "The search by meaning with OpenAI was changed while it was being built."); return; }
      const blocked = this.stoppedBy();
      if (blocked) { this.setProblem(blocked.code, blocked.message); return; }
      const before = storedItem.get(indexModel, item.source, item.id) as { source_hash: string; item_hash: string } | undefined;
      if (before && before.source_hash === item.sourceHash && before.item_hash === item.itemHash) continue;

      const missing: MeaningPassage[] = [];
      for (const passage of item.passages) {
        if (storedEmbedding.get(indexModel, passage.hash)) continue;
        if (missing.some(({ hash }) => hash === passage.hash)) continue;
        missing.push(passage);
      }
      // What has to be sent, one request at a time, stored right after each answer so that a stop loses nothing that was paid for.
      for (let i = 0; i < missing.length; i += this.batch) {
        if (this.stopping) throw new MeaningError("The pass was stopped.", "stopped");
        const chunk = missing.slice(i, i + this.batch);
        await this.send(wanted.model, indexModel, item, chunk, price, (vectors) => {
          return this.db.transaction(() => {
            for (const [at, passage] of chunk.entries()) insertEmbedding.run(indexModel, passage.hash, vectors[at]!.length, new Uint8Array(unit(vectors[at]!).buffer));
          });
        });
      }

      await this.db.scrubbing;
      const parts = item.passages.flatMap((passage) => {
        const have = storedEmbedding.get(indexModel, passage.hash);
        return have ? [{ h: passage.hash, line: passage.line, start: passage.start, end: passage.end }] : [];
      });
      // Only when every passage has its vector: a partial item is no comparison by meaning.
      if (parts.length === item.passages.length) {
        this.db.transaction(() => {
          // What was deleted or changed meanwhile is no longer the item that was sent.
          if (!current.has(`${item.source}\0${item.id}`)) return;
          insertItem.run(indexModel, item.source, item.id, item.sourceHash, item.itemHash, JSON.stringify(parts));
        });
      }
    }

    if (this.stopping) throw new MeaningError("The pass was stopped.", "stopped");
    // Items that are gone, are not chosen any more or stay on this computer: no vector of them stays behind.
    const gone = (sqlite.prepare("SELECT source, item_id FROM meaning_items WHERE model = ?").all(indexModel) as { source: string; item_id: string }[])
      .filter(({ source, item_id }) => !wanted.sources.includes(source as MeaningSource) || !current.has(`${source}\0${item_id}`));
    if (gone.length) this.db.transaction(() => { const del = sqlite.prepare("DELETE FROM meaning_items WHERE model = ? AND source = ? AND item_id = ?"); for (const row of gone) del.run(indexModel, row.source, row.item_id); });
    // Vectors of text that no item of this model holds any more (changed, gone, or kept back now).
    const referenced = new Set<string>();
    for (const row of sqlite.prepare("SELECT parts FROM meaning_items WHERE model = ?").all(indexModel) as { parts: string }[]) for (const part of JSON.parse(row.parts) as { h: string }[]) referenced.add(part.h);
    const stale = (sqlite.prepare("SELECT text_hash FROM meaning_embeddings WHERE model = ?").all(indexModel) as { text_hash: string }[]).filter(({ text_hash }) => !text_hash.startsWith("q:") && !referenced.has(text_hash));
    if (stale.length) this.db.transaction(() => { const del = sqlite.prepare("DELETE FROM meaning_embeddings WHERE model = ? AND text_hash = ?"); for (const { text_hash } of stale) del.run(indexModel, text_hash); });

    // Every item that belongs to it has its vectors: this model is complete. The earlier index is no longer needed, and goes.
    const incomplete = items.some((item) => {
      const row = storedItem.get(indexModel, item.source, item.id) as { source_hash: string; item_hash: string } | undefined;
      return !row || row.source_hash !== item.sourceHash || row.item_hash !== item.itemHash;
    });
    if (!incomplete) {
      this.db.transaction(() => {
        sqlite.prepare("INSERT OR REPLACE INTO meaning_builds (model, completed_at) VALUES (?, ?)").run(indexModel, this.now().toISOString());
        for (const row of sqlite.prepare("SELECT model FROM meaning_builds WHERE model <> ?").all(indexModel) as { model: string }[]) {
          sqlite.prepare("DELETE FROM meaning_items WHERE model = ?").run(row.model);
          sqlite.prepare("DELETE FROM meaning_embeddings WHERE model = ?").run(row.model);
          sqlite.prepare("DELETE FROM meaning_builds WHERE model = ?").run(row.model);
        }
      });
      this.problem = undefined;
    } else this.setProblem("error", "Some texts could not be stored in the index of the search by meaning.");
  }

  /** Sends one request, notes where it went before it goes, and counts what it cost. */
  private async send(model: string, indexModel: string, item: MeaningItem, passages: MeaningPassage[], price: { usdPerMillionTokens: number; priceDate: string }, store: (vectors: number[][]) => void): Promise<void> {
    const sentLog = new SentLog(this.db, this.now), usage = new UsageLog(this.db), now = this.now();
    const texts = passages.map(({ text }) => text);
    const name = `${MODEL_PREFIX}${model}`;
    // The titles are the user's own words, so the list says which pages or records went, and only their names.
    const parts = [{ kind: item.source === "pages" ? "memory" as const : "records" as const, count: texts.length, names: [item.title.slice(0, 120)] }];
    const id = sentLog.begin({ usedFor: "meaning_index", name, place: { at: "provider", name: API_VENDORS["openai-api"].name }, parts, characters: texts.reduce((sum, text) => sum + text.length, 0), text: { input: texts } });
    const began = now.getTime();
    this.requests++;
    try {
      const { vectors, tokens } = await this.embed(model, texts);
      if (vectors.length !== texts.length) throw new MeaningError(`OpenAI returned ${vectors.length} vectors for ${texts.length} texts.`, "error");
      const dims = vectors[0]?.length ?? 0;
      if (!dims || vectors.some((vector) => vector.length !== dims)) throw new MeaningError("OpenAI returned vectors of different sizes.", "error");
      await this.db.scrubbing;
      store(vectors);
      const counted = tokens ?? texts.reduce((sum, text) => sum + estimateTokens(text) + 1, 0);
      const costUsd = (counted / 1_000_000) * price.usdPerMillionTokens;
      const call = usage.record({ at: now.toISOString(), model: name, task: "search_by_meaning", reason: `Search by meaning: text sent to OpenAI for its vectors (${price.priceDate} prices).`, status: "ok", inputTokens: counted, cachedInputTokens: 0, outputTokens: 0, usageSource: tokens === undefined ? "estimated" : "measured", ...(costUsd > 0 && { costUsd }), durationMs: this.now().getTime() - began });
      sentLog.end(id, "ok", { usageId: call.id });
      this.sent += texts.length; this.tokens += counted; this.costUsd += costUsd;
    } catch (error) {
      const failure = error instanceof MeaningError ? error : new MeaningError((error as Error).message, "error", true);
      usage.record({ at: now.toISOString(), model: name, task: "search_by_meaning", reason: `Search by meaning: text sent to OpenAI for its vectors (${price.priceDate} prices).`, status: failure.code === "stopped" ? "stopped" : "error", error: failure.message, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, usageSource: "unknown", durationMs: this.now().getTime() - began });
      sentLog.end(id, failure.unsent ? "unsent" : failure.code === "stopped" ? "stopped" : "error");
      this.setProblem(failure.code, failure.message);
      throw failure;
    }
  }

  /** The vector of a query, from the service once, and from what was stored after that: nothing is paid twice for the same text. */
  private async queryVector(query: string, indexModel: string, model: string, price: { usdPerMillionTokens: number; priceDate: string }): Promise<{ vector: Float32Array; dims: number } | null> {
    if (excludedNow(this.db).has(query) || excludedNow(this.db).in(query)) { this.setProblem("excluded", "The search has words you exclude, so it stayed on this computer."); return null; }
    const text = privateMode(this.db).on ? tryPrivateMode(this.db, query).text : query;
    // A question that was asked before is kept apart from the passages of the notes, so that a pass never drops it.
    const hash = `q:${sha(`query\n${text}`)}`;
    const stored = this.db.sqlite.prepare("SELECT dims, vector FROM meaning_embeddings WHERE model = ? AND text_hash = ?").get(indexModel, hash) as { dims: number; vector: Uint8Array } | undefined;
    if (stored) return { vector: floats(stored.vector), dims: stored.dims };
    const sentLog = new SentLog(this.db, this.now), usage = new UsageLog(this.db), now = this.now();
    const name = `${MODEL_PREFIX}${model}`;
    const id = sentLog.begin({ usedFor: "meaning_query", name, place: { at: "provider", name: API_VENDORS["openai-api"].name }, parts: [], characters: text.length, text: { input: [text] } });
    const began = now.getTime();
    this.requests++;
    try {
      const timeout = AbortSignal.timeout(QUERY_TIMEOUT_MS);
      const { vectors, tokens } = await this.embed(model, [text], timeout);
      const vector = vectors[0];
      if (!vector?.length) throw new MeaningError("OpenAI returned no vector for the search.", "error");
      const counted = tokens ?? estimateTokens(text) + 1;
      const costUsd = (counted / 1_000_000) * price.usdPerMillionTokens;
      await this.db.scrubbing;
      this.db.sqlite.prepare("INSERT OR REPLACE INTO meaning_embeddings (model, text_hash, dims, vector) VALUES (?, ?, ?, ?)").run(indexModel, hash, vector.length, new Uint8Array(unit(vector).buffer));
      const call = usage.record({ at: now.toISOString(), model: name, task: "search_by_meaning", reason: `Search by meaning: your search sent to OpenAI for its vector (${price.priceDate} prices).`, status: "ok", inputTokens: counted, cachedInputTokens: 0, outputTokens: 0, usageSource: tokens === undefined ? "estimated" : "measured", ...(costUsd > 0 && { costUsd }), durationMs: this.now().getTime() - began });
      sentLog.end(id, "ok", { usageId: call.id });
      this.sent += 1; this.tokens += counted; this.costUsd += costUsd;
      return { vector: unit(vector), dims: vector.length };
    } catch (error) {
      const failure = error instanceof MeaningError ? error : new MeaningError((error as Error).message, "error", true);
      usage.record({ at: now.toISOString(), model: name, task: "search_by_meaning", reason: `Search by meaning: your search sent to OpenAI for its vector (${price.priceDate} prices).`, status: failure.code === "stopped" ? "stopped" : "error", error: failure.message, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, usageSource: "unknown", durationMs: this.now().getTime() - began });
      sentLog.end(id, failure.unsent ? "unsent" : failure.code === "stopped" ? "stopped" : "error");
      this.setProblem(failure.code, failure.message);
      return null;
    }
  }

  /** The vector of the search and the model to compare it with, or null with `problem` when it cannot answer now. */
  private async prepare(query: string): Promise<{ vector: Float32Array; dims: number; indexModel: string } | null> {
    const settings = this.settings(), model = settings.memory.openaiEmbedding;
    if (!model) { this.setProblem("off", "Search by meaning is off."); return null; }
    if (!meaningAgreed(settings)) { this.setProblem("not-agreed", "Search by meaning with OpenAI waits for your agreement under Settings → Memory."); return null; }
    const blocked = this.stoppedBy();
    if (blocked) { this.setProblem(blocked.code, blocked.message); return null; }
    const price = meaningPriceOf(model);
    if (!price) { this.setProblem("error", `OpenAI has no such embedding model: ${model}`); return null; }
    if (!this.options.embed && !this.options.keys?.openAiKeySlot()) { this.setProblem("no-key", "There is no OpenAI API key. Add one under Models in the settings."); return null; }
    const indexModel = this.searchModel(model);
    if (!indexModel) { this.setProblem("preparing", "The index of the search by meaning is being prepared, so this search went by words."); return null; }
    const found = await this.queryVector(query, indexModel, indexModel.slice(INDEX_MODEL_PREFIX.length), price);
    if (!found) return null;
    this.problem = undefined;
    return { ...found, indexModel };
  }

  /**
   * Compares pages of the active memory with a query by meaning. Pages that changed or are gone are left out, and a page
   * whose vectors belong to another size is never compared with them.
   */
  async similarPages(query: string, pages: readonly SearchablePage[], allowed?: (path: string) => boolean): Promise<Map<string, Similarity> | null> {
    if (!this.wanted()) return null;
    const prepared = await this.prepare(query);
    if (!prepared) return null;
    const { sqlite } = this.db;
    const current = new Map<string, string>();
    for (const page of pages) if (!allowed || allowed(page.path)) current.set(page.path, sourceHashOf(page.title, page.content));
    if (!current.size) return null;
    const rows = sqlite.prepare(`SELECT i.item_id, i.source_hash, p.value AS part, e.dims, e.vector
      FROM meaning_items i, json_each(i.parts) p
      JOIN meaning_embeddings e ON e.model = i.model AND e.text_hash = json_extract(p.value, '$.h')
      WHERE i.model = ? AND i.source = 'pages'`).all(prepared.indexModel) as { item_id: string; source_hash: string; part: string; dims: number; vector: Uint8Array }[];
    const best = new Map<string, Similarity>();
    for (const row of rows) {
      if (current.get(row.item_id) !== row.source_hash || row.dims !== prepared.dims) continue;
      const part = JSON.parse(row.part) as { line: number; start: number; end: number };
      const similarity = dot(prepared.vector, floats(row.vector));
      const known = best.get(row.item_id);
      if (!known || similarity > known.similarity) best.set(row.item_id, { similarity, line: part.line, start: part.start, end: part.end });
    }
    return best.size ? best : null;
  }

  /**
   * Looks for records (or captures, which are records of the screen) by meaning. Only those with the vectors of the model that
   * answers now, whose text is still the same, and that the filter allows. Best first.
   */
  async similarRecords(query: string, source: "records" | "captures", allow: (record: MeaningRecord) => boolean, limit = 20): Promise<{ recordId: string; similarity: number; line: number; start: number; end: number }[] | null> {
    if (!this.wanted()) return null;
    const prepared = await this.prepare(query);
    if (!prepared) return null;
    const { sqlite } = this.db;
    const rows = sqlite.prepare(`SELECT i.item_id, i.source_hash, p.value AS part, e.dims, e.vector
      FROM meaning_items i, json_each(i.parts) p
      JOIN meaning_embeddings e ON e.model = i.model AND e.text_hash = json_extract(p.value, '$.h')
      WHERE i.model = ? AND i.source = ?`).all(prepared.indexModel, source) as { item_id: string; source_hash: string; part: string; dims: number; vector: Uint8Array }[];
    const best = new Map<string, { similarity: number; line: number; start: number; end: number; sourceHash: string }>();
    for (const row of rows) {
      if (row.dims !== prepared.dims) continue;
      const part = JSON.parse(row.part) as { line: number; start: number; end: number };
      const similarity = dot(prepared.vector, floats(row.vector));
      const known = best.get(row.item_id);
      if (!known || similarity > known.similarity) best.set(row.item_id, { similarity, line: part.line, start: part.start, end: part.end, sourceHash: row.source_hash });
    }
    // Checked against the record as it is now, so that what changed since it was indexed is not shown by its old text.
    const get = sqlite.prepare("SELECT id, title, body, type, properties, status, start_at, due_at, created_at FROM records WHERE id = ?");
    const found: { recordId: string; similarity: number; line: number; start: number; end: number }[] = [];
    for (const [id, hit] of [...best].sort((a, b) => b[1].similarity - a[1].similarity)) {
      const record = get.get(id) as MeaningRecord | undefined;
      if (!record || (source === "captures" ? record.type !== "capture" : record.type === "capture")) continue;
      if (sourceHashOf(record.title, record.body) !== hit.sourceHash || !allow(record)) continue;
      found.push({ recordId: id, similarity: hit.similarity, line: hit.line, start: hit.start, end: hit.end });
      if (found.length >= limit) break;
    }
    return found.length ? found : null;
  }

  /** A word for why a search just answered by words only, or none when meaning answered or it was never agreed to. */
  fallbackCode(): MeaningProblem | undefined {
    const settings = this.settings();
    if (!settings.memory.openaiEmbedding || !meaningAgreed(settings)) return undefined;
    const blocked = this.stoppedBy();
    if (blocked) return blocked.code;
    if (this.problem && ["error", "key-failed", "offline", "preparing", "excluded"].includes(this.problem.code)) return this.problem.code;
    if (!this.searchModel(settings.memory.openaiEmbedding)) return "preparing";
    return undefined;
  }

  /** Why searches go by words only right now, as one line, or nothing when they do not. For a screen that only shows it. */
  problemLine(): string | undefined {
    const settings = this.settings();
    if (!settings.memory.openaiEmbedding) return undefined;
    const blocked = this.stoppedBy();
    if (blocked) return blocked.message;
    if (!meaningAgreed(settings)) return "Search by meaning with OpenAI waits for your agreement under Settings → Memory.";
    if (this.problem?.code === "error" || this.problem?.code === "key-failed" || this.problem?.code === "offline") return this.problem.message;
    if (!this.searchModel(settings.memory.openaiEmbedding)) return "The index of the search by meaning is being prepared, so this search went by words.";
    return undefined;
  }
}

/** Only a built-in memory has pages that Solum reads for this; a plugin's program can send what it gets, so it is not read here. */
export const hasMeaningPages = (adapter: MemoryAdapter | undefined): boolean =>
  !!adapter && !adapter.kind.startsWith("custom:") && !!adapter.outlines;
