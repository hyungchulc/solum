import { useEffect, useRef, useState } from 'react'
import type { RecordField, SyncChoice, SyncConflict, SyncStatus } from '../api'
import { useApi } from '../workspace'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { errorText } from '../i18n/said'
import { fields, useFieldText } from './RecordHistory'
import { errorMessage, stamp, useAction } from './ui'
import { isLongEnough, normalPassphrase, PASSPHRASE_LEAST } from '../../../../packages/core/src/backup/passphrase'

const STOPPED = {
  restored: 'A backup was restored in this workspace, so sync is off. When you join again, what is newer in the sync folder counts, and nothing old is written over it.',
  copied: 'Another copy of this workspace writes to the sync folder as this device, so sync is off here. Join again, and this one becomes a device of its own.',
} satisfies Record<string, MessageKey>
const WAITS = {
  missing: 'File {file} of {device} has not arrived yet. What comes after it waits.',
  away: 'File {file} of {device} is only in the cloud service, and not on this computer.',
  unreadable: 'File {file} of {device} is not whole yet, or damaged, or not from this sync folder. Nothing of it was taken over.',
  newer: 'File {file} of {device} is from a newer version of Solum. Update Solum here.',
  here: 'File {file} of {device} could not be taken over yet:',
} satisfies Record<string, MessageKey>
/** The columns of a record or a chat, as the history of a record calls them. */
const COLUMNS: Record<string, RecordField> = { due_at: 'dueAt', start_at: 'startAt', end_at: 'endAt', repeats: 'repeat' }
const OTHERS: Record<string, MessageKey> = { provenance: 'Where it is from', bookmarked: 'Bookmarked', partOf: 'Part of', trashed: 'In the trash', pinned: 'Pinned', turns: 'Messages from where the two part', imported_from: 'Where it is from' }

function useShown() {
  const { t } = useI18n(), text = useFieldText(true)
  const isField = (name: string): name is RecordField => Object.hasOwn(fields, name)
  return {
    label: (column: string) => { const name = COLUMNS[column] ?? column; return isField(name) ? t(fields[name]) : OTHERS[name] ? t(OTHERS[name]!) : name },
    value: (column: string, value: unknown): string => {
      const name = COLUMNS[column] ?? column
      if (isField(name)) return text(name, value)
      if (name === 'turns') return (value as { message: string; reply: string }[]).map(({ message, reply }) => `${message}\n→ ${reply}`).join('\n\n') || t('Empty')
      if (typeof value === 'boolean' || name === 'pinned') return t(value ? 'Yes' : 'No')
      return Array.isArray(value) ? value.join(', ') || t('Empty') : value ? String(value) : t('Empty')
    },
  }
}

function Conflict({ item, busy, keep }: { item: SyncConflict; busy: boolean; keep: (choice: SyncChoice) => void }) {
  const { t, locale } = useI18n(), { label, value } = useShown()
  const sides = [['mine', t('On this device'), item.mineAt], ['theirs', item.device, item.theirsAt]] as const
  const both = !item.gone && !item.differences.some(({ field }) => field === 'trashed')
  return <li className="card space-y-3" aria-label={item.title}>
    <p><strong className="break-words">{item.title}</strong> <span className="muted">· {t(item.kind === 'chat' ? 'Chat' : 'Record')}</span></p>
    <div className="grid gap-3 sm:grid-cols-2">{sides.map(([side, name, at]) => <section key={side} aria-label={name} className="min-w-0 space-y-2">
      <h4 className="break-words">{name}{at && <span className="muted"> · {stamp(at, locale)}</span>}</h4>
      {item.gone === side ? <p>{t('Deleted for good.')}</p> : item.gone ? <p>{t('Changed since, and still there.')}</p>
        : <dl className="space-y-2">{item.differences.map(({ field, ...values }) => <div key={field}><dt className="muted">{label(field)}</dt><dd className="max-h-60 overflow-y-auto whitespace-pre-wrap break-words" tabIndex={0}>{value(field, values[side])}</dd></div>)}</dl>}
    </section>)}</div>
    {item.unsent && <p className="warning rounded-lg p-3">{t('A message in this chat was not sent yet. It goes too when the chat is deleted here.')}</p>}
    <div className="actions">
      <button type="button" className="btn" disabled={busy} onClick={() => keep('mine')}>{t(item.gone === 'mine' ? 'Leave it deleted' : 'Keep the one on this device')}</button>
      <button type="button" className={item.gone === 'theirs' ? 'btn danger' : 'btn'} disabled={busy} onClick={() => keep('theirs')}>{t(item.gone === 'theirs' ? 'Delete it here too, for good' : 'Take the one from {device}', { device: item.device })}</button>
      {both && <button type="button" className="btn" disabled={busy} onClick={() => keep('both')}>{t('Keep both')}</button>}
    </div>
  </li>
}

/** The user's own devices, over a folder that some service or network brings to all of them. The passphrase is in here only while its form is open. */
export function SyncPanel({ changed }: { changed: () => Promise<void> }) {
  const api = useApi(), { t, locale } = useI18n(), { run, busy, error } = useAction()
  const [sync, setSync] = useState<SyncStatus>(), [failure, setFailure] = useState('')
  const [dir, setDir] = useState(''), [name, setName] = useState('')
  const [found, setFound] = useState<{ dir: string; there: 'new' | 'join' | 'wait' }>(), [first, setFirst] = useState(''), [again, setAgain] = useState('')
  const [asking, setAsking] = useState<'stop' | 'remove' | { id: string; name: string }>()
  const latest = useRef(0)
  const show = async (answer: Promise<{ sync: SyncStatus }>) => { const mine = ++latest.current, { sync } = await answer; if (mine === latest.current) { setSync(sync); setFailure('') } }
  const load = () => show(api.sync()).catch(e => setFailure(errorMessage(e)))
  useEffect(() => { void load() }, [])
  // It goes on by itself, and the first time can take long.
  useEffect(() => {
    if (!sync?.on || busy) return
    const timer = setTimeout(() => void load(), sync.running ? 1500 : 20_000)
    return () => clearTimeout(timer)
  }, [sync, busy])
  useEffect(() => { if (sync && !sync.on) { setDir(sync.dir); setName(sync.name || sync.suggestedName) } }, [sync?.on, sync?.dir])
  const forget = () => { setFound(undefined); setFirst(''); setAgain('') }
  const act = (key: string, action: () => Promise<{ sync: SyncStatus }>) => { setAsking(undefined); return run(key, async () => { await show(action()); await changed() }) }
  const count = (value: number) => formatNumber(locale, value)
  if (!sync) return <p className="p-3" role={failure ? 'alert' : 'status'}>{failure || t('Loading…')}</p>

  if (sync.unavailable) return <p className="muted p-3" role="status">{t('Device sync is not available in this build. Records and conversations remain on this device.')}</p>
  const isNew = found?.there === 'new', differs = isNew && normalPassphrase(first) !== normalPassphrase(again), ready = isNew ? isLongEnough(first) && !differs : !!first
  const start = () => {
    if (!found || !ready || busy) return
    const passphrase = first, { dir, there } = found
    forget()
    void act('start', () => api.startSync({ dir, passphrase, name, expects: there as 'new' | 'join' }))
  }
  const ask = asking && (typeof asking === 'object' ? {
    title: t('Remove the files of {device}?', { device: asking.name }), text: t('For a device that you no longer use, or have lost. What it had written stays on this device and goes into the files of this one. A lost device that still has its key could read the folder: to keep it out, begin a new sync folder with another passphrase.'),
    label: t('Remove its files'), go: () => act('forget', () => api.forgetSyncDevice(asking.id)),
  } : asking === 'stop' ? { title: t('Turn sync off?'), text: t('Everything on this device stays. Its files stay in the folder too, so the other devices still get what it had to say.'), label: t('Turn off'), go: () => act('stop', () => api.stopSync(false)) }
    : { title: t('Turn sync off and remove the files of this device?'), text: t('Everything on this device stays. Its files leave the sync folder. What another device has not read yet, it does not get any more.'), label: t('Turn off and remove'), go: () => act('stop', () => api.stopSync(true)) })

  return <div className="space-y-3 p-3">
    <p className="muted">{t('Records with their links, bookmarks and trash, and chats with their messages, on all of your own devices. They meet in a folder that some service or network brings to each of them, such as iCloud Drive, Dropbox, Syncthing or a network drive. Solum encrypts everything there, and has no server.')}</p>
    <p className="muted">{t('Not synced: attached files and recordings, captures of the screen, settings, rules, dashboards, saved views, memory, jobs, connections, passwords, and what you have allowed. The other device shows a record without its files, and does not say so.')}</p>
    {(failure || error) && <p role="alert">{failure || error}</p>}
    {sync.stopped && <p className="warning rounded-lg p-3">{t(STOPPED[sync.stopped])}</p>}
    {!sync.on && !found && <form className="space-y-2" onSubmit={event => { event.preventDefault(); void run('look', async () => setFound({ dir: dir.trim(), ...await api.lookAtSync(dir.trim()) })) }}>
      <label className="block">{t('Sync folder')}<input className="field" value={dir} disabled={!!busy} spellCheck={false} onChange={event => setDir(event.target.value)}/></label>
      <p className="muted">{t('A whole path to a folder that each of your devices has. It must not be the workspace.')}</p>
      <label className="block">{t('What the other devices call this one')}<input className="field" value={name} maxLength={80} disabled={!!busy} onChange={event => setName(event.target.value)}/></label>
      <div className="actions"><button className="btn primary" disabled={!!busy || !dir.trim()}>{t('Go on')}</button>
        {sync.filesThere && <button type="button" className="btn" disabled={!!busy} onClick={() => setAsking('remove')}>{t('Remove the files of this device…')}</button>}</div>
    </form>}
    {found?.there === 'wait' && <div className="card space-y-2"><p>{t('Another device has begun a sync folder there, and its key file has not arrived yet. Wait until your sync service is done, and try again.')}</p>
      <div className="actions"><button type="button" className="btn" onClick={forget}>{t('Back')}</button></div></div>}
    {found && found.there !== 'wait' && <form role="group" aria-label={t(isNew ? 'Begin a sync folder' : 'Join the sync folder')} className="card space-y-2" onSubmit={event => { event.preventDefault(); start() }}>
      <p className="break-all"><code>{found.dir}</code></p>
      <p>{t(isNew ? 'No device syncs here yet, so this one begins. Choose a passphrase that you will enter once on each of your other devices.' : 'Another device of yours syncs here already. Enter the passphrase that you chose there. The records and chats of both come together, and nothing is written over: what differs is shown to you.')}</p>
      {isNew && <p className="warning rounded-lg p-3">{t('Nobody can recover this passphrase, and Solum does not keep it. Without it, no other device can join. Write it down, and keep it somewhere else than the folder.')}</p>}
      <label className="block">{t('Passphrase')}<input className="field" type="password" autoComplete={isNew ? 'new-password' : 'off'} spellCheck={false} value={first} disabled={!!busy} onChange={event => setFirst(event.target.value)}/></label>
      {isNew && <><label className="block">{t('The same passphrase again')}<input className="field" type="password" autoComplete="new-password" spellCheck={false} value={again} disabled={!!busy} onChange={event => setAgain(event.target.value)}/></label>
        <p className="muted" role="status">{again && differs ? t('The two are not the same.') : isLongEnough(first) ? '' : t('The passphrase needs at least {count} characters. Several words that do not belong together are best.', { count: PASSPHRASE_LEAST })}</p></>}
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={forget}>{t('Cancel')}</button><button className="btn primary" disabled={!!busy || !ready}>{t('Turn sync on')}</button></div>
    </form>}
    {sync.on && <>
      <p className="break-all"><code>{sync.dir}</code></p>
      <p role="status">{sync.running ? t('Syncing…') : sync.lastAt ? t('Last sync: {time}', { time: stamp(sync.lastAt, locale) }) : t('Not synced yet.')}{sync.toSend > 0 && ' ' + t('Changes that still go into the folder: {count}.', { count: count(sync.toSend) })}</p>
      {sync.problem && <p role="alert">{errorText(sync.problem.error, sync.problem.text, locale)}</p>}
      {sync.waiting.map(({ device, file, reason, problem }) => <p key={device + file} className="warning rounded-lg p-3">{t(WAITS[reason], { file, device })}{problem && ' ' + errorText(problem.error, problem.text, locale)}</p>)}
      {sync.excluded > 0 && <p className="muted">{t('Left out here by your exclusion rules: {count}.', { count: count(sync.excluded) })}</p>}
      {sync.others > 0 && <p className="muted">{t('Files in the sync folder that are not from Solum, or that your sync service has made: {count}. Solum leaves them alone.', { count: count(sync.others) })}</p>}
      {sync.devices.length > 0 && <ul aria-label={t('Other devices')} className="space-y-2">{sync.devices.map(device => <li key={device.id} className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 break-words">{device.name} <span className="muted">· {t('last change from there: {time}', { time: stamp(device.at, locale) })}</span></span>
        <button type="button" className="btn" disabled={!!busy} aria-label={t('Remove the files of {device}…', { device: device.name })} onClick={() => setAsking(device)}>{t('Remove its files…')}</button></li>)}</ul>}
      <div className="actions"><button type="button" className="btn primary" disabled={!!busy || sync.running} onClick={() => void act('now', api.syncNow)}>{t('Sync now')}</button>
        <button type="button" className="btn" disabled={!!busy} onClick={() => setAsking('stop')}>{t('Turn off…')}</button>
        <button type="button" className="btn" disabled={!!busy} onClick={() => setAsking('remove')}>{t('Turn off and remove the files of this device…')}</button></div>
    </>}
    {ask && <div role="group" aria-label={ask.title} className="card space-y-2"><p><strong>{ask.title}</strong></p><p>{ask.text}</p>
      <div className="actions"><button type="button" className="btn" disabled={!!busy} onClick={() => setAsking(undefined)}>{t('Cancel')}</button><button type="button" className="btn danger" disabled={!!busy} onClick={() => void ask.go()}>{ask.label}</button></div></div>}
    {sync.conflicts.length > 0 && <section aria-label={t('Conflicts')} className="space-y-3">
      <h4>{t('Changed on two devices: {count}', { count: count(sync.conflictCount) })}</h4>
      <p className="muted">{t('Neither device had seen the change of the other. Until you choose, each keeps its own version.')}</p>
      <ul className="space-y-3">{sync.conflicts.map(item => <Conflict key={item.id} item={item} busy={!!busy} keep={keep => void act('settle', () => api.settleSync(item.id, keep, item.seen)).then(done => { if (!done) void load() })}/>)}</ul>
    </section>}
  </div>
}
