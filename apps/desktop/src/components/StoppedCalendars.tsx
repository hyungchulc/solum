import { useEffect, useState } from 'react'
import { type CalendarAccountInfo, type OneDbRecord } from '../api'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { stamp } from './ui'

const EVERY = 60_000

/** A line for each calendar and task list that has stopped, over what One DB and Today show of it. `always` is for the calendar and for Today, where an event that is missing is as wrong as an old one. */
export function StoppedCalendars({ records, always, fresh }: { records: readonly OneDbRecord[]; always: boolean; /** Changes when the workspace was read again. */ fresh: unknown }) {
  const api = useApi(), { t, locale } = useI18n()
  const [accounts, setAccounts] = useState<CalendarAccountInfo[]>([])
  useEffect(() => {
    let gone = false
    const look = () => void api.calendars().then(answer => { if (!gone) setAccounts(answer.accounts.filter(account => account.stopped)) }).catch(() => {})
    look()
    const timer = setInterval(look, EVERY)
    return () => { gone = true; clearInterval(timer) }
  }, [api, fresh])
  // One calendar of an account can still be read while another is not.
  const old = accounts.flatMap(({ stopped, calendars, taskLists }) => [...calendars, ...taskLists].filter(one => one.chosen && one.syncedAt && one.syncedAt < stopped!))
  const shown = old.filter(({ name }) => always || records.some(({ properties }) => properties.calendar === name && (properties.calendarEvent || properties.calendarTask)))
  return <>{shown.map(({ id, name, syncedAt }) => <p key={id} role="status" className="warning rounded-lg p-3">{t('“{name}” was last read {time}. What has changed there since is missing here.', { name, time: stamp(syncedAt!, locale) })}</p>)}</>
}
