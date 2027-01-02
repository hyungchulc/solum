// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import axe from 'axe-core'
import { api, type Bootstrap, type MemoryAdapterStatus, type MemoryPage, type MemoryPageList } from './api'
import { memoryDrafts } from './components/memoryDrafts'
import { MemoryPages } from './components/MemoryPages'
import { MemoryView } from './components/MemoryView'
import { dayKey } from './components/ui'
import { initializeI18n } from './i18n'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { ContextMenuLayer, installContextMenu } from './contextMenu'

const today = dayKey(new Date())
const trip = '03-mtm/여행 계획.md', notes = '04-stm/today.md', christmas = '05-daily/2026-12-20.md'
const link = (raw: string, label: string, path: string | null, suggestedPath = '') => ({ kind: 'wiki' as const, raw, target: label, label, line: 0, path, suggestedPath })
const page = (path: string, title: string, content: string, more: Partial<MemoryPage> = {}): MemoryPage => ({
  instance: 'one', path, title, layer: 'mtm', content, seen: 'hash of ' + content, readOnly: false, listed: true, mayDelete: true, links: [], backlinks: [], backlinkCount: 0, ...more,
})
let stored: Record<string, MemoryPage>
let list: MemoryPageList
const memory = (instance = 'one'): MemoryAdapterStatus => ({ kind: 'memory-forest', rootDir: '/m', fileCount: 3, pendingProposals: 0, currentRevision: 'r1', instance })
const refresh = vi.fn(async () => {})

beforeEach(() => {
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  localStorage.clear(); act(() => initializeI18n().setPreference('en'))
  stored = {
    [trip]: page(trip, '여행 계획', '# 여행 계획\n\n<script>alert(1)<\/script>\n\n**See [[Today notes]]** and [[없는 곳|there]], not `[[Today notes]]`.\n', {
      links: [link('[[Today notes]]', 'Today notes', notes), link('[[없는 곳|there]]', 'there', null, '03-mtm/없는 곳.md')],
      backlinks: [{ path: notes, title: 'Today notes', layer: 'stm', line: 3, excerpt: 'Plan: [[여행 계획]]' }], backlinkCount: 1,
    }),
    [notes]: page(notes, 'Today notes', '# Today notes\r\n\r\nPlan: [[여행 계획]]\r\n', { layer: 'stm', links: [link('[[여행 계획]]', '여행 계획', trip)] }),
    [christmas]: page(christmas, '2026-12-20', '# 2026-12-20\n\nA quiet day.\n', { layer: 'daily' }),
  }
  const changed: Record<string, string> = { [trip]: '2025-12-22T09:00:00Z', [notes]: '2025-12-21T09:00:00Z', [christmas]: '2025-12-20T09:00:00Z' }
  list = {
    instance: 'one', readOnly: false, listed: true, versions: 'kept', dailyFolder: '05-daily',
    pages: Object.values(stored).map(({ path, title, layer }) => ({ path, title, layer, updatedAt: changed[path], first: 'About ' + title + '.' })),
    dailyNotes: [{ date: '2026-12-20', path: christmas, title: '2026-12-20' }],
  }
  refresh.mockClear()
  vi.spyOn(api, 'memoryPages').mockImplementation(async (instance) => ({ ...structuredClone(list), instance }))
  vi.spyOn(api, 'memoryPage').mockImplementation(async (instance, path) => {
    if (!stored[path]) throw Object.assign(new Error('Not found.'), { status: 404 })
    return { ...structuredClone(stored[path]), instance }
  })
  vi.spyOn(api, 'pagesWith').mockResolvedValue([])
  vi.spyOn(api, 'deletedMemoryPages').mockImplementation(async (instance) => ({ instance, pages: [] }))
})
afterEach(() => { cleanup(); memoryDrafts.clear(); vi.restoreAllMocks() })

const saves = () => vi.spyOn(api, 'saveMemoryPage').mockImplementation(async ({ path, content }) => {
  const seen = 'hash of ' + content
  stored[path] = { ...(stored[path] ?? page(path, 'New', '')), content, seen }
  return { path, seen }
})
type Props = Parameters<typeof MemoryPages>[0]
const at = ({ workspace = '/a', memory: one = memory(), ...more }: Partial<Props> = {}) =>
  <MemoryPages key={workspace + one.instance} workspace={workspace} memory={one} refresh={refresh} days={14} waiting={[]} assistant="Solum" warn {...more}/>
const pages = () => screen.getByRole('list', { name: 'Memory pages' })
const row = async (title: string) => within(await screen.findByRole('list', { name: 'Memory pages' })).findByRole('button', { name: title })
const pick = async (title: string) => fireEvent.click(await row(title))
const opened = (title: string) => screen.findByRole('heading', { name: title, level: 2 })
const openTrip = async () => { const view = render(at()); await opened('여행 계획'); return view }
const field = () => screen.getByRole('textbox', { name: 'Text of the page' }) as HTMLTextAreaElement
const named = () => screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }))
const write = (text: string) => { press('Edit'); fireEvent.change(field(), { target: { value: text } }) }
const look = (view: string) => fireEvent.click(screen.getByRole('radio', { name: view }))
const unsaved = () => screen.queryByRole('group', { name: 'Text that was not saved' })
const discard = () => fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard' }))

describe('the pages of the memory', () => {
  it('opens with what changed last beside the list, which says what each page is about', async () => {
    list.pages.push({ path: '01-xltm/index.md', title: 'Memory Forest', layer: 'xltm', updatedAt: '2026-12-31T09:00:00Z', first: 'Where things are.', upkept: true })
    list.pages.push({ path: '05-daily/2026-12-01.md', title: 'Welcome to Solum', layer: 'daily', updatedAt: '2026-12-31T09:00:00Z', starter: true })
    const weeksAgo = new Date(Date.now() - 40 * 86_400_000), lately = weeksAgo.toLocaleDateString('en', { month: 'short', day: 'numeric' })
    list.pages[0]!.updatedAt = weeksAgo.toISOString()
    await openTrip()
    const rows = within(pages()).getAllByRole('button')
    expect(rows.map(row => [...row.children].map(part => part.textContent))).toEqual([
      ['여행 계획', lately, 'About 여행 계획.', 'Medium term'], ['Today notes', 'Dec 21, 2025', 'About Today notes.', 'Short term'],
      // The year is there only for what is long ago. Solum keeps the index by itself, so nobody has to know when. The greeting of a new memory is no page of anybody.
      ['2026-12-20', 'Dec 20, 2025', 'About 2026-12-20.', 'Daily'], ['Memory Forest', '', 'Where things are.', 'Lasting'],
    ])
    expect(rows.map(row => row.getAttribute('aria-current'))).toEqual(['page', null, null, null])
    expect(screen.queryByText(/xltm|ltm|mtm|stm/i)).toBeNull()
    expect(api.memoryPage).toHaveBeenCalledExactlyOnceWith('one', trip)
  })

  it('names what cannot be read, so that a shorter list is not taken for all', async () => {
    list.unreadable = ['04-stm/a.md', '04-stm/b', '04-stm/c.md', '04-stm/d.md', '04-stm/e.md', '04-stm/f.md']
    await openTrip()
    expect(screen.getByText(/cannot be read/).textContent).toBe('These cannot be read at the moment, so they are missing here and in the search: 04-stm/a.md, 04-stm/b, 04-stm/c.md, 04-stm/d.md, 04-stm/e.md, …')
  })

  it('shows a page, keeps HTML as text, and follows its links and those that lead to it', async () => {
    await openTrip()
    expect(document.querySelector('script')).toBeNull()
    expect(screen.getByText('<script>alert(1)<\/script>')).toBeTruthy()
    const article = () => within(screen.getByRole('article'))
    // The one in the code stays text.
    expect(article().getAllByRole('button').map(({ textContent }) => textContent)).toEqual(['Today notes', 'there'])
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    fireEvent.click(article().getByRole('button', { name: 'Today notes' }))
    await opened('Today notes')
    fireEvent.click(article().getByRole('button', { name: '여행 계획' }))
    await opened('여행 계획')
    // The page leads to this one and this one leads to it, and it is there once.
    const linked = within(screen.getByRole('heading', { name: 'Linked pages' }).parentElement!)
    expect(linked.getAllByRole('button').map(({ textContent }) => textContent)).toEqual(['Today notesPlan: 여행 계획'])
    fireEvent.click(linked.getByRole('button'))
    await opened('Today notes')
    press('Back')
    await opened('여행 계획')
    expect(vi.mocked(api.memoryPage).mock.calls.every(([instance]) => instance === 'one')).toBe(true)
    // Another page of the list starts anew.
    await pick('2026-12-20')
    await opened('2026-12-20')
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Linked pages' })).toBeNull()
  })

  it('shows some of many linked pages, and all of them on a press', async () => {
    const original = stored[trip]!.backlinks[0]!
    stored[trip]!.backlinks = [original, { ...original, line: 8 }, ...Array.from({ length: 7 }, (_, i) => ({ path: `02-ltm/fixture-${i}.md`, title: `Fixture ${i}`, layer: 'ltm' as const, line: 1, excerpt: 'Synthetic link' }))]
    const { container } = await openTrip(), linked = within(screen.getByRole('heading', { name: 'Linked pages' }).parentElement!)
    expect(linked.getAllByRole('listitem')).toHaveLength(6)
    fireEvent.click(linked.getByRole('button', { name: 'Show more' }))
    expect(linked.getAllByRole('listitem')).toHaveLength(8)
    expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
  })

  it('follows a link in a table, where the | before its alias is escaped', async () => {
    stored[trip] = { ...stored[trip]!, content: '# 여행 계획\n\n| What |\n| --- |\n| [[Today notes\\|today]] |\n', links: [link('[[Today notes\\|today]]', 'today', notes)] }
    await openTrip()
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'today' }))
    await opened('Today notes')
  })

  it('goes to the line that was asked for', async () => {
    stored[trip]!.content = '# 여행 계획\n\nFirst we pack.\n\n- The **train** leaves at 9.\n'
    render(at({ requested: { path: trip, line: 5 } }))
    await opened('여행 계획')
    await waitFor(() => expect(document.activeElement?.textContent).toBe('The train leaves at 9.'))
  })

  it('finds pages by their names at once and by all that they say a moment later', async () => {
    vi.mocked(api.pagesWith).mockResolvedValue([
      { path: trip, title: '여행 계획', layer: 'mtm', line: 9, excerpt: 'not this again', score: 1 },
      { path: christmas, title: '2026-12-20', layer: 'daily', line: 3, excerpt: 'A **quiet** day with 계획.', score: 1 },
      { path: notes, title: 'Today notes', layer: 'stm', line: 1, excerpt: '# Today notes', also: [{ line: 3, excerpt: 'Plan: [[여행 계획]]' }], score: 1 },
    ] as unknown as Awaited<ReturnType<typeof api.pagesWith>>)
    await openTrip()
    const search = screen.getByRole('searchbox', { name: 'Search the pages' })
    fireEvent.change(search, { target: { value: '계획' } })
    const found = () => within(pages()).getAllByRole('button').map(row => row.querySelector('strong')!.textContent + ': ' + row.querySelector('.memory-row-said')!.textContent)
    expect(found()).toEqual(['여행 계획: About 여행 계획.'])
    await waitFor(() => expect(found()).toEqual(['여행 계획: About 여행 계획.', '2026-12-20: A quiet day with 계획.', 'Today notes: Plan: 여행 계획']))
    expect(api.pagesWith).toHaveBeenCalledExactlyOnceWith('계획', 'one', expect.anything())
    await pick('2026-12-20')
    await opened('2026-12-20')
    vi.mocked(api.pagesWith).mockResolvedValue([])
    fireEvent.change(search, { target: { value: 'nowhere' } })
    await screen.findByText('No page has “nowhere”.')
    vi.mocked(api.pagesWith).mockRejectedValue(new Error('Out of reach.'))
    fireEvent.change(search, { target: { value: 'nowhere else' } })
    expect((await screen.findByRole('alert')).textContent).toBe('Out of reach.')
    fireEvent.change(search, { target: { value: '' } })
    expect(within(pages()).getAllByRole('button')).toHaveLength(3)
  })

  it('shows one layer, or one folder of another memory, when there is something to choose', async () => {
    const { unmount } = await openTrip()
    // Three pages are seen at once.
    expect(screen.queryByRole('button', { name: /^Show/ })).toBeNull()
    unmount()
    list.pages.push(...['a', 'b'].map(name => ({ path: `03-mtm/${name}.md`, title: 'Plan ' + name, layer: 'mtm' as const })))
    const view = render(at())
    await opened('여행 계획')
    press('Show: All pages')
    expect(screen.getAllByRole('menuitemradio').map(({ textContent }) => textContent)).toEqual(['All pages5', 'Medium term3', 'Short term1', 'Daily1'])
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Medium term/ }))
    expect(within(pages()).getAllByRole('button').map(row => row.querySelector('strong')!.textContent)).toEqual(['여행 계획', 'Plan a', 'Plan b'])
    view.unmount()
    list.pages = ['docs/A.md', 'docs-old/B.md', 'Index.md', 'docs/C/D.md', 'docs/E.md'].map(path => ({ path, title: path, layer: 'wiki' as const, updatedAt: '' }))
    render(at({ memory: { ...memory(), kind: 'llm-wiki' } }))
    await row('docs/A.md')
    press('Show: All pages')
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'docs 3' }))
    expect(within(pages()).getAllByRole('button').map(row => row.querySelector('strong')!.textContent)).toEqual(['docs/A.md', 'docs/C/D.md', 'docs/E.md'])
  })

  it('draws more of a long list while it is scrolled, and goes through it with the arrows', async () => {
    list.pages = Array.from({ length: 300 }, (_, i) => ({ path: `02-ltm/${i}.md`, title: 'Page ' + i, layer: 'ltm', updatedAt: new Date(Date.UTC(2026, 0, 1, 0, 300 - i)).toISOString() }))
    stored['02-ltm/0.md'] = page('02-ltm/0.md', 'Page 0', '# Page 0\n')
    render(at())
    await opened('Page 0')
    const shown = () => within(pages()).getAllByRole('button')
    expect(shown()).toHaveLength(60)
    fireEvent.scroll(pages())
    expect(shown()).toHaveLength(120)
    shown()[0]!.focus()
    fireEvent.keyDown(shown()[0]!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(shown()[1])
    fireEvent.keyDown(shown()[1]!, { key: 'End' })
    expect(document.activeElement).toBe(shown().at(-1))
    expect(shown().filter(({ tabIndex }) => tabIndex === 0)).toEqual([shown()[0]])
  })
})

describe('writing in the memory', () => {
  it('writes the page of a missing link only when somebody has written something', async () => {
    const save = saves()
    await openTrip()
    press('there')
    await screen.findByText('“없는 곳” is not written yet.')
    press('Write this page')
    expect(named().value).toBe('없는 곳')
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(field(), { target: { value: 'By the sea.\n' } })
    expect(save).not.toHaveBeenCalled()
    press('Save')
    await screen.findByText('By the sea.')
    expect(save).toHaveBeenCalledExactlyOnceWith({ instance: 'one', path: '03-mtm/없는 곳.md', content: '# 없는 곳\n\nBy the sea.\n', seen: null })
  })

  it('puts a new page where somebody wants it, and lets Solum find the place in the folder', async () => {
    const add = vi.spyOn(api, 'addMemoryPage').mockImplementation(async ({ content }) => {
      stored['02-ltm/tea.md'] = page('02-ltm/tea.md', 'Tea', content, { layer: 'ltm' })
      list.pages.push({ path: '02-ltm/tea.md', title: 'Tea', layer: 'ltm', first: 'Green, no sugar.', updatedAt: '2026-12-31T09:00:00Z' })
      return { path: '02-ltm/tea.md', seen: 'hash of ' + content }
    })
    await openTrip()
    press('New page')
    expect(document.activeElement).toBe(named())
    press('Where it goes: Long term')
    // Plain words for what belongs in each.
    expect(screen.getAllByRole('menuitemradio').map(({ textContent }) => textContent)).toEqual(['LastingWhat always holds, such as who you are', 'Long termWhat stays useful, such as what you know and like', 'Medium termWhat these weeks are about, such as a project', 'Short termWhat matters for a few days'])
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Lasting/ }))
    fireEvent.change(named(), { target: { value: 'Tea' } })
    fireEvent.keyDown(named(), { key: 'Enter' })
    expect(document.activeElement).toBe(field())
    fireEvent.change(field(), { target: { value: 'Green, no sugar.' } })
    press('Save')
    await opened('Tea')
    expect(add).toHaveBeenCalledExactlyOnceWith({ instance: 'one', content: '# Tea\n\nGreen, no sugar.\n', layer: 'xltm' })
    await row('Tea')
    expect(screen.getByRole('status').textContent).toBe('Saved')
  })

  it('saves what was written against what was read, and not while Korean is being composed', async () => {
    const save = saves()
    await openTrip()
    const { seen } = stored[trip]!
    write('부산\n')
    fireEvent.keyDown(field(), { key: 's', ctrlKey: true, isComposing: true })
    fireEvent.keyDown(field(), { key: 'Escape', keyCode: 229 })
    expect(save).not.toHaveBeenCalled()
    fireEvent.keyDown(field(), { key: 's', ctrlKey: true })
    await screen.findByText('Saved')
    expect(save).toHaveBeenCalledWith({ instance: 'one', path: trip, content: '# 여행 계획\n\n부산\n', seen })
    expect(refresh).toHaveBeenCalledOnce()
    expect(screen.getByText('부산')).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Edit' }))
  })

  it('stays as far down in the text when somebody begins to write there, looks at it, and is done', async () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000); vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
    await openTrip()
    const pane = () => document.querySelector('.memory-page-body')!
    pane().scrollTop = 400; fireEvent.scroll(pane())
    press('Edit'); expect(field().scrollTop).toBe(400)
    field().scrollTop = 600; fireEvent.scroll(field())
    press('Preview'); expect(pane().scrollTop).toBe(600)
    press('Write'); press('Cancel'); expect(pane().scrollTop).toBe(600)
    press('History'); pane().scrollTop = 800; fireEvent.scroll(pane()); press('Done')
    expect(pane().scrollTop).toBe(600)
    await pick('Today notes'); await opened('Today notes')
    press('Edit'); expect(field().scrollTop).toBe(0)
  })

  it('goes on at once with what was just saved, before the page is read again', async () => {
    const save = saves(), remove = vi.spyOn(api, 'deleteMemoryPage').mockResolvedValue({ path: trip, revision: 'r' })
    await openTrip()
    vi.mocked(api.memoryPage).mockReturnValue(new Promise(() => {}))
    write('부산\n'); press('Save')
    await opened('여행 계획')
    write('부산\n대구\n'); press('Save')
    await screen.findByText(/대구/)
    expect(save.mock.calls[1]![0].seen).toBe('hash of # 여행 계획\n\n부산\n')
    press('Delete')
    expect(remove).toHaveBeenCalledExactlyOnceWith({ instance: 'one', path: trip, seen: 'hash of # 여행 계획\n\n부산\n대구\n' })
  })

  it('gives a page its own line ends back', async () => {
    const save = saves()
    await openTrip()
    await pick('Today notes'); await opened('Today notes')
    press('Edit')
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(field(), { target: { value: field().value + 'More\n' } })
    press('Save')
    await waitFor(() => expect(save).toHaveBeenCalled())
    expect(save.mock.calls[0]![0].content).toBe('# Today notes\r\n\r\nPlan: [[여행 계획]]\r\nMore\r\n')
  })

  it('shows what is stored when the page has changed, and replaces only that', async () => {
    const save = vi.spyOn(api, 'saveMemoryPage')
    save.mockRejectedValueOnce(Object.assign(new Error('Changed.'), { status: 409, page: { content: 'Elsewhere', seen: 'hash of Elsewhere' } }))
    save.mockRejectedValueOnce(Object.assign(new Error('Changed.'), { status: 409, page: { content: null, seen: null } }))
    save.mockResolvedValueOnce({ path: trip, seen: 'hash of Mine' })
    await openTrip()
    write('Mine')
    press('Save')
    expect((await screen.findByLabelText('What is stored now')).textContent).toBe('Elsewhere')
    expect(field().value).toBe('Mine')
    press('Save mine instead')
    await screen.findByText('This page was removed elsewhere while it was open here. Nothing was saved.')
    expect(screen.queryByLabelText('What is stored now')).toBeNull()
    press('Save mine instead')
    await screen.findByText('Saved')
    expect(save.mock.calls.map(([{ seen }]) => seen)).toEqual([stored[trip]!.seen, 'hash of Elsewhere', null])
  })

  it('asks before it lets go of a text that is not saved', async () => {
    await openTrip()
    write('Mine')
    for (const go of [() => pick('Today notes'), () => press('Cancel'), () => fireEvent.keyDown(field(), { key: 'Escape' }), () => press('Today'), () => press('New page')]) {
      await go()
      expect(screen.getByRole('alertdialog')).toBeTruthy()
      press('Keep writing')
      expect(field().value).toBe('Mine')
      expect(document.activeElement).toBe(field())
    }
    await pick('Today notes')
    discard()
    await opened('Today notes')
    // Nothing was written, so there is nothing to ask.
    press('Edit'); press('Cancel')
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('keeps the text while the workspace is read again and while another view is open', async () => {
    const save = saves()
    const view = await openTrip()
    const { seen } = stored[trip]!
    write('Mine')
    stored[trip] = page(trip, '여행 계획', 'Elsewhere')
    view.rerender(at())
    await waitFor(() => expect(api.memoryPages).toHaveBeenCalledTimes(2))
    expect(field().value).toBe('Mine')
    view.unmount()
    render(at())
    expect(field().value).toBe('Mine')
    // Still against the text it started from, not against the one that nobody has shown.
    press('Save')
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ content: '# 여행 계획\n\nMine', seen })))
  })

  /** A save that is answered when the test says so. */
  const heldSave = () => {
    let answer!: { ok(): void; fail(error: Error): void }
    const save = vi.spyOn(api, 'saveMemoryPage').mockImplementation(({ path, content }) => new Promise((resolve, reject) => {
      answer = {
        ok: () => { stored[path] = { ...stored[path]!, content, seen: 'hash of ' + content }; resolve({ path, seen: 'hash of ' + content }) },
        fail: reject,
      }
    }))
    return { save, answer: async (what: 'ok' | Error) => act(async () => { if (what === 'ok') answer.ok(); else answer.fail(what) }) }
  }

  it('saves once, and takes no text and goes nowhere until the answer is there', async () => {
    const { save, answer } = heldSave()
    await openTrip()
    write('First')
    const area = field()
    for (let i = 0; i < 2; i++) act(() => { fireEvent.keyDown(area, { key: 's', ctrlKey: true }); fireEvent.keyDown(area, { key: 's', ctrlKey: true }) })
    expect(save).toHaveBeenCalledOnce()
    expect([field().readOnly, named().readOnly]).toEqual([true, true])
    await pick('Today notes'); fireEvent.keyDown(area, { key: 'Escape' })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(field().value).toBe('First')
    await answer('ok')
    await screen.findByText('Saved')
    // Another save that fails leaves the text to go on with.
    write('Second'); press('Save')
    await answer(new Error('No space left.'))
    expect((await screen.findByRole('alert')).textContent).toContain('No space left.')
    expect(field().readOnly).toBe(false)
    expect(field().value).toBe('Second')
  })

  it('opens the page that was asked for during a save after it', async () => {
    const { answer } = heldSave()
    const view = render(at({ requested: { path: trip } }))
    await opened('여행 계획')
    write('Mine'); press('Save')
    view.rerender(at({ requested: { path: notes } }))
    expect(field().value).toBe('Mine')
    await answer('ok')
    await opened('Today notes')
    expect(memoryDrafts.all().length).toBe(0)
    // When the save fails, the user decides first.
    write('More'); press('Save')
    view.rerender(at({ requested: { path: trip } }))
    await answer(new Error('No space left.'))
    expect(field().value).toBe('More')
    discard()
    await waitFor(() => expect(api.memoryPage).toHaveBeenLastCalledWith('one', trip))
  })

  it('learns how a save ended that was sent before another view was opened', async () => {
    const { save, answer } = heldSave(), before = stored[trip]!
    for (const end of ['ok', new Error('No space left.')] as const) {
      stored[trip] = before
      const view = await openTrip()
      write('Mine ' + String(end)); press('Save')
      view.unmount()
      const again = render(at())
      expect(field().readOnly).toBe(true)
      expect(field().value).toBe('Mine ' + String(end))
      await answer(end)
      if (end === 'ok') {
        await opened('여행 계획')
        expect(memoryDrafts.all().length).toBe(0)
      } else {
        expect(field().readOnly).toBe(false)
        expect(screen.getByRole('alert').textContent).toContain('No space left.')
      }
      again.unmount()
    }
    // Nobody was there when this one failed.
    const view = render(at())
    press('Save'); view.unmount()
    await answer(new Error('Still none.'))
    render(at())
    expect(field().readOnly).toBe(false)
    expect(field().value).toBe('Mine Error: No space left.')
    expect(save).toHaveBeenCalledTimes(3)
  })

  it('keeps the texts of two memories while the user goes from one to the other and back', async () => {
    const save = saves(), one = at(), two = at({ memory: memory('two') })
    const view = render(one)
    await opened('여행 계획')
    write('In the first')
    view.rerender(two)
    expect(within(unsaved()!).getByText('In the first')).toBeTruthy()
    expect(unsaved()!.textContent).toContain('You wrote this for “여행 계획” in another memory')
    await pick('Today notes'); await opened('Today notes')
    write('In the second')
    view.rerender(one)
    expect(field().value).toBe('In the first')
    expect(within(unsaved()!).getByText('In the second')).toBeTruthy()
    view.rerender(two)
    expect(field().value).toBe('In the second')
    // Only the user lets go of a text.
    press('Cancel'); discard()
    view.rerender(one); view.rerender(two)
    expect(screen.queryByText('In the second')).toBeNull()
    expect(within(unsaved()!).getByText('In the first')).toBeTruthy()
    expect(save).not.toHaveBeenCalled()
    view.rerender(one)
    press('Save')
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ instance: 'one', path: trip, content: '# 여행 계획\n\nIn the first' })))
  })

  it('keeps a text inside its workspace, also after solumd was started again', async () => {
    const save = saves()
    const view = render(at())
    await opened('여행 계획')
    write('Only for A')
    // Even a connection of the same name.
    for (const instance of ['two', 'one']) {
      view.rerender(at({ memory: memory(instance), workspace: '/b' }))
      await row('여행 계획')
      expect(document.body.textContent).not.toContain('Only for A')
      expect(unsaved()).toBeNull()
      expect(screen.queryByRole('textbox', { name: 'Text of the page' })).toBeNull()
    }
    await pick('Today notes'); await opened('Today notes')
    write('Only for B')
    view.rerender(at())
    expect(field().value).toBe('Only for A')
    expect(document.body.textContent).not.toContain('Only for B')
    view.rerender(at({ memory: memory('one, started again') }))
    expect(within(unsaved()!).getByText('Only for A')).toBeTruthy()
    press('Discard')
    view.rerender(at({ workspace: '/b' }))
    expect(field().value).toBe('Only for B')
    expect(save).not.toHaveBeenCalled()
  })

  it('takes a text off the other memory once its save is through', async () => {
    const { answer } = heldSave(), one = at({ requested: { path: trip } }), two = at({ memory: memory('two') })
    const view = render(one)
    await opened('여행 계획')
    write('Mine'); press('Save')
    view.rerender(two)
    expect(within(unsaved()!).getByText('Saving…')).toBeTruthy()
    expect(within(unsaved()!).queryByRole('button', { name: 'Discard' })).toBeNull()
    await answer('ok')
    expect(unsaved()).toBeNull()
    view.rerender(one)
    await screen.findByText('Mine')
    write('More'); press('Save')
    view.rerender(two)
    await answer(new Error('No space left.'))
    expect(within(unsaved()!).getByText('More')).toBeTruthy()
    expect(within(unsaved()!).getByRole('button', { name: 'Discard' })).toBeTruthy()
  })

  it('shows no answer of another connection', async () => {
    vi.mocked(api.memoryPages).mockImplementation(async () => ({ ...structuredClone(list), instance: 'two' }))
    render(at())
    expect((await screen.findByRole('alert')).textContent).toBe('This answer is from another memory.')
    expect(screen.queryByRole('button', { name: '여행 계획' })).toBeNull()
  })

  it('goes to the days that have a note, and writes that of today only with something in it', async () => {
    const save = saves(), christmasEve = '05-daily/2026-12-24.md', path = '05-daily/' + today + '.md'
    stored[christmasEve] = page(christmasEve, '2026-12-24', '# 2026-12-24\n\nSnow.\n', { layer: 'daily' })
    list.dailyNotes.unshift({ date: '2026-12-24', path: christmasEve, title: '2026-12-24' })
    await openTrip()
    expect(screen.queryByRole('button', { name: 'Next day' })).toBeNull()
    await pick('2026-12-20'); await opened('2026-12-20')
    expect((screen.getByRole('button', { name: 'Previous day' }) as HTMLButtonElement).disabled).toBe(true)
    press('Next day')
    await opened('2026-12-24')
    press('Today')
    expect(named().value).toBe(today)
    expect(save).not.toHaveBeenCalled()
    fireEvent.change(field(), { target: { value: 'Coffee with Ann.\n' } })
    press('Save')
    await screen.findByText('Coffee with Ann.')
    expect(save).toHaveBeenCalledExactlyOnceWith({ instance: 'one', path, content: '# ' + today + '\n\nCoffee with Ann.\n', seen: null })
  })

  it('opens the note of today when there is one, and writes over the greeting of a new memory', async () => {
    const path = '05-daily/' + today + '.md', save = saves()
    stored[path] = page(path, today, '# ' + today + '\n\nAlready here\n', { layer: 'daily' })
    list.pages.push({ path, title: today, layer: 'daily', starter: true }); list.dailyNotes.unshift({ date: today, path, title: today })
    await openTrip()
    press('Today')
    fireEvent.change(await screen.findByRole('textbox', { name: 'Text of the page' }), { target: { value: 'Mine\n' } })
    press('Save')
    await waitFor(() => expect(save).toHaveBeenCalledWith({ instance: 'one', path, content: '# ' + today + '\n\nMine\n', seen: 'hash of # ' + today + '\n\nAlready here\n' }))
    await opened(today)
    delete list.pages.at(-1)!.starter
    cleanup()
    await openTrip()
    press('Today')
    await screen.findByText('Mine')
  })

  it('reads the workspace again when another memory is in use by now, and tells errors from missing pages', async () => {
    await openTrip()
    vi.mocked(api.memoryPage).mockRejectedValueOnce(Object.assign(new Error('Another memory is in use now.'), { status: 409 }))
    await pick('Today notes')
    expect((await screen.findByRole('alert')).textContent).toBe('Another memory is in use now.')
    expect(refresh).toHaveBeenCalledOnce()
    vi.mocked(api.memoryPage).mockRejectedValueOnce(Object.assign(new Error('No such luck, not found'), { status: 500 }))
    await pick('여행 계획')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('No such luck, not found'))
    expect(screen.queryByRole('button', { name: 'Write this page' })).toBeNull()
  })

  it('offers no change in a memory that is read-only, and says so once', async () => {
    list.readOnly = true
    await openTrip()
    for (const name of ['Edit', 'New page']) expect(screen.queryByRole('button', { name })).toBeNull()
    expect(screen.getAllByText('This memory is read-only in Solum.')).toHaveLength(1)
    press('Today')
    await screen.findByText(`“${today}” is not written yet.`)
    expect(screen.queryByRole('button', { name: 'Write this page' })).toBeNull()
  })

  it('says what will be here while nothing is remembered, and begins the first page', async () => {
    list.pages = [{ path: '05-daily/2026-12-20.md', title: 'Welcome to Solum', layer: 'daily', starter: true }]
    const { container } = render(at({ assistant: 'Mole' }))
    await screen.findByRole('heading', { name: 'Nothing is remembered yet' })
    expect(screen.getByText('Here you will find what Mole remembers about you and your work. Pages come from what you tell it in the chat and from its nightly summary, or you write them yourself.')).toBeTruthy()
    for (const name of ['New page', 'Today', 'Deleted pages']) expect(screen.queryByRole('button', { name })).toBeNull()
    expect(screen.queryByRole('radiogroup')).toBeNull()
    expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
    press('Write the first page')
    expect(document.activeElement).toBe(named())
    press('Cancel')
    await screen.findByRole('button', { name: 'Write the first page' })
  })

  it('searches a memory that does not list its pages', async () => {
    list = { ...list, listed: false, pages: [], dailyNotes: [], readOnly: true, versions: 'elsewhere' }
    vi.mocked(api.pagesWith).mockResolvedValue([{ path: trip, title: '여행 계획', layer: 'mtm', line: 3, excerpt: 'Busan', score: 1 }] as unknown as Awaited<ReturnType<typeof api.pagesWith>>)
    localStorage.setItem('solum.memory.view', 'map')
    render(at())
    await screen.findByText('This memory does not list its pages. Search for what you want to read.')
    expect(screen.getAllByRole('radio').map(({ textContent }) => textContent)).toEqual(['Pages', 'By date'])
    expect(screen.getByText('This memory is looked after outside Solum, so its pages can only be read here.')).toBeTruthy()
    expect(api.memoryPage).not.toHaveBeenCalled()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Busan' } })
    fireEvent.click(await screen.findByRole('button', { name: '여행 계획' }))
    await opened('여행 계획')
  })
})

describe('the memory in use', () => {
  const wiki: MemoryAdapterStatus = { kind: 'llm-wiki', rootDir: '/wiki', fileCount: 1, pendingProposals: 0, currentRevision: 'w', instance: 'wiki-1' }
  const custom: MemoryAdapterStatus = { kind: 'custom:fixture', name: 'Custom fixture', rootDir: '/custom', fileCount: 0, pendingProposals: 0, currentRevision: 'c', instance: 'custom-1' }
  const dataOf = (active: Bootstrap['activeMemorySystem'] = 'memory-forest', more: Partial<Bootstrap> = {}) =>
    ({ workspaceDir: '/synthetic', settings: structuredClone(DEFAULT_SOLUM_SETTINGS), activeMemorySystem: active, memoryProposals: [], memoryStatuses: [memory(), wiki, custom], ...more }) as unknown as Bootstrap

  it('opens the one chat of the assistant, the settings, and only a page that was asked for in this memory', async () => {
    const openSearch = vi.fn(), openSettings = vi.fn(), data = dataOf(), more = { refresh, openSearch, openSettings }
    const { rerender } = render(<MemoryView data={data} {...more}/>)
    await opened('여행 계획')
    press('Ask Solum')
    expect(openSearch).toHaveBeenCalledOnce()
    press('Memory settings')
    expect(openSettings).toHaveBeenCalledOnce()
    rerender(<MemoryView data={data} {...more} page={{ path: notes, instance: 'stale' }}/>)
    expect(screen.queryByRole('heading', { name: 'Today notes', level: 2 })).toBeNull()
    rerender(<MemoryView data={data} {...more} page={{ path: notes, instance: memory().instance }}/>)
    await opened('Today notes')
  })

  it('asks for a memory while none is chosen, and says why one cannot be read', () => {
    const chooseMemory = vi.fn(), data = (more: Partial<MemoryAdapterStatus>) => dataOf('memory-forest', { memoryStatuses: [{ ...memory(), name: 'Memory Forest', ...more }] })
    const view = render(<MemoryView data={data({ connected: false })} refresh={refresh} chooseMemory={chooseMemory}/>)
    expect(screen.getByText('You have not chosen a memory yet.')).toBeTruthy()
    press('Choose a memory')
    expect(chooseMemory).toHaveBeenCalledOnce()
    view.rerender(<MemoryView data={data({ unavailableDir: '/drive/forest' })} refresh={refresh}/>)
    expect(screen.getByRole('alert').textContent).toBe('Memory Forest is out of reach. Its folder /drive/forest cannot be opened.')
    expect(api.memoryPages).not.toHaveBeenCalled()
  })

  it('takes nothing of a page along to another workspace, even with a connection of the same name', async () => {
    const request = { path: notes, instance: 'one' }
    const view = render(<MemoryView data={dataOf('memory-forest', { workspaceKey: 'alpha' })} page={request} refresh={refresh}/>)
    await opened('Today notes')
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Today' } })
    view.rerender(<MemoryView data={dataOf('memory-forest', { workspaceKey: 'beta' })} page={request} refresh={refresh}/>)
    await opened('여행 계획')
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('')
  })

  it('shows only the pages of the memory that is in use', async () => {
    vi.mocked(api.memoryPages).mockImplementation(async instance => instance === wiki.instance ? { instance, readOnly: false, listed: true, pages: [{ path: 'topics/Only wiki.md', title: 'Only wiki page', layer: 'wiki', updatedAt: '' }], dailyNotes: [], dailyFolder: 'topics' }
      : instance === custom.instance ? { instance, readOnly: true, listed: false, pages: [], dailyNotes: [], dailyFolder: '' } : { ...structuredClone(list), instance })
    stored['topics/Only wiki.md'] = page('topics/Only wiki.md', 'Only wiki page', '# Only wiki page\n')
    const view = render(<MemoryView data={dataOf()} refresh={refresh}/>)
    await opened('여행 계획')
    view.rerender(<MemoryView data={dataOf('llm-wiki')} refresh={refresh}/>)
    await opened('Only wiki page')
    expect(screen.queryByText('여행 계획')).toBeNull()
    view.rerender(<MemoryView data={dataOf('custom:fixture')} refresh={refresh}/>)
    await screen.findByText('This memory does not list its pages. Search for what you want to read.')
    expect(screen.queryByText('Only wiki page')).toBeNull()
    expect(vi.mocked(api.memoryPages).mock.calls.map(([instance]) => instance)).toEqual(['one', 'wiki-1', 'custom-1'])
  })

  it('lists what has a date, says who wrote it when there are several, and goes to the words', async () => {
    const entry = (title: string, path: string, excerpt: string, authors: string[]) => ({ date: today, title, path, layer: 'mtm' as const, excerpt, authors })
    vi.spyOn(api, 'recentMemory').mockResolvedValue({ system: 'memory-forest', instance: 'one', revision: 'r1', readAt: today, changed: false, incomplete: false, truncated: false, authors: ['@user', 'agent-history', 'codex'],
      entries: [entry('Trip booked', trip, '- **See** Today notes and there', ['codex']), entry('Trip moved', trip, 'Another day', ['codex']), entry('Coffee', notes, 'Coffee with Ann', ['@user']), entry('Bike', notes, 'A blue one', ['agent-history']), entry(today, `05-daily/${today}.md`, `# ${today}\n\nWalked home.`, ['@user'])] })
    render(<MemoryView data={dataOf()} refresh={refresh}/>)
    await opened('여행 계획')
    look('By date')
    const booked = await screen.findByRole('button', { name: 'Trip booked' })
    expect(screen.getByRole('heading', { name: new Date(today + 'T00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) })).toBeTruthy()
    expect(booked.textContent).toBe('Trip bookedCodexSee Today notes and there')
    expect(screen.getByRole('button', { name: 'Coffee' }).textContent).toBe('CoffeeYouCoffee with Ann')
    expect(screen.getByRole('button', { name: 'Bike' }).textContent).toBe('BikeEarlier conversationsA blue one')
    // The day stands above its own note already.
    expect(screen.getByRole('button', { name: 'Walked home.' }).textContent).toBe('Walked home.You')
    fireEvent.click(booked)
    await waitFor(() => expect(document.activeElement?.textContent).toContain('See Today notes and there'))
    expect(booked.getAttribute('aria-current')).toBe('page')
    expect(screen.getByRole('button', { name: 'Trip moved' }).getAttribute('aria-current')).toBeNull()
    expect(api.recentMemory).toHaveBeenCalledWith(expect.objectContaining({ instance: 'one', until: today }), expect.anything())
  })

  const proposal = (more: Partial<Bootstrap['memoryProposals'][number]> = {}): Bootstrap['memoryProposals'][number] =>
    ({ id: 'p1', system: 'memory-forest', path: trip, layer: 'mtm', content: '- Window seat, please.\n', mode: 'append', baseRevision: 'r1', authorModel: 'unknown', agent: 'claude-code', provenance: 'user_direct', evidenceRefs: [], status: 'pending', createdAt: '2026-12-28T10:00:00Z', ...more })
  const card = () => screen.queryByRole('region', { name: 'Waiting for your approval' })
  const sentence = () => within(card()!).getByRole('heading').textContent
  const written = () => within(card()!).getByRole('group', { name: 'What would be saved' })

  it('asks in one sentence for what an agent wants to add, and saves it only on a yes, which can be taken back', async () => {
    const commit = vi.spyOn(api, 'commit').mockResolvedValue({ path: trip, revisionId: 'rev-9' } as Awaited<ReturnType<typeof api.commit>>)
    const back = vi.spyOn(api, 'putPageBack').mockResolvedValue({ path: trip, revision: 'rev-10' })
    const data = dataOf('memory-forest', { memoryProposals: [proposal(), proposal({ id: 'elsewhere', system: 'llm-wiki' }), proposal({ id: 'over', status: 'rejected' })] })
    const { container } = render(<MemoryView data={data} refresh={refresh}/>)
    await waitFor(() => expect(card()).toBeTruthy())
    expect(sentence()).toBe('Claude Code wants to add to “여행 계획”')
    // Only what is new, as it reads.
    expect(written().textContent!.trim()).toBe('Window seat, please.')
    expect(card()!.textContent).not.toMatch(/ of |- Window/)
    expect((await axe.run(container, { rules: { 'color-contrast': { enabled: false } } })).violations).toEqual([])
    expect(commit).not.toHaveBeenCalled()
    press('Save it')
    await screen.findByText('“여행 계획” is saved.')
    expect(commit).toHaveBeenCalledExactlyOnceWith('p1')
    expect(card()).toBeNull()
    press('Undo')
    await waitFor(() => expect(back).toHaveBeenCalledExactlyOnceWith({ instance: 'one', path: trip, revision: 'rev-9' }))
  })

  it('goes through several of them, shows what would go away, and leaves the memory as it is on a no', async () => {
    const reject = vi.spyOn(api, 'reject').mockResolvedValue({} as Awaited<ReturnType<typeof api.reject>>), commit = vi.spyOn(api, 'commit')
    stored[notes]!.content = '# Today notes\n\nTea at four with [[여행 계획]].\n\n- Cake\n'
    const data = dataOf('memory-forest', { memoryProposals: [
      proposal({ id: 'a', path: notes, mode: 'replace', content: '# Today notes\n\nTea at five with [[여행 계획]].\n\n- Cake\n- Lemon\n', agent: undefined, authorModel: 'solum-local' }),
      proposal({ id: 'b', path: '02-ltm/tea.md', mode: 'replace', content: '# Tea\n\nGreen.\n', agent: undefined }),
      proposal({ id: 'c', stale: true }),
    ] })
    data.settings.general.assistantName = 'Mole'
    render(<MemoryView data={data} refresh={refresh}/>)
    await waitFor(() => expect(card()).toBeTruthy())
    expect(sentence()).toBe('Mole wants to change “Today notes”')
    // As it reads, and without the name of the page, which the sentence has.
    expect([...written().querySelectorAll('p')].map(({ innerHTML }) => innerHTML)).toEqual(['Tea at <del>four</del><ins>five</ins> with 여행 계획.', '• Cake', '<ins>• Lemon</ins>'])
    expect(within(card()!).getByText('1 of 3')).toBeTruthy()
    press('Next')
    await waitFor(() => expect(sentence()).toBe('An agent wants to write a new page, “Tea”'))
    expect(written().textContent).toBe('Green.')
    const no = screen.getByRole('button', { name: 'Don’t save' })
    no.focus(); fireEvent.click(no, { detail: 1 })
    await waitFor(() => expect(sentence()).toBe('Claude Code wants to add to “여행 계획”'))
    await waitFor(() => expect(document.activeElement).toBe(written()))
    // The second press of a double click says nothing about the one that came up under it.
    fireEvent.click(screen.getByRole('button', { name: 'Don’t save' }), { detail: 2 })
    expect(reject).toHaveBeenCalledExactlyOnceWith('b')
    expect(within(card()!).getByText('The page has changed since then, so this cannot be saved any more.')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Save it' }) as HTMLButtonElement).disabled).toBe(true)
    expect(commit).not.toHaveBeenCalled()
  })

  it('takes no answer along to another memory', async () => {
    let resolve!: () => void
    vi.spyOn(api, 'commit').mockImplementation(() => new Promise(done => { resolve = () => done({ path: trip, revisionId: 'r' } as Awaited<ReturnType<typeof api.commit>>) }))
    const forest = dataOf('memory-forest', { memoryProposals: [proposal()] }), view = render(<MemoryView data={forest} refresh={refresh}/>)
    fireEvent.click(await screen.findByRole('button', { name: 'Save it' }))
    view.rerender(<MemoryView data={dataOf('llm-wiki')} refresh={refresh}/>)
    await act(async () => resolve())
    expect(screen.queryByText('“여행 계획” is saved.')).toBeNull()
  })
})

describe('the map of the memory', () => {
  const dot = (title: string) => within(screen.getByRole('region', { name: 'Map' })).queryByRole('button', { name: title })
  const mount = async () => { const view = await openTrip(); look('Map'); return { ...view, map: screen.getByRole('region', { name: 'Map' }) } }

  it('is the second view, shows the text of a page beside it, and is there again the next time', async () => {
    list.graph = { edges: [[0, 1], [0, 1], [1, 0], [1, 1], [0, 88]], truncated: false }
    const { map, unmount } = await mount()
    expect(map.querySelectorAll('path[marker-end]')).toHaveLength(2)
    expect(api.memoryPage).toHaveBeenCalledTimes(1)
    expect(dot('여행 계획')!.getAttribute('aria-current')).toBe('page')
    fireEvent.click(dot('Today notes')!)
    await opened('Today notes')
    expect(dot('Today notes')!.getAttribute('aria-current')).toBe('page')
    write('keep this')
    fireEvent.click(dot('여행 계획')!)
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    press('Keep writing')
    expect(field().value).toBe('keep this')
    fireEvent.click(dot('여행 계획')!)
    discard()
    await opened('여행 계획')
    unmount()
    render(at())
    expect(screen.getByRole('radio', { name: 'Map' }).getAttribute('aria-checked')).toBe('true')
  })

  it('shows what the search and the chosen layer leave', async () => {
    list.graph = { edges: [[0, 1]], truncated: false }
    list.pages.push(...['a', 'b'].map(name => ({ path: `03-mtm/${name}.md`, title: 'Plan ' + name, layer: 'mtm' as const })))
    const { map } = await mount()
    // Besides the one of the list, the page that is open tells of those that lead to it.
    expect(map.querySelectorAll('path[marker-end]')).toHaveLength(2)
    press('Medium term: 3 pages')
    expect([dot('Plan a'), dot('Today notes'), map.querySelector('path[marker-end]')]).toEqual([expect.anything(), null, null])
    press('Medium term: 3 pages')
    expect(dot('Today notes')).toBeTruthy()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Plan b' } })
    expect([dot('Plan b'), dot('Plan a')]).toEqual([expect.anything(), null])
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'nowhere' } })
    expect(within(map).getByText('No pages match this view.')).toBeTruthy()
  })
})

describe('the menu of a memory page', () => {
  let stop: (() => void) | undefined
  beforeEach(() => {
    stop = installContextMenu({ development: false, onRefresh: vi.fn() })
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false }
  })
  afterEach(() => { stop?.(); stop = undefined })
  const rightClick = (element: Element) => { const event = createEvent.contextMenu(element, { clientX: 1, clientY: 2 }); fireEvent(element, event); return event }

  it('offers Open, Copy link, Rename and Move to trash, and changes the heading of the page', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<><ContextMenuLayer/>{at()}</>)
    await opened('여행 계획')
    const item = await row('여행 계획')
    rightClick(item)
    expect(screen.getAllByRole('menuitem').map(row => row.textContent)).toEqual(['Open', 'Copy link', 'Rename', 'Move to trash'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }))
    expect(writeText).toHaveBeenCalledWith('[[03-mtm/여행 계획]]')
    // Rename changes the heading that names the page, and keeps the rest of the text as it is.
    const save = saves(), original = stored[trip]!.content
    rightClick(item); fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = await screen.findByLabelText('Title') as HTMLInputElement
    expect(input.value).toBe('여행 계획')
    fireEvent.change(input, { target: { value: '새 제목' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith({ instance: 'one', path: trip, content: '# 새 제목' + original.slice('# 여행 계획'.length), seen: 'hash of ' + original }))
    await waitFor(() => expect(screen.queryByLabelText('Title')).toBeNull())
    // Move to trash puts the page in the trash of its memory and keeps a way to put it back.
    await pick('Today notes'); await opened('Today notes')
    const remove = vi.spyOn(api, 'deleteMemoryPage').mockResolvedValue({ path: trip, revision: 'rev-1' })
    rightClick(await row('여행 계획')); fireEvent.click(screen.getByRole('menuitem', { name: 'Move to trash' }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith({ instance: 'one', path: trip, seen: stored[trip]!.seen }))
    await screen.findByText('“여행 계획” is deleted.')
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
    // The page that somebody reads meanwhile stays.
    await opened('Today notes')
  })

  it('does not offer to trash a page that its memory keeps itself, and opens the page on Open', async () => {
    list.versions = 'plugin'
    render(<><ContextMenuLayer/>{at()}</>)
    rightClick(await row('Today notes'))
    expect(screen.getByRole('menuitem', { name: 'Move to trash' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open' }))
    await opened('Today notes')
  })
})
