import { useEffect, useMemo, useRef, useState } from 'react'
import { leftAlone, type QuickWriteApp } from '../../../packages/core/src/capture/quickWrite'
import { useComputer } from './computer'
import { isNativeQuickCapture } from './nativeQuickCapture'
import type { SpeechState } from './speech'

const LOOK_MS = 500
interface Span { app: QuickWriteApp; from: number; to: number }

/** Only the Mac app can say it, and it needs no permission for that: the name of the app in front and nothing of its windows. */
export const askAppInFront = async (): Promise<QuickWriteApp | null> => (await import('@tauri-apps/api/core')).invoke<QuickWriteApp | null>('app_in_front')

/**
 * What was said while an app was in front that the user has excluded (#15). Solum asks only while the captions listen, and keeps the names
 * only here and only until they stop. A line can have begun right after the one before, so all that was in front since then counts.
 * `known` is false where nobody can say which app is in front, and then nothing is left out.
 */
export function useSaidBesideExcluded(heard: SpeechState, excludeApps: string[], ask = askAppInFront): { known: boolean; ids: ReadonlySet<number> } {
  const listens = heard.step !== 'off', mac = useComputer().system === 'mac', wanted = mac && excludeApps.length > 0, [known, setKnown] = useState(false)
  const spans = useRef<Span[]>([]), apps = useRef(new Map<number, QuickWriteApp[]>()), upTo = useRef(0)
  useEffect(() => {
    spans.current = []; apps.current = new Map(); upTo.current = Date.now(); setKnown(false)
    if (!listens || !wanted || !isNativeQuickCapture()) return
    let live = true, asking = false
    const look = async () => {
      if (asking) return
      asking = true
      try {
        const app = await ask(), now = Date.now(), last = spans.current.at(-1)
        if (!live || !app) return
        setKnown(true)
        if (last?.app.id === app.id && last.app.name === app.name) last.to = now
        else {
          // Both count between the two looks, because nobody knows when one took the place of the other.
          spans.current = [...spans.current.slice(-200), { app, from: last?.to ?? now, to: now }]
          if (last) last.to = now
        }
      } catch { live = false; clearInterval(timer) } finally { asking = false }
    }
    const timer = setInterval(() => void look(), LOOK_MS)
    void look()
    return () => { live = false; clearInterval(timer) }
  }, [listens, wanted, heard.session, ask])
  // By the list as it is now, and not as it was when the line came.
  return useMemo(() => {
    const ids = new Set<number>()
    for (const { id, at } of heard.lines) {
      if (!apps.current.has(id)) {
        apps.current.set(id, spans.current.filter(({ from, to }, index, all) => from <= at && (to >= upTo.current || index === all.length - 1)).map(({ app }) => app))
        upTo.current = at
      }
      if (apps.current.get(id)!.some(app => leftAlone(app, { excludeApps }))) ids.add(id)
    }
    return { known, ids }
  }, [heard.lines, excludeApps, known])
}
