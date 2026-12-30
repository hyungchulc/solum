import { version } from '../package.json'
import { api } from './api'

/** What may be known about a mistake in a part of the window: its kind and its place in the code, never its message or the data. */
export interface Fault { kind: string; place: string }

const FRAME = /[/\\]([\w.-]{1,80}\.(?:js|mjs|ts|tsx))(?:\?[\w=&.-]*)?:(\d{1,7}):(\d{1,7})\)?$/
/** The first place that the stack names. V8 begins the stack with the message, so that goes first. */
function placeIn(error: Error) {
  let stack = typeof error.stack === 'string' ? error.stack : ''
  const at = error.message ? stack.indexOf(error.message) : -1
  if (at >= 0) stack = stack.slice(at + error.message.length)
  for (const line of stack.split('\n')) {
    // "at name (address)" in V8 and "name@address" in WebKit. Of the address only the name of the file.
    const found = /^\s*at |@/.test(line) && FRAME.exec(line.trim())
    if (found) return found.slice(1).join(':')
  }
}
/** React says where in the tree it was. That never has the message in it. */
const componentIn = (tree?: string | null) => /^\s*(?:at )?([A-Za-z_$][\w$]{0,60})/.exec(tree ?? '')?.[1]

export function faultOf(error: unknown, tree?: string | null): Fault {
  const component = componentIn(tree) ?? 'unknown'
  if (!(error instanceof Error)) return { kind: typeof error, place: component }
  // The name can be set to anything, so only what looks like the name of a class counts.
  return { kind: /^[A-Za-z_$][\w$]{0,60}$/.test(error.name) ? error.name : 'Error', place: placeIn(error) ?? component }
}

const told = new Set<string>()
/** Into the log of solumd, once for each window. When that fails, nothing more comes of it. */
export function tellFault({ kind, place }: Fault) {
  const key = kind + ' ' + place
  if (told.has(key)) return
  told.add(key)
  api.noteFault(kind, place).catch(() => {})
}

/** For where Help cannot be opened. It is in English, as the report of Help is. */
export const shortReport = (fault: Fault | undefined, at = new Date()) =>
  ['Solum problem report', 'Version: ' + version, 'Time: ' + at.toISOString(), 'Kind: ' + (fault?.kind ?? 'unknown'), 'Place: ' + (fault?.place ?? 'unknown'), 'System: ' + navigator.platform].join('\n')

/** The fields that somebody has typed into. */
const typed = new WeakSet<EventTarget>()
for (const kind of ['input', 'change']) document.addEventListener(kind, event => { if (event.target) typed.add(event.target) }, true)
/** What is written in the window now. Not passwords or keys, which are never shown. */
export const writing = () => [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('textarea,input:not([type]),input[type=text]')]
  .filter(field => typed.has(field) && field.getAttribute('autocomplete') !== 'off' && field.value.trim())
  .map(field => ({ field, text: field.value }))

interface Kept { workspace: string; session?: string; text: string }
let kept: readonly Kept[] = [], here: { workspace: string; session?: string } | undefined
const watchers = new Set<() => void>()
const change = (next: readonly Kept[]) => { kept = next; watchers.forEach(watcher => watcher()) }
/** What somebody was writing in a part that failed. Only in memory, and never sent. */
export const keptWords = {
  get: () => kept,
  subscribe(watcher: () => void) { watchers.add(watcher); return () => { watchers.delete(watcher) } },
  add(texts: readonly string[]) {
    const at = here, news = texts.filter(text => !kept.some(item => item.text === text))
    if (at && news.length) change([...kept, ...news.map(text => ({ ...at, text }))])
  },
  /** What was written in another workspace, or in an incognito session that is over, goes. */
  showing(workspace: string, session?: string) {
    here = { workspace, session }
    const left = kept.filter(item => item.workspace === workspace && (!item.session || item.session === session))
    if (left.length < kept.length) change(left)
  },
  clear() { change([]) },
}
