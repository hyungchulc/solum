import { SOLUM_TEXTS } from '../../../../packages/core/src/texts'
import { initializeI18n, translate, type MessageKey, type SupportedLocale } from './index'

/** The type checker wants every one of them in the catalogs. */
const texts: readonly MessageKey[] = SOLUM_TEXTS
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const plain = new Set<string>(texts.filter(text => !text.includes('{')))
const patterns = texts.filter(text => text.includes('{')).map(key => {
  const names: string[] = []
  // `reasons` holds several lines. A name that comes twice stands for the same text.
  const source = key.split(/\{(\w+)\}/).map((part, i) => {
    if (i % 2 === 0) return escape(part)
    if (names.includes(part)) return `\\k<${part}>`
    names.push(part)
    return `(?<${part}>${part === 'reasons' ? '[^]+' : '.+?'})`
  }).join('')
  return { key, pattern: new RegExp(`^${source}$`) }
})
/** Words that Solum puts into its texts. Everything else that is put in stays as it is, because it can be the user's. */
const words: Record<string, Record<string, MessageKey>> = {
  task: { chat: 'Chat', coding: 'Coding', analysis: 'Analysis', 'quick lookup': 'Quick Lookup' },
  field: { minute: 'Minute', hour: 'Hour', 'day of month': 'Day of the month', month: 'Month', 'day of week': 'Day of the week' },
}

function known(text: string, locale: SupportedLocale): string | undefined {
  if (plain.has(text)) return translate(locale, text as MessageKey)
  for (const { key, pattern } of patterns) {
    const found = pattern.exec(text)?.groups
    if (!found) continue
    return translate(locale, key, Object.fromEntries(Object.entries(found).map(([name, value]) => {
      const word = Object.hasOwn(words, name) && Object.hasOwn(words[name], value) ? words[name][value] : undefined
      return [name, word ? translate(locale, word) : name === 'reason' || name === 'reasons' || name === 'title' ? said(value, locale) : value]
    })))
  }
}

/**
 * Something that Solum itself wrote, such as an error or the outcome of a job, in the language of the app. A text that is not
 * in the list of core stays as it is. Only for fields that Solum writes, never for a title, a note or an answer of a model.
 */
export function said(text: string, locale: SupportedLocale = initializeI18n().getSnapshot().locale): string {
  if (locale === 'en') return text
  const whole = known(text, locale)
  if (whole !== undefined) return whole
  if (text.includes('\n')) return text.split('\n').map(line => said(line, locale)).join('\n')
  // "Ollama: It returned no answer." names who it is about first.
  const at = text.indexOf(': '), rest = at > 0 ? known(text.slice(at + 2), locale) : undefined
  return rest === undefined ? text : text.slice(0, at + 2) + rest
}

/** For a text whose later lines quote the user's own pages. */
export function saidFirstLine(text: string, locale?: SupportedLocale) {
  const [first, ...rest] = text.split('\n')
  return [said(first, locale), ...rest].join('\n')
}
