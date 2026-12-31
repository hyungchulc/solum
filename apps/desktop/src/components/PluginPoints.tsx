import { useMemo, useRef, useState } from 'react'
import { Download, Puzzle } from 'lucide-react'
import { PLUGIN_LIMITS } from '../../../../packages/core/src/appPlugins/sdk'
import type { AppPluginInfo, OneDbRecord, PluginConnectorHits, PluginExportFile, PluginImportPreview, RecordType } from '../api'
import { saveFile } from '../desktopFiles'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { useApi } from '../workspace'
import { DirectiveWarning } from './DirectiveWarning'
import { dialogPart } from './Part'
import { encode } from './uploads'
import { Modal, recordTypes, shortDate, stamp, useAction } from './ui'

/** What the user does with a plugin beside its commands and panels. Solum draws all of it, and what comes from the plugin is only text in it. */
export type PluginPoint = { kind: 'importers' | 'exporters' | 'connectors'; id: string }
type Of = { plugin: AppPluginInfo; id: string; close: () => void }

const From = ({ name }: { name: string }) => { const { t } = useI18n(); return <p className="muted flex items-center gap-2"><Puzzle className="shrink-0"/><span className="break-words min-w-0">{t('Plugin: {name}', { name })}</span></p> }
const useCount = () => { const { locale } = useI18n(); return (value: number) => ({ count: formatNumber(locale, value) }) }

const states = { known: 'Here already', trash: 'In the trash' } satisfies Partial<Record<PluginImportPreview['records'][number]['state'], MessageKey>>

/** The file goes to the plugin, and what it makes of it is shown. Only the second button writes. */
export const PluginImport = dialogPart(function PluginImport({ plugin, id, close, done }: Of & { done: (plugin: AppPluginInfo) => void }) {
  const api = useApi(), { t, locale } = useI18n(), { busy, error, run } = useAction(), count = useCount()
  const importer = plugin.contributes.importers.find(one => one.id === id)!, [preview, setPreview] = useState<PluginImportPreview>()
  const read = (file: File) => run('read', async () => {
    setPreview(undefined)
    // Before it is read into memory. solumd looks as well.
    if (file.size > PLUGIN_LIMITS.fileBytes) throw new Error(t('This file is too large for a plugin. It can have {size} MB.', { size: PLUGIN_LIMITS.fileBytes / 1024 / 1024 }))
    setPreview((await api.previewPluginImport(plugin.id, id, file.name, await encode(file) ?? '')).preview)
  })
  const { counts, records = [], leftOut = [], left = 0 } = preview ?? {}
  return <Modal title={importer.title} close={close} busy={busy === 'write'}>
    <div className="space-y-4" aria-busy={!!busy}>
      <From name={plugin.name}/>
      <p>{t('Choose a file. The plugin reads it, and Solum shows you what would be added. Nothing is added before you say so.')}</p>
      <label className="block space-y-1"><span>{t('Choose a file')} ({importer.files.join(', ')})</span>
        <input type="file" className="field" accept={importer.files.join(',')} disabled={!!busy} onChange={event => { const [file] = event.target.files ?? []; event.target.value = ''; if (file) void read(file) }}/></label>
      {busy === 'read' && <p role="status">{t('Reading…')}</p>}
      {preview && counts && <>
        <div role="status"><p className="break-words"><strong>{preview.file}</strong></p>
          <p>{t('To add: {count}', count(counts.new))}</p>
          {!!counts.known && <p className="muted">{t('Here from an earlier import, and left as they are: {count}', count(counts.known))}</p>}
          {!!counts.trash && <p className="muted">{t('Deleted by you, so they do not come back: {count}', count(counts.trash))}</p>}
          {!!left && <p className="muted">{t('Left out by the plugin: {count}', count(left))}</p>}</div>
        {!!records.length && <ul className="divide-y max-h-72 overflow-y-auto" tabIndex={0} aria-label={t('What is in the file')}>{records.map((record, index) => <li key={index} className="flex flex-wrap items-baseline gap-2 py-2">
          <span className="min-w-0 flex-1 break-words">{record.title} <span className="muted">{[t(recordTypes[record.type]), ...(record.done ? [t('Done')] : []), ...(record.dueAt ? [shortDate(record.dueAt, locale)] : [])].join(' · ')}</span></span>
          {record.state !== 'new' && <span className="chip">{t(states[record.state])}</span>}</li>)}</ul>}
        {counts.new + counts.known + counts.trash > records.length && <p className="muted">{t('Only the first {count} are shown.', count(records.length))}</p>}
        {!!leftOut.length && <details><summary>{t('Left out by the plugin: {count}', count(left))}</summary>
          <ul className="muted max-h-48 overflow-y-auto break-words">{leftOut.map(({ title, reason }, index) => <li key={index}>{title}: {reason}</li>)}</ul>
          {left > leftOut.length && <p className="muted">{t('Only the first {count} are shown.', count(leftOut.length))}</p>}</details>}
      </>}
      {error && <p role="alert" className="whitespace-pre-wrap break-words">{error}</p>}
      <div className="actions"><button type="button" className="btn" disabled={busy === 'write'} onClick={close}>{t('Cancel')}</button>
        <button type="button" className="btn primary" disabled={!!busy || !counts?.new} onClick={() => void run('write', async () => { done((await api.writePluginImport(plugin.id, preview!.receipt)).plugin); close() })}>{t('Add to Solum')}</button></div>
    </div>
  </Modal>
})

/** How many are in the list at once. */
const LISTED = 200

/** The user chooses the records, looks at what comes back, and saves the file. */
export const PluginExport = dialogPart(function PluginExport({ plugin, id, close, records }: Of & { records: readonly OneDbRecord[] }) {
  const api = useApi(), { t, locale } = useI18n(), { busy, error, run } = useAction(), count = useCount()
  const exporter = plugin.contributes.exporters.find(one => one.id === id)!
  const [type, setType] = useState<RecordType | ''>(''), [words, setWords] = useState(''), [chosen, setChosen] = useState<ReadonlySet<string>>(new Set()), [file, setFile] = useState<PluginExportFile>(), [saved, setSaved] = useState('')
  const all = useMemo(() => records.filter(one => one.type !== 'capture' && one.type !== 'dashboard'), [records])
  const types = useMemo(() => [...new Set(all.map(one => one.type))], [all])
  const fits = useMemo(() => { const wanted = words.trim().toLowerCase(); return all.filter(one => (!type || one.type === type) && (!wanted || one.title.toLowerCase().includes(wanted) || one.tags.some(tag => tag.toLowerCase().includes(wanted)))) }, [all, type, words])
  const pick = (change: (now: Set<string>) => void) => { setChosen(now => { const next = new Set(now); change(next); return next }); setFile(undefined); setSaved('') }
  // One that was deleted since is not asked for.
  const ids = all.filter(one => chosen.has(one.id)).map(one => one.id)
  return <Modal title={exporter.title} close={close}>
    <div className="space-y-4" aria-busy={!!busy}>
      <From name={plugin.name}/>
      <p>{t('The plugin gets the whole text of the records that you choose here, and makes one {ending} file of them. Captures of the screen and what you exclude stay out.', { ending: exporter.file })}</p>
      <div className="flex flex-wrap gap-2">
        <select className="field !w-auto" aria-label={t('Type')} value={type} disabled={!!busy} onChange={event => setType(event.target.value as RecordType | '')}><option value="">{t('All types')}</option>{types.map(one => <option key={one} value={one}>{t(recordTypes[one])}</option>)}</select>
        <input className="field flex-1 !min-w-40" aria-label={t('Words in the title or a tag')} placeholder={t('Words in the title or a tag')} value={words} disabled={!!busy} onChange={event => setWords(event.target.value)}/></div>
      <fieldset disabled={!!busy}><legend className="mb-1">{t('Records to export')}</legend>
        <div className="max-h-56 overflow-y-auto space-y-1">{fits.slice(0, LISTED).map(one => <label key={one.id} className="flex gap-2 items-center"><input type="checkbox" checked={chosen.has(one.id)} onChange={() => pick(now => { if (!now.delete(one.id)) now.add(one.id) })}/><span className="break-words min-w-0">{one.title} <span className="muted">{t(recordTypes[one.type])}</span></span></label>)}</div>
        {fits.length > LISTED && <p className="muted">{t('Only the first {count} are shown.', count(LISTED))}</p>}</fieldset>
      <div className="flex flex-wrap gap-2 items-center"><button type="button" className="btn" disabled={!!busy || !fits.length} onClick={() => pick(now => { for (const one of fits) now.add(one.id) })}>{t('Choose all that fit: {count}', count(fits.length))}</button>
        {!!ids.length && <button type="button" className="btn" disabled={!!busy} onClick={() => pick(now => now.clear())}>{t('Choose none')}</button>}<span className="muted">{t('Chosen: {count}', count(ids.length))}</span></div>
      {file && <div role="status" className="space-y-1"><p className="break-words"><strong>{file.name}</strong> <span className="muted">{(file.contentBase64.length * 3 / 4 / 1024).toFixed(1)} KB · {t('Records: {count}', count(file.records))}</span></p>
        {!!file.keptBack && <p>{t('Kept back because of what you exclude: {count}', count(file.keptBack))}</p>}
        <p className="muted">{t('A program made this file. Open it only when you trust the plugin.')}</p>
        {saved && <p>{t('Saved as {name}.', { name: saved })}</p>}</div>}
      {error && <p role="alert" className="whitespace-pre-wrap break-words">{error}</p>}
      <div className="actions"><button type="button" className="btn" onClick={close}>{t('Close')}</button>
        {file ? <button type="button" className="btn primary" disabled={!!busy} onClick={event => { const trusted = event.isTrusted; void run('save', async () => setSaved(await saveFile(api, file.name, blobOf(file.contentBase64), trusted) ?? '')) }}><Download/>{t('Save')}</button>
          : <button type="button" className="btn primary" disabled={!!busy || !ids.length} onClick={() => void run('make', async () => setFile((await api.exportWithPlugin(plugin.id, id, ids)).file))}>{t(busy ? 'Running…' : 'Make the file')}</button>}</div>
    </div>
  </Modal>
})
/** As bytes and not as a page or a picture, whatever is in it. */
const blobOf = (base64: string) => new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], { type: 'application/octet-stream' })

/** Only what the user looks for here, and only while this is open. Nothing of it is kept, and no model gets it. */
export const PluginSearch = dialogPart(function PluginSearch({ plugin, id, close, flag }: Of & { flag: boolean }) {
  const api = useApi(), { t, locale } = useI18n(), { busy, error, run } = useAction(), count = useCount()
  const connector = plugin.contributes.connectors.find(one => one.id === id)!
  const [query, setQuery] = useState(''), [hits, setHits] = useState<PluginConnectorHits>(), [open, setOpen] = useState<{ title: string; text: string; more: boolean }>(), shown = useRef<HTMLElement>(null)
  const search = () => run('search', async () => { setOpen(undefined); setHits(undefined); setHits((await api.searchPluginConnector(plugin.id, id, query.trim())).hits) })
  const read = (item: PluginConnectorHits['items'][number]) => run('read', async () => { setOpen(undefined); setOpen({ title: item.title, ...(await api.readPluginConnector(plugin.id, id, item.id)).read }); requestAnimationFrame(() => shown.current?.focus()) })
  return <Modal title={connector.title} close={close}>
    <div className="space-y-4" aria-busy={!!busy}>
      <From name={plugin.name}/>
      <p>{t('What you search for goes to the plugin and to {hosts}. Solum keeps nothing of the answer, and no model gets it.', { hosts: connector.hosts.join(', ') })}</p>
      <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void search() }}>
        <input className="field flex-1 !min-w-40" aria-label={t('What to look for')} placeholder={t('What to look for')} maxLength={500} value={query} disabled={!!busy} onChange={event => setQuery(event.target.value)}/><button className="btn" disabled={!!busy}>{t('Search')}</button></form>
      {busy && <p role="status">{t('Running…')}</p>}
      {error && <p role="alert" className="whitespace-pre-wrap break-words">{error}</p>}
      {hits && <>
        {hits.items.length ? <ul className="divide-y max-h-80 overflow-y-auto" tabIndex={0} aria-label={t('What was found')}>{hits.items.map((item, index) => <li key={index} className="flex items-start gap-2 py-2">
          <div className="min-w-0 flex-1 break-words"><strong>{item.title || t('Untitled')}</strong><p className="muted">{[...item.about, ...(item.at ? [stamp(item.at, locale)] : [])].join(' · ')}</p>{item.text && <p className="whitespace-pre-wrap">{item.text}</p>}
            {item.link && <a className="underline break-all" href={item.link} target="_blank" rel="noopener noreferrer">{new URL(item.link).hostname}</a>}</div>
          <button type="button" className="btn" disabled={!!busy} aria-label={t('Read “{title}”', { title: item.title || t('Untitled') })} onClick={() => void read(item)}>{t('Read')}</button></li>)}</ul> : <p>{t('Nothing was found there.')}</p>}
        {!!hits.keptBack && <p className="muted">{t('Kept back because of what you exclude: {count}', count(hits.keptBack))}</p>}
        {hits.more && <p className="muted">{t('There are more. Search for other words to see them.')}</p>}
      </>}
      {open && <section ref={shown} tabIndex={-1} className="space-y-2 border-t pt-3 outline-none" aria-label={open.title || t('Untitled')}>
        <h3 className="break-words">{open.title || t('Untitled')}</h3>
        {flag && <DirectiveWarning text={open.title + '\n' + open.text}/>}
        <p className="whitespace-pre-wrap break-words max-h-96 overflow-y-auto" tabIndex={0}>{open.text || t('No text')}</p>
        {open.more && <p className="muted">{t('There is more of it where it is from.')}</p>}</section>}
    </div>
  </Modal>
})
