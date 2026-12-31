import { useEffect, useMemo, useReducer, useRef } from 'react'
import { leftAlone, type QuickWriteApp } from '../../../packages/core/src/capture/quickWrite'
import { useComputer } from './computer'
import { isNativeQuickCapture } from './nativeQuickCapture'
import type { SpeechState } from './speech'

const LOOK_MS = 500
/** With more than this from one look to the next, such as after a sleep or without an answer, nobody knows what was in front meanwhile. */
const BLIND_MS = 3000
/** How many apps one after the other are remembered. What was said before the oldest of them is not known any more. */
const KEPT = 1000
interface Span { app: QuickWriteApp; from: number; to: number }
/** What was in front while a line was said, and whether that is all of it. */
interface Beside { apps: QuickWriteApp[]; all: boolean }

/** Only the Mac app can say it, and it needs no permission for that: the name of the app in front and nothing of its windows. */
export const askAppInFront = async (): Promise<QuickWriteApp | null> => (await import('@tauri-apps/api/core')).invoke<QuickWriteApp | null>('app_in_front')

/** Why a line stays here: an excluded app was in front, nobody knows which one was, or it is only known in a moment. */
export type Apart = 'excluded' | 'unknown' | 'waiting'

/**
 * What was said while an app was in front that the user has excluded (#15). Solum asks only while the captions listen, and keeps the names
 * only here and only until they stop. A line can come long after it was said, so it goes by when that was. What is not known is left out
 * too. `watches` is false outside of the Mac app, where nobody can say which app is in front: there nothing is left out.
 */
export function useSaidBesideExcluded(heard: SpeechState, excludeApps: string[], ask = askAppInFront): { watches: boolean; apart: ReadonlyMap<number, Apart> } {
  const mac = useComputer().system === 'mac', watches = heard.step !== 'off' && mac && excludeApps.length > 0 && isNativeQuickCapture()
  const spans = useRef<Span[]>([]), found = useRef(new Map<number, Beside>()), /** When the last look began. All until then is settled. */ looked = useRef(-Infinity), waits = useRef(false)
  const [looks, tell] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    if (!watches) return
    let live = true, asking = false, /** When the look before began, if it was one. */ before: number | undefined
    const look = async () => {
      if (asking) return
      asking = true
      const asked = Date.now()
      let app: QuickWriteApp | null = null, late: ReturnType<typeof setTimeout> | undefined
      try { app = await Promise.race([ask(), new Promise<null>(resolve => { late = setTimeout(() => resolve(null), BLIND_MS) })]) } catch { /* As when nobody knows. */ }
      clearTimeout(late); asking = false
      if (!live) return
      const now = Date.now(), last = spans.current.at(-1), goesOn = last && before !== undefined && now - before <= BLIND_MS
      if (app && goesOn && last.app.id === app.id && last.app.name === app.name) last.to = asked
      else if (app) {
        // Both count between the two looks, because nobody knows when one took the place of the other.
        if (goesOn) last.to = now
        spans.current = [...spans.current.slice(1 - KEPT), { app, from: goesOn ? before! : now, to: asked }]
      }
      before = app ? asked : undefined; looked.current = asked
      if (waits.current) tell()
    }
    const timer = setInterval(() => void look(), LOOK_MS)
    void look()
    return () => { live = false; clearInterval(timer); spans.current = []; found.current = new Map(); looked.current = -Infinity }
  }, [watches, heard.session, ask])
  // By the list as it is now, and not as it was when the line came.
  return useMemo(() => {
    const apart = new Map<number, Apart>(), kept = new Map<number, Beside>()
    waits.current = false
    for (const { id, from, to } of watches ? heard.lines : []) {
      const during = found.current.get(id) ?? beside(spans.current, from, to), settled = to <= looked.current
      if (settled) kept.set(id, during)
      if (during.apps.some(app => leftAlone(app, { excludeApps }))) apart.set(id, 'excluded')
      // Not even when it looks covered: while a look takes long, the app before counts until its answer, and the line can be of the next one.
      else if (!settled || !during.all) apart.set(id, settled ? 'unknown' : 'waiting')
      waits.current ||= !settled
    }
    found.current = kept
    return { watches, apart }
  }, [heard.lines, excludeApps, watches, looks])
}

function beside(spans: Span[], from: number, to: number): Beside {
  const during = spans.filter(span => span.from <= to && span.to >= from)
  return { apps: during.map(({ app }) => app), all: during.length > 0 && during[0]!.from <= from && during.at(-1)!.to >= to && during.every((span, index) => !index || span.from <= during[index - 1]!.to) }
}
