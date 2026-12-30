import { useEffect, useRef, useState } from 'react'
import { NotebookText } from 'lucide-react'
import { type AppleNotesFolder, type AppleNotesHits, type AppleNotesPreview, type AppleNotesStatus, type ImportOptions } from '../api'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { Planned } from './NoteTransfer'
import { Disclosure, StatusPill, errorMessage, stamp, useAction, type StatusTone } from './ui'

const states: Record<AppleNotesStatus['state'], readonly [MessageKey, StatusTone]> = {
  'not-asked': ['Not asked yet', 'neutral'], allowed: ['Allowed', 'success'], refused: ['Not allowed', 'destructive'], 'no-answer': ['Did not answer', 'destructive'], unknown: ['Unknown', 'neutral'],
}
const left: Record<AppleNotesPreview['left'][number]['reason'], MessageKey> = {
  locked: 'It has a password.', gone: 'It is not in a chosen folder any more.', long: 'It is too long to be copied together with these.',
}
const pathOf = ({ account, within, name }: AppleNotesFolder) => [account, ...within, name].join(' › ')
const REFUSED: MessageKey = 'macOS does not let Solum use Apple Notes. Open System Settings, Privacy & Security, Automation, allow Notes for Solum, and try again.'

/** Notes of the Notes app on this Mac. Showing this asks Notes nothing: each question to it follows a press. */
export function AppleNotes({ refresh }: { refresh?: () => Promise<unknown> }) {
  const api = useApi(), { t, locale } = useI18n(), { busy, error, run } = useAction()
  const [status, setStatus] = useState<AppleNotesStatus>(), [failed, setFailed] = useState('')
  const [folders, setFolders] = useState<AppleNotesFolder[]>(), [picked, setPicked] = useState<readonly string[]>([])
  const [query, setQuery] = useState(''), [hits, setHits] = useState<AppleNotesHits>(), [marked, setMarked] = useState<readonly string[]>([])
  const [conflicts, setConflicts] = useState<ImportOptions['conflicts']>('skip'), [seen, setSeen] = useState<AppleNotesPreview>()
  const [result, setResult] = useState<{ created: number; updated: number; made: string[] }>(), [undone, setUndone] = useState(false)
  // What is being read ends with this view.
  const here = useRef<AbortController>(undefined)
  const look = () => api.appleNotes().then(({ status }) => { setStatus(status); setFailed('') }, failure => setFailed(errorMessage(failure)))
  useEffect(() => { const open = new AbortController(); here.current = open; void look(); return () => open.abort() }, [api])

  const count = (value: number) => ({ count: formatNumber(locale, value) })
  const toggled = (list: readonly string[], id: string) => list.includes(id) ? list.filter(one => one !== id) : [...list, id]
  const forget = () => { setSeen(undefined); setResult(undefined); setUndone(false) }
  /** A failure changes what is known of the connection as well. */
  const ask = async (key: string, action: (signal: AbortSignal) => Promise<unknown>) => { if (!await run(key, () => action(here.current!.signal))) await look() }
  const connect = () => ask('folders', async signal => { const found = await api.appleNotesFolders(signal); setFolders(found.folders); setStatus(found.status); setPicked(found.status.chosen.map(({ id }) => id).filter(id => found.folders.some(folder => folder.id === id))) })
  const clear = () => { setFolders(undefined); setHits(undefined); setMarked([]); forget() }
  const choose = () => ask('choose', async () => { setStatus((await api.chooseAppleNotesFolders([...picked])).status); clear() })
  const search = () => ask('search', async signal => { forget(); setMarked([]); setHits((await api.searchAppleNotes(query.trim(), signal)).hits) })
  const preview = (how = conflicts) => ask('preview', async signal => { forget(); setSeen(await api.previewAppleNotes([...marked], how, signal)) })
  const copy = () => ask('copy', async signal => {
    try { setResult((await api.copyAppleNotes([...marked], conflicts, seen!.preview.receipt, signal)).result); setSeen(undefined) } catch (failure) {
      // Something changed, or Notes did not answer. The user decides again by what it is now.
      setSeen(undefined)
      if ((failure as { status?: number }).status === 409) setSeen(await api.previewAppleNotes([...marked], conflicts, signal).catch(() => undefined))
      throw failure
    }
    await refresh?.()
  })
  const undo = () => ask('undo', async () => { for (const id of result!.made) await api.remove(id); setUndone(true); await refresh?.() })
  // Neither is one of the actions above, because both end the one that is going on.
  const stop = () => void api.stopAppleNotes().catch(failure => setFailed(errorMessage(failure)))
  const disconnect = () => void api.disconnectAppleNotes().then(({ status }) => { setStatus(status); clear() }, failure => setFailed(errorMessage(failure)))

  const reading = ['folders', 'search', 'preview', 'copy'].includes(busy), chosen = status?.chosen ?? [], [state, tone] = states[status?.state ?? 'unknown']
  const writes = seen ? seen.preview.counts.create + seen.preview.counts.copy + seen.preview.counts.update : 0
  return <section className="space-y-3">
    <h2>{t('Apple Notes')}</h2>
    <p className="muted">{t('Solum reads notes of the Notes app on this Mac, only in the folders that you choose and only when you press a button here. It changes nothing in Apple Notes, and no model and no agent reads there. A note that you copy becomes a note in One DB, and Solum uses it like your other notes.')}</p>
    <article className="card space-y-3" aria-label={t('Apple Notes')}>
      <div className="flex items-center gap-2 flex-wrap"><NotebookText className="text-accent"/><h3>{t('Apple Notes')}</h3>
        {status && <StatusPill tone={!status.supported || reading ? 'neutral' : tone}>{t(!status.supported ? 'Only on a Mac' : reading ? 'Reading' : state)}</StatusPill>}</div>
      {status && !status.supported && <p className="muted">{t('Apple Notes can only be read on a Mac.')}</p>}
      {status?.supported && <>
        {status.state === 'not-asked' ? <p>{t('When you press Connect, Solum asks Apple Notes for the names of your folders. macOS then asks you whether Solum may control Notes, and the Notes app may open. No note is read before you have chosen folders.')}</p>
          : status.at && <p className="muted">{t('This is how it was at {time}. Solum does not ask Apple Notes only to show it.', { time: stamp(status.at, locale) })}</p>}
        {status.state === 'refused' && !error && <p role="status" className="warning rounded-lg p-3">{t(REFUSED)}</p>}
        {!folders && !!chosen.length && <div><p>{t('Folders that Solum may read')}</p><ul className="muted break-words">{chosen.map(folder => <li key={folder.id}>{pathOf(folder)}</li>)}</ul></div>}
        {folders && <fieldset className="space-y-1" disabled={!!busy}><legend className="mb-1">{t('Folders that Solum may read')}</legend>
          <div className="space-y-1 max-h-72 overflow-y-auto">{folders.map(folder => <label key={folder.id} className="flex items-center gap-2"><input type="checkbox" checked={picked.includes(folder.id)} onChange={() => setPicked(list => toggled(list, folder.id))}/><span className="break-words min-w-0">{pathOf(folder)}</span></label>)}</div>
          {!folders.length && <p className="muted">{t('Apple Notes has no folders.')}</p>}
          <p className="muted">{t('Folders within a folder count only when you choose them too.')}</p></fieldset>}
        <div className="actions">
          {folders ? <><button className="btn" disabled={!!busy} onClick={() => setFolders(undefined)}>{t('Cancel')}</button><button className="btn primary" disabled={!!busy || (!picked.length && !chosen.length)} onClick={() => void choose()}>{t('Save')}</button></>
            : <button className="btn" disabled={!!busy} onClick={() => void connect()}>{t(status.state === 'not-asked' ? 'Connect' : chosen.length || status.state === 'allowed' ? 'Choose folders' : 'Try again')}</button>}
          {reading && <button className="btn" onClick={stop}>{t('Stop')}</button>}
          {status.state !== 'not-asked' && <button className="btn" disabled={!!busy && !reading} onClick={disconnect}>{t('Disconnect')}</button>}
        </div>
        {reading && <p role="status" className="muted">{t(busy === 'folders' ? 'Waiting for Apple Notes. If macOS asks whether Solum may control Notes, answer there.' : 'Waiting for Apple Notes…')}</p>}

        {!folders && !!chosen.length && <form className="flex flex-wrap gap-2 border-t pt-3" onSubmit={event => { event.preventDefault(); if (!busy) void search() }}>
          <input className="field flex-1 min-w-48" aria-label={t('Words in the title or the text')} placeholder={t('Words in the title or the text, or nothing for the newest')} maxLength={200} value={query} disabled={!!busy} onChange={event => setQuery(event.target.value)}/>
          <button className="btn" disabled={!!busy}>{t('Search')}</button></form>}
        {!folders && hits && <div className="space-y-2">
          {hits.notes.length ? <fieldset disabled={!!busy}><legend className="sr-only">{t('Notes to copy')}</legend><ul className="space-y-1 max-h-72 overflow-y-auto">{hits.notes.map(note => <li key={note.id}><label className="flex items-center gap-2"><input type="checkbox" checked={marked.includes(note.id)} onChange={() => { setMarked(list => toggled(list, note.id)); forget() }}/>
            <span className="break-words min-w-0">{note.title || t('No title')} <span className="muted">{[note.folder, note.modifiedAt && stamp(note.modifiedAt, locale)].filter(Boolean).join(' · ')}</span></span></label></li>)}</ul></fieldset> : <p>{t('No notes were found.')}</p>}
          {hits.more && <p className="muted">{t('There are more. Search for words to see others.')}</p>}
          {!!hits.unread && <p className="muted">{t('The text of older notes was not looked through: {count}. Their titles were.', count(hits.unread))}</p>}
          {!!hits.locked && <p className="muted">{t('Left out, because they have a password: {count}', count(hits.locked))}</p>}
          {!!hits.missing && <p className="muted">{t('Chosen folders that are not there any more: {count}', count(hits.missing))}</p>}
          {!!hits.notes.length && <div className="flex flex-wrap items-end gap-4">
            <label className="space-y-1">{t('When the same name is here, or both sides have changed it')}
              <select className="field" value={conflicts} disabled={!!busy} onChange={event => { const how = event.target.value as ImportOptions['conflicts']; setConflicts(how); if (seen) void preview(how) }}>
                <option value="skip">{t('Skip the note')}</option><option value="copy">{t('Import it under another name')}</option></select></label>
            <button className="btn" disabled={!!busy || !marked.length} onClick={() => void preview()}>{t('Show what would happen')}</button></div>}
        </div>}

        {!folders && seen && <section className="space-y-2" aria-label={t('What would happen')}>
          {seen.preview.notes.map(note => { const from = seen.notes.find(({ source }) => source === note.source); return from && <div key={note.source} className="space-y-1">
            <ul><Planned note={{ ...note, source: from.folder }} memory={false}/></ul>
            {!!from.attachments.length && <p className="muted break-words">{t('Attachments are not copied: {names}', { names: from.attachments.map(name => name || t('without a name')).join(', ') })}</p>}
            {from.text && <Disclosure title={t('How it begins')}><p className="whitespace-pre-wrap break-words">{from.text}</p></Disclosure>}
          </div> })}
          {!!seen.left.length && <ul className="muted break-words">{seen.left.map(({ id, title, reason }) => <li key={id}>{title ?? (hits?.notes.find(note => note.id === id)?.title || t('No title'))}: {t(left[reason])}</li>)}</ul>}
          <div className="actions"><button className="btn primary" disabled={!!busy || !writes} onClick={() => void copy()}>{t('Copy into Solum: {count}', count(writes))}</button></div>
        </section>}
        {!folders && result && <div role="status" className="space-y-2">
          <p>{undone ? t('The copies are in the trash.') : [t('Copied into One DB: {count}.', count(result.created)), !!result.updated && t('Brought up to date: {count}.', count(result.updated))].filter(Boolean).join(' ')}</p>
          {!undone && !!result.made.length && <button className="btn" disabled={!!busy} onClick={() => void undo()}>{t('Move the copies to the trash')}</button>}
        </div>}
        {status.state !== 'not-asked' && <p className="muted">{t('Disconnecting forgets the chosen folders. Copies in Solum stay. The permission itself is in System Settings, under Privacy & Security, Automation.')}</p>}
      </>}
      {(error || failed) && <p role="alert">{error || failed}</p>}
    </article>
  </section>
}
