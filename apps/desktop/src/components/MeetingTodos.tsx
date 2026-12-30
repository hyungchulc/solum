import { useState } from 'react'
import { ListTodo, Undo2 } from 'lucide-react'
import { todosOf } from '../../../../packages/core/src/meetings/todos'
import type { OneDbRecord } from '../api'
import { formatNumber, useI18n } from '../i18n'
import { useApi } from '../workspace'
import type { useAction } from './ui'

type Made = { id: string; updatedAt: string }[]

/** The to-dos of a saved summary, which become tasks of the meeting when the user says so. Each becomes one task, however often this is pressed. */
export function MeetingTodos({ meeting, records, busy, run }: { meeting: OneDbRecord; records: readonly OneDbRecord[]; busy: boolean; run: ReturnType<typeof useAction>['run'] }) {
  const { t, locale } = useI18n(), api = useApi()
  // What the user has taken out. The others are chosen, also those that a new summary brings.
  const [not, setNot] = useState<readonly string[]>([])
  const [made, setMade] = useState<Made>([]), [kept, setKept] = useState(0)
  const todos = todosOf(meeting.body)
  if (!todos.length) return null
  const there = new Set(records.filter(record => record.type === 'task' && record.partOf?.includes(meeting.id)).map(record => record.properties.meetingTodo))
  const open = todos.filter(({ key }) => !there.has(key)), chosen = open.filter(({ key }) => !not.includes(key))
  const make = () => run('todos', async () => { setKept(0); setMade((await api.makeMeetingTasks(meeting.id, chosen.map(({ key }) => key))).made) })
  const undo = () => run('todos', async () => { setKept((await api.undoMeetingTasks(meeting.id, made)).kept); setMade([]) })
  return <fieldset className="space-y-2" disabled={busy}>
    <legend>{t('Tasks from this summary')}</legend>
    {todos.map(({ key, text }) => <label key={key} className="flex items-start gap-2">
      <input type="checkbox" checked={there.has(key) || !not.includes(key)} disabled={there.has(key)} onChange={event => setNot(event.target.checked ? not.filter(one => one !== key) : [...not, key])}/>
      <span className="min-w-0 break-words">{text}{there.has(key) && <span className="muted"> · {t('is a task already')}</span>}</span></label>)}
    {!!open.length && <button type="button" className="btn" disabled={!chosen.length} onClick={() => void make()}><ListTodo/>{t('Make tasks: {count}', { count: formatNumber(locale, chosen.length) })}</button>}
    {!!made.length && <div className="flex flex-wrap items-center gap-2"><span role="status">{t('Tasks made in One DB: {count}', { count: formatNumber(locale, made.length) })}</span>
      <button type="button" className="btn" onClick={() => void undo()}><Undo2/>{t('Undo')}</button></div>}
    {!!kept && <p role="status">{t('Changed since, so they stay: {count}', { count: formatNumber(locale, kept) })}</p>}
  </fieldset>
}
