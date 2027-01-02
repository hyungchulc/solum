// One webview may host many openings. Its initial URL identifies the shell.
// Only a fresh native opening can mount another workspace reader.
import type { SharedHomeDraft } from './useCanonicalHome'

declare global {
  interface Window { /** An opening that native has told this page, until somebody here has taken it. */ solumOpening?: string }
}

let current: string | undefined
let closing = false
export const timelineClosing = () => closing
export function beginTimelineClose(ticket: number) {
  const opening = timelineGeneration()
  if (!opening) return true
  // Native openings and close tickets share one increasing sequence.
  if (closing || ticket <= opening) return false
  closing = true
  return true
}
let maxGap = 0
export const maxFrameGap = () => maxGap
export const noteFrameGap = (ms: number) => { maxGap = Math.max(maxGap, Math.round(ms)) }

export function timelineQuery() {
  return new URLSearchParams(current ?? (typeof location === 'undefined' ? '' : location.search))
}
export function timelineGeneration() {
  const query = timelineQuery()
  const opening = Number(query.get('generation'))
  return query.get('timeline') === 'window' && !query.has('ahead') && Number.isSafeInteger(opening) && opening > 0 ? opening : undefined
}
/** What the page shows when it is loaded. One that was made ahead has nothing to show and nothing to ask for before the first press. */
export const firstOpening = () => timelineQuery().has('ahead') ? undefined : timelineGeneration() ?? 0

let recovery: {workspace: string; draft: SharedHomeDraft} | undefined
export function holdTimelineDraft(workspace: string, draft: SharedHomeDraft) {
  recovery = {workspace, draft}
}
export function takeTimelineDraft(workspace: string) {
  const saved = recovery
  recovery = undefined
  return saved?.workspace === workspace ? saved.draft : undefined
}

export function watchTimelineOpenings(change: (opening?: number) => void) {
  let last = timelineGeneration() ?? 0
  const accept = (query: unknown) => {
    window.solumOpening = undefined
    if (typeof query !== 'string') return
    const fields = new URLSearchParams(query)
    if (fields.get('timeline') !== 'window') return
    const next = Number(fields.get('generation'))
    if (!Number.isSafeInteger(next) || next <= last) return
    last = next
    closing = false
    maxGap = 0
    current = query
    change(next)
  }
  const open = (event: Event) => accept((event as CustomEvent).detail)
  const park = (event: Event) => {
    const {opening, keepDraft} = (event as CustomEvent).detail ?? {}
    if (opening !== last) return
    if (!keepDraft) recovery = undefined
    closing = false
    window.solumOpening = undefined
    current = ''
    change()
  }
  window.addEventListener('solum:timeline-open', open)
  window.addEventListener('solum:timeline-park', park)
  // The first press can be quicker than a page that was made a moment ago.
  queueMicrotask(() => accept(window.solumOpening))
  return () => {
    window.removeEventListener('solum:timeline-open', open)
    window.removeEventListener('solum:timeline-park', park)
    closing = false
    maxGap = 0
    current = undefined
    recovery = undefined
  }
}
