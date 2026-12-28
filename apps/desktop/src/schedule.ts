import type { MessageKey, SupportedLocale } from './i18n'

export const ON_MEMORY_CHANGE = '@memory-change'
export type Every = 'hour' | 'day' | 'week' | 'change' | 'custom'
export interface Choice {
  every: Every
  /** HH:MM */
  time: string
  /** Of every hour, as it was typed. */
  minute: string
  /** 0 is Sunday. */
  weekday: string
  cron: string
}

const two = (value: string | number) => String(value).padStart(2, '0')

/** Reads the schedules that the form can write. Any other stays as it is, as a custom one. */
export function readSchedule(schedule: string): Choice {
  const base = { time: '09:00', minute: '0', weekday: '1', cron: schedule }
  if (schedule === ON_MEMORY_CHANGE) return { ...base, cron: '0 9 * * *', every: 'change' }
  const [, minute, hour, weekday] = /^(\d{1,2}) (\d{1,2}|\*) \* \* ([0-7]|\*)$/.exec(schedule.trim()) ?? []
  const custom = minute === undefined || Number(minute) > 59 || (hour === '*' ? weekday !== '*' : Number(hour) > 23)
  if (custom) return { ...base, every: 'custom' }
  if (hour === '*') return { ...base, every: 'hour', minute: String(Number(minute)) }
  const time = two(hour) + ':' + two(minute)
  return weekday === '*' ? { ...base, every: 'day', time } : { ...base, every: 'week', time, weekday: String(Number(weekday) % 7) }
}

export function writeSchedule({ every, time, minute, weekday, cron }: Choice): string {
  if (every === 'custom') return cron.trim()
  if (every === 'change') return ON_MEMORY_CHANGE
  if (every === 'hour') return `${minute.trim()} * * * *`
  const [hour, at] = time.split(':').map(Number)
  return [at, hour, '*', '*', every === 'week' ? weekday : '*'].join(' ')
}

const tag = (locale: SupportedLocale) => locale === 'ko' ? 'ko-KR' : 'en-US'
/** Until a run, to the minute on the last day. It never says more time than there is. */
export function timeLeft(ms: number, locale: SupportedLocale, t: (key: MessageKey, params?: Record<string, string | number>) => string): string {
  const minutes = Math.floor(ms / 60_000), hours = Math.floor(minutes / 60)
  if (ms <= 0) return t('now')
  if (minutes < 1) return t('in less than a minute')
  if (hours < 1) return t('in {minutes} min', { minutes })
  if (hours < 24) return t('in {hours} h {minutes} min', { hours, minutes: minutes % 60 })
  return new Intl.RelativeTimeFormat(tag(locale)).format(Math.floor(hours / 24), 'day')
}

/** The first day of 2023 was a Sunday. */
export const weekdayName = (locale: SupportedLocale, weekday: string) => new Date(2023, 0, 1 + Number(weekday)).toLocaleDateString(tag(locale), { weekday: 'long' })

/** In words, or the cron schedule itself when there are none for it. */
export function describeSchedule(schedule: string, locale: SupportedLocale, t: (key: MessageKey, params?: Record<string, string | number>) => string): string {
  const { every, time, minute, weekday } = readSchedule(schedule)
  if (every === 'custom') return schedule
  if (every === 'change') return t('When memory changes')
  if (every === 'hour') return t('Every hour at :{minute}', { minute: two(minute) })
  const [hour, minutes] = time.split(':').map(Number)
  const at = new Date(2023, 0, 1, hour, minutes).toLocaleTimeString(tag(locale), { hour: 'numeric', minute: '2-digit' })
  return every === 'day' ? t('Every day at {time}', { time: at }) : t('Every {day} at {time}', { day: weekdayName(locale, weekday), time: at })
}
