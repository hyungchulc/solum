import { MOMENTS, PICK_TEXTS, sizeText, SIZES, SOLUM_TEXTS, type SolumText } from '../../../../packages/core/src/texts'
import { formatMoment, initializeI18n, intlLocale, translate, type MessageKey, type SupportedLocale } from './index'

/** The type checker wants every one of them in the catalogs. */
const texts: ReadonlySet<MessageKey> = new Set<MessageKey>(SOLUM_TEXTS)
const localeNow = () => initializeI18n().getSnapshot().locale

/** The words that core puts in for a kind of task or a field of a schedule. */
const words: Record<string, Record<string, MessageKey>> = {
  task: { chat: 'Chat', coding: 'Coding', analysis: 'Analysis', 'quick lookup': 'Quick Lookup', summary: 'Summarizing', writing: 'Writing' },
  field: { minute: 'Minute', hour: 'Hour', 'day of month': 'Day of the month', month: 'Month', 'day of week': 'Day of the week' },
}
const word = (locale: SupportedLocale, name: string, value: string) =>
  Object.hasOwn(words, name) && Object.hasOwn(words[name], value) ? translate(locale, words[name][value]) : value

/** A text by its key. What is put in stays as it is, unless it came with a key itself. Undefined for one that this app does not know. */
export function inLocale(text: SolumText, locale: SupportedLocale = localeNow()): string | undefined {
  if (!texts.has(text.key)) return undefined
  const params: Record<string, string> = {}
  for (const [name, value] of Object.entries(text.params ?? {})) {
    const parts = (Array.isArray(value) ? value : [value]).map(part => typeof part === 'object' ? inLocale(part, locale) : MOMENTS.includes(name) && !Number.isNaN(Date.parse(String(part))) ? formatMoment(locale, String(part)) : SIZES.has(name) && Number.isFinite(Number(part)) ? sizeText(Number(part), intlLocale(locale)) : word(locale, name, String(part)))
    if (parts.includes(undefined)) return undefined
    params[name] = parts.join('\n')
  }
  return translate(locale, text.key, params)
}

/** An error for the user: in the language of the app when Solum wrote it, and in its own words otherwise. */
export function errorText(message: string, text?: SolumText, locale?: SupportedLocale) {
  return text && inLocale(text, locale) || message
}

const LONGEST = 1000
const patterns = new Map<MessageKey, RegExp>()
function pattern(key: MessageKey) {
  let found = patterns.get(key)
  if (!found) {
    const source = key.split(/\{(\w+)\}/).map((part, i) => i % 2 ? `(?<${part}>.+?)` : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('')
    patterns.set(key, found = new RegExp(`^${source}$`))
  }
  return found
}

/**
 * What stands in a field that only Solum writes, by the list of core for that field. History has no keys, so this goes by the
 * words. A text that is not in the list stays as it is, and so does everything that was put in. Never for an error, a title
 * or a note: those can be anyone's.
 */
export function said(text: string, list: readonly MessageKey[], locale: SupportedLocale = localeNow()): string {
  if (locale === 'en' || text.length > LONGEST) return text
  for (const key of list) {
    if (!key.includes('{')) {
      if (key === text) return translate(locale, key)
      continue
    }
    const found = pattern(key).exec(text)?.groups
    if (found) return translate(locale, key, Object.fromEntries(Object.entries(found).map(([name, value]) => [name, name === 'reason' ? said(value, PICK_TEXTS, locale) : word(locale, name, value)])))
  }
  return text
}

/** Why a model was asked, in one line. By its keys, or by the words for what an earlier version of Solum has stored. */
export function whyText({why,reason}: {why?: SolumText[]; reason: string}, locale?: SupportedLocale): string {
  const lines = why?.map(text => inLocale(text, locale))
  return lines?.length && !lines.includes(undefined) ? lines.join(' ') : said(reason, PICK_TEXTS, locale)
}

/** For a text whose later lines are the user's own. */
export function saidFirst(text: string, list: readonly MessageKey[], locale?: SupportedLocale) {
  const [first, ...rest] = text.split('\n')
  return [said(first, list, locale), ...rest].join('\n')
}

export const saidLines = (text: string, list: readonly MessageKey[], locale?: SupportedLocale) =>
  text.split('\n').map(line => said(line, list, locale)).join('\n')
