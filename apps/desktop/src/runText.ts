import type { RunLate, SchedulerJob, SchedulerRunRecord } from '../../../packages/core/src/types'
import { MOST_MISSED } from '../../../packages/core/src/scheduler/cron'
import type { LiveWait } from '../../../packages/core/src/activity/liveActivity'
import { inEnglish, RUN_TEXTS, STEP_TEXTS } from '../../../packages/core/src/texts'
import { formatMoment, formatNumber, type MessageKey, type SupportedLocale } from './i18n'
import { jobName } from './i18n/jobLabels'
import { inLocale, said, saidFirst, saidLines } from './i18n/said'

type T = (key: MessageKey, params?: Record<string, string | number>) => string

/** Why a run failed: in the language of the app where Solum wrote it, and in the words that came otherwise. After that comes what Solum always says itself. */
export function failureText({ summary, problems }: Pick<SchedulerRunRecord, 'summary' | 'problems'>, locale: SupportedLocale): string {
  const came = problems?.map(one => typeof one === 'string' ? one : inEnglish(one)).join('\n')
  if (came === undefined || !summary.startsWith(came)) return summary
  return problems!.map(one => typeof one === 'string' ? one : inLocale(one, locale) ?? inEnglish(one)).join('\n') + saidLines(summary.slice(came.length), RUN_TEXTS, locale)
}

/** The same for the last run of a job. */
export const lastFailure = ({ lastSummary = '', lastProblems }: Pick<SchedulerJob, 'lastSummary' | 'lastProblems'>, locale: SupportedLocale) =>
  failureText({ summary: lastSummary, problems: lastProblems }, locale)

/** What a run has said about itself. */
export const summaryText = (run: Pick<SchedulerRunRecord, 'status' | 'summary' | 'problems' | 'jobType'>, locale: SupportedLocale) =>
  run.status === 'error' ? failureText(run, locale) : run.jobType === 'brief' ? saidFirst(run.summary, RUN_TEXTS, locale) : saidLines(run.summary, RUN_TEXTS, locale)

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

/** Why something has not begun yet. */
export function waitText(waits: LiveWait, t: T, locale: SupportedLocale): string {
  switch (waits.why) {
    case 'after': return t('Waits until this is done: {names}.', { names: waits.names.map(name => said(name, STEP_TEXTS, locale)).join(', ') })
    case 'room': return t('Waits for a free place. So many may be at work at one time: {count}.', { count: formatNumber(locale, waits.most) })
    case 'agent': return t('Waits until {name} comes for it.', { name: waits.name }) + (waits.seenAt ? ' ' + t('It was last here {time}.', { time: formatMoment(locale, waits.seenAt) }) : '')
    case 'job': return t('Waits until this job is over: {job}.', { job: jobName(waits.job.id, waits.job.type, waits.job.name, t) })
    case 'no_room': return t('Waits until there is room on the disk.')
    case 'safe_mode': return t('Waits until safe mode is over.')
    case 'incognito': return t('Waits until Solum is no longer incognito.')
  }
}

/** How long something has taken, as on a clock: 0:24, 12:05, 1:02:09. */
export function clockText(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000)), minutes = Math.floor(seconds / 60), two = (value: number) => String(value).padStart(2, '0')
  return minutes < 60 ? `${minutes}:${two(seconds % 60)}` : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${two(seconds % 60)}`
}
