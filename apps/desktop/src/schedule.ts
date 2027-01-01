import type { OwnEvent } from '../../../packages/core/src/scheduler/ownEvents'
import { intlLocale, type MessageKey, type SupportedLocale } from './i18n'

export const ON_MEMORY_CHANGE = '@memory-change'
export type Every = 'hour' | 'day' | 'workdays' | 'week' | 'once' | 'change' | 'event' | 'custom'
/** What can start a job of the user, in words. */
export const EVENTS = {
  '@event-begins': 'When an event begins', '@event-ended': 'When an event has ended', '@task-due': 'When a task is due', '@meeting-summary': 'When a meeting has got its summary', '@page-changed': 'When a memory page is new or has changed',
} as const satisfies Record<OwnEvent, MessageKey>
const isEvent = (schedule: string): schedule is OwnEvent => Object.hasOwn(EVENTS, schedule)
export interface Choice {
  every: Every
  /** HH:MM */
  time: string
  /** Of every hour, as it was typed. */
  minute: string
  /** 0 is Sunday. */
  weekday: string
  /** YYYY-MM-DD, of a single run. */
  date: string
  event: OwnEvent
  cron: string
}

const two = (value: string | number) => String(value).padStart(2, '0')

const ONCE = /^@once (\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/
const tomorrow = () => { const day = new Date(); day.setDate(day.getDate() + 1); return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}` }

/** Reads the schedules that the form can write. Any other stays as it is, as a custom one. */
export function readSchedule(schedule: string): Choice {
  const base = { time: '09:00', minute: '0', weekday: '1', date: tomorrow(), event: '@event-ended' as const, cron: schedule }
  const [, date, at] = ONCE.exec(schedule) ?? []
  if (date) return { ...base, cron: '0 9 * * *', every: 'once', date, time: at }
  if (isEvent(schedule)) return { ...base, cron: '0 9 * * *', every: 'event', event: schedule }
  if (schedule === ON_MEMORY_CHANGE) return { ...base, cron: '0 9 * * *', every: 'change' }
  const [, minute, hour, weekday] = /^(\d{1,2}) (\d{1,2}|\*) \* \* ([0-7]|1-5|\*)$/.exec(schedule.trim()) ?? []
  const custom = minute === undefined || Number(minute) > 59 || (hour === '*' ? weekday !== '*' : Number(hour) > 23)
  if (custom) return { ...base, every: 'custom' }
  if (hour === '*') return { ...base, every: 'hour', minute: String(Number(minute)) }
  const time = two(hour) + ':' + two(minute)
  if (weekday === '1-5') return { ...base, every: 'workdays', time }
  return weekday === '*' ? { ...base, every: 'day', time } : { ...base, every: 'week', time, weekday: String(Number(weekday) % 7) }
}

export function writeSchedule({ every, time, minute, weekday, date, event, cron }: Choice): string {
  if (every === 'once') return `@once ${date}T${time}`
  if (every === 'event') return event
  if (every === 'custom') return cron.trim()
  if (every === 'change') return ON_MEMORY_CHANGE
  if (every === 'hour') return `${minute.trim()} * * * *`
  const [hour, at] = time.split(':').map(Number)
  return [at, hour, '*', '*', every === 'week' ? weekday : every === 'workdays' ? '1-5' : '*'].join(' ')
}

/** Until a run, to the minute on the last day. It never says more time than there is. */
export function timeLeft(ms: number, locale: SupportedLocale, t: (key: MessageKey, params?: Record<string, string | number>) => string): string {
  const minutes = Math.floor(ms / 60_000), hours = Math.floor(minutes / 60)
  if (ms <= 0) return t('now')
  if (minutes < 1) return t('in less than a minute')
  if (hours < 1) return t('in {minutes} min', { minutes })
  if (hours < 24) return t('in {hours} h {minutes} min', { hours, minutes: minutes % 60 })
  return new Intl.RelativeTimeFormat(intlLocale(locale)).format(Math.floor(hours / 24), 'day')
}

/** The first day of 2023 was a Sunday. */
export const weekdayName = (locale: SupportedLocale, weekday: string) => new Date(2023, 0, 1 + Number(weekday)).toLocaleDateString(intlLocale(locale), { weekday: 'long' })

export function scheduleTime(time: string, locale: SupportedLocale): string {
  const [hour, minutes] = time.split(':').map(Number)
  return new Date(2023, 0, 1, hour, minutes).toLocaleTimeString(intlLocale(locale), { hour: 'numeric', minute: '2-digit' })
}

/** In words, or the cron schedule itself when there are none for it. */
export function describeSchedule(schedule: string, locale: SupportedLocale, t: (key: MessageKey, params?: Record<string, string | number>) => string): string {
  const { every, time, minute, weekday, date, event } = readSchedule(schedule)
  if (every === 'event') return t(EVENTS[event])
  if (every === 'custom') return schedule
  if (every === 'change') return t('When memory changes')
  if (every === 'hour') return t('Every hour at :{minute}', { minute: two(minute) })
  if (every === 'once') {
    const [hour, minutes] = time.split(':').map(Number)
    const [year, month, day] = date.split('-').map(Number)
    return t('Once, on {date}', { date: new Date(year, month - 1, day, hour, minutes).toLocaleString(intlLocale(locale), { dateStyle: 'medium', timeStyle: 'short' }) })
  }
  const at = scheduleTime(time, locale)
  if (every === 'workdays') return t('Monday to Friday at {time}', { time: at })
  return every === 'day' ? t('Every day at {time}', { time: at }) : t('Every {day} at {time}', { day: weekdayName(locale, weekday), time: at })
}
