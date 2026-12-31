import { CAPTION_LIMITS, CONTEXT_LINES } from '../../../packages/core/src/captions/captions'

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

/** One thing that was said. The ids of what was said one after the other are one apart. */
export interface SaidLine { id: number; text: string }
/** The ids of lines that stay here, such as what was said beside an excluded app. They are only looked at. */
export type StaysHere = Pick<ReadonlySet<number>, 'has'>
export type AskTranslations = (ask: { lines: string[]; before: string[]; after?: string; apart?: number[] }, signal: AbortSignal) => Promise<{ translations: (string | null)[] }>
export interface Translator {
  /**
   * `lines` are on the screen or come next, and `said` is everything around them, in its order. What is known already, or was asked
   * for, is not asked for again. None of `lines` is `apart`.
   */
  want: (lines: readonly SaidLine[], said: readonly SaidLine[], apart?: StaysHere) => void
  /** Null for a line that was not sent, because of the words that the user has excluded. */
  of: (line: SaidLine) => string | null | undefined
  /** Why nothing is translated any more. It does not go on by itself, because every try can cost something. */
  problem: () => unknown
  busy: () => boolean
  /** Forgets what was not sent yet. It is wanted again when it is still there. */
  rest: () => void
  again: () => void
  close: () => void
}
const WAITING = 60, KEPT = 500, AGAIN_MS = 2000

/** What solumd takes around the lines, without the one after them. */
const BEFORE_CHARACTERS = CAPTION_LIMITS.characters - 1000
/**
 * The lines right before one of them, for solumd to look for excluded words that began there. With lines that are `apart`, as many more as
 * it takes to have the ones before those too.
 */
export function linesBefore(said: readonly SaidLine[], index: number, stays?: StaysHere): { before: string[]; apart?: number[] } {
  const before: string[] = [], apart: number[] = []
  let characters = 0
  for (let at = index - 1; at >= 0 && before.length - apart.length < CONTEXT_LINES && before.length < CAPTION_LIMITS.lines; at--) {
    const { id, text } = said[at]!
    if ((characters += text.length) > BEFORE_CHARACTERS && before.length >= CONTEXT_LINES) break
    before.unshift(text)
    if (stays?.has(id)) apart.push(-before.length)
  }
  return { before, ...(apart.length && { apart }) }
}

/** Translates with one model into one language, a request at a time. What is said meanwhile goes together into the next one. */
export function createTranslator(ask: AskTranslations, changed: () => void): Translator {
  // The same words at another place are another line, because what was said before them can be something else.
  const keyOf = ({ id, text }: SaidLine) => id + ' ' + text
  /** With what was said before it when it was first seen, because the oldest lines are forgotten. */
  interface Waiting extends SaidLine { before: string[]; apart?: number[] }
  /** Also by the words, because a transcript can be edited while it is played. */
  const follows = (line: Waiting, last: Waiting) => line.id === last.id + 1 && line.before.length > 0 && line.before.join('\n') === [...last.before, last.text].slice(-line.before.length).join('\n')
  const stop = new AbortController(), known = new Map<string, string | null>()
  let queue: Waiting[] = [], asked: Waiting[] = [], around = new Map<number, string>(), problem: unknown, failed = false, rests = 0, timer: ReturnType<typeof setTimeout> | undefined

  async function next(): Promise<void> {
    if (stop.signal.aborted || asked.length || problem !== undefined || !queue.length) return
    let characters = 0
    // Only what was said without a gap, so that solumd sees each line after the one that was really before it.
    const count = queue.findIndex((line, index) => index === CAPTION_LIMITS.lines || (characters += line.text.length) > CAPTION_LIMITS.characters
      || index > 0 && !follows(line, queue[index - 1]!))
    asked = queue.splice(0, count < 0 ? queue.length : count)
    changed()
    const round = rests
    try {
      const last = asked.at(-1)!, following = around.get(last.id) === last.text ? around.get(last.id + 1) : undefined
      const { translations } = await ask({ lines: asked.map(({ text }) => text), before: asked[0]!.before, ...(asked[0]!.apart && { apart: asked[0]!.apart }), ...(following !== undefined && { after: following }) }, stop.signal)
      if (stop.signal.aborted) return
      asked.forEach((line, index) => known.set(keyOf(line), translations[index]!))
      for (const line of known.keys()) { if (known.size <= KEPT) break; known.delete(line) }
      failed = false; asked = []
    } catch (error) {
      if (stop.signal.aborted) return
      if (round !== rests) { asked = []; changed(); void next(); return }
      queue = [...asked, ...queue]; asked = []
      // Once more, and then only when the user asks for it.
      if (failed) problem = error
      else { failed = true; timer = setTimeout(() => void next(), AGAIN_MS); return }
    }
    changed()
    void next()
  }

  return {
    want(lines, said, apart) {
      around = new Map(said.map(({ id, text }) => [id, text]))
      const waiting = new Set([...queue, ...asked].map(keyOf))
      const fresh = lines.filter(line => line.text.trim() && line.text.length <= CAPTION_LIMITS.characters && !known.has(keyOf(line)) && !waiting.has(keyOf(line)))
      if (!fresh.length) return
      // Captions are of now. When the model is too slow, the oldest ones stay as they were said.
      queue = [...queue, ...fresh.map(line => ({ ...line, ...linesBefore(said, said.findIndex(({ id }) => id === line.id), apart) }))].slice(-WAITING)
      if (!failed) void next()
    },
    of: line => known.get(keyOf(line)),
    problem: () => problem,
    busy: () => asked.length > 0 || failed && problem === undefined,
    rest() { rests++; queue = []; failed = false; clearTimeout(timer) },
    again() { problem = undefined; failed = false; changed(); void next() },
    close() { stop.abort(); clearTimeout(timer); queue = []; known.clear() },
  }
}
