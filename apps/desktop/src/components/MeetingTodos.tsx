import { useId, useState } from 'react'
import { ListTodo, Pencil, Undo2 } from 'lucide-react'
import { NOTE_WORDS, placeText } from '../../../../packages/core/src/meetings/notes'
import { todosOf, type MeetingTodo } from '../../../../packages/core/src/meetings/todos'
import { transcriptOf } from '../../../../packages/core/src/meetings/transcript'
import type { OneDbRecord } from '../api'
import { formatDate, formatNumber, useI18n } from '../i18n'
import { useApi } from '../workspace'
import { dateOf, type useAction } from './ui'

type Made = { id: string; updatedAt: string }[]
interface Own { title: string; who: string; due: string }

export const tasksOfMeeting = (records: readonly OneDbRecord[], meeting: string) => records.filter(record => record.type === 'task' && record.partOf?.includes(meeting))
const asWritten = ({ text, who, due }: MeetingTodo): Own => ({ title: text, who: who?.name ?? '', due: due?.day ?? '' })

/** The to-dos of a saved summary, which become tasks of the meeting when the user says so. Each becomes one task, however often this is pressed. */
export function MeetingTodos({ meeting, records, busy, run }: { meeting: OneDbRecord; records: readonly OneDbRecord[]; busy: boolean; run: ReturnType<typeof useAction>['run'] }) {
  const { t, locale } = useI18n(), api = useApi(), people = useId()
  // What the user has ticked or taken out. Otherwise all are chosen, also those that a new summary brings.
  const [picked, setPicked] = useState<Record<string, boolean>>({}), [own, setOwn] = useState<Record<string, Own>>({})
  const [made, setMade] = useState<Made>([]), [kept, setKept] = useState(0)
  const todos = todosOf(meeting.body)
  if (!todos.length) return null
  const tasks = tasksOfMeeting(records, meeting.id), there = new Set(tasks.map(record => record.properties.meetingTodo)), known = new Set<unknown>(todos.map(({ key }) => key))
  // A new summary can have the same to-do in other words. That is for the user to say, so it is only not ticked.
  const alike = ({ places }: MeetingTodo) => tasks.find(({ properties }) => !known.has(properties.meetingTodo) && places.some(place => placeText(place) === `[${properties.meetingAt as string}]`))
  const chosenOf = (todo: MeetingTodo) => picked[todo.key] ?? !alike(todo)
  const open = todos.filter(({ key }) => !there.has(key)), chosen = open.filter(chosenOf)
  const make = () => run('todos', async () => {
    // What is on the screen is what the tasks get. A plain to-do has nothing but its words.
    const details = chosen.filter(todo => own[todo.key] || todo.who || todo.due).map(todo => ({ key: todo.key, ...(own[todo.key] ?? asWritten(todo)) }))
    setKept(0); setMade((await api.makeMeetingTasks(meeting.id, chosen.map(({ key }) => key), ...(details.length ? [details] : []))).made)
  })
  const undo = () => run('todos', async () => { setKept((await api.undoMeetingTasks(meeting.id, made)).kept); setMade([]) })
  const guess = (inferred?: true) => inferred ? ` (${NOTE_WORDS[locale].inferred})` : ''
  return <fieldset className="space-y-2" disabled={busy}>
    <legend>{t('Tasks from this summary')}</legend>
    <datalist id={people}>{[...new Set(transcriptOf(meeting.body).map(({ speaker }) => speaker).filter(Boolean))].map(name => <option key={name} value={name}/>)}</datalist>
    {todos.map(todo => {
      const { key, text, who, due } = todo, done = there.has(key), mine = done ? undefined : own[key], same = done ? undefined : alike(todo)
      const set = (change: Partial<Own>) => setOwn({ ...own, [key]: { ...mine!, ...change } })
      return <div key={key} className="space-y-1"><div className="flex items-start gap-2"><label className="flex flex-1 min-w-0 items-start gap-2">
          <input type="checkbox" checked={done || chosenOf(todo)} disabled={done} onChange={event => setPicked({ ...picked, [key]: event.target.checked })}/>
          <span className="min-w-0 break-words">{text}{done && <span className="muted"> · {t('is a task already')}</span>}</span></label>
        {!done && !mine && <button type="button" className="icon" title={t('Change it before it becomes a task')} aria-label={t('Change “{title}” before it becomes a task', { title: text })} onClick={() => setOwn({ ...own, [key]: asWritten(todo) })}><Pencil/></button>}</div>
        {!done && !mine && (who || due) && <p className="muted ps-6">{[who && who.name + guess(who.inferred), due && formatDate(locale, dateOf(due.day)) + guess(due.inferred)].filter(Boolean).join(' · ')}</p>}
        {same && <p className="muted ps-6">{t('There is a task from the same moment: {title}', { title: same.title })}</p>}
        {mine && <div className="flex flex-wrap gap-2 ps-6" role="group" aria-label={text}>
          <label className="flex-1 min-w-52">{t('Title')}<input className="field" maxLength={200} value={mine.title} onChange={event => set({ title: event.target.value })}/></label>
          <label>{t('Who does it')}<input className="field" maxLength={80} list={people} value={mine.who} onChange={event => set({ who: event.target.value })}/></label>
          <label>{t('Due date')}<input className="field" type="date" value={mine.due} onChange={event => set({ due: event.target.value })}/></label></div>}
      </div>
    })}
    {!!open.length && <button type="button" className="btn" disabled={!chosen.length} onClick={() => void make()}><ListTodo/>{t('Make tasks: {count}', { count: formatNumber(locale, chosen.length) })}</button>}
    {!!made.length && <div className="flex flex-wrap items-center gap-2"><span role="status">{t('Tasks made in One DB: {count}', { count: formatNumber(locale, made.length) })}</span>
      <button type="button" className="btn" onClick={() => void undo()}><Undo2/>{t('Undo')}</button></div>}
    {!!kept && <p role="status">{t('Changed since, so they stay: {count}', { count: formatNumber(locale, kept) })}</p>}
  </fieldset>
}
