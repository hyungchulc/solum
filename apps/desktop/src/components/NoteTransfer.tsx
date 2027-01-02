import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, FileArchive, FolderOpen, MessageSquare, Upload } from 'lucide-react'
import { type Api, type ExportedNotes, type ImportOptions, type ImportPreview, type ImportResult, type NotesToImport, type NotionReadingState, type OneDbRecord } from '../api'
import { isImeEvent } from '../commandPalette'
import { formatNumber, useI18n, type MessageKey } from '../i18n'
import { errorText, inLocale } from '../i18n/said'
import { useApi } from '../workspace'
import { usesManagedDaemon } from '../daemonConnection'
import { MAX_HELD_BYTES, saveFile } from '../desktopFiles'
import { formatBytes } from './StoragePanel'
import { dialogPart } from './Part'
import { ChatImport } from './ChatImport'
import { errorMessage, Modal, SegmentedControl } from './ui'
import { encode } from './uploads'
import { fields as recordFields } from './RecordHistory'

type Tab = 'import' | 'export'
type Work = 'preview' | 'import' | 'export' | 'stop'
type Scope = 'shown' | 'all' | 'chosen' | 'none'
type Note = ImportPreview['notes'][number]

const formats: Record<ImportPreview['format'], MessageKey> = { obsidian: 'An Obsidian vault', notion: 'An export of Notion', markdown: 'A folder with Markdown notes', solum: 'An export of Solum' }
const actions: Record<Note['action'], MessageKey> = { create: 'New', update: 'Brought up to date', copy: 'Under another name', duplicate: 'Here already', conflict: 'Skipped' }
const totals: Record<Note['action'], MessageKey> = { create: 'New: {count}', update: 'Brought up to date: {count}', copy: 'Under another name: {count}', duplicate: 'Here already: {count}', conflict: 'Skipped: {count}' }
const reasons: Record<Exclude<Note['because'], 'edited' | undefined>, MessageKey> = {
  trash: 'You have deleted it in Solum. It is in the trash.', unread: 'Notion did not give all of it this time, so Solum leaves it as it is.',
  source: 'It was imported before, and has changed since.', title: 'There is a record with this title.', page: 'There is another page at this place.', record: 'The record that it was exported from is still here.',
}
const leftOut: Record<ImportPreview['leftOut'][number]['reason'], MessageKey> = { outside: 'It leads out of the folder.', name: 'Not every system takes its name.', link: 'It is a link to somewhere else.', encoding: 'Its text is not in UTF-8.',
  unused: 'No page uses it.', twice: 'The same page is in the export twice. The other one is taken.' }
const fields: Record<NonNullable<Note['fields']>[number], MessageKey> = { ...recordFields, partOf: 'Part of', files: 'Files' }
type Difference = Note['differences'][number]['what'] | 'missing' | 'unclear'
/** What is in Solum, but not as it was. */
const otherwise = {
  status: 'A status that Solum has no name for stays as a property.', guessed: 'Markdown and CSV do not say what kind a column is, so Solum tells it from the values. An HTML export says it.',
  computed: 'Formulas and rollups come as the values that they had.', people: 'People come as names.', columns: 'Columns of a page come one below the other.', toggle: 'Toggles come as lists, and open.',
  sources: 'A database with several sources comes as one database for each of them, with its number of rows.',
  callout: 'Callouts come as quotes.', bookmark: 'Previews of websites come as links.', equation: 'Equations come as text in TeX.',
} satisfies Partial<Record<Difference, MessageKey>>
const lost = {
  view: 'Views, filters and sorting of a database are not in an export.', relation: 'Relations to pages that are not in the export come only as names.', link: 'Links to pages that are not in the export stay as they are.',
  missing: 'Files that are linked and not in the export.', unclear: 'Files with a name that several have. None is taken.', place: 'Pages that could be below several pages come without one above them.', color: 'Colors and underlines.', unsupported: 'What Notion does not give to other apps.',
  comments: 'Notion did not give all comments of these pages. Those that came before stay.',
} satisfies Partial<Record<Difference, MessageKey>>
/** The same without an export. */
const lostDirectly: Record<keyof typeof lost, MessageKey> = { ...lost,
  view: 'Notion did not give all views of these databases.', relation: 'Relations to pages that the connection cannot see come only as addresses.',
  link: 'Links to pages that the connection cannot see stay as they are.', missing: 'Files that Notion did not give, or that are too large.',
}
/** What was asked for, and what the connection may read. An export has comments only when it was made with them. */
const saidOf: Record<NonNullable<ImportPreview['comments']>['how'], MessageKey> = {
  pages: 'Open comments on whole pages: {count}. They are at the end of their page. Those beside a text were not read.', all: 'Open comments: {count}. They are at the end of their page.',
  refused: 'The connection may not read comments, so none came. Allow it to read comments in its settings in Notion, and read again.',
}
type View = ImportPreview['views'][number]
const modes: Record<NonNullable<View['mode']>, MessageKey> = { Table: 'Table', Board: 'Board', Gallery: 'Gallery', Calendar: 'Calendar' }
const kinds: Record<string, MessageKey> = { timeline: 'In Notion it is a timeline.', list: 'In Notion it is a list.', chart: 'It is a chart. Solum has no such view.', form: 'It is a form. Solum has no such view.', map: 'It is a map. Solum has no such view.', dashboard: 'It is a dashboard. Its parts are not views of their own.' }
const parts: Record<View['lost'][number]['what'], MessageKey> = {
  filter: 'Without its filter by: {names}', sort: 'Not sorted by: {names}', group: 'Not grouped by: {names}', date: 'As a table, because a calendar of Solum does not go by: {names}', hidden: 'These columns are not hidden: {names}',
}
const viewStates: Record<View['action'], MessageKey> = { create: 'New', update: 'Brought up to date', duplicate: 'Here already', edited: 'You have changed it in Solum, so it stays.', deleted: 'You have deleted it in Solum.', none: 'Does not come' }
const attachments: Record<ExportedNotes['leftOut'][number]['reason'], MessageKey> = { missing: 'The file is missing.', folder: 'It is a folder. Its files are there one by one.' }

const EVERY = 1000
/** As one request they become a third larger, and solumd takes 100 MB. */
const MOST_BYTES = 70_000_000
const MOST_SHOWN = 200

const pathOf = (file: File) => file.webkitRelativePath || file.name
/** Without what apps keep for themselves. One file of Obsidian stays, because it tells what the folder is. */
function useful(files: File[]) {
  const settings = files.find(file => pathOf(file).includes('/.obsidian/'))
  return files.filter(file => file === settings || !pathOf(file).split('/').some(part => part.startsWith('.') || part === 'node_modules' || part === '__MACOSX'))
}

const zipOf=(base64:string)=>new Blob([Uint8Array.from(atob(base64),char=>char.charCodeAt(0))],{type:'application/zip'})

/** Notes of other apps come in, and records and memory pages go out, all on this computer. */
export const NoteTransfer = dialogPart(function NoteTransfer({ workspace, incognito = false, captures, records, shown, refresh, close }: { workspace: string; /** All of Solum is incognito. */ incognito?: boolean; captures: number; records: OneDbRecord[]; shown: OneDbRecord[]; refresh: () => Promise<unknown>; close: () => void }) {
  const { t } = useI18n()
  const [tab, setTab] = useState<Tab>('import')
  const [busy, setBusy] = useState<Work>()
  const [error, setError] = useState(''), [chats, setChats] = useState(false)
  async function run(what: Work, action: () => Promise<unknown>) {
    setBusy(what); setError('')
    try { await action() } catch (e) { setError(errorMessage(e)) } finally { setBusy(undefined) }
  }
  const props = { workspace, busy, run }
  return <Modal title={t('Import and export notes')} close={close} busy={busy === 'import' || busy === 'export'}>
    <div className="space-y-4">
      <SegmentedControl label={t('Import or export')} value={tab} disabled={!!busy} onChange={next => { setTab(next); setError('') }} options={[
        { value: 'import', label: <><Upload />{t('Import')}</> }, { value: 'export', label: <><Download />{t('Export')}</> },
      ]}/>
      {error && <p role="alert">{error}</p>}
      {/* Both stay, so that a look at the other one loses nothing. */}
      <div hidden={tab !== 'import'} className="space-y-4"><Import {...props} refresh={refresh}/>
        <p className="flex flex-wrap items-center gap-2 muted border-t pt-4">{t('Chats from ChatGPT or Claude are not notes. They come in as chats.')}
          <button type="button" className="btn" disabled={!!busy || incognito} title={incognito ? t('Not while Solum is incognito.') : undefined} onClick={() => setChats(true)}><MessageSquare />{t('Import chats')}</button></p></div>
      <div hidden={tab !== 'export'} className="space-y-4"><Export {...props} captures={captures} records={records} shown={shown}/></div>
    </div>
    {chats && <ChatImport workspace={workspace} done={() => {}} close={() => setChats(false)}/>}
  </Modal>
})

interface Shared { workspace: string; busy?: string; run: (what: Work, action: () => Promise<unknown>) => Promise<void> }

function Import({ workspace, busy, run, refresh }: Shared & { refresh: () => Promise<unknown> }) {
  const { t, locale } = useI18n()
  const api = useApi()
  const count = (value: number) => ({ count: formatNumber(locale, value) })
  const [path, setPath] = useState('')
  const [options, setOptions] = useState<ImportOptions>({ destination: 'records', conflicts: 'skip' })
  const [asked, setAsked] = useState<NotesToImport & { name: string }>()
  const [preview, setPreview] = useState<ImportPreview>()
  const [result, setResult] = useState<ImportResult>()
  const [token, setToken] = useState(''), [everyComment, setEveryComment] = useState(false)
  const [views, setViews] = useState<ReadonlySet<string>>(new Set())
  const [reading, setReading] = useState<NotionReadingState | null>(null)
  const shown = useRef('')
  const running = !!reading?.running, waiting = !!busy || running

  // solumd reads, so it goes on when this is closed, and is here again when it is opened.
  useEffect(() => {
    let live = true
    let wait: ReturnType<typeof setTimeout> | undefined
    const ask = () => void api.notionReading().then(next => {
      if (!live) return
      setReading(next?.ready ? null : next)
      if (next?.running) wait = setTimeout(ask, EVERY)
      else if (next?.ready && shown.current !== next.id) {
        shown.current = next.id
        void run('preview', () => look({ workspace, source: { notion: next.id }, options, name: 'Notion' }))
      }
    }, () => { if (live && running) wait = setTimeout(ask, EVERY * 5) })
    ask()
    return () => { live = false; clearTimeout(wait) }
    // One round for each reading: it ends by itself, and `running` begins the next.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, running])
  const read = () => void run('preview', async () => {
    // It is not kept any longer than the request, also when that fails.
    const typed = token.trim()
    setToken(''); setAsked(undefined); setPreview(undefined); setResult(undefined)
    setReading(await api.readNotion(workspace, typed, everyComment))
  })

  async function look(next: NotesToImport & { name: string }) {
    const before = asked?.source.notion
    if (before && before !== next.source.notion) void api.stopNotion(before).catch(() => {})
    const full = { ...next, options: { ...next.options, language: locale } }
    setAsked(full); setPreview(undefined); setResult(undefined)
    const seen = (await api.previewNotes(full)).preview
    setViews(new Set(seen.views.flatMap(view => view.ticked ? [view.identity] : [])))
    setPreview(seen)
  }
  const pick = (list: FileList | null) => {
    const files = useful([...list ?? []])
    if (files.length) void run('preview', async () => {
      if (files.reduce((sum, file) => sum + file.size, 0) > MOST_BYTES) throw new Error(t('These files are too large to choose here. Give the path of the folder instead.'))
      const chosen = []
      for (const file of files) chosen.push({ path: pathOf(file), contentBase64: await encode(file) })
      await look({ workspace, source: { files: chosen }, options, name: chosen.length === 1 ? files[0].name : pathOf(files[0]).split('/')[0] })
    })
  }
  const change = (part: Partial<ImportOptions>) => {
    const next = { ...options, ...part }
    setOptions(next)
    if (asked && !result) void run('preview', () => look({ ...asked, options: next }))
  }
  const bring = () => void run('import', async () => {
    try {
      setResult((await api.importNotes(asked!, preview!.receipt, [...views])).result)
      setPreview(undefined)
    } catch (e) {
      // Something changed. The user decides again by what it is now.
      if ((e as { status?: number }).status === 409) await look(asked!).catch(() => {})
      throw e
    }
    await refresh()
  })
  const typed = path.trim(), writes = preview ? preview.counts.create + preview.counts.copy + preview.counts.update + views.size : 0

  return <>
    <p className="muted">{t('Bring in an Obsidian vault, an export of Notion (HTML, or Markdown and CSV) or a folder with Markdown notes. You see first what would happen. A later import brings only what is new or has changed there, and what you have changed in Solum stays.')}</p>
    <div className="flex flex-wrap gap-2">
      <label className={'btn ' + (waiting ? 'upload-disabled' : '')}><FolderOpen />{t('Choose a folder…')}<input className="sr-only" type="file" multiple disabled={waiting} aria-label={t('Choose a folder…')}
        {...{ webkitdirectory: '' }} onChange={e => { pick(e.target.files); e.target.value = '' }}/></label>
      <label className={'btn ' + (waiting ? 'upload-disabled' : '')}><FileArchive />{t('Choose a zip or notes…')}<input className="sr-only" type="file" multiple disabled={waiting} aria-label={t('Choose a zip or notes…')}
        accept=".zip,.md,.markdown,.csv,.html" onChange={e => { pick(e.target.files); e.target.value = '' }}/></label>
    </div>
    <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); if (typed && !waiting) void run('preview', () => look({ workspace, source: { path: typed }, options, name: typed })) }}>
      <input className="field flex-1 min-w-48" aria-label={t('Folder or zip file on this computer')} placeholder={t('Or the whole path of a folder or zip file')} value={path} disabled={waiting}
        onChange={e => setPath(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && isImeEvent(e.nativeEvent)) e.preventDefault() }}/>
      <button className="btn" disabled={waiting || !typed}>{t('Show what would happen')}</button>
    </form>
    <details><summary>{t('Or read a workspace from Notion directly')}</summary>
      <form className="space-y-2 pt-1" onSubmit={e => { e.preventDefault(); if (token.trim() && !waiting) read() }}>
        <p className="muted">{t('In Notion, make an internal connection at notion.so/my-integrations that can only read content and, if you want them, comments. Add it to your pages in their menu under Connections. The pages below them come along. Solum sends the token only to Notion and forgets it when the reading ends.')}</p>
        <div className="flex flex-wrap gap-2">
          <input className="field flex-1 min-w-48" type="password" autoComplete="off" spellCheck={false} aria-label={t('Token of the connection')} value={token} disabled={waiting} onChange={e => setToken(e.target.value)}/>
          <button className="btn" disabled={waiting || !token.trim()}>{t('Read from Notion')}</button>
        </div>
        <label className="flex gap-2 items-center"><input type="checkbox" checked={everyComment} disabled={waiting} onChange={e => setEveryComment(e.target.checked)}/>{t('Also comments beside a text. This takes many times as long, because Notion gives them paragraph by paragraph.')}</label>
      </form></details>
    {reading && (running ? <div className="flex gap-3 items-center">
      <p role="status" className="muted flex-1">{t('Reading from Notion: {read} of {known} pages, {files} files', { read: formatNumber(locale, reading.read), known: formatNumber(locale, reading.known), files: formatNumber(locale, reading.files) })}</p>
      <button type="button" className="btn" disabled={!!busy} onClick={() => void run('stop', async () => setReading(await api.stopNotion(reading.id)))}>{t('Stop')}</button>
    </div> : reading.error !== undefined ? <p role="alert">{errorText(reading.error, reading.errorText, locale)}</p> : reading.stopped && <p role="status" className="muted">{t('The reading was stopped. Nothing was imported.')}</p>)}
    <div className="flex flex-wrap gap-4">
      <label className="space-y-1">{t('Where they go')}
        <select className="field" value={options.destination} disabled={waiting} onChange={e => change({ destination: e.target.value as ImportOptions['destination'] })}>
          <option value="records">{t('Records in One DB')}</option><option value="memory">{t('Pages in the memory in use')}</option></select></label>
      <label className="space-y-1">{t('When the same name is here, or both sides have changed it')}
        <select className="field" value={options.conflicts} disabled={waiting} onChange={e => change({ conflicts: e.target.value as ImportOptions['conflicts'] })}>
          <option value="skip">{t('Skip the note')}</option><option value="copy">{t('Import it under another name')}</option></select></label>
    </div>
    {busy === 'preview' && <p role="status" className="muted">{t('Reading the notes…')}</p>}

    {asked && preview && <section className="space-y-3" aria-label={t('What would happen')}>
      <p className="break-words"><span className="font-medium">{asked.name}</span> <span className="muted">{!asked.source.notion && t(formats[preview.format])}</span></p>
      <p className="flex flex-wrap gap-2">{(Object.keys(totals) as Note['action'][]).map(action => <span key={action} className="chip">{t(totals[action], count(preview.counts[action]))}</span>)}</p>
      {preview.readOnly && <p role="alert">{t('This memory is read-only in Solum.')}</p>}
      {!!preview.others && <p>{t(preview.destination === 'records' ? 'This export also has memory pages: {count}. Import them into the memory in use.' : 'This export also has records: {count}. Import them into One DB.', count(preview.others))}</p>}
      {preview.format === 'notion' && <Differences preview={preview} direct={!!asked.source.notion} run={run} busy={waiting}/>}
      {!!preview.views.length && <Views views={preview.views} chosen={views} choose={setViews} busy={waiting}/>}
      {!!preview.leftOut.length && <details><summary>{t('Left out: {count}', count(preview.leftOut.length))}</summary>
        <ul className="muted max-h-40 overflow-y-auto wrap-anywhere">{preview.leftOut.slice(0, MOST_SHOWN).map(file => <li key={file.path}>{file.path}: {t(leftOut[file.reason])}</li>)}</ul></details>}
      {preview.notes.length ? <ul className="space-y-2 max-h-72 overflow-y-auto" aria-label={t('What would happen')}>{preview.notes.slice(0, MOST_SHOWN).map(note => <Planned key={note.source} note={note} memory={preview.destination === 'memory'}/>)}</ul> : <p>{t('No notes were found.')}</p>}
      {preview.notes.length > MOST_SHOWN && <p className="muted">{t('The first {count} are shown.', count(MOST_SHOWN))}</p>}
      <div className="actions"><button className="btn primary" disabled={waiting || !writes || preview.readOnly} onClick={bring}>{t('Import {count}', count(writes))}</button></div>
    </section>}

    {result && <div role="status" className="space-y-2">
      <p>{[(!!result.created || !(result.proposed || result.updated || result.views)) && t('Imported: {count}.', count(result.created)), !!result.updated && t('Brought up to date: {count}.', count(result.updated)), !!result.views && t('Views: {count}.', count(result.views)), !!result.proposed && t('Waiting for you in Memory: {count}.', count(result.proposed))].filter(Boolean).join(' ')}</p>
      {!!result.failed.length && <details open><summary>{t('Not imported: {count}', count(result.failed.length))}</summary>
        <ul className="max-h-40 overflow-y-auto wrap-anywhere">{result.failed.slice(0, MOST_SHOWN).map(({ source, reason }) => <li key={source}>{source}: {typeof reason === 'string' ? reason : inLocale(reason, locale)}</li>)}</ul></details>}
    </div>}
  </>
}

type T = ReturnType<typeof useI18n>['t']
const viewFacts = ({ kind, lost }: View, t: T) => [
  Object.hasOwn(kinds, kind) && t(kinds[kind]),
  ...(Object.keys(parts) as (keyof typeof parts)[]).map(what => { const names = lost.flatMap(part => part.what === what ? [part.name] : []); return !!names.length && t(parts[what], { names: names.join(', ') }) + '.' }),
].filter((fact): fact is string => !!fact)

/** The views of the databases, each with what it does not have here. Those that Solum only suggests are not ticked. */
function Views({ views, chosen, choose, busy }: { views: View[]; chosen: ReadonlySet<string>; choose: (next: ReadonlySet<string>) => void; busy: boolean }) {
  const { t, locale } = useI18n()
  const tick = (id: string, on: boolean) => { const next = new Set(chosen); if (on) next.add(id); else next.delete(id); choose(next) }
  return <details open={views.some(view => view.ticked)}><summary>{t('Views of databases: {count}', { count: formatNumber(locale, views.length) })}</summary>
    <div className="space-y-2 max-h-72 overflow-y-auto pt-1">
      {views.some(({ suggested }) => suggested) && <p className="muted">{t('Solum can make views by the columns of a database of which Notion has said no view. They come only when you tick them.')}</p>}
      <ul className="space-y-1">{views.map(view => <li key={view.identity}>
        <label className="flex gap-2 items-baseline"><input type="checkbox" checked={chosen.has(view.identity)} disabled={busy || !['create', 'update', 'deleted'].includes(view.action)} onChange={e => tick(view.identity, e.target.checked)}/>
          <span className="min-w-0 break-words">{view.name} <span className="muted">{[view.mode && t(modes[view.mode]), t(viewStates[view.action])].filter(Boolean).join(' · ')}</span></span></label>
        {!!viewFacts(view, t).length && <p className="muted break-words pl-6">{viewFacts(view, t).join(' ')}</p>}</li>)}</ul>
    </div></details>
}

/** What is not in Solum as it was in Notion, by kind and then by page. The list on the screen can be cut, and the saved one is whole. */
function Differences({ preview, direct, run, busy }: { preview: ImportPreview; direct: boolean; run:Shared["run"]; busy:boolean }) {
  const api=useApi()
  const { t, locale } = useI18n()
  const count = (value: number) => ({ count: formatNumber(locale, value) })
  const found = useMemo(() => {
    const all = new Map<Difference, { title: string; names: string[] }[]>()
    const add = (what: Difference, title: string, names: string[]) => all.set(what, [...(all.get(what) ?? []), { title, names }])
    for (const { title, missing, unclear, differences, action } of preview.notes) {
      if (action === 'duplicate') continue
      for (const { what, names } of differences) add(what, title, names)
      if (missing.length) add('missing', title, missing)
      if (unclear.length) add('unclear', title, unclear)
    }
    return all
  }, [preview])
  const { comments } = preview, notes = [comments ? t(saidOf[comments.how], count(comments.count)) : t('Comments are only in an HTML export that was made with them.'), t('Notion\'s history of who changed a page and when does not come along.')]
  const viewLine = (view: View) => [view.name + ': ' + t(viewStates[view.action]), ...viewFacts(view, t)].join(' ')
  const line = ({ title, names }: { title: string; names: string[] }) => names.length ? `${title}: ${names.join(', ')}` : title
  const kindsOf = (texts: Partial<Record<Difference, MessageKey>>) => (Object.entries(texts) as [Difference, MessageKey][]).flatMap(([what, text]) => found.has(what) ? [[text, found.get(what)!] as const] : [])
  const groups = [['Comes over in another way: {count}', kindsOf(otherwise)], ['Does not come over: {count}', kindsOf(direct ? lostDirectly : lost)]] as const
  const total = (kinds: ReturnType<typeof kindsOf>) => count(kinds.reduce((sum, [, items]) => sum + items.length, 0))
  const saveAll = (trusted:boolean) => void run('export',async()=>{const content=[
    ...groups.flatMap(([heading, kinds]) => kinds.length ? [t(heading, total(kinds)), ...kinds.flatMap(([text, items]) => ['', t(text), ...items.map(item => '- ' + line(item))]), ''] : []),
    ...(preview.leftOut.length ? [t('Left out: {count}', count(preview.leftOut.length)), ...preview.leftOut.map(file => `- ${file.path}: ${t(leftOut[file.reason])}`), ''] : []),
    ...preview.views.map(view => `- ${viewLine(view)}`), ...(preview.views.length ? [''] : []), ...notes, '',
  ].join('\n'); await saveFile(api,`solum-notion-${new Date().toLocaleDateString('sv')}.txt`,new Blob([content],{type:'text/plain;charset=utf-8'}),trusted)})
  return <div className="space-y-2">
    {groups.map(([heading, kinds]) => !!kinds.length && <details key={heading}><summary>{t(heading, total(kinds))}</summary>
      <div className="space-y-2 max-h-72 overflow-y-auto pt-1">{kinds.map(([text, items]) => <div key={text}><p>{t(text)}</p>
        <ul className="muted break-words">{items.slice(0, MOST_SHOWN).map((item, i) => <li key={i}>{line(item)}</li>)}</ul>
        {items.length > MOST_SHOWN && <p className="muted">{t('The first {count} are shown.', count(MOST_SHOWN))}</p>}</div>)}</div></details>)}
    <p className="muted">{notes.join(' ')}</p>
    <button type="button" className="btn" disabled={busy} onClick={event=>saveAll(event.nativeEvent.isTrusted)}><Download />{t('Save the whole list')}</button>
  </div>
}

export function Planned({ note, memory }: { note: Note; memory: boolean }) {
  const { t, locale } = useI18n()
  const count = (value: number) => ({ count: formatNumber(locale, value) })
  const named = { fields: (note.fields ?? []).map(field => t(fields[field])).join(', ') }
  const facts = [
    note.source, note.kind === 'table' && t('A database'), !!note.within.length && t('Part of: {names}', { names: note.within.join(', ') }), note.tags.map(tag => '#' + tag).join(' '), !!note.links && t('Links to other notes: {count}', count(note.links)),
    !!note.files && t(memory ? 'Files are not copied into a memory: {count}' : 'Files: {count}', count(note.files)),
  ].filter(Boolean)
  return <li className="card !p-3 space-y-1">
    <div className="flex flex-wrap gap-2 items-baseline justify-between"><span className="font-medium break-words min-w-0">{note.title}{note.target !== note.title && <span className="muted"> → {note.target}</span>}</span><span className="chip">{t(actions[note.action])}</span></div>
    <p className="muted break-words">{facts.join(' · ')}</p>
    {note.action === 'update' && <p>{t('Has changed there: {fields}', named)}</p>}
    {note.because === 'edited' ? <p>{t('Changed there and in Solum since the last import: {fields}. What is in Solum stays.', named)}</p>
      : note.because && note.action !== 'duplicate' && <p>{t(reasons[note.because])}</p>}
    {!!note.missing.length && <p className="break-words">{t('Files that are not there: {names}', { names: note.missing.join(', ') })}</p>}
    {!!note.unclear.length && <p className="break-words">{t('Several files have this name, so none is taken: {names}', { names: note.unclear.join(', ') })}</p>}
  </li>
}

function Export({ workspace, busy, run, captures, records: all, shown: inView }: Shared & { captures: number; records: OneDbRecord[]; shown: OneDbRecord[] }) {
  const { t, locale } = useI18n()
  const api = useApi()
  const count = (value: number) => ({ count: formatNumber(locale, value) })
  const [scope, setScope] = useState<Scope>('shown')
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [memory, setMemory] = useState(false)
  const [folder, setFolder] = useState(''), managed = usesManagedDaemon()
  const [done, setDone] = useState<Awaited<ReturnType<Api['exportNotes']>>>()
  const [records, shown] = useMemo(() => [all, inView].map(list => list.filter(({ type }) => type !== 'capture')), [all, inView])
  const sorted = useMemo(() => [...records].sort((a, b) => a.title.localeCompare(b.title)), [records])
  const scopes: [Scope, string][] = [['shown', t('What is shown now: {count}', count(shown.length))], ['all', t('All records: {count}', count(records.length))], ['chosen', t('Only chosen ones')], ['none', t('No records')]]
  // One that was deleted since it was chosen is not asked for.
  const wanted = scope === 'none' ? [] : scope === 'all' ? records : scope === 'shown' ? shown : records.filter(({ id }) => chosen.has(id))
  const target = folder.trim()
  const take = (trusted:boolean) => void run('export', async () => {
    setDone(undefined)
    const answer = await api.exportNotes(workspace, { records: !!wanted.length, ...(scope !== 'all' && wanted.length && { ids: wanted.map(({ id }) => id) }), memory, ...(target && { folder: target }) })
    const zip = answer.download ?? (answer.zipBase64 && zipOf(answer.zipBase64))
    if (zip && !await saveFile(api,`solum-notes-${new Date().toLocaleDateString('sv')}.zip`,zip,trusted)) return
    setDone(answer)
  })
  const toggle = (id: string) => setChosen(now => { const next = new Set(now); if (!next.delete(id)) next.add(id); return next })

  return <>
    <p className="muted">{t('Records become Markdown notes with their fields at the top and their files beside them. Solum can import them again as they were.')}</p>
    <fieldset className="space-y-2" disabled={!!busy}><legend className="font-medium mb-1">{t('Records to export')}</legend>
      {scopes.map(([value, label]) => <label key={value} className="flex gap-2 items-center"><input type="radio" name="export-scope" checked={scope === value} onChange={() => setScope(value)}/>{label}</label>)}
      {scope === 'chosen' && <div role="group" aria-label={t('Only chosen ones')} className="card !p-3 max-h-56 overflow-y-auto space-y-1">{sorted.map(({ id, title }) =>
        <label key={id} className="flex gap-2 items-center"><input type="checkbox" checked={chosen.has(id)} onChange={() => toggle(id)}/><span className="break-words min-w-0">{title}</span></label>)}</div>}
      <label className="flex gap-2 items-center"><input type="checkbox" checked={memory} onChange={e => setMemory(e.target.checked)}/>{t('Also the pages of the memory in use')}</label>
    </fieldset>
    {captures > 0 && <p className="muted">{t('Captures stay out: {count}. A backup has them.', count(captures))}</p>}
    <label className="block space-y-1">{t('New folder on this computer')}<input className="field" placeholder={t('Whole path of a new folder, or empty for a zip file')} value={folder} disabled={!!busy} onChange={e => setFolder(e.target.value)}/></label>
    {managed && !target && <p className="muted">{t('A zip file can have up to {size} here. For more, such as with many pictures, give a new folder.', { size: formatBytes(locale, MAX_HELD_BYTES) })}</p>}
    <div className="actions"><button className="btn primary" disabled={!!busy || (!wanted.length && !memory)} onClick={event=>take(event.isTrusted)}><Download />{t(target ? 'Save into the folder' : 'Save a zip file')}</button></div>
    {done && <div role="status" className="space-y-2">
      <p>{t('Exported. Records: {records}. Memory pages: {pages}.', { records: formatNumber(locale, done.records), pages: formatNumber(locale, done.pages) })} {done.folder && <span className="muted break-all">{done.folder}</span>}</p>
      {!!done.leftOut.length && <details open><summary>{t('Attachments that are not in it: {count}', count(done.leftOut.length))}</summary>
        <ul className="muted max-h-40 overflow-y-auto break-words">{done.leftOut.slice(0, MOST_SHOWN).map((file, i) => <li key={i}>{file.record}, {file.name}: {t(attachments[file.reason])}</li>)}</ul></details>}
    </div>}
  </>
}
