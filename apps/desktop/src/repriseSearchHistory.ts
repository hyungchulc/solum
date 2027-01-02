/**
 * Reprise's saved memory search history, ported from `Sources/RepriseCore/SearchHistory.swift:3-80`.
 *
 * Reprise keeps the last three searches a person made, newest first, with the answer each one gave so
 * that opening it again needs no model and no new search. A query is trimmed, capped at 8 KiB of UTF-8,
 * deduplicated without regard to case or accents, and pushes out the oldest entry past three. A saved
 * answer is kept only while it fits the bounds Reprise sets (200 moments, 200 citations, 12 turns of up
 * to 96 citations and 8 KiB per question, 1 MiB of JSON); one that does not is dropped and an earlier
 * answer for the same query stays. Restoring an answer reads only the original evidence IDs (at most
 * 200 + 12 * 96 of them), so deleted moments drop out of its citations and the count of missing ones is
 * reported.
 *
 * Everything here is pure data and string work: no file, no cipher, no model. Reprise seals
 * `search-history.json` with its vault cipher and stores it in the vault folder; in Solum's plaintext
 * workspace the caller owns where the serialized history lives and guards the file size with
 * `MAX_HISTORY_BYTES` through `parseSearchHistory`. `savedAt` and `day` are milliseconds since 1970,
 * as `Date.now()` gives them, where Swift uses `Date`.
 */

/** Entries kept, `entries.prefix(3)` in SearchHistory.record. */
export const MAX_RECENT_SEARCHES = 3
/** Longest query kept, `query.utf8.count <= 8 * 1024`. */
export const MAX_QUERY_BYTES = 8 * 1024
/** Most evidence IDs in one saved answer (`value.momentIDs.count <= 200`). */
export const MAX_MOMENT_IDS = 200
/** Most citations in one saved response (`value.response.citations.count <= 200`). */
export const MAX_CITATIONS = 200
/** Most turns in one saved answer (`(value.turns?.count ?? 0) <= 12`). */
export const MAX_TURNS = 12
/** Most citations in one saved turn (`$0.response.citations.count <= 96`). */
export const MAX_TURN_CITATIONS = 96
/** Largest saved answer that is kept, `data.count <= 1_024 * 1_024`. */
export const MAX_RESULT_BYTES = 1024 * 1024
/** Largest search history file that is read, `size <= 4 * 1_024 * 1_024` in SearchHistory.load. */
export const MAX_HISTORY_BYTES = 4 * 1024 * 1024
/** Most evidence IDs a restore reads, `ids.prefix(200 + 12 * 96)`. */
export const MAX_RESTORE_IDS = MAX_MOMENT_IDS + MAX_TURNS * MAX_TURN_CITATIONS

/** A citation to one moment, the part of `AICitation` the history needs. */
export interface SavedSearchCitation {
  momentID: string
  label: string
}

/** The response of a saved answer. Extra fields of the provider response (usage, coverage, context) pass through. */
export interface SavedSearchResponse {
  text: string
  citations: SavedSearchCitation[]
  [key: string]: unknown
}

/** One turn of a saved search conversation. */
export interface SavedSearchTurn {
  question: string
  response: SavedSearchResponse
  id?: string
}

/** A saved answer with the evidence it quoted, `SavedSearchResult` in SearchHistory.swift:3-31. */
export interface SavedSearchResult {
  response: SavedSearchResponse
  momentIDs: string[]
  savedAt: number
  appName?: string
  kind?: string
  day?: number
  turns?: SavedSearchTurn[]
}

/** One recent search: the query as typed and, when one was saved, its answer. */
export interface SearchHistoryEntry {
  query: string
  result?: SavedSearchResult
}

/** What `SavedSearchResult.init` takes: moments become their IDs and at most the last 12 turns are kept. */
export interface SavedSearchResultInit {
  response: SavedSearchResponse
  moments: readonly (string | { id: string })[]
  appName?: string
  kind?: string
  day?: number
  turns?: readonly SavedSearchTurn[]
  savedAt?: number
}

/** What a restore found: the answer and turns with only the citations still present, their moments, and the count missing. */
export interface RestoredSavedSearch<Moment = unknown> {
  response: SavedSearchResponse
  moments: Moment[]
  turns: SavedSearchTurn[]
  missingCount: number
}

const encoder = new TextEncoder()

/** The UTF-8 byte length of a string, as Swift's `utf8.count`. */
export function utf8Length(text: string): number {
  return encoder.encode(text).length
}

/**
 * The key two queries match on: case-insensitive and diacritic-insensitive, as
 * `compare(_:options: [.caseInsensitive, .diacriticInsensitive])` in SearchHistory.matches. NFD splits
 * an accented letter into its base and marks, the marks are removed, and the rest is lowercased.
 */
export function searchQueryKey(query: string): string {
  return query.normalize('NFD').toLowerCase().replace(/\p{M}/gu, '')
}

/** Whether two queries name the same search. */
export function sameSearchQuery(left: string, right: string): boolean {
  return searchQueryKey(left) === searchQueryKey(right)
}

/** Builds a saved answer as `SavedSearchResult.init` does: moments to IDs and only the last 12 turns. */
export function createSavedSearchResult(init: SavedSearchResultInit): SavedSearchResult {
  const result: SavedSearchResult = {
    response: init.response,
    momentIDs: init.moments.map(moment => (typeof moment === 'string' ? moment : moment.id)),
    savedAt: init.savedAt ?? Date.now(),
  }
  if (init.appName !== undefined) result.appName = init.appName
  if (init.kind !== undefined) result.kind = init.kind
  if (init.day !== undefined) result.day = init.day
  if (init.turns !== undefined) result.turns = init.turns.slice(-MAX_TURNS)
  return result
}

/**
 * Whether a saved answer stays inside Reprise's bounds (SearchHistory.record): 200 moments, 200
 * citations, 12 turns, each turn's question at most 8 KiB and its response at most 96 citations, and
 * the encoded JSON at most 1 MiB. A value that cannot be encoded is not kept, as `try? JSONEncoder`.
 */
export function savedSearchResultFits(result: SavedSearchResult): boolean {
  if (result.momentIDs.length > MAX_MOMENT_IDS) return false
  if (result.response.citations.length > MAX_CITATIONS) return false
  const turns = result.turns ?? []
  if (turns.length > MAX_TURNS) return false
  if (!turns.every(turn => utf8Length(turn.question) <= MAX_QUERY_BYTES && turn.response.citations.length <= MAX_TURN_CITATIONS)) return false
  try {
    return utf8Length(JSON.stringify(result)) <= MAX_RESULT_BYTES
  } catch {
    return false
  }
}

/** The evidence IDs a restore reads: the answer's moments then every turn's citations, unique, at most 200 + 12 * 96. */
export function savedSearchMomentIDs(result: SavedSearchResult): string[] {
  const ids: string[] = []
  const seen = new Set<string>()
  const candidates = [
    ...result.momentIDs,
    ...(result.turns ?? []).flatMap(turn => turn.response.citations.map(citation => citation.momentID)),
  ]
  for (const id of candidates) {
    if (seen.has(id)) continue
    seen.add(id)
    ids.push(id)
    if (ids.length >= MAX_RESTORE_IDS) break
  }
  return ids
}

/**
 * Restores a saved answer from the moments that still exist (`SavedSearchResult.restore(from:)`).
 * Reads only the original evidence IDs, never searches again and asks no model. Citations whose
 * moment is gone are removed from the answer and from every turn; `missingCount` says how many
 * evidence IDs were not found. The answer's text is returned as it was saved.
 */
export function restoreSavedSearch<Moment = unknown>(
  saved: SavedSearchResult,
  lookup: ReadonlyMap<string, Moment> | ((id: string) => Moment | undefined),
): RestoredSavedSearch<Moment> {
  const find = typeof lookup === 'function' ? lookup : (id: string) => lookup.get(id)
  const ids = savedSearchMomentIDs(saved)
  const loaded = new Map<string, Moment>()
  for (const id of ids) {
    const moment = find(id)
    if (moment !== undefined) loaded.set(id, moment)
  }
  const available = new Set(loaded.keys())
  const keep = (response: SavedSearchResponse): SavedSearchResponse => ({
    ...response,
    citations: response.citations.filter(citation => available.has(citation.momentID)),
  })
  const response = keep(saved.response)
  const turns = (saved.turns ?? []).map(turn => ({ ...turn, response: keep(turn.response) }))
  const moments: Moment[] = []
  for (const id of saved.momentIDs) {
    if (loaded.has(id)) moments.push(loaded.get(id) as Moment)
  }
  return { response, moments, turns, missingCount: ids.length - loaded.size }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isSavedSearchResponse(value: unknown): value is SavedSearchResponse {
  if (!isRecord(value) || typeof value.text !== 'string' || !Array.isArray(value.citations)) return false
  return value.citations.every(citation => isRecord(citation) && typeof citation.momentID === 'string' && typeof citation.label === 'string')
}

function isSavedSearchTurn(value: unknown): value is SavedSearchTurn {
  return isRecord(value) && typeof value.question === 'string' && isSavedSearchResponse(value.response)
}

function isSavedSearchResult(value: unknown): value is SavedSearchResult {
  if (!isRecord(value)) return false
  if (!isSavedSearchResponse(value.response) || !Array.isArray(value.momentIDs) || !value.momentIDs.every(id => typeof id === 'string')) return false
  if (typeof value.savedAt !== 'number' || !Number.isFinite(value.savedAt)) return false
  if (value.appName !== undefined && typeof value.appName !== 'string') return false
  if (value.kind !== undefined && typeof value.kind !== 'string') return false
  if (value.day !== undefined && (typeof value.day !== 'number' || !Number.isFinite(value.day))) return false
  if (value.turns !== undefined && !(Array.isArray(value.turns) && value.turns.every(isSavedSearchTurn))) return false
  return true
}

function isSearchHistoryEntry(value: unknown): value is SearchHistoryEntry {
  if (!isRecord(value) || typeof value.query !== 'string') return false
  return value.result === undefined || value.result === null || isSavedSearchResult(value.result)
}

/**
 * The recent searches of one search surface. Newest first, at most three, each query unique under
 * `sameSearchQuery`. `record` is `SearchHistory.record`, `resultFor` is `result(for:)`, and
 * `queries` is the list the recent-search chips show.
 */
export class SearchHistory {
  private items: SearchHistoryEntry[] = []

  /** The saved entries, newest first. */
  get entries(): readonly SearchHistoryEntry[] {
    return this.items
  }

  /** The recent queries, newest first. */
  get queries(): string[] {
    return this.items.map(entry => entry.query)
  }

  /** Whether nothing has been recorded. */
  get isEmpty(): boolean {
    return this.items.length === 0
  }

  /** The saved answer for a query, matched without case or accents. */
  resultFor(query: string): SavedSearchResult | undefined {
    return this.items.find(entry => sameSearchQuery(entry.query, query))?.result
  }

  /**
   * Records a search at the top of the list. The query is trimmed; an empty one, or one over 8 KiB of
   * UTF-8, is ignored. Every earlier entry with the same query (case- and accent-insensitive) is
   * removed and its saved answer is carried over when the new search has none, or when the new answer
   * does not fit `savedSearchResultFits`. The list is then cut to three, dropping the oldest.
   */
  record(query: string, result?: SavedSearchResult): void {
    const text = query.trim()
    if (text === '' || utf8Length(text) > MAX_QUERY_BYTES) return
    const old = this.resultFor(text)
    this.items = this.items.filter(entry => !sameSearchQuery(entry.query, text))
    const bounded = result !== undefined && savedSearchResultFits(result) ? result : undefined
    const kept = bounded ?? old
    this.items.unshift(kept ? { query: text, result: kept } : { query: text })
    this.items = this.items.slice(0, MAX_RECENT_SEARCHES)
  }

  /** Forgets one query and its saved answer, matched without case or accents. Returns whether it was there. */
  remove(query: string): boolean {
    const before = this.items.length
    this.items = this.items.filter(entry => !sameSearchQuery(entry.query, query))
    return this.items.length !== before
  }

  /** Forgets every recent search. */
  clear(): void {
    this.items = []
  }

  /** The encoded form `SearchHistory.save` writes: `{ entries: [{ query, result? }] }`. */
  toJSON(): { entries: SearchHistoryEntry[] } {
    return { entries: this.items.map(entry => (entry.result ? { query: entry.query, result: entry.result } : { query: entry.query })) }
  }

  /**
   * Decodes a stored history as `SearchHistory.init(from:)` does: the `entries` array, or the older
   * `queries` array of plain strings with no answers. Only the first three are read, re-recorded
   * oldest to newest so the order, deduplication and limits are applied again, and any entry or
   * answer that does not have the expected shape leaves the history empty.
   */
  static fromJSON(value: unknown): SearchHistory {
    const history = new SearchHistory()
    if (!isRecord(value)) return history
    let saved: SearchHistoryEntry[] = []
    if (Array.isArray(value.entries)) {
      if (!value.entries.every(isSearchHistoryEntry)) return new SearchHistory()
      saved = value.entries.map(entry => (entry.result ? { query: entry.query, result: entry.result } : { query: entry.query }))
    } else if (value.entries !== undefined && value.entries !== null) {
      return new SearchHistory()
    } else if (Array.isArray(value.queries)) {
      if (!value.queries.every(query => typeof query === 'string')) return new SearchHistory()
      saved = value.queries.map(query => ({ query: query as string }))
    } else if (value.queries !== undefined && value.queries !== null) {
      return new SearchHistory()
    }
    for (const entry of saved.slice(0, MAX_RECENT_SEARCHES).reverse()) history.record(entry.query, entry.result)
    return history
  }

  /**
   * Decodes the contents of `search-history.json`. As `SearchHistory.load`, a file over 4 MiB, one
   * that cannot be parsed, or text with another shape leaves an empty history. The caller reads and
   * seals the file; nothing here touches disk.
   */
  static parse(raw: string | null | undefined): SearchHistory {
    if (raw === null || raw === undefined || raw === '') return new SearchHistory()
    if (utf8Length(raw) > MAX_HISTORY_BYTES) return new SearchHistory()
    try {
      return SearchHistory.fromJSON(JSON.parse(raw))
    } catch {
      return new SearchHistory()
    }
  }
}
