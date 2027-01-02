import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ArrowRight, CalendarDays, Check, ChevronLeft, ChevronRight } from 'lucide-react'
import {
  dayStartOf, daysInMonth, firstWeekdayOf, hoursOfDay, isFutureDay, minuteOf, minutesInHour, monthOf, recordedDayStarts, recordedHourStarts,
  sameDay, selectDay, selectHour, shiftDay, shiftMonth, type CalendarHour,
} from '../../../../packages/core/src/timeline/calendar'
import { intlLocale, useI18n } from '../i18n'
import './timelineCalendarPopover.css'

const NO_CAPTURES: readonly number[] = []
const ARROW_DAYS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }

/** The zone this computer is in, or UTC when the platform will not say. */
function computerZone(): string {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' }
}

function zoneNameOf(format: Intl.DateTimeFormat, at: number): string {
  return format.formatToParts(at).find(part => part.type === 'timeZoneName')?.value ?? ''
}

export interface TimelineCalendarPopoverProps {
  /** The moment the calendar opens at, in milliseconds since 1970. */
  value: number
  /** When captures were taken. A day or an hour that has one is marked with a dot. */
  recorded?: readonly number[]
  /** The IANA time zone to show; the computer's zone when left out. */
  timeZone?: string
  /** The latest moment one may choose; later days and hours are disabled. Defaults to the moment it is drawn. */
  now?: number
  /** Called when picking a day, an hour or a minute changes the chosen moment. */
  onChange?: (at: number) => void
  /** Called by the button below the days with the chosen moment. */
  onJump: (at: number) => void
  className?: string
}

/**
 * The calendar to jump to a moment, ported from Reprise's CalendarPopover. Its math is RepriseCalendarMath
 * in `packages/core/src/timeline/calendar.ts`. A day or hour with a capture carries a dot, days after today
 * are disabled, and the arrow keys move the chosen day. It keeps the chosen moment inside while picking, and
 * only the button below hands it on.
 */
export function TimelineCalendarPopover({ value, recorded = NO_CAPTURES, timeZone, now, onChange, onJump, className }: TimelineCalendarPopoverProps) {
  const { t, locale } = useI18n()
  const intl = intlLocale(locale)
  const zone = timeZone ?? computerZone()
  const latest = now ?? Date.now()
  const today = dayStartOf(latest, zone)
  const [selected, setSelected] = useState(value)
  const [visibleMonth, setVisibleMonth] = useState(() => monthOf(value, zone))
  const [focusDay, setFocusDay] = useState<number>()
  const grid = useRef<HTMLDivElement>(null)
  const hourList = useRef<HTMLDivElement>(null)

  useEffect(() => { setSelected(value) }, [value])
  // As in Reprise, the month follows the chosen moment only when it is not in the month being shown.
  useEffect(() => {
    const month = monthOf(value, zone)
    setVisibleMonth(shown => shown === month ? shown : month)
  }, [value, zone])

  const pick = useCallback((next: number) => {
    setSelected(next)
    const month = monthOf(next, zone)
    setVisibleMonth(shown => shown === month ? shown : month)
    onChange?.(next)
  }, [onChange, zone])

  const formats = useMemo(() => ({
    dayHeading: new Intl.DateTimeFormat(intl, { timeZone: zone, weekday: 'long', month: 'long', day: 'numeric' }),
    time: new Intl.DateTimeFormat(intl, { timeZone: zone, hour: 'numeric', minute: '2-digit' }),
    month: new Intl.DateTimeFormat(intl, { timeZone: zone, month: 'long', year: 'numeric' }),
    dayNumber: new Intl.DateTimeFormat(intl, { timeZone: zone, day: 'numeric' }),
    fullDay: new Intl.DateTimeFormat(intl, { timeZone: zone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
    hour: new Intl.DateTimeFormat(intl, { timeZone: zone, hour: 'numeric' }),
    hourMinute: new Intl.DateTimeFormat(intl, { timeZone: zone, hour: 'numeric', minute: '2-digit' }),
    offset: new Intl.DateTimeFormat(intl, { timeZone: zone, timeZoneName: 'short' }),
    // Weekday names are read from a known week, 2023-01-01 being a Sunday, in UTC so no zone moves the day.
    weekdayNarrow: new Intl.DateTimeFormat(intl, { timeZone: 'UTC', weekday: 'narrow' }),
    weekdayLong: new Intl.DateTimeFormat(intl, { timeZone: 'UTC', weekday: 'long' }),
  }), [intl, zone])

  const firstWeekday = firstWeekdayOf(intl)
  const weekdays = Array.from({ length: 7 }, (_, column) => {
    const day = (firstWeekday + column) % 7
    const date = Date.UTC(2023, 0, 1 + day)
    return { short: formats.weekdayNarrow.format(date), long: formats.weekdayLong.format(date) }
  })

  const days = useMemo(() => daysInMonth(visibleMonth, zone, firstWeekday), [visibleMonth, zone, firstWeekday])
  const recordedDays = useMemo(() => recordedDayStarts(recorded, zone), [recorded, zone])
  const recordedHours = useMemo(() => recordedHourStarts(recorded, zone), [recorded, zone])
  const hours = useMemo(() => hoursOfDay(selected, zone), [selected, zone])
  const selectedHour = hours.find(hour => hour.start <= selected && selected < hour.end)
  const selectedMinute = minuteOf(selected, zone)
  const minuteChoices = useMemo(() => selectedHour ? minutesInHour(selectedHour, zone) : Array.from({ length: 60 }, (_, minute) => minute), [selectedHour, zone])

  const selectedIndex = days.findIndex(day => sameDay(day, selected, zone))
  const tabbableIndex = selectedIndex >= 0 ? selectedIndex : days.findIndex(day => monthOf(day, zone) === visibleMonth && !isFutureDay(day, latest, zone))

  // Two hours share one clock time on the day a clock is set back. Both stay, each named with its offset.
  const hourCounts = new Map<string, number>()
  for (const hour of hours) {
    const label = formats.hour.format(hour.start)
    hourCounts.set(label, (hourCounts.get(label) ?? 0) + 1)
  }
  const repeated = (hour: CalendarHour) => (hourCounts.get(formats.hour.format(hour.start)) ?? 0) > 1
  const hourLabel = (hour: CalendarHour) => minuteOf(hour.start, zone) === 0 ? formats.hour.format(hour.start) : formats.hourMinute.format(hour.start)

  useEffect(() => {
    if (focusDay === undefined) return
    grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focusDay}"]`)?.focus()
    setFocusDay(undefined)
  }, [focusDay])

  useEffect(() => {
    hourList.current?.querySelector<HTMLElement>('[data-selected]')?.scrollIntoView?.({ block: 'center' })
  }, [selectedHour?.start])

  const onGridKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = ARROW_DAYS[event.key]
    if (step === undefined) return
    const focused = event.target instanceof HTMLElement ? Number(event.target.dataset.day) : NaN
    const base = Number.isFinite(focused) ? focused : dayStartOf(selected, zone)
    const target = shiftDay(base, step, zone)
    event.preventDefault()
    // A day after today cannot be chosen, so the focus stays on the edge of today.
    if (isFutureDay(target, latest, zone)) return
    pick(selectDay(target, selected, zone))
    setFocusDay(target)
  }

  const monthHeading = formats.month.format(visibleMonth)
  const zoneName = zone.replaceAll('_', ' ')
  const zoneAbbreviation = zoneNameOf(formats.offset, selected)

  return (
    <div className={className ? 'timeline-calendar ' + className : 'timeline-calendar'} role="dialog" aria-label={t('Calendar')} data-timeline-calendar="">
      <header className="timeline-calendar-head">
        <CalendarDays className="timeline-calendar-icon" aria-hidden="true"/>
        <div className="timeline-calendar-when">
          <strong className="timeline-calendar-day-heading">{formats.dayHeading.format(selected)}</strong>
          <span className="timeline-calendar-zone">{zoneName}</span>
        </div>
        <div className="timeline-calendar-clock">
          <time className="timeline-calendar-time" dateTime={new Date(selected).toISOString()}>{formats.time.format(selected)}</time>
          <span className="timeline-calendar-zone">{zoneAbbreviation}</span>
        </div>
      </header>
      <div className="timeline-calendar-body">
        <section className="timeline-calendar-month" aria-label={monthHeading}>
          <div className="timeline-calendar-month-head">
            <strong>{monthHeading}</strong>
            <span className="timeline-calendar-month-buttons">
              <button type="button" className="icon timeline-calendar-month-button" aria-label={t('Previous')} title={t('Previous')}
                onClick={() => setVisibleMonth(month => shiftMonth(month, -1, zone))}><ChevronLeft aria-hidden="true"/></button>
              <button type="button" className="icon timeline-calendar-month-button" aria-label={t('Next')} title={t('Next')}
                onClick={() => setVisibleMonth(month => shiftMonth(month, 1, zone))}><ChevronRight aria-hidden="true"/></button>
            </span>
          </div>
          <div className="timeline-calendar-weekdays" aria-hidden="true">
            {weekdays.map(day => <span key={day.long} title={day.long}>{day.short}</span>)}
          </div>
          <div ref={grid} className="timeline-calendar-days" role="group" aria-label={monthHeading} onKeyDown={onGridKeyDown}>
            {days.map((day, index) => {
              const inMonth = monthOf(day, zone) === visibleMonth
              const isSelected = sameDay(day, selected, zone)
              const isToday = day === today
              const future = isFutureDay(day, latest, zone)
              const hasCapture = recordedDays.has(day)
              return (
                <button key={day + '-' + index} type="button" className="timeline-calendar-day"
                  data-day={String(day)} data-today={isToday ? '' : undefined} data-selected={isSelected ? '' : undefined}
                  data-recorded={hasCapture ? '' : undefined} data-outside={inMonth ? undefined : ''} data-future={future ? '' : undefined}
                  disabled={future} tabIndex={index === tabbableIndex ? 0 : -1}
                  aria-label={formats.fullDay.format(day)} aria-pressed={isSelected} aria-current={isToday ? 'date' : undefined}
                  onClick={() => pick(selectDay(day, selected, zone))}>
                  <span className="timeline-calendar-day-number">{formats.dayNumber.format(day)}</span>
                  <span className="timeline-calendar-mark" aria-hidden="true"/>
                </button>
              )
            })}
          </div>
        </section>
        <section className="timeline-calendar-time-panel" aria-label={t('Time')}>
          <div className="timeline-calendar-time-head">
            <strong>{t('Time')}</strong>
            <select className="field timeline-calendar-minute" aria-label={t('Minute')} value={selectedMinute}
              onChange={event => { if (selectedHour) pick(selectHour(selectedHour, Number(event.target.value), zone)) }}>
              {minuteChoices.map(minute => <option key={minute} value={minute}>{':' + String(minute).padStart(2, '0')}</option>)}
            </select>
          </div>
          <div ref={hourList} className="timeline-calendar-hours">
            {hours.map(hour => {
              const isSelected = selectedHour?.start === hour.start
              const hasCapture = recordedHours.has(hour.start)
              const future = hour.start > latest
              const label = hourLabel(hour)
              const offset = repeated(hour) ? zoneNameOf(formats.offset, hour.start) : ''
              return (
                <button key={hour.start} type="button" className="timeline-calendar-hour" data-hour={String(hour.start)}
                  data-selected={isSelected ? '' : undefined} data-recorded={hasCapture ? '' : undefined} disabled={future}
                  aria-pressed={isSelected} aria-label={offset ? label + ', ' + offset : label}
                  onClick={() => pick(selectHour(hour, selectedMinute, zone))}>
                  <span className="timeline-calendar-hour-text">
                    <span className="timeline-calendar-hour-label">{label}</span>
                    {offset && <span className="timeline-calendar-hour-zone">{offset}</span>}
                  </span>
                  {isSelected ? <Check className="timeline-calendar-check" aria-hidden="true"/> : <span className="timeline-calendar-mark" aria-hidden="true"/>}
                </button>
              )
            })}
          </div>
        </section>
      </div>
      <footer className="timeline-calendar-footer">
        <button type="button" className="btn timeline-calendar-today" onClick={() => pick(latest)}><CalendarDays aria-hidden="true"/>{t('Today')}</button>
        <button type="button" className="btn primary timeline-calendar-open" onClick={() => onJump(selected)}><ArrowRight aria-hidden="true"/>{t('Go to this moment')}</button>
      </footer>
    </div>
  )
}
