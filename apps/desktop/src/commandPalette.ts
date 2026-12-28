/**
 * Matching and ranking for the command palette. Pure functions, so the ranking can be tested on its own.
 * Works for English and Korean: plain substrings, word starts, fuzzy subsequences, and Hangul choseong (초성) such as ㅁㅁㄹ for 메모리.
 */

export type PaletteGroup = 'recent' | 'views' | 'settings' | 'chats' | 'records' | 'memory' | 'actions'

const CHOSEONG = ['ㄱ','ㄲ','ㄴ','ㄷ','ㄸ','ㄹ','ㅁ','ㅂ','ㅃ','ㅅ','ㅆ','ㅇ','ㅈ','ㅉ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ']
const COMPAT_CHOSEONG = new Set(CHOSEONG)
/** Double consonants typed as two keys, for keyboards that send ㄱㄱ instead of ㄲ. */
const DOUBLE: Record<string,string> = { 'ㄲ':'ㄱㄱ', 'ㄸ':'ㄷㄷ', 'ㅃ':'ㅂㅂ', 'ㅆ':'ㅅㅅ', 'ㅉ':'ㅈㅈ' }

/** The leading consonant of every Hangul syllable; other characters stay as they are, in lower case. */
export function choseongOf(text: string): string {
  let out = ''
  for (const char of text.normalize('NFC')) {
    const code = char.charCodeAt(0)
    if (code >= 0xac00 && code <= 0xd7a3) out += CHOSEONG[Math.floor((code - 0xac00) / 588)]
    else out += char.toLowerCase()
  }
  return out
}

const expandDoubles = (text: string) => [...text].map(char => DOUBLE[char] ?? char).join('')
const isChoseongQuery = (query: string) => [...query].some(char => COMPAT_CHOSEONG.has(char)) && [...query].every(char => COMPAT_CHOSEONG.has(char) || char === ' ')
const squash = (text: string) => text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()

function isSubsequence(query: string, text: string): boolean {
  let index = 0
  for (const char of text) {
    if (char === query[index]) index++
    if (index === query.length) return true
  }
  return query.length === 0
}

/** How well one piece of text matches, or null when it does not. Higher is better. */
export function scoreText(rawQuery: string, rawText: string): number | null {
  const query = squash(rawQuery), text = squash(rawText)
  if (!query || !text) return null
  if (text === query) return 100
  if (text.startsWith(query)) return 90 - Math.min(text.length - query.length, 20) * 0.2
  const words = text.split(/[\s/_\-.:·,()\[\]]+/).filter(Boolean)
  if (words.some(word => word.startsWith(query))) return 80
  const at = text.indexOf(query)
  if (at >= 0) return 70 - Math.min(at, 30) * 0.3
  // Every word of the query somewhere in the text, in any order.
  const parts = query.split(' ').filter(Boolean)
  if (parts.length > 1 && parts.every(part => text.includes(part))) return 60
  if (isChoseongQuery(query)) {
    const q = expandDoubles(query.replace(/ /g, '')), initials = expandDoubles(choseongOf(text)).replace(/ /g, '')
    if (initials.startsWith(q)) return 58
    if (initials.includes(q)) return 52
  }
  const compact = query.replace(/ /g, '')
  if (compact.length >= 2 && isSubsequence(compact, text.replace(/ /g, ''))) return 35 - Math.min(text.length - compact.length, 20) * 0.2
  return null
}

/** The best score across a title and other fields. A match outside the title counts a little less. */
export function scoreFields(query: string, title: string, ...others: (string | undefined)[]): number | null {
  let best = scoreText(query, title)
  for (const other of others) {
    if (!other) continue
    const score = scoreText(query, other)
    if (score !== null && (best === null || score - 12 > best)) best = score - 12
  }
  return best
}

export interface Rankable { title: string; keywords?: string[] }

/** Items that match, best first. The order of equal scores stays as it was. */
export function rankItems<T extends Rankable>(query: string, items: readonly T[]): T[] {
  if (!query.trim()) return [...items]
  return items
    .map((item, index) => ({ item, index, score: scoreFields(query, item.title, ...(item.keywords ?? [])) }))
    .filter((entry): entry is { item: T; index: number; score: number } => entry.score !== null)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(entry => entry.item)
}

interface KeyLike { isComposing?: boolean; keyCode?: number; nativeEvent?: { isComposing?: boolean; keyCode?: number } }

/** True while an IME (such as the Korean one) is still composing, when Enter and Escape belong to the IME. */
export function isImeEvent(event: KeyLike): boolean {
  const native = event.nativeEvent ?? event
  return Boolean(event.isComposing || native.isComposing || event.keyCode === 229 || native.keyCode === 229)
}

export const isApplePlatform = (platform = typeof navigator === 'undefined' ? '' : navigator.platform + ' ' + navigator.userAgent) => /Mac|iPhone|iPad/.test(platform)

interface ShortcutLike { key: string; code?: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat?: boolean }

/** Cmd+K / Cmd+P on Apple platforms, Ctrl+K / Ctrl+P elsewhere. Returns the palette mode it opens. */
export function paletteShortcut(event: ShortcutLike, apple = isApplePlatform()): 'commands' | 'goto' | null {
  if (event.altKey || event.shiftKey) return null
  const modifier = apple ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  if (!modifier) return null
  const key = event.key.toLowerCase()
  if (key === 'k' || event.code === 'KeyK') return 'commands'
  if (key === 'p' || event.code === 'KeyP') return 'goto'
  return null
}

/** An earlier draft kept titles and excerpts here. */
const oldRecentKey = 'solum.commandPalette.recent'
export const recentStorageKey = 'solum.commandPalette.recentIds'
const recentLimit = 6
const recentId = /^(view|settings|action|record):[\w -]{1,80}$/

/**
 * What was chosen last, by id only. This storage of the browser outlives a workspace and a deleted record, so no title or
 * text goes in, and nothing about memory pages, whose id is their path. The palette shows an id only while it stands for
 * something that is there.
 */
export function readRecent(storage: Pick<Storage, 'getItem' | 'removeItem'> | undefined = safeStorage()): string[] {
  try {
    storage?.removeItem(oldRecentKey)
    const parsed: unknown = JSON.parse(storage?.getItem(recentStorageKey) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string' && recentId.test(id)).slice(0, recentLimit) : []
  } catch { return [] }
}

export function rememberRecent(id: string, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined = safeStorage()): string[] {
  const now = readRecent(storage)
  if (!recentId.test(id)) return now
  const next = [id, ...now.filter(item => item !== id)].slice(0, recentLimit)
  try { storage?.setItem(recentStorageKey, JSON.stringify(next)) } catch { /* Recents are a convenience only. */ }
  return next
}

function safeStorage(): Storage | undefined {
  try { return window.localStorage } catch { return undefined }
}
