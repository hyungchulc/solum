import { useEffect, useState } from 'react'
import type { ConversationTurn } from './api'
import { useApi } from './workspace'

type Records = NonNullable<ConversationTurn['recordContext']>['sources']
type Pages = NonNullable<ConversationTurn['memoryContext']>['sources']
/** Exactly where an answer has something from. */
export type AnswerPlace =
  | { kind: 'record'; id: string }
  | { kind: 'meeting'; id: string; ms: number }
  | { kind: 'capture'; id: string; at: number }
  | { kind: 'memory'; instance: string; path: string; line: number }

export const placeOfRecord = ({ recordId: id, type, at, ms }: Records[number]): AnswerPlace =>
  ms !== undefined ? { kind: 'meeting', id, ms } : type === 'capture' && Number.isFinite(Date.parse(at)) ? { kind: 'capture', id, at: Date.parse(at) } : { kind: 'record', id }

/** What became of a source since the answer. `unknown` when that cannot be told, such as for a page of a memory that is not connected now. */
export type SourceState = { is: 'looking' | 'same' | 'changed' | 'gone' | 'unknown'; line?: number }

/** What the model got of a page, as the turn has kept it. */
const excerptOf = (context: readonly string[], label: string) => context.find(text => text.startsWith(label + ' '))?.split('\n').slice(1).join('\n').normalize('NFC').trim()

/** Where the page says that now: near the line of then, or anywhere else. */
export function lineNow(content: string, excerpt: string, line: number): number | undefined {
  const text = content.normalize('NFC').replace(/\r\n?/g, '\n')
  let best: number | undefined
  for (let at = text.indexOf(excerpt); at >= 0; at = text.indexOf(excerpt, at + 1)) {
    const now = text.slice(0, at).split('\n').length
    if (best === undefined || Math.abs(now - line) < Math.abs(best - line)) best = now
  }
  return best
}

/** Looks at the sources themselves each time somebody opens their list, because what the app holds may be older, or not have them at all. */
export function useSourceStates(shown: boolean, records: Records = [], pages: Pages = [], context: readonly string[] = []): { records: SourceState[]; pages: SourceState[] } {
  const api = useApi(), key = JSON.stringify([records.map(({ recordId, updatedAt }) => [recordId, updatedAt]), pages])
  const [states, setStates] = useState<{ key: string; records?: SourceState[]; pages?: SourceState[] }>()
  useEffect(() => {
    if (!shown) return
    let live = true
    const take = (part: 'records' | 'pages') => (found: SourceState[]) => { if (live) setStates(now => ({ ...(now?.key === key ? now : { key }), [part]: found })) }
    if (records.length) void api.recordsOf([...new Set(records.map(({ recordId }) => recordId))]).then(({ records: found }) => records.map(({ recordId, updatedAt }): SourceState => {
      const now = found.find(({ id }) => id === recordId)
      return { is: !now ? 'gone' : now.updatedAt === updatedAt ? 'same' : 'changed' }
    }), () => []).then(take('records'))
    if (pages.length) void Promise.all(pages.map(({ instance, path, line }, index) => api.memoryPage(instance, path).then(({ content }): SourceState => {
      const excerpt = excerptOf(context, `[M${index + 1}]`), now = excerpt ? lineNow(content, excerpt, line) : undefined
      return !excerpt ? { is: 'unknown' } : now === undefined ? { is: 'changed' } : { is: 'same', line: now }
    }, (failure): SourceState => ({ is: failure?.status === 404 ? 'gone' : 'unknown' })))).then(take('pages'))
    return () => { live = false }
    // The lists are new objects with every look at the conversation; `key` says when they are others.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, shown, key])
  const of = <T,>(all: readonly T[], found?: SourceState[]) => all.map((_, index): SourceState => found ? found[index] ?? { is: 'unknown' } : { is: 'looking' })
  const now = states?.key === key ? states : undefined
  return { records: of(records, now?.records), pages: of(pages, now?.pages) }
}
