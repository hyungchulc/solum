import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Plug } from 'lucide-react'
import type { AgentAsk } from '../api'
import { formatMoment, useI18n, type MessageKey } from '../i18n'
import { jobDescription, jobName } from '../i18n/jobLabels'
import { useApi } from '../workspace'
import { DirectiveWarning } from './DirectiveWarning'
import { errorMessage, priorities, recordTypes, statuses, useAction, type ViewProps } from './ui'

const TITLES = { record: 'Add a record', job: 'Run a job now', settings: 'Change how Solum looks' } as const satisfies Record<AgentAsk['change']['kind'], MessageKey>
/** The way in is what Solum knows. The name is only what comes with it. */
export const AGENT_WAYS = { mcp_http: 'An agent at the MCP address', mcp_stdio: 'An agent through solum-mcp' } as const satisfies Record<AgentAsk['way'], MessageKey>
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
  const { type, title, body, status = 'inbox', priority = 'medium', dueAt, tags } = change.record
  return <><dl className="space-y-2">
    {line(t('Type'), t(recordTypes[type]))}{line(t('Title'), title)}{body && line(t('Text'), body)}{line(t('Status'), t(statuses[status]))}{line(t('Priority'), t(priorities[priority]))}
    {dueAt && line(t('Due date'), formatMoment(locale, dueAt))}{!!tags?.length && line(t('Tags'), tags.join(', '))}
  </dl>{flag && <DirectiveWarning text={[title, body, ...tags ?? []].join('\n')}/>}</>
}

/** What agents over MCP want to change and may not yet. Nothing shows while none waits. */
export function AgentAsks({ data, refresh }: Pick<ViewProps, 'data' | 'refresh'>) {
  const api = useApi(), { t, locale } = useI18n(), { run, busy, error } = useAction()
  const [asks, setAsks] = useState<AgentAsk[]>([]), [problem, setProblem] = useState(''), [done, setDone] = useState(''), newest = useRef(0), status = useRef<HTMLParagraphElement>(null)
  const look = useCallback(() => {
    const mine = ++newest.current
    return api.agentAsks().then(({ asks }) => { if (mine === newest.current) { setAsks(asks); setProblem('') } }, failure => { if (mine === newest.current) setProblem(errorMessage(failure)) })
  }, [api])
  useEffect(() => {
    void look()
    const again = () => { if (!document.hidden) void look() }, timer = setInterval(again, LOOK_MS)
    window.addEventListener('focus', again)
    return () => { newest.current++; clearInterval(timer); window.removeEventListener('focus', again) }
  }, [look, data])
  const answer = (ask: AgentAsk, choice: 'once' | 'always' | 'refuse') => run(ask.id, async () => {
    setDone('')
    // When it did not count, only a look can say what is there now.
    const result = await api.answerAgentAsk(ask, choice).catch((failure: unknown) => { void look(); throw failure })
    newest.current++
    setAsks(result.asks); setProblem(''); setDone(t(result.done ? 'Done: {what}' : 'Refused: {what}', { what: t(TITLES[ask.change.kind]) }))
    requestAnimationFrame(() => status.current?.focus())
    void refresh()
  })
  // The app says itself when solumd is out of reach. Here it matters only for what is shown and may be over.
  if (!asks.length && !done && !error) return null
  return <section className="card space-y-4" aria-labelledby="agent-asks">
    <h2 id="agent-asks" className="flex items-center gap-2"><Plug className="text-accent"/>{t('Agents want to change something')}</h2>
    <p ref={status} role="status" tabIndex={-1} className={done ? '' : 'sr-only'}>{done}</p>
    {(error || problem) && <p role="alert">{error || problem}</p>}
    {asks.length ? <p className="muted">{t('Nothing of this is done before your yes. A name is only what the agent calls itself, and Solum cannot check it.')}</p> : <p>{t('No change waits for you now.')}</p>}
    <ul className="divide-y">{asks.map(ask => {
      const title = t(TITLES[ask.change.kind])
      return <li key={ask.id} className="py-3 space-y-3">
        <h3>{title}</h3>
        <p className="break-words">{t(AGENT_WAYS[ask.way])}. {ask.agent ? t('It calls itself “{name}”.', { name: ask.agent }) : t('It has given no name.')}</p>
        <What ask={ask} flag={data.settings.privacy.flagSuspiciousDirectives}/>
        <p className="muted text-xs">{t('Asked {time}. It waits until {until}.', { time: formatMoment(locale, ask.at), until: formatMoment(locale, ask.until) })}</p>
        {ask.agent && <p className="muted">{t(ask.change.kind === 'job' ? 'With “Always”, any agent that comes this way with this name can run this job without a question.' : ask.change.kind === 'record' ? 'With “Always”, any agent that comes this way with this name can add any record without a question.'
          : 'With “Always”, any agent that comes this way with this name can change how Solum looks without a question.')} {t('You can take that back in Security.')}</p>}
        <div className="actions">
          <button type="button" className="btn" disabled={!!busy} aria-label={t('Refuse: {what}', { what: title })} onClick={() => void answer(ask, 'refuse')}>{t('Do not allow')}</button>
          {ask.agent && <button type="button" className="btn" disabled={!!busy} aria-label={t('Always allow: {what}', { what: title })} onClick={() => void answer(ask, 'always')}>{t('Always')}</button>}
          <button type="button" className="btn primary" disabled={!!busy} aria-label={t('Allow once: {what}', { what: title })} onClick={() => void answer(ask, 'once')}>{t(busy === ask.id ? 'Doing it…' : 'Allow once')}</button>
        </div>
      </li>
    })}</ul>
  </section>
}
