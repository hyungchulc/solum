import type { RunLate, SchedulerRunRecord } from '../../../packages/core/src/types'
import { MOST_MISSED } from '../../../packages/core/src/scheduler/cron'
import { RUN_TEXTS } from '../../../packages/core/src/texts'
import { formatMoment, formatNumber, type MessageKey, type SupportedLocale } from './i18n'
import { saidFirst, saidLines } from './i18n/said'

type T = (key: MessageKey, params?: Record<string, string | number>) => string

/** What a run has said about itself. The words of a failure stay as they came. */
export const summaryText = (run: Pick<SchedulerRunRecord, 'status' | 'summary' | 'jobType'>, locale: SupportedLocale) =>
  run.status === 'error' ? run.summary : run.jobType === 'brief' ? saidFirst(run.summary, RUN_TEXTS, locale) : saidLines(run.summary, RUN_TEXTS, locale)

/** Only what Solum has seen of itself. Without that it says that it does not know. */
export function lateReason({ why, since, until }: Pick<RunLate, 'why' | 'since' | 'until'>, t: T, locale: SupportedLocale): string {
  const time = (value?: string) => value ? formatMoment(locale, value) : ''
  switch (why) {
    case 'started': return t('Solum was not started until {time}.', { time: time(until) })
    case 'asleep': return t('The computer was asleep, or Solum could not go on, from {from} to {to}.', { from: time(since), to: time(until) })
    case 'busy': return t('An earlier job was still running then.')
    case 'safe_mode': return t('Solum was in safe mode then.')
    case 'no_room': return t('The disk was almost full then.')
    case 'incognito': return t('Solum was incognito then.')
    default: return t('Solum does not know why.')
  }
}

/** For one run: when it was planned, why it did not begin then, and how many times before it had no run at all. */
export function lateText(late: RunLate, t: T, locale: SupportedLocale): string {
  const { due, missed } = late
  return [t('Planned for {time}.', { time: formatMoment(locale, due) }), lateReason(late, t, locale),
    missed && t(missed >= MOST_MISSED ? 'Earlier times without a run: {count} or more. Only the last one is caught up.' : 'Earlier times without a run: {count}. Only the last one is caught up.', { count: formatNumber(locale, missed) })].filter(Boolean).join(' ')
}
