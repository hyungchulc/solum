import { useEffect, useRef, useState } from 'react'
import type { Bootstrap, SentEntry, SentFilter } from '../api'
import { formatNumber, intlLocale, useI18n, type MessageKey, type SupportedLocale } from '../i18n'
import { said } from '../i18n/said'
import { PICK_TEXTS } from '../../../../packages/core/src/texts'
import { APPLE_MODEL } from '../../../../packages/core/src/models/modelsHere'
import { useApi } from '../workspace'
import { saveFile } from '../desktopFiles'
import { HiddenKinds } from './PrivateModeTry'
import { RulesUsed } from './RulesUsed'
import { countedName, EFFORT_NAMES } from '../modelChoice'
import { Disclosure, dateOf, errorMessage, StatusPill, useAction, type StatusTone } from './ui'

const USES: Record<SentEntry['usedFor'], MessageKey> = {
  // The annotation crop reuses the screen-capture words until the annotation UI slice adds its own locale keys (the catalogs are a hot file).
  chat: 'Chat', channel: 'Answer in a messenger', web_search: 'Search of the web', tool_choice: 'Choice of a tool', tool_fit: 'Whether a call fits the message', addition: 'Whether a message adds to an earlier one', tool: 'Call of a tool', record_plan: 'Plan of a search in your records',
  record_answer: 'Answer from your records', captions: 'Translation of captions', meeting_answer: 'Answer in a meeting', meeting_summary: 'Summary of a meeting', quick_write: 'Quick write', scheduled_prompt: 'Your prompt in a scheduled run', forest_pass: 'A pass in the Memory Forest', answer_eval: 'A saved case of the answer eval', retrieval_eval: 'Questions for the search', agent_task: 'Task for an agent', annotation: 'Capture of the screen', agent_history: 'Pages from earlier conversations', chat_summary: 'Summary of older turns on Home', meaning_index: 'Search by meaning: building the index', meaning_query: 'Search by meaning: your search', incognito: 'Incognito',
}
const PARTS: Record<SentEntry['parts'][number]['kind'], MessageKey> = {
  message: 'Your message', earlier: 'Earlier messages', files: 'Files', pictures: 'Attached pictures', memory: 'Memory pages', records: 'Records', said: 'What was said', transcript: 'Transcript of a meeting',
  tool_list: 'The list of your tools', tool_answers: 'What tools have answered', web: 'What the web said', input: 'The input of the call', task: 'The task', answer: 'The answer', hidden: 'Taken out by private mode', crop: 'Capture of the screen', selection: 'What you had selected', window: 'What the window in front showed', position: 'Where you were', widget: 'The widget to change, without what it shows', connected: 'What connected services and apps had',
}
const OUTCOMES: Record<SentEntry['status'], { label: MessageKey; tone: StatusTone }> = {
  running: { label: 'No answer yet, or Solum was stopped', tone: 'neutral' }, ok: { label: 'Answered', tone: 'success' }, limit: { label: 'Limit reached', tone: 'warning' },
  error: { label: 'Failed', tone: 'destructive' }, stopped: { label: 'Stopped', tone: 'neutral' }, unsent: { label: 'Not sent', tone: 'neutral' },
}
const YES = {
  model: 'your choice of this model', list: 'the programs that Solum may choose', terms: 'your yes to its terms, by which it may learn from what you send (version {version})', terms_once: 'your yes to its terms for this one time, by which it may learn from what you send',
  billing: 'your yes to the bill of your own API key (version {version}, {date})', cli_auto: 'your choice of “Auto (approve for me)” for version {version}', cli_bypass: 'your yes to “Bypass permissions” for version {version}',
  call: 'your yes to exactly this call', tool: 'your standing yes to this tool', chat: 'your choice of this chat', agent: 'your connection with this agent',
} as const satisfies Record<NonNullable<SentEntry['allowed']>[number]['yes'], MessageKey>
const DAYS = [1, 7, 30, 0]
/** Only an answer shows that it got there. */
const unsureKey = { here: 'Meant for a model on this computer', program: 'To the program {name} on this computer, which can send it on', unknown: 'Nobody could say where this model runs', provider: 'Given to {name}, which sends it to its provider. Whether it got there is not known', host: 'Meant for {name}. Whether it got there is not known' } as const satisfies Record<SentEntry['place']['at'], MessageKey>
const placeKey = { here: 'Stayed on this computer', provider: 'Left this computer: to {name} and its provider', host: 'Left this computer: to {name}', program: 'To the program {name} on this computer, which can send it on', unknown: 'Nobody could say where this model runs' } as const satisfies Record<SentEntry['place']['at'], MessageKey>

/** What was sent, word for word. Asked for only when the user opens it. */
function Exact({ id, status }: { id: string; status: SentEntry['status'] }) {
  const api = useApi(), { t } = useI18n()
  const [text, setText] = useState<Record<string, unknown> | null>(), [error, setError] = useState('')
  const load = () => { api.sentText(id).then(({ text }) => { setText(text); setError('') }, failure => setError(errorMessage(failure))) }
  return <Disclosure title={t(status === 'ok' ? 'Exactly what was sent' : status === 'unsent' ? 'What would have been sent' : 'Exactly what was handed over')} onOpen={open => { if (open) load(); else setText(undefined) }}>
    {error && <p role="alert">{error}</p>}
    {text === null && <p className="muted">{t('It is not kept any more.')}</p>}
    {text && Object.entries(text).map(([part, value]) => <div key={part}><h4>{t(part === 'system' ? 'Instructions' : part === 'input' ? 'The input of the call' : part === 'task' ? 'The task' : 'Request')}</h4>
      <pre className="max-h-80 overflow-auto">{typeof value === 'string' ? value : <code>{JSON.stringify(value, null, 2)}</code>}</pre></div>)}
  </Disclosure>
}

function Entry({ entry, models, locale }: { entry: SentEntry; models: Bootstrap['models']; locale: SupportedLocale }) {
  const { t } = useI18n(), { place, parts, tokens, searched } = entry, number = (value: number) => formatNumber(locale, value)
  return <li>
    <div className="routing-feed-header"><span className="usage-provenance">{t(USES[entry.usedFor])}</span><strong className="break-all">{countedName(models, entry.name, t)}</strong>
      <StatusPill tone={OUTCOMES[entry.status].tone}>{t(OUTCOMES[entry.status].label)}</StatusPill>
      <time dateTime={entry.at}>{dateOf(entry.at).toLocaleString(intlLocale(locale))}</time></div>
    <p><strong>{entry.status === 'unsent' ? t('Nothing was sent, because {name} could not be started or reached', { name: 'name' in place ? place.name : entry.name === APPLE_MODEL ? countedName(models, entry.name, t) : 'Ollama' })
      : t((entry.status === 'ok' ? placeKey : unsureKey)[place.at], { name: 'name' in place ? place.name : '' })}</strong></p>
    {/* Names are what the user has called things, so they stand apart from the words of the app. */}
    <ul className="sent-parts">{parts.map(({ kind, count, names, kinds }) => <li key={kind}>{t(PARTS[kind])}{count !== undefined && ` (${number(count)})`}{names && <>: <span className="break-words">{names.join(' · ')}</span></>}{kinds && <>: <HiddenKinds kinds={kinds}/></>}</li>)}</ul>
    <p>{[entry.usedFor === 'incognito' ? t('Incognito: only the time, how long it took, the model, where that runs, the tokens, the cost and how it ended are noted.') : t('{count} characters', { count: number(entry.characters) }), tokens && t(tokens.source === 'measured' ? '{input} tokens in, {output} out' : 'about {input} tokens in, {output} out', { input: number(tokens.input), output: number(tokens.output) }),
      entry.web && (searched?.length ? t('Searched the web for: {words}', { words: searched.join(' · ') }) : t('It could search the web.'))].filter(Boolean).join(' · ')}</p>
    {entry.reason && <p>{said(entry.reason, PICK_TEXTS, locale)}</p>}
    {/* The reason has the level already where the user's own choice of it counted. */}
    {entry.effort && !entry.reason?.includes('Thinking: ') && <p>{t('Thinking: {level}', { level: t(EFFORT_NAMES[entry.effort]) })}</p>}
    {!!entry.allowed?.length && <p>{t('Allowed by: {yes}', { yes: entry.allowed.map(({ yes, version = '', at }) => t(YES[yes], { version, date: at ? dateOf(at).toLocaleDateString(intlLocale(locale)) : '' })).join(' · ') })}</p>}
    {!!entry.rules?.length && <RulesUsed ids={entry.rules} models={models}/>}
    {entry.hasText && <Exact id={entry.id} status={entry.status}/>}
  </li>
}

/** Every request to a model and every call of a tool, from the log that solumd writes right before it sends one. */
export function SentView({ models, privacy, openSettings }: { models: Bootstrap['models']; privacy: Bootstrap['settings']['privacy']; openSettings: () => void }) {
  const api = useApi(), { t, locale } = useI18n(), { busy, error: failed, run } = useAction()
  const [usedFor, setUsedFor] = useState<SentEntry['usedFor'] | ''>(''), [name, setName] = useState(''), [days, setDays] = useState(7), [left, setLeft] = useState(false)
  const [entries, setEntries] = useState<SentEntry[]>(), [next, setNext] = useState<number>(), [names, setNames] = useState<string[]>([]), [error, setError] = useState(''), [asking, setAsking] = useState(false)
  const newest = useRef(0)
  const filter = (): SentFilter => ({ ...(usedFor && { usedFor }), ...(name && { name }), ...(left && { left }), ...(days && { since: new Date(Date.now() - days * 86_400_000).toISOString() }) })
  const load = async (before?: number) => {
    const mine = ++newest.current
    try {
      const result = await api.sent(filter(), before)
      if (newest.current !== mine) return
      setEntries(now => before === undefined ? result.entries : [...now ?? [], ...result.entries]); setNext(result.next); setNames(result.names); setError('')
    } catch (failure) { if (newest.current === mine) setError(errorMessage(failure)) }
  }
  useEffect(() => { void load(); return () => { newest.current++ } }, [api, usedFor, name, days, left, privacy.keepSentText, privacy.sentRetentionDays])
  const save = (format: 'json' | 'csv',trusted:boolean) => run(format, async () => { const { content = '', download } = await api.exportSent(format, filter()); await saveFile(api,`solum-sent.${format}`,download ?? new Blob([content],{type:format === 'json' ? 'application/json' : 'text/csv'}),trusted) })

  return <div className="usage-view">
    <header className="usage-toolbar"><div><h2>{t('What leaves your computer')}</h2>
      <p>{t('Every request to a model, every call of your tools, every answer in a messenger and every task that an agent picks up, written down right before it goes out. This list itself stays on this computer: Solum sends it nowhere, and agents that are connected through MCP cannot read it.')}</p></div>
      <div className="usage-actions"><button className="btn" disabled={!!busy || !entries?.length} onClick={event => void save('json',event.isTrusted)}>{t('Export as JSON')}</button><button className="btn" disabled={!!busy || !entries?.length} onClick={event => void save('csv',event.isTrusted)}>{t('Export as CSV')}</button>
        <button className="btn danger" disabled={!!busy || !names.length} onClick={() => setAsking(true)}>{t('Delete the list')}</button></div></header>
    {asking && <div role="group" aria-label={t('Delete the list')} className="usage-panel"><p>{t('All of it goes, also what the filters hide. The numbers under Usage stay. What was sent cannot be taken back by this.')}</p>
      <div className="actions"><button className="btn" onClick={() => setAsking(false)}>{t('Cancel')}</button>
        <button className="btn danger" disabled={!!busy} onClick={() => { setAsking(false); void run('delete', async () => { await api.deleteSent(); await load() }) }}>{t('Delete')}</button></div></div>}
    {(error || failed) && <p role="alert">{error || failed}</p>}
    <div className="sent-filters" role="group" aria-label={t('Filter')}>
      <select className="field" aria-label={t('What for')} value={usedFor} onChange={event => setUsedFor(event.target.value as typeof usedFor)}><option value="">{t('For everything')}</option>
        {(Object.keys(USES) as SentEntry['usedFor'][]).map(use => <option key={use} value={use}>{t(USES[use])}</option>)}</select>
      <select className="field" aria-label={t('Model or tool')} value={name} onChange={event => setName(event.target.value)}><option value="">{t('Every model and tool')}</option>
        {[...new Set([...names, ...(name ? [name] : [])])].map(id => <option key={id} value={id}>{countedName(models, id, t)}</option>)}</select>
      <select className="field" aria-label={t('Since when')} value={days} onChange={event => setDays(Number(event.target.value))}>{DAYS.map(count => <option key={count} value={count}>{count === 1 ? t('Last 24 hours') : count ? t('Last {days} days', { days: formatNumber(locale, count) }) : t('All that is kept')}</option>)}</select>
      <label className="flex items-center gap-2"><input type="checkbox" checked={left} onChange={event => setLeft(event.target.checked)}/>{t('Without what stayed on this computer')}</label>
    </div>
    <p className="usage-note">{t(privacy.keepSentText ? 'An export has all that these filters find, also what is not shown yet, with the exact words where they are kept.' : 'An export has all that these filters find, also what is not shown yet.')}</p>
    {entries && <section className="usage-panel" aria-label={t('Requests')}>
      {entries.length ? <ol className="routing-feed">{entries.map(entry => <Entry key={entry.id} entry={entry} models={models} locale={locale}/>)}</ol> : <p className="usage-note">{t('Nothing here.')}</p>}
      {next !== undefined && <button className="btn" onClick={() => void load(next)}>{t('Show more')}</button>}
    </section>}
    <div className="usage-note">
      <p>{privacy.keepSentText ? t('The exact words are kept, too, since you switched that on.') : t('Names, numbers and the words of web searches are kept, but not the rest of the text.')} {privacy.sentRetentionDays ? t('Entries go away after {days} days.', { days: formatNumber(locale, privacy.sentRetentionDays) }) : t('Entries stay until you delete them.')} <button type="button" className="underline" onClick={openSettings}>{t('Change this in Settings')}</button></p>
      <p>{t('You need no subscription for Solum: models run through the programs that you have installed, with your own accounts. Each program sends the request to its provider under the terms of that provider. What a program adds by itself, such as its own instructions, Solum cannot see.')}</p>
      <p>{t('Not in this list: the search by meaning, which only ever asks a model on this computer.')}</p>
    </div>
  </div>
}
