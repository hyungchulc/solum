import type { HitLimit } from '../../../packages/core/src/models/limits'
import { LIMIT_NAMES } from '../../../packages/core/src/models/limits'
import type { Routing } from '../../../packages/core/src/models/routing'
import type { Bootstrap } from './api'
import { formatMoment, formatNumber, intlLocale, translate, type SupportedLocale } from './i18n'
import { quotaPercent } from './quotaPresentation'

export const windowName = (locale: SupportedLocale, window: keyof typeof LIMIT_NAMES) => translate(locale, '{window} limit', { window: translate(locale, LIMIT_NAMES[window]) })

/** Which limit was hit and when it resets, as far as the program said so. */
export const hitText = (locale: SupportedLocale, { window, resetsAt }: HitLimit) => [
  window ? translate(locale, '{window} limit reached', { window: translate(locale, LIMIT_NAMES[window]) }) : translate(locale, 'Limit reached'),
  resetsAt ? translate(locale, 'resets {time}', { time: formatMoment(locale, resetsAt) }) : translate(locale, 'reset time not known'),
].join(' · ')

/** The time of day, with its day when that is not today. */
function untilText(locale: SupportedLocale, at: string, now: number): string {
  const day = new Date(at).toDateString() !== new Date(now).toDateString()
  return new Date(at).toLocaleString(intlLocale(locale), { ...(day && (Date.parse(at) - now < 6 * 86_400_000 ? { weekday: 'short' } : { month: 'short', day: 'numeric' })), hour: 'numeric', minute: '2-digit' })
}

/** What is left of a plan, short enough to stand beside a name. Nothing while that is not known. */
export function roomText(locale: SupportedLocale, { state, left, resetsAt }: NonNullable<Bootstrap['models'][number]['room']>, now = Date.now()): string | undefined {
  if (state !== 'used') return left === undefined ? undefined : quotaPercent(locale, left).compact
  if (!resetsAt) return translate(locale, 'Limit reached')
  return Date.parse(resetsAt) > now ? translate(locale, 'Limit reached until {time}', { time: untilText(locale, resetsAt, now) }) : undefined
}

const STANDS_IN = ['Solum could not reach the service, so a model on this computer answered, as you chose in Settings.', 'Solum could not reach the service, so a model on this computer answered without the web and without your tools, as you chose in Settings.'] as const

/** One line for an answer that came from another model because of a limit or a missing connection. Undefined when neither had a part in it. */
export function insteadText(locale: SupportedLocale, routing: Routing | undefined, answered: string, name: (model: string) => string): string | undefined {
  const standsIn = STANDS_IN.find(text => routing?.why?.some(({ key }) => key === text))
  if (standsIn) return translate(locale, standsIn)
  const limited = routing?.skipped.flatMap(({ model, limit }) => limit ? [`${name(model)}: ${hitText(locale, limit)}`] : [])
  if (!limited?.length) return undefined
  // A limit can be for one model of a program alone.
  const own = routing!.skipped.some(({ model, limit }) => limit && model === answered)
  return [...limited, translate(locale, own ? 'another model of {model} answered' : '{model} answered instead', { model: name(answered) })].join(' · ')
}

export const requestsText = (locale: SupportedLocale, calls: number, failures: number) =>
  translate(locale, calls === 1 ? '1 request · {failed} failed' : '{count} requests · {failed} failed', { count: formatNumber(locale, calls), failed: formatNumber(locale, failures) })

/** How many requests reported nothing, for the note below a total. The number itself cannot show that something is missing from it. */
export const unreportedText = (locale: SupportedLocale, { tokens = 0, cost = 0 }: { tokens?: number; cost?: number }) => [
  tokens && translate(locale, tokens === 1 ? '1 request reported no tokens.' : '{count} requests reported no tokens.', { count: formatNumber(locale, tokens) }),
  cost && translate(locale, cost === 1 ? '1 request reported no cost.' : '{count} requests reported no cost.', { count: formatNumber(locale, cost) }),
].filter(Boolean).join(' ')

/** How old something is, in the largest unit that fits. */
export function ago(locale: SupportedLocale, at: string, now = Date.now()): string {
  const minutes = Math.floor((now - Date.parse(at)) / 60_000)
  if (minutes < 1) return translate(locale, 'just now')
  const [value, unit] = minutes < 60 ? [minutes, 'minute' as const] : minutes < 1440 ? [Math.floor(minutes / 60), 'hour' as const] : [Math.floor(minutes / 1440), 'day' as const]
  return new Intl.RelativeTimeFormat(locale).format(-value, unit)
}
