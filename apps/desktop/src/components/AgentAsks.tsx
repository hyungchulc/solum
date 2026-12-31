import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Plug } from 'lucide-react'
import type { AgentAsk, AgentAskList, RecordField, UnclearAsk } from '../api'
import { formatMoment, useI18n, type MessageKey } from '../i18n'
import { jobDescription, jobName } from '../i18n/jobLabels'
import { useApi } from '../workspace'
import { comingUp } from '../../../../packages/core/src/calendar/repeat'
import { ChangeReceipt } from './ChangeReceipt'
import { DirectiveWarning } from './DirectiveWarning'
import { fields } from './RecordHistory'
import { repeatText, zoneHere } from './Repeats'
import { errorMessage, longDate, priorities, recordTypes, shortDate, statuses, useAction, type ViewProps } from './ui'

const TITLES = { record: 'Add a record', event: 'Change an event', job: 'Run a job now', settings: 'Change how Solum looks' } as const satisfies Record<AgentAsk['change']['kind'], MessageKey>
/** Where a change of an event goes, before the yes to it. */
const REACH = { one: 'It goes to the calendar “{calendar}” too, for this one time only.', following: 'It goes to the calendar “{calendar}” too, for this one and all that follow.', all: 'It goes to the calendar “{calendar}” too, for all times of this event.' } as const satisfies Record<string, MessageKey>
/** The way in is what Solum knows. The name is only what comes with it. */
export const AGENT_WAYS = { mcp_http: 'An agent at the MCP address', mcp_stdio: 'An agent through solum-mcp' } as const satisfies Record<AgentAsk['way'], MessageKey>
export const agentWords = (t: ReturnType<typeof useI18n>['t'], way: AgentAsk['way'], name?: string) => `${t(AGENT_WAYS[way])}. ${name ? t('It calls itself “{name}”.', { name }) : t('It has given no name.')}`
const SETTINGS: Record<string, MessageKey> = {
  'appearance.theme': 'Theme', 'appearance.accent': 'Accent color', 'appearance.density': 'Interface density', 'appearance.textSize': 'Text size', 'appearance.sidebarDefaultOpen': 'Open sidebar by default',
  'appearance.inspectorDefaultOpen': 'Open inspector by default', 'appearance.reducedMotion': 'Reduce motion', 'appearance.highContrast': 'Increase contrast',
}
const LOOK_MS = 10_000

function What({ ask: { change }, flag }: { ask: AgentAsk; flag: boolean }) {
  const { t, locale } = useI18n()
  const line = (label: string, value: ReactNode) => <div key={label}><dt className="muted">{label}</dt><dd className="break-words whitespace-pre-wrap max-h-60 overflow-auto" tabIndex={typeof value === 'string' && value.length > 300 ? 0 : undefined}>{value}</dd></div>
  // In the words of the settings where there are some, and otherwise exactly as it is stored.
  const said = (value: unknown) => typeof value === 'boolean' ? t(value ? 'On' : 'Off') : value === 'larger' ? t('Extra large') : t((String(value).charAt(0).toUpperCase() + String(value).slice(1)) as MessageKey)
  if (change.kind === 'settings') return <dl className="space-y-2">{change.changes.map(({ path, from, to }) => {
    const known = SETTINGS[path], show = known ? said : (value: unknown) => JSON.stringify(value)
    return line(known ? t(known) : path, t('{from} becomes {to}', { from: show(from), to: show(to) }))
  })}</dl>
  if (change.kind === 'job') {
    const { id, type, name, description } = change.job
    return <dl className="space-y-2">{line(t('Job'), jobName(id, type, name, t))}{description && line(t('What it does'), jobDescription(id, type, description, t))}</dl>
  }
  if (change.kind === 'event') {
    const { event: { title, startAt, calendar }, sends, scope, changes } = change, shown = (field: RecordField, value: string | null) => value === null ? t('Empty') : field === 'startAt' || field === 'endAt' ? longDate(value, locale) : value
    return <><p className="break-words"><strong>{title}</strong>{startAt && ` · ${longDate(startAt, locale)}`}</p>
      <dl className="space-y-2">{changes.map(({ field, from, to }) => line(t(field === 'location' ? 'Place' : fields[field]), t('{from} becomes {to}', { from: shown(field === 'location' ? 'title' : field, from), to: shown(field === 'location' ? 'title' : field, to) })))}</dl>
      <p className="muted break-words">{calendar && sends ? t(scope ? REACH[scope] : 'It goes to the calendar “{calendar}” too.', { calendar }) : t('It stays in Solum.')}</p>
      {flag && <DirectiveWarning text={changes.map(({ to }) => to ?? '').join('\n')}/>}</>
  }
  const { type, title, body, status = 'inbox', priority = 'medium', dueAt, repeat, tags } = change.record
  return <><dl className="space-y-2">
    {line(t('Type'), t(recordTypes[type]))}{line(t('Title'), title)}{body && line(t('Text'), body)}{line(t('Status'), t(statuses[status]))}{line(t('Priority'), t(priorities[priority]))}
    {dueAt && line(t('Due date'), formatMoment(locale, dueAt))}{repeat && 'at' in repeat && line(t('Repeats'), `${repeatText(repeat, t, locale)}. ${t('Next: {dates}', { dates: comingUp(repeat, 3, Date.now(), zoneHere()).map(date => shortDate(date.slice(0, 10), locale)).join(' · ') })}`)}{!!tags?.length && line(t('Tags'), tags.join(', '))}
  </dl>{flag && <DirectiveWarning text={[title, body, ...tags ?? []].join('\n')}/>}</>
}

/** What agents over MCP want to change and may not yet, and jobs of theirs that were cut off. Nothing shows while there is none. */
export function AgentAsks({ data, refresh }: Pick<ViewProps, 'data' | 'refresh'>) {
  const api = useApi(), { t, locale } = useI18n(), { run, busy, error } = useAction()
  const [{ asks, unclear, made = [] }, setFound] = useState<AgentAskList>({ asks: [], unclear: [] }), [problem, setProblem] = useState(''), [done, setDone] = useState(''), newest = useRef(0), status = useRef<HTMLParagraphElement>(null)
  const look = useCallback(() => {
    const mine = ++newest.current
    return api.agentAsks().then(found => { if (mine === newest.current) { setFound(found); setProblem('') } }, failure => { if (mine === newest.current) setProblem(errorMessage(failure)) })
  }, [api])
  useEffect(() => {
    void look()
    const again = () => { if (!document.hidden) void look() }, timer = setInterval(again, LOOK_MS)
    window.addEventListener('focus', again)
    return () => { newest.current++; clearInterval(timer); window.removeEventListener('focus', again) }
  }, [look, data])
  const answer = (ask: AgentAsk, choice: 'once' | 'refuse') => run(ask.id, async () => {
    setDone('')
    // When it did not count, only a look can say what is there now.
    const result = await api.answerAgentAsk(ask, choice).catch((failure: unknown) => { void look(); throw failure })
    newest.current++
    setFound(result); setProblem(''); setDone(t(result.done ? 'Done: {what}' : 'Refused: {what}', { what: t(TITLES[ask.change.kind]) }))
    requestAnimationFrame(() => status.current?.focus())
    void refresh()
  })
  const looked = ({ id }: UnclearAsk) => run(id, async () => {
    const found = await api.clearAgentAsk(id).catch((failure: unknown) => { void look(); throw failure })
    newest.current++
    setFound(found); setProblem(''); setDone(t('Solum no longer shows this. The agent can ask for it again.'))
    requestAnimationFrame(() => status.current?.focus())
  })
  // The app says itself when solumd is out of reach. Here it matters only for what is shown and may be over.
  if (!asks.length && !unclear.length && !made.length && !done && !error) return null
  return <section className="card space-y-4" aria-labelledby="agent-asks">
    <h2 id="agent-asks" className="flex items-center gap-2"><Plug className="text-accent"/>{t(asks.length ? 'Agents want to change something' : unclear.length ? 'A job for an agent was cut off' : made.some(({ changed }) => changed) ? 'What agents have done' : made.length ? 'What agents have added' : 'Agents want to change something')}</h2>
    <p ref={status} role="status" tabIndex={-1} className={done ? '' : 'sr-only'}>{done}</p>
    {(error || problem) && <p role="alert">{error || problem}</p>}
    {!!unclear.length && <ul className="divide-y">{unclear.map(ask => <li key={ask.id} className="py-3 space-y-3">
      <h3>{t(TITLES.job)}</h3>
      <p className="break-words">{agentWords(t, ask.way, ask.agent)}</p>
      <p className="break-words">{t('Job')}: {jobName(ask.job.id, ask.job.type, ask.job.name, t)}</p>
      <p className="text-warning">{t('Solum was stopped or could not go on while it did this, so it may have been done. Look before you allow it again.')}</p>
      <button type="button" className="btn" disabled={!!busy} aria-label={t('I have looked: {what}', { what: jobName(ask.job.id, ask.job.type, ask.job.name, t) })} onClick={() => void looked(ask)}>{t('I have looked')}</button>
    </li>)}</ul>}
    {asks.length ? <p className="muted">{t('Nothing of this is done before your yes. A name is only what the agent calls itself, and Solum cannot check it.')}</p> : !unclear.length && <p>{t('No change waits for you now.')}</p>}
    <ul className="divide-y">{asks.map(ask => {
      const title = t(TITLES[ask.change.kind])
      return <li key={ask.id} className="py-3 space-y-3">
        <h3>{title}</h3>
        <p className="break-words">{agentWords(t, ask.way, ask.agent)}</p>
        <What ask={ask} flag={data.settings.privacy.flagSuspiciousDirectives}/>
        <p className="muted text-xs">{t('Asked {time}. It waits until {until}.', { time: formatMoment(locale, ask.at), until: formatMoment(locale, ask.until) })}</p>
        <div className="actions">
          <button type="button" className="btn" disabled={!!busy} aria-label={t('Refuse: {what}', { what: title })} onClick={() => void answer(ask, 'refuse')}>{t('Do not allow')}</button>
          <button type="button" className="btn primary" disabled={!!busy} aria-label={t('Allow once: {what}', { what: title })} onClick={() => void answer(ask, 'once')}>{t(busy === ask.id ? 'Doing it…' : 'Allow once')}</button>
        </div>
      </li>
    })}</ul>
    {([[undefined, 'Added in the last day, after your yes'], [true, 'Changed in the last day, after your yes']] as const).map(([kind, heading]) => ({ kind, heading, list: made.filter(({ changed }) => changed === kind) })).map(({ kind, heading, list }) => !!list.length && <div key={String(kind)} className="space-y-2">
      <h3>{t(heading)}</h3>
      <ul className="divide-y">{list.map(one => <li key={one.receiptId} className="py-2 space-y-1">
        <ChangeReceipt change={one} onUndone={refresh}/>
        <p className="muted text-xs break-words">{agentWords(t, one.way, one.agent)} · {formatMoment(locale, one.at)}</p>
      </li>)}</ul>
    </div>)}
  </section>
}
