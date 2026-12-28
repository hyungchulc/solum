import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { CalendarDays, ChevronLeft, ChevronRight, FileText, Folder, Link2, Pencil, Plus } from 'lucide-react'
import { api, type MemoryLayer, type MemoryPage, type MemoryPageList } from '../api'
import { useI18n, type MessageKey } from '../i18n'
import { dayKey, errorMessage } from './ui'
import { MemoryMarkdown } from './MemoryMarkdown'

const layerNames = {'xltm':'Lasting','ltm':'Long term','mtm':'Medium term','stm':'Short term','daily':'Daily','wiki':'Wiki'} satisfies Record<MemoryLayer,MessageKey>
const layerOrder: MemoryLayer[] = ['xltm','ltm','mtm','stm','daily','wiki']

/** Korean and other IMEs use Enter and Escape while composing. Those keys must not save, cancel or open anything. */
export const isComposingKey = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229 || (e.nativeEvent as unknown as {keyCode?:number}).keyCode === 229

interface Props {
  /** Changes when the active memory or its revision changes, so the list reloads. */
  version: string
  /** A page that something outside, such as a search hit, asked to open. */
  requested?: { path: string; n: number }
  onChanged: () => Promise<void>
}

type Mode = 'read' | 'edit'

export function MemoryPages({ version, requested, onChanged }: Props) {
  const { t, locale } = useI18n()
  const [list, setList] = useState<MemoryPageList>()
  const [listError, setListError] = useState('')
  const [path, setPath] = useState<string>()
  const [page, setPage] = useState<MemoryPage>()
  const [pageError, setPageError] = useState('')
  const [missing, setMissing] = useState<string>()
  const [mode, setMode] = useState<Mode>('read')
  const [draft, setDraft] = useState('')
  const [preview, setPreview] = useState(false)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [saveError, setSaveError] = useState('')
  const [history, setHistory] = useState<string[]>([])
  const [filter, setFilter] = useState('')
  const today = dayKey(new Date())
  const loadCount = useRef(0)

  const loadList = useCallback(async () => {
    try {
      setList(await api.memoryPages())
      setListError('')
    } catch (e) { setListError(errorMessage(e)) }
  }, [])

  useEffect(() => { setPath(undefined); setPage(undefined); setMode('read'); setHistory([]); void loadList() }, [version, loadList])

  const loadPage = useCallback(async (target: string) => {
    const n = ++loadCount.current
    try {
      const next = await api.memoryPage(target)
      if (n !== loadCount.current) return
      setPage(next); setMissing(undefined); setPageError('')
    } catch (e) {
      if (n !== loadCount.current) return
      setPage(undefined)
      const message = errorMessage(e)
      if (/ENOENT|no such|not found|404/i.test(message)) { setMissing(target); setPageError('') }
      else setPageError(message)
    }
  }, [])

  const open = useCallback((target: string, push = true, keepNotice = false) => {
    setPath(current => {
      if (push && current && current !== target) setHistory(h => [...h, current])
      return target
    })
    setMode('read'); setPreview(false); if (!keepNotice) setNotice(''); setSaveError('')
    void loadPage(target)
  }, [loadPage])

  useEffect(() => { if (requested) open(requested.path) }, [requested, open])

  const back = () => {
    const previous = history.at(-1)
    if (!previous) return
    setHistory(h => h.slice(0, -1))
    open(previous, false)
  }

  const startEdit = (content: string) => { setDraft(content); setMode('edit'); setPreview(false); setNotice(''); setSaveError('') }

  const save = async (target: string, content: string, baseRevision?: string, createOnly = false) => {
    setSaving(true); setSaveError('')
    try {
      const result = await api.saveMemoryPage({ path: target, content, baseRevision, createOnly })
      if (result.saved) {
        setNotice(t(result.unchanged ? 'No changes to save.' : 'Saved {path}.', { path: target }))
        setMode('read')
        await loadList()
        setPath(target)
        await loadPage(target)
      } else {
        setNotice(t('Sent to the approval queue. {path} changes after you approve it.', { path: target }))
        setMode('read')
        await loadList()
        if (path === target) await loadPage(target)
      }
      await onChanged()
      return true
    } catch (e) {
      setSaveError(errorMessage(e))
      return false
    } finally { setSaving(false) }
  }

  const openDay = async (date: string) => {
    setSaveError(''); setNotice('')
    try {
      const result = await api.dailyNote(date)
      if (!result.saved) setNotice(t('Sent to the approval queue. {path} changes after you approve it.', { path: result.path }))
      else if (result.created) setNotice(t('Created the daily note for {date}.', { date }))
      await loadList()
      open(result.path, true, true)
      if (result.created) await onChanged()
    } catch (e) { setSaveError(errorMessage(e)) }
  }

  const createMissing = async () => {
    if (!missing) return
    const name = missing.split('/').pop()!.replace(/\.md$/, '')
    await save(missing, '# ' + name + '\n\n', undefined, true)
  }

  const groups = useMemo(() => {
    const term = filter.trim().normalize('NFC').toLowerCase()
    const pages = (list?.pages ?? []).filter(p => !term || (p.title + ' ' + p.path).normalize('NFC').toLowerCase().includes(term))
    return layerOrder.map(layer => ({ layer, pages: pages.filter(p => p.layer === layer) })).filter(g => g.pages.length)
  }, [list, filter])

  const crumbs = path ? path.replace(/\.md$/, '').split('/') : []
  const readOnly = !!list?.readOnly || !!page?.readOnly
  const dirty = mode === 'edit' && !!page && draft !== page.content
  const dayOfOpen = page?.path.split('/').pop()?.replace(/\.md$/, '')
  const openDayDate = dayOfOpen && /^\d{4}-\d{2}-\d{2}$/.test(dayOfOpen) ? dayOfOpen : undefined
  const shift = (date: string, days: number) => {
    const d = new Date(date + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10)
  }
  const dateLabel = (date: string) => new Date(date + 'T00:00:00').toLocaleDateString(locale === 'ko' ? 'ko-KR' : 'en-US', { month: 'short', day: 'numeric', weekday: 'short' })

  const editorKeys = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isComposingKey(e)) return
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (page && !saving) void save(page.path, draft, page.revision) }
    if (e.key === 'Escape') { e.preventDefault(); setMode('read'); setPreview(false) }
  }

  return <section className="card memory-reader" aria-label={t('Memory pages')}>
    <div className="memory-reader-head">
      <h2>{t('Memory pages')}</h2>
      <div className="memory-reader-tools">
        <button className="btn" onClick={() => void openDay(today)} disabled={saving}><CalendarDays/>{t('Today')}</button>
      </div>
    </div>
    {listError && <p className="memory-error">{listError}</p>}
    <div className="memory-reader-grid">
      <div className="memory-browser" role="group" aria-label={t('Pages by layer')}>
        <input className="field" type="search" aria-label={t('Filter pages')} placeholder={t('Filter pages')} value={filter}
          onChange={e => setFilter(e.target.value)}/>
        {list && !list.listed && <p className="muted">{t('This memory does not list its pages. Open a page from search.')}</p>}
        {list?.listed && !groups.length && <p className="muted">{t('No pages yet.')}</p>}
        {groups.map(({ layer, pages }) => <div key={layer} className="memory-layer">
          <p className="memory-layer-name"><Folder/>{t(layerNames[layer])}<span className="chip">{pages.length}</span></p>
          <ul>{pages.map(p => <li key={p.path}>
            <button type="button" className={'memory-page-item' + (p.path === path ? ' current' : '')} aria-current={p.path === path ? 'page' : undefined}
              title={p.path} onClick={() => open(p.path)}><FileText/><span>{p.title}</span></button>
          </li>)}</ul>
        </div>)}
        <div className="memory-layer memory-daily-list">
          <p className="memory-layer-name"><CalendarDays/>{t('Recent daily notes')}</p>
          {!list?.dailyNotes.length ? <p className="muted">{t('No daily notes yet.')}</p> :
            <ul>{list.dailyNotes.slice(0, 7).map(note => <li key={note.path}>
              <button type="button" className={'memory-page-item' + (note.path === path ? ' current' : '')} onClick={() => open(note.path)}>
                <span className="tabular-nums">{note.date}</span><span className="muted">{dateLabel(note.date)}</span></button>
            </li>)}</ul>}
        </div>
      </div>

      <div className="memory-page">
        {!path ? <div className="memory-empty">
          <FileText/>
          <p>{t('Choose a page on the left, or open a search result, to read it here.')}</p>
        </div> : <>
          <div className="memory-page-bar">
            <button className="btn icon-btn" aria-label={t('Back')} disabled={!history.length} onClick={back}><ChevronLeft/></button>
            <ol className="memory-crumbs" aria-label={t('Breadcrumbs')}>
              {crumbs.map((part, i) => <li key={i}>{i > 0 && <ChevronRight/>}<span>{i === crumbs.length - 1 && page ? page.title : part}</span></li>)}
            </ol>
            {page && <span className="chip">{t(layerNames[page.layer])}</span>}
            {page && mode === 'read' && !readOnly && <button className="btn" onClick={() => startEdit(page.content)}><Pencil/>{t('Edit')}</button>}
            {page && mode === 'edit' && <div className="memory-edit-tools">
              <button className="btn" aria-pressed={preview} onClick={() => setPreview(p => !p)}>{t(preview ? 'Write' : 'Preview')}</button>
              <button className="btn" disabled={saving} onClick={() => { setMode('read'); setPreview(false) }}>{t('Cancel')}</button>
              <button className="btn primary" disabled={saving || !dirty} onClick={() => void save(page.path, draft, page.revision)}>{t(saving ? 'Saving…' : 'Save')}</button>
            </div>}
          </div>
          {openDayDate && <div className="memory-day-nav">
            <button className="btn" onClick={() => void openDay(shift(openDayDate, -1))}><ChevronLeft/>{t('Previous day')}</button>
            <span className="tabular-nums">{openDayDate}</span>
            <button className="btn" onClick={() => void openDay(shift(openDayDate, 1))}>{t('Next day')}<ChevronRight/></button>
          </div>}
          {readOnly && <p className="muted">{t('This memory is read-only in Solum.')}</p>}
          {saveError && <p className="memory-error">{saveError}</p>}
          {notice && <p role="status" className="text-accent">{notice}</p>}
          {pageError && <p className="memory-error">{pageError}</p>}
          {missing && <div className="memory-missing">
            <p>{t('{path} does not exist yet.', { path: missing })}</p>
            {!readOnly && <button className="btn primary" disabled={saving} onClick={() => void createMissing()}><Plus/>{t('Create this page')}</button>}
          </div>}
          {page && mode === 'read' && <article className="memory-page-body">
            <MemoryMarkdown source={page.content} links={page.links} missingLabel={name => t('{name} does not exist yet. Click to create it.', { name })}
              open={(target, exists) => { if (exists || !readOnly) open(target) }}/>
          </article>}
          {page && mode === 'edit' && (preview
            ? <article className="memory-page-body"><MemoryMarkdown source={draft} links={page.links} missingLabel={name => name} open={() => {}}/></article>
            : <textarea className="field memory-editor" aria-label={t('Markdown source of {path}', { path: page.path })} value={draft} spellCheck={false}
                onChange={e => setDraft(e.target.value)} onKeyDown={editorKeys} autoFocus/>)}
        </>}
      </div>

      <aside className="memory-backlinks" aria-label={t('Backlinks')}>
        <h3><Link2/>{t('Backlinks')}{page && <span className="chip">{page.backlinks.length}</span>}</h3>
        {!page ? <p className="muted">{t('Open a page to see what links to it.')}</p> :
          !page.listed ? <p className="muted">{t('This memory does not list its pages, so backlinks are not available.')}</p> :
          !page.backlinks.length ? <p className="muted">{t('No page links here yet.')}</p> :
          <ul>{page.backlinks.map(link => <li key={link.path + ':' + link.line}>
            <button type="button" className="memory-backlink" onClick={() => open(link.path)}>
              <strong>{link.title}</strong>
              <span className="muted">{link.excerpt}</span>
              <span className="memory-backlink-meta">{link.path} · {t('Line {line}', { line: link.line })}</span>
            </button>
          </li>)}</ul>}
      </aside>
    </div>
  </section>
}
