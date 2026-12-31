import { useEffect, useMemo, useRef, useState } from 'react'
import { Mail } from 'lucide-react'
import { addressOf, appleMailDraft, APPLE_MAIL_DRAFT_LIMITS } from '../../../../packages/core/src/connectors/appleMailDraft'
import { textOf } from '../../../../packages/core/src/texts'
import { type AppleMailbox, type AppleMailHits, type AppleMailReply, type AppleMailStatus, type FoundAppleMail, type OpenAppleMail, type PutAppleMailDraft } from '../api'
import { formatDate, formatNumber, useI18n, type MessageKey } from '../i18n'
import { inLocale } from '../i18n/said'
import { useApi } from '../workspace'
import { appleStates } from './appleStates'
import { DirectiveWarning } from './DirectiveWarning'
import { AppleHomeLookSwitch } from './HomeLook'
import { StatusPill, errorMessage, stamp, useAction } from './ui'

const REFUSED: MessageKey = 'macOS does not let Solum use Apple Mail. Open System Settings, Privacy & Security, Automation, allow Mail for Solum, and try again.'
const EMPTY = { to: '', subject: '', text: '' }

/** Mail of the Mail app on this Mac. Showing this asks Mail nothing, and what was found or written here is gone with this view. */
export function AppleMail({ flag }: { flag: boolean }) {
  const api = useApi(), { t, locale } = useI18n(), { busy, error, run } = useAction()
  const [status, setStatus] = useState<AppleMailStatus>(), [failed, setFailed] = useState('')
  const [mailboxes, setMailboxes] = useState<AppleMailbox[]>(), [picked, setPicked] = useState<readonly string[]>([])
  const [query, setQuery] = useState(''), [hits, setHits] = useState<AppleMailHits>(), [open, setOpen] = useState<OpenAppleMail & { id: number; from: string }>(), [reply, setReply] = useState<AppleMailReply | 'unsure'>()
  const [written, setWritten] = useState(EMPTY), [put, setPut] = useState<PutAppleMailDraft>(), [unsure, setUnsure] = useState(false)
  // What is being asked ends with this view.
  const here = useRef<AbortController>(undefined), to = useRef<HTMLInputElement>(null)
  const look = () => api.appleMail().then(({ status }) => { setStatus(status); setFailed('') }, failure => setFailed(errorMessage(failure)))
  useEffect(() => { const open = new AbortController(); here.current = open; void look(); return () => open.abort() }, [api])

  const pathOf = ({ account, within, name }: AppleMailbox) => [account || t('On My Mac'), ...within, name].join(' › ')
  const placeOf = (id: string) => { const mailbox = status?.chosen.find(one => one.id === id); return mailbox ? pathOf(mailbox) : '' }
  /** With the year for an older one, which another mail of the same day in this year could be taken for. */
  const when = (time: string) => new Date(time).getFullYear() === new Date().getFullYear() ? stamp(time, locale) : formatDate(locale, time)
  const count = (value: number) => ({ count: formatNumber(locale, value) })
  /** A failure changes what is known of the connection as well. */
  const ask = async (key: string, action: (signal: AbortSignal) => Promise<unknown>) => { setFailed(''); const done = await run(key, () => action(here.current!.signal)); if (!done) await look(); return done }
  const clear = () => { setMailboxes(undefined); setHits(undefined); setOpen(undefined) }
  const connect = () => ask('mailboxes', async signal => { const found = await api.appleMailboxes(signal); setMailboxes(found.mailboxes); setStatus(found.status); setPicked(found.status.chosen.map(({ id }) => id).filter(id => found.mailboxes.some(mailbox => mailbox.id === id))) })
  const choose = () => ask('choose', async () => { setStatus((await api.chooseAppleMailboxes([...picked])).status); clear() })
  const search = () => ask('search', async signal => { setOpen(undefined); setHits(undefined); setHits((await api.searchAppleMail(query.trim(), signal)).hits) })
  const read = ({ id, mailbox }: FoundAppleMail) => ask('open', async signal => { setOpen(undefined); setReply(undefined); setOpen({ ...(await api.openAppleMail(id, signal)).mail, id, from: mailbox }) })
  // A failure says nothing about whether the window is open by now.
  const answer = async (id: number) => { setReply(undefined); if (!await ask('reply', async signal => { setReply((await api.replyInAppleMail(id, signal)).reply) })) setReply('unsure') }
  // Neither is one of the actions above, because both end the one that is going on.
  const stop = () => void api.stopAppleMail().catch(failure => setFailed(errorMessage(failure)))
  const disconnect = () => void api.disconnectAppleMail().then(({ status }) => { setStatus(status); setQuery(''); clear() }, failure => setFailed(errorMessage(failure)))

  const write = (change: Partial<typeof EMPTY>) => { setWritten(now => ({ ...now, ...change })); setPut(undefined); setUnsure(false) }
  // The very function that solumd goes by, so what is shown below is what is put into Mail.
  const [draft, wrong] = useMemo(() => {
    try { return [appleMailDraft({ ...written, to: written.to.split(/[,;\n]/) }), undefined] as const } catch (failure) { return [undefined, textOf(failure)] as const }
  }, [written])
  const sender = open && addressOf(open.sender)
  const writeTo = (address: string) => { write({ to: written.to.trim() ? `${written.to.trim().replace(/[,;]$/, '')}, ${address}` : address }); to.current?.focus() }
  const putDraft = async () => {
    setPut(undefined); setUnsure(false)
    if (!await ask('draft', async signal => { setPut((await api.draftInAppleMail(draft!, signal)).draft); setWritten(EMPTY) })) setUnsure(true)
  }

  const waiting = !!busy && busy !== 'choose', chosen = status?.chosen ?? [], [state, tone] = appleStates[status?.state ?? 'unknown']
  return <section className="space-y-3">
    <h2>{t('Apple Mail')}</h2>
    <p className="muted">{t('Look for a mail in the Mail app on this Mac, only in the mailboxes that you choose. Solum looks only when you press a button here, or when you ask in Home and have let it look here. It makes no copy of the mails, and no agent gets them. Solum sends nothing through Mail: it can only open a draft or a reply there, and sending it is up to you.')}</p>
    <article className="card space-y-3" aria-label={t('Apple Mail')}>
      <div className="flex items-center gap-2 flex-wrap"><Mail className="text-accent"/><h3>{t('Apple Mail')}</h3>
        {status && <StatusPill tone={!status.supported || waiting ? 'neutral' : tone}>{t(!status.supported ? 'Only on a Mac' : waiting ? 'Waiting' : state)}</StatusPill>}</div>
      {status && !status.supported && <p className="muted">{t('Apple Mail can only be used on a Mac.')}</p>}
      {status?.supported && <>
        {status.state === 'not-asked' ? <p>{t('When you press Connect, Solum asks Apple Mail for the names of your mailboxes. macOS then asks you whether Solum may control Mail, and the Mail app may open. No mail is looked at before you have chosen mailboxes.')}</p>
          : status.at && <p className="muted">{t('This is how it was at {time}. Solum does not ask Apple Mail only to show it.', { time: stamp(status.at, locale) })}</p>}
        {status.state === 'refused' && !error && <p role="status" className="warning rounded-lg p-3">{t(REFUSED)}</p>}
        {!mailboxes && !!chosen.length && <div><p>{t('Mailboxes that Solum may look in')}</p><ul className="muted break-words">{chosen.map(mailbox => <li key={mailbox.id}>{pathOf(mailbox)}</li>)}</ul></div>}
        {mailboxes && <fieldset className="space-y-1" disabled={!!busy}><legend className="mb-1">{t('Mailboxes that Solum may look in')}</legend>
          <div className="space-y-1 max-h-72 overflow-y-auto">{mailboxes.map(mailbox => <label key={mailbox.id} className="flex items-center gap-2"><input type="checkbox" checked={picked.includes(mailbox.id)} onChange={() => setPicked(list => list.includes(mailbox.id) ? list.filter(id => id !== mailbox.id) : [...list, mailbox.id])}/><span className="break-words min-w-0">{pathOf(mailbox)}</span></label>)}</div>
          {!mailboxes.length && <p className="muted">{t('Apple Mail has no mailboxes.')}</p>}
          <p className="muted">{t('Mailboxes within a mailbox count only when you choose them too.')}</p></fieldset>}
        <div className="actions">
          {mailboxes ? <><button className="btn" disabled={!!busy} onClick={() => setMailboxes(undefined)}>{t('Cancel')}</button><button className="btn primary" disabled={!!busy || (!picked.length && !chosen.length)} onClick={() => void choose()}>{t('Save')}</button></>
            : <button className="btn" disabled={!!busy} onClick={() => void connect()}>{t(status.state === 'not-asked' ? 'Connect' : status.on ? 'Choose mailboxes' : 'Try again')}</button>}
          {waiting && <button className="btn" onClick={stop}>{t('Stop')}</button>}
          {status.state !== 'not-asked' && <button className="btn" disabled={busy === 'choose'} onClick={disconnect}>{t('Disconnect')}</button>}
        </div>
        {waiting && <p role="status" className="muted">{t(busy === 'mailboxes' ? 'Waiting for Apple Mail. If macOS asks whether Solum may control Mail, answer there.' : 'Waiting for Apple Mail…')}</p>}

        {!mailboxes && !!chosen.length && <AppleHomeLookSwitch source="apple-mail"/>}
        {!mailboxes && !!chosen.length && <form className="flex flex-wrap gap-2 border-t pt-3" onSubmit={event => { event.preventDefault(); if (!busy) void search() }}>
          <input className="field flex-1 min-w-48" aria-label={t('Words in the sender, the subject or the text')} placeholder={t('Words in the sender, the subject or the text, or nothing for the newest')} maxLength={200} value={query} disabled={!!busy} onChange={event => setQuery(event.target.value)}/>
          <button className="btn" disabled={!!busy}>{t('Search')}</button></form>}
        {!mailboxes && hits && <div className="space-y-2">
          {hits.mails.length ? <ul className="divide-y max-h-96 overflow-y-auto" aria-label={t('Mails that were found')}>{hits.mails.map(mail => <li key={mail.id} className="flex items-start gap-2 py-2 first:pt-0">
            <div className="min-w-0 flex-1 break-words"><p><strong>{mail.subject || t('No subject')}</strong></p><p>{mail.sender}</p><p className="muted">{[mail.receivedAt && when(mail.receivedAt), placeOf(mail.mailbox)].filter(Boolean).join(' · ')}</p></div>
            <button className="btn" disabled={!!busy} aria-label={t('Read “{title}”', { title: mail.subject || t('No subject') })} onClick={() => void read(mail)}>{t('Read')}</button></li>)}</ul> : <p>{t('No mails were found.')}</p>}
          {hits.more && <p className="muted">{t('There are more. Search for other words to see them.')}</p>}
          {!!hits.unseen && <p className="muted">{t('Not looked at, because there are too many: {count}', count(hits.unseen))}</p>}
          {!!hits.unread && <p className="muted">{t('Looked at only by sender and subject, and not by the text: {count}', count(hits.unread))}</p>}
          {!!hits.missing && <p className="muted">{t('Chosen mailboxes that are not there any more: {count}', count(hits.missing))}</p>}
          {hits.marked && <p role="status" className="warning rounded-lg p-3">{t('Mail marked an unread mail as read when Solum asked for its text. Solum asked for no other text after that.')}</p>}
        </div>}

        {!mailboxes && open && <section className="space-y-2 border-t pt-3" aria-label={open.subject || t('No subject')}>
          <p className="break-words"><strong>{open.subject || t('No subject')}</strong></p>
          <p className="break-words">{open.sender}</p>
          <p className="muted break-words">{[open.receivedAt && when(open.receivedAt), t('Source: Apple Mail, {place}', { place: placeOf(open.from) })].filter(Boolean).join(' · ')}</p>
          {flag && <DirectiveWarning text={open.subject + '\n' + open.text}/>}
          {open.text ? <p className="whitespace-pre-wrap break-words max-h-96 overflow-y-auto" tabIndex={0}>{open.text}</p> : <p className="muted">{t('Mail gave no text for this one. Look at it in Mail.')}</p>}
          {open.more && <p className="muted">{t('The text goes on in Mail.')}</p>}
          {open.attachments ? !!open.attachments.length && <p className="muted break-words">{t('Attachments, which Solum does not open: {names}', { names: open.attachments.map(name => name || t('without a name')).join(', ') })}</p> : <p className="muted">{t('Mail did not say whether there are attachments.')}</p>}
          {open.marked && <p role="status" className="warning rounded-lg p-3">{t('Mail marked this mail as read when Solum asked for its text.')}</p>}
          <div className="actions"><button className="btn" onClick={() => setOpen(undefined)}>{t('Close')}</button>
            <button className="btn" disabled={!!busy} onClick={() => void answer(open.id)}>{t('Reply in Mail')}</button>
            {sender && <button className="btn" disabled={busy === 'draft'} onClick={() => writeTo(sender)}>{t('Write to {address}', { address: sender })}</button>}</div>
          {reply === 'unsure' ? <p role="status" className="muted">{t('Look in Mail whether the reply is open before you try again.')}</p>
            : reply && <div role="status" className="space-y-1">
              <p>{reply.to.length ? t('The reply is open in Mail, to {names}. Write it there. Only you can send it.', { names: [...reply.to, ...reply.copies].join(', ') }) : t('The reply is open in Mail. Mail did not say who gets it, so look at that there. Only you can send it.')}</p>
              {!!sender && !!reply.to.length && (!reply.to.some(address => address.toLowerCase() === sender.toLowerCase()) || reply.to.length + reply.copies.length > 1) && <p className="warning rounded-lg p-3">{t('This is not only the address that the mail came from. Look at who gets it before you send it.')}</p>}</div>}
        </section>}

        {status.on && !mailboxes && <form className="space-y-2 border-t pt-3" aria-label={t('A draft for Mail')} onSubmit={event => { event.preventDefault(); if (!busy && draft) void putDraft() }}>
          <h4>{t('A draft for Mail')}</h4>
          <input ref={to} className="field" type="text" inputMode="email" autoComplete="off" spellCheck={false} aria-label={t('Recipient addresses')} placeholder={t('Recipient addresses, with a comma between them')} maxLength={6000} value={written.to} disabled={busy === 'draft'} onChange={event => write({ to: event.target.value })}/>
          <input className="field" aria-label={t('Subject')} placeholder={t('Subject')} maxLength={APPLE_MAIL_DRAFT_LIMITS.subject} value={written.subject} disabled={busy === 'draft'} onChange={event => write({ subject: event.target.value })}/>
          <textarea className="field" rows={5} aria-label={t('Text of the mail')} placeholder={t('Text of the mail')} maxLength={APPLE_MAIL_DRAFT_LIMITS.text} value={written.text} disabled={busy === 'draft'} onChange={event => write({ text: event.target.value })}/>
          {!!(written.to || written.subject || written.text) && (draft ? <dl className="space-y-1" aria-label={t('What is put into Mail')}>
            <dt className="muted">{t('Recipient addresses')}</dt><dd><ul className="break-all">{draft.to.map(address => <li key={address}>{address}</li>)}</ul></dd>
            <dt className="muted">{t('Subject')}</dt><dd className="break-words">{draft.subject || t('No subject')}</dd>
            <dt className="muted">{t('Text of the mail')}</dt><dd className="whitespace-pre-wrap break-words max-h-72 overflow-y-auto" tabIndex={0}>{draft.text || t('No text')}</dd></dl>
            : wrong && <p className="muted break-words">{inLocale(wrong, locale)}</p>)}
          <p className="muted">{t('This opens a new mail in Mail with exactly what is shown here. Mail chooses the account, and may add your signature. You look at it there and send it, or not.')}</p>
          <div className="actions"><button className="btn primary" disabled={!!busy || !draft}>{t('Put a draft into Mail')}</button></div>
          {put && <p role="status" className={put.same ? undefined : 'warning rounded-lg p-3'}>{put.same ? t('The draft is open in Mail. Nothing was sent.') : put.copies.length ? t('The draft is open in Mail, and nothing was sent. Mail added somebody by a setting of its own: {names}. Look at it before you send it.', { names: put.copies.join(', ') }) : t('The draft is open in Mail, and nothing was sent. Mail has something else in it than what was shown here. Look at it before you send it.')}</p>}
          {unsure && <p role="status" className="muted">{t('Look in Mail whether the draft is there before you try again.')}</p>}
        </form>}
        {status.state !== 'not-asked' && <p className="muted">{t('Disconnecting forgets the chosen mailboxes. Drafts in Mail stay. The permission itself is in System Settings, under Privacy & Security, Automation.')}</p>}
      </>}
      {(error || failed) && <p role="alert">{error || failed}</p>}
    </article>
  </section>
}
