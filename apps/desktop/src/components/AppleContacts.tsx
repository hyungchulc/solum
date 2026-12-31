import { useEffect, useRef, useState } from 'react'
import { ContactRound } from 'lucide-react'
import { type AppleContactsHits, type AppleContactsStatus, type FoundAppleContact } from '../api'
import { formatDate, formatNumber, useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { appleStates } from './appleStates'
import { CopyButton } from './Markdown'
import { AppleHomeLookSwitch } from './HomeLook'
import { StatusPill, errorMessage, stamp, useAction } from './ui'

/** The labels that Contacts brings along. Another one is the user's own, and stays as it is. */
const labels: Record<string, MessageKey> = { home: 'home', work: 'work', school: 'school', other: 'other', mobile: 'mobile', main: 'main', homefax: 'home fax', workfax: 'work fax', pager: 'pager' }
const REFUSED: MessageKey = 'macOS does not let Solum use Apple Contacts. Open System Settings, Privacy & Security, allow Contacts for Solum under Automation, and Solum under Contacts if it is there, and try again.'
const LEAST = 2

/** People in the Contacts app on this Mac. Showing this asks Contacts nothing, and what was found is gone with this view. */
export function AppleContacts() {
  const api = useApi(), { t, locale } = useI18n(), { busy, error, run } = useAction()
  const [status, setStatus] = useState<AppleContactsStatus>(), [failed, setFailed] = useState(''), [nobody, setNobody] = useState(false)
  const [query, setQuery] = useState(''), [hits, setHits] = useState<AppleContactsHits>()
  // A lookup ends with this view.
  const here = useRef<AbortController>(undefined)
  const look = () => api.appleContacts().then(({ status }) => { setStatus(status); setFailed('') }, failure => setFailed(errorMessage(failure)))
  useEffect(() => { const open = new AbortController(); here.current = open; void look(); return () => open.abort() }, [api])

  const clear = () => { setHits(undefined); setNobody(false) }
  /** A failure changes what is known of the connection as well. */
  const ask = async (key: string, action: (signal: AbortSignal) => Promise<unknown>) => { clear(); setFailed(''); if (!await run(key, () => action(here.current!.signal))) await look() }
  const connect = () => ask('connect', async signal => { const { all, status } = await api.connectAppleContacts(signal); setStatus(status); setNobody(!all) })
  const search = () => ask('search', async signal => { const { hits } = await api.searchAppleContacts(query.trim(), signal); setHits(hits); setNobody(!hits.all) })
  // Neither is one of the actions above, because both end the one that is going on.
  const stop = () => void api.stopAppleContacts().catch(failure => setFailed(errorMessage(failure)))
  const disconnect = () => void api.disconnectAppleContacts().then(({ status }) => { setStatus(status); setQuery(''); clear() }, failure => setFailed(errorMessage(failure)))

  const [state, tone] = appleStates[status?.state ?? 'unknown'], short = [...query.replace(/\s/g, '').normalize('NFC')].length < LEAST
  const lines = ({ emails, phones }: FoundAppleContact) => [...emails, ...phones].map(({ label, value }, i) => <li key={i} className="flex items-center gap-2">
    {label && <span className="muted">{Object.hasOwn(labels, label.toLowerCase()) ? t(labels[label.toLowerCase()]!) : label}</span>}<span className="break-all min-w-0">{value}</span><CopyButton text={value} label={t('Copy {text}', { text: value })}/></li>)
  return <section className="space-y-3">
    <h2>{t('Apple Contacts')}</h2>
    <p className="muted">{t('Look up somebody in the Contacts app on this Mac, to see which address or number is the right one. Solum looks there only when you press a button here, or when you ask in Home and have let it look here. It changes nothing, makes no copy, and gives nothing to an agent.')}</p>
    <article className="card space-y-3" aria-label={t('Apple Contacts')}>
      <div className="flex items-center gap-2 flex-wrap"><ContactRound className="text-accent"/><h3>{t('Apple Contacts')}</h3>
        {status && <StatusPill tone={!status.supported || busy ? 'neutral' : tone}>{t(!status.supported ? 'Only on a Mac' : busy ? 'Reading' : state)}</StatusPill>}</div>
      {status && !status.supported && <p className="muted">{t('Apple Contacts can only be read on a Mac.')}</p>}
      {status?.supported && <>
        {status.state === 'not-asked' ? <p>{t('When you press Connect, Solum asks Apple Contacts only how many people are in it. macOS then asks you whether Solum may control Contacts, and maybe also whether it may access your contacts. The Contacts app may open.')}</p>
          : status.at && <p className="muted">{t('This is how it was at {time}. Solum does not ask Apple Contacts only to show it.', { time: stamp(status.at, locale) })}</p>}
        {status.state === 'refused' && !error && <p role="status" className="warning rounded-lg p-3">{t(REFUSED)}</p>}
        <div className="actions">
          {!status.on && <button className="btn" disabled={!!busy} onClick={() => void connect()}>{t(status.state === 'not-asked' ? 'Connect' : 'Try again')}</button>}
          {busy && <button className="btn" onClick={stop}>{t('Stop')}</button>}
          {status.state !== 'not-asked' && <button className="btn" onClick={disconnect}>{t('Disconnect')}</button>}
        </div>
        {busy && <p role="status" className="muted">{t(busy === 'connect' ? 'Waiting for Apple Contacts. If macOS asks whether Solum may use Contacts, answer there.' : 'Waiting for Apple Contacts…')}</p>}

        {status.on && <AppleHomeLookSwitch source="apple-contacts"/>}
        {status.on && <form className="flex flex-wrap gap-2 border-t pt-3" onSubmit={event => { event.preventDefault(); if (!busy && !short) void search() }}>
          <input className="field flex-1 min-w-48" aria-label={t('Name or organization')} placeholder={t('Name or organization, at least 2 characters')} maxLength={200} value={query} disabled={!!busy} onChange={event => setQuery(event.target.value)}/>
          <button className="btn" disabled={!!busy || short}>{t('Search')}</button></form>}
        {status.on && nobody && <p role="status">{t('Apple Contacts gave Solum nobody at all. If there are people in it, see whether Solum is allowed in System Settings, under Privacy & Security, Contacts.')}</p>}
        {status.on && hits && !nobody && <div className="space-y-2">
          {hits.people.length ? <ul className="divide-y max-h-96 overflow-y-auto" aria-label={t('People who were found')}>{hits.people.map(person => <li key={person.id} className="py-3 first:pt-0 space-y-1">
            <p className="break-words"><strong>{person.name || t('No name')}</strong>{person.organization && person.organization !== person.name && <> · {person.organization}</>}</p>
            <ul className="space-y-1">{lines(person)}</ul>
            {!person.emails.length && !person.phones.length && <p className="muted">{t('No email address and no phone number.')}</p>}
            {!!person.left && <p className="muted">{t('Not shown, because there are too many: {count}', { count: formatNumber(locale, person.left) })}</p>}
            <p className="muted">{[t('Source: Apple Contacts'), person.modifiedAt && t('Last changed there: {time}', { time: formatDate(locale, person.modifiedAt) })].filter(Boolean).join(' · ')}</p></li>)}</ul> : <p>{t('Nobody was found.')}</p>}
          {hits.more && <p className="muted">{t('There are more. Write more of the name to see others.')}</p>}
        </div>}
        {status.state !== 'not-asked' && <p className="muted">{t('After disconnecting, Solum looks up nobody there until you connect it again. The permission itself is in System Settings, under Privacy & Security.')}</p>}
      </>}
      {(error || failed) && <p role="alert">{error || failed}</p>}
    </article>
  </section>
}
