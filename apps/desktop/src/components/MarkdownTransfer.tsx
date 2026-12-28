import { useMemo, useState, type KeyboardEvent } from 'react'
import { Download, FileArchive, FolderOpen, Upload } from 'lucide-react'
import { api, type ConflictChoice, type ImportDestination, type ImportPreview, type ImportResult, type ImportSource, type OneDbRecord } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { errorMessage, Modal, SegmentedControl } from './ui'

type Tab = 'import' | 'export'
type Scope = 'view' | 'all' | 'chosen'

const formats: Record<ImportPreview['format'], MessageKey> = { obsidian: 'Obsidian vault', notion: 'Notion export', markdown: 'Markdown folder', solum: 'Solum Markdown export' }
const actions: Record<ImportPreview['items'][number]['action'], MessageKey> = { create: 'Create', copy: 'Copy under a new name', duplicate: 'Already imported', conflict: 'Conflict, skipped', unchanged: 'Unchanged' }
const reasons: Record<NonNullable<ImportPreview['items'][number]['reason']>, MessageKey> = { 'same-source': 'This file was imported before and has changed since.', 'same-title': 'Something with this name already exists.', 'same-content': 'The same page is already there.' }

function encode(file: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.readAsDataURL(file)
  })
}

function download(base64: string, name: string) {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Import Markdown from Obsidian, Notion or a folder, and export records and memory pages as Markdown. Everything stays on this computer. */
export function MarkdownTransfer({ records, viewIds, refresh, close }: { records: OneDbRecord[]; viewIds: string[]; refresh: () => Promise<unknown>; close: () => void }) {
  const { t } = useI18n()
  const [tab, setTab] = useState<Tab>('import')
  const [source, setSource] = useState<ImportSource>()
  const [sourceName, setSourceName] = useState('')
  const [pathText, setPathText] = useState('')
  const [destination, setDestination] = useState<ImportDestination>('records')
  const [conflicts, setConflicts] = useState<ConflictChoice>('skip')
  const [preview, setPreview] = useState<ImportPreview>()
  const [result, setResult] = useState<ImportResult>()
  const [scope, setScope] = useState<Scope>('view')
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [memory, setMemory] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  const sorted = useMemo(() => [...records].sort((a, b) => a.title.localeCompare(b.title)), [records])

  async function run(action: () => Promise<void>) {
    if (busy) return
    setBusy(true); setError(''); setDone('')
    try { await action() } catch (e) { setError(errorMessage(e)) } finally { setBusy(false) }
  }

  const options = { destination, conflicts }
  const showPreview = (next: ImportSource) => run(async () => {
    setResult(undefined)
    setPreview((await api.previewMarkdownImport(next, options)).preview)
  })

  async function pick(list: FileList | null) {
    const files = Array.from(list ?? [])
    if (!files.length) return
    const chosenFiles = await Promise.all(files.map(async file => ({
      path: (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name,
      contentBase64: await encode(file),
    })))
    const next = { files: chosenFiles }
    setSource(next)
    setSourceName(files.length === 1 && /\.zip$/i.test(files[0]!.name) ? files[0]!.name : t('{count} files', { count: files.length }))
    setPathText('')
    await showPreview(next)
  }

  function usePath() {
    const value = pathText.trim()
    if (!value) return
    const next = { path: value }
    setSource(next)
    setSourceName(value)
    void showPreview(next)
  }

  const pathKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); usePath() }
  }

  const repreview = (next: Partial<typeof options>) => {
    const merged = { ...options, ...next }
    if (next.destination) setDestination(next.destination)
    if (next.conflicts) setConflicts(next.conflicts)
    if (source) void run(async () => { setResult(undefined); setPreview((await api.previewMarkdownImport(source, merged)).preview) })
  }

  const doImport = () => source && run(async () => {
    const { result } = await api.importMarkdown(source, options)
    setResult(result)
    setPreview(undefined)
    await refresh()
  })

  const exportIds = scope === 'all' ? undefined : scope === 'view' ? viewIds : [...chosen]
  const exportRecords = scope !== 'chosen' || chosen.size > 0
  const doExport = () => run(async () => {
    const out = await api.exportMarkdown({ ...(exportIds && { ids: exportIds }), records: exportRecords, memory })
    download(out.zipBase64, 'solum-markdown-' + new Date().toISOString().slice(0, 10) + '.zip')
    setDone(t('Exported {records} records and {pages} memory pages.', { records: out.records, pages: out.pages }))
  })

  const willWrite = preview ? preview.counts.create + preview.counts.copy : 0

  return <Modal title={t('Import and export Markdown')} close={close} busy={busy}>
    <div className="space-y-4">
      <SegmentedControl label={t('Import or export')} value={tab} onChange={setTab} options={[
        { value: 'import', label: <><Upload />{t('Import')}</> },
        { value: 'export', label: <><Download />{t('Export')}</> },
      ]}/>

      {tab === 'import' && <>
        <p className="muted">{t('Bring in an Obsidian vault, a Notion Markdown export, or a folder of Markdown notes. Nothing is written until you have seen the preview, and nothing already here is overwritten.')}</p>
        <div className="flex flex-wrap gap-2 items-center">
          <label className="btn"><FolderOpen />{t('Choose folder')}<input className="sr-only" type="file" multiple aria-label={t('Choose a folder to import')} disabled={busy}
            {...({ webkitdirectory: '', directory: '' } as Record<string, string>)} onChange={e => { void pick(e.target.files); e.target.value = '' }}/></label>
          <label className="btn"><FileArchive />{t('Choose zip or files')}<input className="sr-only" type="file" multiple aria-label={t('Choose a zip or Markdown files to import')} disabled={busy}
            accept=".zip,.md,.csv,application/zip" onChange={e => { void pick(e.target.files); e.target.value = '' }}/></label>
          {sourceName && <span className="muted break-all">{sourceName}</span>}
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          <input className="field flex-1 min-w-48" aria-label={t('Folder or zip path on this computer')} placeholder={t('Or type a folder or .zip path on this computer')} value={pathText}
            onChange={e => setPathText(e.target.value)} onKeyDown={pathKey} disabled={busy}/>
          <button className="btn" disabled={busy || !pathText.trim()} onClick={usePath}>{t('Preview path')}</button>
        </div>
        <div className="flex flex-wrap gap-4 items-center">
          <label className="flex gap-2 items-center">{t('Import into')}
            <select className="field !w-auto" value={destination} disabled={busy} onChange={e => repreview({ destination: e.target.value as ImportDestination })}>
              <option value="records">{t('One DB notes')}</option>
              <option value="memory">{t('Pages in the active memory')}</option>
            </select>
          </label>
          <label className="flex gap-2 items-center">{t('When a name is taken')}
            <select className="field !w-auto" value={conflicts} disabled={busy} onChange={e => repreview({ conflicts: e.target.value as ConflictChoice })}>
              <option value="skip">{t('Skip it')}</option>
              <option value="copy">{t('Copy under a new name')}</option>
            </select>
          </label>
        </div>

        {preview && <section className="space-y-3" aria-label={t('Import preview')}>
          <p>{t('{format}. Goes to {where}.', { format: t(formats[preview.format]), where: preview.where === 'One DB' ? t('One DB notes') : preview.where })}</p>
          <div className="flex flex-wrap gap-2">
            <span className="chip">{t('To create: {count}', { count: preview.counts.create })}</span>
            <span className="chip">{t('Copies: {count}', { count: preview.counts.copy })}</span>
            <span className="chip">{t('Already imported: {count}', { count: preview.counts.duplicate })}</span>
            <span className="chip">{t('Conflicts skipped: {count}', { count: preview.counts.conflict })}</span>
          </div>
          {preview.destination === 'memory' && !preview.memoryReadOnly && <p className="muted">{t('Memory pages are added as proposals. Nothing changes in memory until you approve them.')}</p>}
          {preview.memoryReadOnly && <p role="alert">{t('This memory is read-only in Solum, so nothing can be imported into it.')}</p>}
          {preview.refused.length > 0 && <p role="alert">{t('Left out because the path leaves the folder or is a link: {names}', { names: preview.refused.map(r => r.path).join(', ') })}</p>}
          <ul className="max-h-56 overflow-y-auto rounded-lg bg-subtle divide-y divide-[var(--separator)]" aria-label={t('Import preview')}>
            {preview.items.map(item => <li key={item.source} className="p-3 space-y-1">
              <div className="flex flex-wrap gap-2 items-baseline justify-between">
                <span className="font-medium break-words">{item.title}{item.target !== item.title && <span className="muted"> → {item.target}</span>}</span>
                <span className="chip">{t(actions[item.action])}</span>
              </div>
              <div className="muted break-all">{item.source}{item.tags.length > 0 && ' · ' + item.tags.map(tag => '#' + tag).join(' ')}{item.links > 0 && ' · ' + t('Links: {count}', { count: item.links })}</div>
              {item.reason && item.action !== 'duplicate' && <div className="muted">{t(reasons[item.reason])}</div>}
            </li>)}
            {!preview.items.length && <li className="muted p-3">{t('No Markdown notes were found.')}</li>}
          </ul>
          <div className="flex justify-end"><button className="btn primary" disabled={busy || !willWrite || !!preview.memoryReadOnly} onClick={doImport}>
            {t(preview.destination === 'memory' ? 'Propose {count} pages' : 'Import {count} notes', { count: willWrite })}</button></div>
        </section>}

        {result && <p role="status">{result.destination === 'memory'
          ? t('Proposed {count} memory pages. Approve them in Memory.', { count: result.proposed })
          : t('Imported {count} notes into One DB.', { count: result.created })}</p>}
      </>}

      {tab === 'export' && <>
        <p className="muted">{t('Save records as Markdown files with frontmatter, with their attachments beside them, in a zip. Importing it again brings back the same titles, text, tags and links.')}</p>
        <fieldset className="space-y-2">
          <legend className="font-medium mb-1">{t('Records to export')}</legend>
          {([['view', t('The current view ({count})', { count: viewIds.length })], ['all', t('All records ({count})', { count: records.length })], ['chosen', t('Chosen records')]] as [Scope, string][]).map(([value, label]) =>
            <label key={value} className="flex gap-2 items-center"><input type="radio" name="export-scope" checked={scope === value} onChange={() => setScope(value)}/>{label}</label>)}
        </fieldset>
        {scope === 'chosen' && <div className="max-h-56 overflow-y-auto rounded-lg bg-subtle p-2 space-y-1" role="group" aria-label={t('Chosen records')}>
          {sorted.map(record => <label key={record.id} className="flex gap-2 items-center"><input type="checkbox" checked={chosen.has(record.id)}
            onChange={() => setChosen(prev => { const next = new Set(prev); if (next.has(record.id)) next.delete(record.id); else next.add(record.id); return next })}/>
            <span className="break-words">{record.title}</span></label>)}
        </div>}
        <label className="flex gap-2 items-center"><input type="checkbox" checked={memory} onChange={() => setMemory(!memory)}/>{t('Also export the pages of the active memory')}</label>
        <div className="flex justify-end"><button className="btn primary" disabled={busy || (!memory && !exportRecords) || (!memory && exportIds?.length === 0)} onClick={doExport}><Download />{t('Download zip')}</button></div>
        {done && <p role="status">{done}</p>}
      </>}

      {error && <p role="alert">{error}</p>}
    </div>
  </Modal>
}
