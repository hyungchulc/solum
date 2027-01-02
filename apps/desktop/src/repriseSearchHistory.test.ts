import { describe, expect, it } from 'vitest'
import {
  MAX_CITATIONS, MAX_HISTORY_BYTES, MAX_MOMENT_IDS, MAX_QUERY_BYTES, MAX_RECENT_SEARCHES, MAX_RESTORE_IDS, MAX_RESULT_BYTES,
  MAX_TURN_CITATIONS, MAX_TURNS, SavedSearchResult, SavedSearchResponse, SearchHistory, createSavedSearchResult,
  restoreSavedSearch, sameSearchQuery, savedSearchMomentIDs, savedSearchResultFits, searchQueryKey, utf8Length,
} from './repriseSearchHistory'

const response = (text = 'Previously answered [1]', citations = [{ momentID: 'first', label: '1' }]): SavedSearchResponse => ({
  text,
  citations,
  usage: { provider: 'claude', model: 'saved-model', inputTokens: 12, outputTokens: 8 },
})
const moment = (id: string) => ({ id, appName: 'Meeting', text: 'Original evidence ' + id })

describe('the Reprise search history limits', () => {
  it('keeps the three entries, 8 KiB queries and answer bounds of SearchHistory.swift', () => {
    expect(MAX_RECENT_SEARCHES).toBe(3)
    expect(MAX_QUERY_BYTES).toBe(8 * 1024)
    expect([MAX_MOMENT_IDS, MAX_CITATIONS, MAX_TURNS, MAX_TURN_CITATIONS]).toEqual([200, 200, 12, 96])
    expect([MAX_RESULT_BYTES, MAX_HISTORY_BYTES]).toEqual([1024 * 1024, 4 * 1024 * 1024])
    expect(MAX_RESTORE_IDS).toBe(200 + 12 * 96)
  })

  it('matches queries without case or accents', () => {
    expect(sameSearchQuery('MEETING notes', 'meeting notes')).toBe(true)
    expect(sameSearchQuery('CAFE', 'café')).toBe(true)
    expect(sameSearchQuery('Straße', 'STRASSE')).toBe(false)
    expect(sameSearchQuery('meeting ', 'meeting')).toBe(false)
    expect(searchQueryKey('Café')).toBe('cafe')
    expect(sameSearchQuery('회의 메모', '회의 메모')).toBe(true)
    expect(searchQueryKey('회의 메모')).toBe('회의 메모'.normalize('NFD'))
  })

  it('counts UTF-8 bytes as Swift does', () => {
    expect(utf8Length('abc')).toBe(3)
    expect(utf8Length('한')).toBe(3)
    expect(utf8Length('😀')).toBe(4)
  })
})

describe('saved search results', () => {
  it('turns moments into IDs, keeps the last 12 turns and the optional fields', () => {
    const turns = Array.from({ length: 14 }, (_, index) => ({ question: 'q' + index, response: response('a' + index, []) }))
    const saved = createSavedSearchResult({ response: response(), moments: [moment('second'), 'first'], appName: 'Meeting', kind: 'meeting', day: 1_700_000_000_000, savedAt: 1_700_000_000_001, turns })
    expect(saved.momentIDs).toEqual(['second', 'first'])
    expect(saved.savedAt).toBe(1_700_000_000_001)
    expect([saved.appName, saved.kind, saved.day]).toEqual(['Meeting', 'meeting', 1_700_000_000_000])
    expect(saved.turns!.map(turn => turn.question)).toEqual(['q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9', 'q10', 'q11', 'q12', 'q13'])
    expect(createSavedSearchResult({ response: response(), moments: [] }).savedAt).toBeGreaterThan(0)
  })

  it('keeps a result only while it is inside every bound', () => {
    const base = () => createSavedSearchResult({ response: response('ok', [{ momentID: 'a', label: '1' }]), moments: ['a'], savedAt: 1 })
    expect(savedSearchResultFits(base())).toBe(true)
    expect(savedSearchResultFits({ ...base(), momentIDs: Array.from({ length: 200 }, (_, index) => 'm' + index) })).toBe(true)
    expect(savedSearchResultFits({ ...base(), momentIDs: Array.from({ length: 201 }, (_, index) => 'm' + index) })).toBe(false)
    expect(savedSearchResultFits({ ...base(), response: response('ok', Array.from({ length: 201 }, (_, index) => ({ momentID: 'm' + index, label: String(index) }))) })).toBe(false)
    expect(savedSearchResultFits({ ...base(), response: response('ok', Array.from({ length: 200 }, (_, index) => ({ momentID: 'm' + index, label: String(index) }))) })).toBe(true)
    const turn = (index: number) => ({ question: 'q' + index, response: response('a', [{ momentID: 'a', label: '1' }]) })
    expect(savedSearchResultFits({ ...base(), turns: Array.from({ length: 13 }, (_, index) => turn(index)) })).toBe(false)
    expect(savedSearchResultFits({ ...base(), turns: Array.from({ length: 12 }, (_, index) => turn(index)) })).toBe(true)
    expect(savedSearchResultFits({ ...base(), turns: [{ question: 'q', response: response('a', Array.from({ length: 97 }, (_, index) => ({ momentID: 'm' + index, label: 'x' }))) }] })).toBe(false)
    expect(savedSearchResultFits({ ...base(), turns: [{ question: 'q', response: response('a', Array.from({ length: 96 }, (_, index) => ({ momentID: 'm' + index, label: 'x' }))) }] })).toBe(true)
    expect(savedSearchResultFits({ ...base(), turns: [{ question: '가'.repeat(2731), response: response('a', []) }] })).toBe(false)
    expect(savedSearchResultFits({ ...base(), turns: [{ question: '가'.repeat(2730), response: response('a', []) }] })).toBe(true)
    expect(savedSearchResultFits({ ...base(), response: response('x'.repeat(MAX_RESULT_BYTES)) })).toBe(false)
    expect(savedSearchResultFits({ ...base(), response: response('x'.repeat(MAX_RESULT_BYTES - 500)) })).toBe(true)
  })

  it('drops a cyclic result instead of throwing', () => {
    const cyclic = createSavedSearchResult({ response: response(), moments: [] }) as SavedSearchResult & { self?: unknown }
    cyclic.self = cyclic
    expect(savedSearchResultFits(cyclic)).toBe(false)
  })
})

describe('recording recent searches', () => {
  it('keeps three unique queries newest first, trimming and ignoring empty ones', () => {
    const history = new SearchHistory()
    for (const query of ['first', 'second', 'third', 'fourth', ' SECOND ', '   ']) history.record(query)
    expect(history.queries).toEqual(['SECOND', 'fourth', 'third'])
    expect(history.entries).toHaveLength(3)
    expect(history.entries.every(entry => entry.result === undefined)).toBe(true)
    expect(history.isEmpty).toBe(false)
  })

  it('ignores queries over 8 KiB of UTF-8', () => {
    const history = new SearchHistory()
    history.record('a'.repeat(MAX_QUERY_BYTES))
    history.record('a'.repeat(MAX_QUERY_BYTES + 1))
    expect(history.queries).toEqual(['a'.repeat(MAX_QUERY_BYTES)])
    const korean = new SearchHistory()
    korean.record('가'.repeat(2730))
    korean.record('나'.repeat(2731))
    expect(korean.queries).toEqual(['가'.repeat(2730)])
  })

  it('carries a saved answer over to a repeated query and keeps it while bounded', () => {
    const history = SearchHistory.fromJSON({ queries: ['old', 'earlier'] })
    expect(history.queries).toEqual(['old', 'earlier'])
    expect(history.resultFor('old')).toBeUndefined()
    const saved = createSavedSearchResult({ response: response('Saved', []), moments: [], savedAt: 1 })
    history.record('new', saved)
    history.record('NEW')
    expect(history.queries).toEqual(['NEW', 'old', 'earlier'])
    expect(history.resultFor('new')?.response.text).toBe('Saved')
    // A later answer inside the bounds replaces the saved one; one outside the bounds leaves it.
    const replaced = createSavedSearchResult({ response: response('Second answer', []), moments: [], savedAt: 2 })
    history.record('new', replaced)
    expect(history.resultFor('new')?.response.text).toBe('Second answer')
    const tooBig = createSavedSearchResult({ response: response('x'.repeat(MAX_RESULT_BYTES), []), moments: [], savedAt: 3 })
    history.record('new', tooBig)
    expect(history.resultFor('new')?.response.text).toBe('Second answer')
    for (const query of ['a', 'b', 'c']) history.record(query)
    expect(history.resultFor('new')).toBeUndefined()
    expect(history.queries).toEqual(['c', 'b', 'a'])
  })

  it('replaces an answer with none only when a new bounded one is given', () => {
    const history = new SearchHistory()
    const saved = createSavedSearchResult({ response: response('Saved', []), moments: [], savedAt: 1 })
    history.record('café', saved)
    history.record('CAFE')
    expect(history.queries).toEqual(['CAFE'])
    expect(history.resultFor('café')?.response.text).toBe('Saved')
    const unfitted = { ...saved, response: response('bad', Array.from({ length: 201 }, (_, index) => ({ momentID: 'm' + index, label: 'x' }))), savedAt: 2 }
    history.record('cafe', unfitted)
    expect(history.resultFor('cafe')?.response.text).toBe('Saved')
  })

  it('forgets one query or every query', () => {
    const history = new SearchHistory()
    for (const query of ['one', 'two']) history.record(query)
    expect(history.remove('ONE')).toBe(true)
    expect(history.queries).toEqual(['two'])
    expect(history.remove('one')).toBe(false)
    history.clear()
    expect(history.queries).toEqual([])
    expect(history.isEmpty).toBe(true)
  })
})

describe('reading and writing the history file', () => {
  it('round trips through JSON as { entries }', () => {
    const history = new SearchHistory()
    const saved = createSavedSearchResult({ response: response(), moments: [moment('first')], appName: 'Meeting', kind: 'meeting', day: 5, savedAt: 10 })
    history.record('meeting notes', saved)
    history.record('second')
    const json = JSON.stringify(history)
    expect(JSON.parse(json)).toEqual({ entries: [{ query: 'second' }, { query: 'meeting notes', result: saved }] })
    const loaded = SearchHistory.parse(json)
    expect(loaded.queries).toEqual(['second', 'meeting notes'])
    expect(loaded.resultFor('MEETING notes')).toEqual(saved)
    expect(loaded.resultFor('second')).toBeUndefined()
  })

  it('reads the older queries array and only the first three entries', () => {
    const legacy = SearchHistory.parse('{"queries":["old","earlier"]}')
    expect(legacy.queries).toEqual(['old', 'earlier'])
    expect(legacy.resultFor('old')).toBeUndefined()
    const many = SearchHistory.parse('{"entries":[{"query":"a"},{"query":"b"},{"query":"c"},{"query":"d"}]}')
    expect(many.queries).toEqual(['a', 'b', 'c'])
    const legacyMany = SearchHistory.parse('{"queries":["a","b","c","d"]}')
    expect(legacyMany.queries).toEqual(['a', 'b', 'c'])
  })

  it('leaves an empty history for a missing, oversized, unreadable or misshapen file', () => {
    expect(SearchHistory.parse(null).queries).toEqual([])
    expect(SearchHistory.parse('').queries).toEqual([])
    expect(SearchHistory.parse('not json').queries).toEqual([])
    expect(SearchHistory.parse(JSON.stringify({ entries: 'nope' })).queries).toEqual([])
    expect(SearchHistory.parse(JSON.stringify({ entries: [{ query: 3 }] })).queries).toEqual([])
    expect(SearchHistory.parse(JSON.stringify({ entries: [{ query: 'a', result: { response: 'no' } }] })).queries).toEqual([])
    expect(SearchHistory.parse(JSON.stringify({ queries: ['ok', 4] })).queries).toEqual([])
    const big = JSON.stringify({ queries: ['a'], pad: 'x'.repeat(MAX_HISTORY_BYTES) })
    expect(SearchHistory.parse(big).queries).toEqual([])
    const fitted = JSON.stringify({ queries: ['a'], pad: 'x'.repeat(MAX_HISTORY_BYTES - 100) })
    expect(SearchHistory.parse(fitted).queries).toEqual(['a'])
  })
})

describe('restoring a saved answer', () => {
  const citation = (momentID: string, label: string) => ({ momentID, label })

  it('restores evidence beyond two hundred IDs from the saved conversation', () => {
    const turns = Array.from({ length: 3 }, (_, turn) => ({
      question: 'Interval ' + turn,
      response: response('Saved overview', Array.from({ length: 96 }, (_, index) => citation(`${turn}-${index}`, 'M' + (index + 1)))),
    }))
    const saved = createSavedSearchResult({ response: turns[2]!.response, moments: [], turns, savedAt: 1 })
    const store = new Map<string, { id: string }>()
    for (const turn of turns) for (const item of turn.response.citations) store.set(item.momentID, { id: item.momentID })
    expect(savedSearchMomentIDs(saved)).toHaveLength(3 * 96)
    const restored = restoreSavedSearch(saved, store)
    expect(restored.turns).toEqual(turns)
    expect(restored.missingCount).toBe(0)
    expect(restored.moments).toEqual([])
  })

  it('reads only the original evidence IDs, unique and capped at 200 + 12 * 96', () => {
    const citations = Array.from({ length: 96 }, (_, index) => citation('t0-' + index, String(index)))
    const turns = Array.from({ length: 12 }, (_, turn) => ({ question: 'q' + turn, response: response('a', citations.map(item => ({ ...item, momentID: turn + '-' + item.momentID }))) }))
    const ids = Array.from({ length: 200 }, (_, index) => 'm' + index)
    const saved = createSavedSearchResult({ response: response('a', [citation(ids[0]!, '1'), citation(ids[0]!, 'again')]), moments: ids, turns: turns.slice(0, 12), savedAt: 1 })
    const all = savedSearchMomentIDs(saved)
    expect(MAX_RESTORE_IDS).toBe(1352)
    expect(all[0]).toBe('m0')
    expect(new Set(all).size).toBe(all.length)
    expect(all).toHaveLength(1352)
    // One candidate beyond the cap is never asked for.
    const extra = createSavedSearchResult({ response: response('a', []), moments: Array.from({ length: 1360 }, (_, index) => 'x' + index), savedAt: 1 })
    const capped = savedSearchMomentIDs(extra)
    expect(capped).toHaveLength(1352)
    expect(capped[1351]).toBe('x1351')
  })

  it('survives reopen without a new search, and drops deleted evidence from citations', () => {
    const first = moment('first'), second = moment('second')
    const answer = response('Previously answered [1]', [citation('first', '1')])
    const turns = [{ question: 'meeting notes', response: answer }, { question: 'what happened next?', response: answer }]
    const saved = createSavedSearchResult({ response: answer, moments: [second, first], appName: 'Meeting', kind: 'meeting', turns, savedAt: 1 })
    const store = new Map([['first', first], ['second', second]])
    const restored = restoreSavedSearch(saved, store)
    expect(restored.response).toEqual(answer)
    expect(restored.turns).toEqual(turns)
    expect(restored.moments.map(item => item.id)).toEqual(['second', 'first'])
    expect(restored.response.usage).toEqual(answer.usage)
    expect([saved.kind, saved.appName]).toEqual(['meeting', 'Meeting'])
    store.delete('first')
    const afterDelete = restoreSavedSearch(saved, store)
    expect(afterDelete.moments.map(item => item.id)).toEqual(['second'])
    expect(afterDelete.response.citations).toEqual([])
    expect(afterDelete.turns.every(turn => turn.response.citations.length === 0)).toBe(true)
    expect(afterDelete.missingCount).toBe(1)
    expect(afterDelete.response.text).toBe(answer.text)
  })

  it('accepts a lookup function and keeps every extra field of the response', () => {
    const saved = createSavedSearchResult({ response: { ...response('Kept', [citation('a', '1'), citation('b', '2')]), coverage: { total: 2 } }, moments: ['a'], savedAt: 1 })
    const restored = restoreSavedSearch(saved, id => (id === 'a' ? { id } : undefined))
    expect(restored.response).toEqual({ ...response('Kept', [citation('a', '1')]), coverage: { total: 2 } })
    expect(restored.moments).toEqual([{ id: 'a' }])
    // Restore reads the saved moments and turn citations; a response citation that is in neither is dropped without a lookup.
    expect(restored.missingCount).toBe(0)
  })
})
