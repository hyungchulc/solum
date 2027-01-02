import { onWindowFocus } from '../windowFocus'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Plug } from 'lucide-react'
import type { AgentAsk, AgentAskList, ExpiredAsk, RecordField, UnclearAsk } from '../api'
import { formatMoment, intlLocale, useI18n, type MessageKey, type SupportedLocale } from '../i18n'
import { jobDescription, jobName } from '../i18n/jobLabels'
import { useApi } from '../workspace'
import { comingUp } from '../../../../packages/core/src/calendar/repeat'
import { ChangeReceipt } from './ChangeReceipt'
import { DirectiveWarning } from './DirectiveWarning'
import { fields } from './RecordHistory'
import { repeatText, zoneHere } from './Repeats'
import { errorMessage, longDate, priorities, recordTypes, shortDate, statuses, useAction, type ViewProps } from './ui'

const TITLES = { record: 'Add a record', event: 'Change an event', task: 'Change a task', job: 'Run a job now', settings: 'Change how Solum looks', connection: 'Use a connection' } as const satisfies Record<AgentAsk['change']['kind'], MessageKey>
/** Where a change of an event goes, before the yes to it. */
const REACH = { one: 'It goes to the calendar “{calendar}” too, for this one time only.', following: 'It goes to the calendar “{calendar}” too, for this one and all that follow.', all: 'It goes to the calendar “{calendar}” too, for all times of this event.' } as const satisfies Record<string, MessageKey>
/** The way in is what Solum knows. The name is only what comes with it. */
export const AGENT_WAYS = { mcp_http: 'An agent at the MCP address', mcp_stdio: 'An agent through solum-mcp', inbox: 'An agent of the inbox' } as const satisfies Record<AgentAsk['way'], MessageKey>
export const agentWords = (t: ReturnType<typeof useI18n>['t'], way: AgentAsk['way'], name?: string, known?: boolean) => way === 'inbox' && name ? t('“{name}” comes in through the inbox, with the token that you gave it.', { name }) : known && name ? t('“{name}”, an agent on this computer that you have let in.', { name }) : `${t(AGENT_WAYS[way])}. ${name ? t('It calls itself “{name}”.', { name }) : t('It has given no name.')}`
const SETTINGS: Record<string, MessageKey> = {
  'appearance.theme': 'Theme', 'appearance.accent': 'Accent color', 'appearance.density': 'Interface density', 'appearance.textSize': 'Text size', 'appearance.sidebarDefaultOpen': 'Open sidebar by default',
  'appearance.inspectorDefaultOpen': 'Open inspector by default', 'appearance.reducedMotion': 'Reduce motion', 'appearance.highContrast': 'Increase contrast',
}
const CAN = { read: 'Read', write: 'Write', send: 'Send' } as const satisfies Record<Extract<AgentAsk['change'], { kind: 'connection' }>['connection']['capabilities'][number], MessageKey>
const HOUR = 3_600_000
/** The largest unit that says it exactly, and minutes otherwise. */
function lasts(ms: number, locale: SupportedLocale) {
  const [unit, size] = ms % (24 * HOUR) === 0 ? ['day', 24 * HOUR] as const : ms % HOUR === 0 ? ['hour', HOUR] as const : ['minute', 60_000] as const
  return new Intl.NumberFormat(intlLocale(locale), { style: 'unit', unit, unitDisplay: 'long' }).format(Math.ceil(ms / size))
}
const LOOK_MS = 10_000

/** What nobody answered in time, as far as that is still known: what it was about, without its content. */
function About({ change }: { change: ExpiredAsk['change'] }) {
  const { t } = useI18n()
  return <p className="break-words">{change.kind === 'record' ? `${t(recordTypes[change.type])}: ${change.title}`
    : change.kind === 'job' ? `${t('Job')}: ${jobName(change.job.id, change.job.type, change.job.name, t)}`
      : change.kind === 'connection' ? change.service : change.kind === 'settings' ? change.paths.map(path => SETTINGS[path] ? t(SETTINGS[path]) : path).join(', ')
        : change.title ?? t('It is not there any more.')}</p>
}

function What({ ask: { change }, flag }: { ask: AgentAsk; flag: boolean }) {
  const { t, locale } = useI18n()
  const line = (label: string, value: ReactNode) => <div key={label}><dt className="muted">{label}</dt><dd className="break-words whitespace-pre-wrap max-h-60 overflow-auto" tabIndex={typeof value === 'string' && value.length > 300 ? 0 : undefined}>{value}</dd></div>
  // In the words of the settings where there are some, and otherwise exactly as it is stored.
  const said = (value: unknown) => typeof value === 'boolean' ? t(value ? 'On' : 'Off') : value === 'larger' ? t('Extra large') : t((String(value).charAt(0).toUpperCase() + String(value).slice(1)) as MessageKey)
  if (change.kind === 'settings') return <dl className="space-y-2">{change.changes.map(({ path, from, to }) => {
    const known = SETTINGS[path], show = known ? said : (value: unknown) => JSON.stringify(value)
    return line(known ? t(known) : path, t('{from} becomes {to}', { from: show(from), to: show(to) }))
  })}</dl>
  if (change.kind === 'connection') {
    const { connection: { connector, service, account, capabilities, scopes, ttlMs }, reason } = change
    return <><dl className="space-y-2">
      {line(t('Connection'), service === connector ? service : `${connector} · ${service}`)}{account && line(t('Account'), account)}{line(t('It may'), [capabilities.map(can => t(CAN[can])).join(', '), ...(locale === 'en' ? scopes : [])].join(' · '))}{line(t('For how long'), t('{time} from your yes on', { time: lasts(ttlMs, locale) }))}
      {reason && line(t('What the agent says about it'), reason)}</dl>
      <p className="muted">{t('It gets this and nothing else. What it reads goes to where the agent runs. You can take it back in Connections at any time.')}</p>
      {flag && reason && <DirectiveWarning text={reason}/>}</>
  }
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
  if (change.kind === 'task') {
    const { task: { title, dueAt, list }, sends, scope, next, takesNext, changes } = change, shown = (field: 'dueAt' | 'status', value: string | null) => value === null ? t('Empty') : field === 'dueAt' ? longDate(value, locale) : t(statuses[value as keyof typeof statuses])
    return <><p className="break-words"><strong>{title}</strong>{dueAt && ` · ${longDate(dueAt, locale)}`}</p>
      <dl className="space-y-2">{changes.map(({ field, from, to }) => line(t(fields[field]), t('{from} becomes {to}', { from: shown(field, from), to: shown(field, to) })))}</dl>
      {scope && <p className="muted">{t(scope === 'one' ? 'This task repeats. The new date counts only for this one.' : 'This task repeats. The new date counts for this one and all that follow.')}</p>}
      {next && <p className="muted">{t('This task repeats. The next one is due on {date}.', { date: longDate(next, locale) })}</p>}
      {takesNext && <p className="muted">{t('This task repeats. The next one is taken away again, unless somebody has changed it.')}</p>}
      <p className="muted break-words">{list && sends ? t('It goes to the list “{list}” too.', { list }) : t('It stays in Solum.')}</p></>
  }
  const { type, title, body, status = 'inbox', priority = 'medium', dueAt, repeat, tags } = change.record
  return <><dl className="space-y-2">
    {line(t('Type'), t(recordTypes[type]))}{line(t('Title'), title)}{body && line(t('Text'), body)}{line(t('Status'), t(statuses[status]))}{line(t('Priority'), t(priorities[priority]))}
    {dueAt && line(t('Due date'), formatMoment(locale, dueAt))}{repeat && 'at' in repeat && line(t('Repeats'), `${repeatText(repeat, t, locale)}. ${t('Next: {dates}', { dates: comingUp(repeat, 3, Date.now(), zoneHere()).map(date => shortDate(date.slice(0, 10), locale)).join(' · ') })}`)}{!!tags?.length && line(t('Tags'), tags.join(', '))}
  </dl>{flag && <DirectiveWarning text={[title, body, ...tags ?? []].join('\n')}/>}</>
}

/** issue 903: records that look like the one an agent asks to add. A notice only; nothing is merged or dropped. */
function Similar({ to }: { to?: AgentAsk['similar'] }) {
  const { t } = useI18n()
  const rows = [...(to?.candidates ?? []), ...(to?.staysFinished ?? [])]
  if (!rows.length) return null
  return <p className="muted break-words">{t('Maybe the same as a record already here:')} {rows.map(({ title }) => title).join(' · ')}</p>
}

/** What agents over MCP want to change and may not yet, jobs of theirs that were cut off, and what nobody answered in time. Nothing shows while there is none. */
export function AgentAsks({ data, refresh }: Pick<ViewProps, 'data' | 'refresh'>) {
  const api = useApi(), { t, locale } = useI18n(), { run, busy, error } = useAction()
  const [{ asks, unclear, expired = [], moreExpired = 0, made = [] }, setFound] = useState<AgentAskList>({ asks: [], unclear: [] }), [problem, setProblem] = useState(''), [done, setDone] = useState(''), newest = useRef(0), status = useRef<HTMLParagraphElement>(null)
  const look = useCallback(() => {
    const mine = ++newest.current
    return api.agentAsks().then(found => { if (mine === newest.current) { setFound(found); setProblem('') } }, failure => { if (mine === newest.current) setProblem(errorMessage(failure)) })
  }, [api])
  useEffect(() => {
    void look()
    const again = () => { if (!document.hidden) void look() }, timer = setInterval(again, LOOK_MS)
    const stopFocus = onWindowFocus(again)
    return () => { newest.current++; clearInterval(timer); stopFocus() }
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
  const clear = ({ id }: UnclearAsk | ExpiredAsk, words: MessageKey) => run(id, async () => {
    const found = await api.clearAgentAsk(id).catch((failure: unknown) => { void look(); throw failure })
    newest.current++
    setFound(found); setProblem(''); setDone(t(words))
    requestAnimationFrame(() => status.current?.focus())
  })
  // The app says itself when solumd is out of reach. Here it matters only for what is shown and may be over.
  if (!asks.length && !unclear.length && !expired.length && !made.length && !done && !error) return null
  return <section className="card space-y-4" aria-labelledby="agent-asks">
    <h2 id="agent-asks" className="flex items-center gap-2"><Plug className="text-accent"/>{t(asks.length && asks.every(({ change }) => change.kind === 'connection') ? 'An agent wants to use a connection' : asks.length ? 'Agents want to change something' : unclear.length ? 'A job for an agent was cut off' : made.length && !expired.length && made.some(({ changed }) => changed) ? 'What agents have done' : made.length && !expired.length ? 'What agents have added' : 'Agents want to change something')}</h2>
    <p ref={status} role="status" tabIndex={-1} className={done ? '' : 'sr-only'}>{done}</p>
    {(error || problem) && <p role="alert">{error || problem}</p>}
    {!!unclear.length && <ul className="divide-y">{unclear.map(ask => <li key={ask.id} className="py-3 space-y-3">
      <h3>{t(TITLES.job)}</h3>
      <p className="break-words">{agentWords(t, ask.way, ask.agent, ask.known)}</p>
      <p className="break-words">{t('Job')}: {jobName(ask.job.id, ask.job.type, ask.job.name, t)}</p>
      <p className="text-warning">{t('Solum was stopped or could not go on while it did this, so it may have been done. Look before you allow it again.')}</p>
      <button type="button" className="btn" disabled={!!busy} aria-label={t('I have looked: {what}', { what: jobName(ask.job.id, ask.job.type, ask.job.name, t) })} onClick={() => void clear(ask, 'Solum no longer shows this. The agent can ask for it again.')}>{t('I have looked')}</button>
    </li>)}</ul>}
    {asks.length ? <p className="muted">{t(asks.every(({ way }) => way === 'inbox') ? 'It gets nothing before your yes.' : 'Nothing of this is done before your yes. A name is only what the agent calls itself, and Solum cannot check it.')}</p> : !unclear.length && <p>{t('No change waits for you now.')}</p>}
    <ul className="divide-y">{asks.map(ask => {
      const connection = ask.change.kind === 'connection', title = t(TITLES[ask.change.kind])
      return <li key={ask.id} className="py-3 space-y-3">
        <h3>{title}</h3>
        <p className="break-words">{agentWords(t, ask.way, ask.agent, ask.known)}</p>
        <What ask={ask} flag={data.settings.privacy.flagSuspiciousDirectives}/>
        <Similar to={ask.similar}/>
        <p className="muted text-xs">{t('Asked {time}. It waits until {until}.', { time: formatMoment(locale, ask.at), until: formatMoment(locale, ask.until) })}</p>
        <div className="actions">
          <button type="button" className="btn" disabled={!!busy} aria-label={t('Refuse: {what}', { what: title })} onClick={() => void answer(ask, 'refuse')}>{t(connection ? 'Not now' : 'Do not allow')}</button>
          <button type="button" className="btn primary" disabled={!!busy} aria-label={t(connection ? 'Allow: {what}' : 'Allow once: {what}', { what: title })} onClick={() => void answer(ask, 'once')}>{t(busy === ask.id ? 'Doing it…' : connection ? 'Allow' : 'Allow once')}</button>
        </div>
      </li>
    })}</ul>
    {!!expired.length && <div className="space-y-2">
      <h3>{t('Not answered in time')}</h3>
      <p className="muted">{t('Nothing of this was changed, and it can no longer be allowed. After a day it is gone from here.')}</p>
      <ul className="divide-y">{expired.map(ask => <li key={ask.id} className="py-3 space-y-3">
        <h4>{t(TITLES[ask.change.kind])}</h4>
        <p className="break-words">{agentWords(t, ask.way, ask.agent, ask.known)}</p>
        <About change={ask.change}/>
        <p className="muted text-xs">{t('Asked {time}.', { time: formatMoment(locale, ask.at) })} {t(ask.told ? 'The agent knows that nobody answered.' : 'The agent hears that nobody answered when it calls again.')}</p>
        <button type="button" className="btn" disabled={!!busy} aria-label={t('Let it ask again: {what}', { what: t(TITLES[ask.change.kind]) })} onClick={() => void clear(ask, 'This allows nothing yet. When the agent asks again, the question is here at once.')}>{t('Let it ask again')}</button>
      </li>)}</ul>
      {!!moreExpired && <p className="muted">{t('Older ones that are not shown: {count}.', { count: moreExpired })}</p>}
    </div>}
    {([[undefined, 'Added in the last day, after your yes'], [true, 'Changed in the last day, after your yes']] as const).map(([kind, heading]) => ({ kind, heading, list: made.filter(({ changed }) => changed === kind) })).map(({ kind, heading, list }) => !!list.length && <div key={String(kind)} className="space-y-2">
      <h3>{t(heading)}</h3>
      <ul className="divide-y">{list.map(one => <li key={one.receiptId} className="py-2 space-y-1">
        <ChangeReceipt change={one} onUndone={refresh}/>
        <p className="muted text-xs break-words">{agentWords(t, one.way, one.agent, one.known)} · {formatMoment(locale, one.at)}</p>
      </li>)}</ul>
    </div>)}
  </section>
}
