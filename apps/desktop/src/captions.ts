import { CAPTION_LIMITS } from '../../../packages/core/src/captions/captions'

/** What is played on another page right now, such as the recording of a meeting, for the captions to follow. */
export interface PlayedLines { key: string; title: string; lines: string[]; index: number }
let played: PlayedLines | undefined
const watchers = new Set<() => void>()
export const nowPlaying = {
  get: () => played,
  watch: (watcher: () => void) => { watchers.add(watcher); return () => { watchers.delete(watcher) } },
  set(next?: PlayedLines) {
    if (played === next || played && next && played.key === next.key && played.lines === next.lines && played.index === next.index) return
    played = next
    watchers.forEach(watcher => watcher())
  },
}

export type AskTranslations = (lines: string[], before: string | undefined, signal: AbortSignal) => Promise<{ translations: (string | null)[] }>
export interface Translator {
  /** These are on the screen or come next. What is known already, or was asked for, is not asked for again. */
  want: (lines: readonly string[]) => void
  /** Null for a line that was not sent, because of the words that the user has excluded. */
  of: (line: string) => string | null | undefined
  /** Why nothing is translated any more. It does not go on by itself, because every try can cost something. */
  problem: () => unknown
  busy: () => boolean
  again: () => void
  close: () => void
}
const WAITING = 60, KEPT = 500, AGAIN_MS = 2000

/** Translates with one model into one language, a request at a time. What is said meanwhile goes together into the next one. */
export function createTranslator(ask: AskTranslations, changed: () => void): Translator {
  const stop = new AbortController(), known = new Map<string, string | null>()
  let last: string | undefined, queue: string[] = [], asked: string[] = [], problem: unknown, failed = false, timer: ReturnType<typeof setTimeout> | undefined

  async function next(): Promise<void> {
    if (stop.signal.aborted || asked.length || problem !== undefined || !queue.length) return
    let characters = 0
    const count = queue.findIndex((line, index) => index === CAPTION_LIMITS.lines || (characters += line.length) > CAPTION_LIMITS.characters)
    asked = queue.splice(0, count < 0 ? queue.length : count)
    changed()
    try {
      const { translations } = await ask(asked, last, stop.signal)
      if (stop.signal.aborted) return
      asked.forEach((line, index) => known.set(line, translations[index]!))
      for (const line of known.keys()) { if (known.size <= KEPT) break; known.delete(line) }
      last = asked.at(-1)
      failed = false; asked = []
    } catch (error) {
      if (stop.signal.aborted) return
      queue = [...asked, ...queue]; asked = []
      // Once more, and then only when the user asks for it.
      if (failed) problem = error
      else { failed = true; timer = setTimeout(() => void next(), AGAIN_MS); return }
    }
    changed()
    void next()
  }

  return {
    want(lines) {
      const fresh = [...new Set(lines)].filter(line => line.trim() && line.length <= CAPTION_LIMITS.characters && !known.has(line) && !queue.includes(line) && !asked.includes(line))
      if (!fresh.length) return
      // Captions are of now. When the model is too slow, the oldest ones stay as they were said.
      queue = [...queue, ...fresh].slice(-WAITING)
      if (!failed) void next()
    },
    of: line => known.get(line),
    problem: () => problem,
    busy: () => asked.length > 0 || failed && problem === undefined,
    again() { problem = undefined; failed = false; changed(); void next() },
    close() { stop.abort(); clearTimeout(timer); queue = []; known.clear() },
  }
}
