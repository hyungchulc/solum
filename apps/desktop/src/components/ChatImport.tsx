import { useState } from 'react'
import { FileArchive } from 'lucide-react'
import type { ChatPreview, ChatsToImport, PlannedChat } from '../api'
import { isImeEvent } from '../commandPalette'
import { formatNumber, intlLocale, useI18n, type MessageKey, type SupportedLocale } from '../i18n'
import { useApi } from '../workspace'
import { dialogPart } from './Part'
import { errorMessage, Modal } from './ui'
import { encode } from './uploads'

export const chatOrigins = { chatgpt: 'ChatGPT', claude: 'Claude' } as const
const actions: Record<PlannedChat['action'], MessageKey> = { create: 'New', add: 'New messages', same: 'Here already', changed: 'Left as it is here' }
const totals: Record<PlannedChat['action'], MessageKey> = { create: 'New: {count}', add: 'With new messages: {count}', same: 'Here already: {count}', changed: 'Left as they are here: {count}' }
const MOST_SHOWN = 200
/** As one request they become a third larger, and solumd takes 100 MB. */
const MOST_BYTES = 70_000_000
/** With the year, because these can be years old. */
export const dayOf = (at: string, locale: SupportedLocale) => new Date(at).toLocaleDateString(intlLocale(locale), { dateStyle: 'medium' })

/** Chats from the export of ChatGPT or Claude. The user sees first what would come in. */
export const ChatImport = dialogPart(function ChatImport({ workspace, done, close }: { workspace: string; done: () => void; close: () => void }) {
  const { t, locale } = useI18n(), api = useApi()
  const [path, setPath] = useState(''), [asked, setAsked] = useState<ChatsToImport & { name: string }>(), [preview, setPreview] = useState<ChatPreview>(), [result, setResult] = useState<{ created: number; grown: number }>()
  const [busy, setBusy] = useState<'preview' | 'import'>(), [error, setError] = useState('')
  const count = (value: number) => ({ count: formatNumber(locale, value) })
  async function run(what: 'preview' | 'import', action: () => Promise<unknown>) {
    if (busy) return
    setBusy(what); setError('')
    try { await action() } catch (failure) { setError(errorMessage(failure)) } finally { setBusy(undefined) }
  }
  async function look(next: ChatsToImport & { name: string }) {
    setAsked(next); setPreview(undefined); setResult(undefined)
    setPreview((await api.previewChats(next)).preview)
  }
  const pick = (list: FileList | null) => {
    const files = [...list ?? []]
    if (files.length) void run('preview', async () => {
      if (files.reduce((sum, { size }) => sum + size, 0) > MOST_BYTES) throw new Error(t('These files are too large to choose here. Give the path of the zip file or its folder instead.'))
      const chosen = []
      for (const file of files) chosen.push({ path: file.name, contentBase64: await encode(file) })
      await look({ workspace, source: { files: chosen }, name: files.map(({ name }) => name).join(', ') })
    })
  }
  const bring = () => void run('import', async () => {
    try {
      setResult((await api.importChats(asked!, preview!.receipt)).result); setPreview(undefined)
    } catch (failure) {
      // Something changed. The user decides again by what it is now.
      if ((failure as { status?: number }).status === 409) await look(asked!).catch(() => {})
      throw failure
    }
    done()
  })
  const typed = path.trim(), writes = preview ? preview.counts.create + preview.counts.add : 0

  return <Modal title={t('Import chats')} close={close} busy={busy === 'import'}><div className="space-y-4">
    <p className="muted">{t('Bring in your chats from ChatGPT or Claude. Everything happens on this computer, and nothing is sent anywhere.')}</p>
    <ul className="list-disc ps-5 muted">
      <li>{t('ChatGPT: Settings → Data controls → Export data. The zip file comes by email.')}</li>
      <li>{t('Claude: Settings → Privacy → Export data. The zip file comes by email.')}</li></ul>
    {error && <p role="alert">{error}</p>}
    <label className={'btn w-fit ' + (busy ? 'upload-disabled' : '')}><FileArchive/>{t('Choose the export…')}<input className="sr-only" type="file" multiple accept=".zip,.json" disabled={!!busy} aria-label={t('Choose the export…')}
      onChange={event => { pick(event.target.files); event.target.value = '' }}/></label>
    <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); if (typed) void run('preview', () => look({ workspace, source: { path: typed }, name: typed })) }}>
      <input className="field flex-1 min-w-48" aria-label={t('Zip file or folder on this computer')} placeholder={t('Or the whole path of the zip file or its folder')} value={path} disabled={!!busy}
        onChange={event => setPath(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && isImeEvent(event.nativeEvent)) event.preventDefault() }}/>
      <button className="btn" disabled={!!busy || !typed}>{t('Show what would happen')}</button></form>
    {busy === 'preview' && <p role="status" className="muted">{t('Reading the chats…')}</p>}

    {asked && preview && <section className="space-y-3" aria-label={t('What would happen')}>
      <p className="break-words"><span className="font-medium">{asked.name}</span> {preview.since && preview.until && <span className="muted">{dayOf(preview.since, locale)} – {dayOf(preview.until, locale)}</span>}</p>
      <p className="flex flex-wrap gap-2">{(Object.keys(totals) as PlannedChat['action'][]).map(action => <span key={action} className="chip">{t(totals[action], count(preview.counts[action]))}</span>)}</p>
      {preview.files + preview.steps > 0 && <p>{t('Not coming along: {files} pictures and files, {steps} steps of tools. Keep the export if you want them later.', { files: formatNumber(locale, preview.files), steps: formatNumber(locale, preview.steps) })}</p>}
      {!!preview.counts.changed && <p className="muted">{t('Some chats are here already and are different by now, here or there. They stay as they are.')}</p>}
      {!!preview.leftOut && <p className="muted">{t('Empty, or in a form that Solum does not know: {count}', count(preview.leftOut))}</p>}
      <ul className="space-y-2 max-h-72 overflow-y-auto" aria-label={t('Chats')}>{preview.chats.slice(0, MOST_SHOWN).map((chat, index) => <li key={index} className="flex flex-wrap gap-2 items-baseline">
        <span className="font-medium break-words min-w-0">{chat.title}</span><span className="muted">{chatOrigins[chat.from]} · {dayOf(chat.updatedAt, locale)} · {t(actions[chat.action])}</span></li>)}</ul>
      {preview.chats.length > MOST_SHOWN && <p className="muted">{t('The first {count} are shown.', count(MOST_SHOWN))}</p>}
      <div className="actions"><button className="btn" disabled={!!busy} onClick={() => { setPreview(undefined); setAsked(undefined) }}>{t('Cancel')}</button>
        <button className="btn primary" disabled={!!busy || !writes} onClick={bring}>{t('Import {count}', count(writes))}</button></div>
    </section>}
    {result && <p role="status">{t('Imported. New chats: {created}. Chats with new messages: {grown}. You find them in Settings, Advanced, under Older chats, by the date they had there.', { created: formatNumber(locale, result.created), grown: formatNumber(locale, result.grown) })}</p>}
  </div></Modal>
})
