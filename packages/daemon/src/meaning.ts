import {
  API_VENDORS, ApiKeys, DEFAULT_MEANING_SOURCES, MEANING_SOURCES, OPENAI_EMBEDDING_MODEL_IDS, apiKeyLabel, budgetStatus, getSettings,
  meaningAgreed, meaningChoice, meaningConsent, meaningSources, toMillis,
  type MeaningRecord, type MeaningSource, type RecordSearchFilters, type RecordSearchHit,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import type { Input } from "./validate.js";

/** What the settings screen of the search by meaning shows: the state, the estimate of the text that would go out, and the key. */
export async function meaningStatus(ctx: SolumContext, query: Input) {
  const settings = getSettings(ctx.db);
  const askedModel = typeof query.model === "string" ? query.model : undefined;
  const model = askedModel || settings.memory.openaiEmbedding || OPENAI_EMBEDDING_MODEL_IDS[0];
  if (!(OPENAI_EMBEDDING_MODEL_IDS as readonly string[]).includes(model)) throw new HttpError(400, "That is not an OpenAI embedding model that Solum knows.");
  const askedSources = typeof query.sources === "string" ? query.sources.split(",").map((source) => source.trim()).filter(Boolean) : undefined;
  if (askedSources?.some((source) => !(MEANING_SOURCES as readonly string[]).includes(source))) throw new HttpError(400, `sources must be among: ${MEANING_SOURCES.join(", ")}.`);
  const sources = askedSources ? MEANING_SOURCES.filter((source) => askedSources.includes(source)) : (settings.memory.openaiEmbedding ? meaningSources(settings) : [...DEFAULT_MEANING_SOURCES]);
  const keys = new ApiKeys(ctx.db), slot = keys.openAiKeySlot();
  const saved = keys.list().find(({ vendor, hasKey }) => vendor === "openai-api" && hasKey);
  const estimate = await ctx.meaning.estimate(model, sources as MeaningSource[]);
  const budget = budgetStatus(ctx.db);
  return {
    status: ctx.meaning.status(),
    choice: meaningChoice(settings),
    agreed: meaningAgreed(settings),
    model, sources, consent: meaningConsent(model, sources), estimate,
    key: { saved: !!saved, ready: !!slot, ...(slot && saved && { label: apiKeyLabel(saved) }), vendor: API_VENDORS["openai-api"].name },
    budget: { limitUsd: budget.limitUsd, spentUsd: budget.spentUsd, usedUp: budget.usedUp },
  };
}

/**
 * Records and captures that the search by meaning found, next to those that the words found. The words keep their order
 * and their count; a record that only the meaning found comes with the passage that fits.
 */
export async function withMeaningRecords(ctx: SolumContext, query: string, filters: RecordSearchFilters, hits: RecordSearchHit[], limit: number): Promise<RecordSearchHit[]> {
  const settings = getSettings(ctx.db);
  if (!settings.memory.openaiEmbedding) return hits;
  const sources = meaningSources(settings);
  const wantsRecords = sources.includes("records") && filters.type !== "capture";
  const wantsCaptures = filters.captures !== false && sources.includes("captures") && (filters.type === undefined || filters.type === "capture");
  if (!wantsRecords && !wantsCaptures) return hits;
  const since = filters.since ? toMillis(filters.since) : undefined, until = filters.until ? toMillis(filters.until, true) : undefined;
  const allowed = (record: MeaningRecord): boolean => {
    if (filters.type && record.type !== filters.type) return false;
    if (filters.app) {
      let app = "";
      try { app = String((JSON.parse(record.properties || "{}") as { appName?: string }).appName ?? ""); } catch { /* none */ }
      if (app.normalize("NFC").toLowerCase() !== filters.app.normalize("NFC").toLowerCase() && app.normalize("NFD").toLowerCase() !== filters.app.normalize("NFD").toLowerCase()) return false;
    }
    const happened = Date.parse(record.start_at ?? record.due_at ?? record.created_at);
    if (since !== undefined && !(happened >= since)) return false;
    if (until !== undefined && !(happened <= until)) return false;
    return true;
  };
  const semantic: { hit: RecordSearchHit; similarity: number }[] = [];
  const found: { recordId: string; similarity: number; line: number; start: number; end: number }[] = [];
  for (const source of [...(wantsRecords ? ["records"] : []), ...(wantsCaptures ? ["captures"] : [])] as ("records" | "captures")[]) {
    const got = await ctx.meaning.similarRecords(query, source, allowed, 40).catch(() => null);
    if (got) found.push(...got);
  }
  if (!found.length) return hits;
  // How far above the usual page each one is, as for the pages of the memory: a model's numbers have their own scale.
  const similarities = found.map(({ similarity }) => similarity).sort((a, b) => a - b);
  const typical = similarities.length > 2 ? similarities[Math.floor((similarities.length - 1) / 2)]! : 0;
  const best = similarities.at(-1) ?? 0;
  const from = Math.min(typical, best - 0.1);
  const getRecord = ctx.db.sqlite.prepare("SELECT id, type, title, body, properties, start_at, due_at, created_at FROM records WHERE id = ?");
  // A capture is a moment, in its own store (#957), with the same fields as a record for what is answered from it.
  const getMoment = ctx.db.sqlite.prepare("SELECT id, 'capture' AS type, title, body, properties, at AS start_at, NULL AS due_at, created_at FROM moments WHERE id = ?");
  for (const { recordId, similarity, line, start, end } of found) {
    const row = (getRecord.get(recordId) ?? getMoment.get(recordId)) as { id: string; type: string; title: string; body: string; properties: string; start_at: string | null; due_at: string | null; created_at: string } | undefined;
    if (!row) continue;
    const relative = best > from ? Math.max(0, Math.min(1, (similarity - from) / (best - from))) : 1;
    let app: string | undefined;
    try { app = (JSON.parse(row.properties || "{}") as { appName?: string }).appName; } catch { /* none */ }
    const passage = row.body.slice(start, end).trim().slice(0, 400);
    semantic.push({ similarity: relative, hit: { recordId, type: row.type as RecordSearchHit["type"], title: row.title, at: row.start_at ?? row.due_at ?? row.created_at, ...(app && { app }), excerpt: passage || row.body.slice(0, 400), inText: true, line: line + 1, score: relative } });
  }
  const keywordWeight = settings.memory.keywordWeight, vectorWeight = settings.memory.vectorWeight, total = keywordWeight + vectorWeight;
  const kw = total ? keywordWeight / total : 0.5, vec = total ? vectorWeight / total : 0.5;
  const most = hits.reduce((max, { score }) => Math.max(max, score), 0) || 1;
  const byId = new Map<string, { hit: RecordSearchHit; score: number; keyword: number }>();
  for (const [at, hit] of hits.entries()) {
    const relative = Math.max(0, hit.score) / most;
    byId.set(hit.recordId, { hit, score: kw * relative + (at + 1) * 1e-6, keyword: relative });
  }
  for (const { hit, similarity } of semantic) {
    const known = byId.get(hit.recordId);
    if (known) byId.set(hit.recordId, { ...known, score: known.score + vec * similarity, hit: { ...known.hit, excerpt: similarity > 0.6 && hit.excerpt ? hit.excerpt : known.hit.excerpt } });
    else if (similarity >= 0.6) byId.set(hit.recordId, { hit: { ...hit, score: vec * similarity }, score: vec * similarity, keyword: 0 });
  }
  return [...byId.values()].sort((a, b) => b.score - a.score).slice(0, Math.max(0, limit)).map(({ hit, score }) => ({ ...hit, score: Math.round(score * 1000) / 1000 }));
}

/** A build pass is started right after the answer that changed the settings or asked a search, never inside its transaction. */
export function kickMeaning(ctx: SolumContext, force = false): void {
  const timer = setTimeout(() => {
    // The answer may have been the last thing of a workspace that is closing now.
    if (ctx.closing?.signal.aborted || !ctx.db.sqlite.isOpen) return;
    try { ctx.meaning.wake(force); } catch (error) { console.error("Search by meaning could not be started:", error); }
  }, 0);
  timer.unref?.();
}
