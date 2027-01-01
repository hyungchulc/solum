// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import axe from 'axe-core'
import { api, type Bootstrap, type MemoryAdapterStatus, type MemoryPage, type MemoryPageList } from './api'
import { MemoryPages, memoryDrafts } from './components/MemoryPages'
import { MemoryView } from './components/MemoryView'
import { linkLine, memoryGraph } from './components/memoryGraphLayout'
import { dayKey } from './components/ui'
import { initializeI18n } from './i18n'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { ContextMenuLayer, installContextMenu } from './contextMenu'

const today = dayKey(new Date())
const trip = '03-mtm/여행 계획.md', notes = '04-stm/today.md'
const link = (raw: string, label: string, path: string | null, suggestedPath = '') => ({ kind: 'wiki' as const, raw, target: label, label, line: 0, path, suggestedPath })
const page = (path: string, title: string, content: string, more: Partial<MemoryPage> = {}): MemoryPage => ({
  instance: 'one', path, title, layer: 'mtm', content, seen: 'hash of ' + content, readOnly: false, listed: true, links: [], backlinks: [], backlinkCount: 0, ...more,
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
    '05-daily/2026-12-20.md': page('05-daily/2026-12-20.md', '2026-12-20', '# 2026-12-20\n', { layer: 'daily' }),
  }
  list = {
    instance: 'one', readOnly: false, listed: true, dailyFolder: '05-daily',
    pages: Object.values(stored).map(({ path, title, layer }) => ({ path, title, layer, updatedAt: '' })),
    dailyNotes: [{ date: '2026-12-20', path: '05-daily/2026-12-20.md', title: '2026-12-20' }],
  }
  refresh.mockClear()
  vi.spyOn(api, 'memoryPages').mockImplementation(async (instance) => ({ ...structuredClone(list), instance }))
  vi.spyOn(api, 'memoryPage').mockImplementation(async (instance, path) => {
    if (!stored[path]) throw Object.assign(new Error('Not found.'), { status: 404 })
    return { ...structuredClone(stored[path]), instance }
  })
})
afterEach(() => { cleanup(); memoryDrafts.clear(); vi.restoreAllMocks() })

const saves = () => vi.spyOn(api, 'saveMemoryPage').mockImplementation(async ({ path, content }) => {
  stored[path] = { ...(stored[path] ?? page(path, 'New', '')), content, seen: 'hash of ' + content }
  return { saved: true, unchanged: false, path }
})
const browser = () => screen.getByRole('group', { name: 'Pages by layer' })
const pick = async (title: string) => fireEvent.click(await within(browser()).findByRole('button', { name: title }))
const openTrip = async () => {
  const view = render(<MemoryPages workspace="/a" memory={memory()} refresh={refresh}/>)
  await pick('여행 계획')
  await screen.findByRole('heading', { name: '여행 계획', level: 3 })
  return view
}
const field = () => screen.getByRole('textbox', { name: /^Markdown source of/ }) as HTMLTextAreaElement
const write = (text: string) => {
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  fireEvent.change(field(), { target: { value: text } })
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

describe('memory pages', () => {
  it('names what cannot be read, so that a shorter list is not taken for all', async () => {
    list.unreadable = ['04-stm/a.md', '04-stm/b', '04-stm/c.md', '04-stm/d.md', '04-stm/e.md', '04-stm/f.md']
    await openTrip()
    expect(within(browser()).getByRole('status').textContent).toBe('These cannot be read at the moment, so they are missing here and in the search: 04-stm/a.md, 04-stm/b, 04-stm/c.md, 04-stm/d.md, 04-stm/e.md, …')
  })

  it('shows a page, keeps HTML as text, and follows links and backlinks', async () => {
    await openTrip()
    expect(document.querySelector('script')).toBeNull()
    expect(screen.getByText('<script>alert(1)<\/script>')).toBeTruthy()
    const article = () => within(screen.getByRole('article'))
    // The one in the code stays text.
    expect(article().getAllByRole('button').map(({ textContent }) => textContent)).toEqual(['Today notes', 'there'])
    fireEvent.click(article().getByRole('button', { name: 'Today notes' }))
    await screen.findByRole('heading', { name: 'Today notes', level: 3 })
    fireEvent.click(article().getByRole('button', { name: '여행 계획' }))
    await screen.findByRole('heading', { name: '여행 계획', level: 3 })
    const backlinks = within(screen.getByRole('complementary', { name: 'Backlinks' }))
    expect(backlinks.getByText('Plan: [[여행 계획]]')).toBeTruthy()
    fireEvent.click(backlinks.getByRole('button'))
    await screen.findByRole('heading', { name: 'Today notes', level: 3 })
    press('Back')
    await screen.findByRole('heading', { name: '여행 계획', level: 3 })
    expect(vi.mocked(api.memoryPage).mock.calls.every(([instance]) => instance === 'one')).toBe(true)
  })

  it('follows a link in a table, where the | before its alias is escaped', async () => {
    stored[trip] = { ...stored[trip]!, content: '# 여행 계획\n\n| What |\n| --- |\n| [[Today notes\\|today]] |\n', links: [link('[[Today notes\\|today]]', 'today', notes)] }
    await openTrip()
    fireEvent.click(within(screen.getByRole('table')).getByRole('button', { name: 'today' }))
    await screen.findByRole('heading', { name: 'Today notes', level: 3 })
  })

  it('creates the page of a missing link only when asked to', async () => {
    const save = saves()
    await openTrip()
    fireEvent.click(screen.getByRole('button', { name: 'there' }))
    await screen.findByText('03-mtm/없는 곳.md does not exist yet.')
    expect(save).not.toHaveBeenCalled()
    press('Create this page')
    await screen.findByText('Created 03-mtm/없는 곳.md.')
    expect(save).toHaveBeenCalledWith({ instance: 'one', path: '03-mtm/없는 곳.md', content: '# 없는 곳\n\n', seen: null })
  })

  it('saves what was written against what was read, and not while Korean is being composed', async () => {
    const save = saves()
    await openTrip()
    const { seen } = stored[trip]!
    write('# 여행 계획\n\n부산\n')
    fireEvent.keyDown(field(), { key: 's', ctrlKey: true, isComposing: true })
    fireEvent.keyDown(field(), { key: 'Escape', keyCode: 229 })
    expect(save).not.toHaveBeenCalled()
    fireEvent.keyDown(field(), { key: 's', ctrlKey: true })
    await screen.findByText('Saved ' + trip + '.')
    expect(save).toHaveBeenCalledWith({ instance: 'one', path: trip, content: '# 여행 계획\n\n부산\n', seen })
    expect(refresh).toHaveBeenCalledOnce()
    expect(screen.getByText('부산')).toBeTruthy()
  })

  it('gives a page its own line ends back', async () => {
    const save = saves()
    render(<MemoryPages workspace="/a" memory={memory()} refresh={refresh}/>)
    await pick('Today notes')
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(field(), { target: { value: field().value + 'More\n' } })
    press('Save')
    await waitFor(() => expect(save).toHaveBeenCalled())
    expect(save.mock.calls[0]![0].content).toBe('# Today notes\r\n\r\nPlan: [[여행 계획]]\r\nMore\r\n')
  })

  it('says when a change waits for approval', async () => {
    vi.spyOn(api, 'saveMemoryPage').mockResolvedValue({ saved: false, unchanged: false, path: trip })
    await openTrip()
    write('# changed')
    press('Save')
    await screen.findByText(`Sent to the approval queue. ${trip} changes after you approve it.`)
  })

  it('shows what is stored when the page has changed, and replaces only that', async () => {
    const save = vi.spyOn(api, 'saveMemoryPage')
    save.mockRejectedValueOnce(Object.assign(new Error('Changed.'), { status: 409, page: { content: 'Elsewhere', seen: 'hash of Elsewhere' } }))
    save.mockRejectedValueOnce(Object.assign(new Error('Changed.'), { status: 409, page: { content: null, seen: null } }))
    save.mockResolvedValueOnce({ saved: true, unchanged: false, path: trip })
    await openTrip()
    write('Mine')
    press('Save')
    expect((await screen.findByLabelText('What is stored now')).textContent).toBe('Elsewhere')
    expect(field().value).toBe('Mine')
    press('Save mine instead')
    await screen.findByText('This page was removed elsewhere while it was open here. Nothing was saved.')
    expect(screen.queryByLabelText('What is stored now')).toBeNull()
    press('Save mine instead')
    await screen.findByText('Saved ' + trip + '.')
    expect(save.mock.calls.map(([{ seen }]) => seen)).toEqual([stored[trip]!.seen, 'hash of Elsewhere', null])
  })

  it('asks before it lets go of a text that is not saved', async () => {
    await openTrip()
    write('Mine')
    for (const go of [() => pick('Today notes'), () => press('Cancel'), () => fireEvent.keyDown(field(), { key: 'Escape' }), () => press('Today')]) {
      await go()
      expect(screen.getByRole('alertdialog')).toBeTruthy()
      press('Keep writing')
      expect(field().value).toBe('Mine')
    }
    await pick('Today notes')
    press('Discard')
    await screen.findByRole('heading', { name: 'Today notes', level: 3 })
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
    view.rerender(<MemoryPages workspace="/a" memory={memory()} refresh={refresh}/>)
    await waitFor(() => expect(api.memoryPages).toHaveBeenCalledTimes(2))
    expect(field().value).toBe('Mine')
    view.unmount()
    render(<MemoryPages workspace="/a" memory={memory()} refresh={refresh}/>)
    expect(field().value).toBe('Mine')
    // Still against the text it started from, not against the one that nobody has shown.
    press('Save')
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ content: 'Mine', seen })))
  })

  /** A save that is answered when the test says so. */
  const heldSave = () => {
    let answer!: { ok(): void; fail(error: Error): void }
    const save = vi.spyOn(api, 'saveMemoryPage').mockImplementation(({ path, content }) => new Promise((resolve, reject) => {
      answer = {
        ok: () => { stored[path] = { ...stored[path]!, content, seen: 'hash of ' + content }; resolve({ saved: true, unchanged: false, path }) },
        fail: reject,
      }
    }))
    return { save, answer: async (what: 'ok' | Error) => act(async () => { if (what === 'ok') answer.ok(); else answer.fail(what) }) }
  }
  const at = (instance: string, requested?: { path: string }, workspace = '/a') => <MemoryPages key={workspace + instance} workspace={workspace} memory={memory(instance)} requested={requested} refresh={refresh}/>

  it('saves once, and takes no text and goes nowhere until the answer is there', async () => {
    const { save, answer } = heldSave()
    await openTrip()
    write('First')
    const area = field()
    for (let i = 0; i < 2; i++) act(() => { fireEvent.keyDown(area, { key: 's', ctrlKey: true }); fireEvent.keyDown(area, { key: 's', ctrlKey: true }) })
    expect(save).toHaveBeenCalledOnce()
    expect(field().readOnly).toBe(true)
    await pick('Today notes'); fireEvent.keyDown(area, { key: 'Escape' })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(field().value).toBe('First')
    await answer('ok')
    await screen.findByText('Saved ' + trip + '.')
    // Another save that fails leaves the text to go on with.
    write('Second'); press('Save')
    await answer(new Error('No space left.'))
    expect((await screen.findByRole('alert')).textContent).toContain('No space left.')
    expect(field().readOnly).toBe(false)
    expect(field().value).toBe('Second')
  })

  it('opens the page that was asked for during a save after it', async () => {
    const { answer } = heldSave()
    const view = render(at('one', { path: trip }))
    await screen.findByRole('heading', { name: '여행 계획', level: 3 })
    write('Mine'); press('Save')
    view.rerender(at('one', { path: notes }))
    expect(field().value).toBe('Mine')
    await answer('ok')
    await screen.findByRole('heading', { name: 'Today notes', level: 3 })
    expect(memoryDrafts.all().length).toBe(0)
    // When the save fails, the user decides first.
    write('More'); press('Save')
    view.rerender(at('one', { path: trip }))
    await answer(new Error('No space left.'))
    expect(field().value).toBe('More')
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard' }))
    await waitFor(() => expect(api.memoryPage).toHaveBeenLastCalledWith('one', trip))
  })

  it('learns how a save ended that was sent before another view was opened', async () => {
    const { save, answer } = heldSave(), before = stored[trip]!
    for (const end of ['ok', new Error('No space left.')] as const) {
      stored[trip] = before
      const view = await openTrip()
      write('Mine ' + String(end)); press('Save')
      view.unmount()
      const again = render(at('one'))
      expect(field().readOnly).toBe(true)
      expect(field().value).toBe('Mine ' + String(end))
      await answer(end)
      if (end === 'ok') {
        await waitFor(() => expect(screen.queryByRole('textbox', { name: /^Markdown source of/ })).toBeNull())
        expect(memoryDrafts.all().length).toBe(0)
      } else {
        expect(field().readOnly).toBe(false)
        expect(screen.getByRole('alert').textContent).toContain('No space left.')
      }
      again.unmount()
    }
    // Nobody was there when this one failed.
    const view = render(at('one'))
    press('Save'); view.unmount()
    await answer(new Error('Still none.'))
    render(at('one'))
    expect(field().readOnly).toBe(false)
    expect(field().value).toBe('Mine Error: No space left.')
    expect(save).toHaveBeenCalledTimes(3)
  })

  it('keeps the texts of two memories while the user goes from one to the other and back', async () => {
    const save = saves()
    const view = render(at('one'))
    await pick('여행 계획'); await screen.findByRole('heading', { name: '여행 계획', level: 3 })
    write('In the first')
    view.rerender(at('two'))
    expect(within(screen.getByRole('group', { name: 'Text that was not saved' })).getByText('In the first')).toBeTruthy()
    await pick('Today notes'); await screen.findByRole('heading', { name: 'Today notes', level: 3 })
    write('In the second')
    view.rerender(at('one'))
    expect(field().value).toBe('In the first')
    expect(within(screen.getByRole('group', { name: 'Text that was not saved' })).getByText('In the second')).toBeTruthy()
    view.rerender(at('two'))
    expect(field().value).toBe('In the second')
    // Only the user lets go of a text.
    press('Cancel'); fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard' }))
    view.rerender(at('one')); view.rerender(at('two'))
    expect(screen.queryByText('In the second')).toBeNull()
    expect(within(screen.getByRole('group', { name: 'Text that was not saved' })).getByText('In the first')).toBeTruthy()
    expect(save).not.toHaveBeenCalled()
    view.rerender(at('one'))
    press('Save')
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ instance: 'one', path: trip, content: 'In the first' })))
  })

  it('keeps a text inside its workspace, also after solumd was started again', async () => {
    const save = saves()
    const view = render(at('one'))
    await pick('여행 계획'); await screen.findByRole('heading', { name: '여행 계획', level: 3 })
    write('Only for A')
    // Even a connection of the same name.
    for (const instance of ['two', 'one']) {
      view.rerender(at(instance, undefined, '/b'))
      await within(browser()).findByRole('button', { name: '여행 계획' })
      expect(document.body.textContent).not.toContain('Only for A')
      expect(screen.queryByRole('group', { name: 'Text that was not saved' })).toBeNull()
      expect(screen.queryByRole('textbox', { name: /^Markdown source of/ })).toBeNull()
    }
    await pick('Today notes'); await screen.findByRole('heading', { name: 'Today notes', level: 3 })
    write('Only for B')
    view.rerender(at('one'))
    expect(field().value).toBe('Only for A')
    expect(document.body.textContent).not.toContain('Only for B')
    view.rerender(at('one, started again'))
    expect(within(screen.getByRole('group', { name: 'Text that was not saved' })).getByText('Only for A')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    view.rerender(at('one', undefined, '/b'))
    expect(field().value).toBe('Only for B')
    expect(save).not.toHaveBeenCalled()
  })

  it('takes a text off the other memory once its save is through', async () => {
    const { answer } = heldSave()
    const view = render(at('one', { path: trip }))
    await screen.findByRole('heading', { name: '여행 계획', level: 3 })
    const other = () => screen.queryByRole('group', { name: 'Text that was not saved' })
    write('Mine'); press('Save')
    view.rerender(at('two'))
    expect(within(other()!).getByText('Saving…')).toBeTruthy()
    expect(within(other()!).queryByRole('button', { name: 'Discard' })).toBeNull()
    await answer('ok')
    expect(other()).toBeNull()
    view.rerender(at('one', { path: trip }))
    await screen.findByText('Mine')
    write('More'); press('Save')
    view.rerender(at('two'))
    await answer(new Error('No space left.'))
    expect(within(other()!).getByText('More')).toBeTruthy()
    expect(within(other()!).getByRole('button', { name: 'Discard' })).toBeTruthy()
  })

  it('shows no answer of another connection', async () => {
    vi.mocked(api.memoryPages).mockImplementation(async () => ({ ...structuredClone(list), instance: 'two' }))
    render(at('one'))
    expect((await screen.findByRole('alert')).textContent).toBe('This answer is from another memory.')
    expect(within(browser()).queryByRole('button', { name: '여행 계획' })).toBeNull()
  })

  it('offers a text for another connection only to copy', async () => {
    const save = saves()
    const view = await openTrip()
    write('Mine')
    view.unmount()
    render(<MemoryPages workspace="/a" memory={memory('two')} refresh={refresh}/>)
    const kept = within(screen.getByRole('group', { name: 'Text that was not saved' }))
    expect(kept.getByText('Mine')).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: /^Markdown source of/ })).toBeNull()
    fireEvent.click(kept.getByRole('button', { name: 'Discard' }))
    expect(screen.queryByText('Mine')).toBeNull()
    expect(save).not.toHaveBeenCalled()
  })

  it('creates the note of today, and goes to other days without creating them', async () => {
    const save = saves(), path = '05-daily/' + today + '.md'
    render(<MemoryPages workspace="/a" memory={memory()} refresh={refresh}/>)
    await pick('2026-12-20')
    fireEvent.click(await screen.findByRole('button', { name: 'Next day' }))
    await screen.findByText('05-daily/2026-12-21.md does not exist yet.')
    press('Previous day')
    await screen.findByRole('heading', { name: '2026-12-20', level: 3 })
    expect(save).not.toHaveBeenCalled()
    press('Today')
    await screen.findByText('Created ' + path + '.')
    expect(save).toHaveBeenCalledWith({ instance: 'one', path, content: '# ' + today + '\n\n', seen: null })
  })

  it('opens the note of today when another program has just made it', async () => {
    const path = '05-daily/' + today + '.md'
    vi.spyOn(api, 'saveMemoryPage').mockImplementation(async () => {
      stored[path] = page(path, today, 'Already here')
      throw Object.assign(new Error('Changed.'), { status: 409, page: { content: 'Already here', seen: 'x' } })
    })
    render(<MemoryPages workspace="/a" memory={memory()} refresh={refresh}/>)
    await within(browser()).findByRole('button', { name: 'Today notes' })
    press('Today')
    await screen.findByText('Already here')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('reads the workspace again when another memory is in use by now, and tells errors from missing pages', async () => {
    await openTrip()
    vi.mocked(api.memoryPage).mockRejectedValueOnce(Object.assign(new Error('Another memory is in use now.'), { status: 409 }))
    await pick('Today notes')
    expect((await screen.findByRole('alert')).textContent).toBe('Another memory is in use now.')
    expect(refresh).toHaveBeenCalledOnce()
    vi.mocked(api.memoryPage).mockRejectedValueOnce(Object.assign(new Error('No such luck, not found'), { status: 500 }))
    await pick('여행 계획')
    expect((await screen.findByRole('alert')).textContent).toBe('No such luck, not found')
    expect(screen.queryByRole('button', { name: 'Create this page' })).toBeNull()
  })

  it('offers no change in a memory that is read-only', async () => {
    list.readOnly = true
    await openTrip()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    press('Today')
    await screen.findByText(`05-daily/${today}.md does not exist yet.`)
    expect(screen.queryByRole('button', { name: 'Create this page' })).toBeNull()
  })

  it('shows a long list in parts', async () => {
    list.pages = Array.from({ length: 60 }, (_, i) => ({ path: `02-ltm/${i}.md`, title: 'Page ' + i, layer: 'ltm', updatedAt: '' }))
    render(<MemoryPages workspace="/a" memory={memory()} refresh={refresh}/>)
    await screen.findByRole('button', { name: 'Page 49' })
    expect(screen.queryByRole('button', { name: 'Page 50' })).toBeNull()
    press('Show more')
    expect(screen.getByRole('button', { name: 'Page 59' })).toBeTruthy()
  })
})

describe('memory navigation', () => {
  it('opens the single assistant composer and only a page from the requested memory instance', async () => {
    const search = vi.spyOn(api, 'search').mockResolvedValue([])
    const openSearch = vi.fn()
    const data = { settings: structuredClone(DEFAULT_SOLUM_SETTINGS), activeMemorySystem: 'memory-forest', memoryProposals: [], memoryStatuses: [memory()] } as unknown as Bootstrap
    const active = memory()
    const {rerender} = render(<MemoryView data={data} refresh={refresh} openSearch={openSearch}/>)
    expect(screen.queryByRole('searchbox', {name:'Search memory'})).toBeNull()
    expect(screen.queryByRole('button',{name:'Search records and memory'})).toBeNull()
    fireEvent.click(screen.getByRole('button', {name:'Ask Solum'}))
    expect(openSearch).toHaveBeenCalledOnce();expect(search).not.toHaveBeenCalled()
    rerender(<MemoryView data={data} refresh={refresh} page={{path:trip,instance:'stale'}}/>)
    expect(screen.queryByRole('heading', {name:'여행 계획',level:3})).toBeNull()
    rerender(<MemoryView data={data} refresh={refresh} page={{path:trip,instance:active.instance}}/>)
    await screen.findByRole('heading', { name: '여행 계획', level: 3 })
  })
})

describe('active memory structure',()=>{
  const wiki:MemoryAdapterStatus={kind:'llm-wiki',rootDir:'/wiki',fileCount:1,pendingProposals:0,currentRevision:'w',instance:'wiki-1'}
  const custom:MemoryAdapterStatus={kind:'custom:fixture',name:'Custom fixture',rootDir:'/custom',fileCount:0,pendingProposals:0,currentRevision:'c',instance:'custom-1'}
  const dataOf=(active:Bootstrap['activeMemorySystem'])=>({workspaceDir:'/synthetic',settings:structuredClone(DEFAULT_SOLUM_SETTINGS),activeMemorySystem:active,memoryProposals:[],memoryStatuses:[memory(),wiki,custom]}) as unknown as Bootstrap
  it('drops graph selection and navigation on a workspace change, even with matching instance names', async () => {
    const data = dataOf('memory-forest')
    const request = {path:trip, instance:'one'}
    const view = render(<MemoryView data={{...data,workspaceKey:'alpha'}} page={request} refresh={refresh}/>)
    await screen.findByRole('heading', {name:'여행 계획', level:3})
    press('Zoom in')
    view.rerender(<MemoryView data={{...data,workspaceKey:'beta'}} page={request} refresh={refresh}/>)
    const graph = await screen.findByRole('region', {name:'Memory graph'})
    expect(within(graph).getByText('100%')).toBeTruthy()
    expect(within(graph).queryByRole('button', {current:'page'})).toBeNull()
    expect(api.memoryPage).toHaveBeenCalledTimes(1)
  })

  it('renders only the active Forest and makes actual layer and folder branches interactive',async()=>{
    const nested='03-mtm/Projects/Research/example.md'
    stored[nested]=page(nested,'Synthetic branch page','# Synthetic branch page')
    list.pages.push({path:nested,title:'Synthetic branch page',layer:'mtm',updatedAt:''})
    const setup=vi.fn(),forestRead=vi.spyOn(api,'forest')
    render(<MemoryView data={dataOf('memory-forest')} refresh={refresh} openSettings={setup}/>)
    const hierarchy=await screen.findByRole('region',{name:'Forest layer hierarchy'})
    expect(within(hierarchy).getByRole('button',{name:'XLTM: 0 pages'})).toBeTruthy()
    expect(within(hierarchy).getByRole('button',{name:'MTM: 2 pages'})).toBeTruthy()
    expect(screen.queryByText('LLM Wiki')).toBeNull();expect(screen.queryByText('Custom fixture')).toBeNull();expect(screen.queryByText('Agent Memory Forest')).toBeNull()
    expect(forestRead).not.toHaveBeenCalled()
    fireEvent.click(within(hierarchy).getByRole('button',{name:'MTM: 2 pages'}))
    expect(within(browser()).getByText('Projects')).toBeTruthy();expect(within(browser()).getByText('Research')).toBeTruthy()
    expect(within(browser()).queryByRole('button',{name:'Today notes'})).toBeNull()
    expect(within(browser()).queryByText('Recent daily notes')).toBeNull()
    await pick('Synthetic branch page');await screen.findByRole('heading',{name:'Synthetic branch page',level:3})
    fireEvent.click(within(hierarchy).getByRole('button',{name:'All layers'}))
    await pick('여행 계획');await screen.findByRole('heading',{name:'여행 계획',level:3})
    const connections=screen.getByRole('region',{name:'Page connections'})
    expect(within(connections).getByText('Unresolved links: 1')).toBeTruthy()
    expect(within(connections).getByRole('button',{name:'Open backlink page Today notes'})).toBeTruthy()
    fireEvent.click(within(connections).getByRole('button',{name:'Open linked page Today notes'}))
    await screen.findByRole('heading',{name:'Today notes',level:3})
    expect(vi.mocked(api.memoryPage).mock.calls.every(([instance])=>instance==='one')).toBe(true)
    fireEvent.click(screen.getByRole('button',{name:'Memory settings'}));expect(setup).toHaveBeenCalledOnce()
  })
  it('bounds actual backlink nodes, deduplicates paths and exposes accessible named graph controls',async()=>{
    const original=stored[trip]!.backlinks[0]!
    const extra=Array.from({length:7},(_,i)=>({path:`02-ltm/fixture-${i}.md`,title:`Fixture source ${i}`,layer:'ltm' as const,line:1,excerpt:'Synthetic link'}))
    stored[trip]!.backlinks=[original,{...original,line:8},...extra];stored[trip]!.backlinkCount=9
    const view=await openTrip()
    const graph=screen.getByRole('region',{name:'Page connections'})
    expect(within(graph).getAllByRole('button',{name:/^Open backlink page/})).toHaveLength(6)
    expect(within(graph).getAllByRole('button',{name:'Open backlink page Today notes'})).toHaveLength(1)
    expect(within(graph).getByRole('button',{name:'Open linked page Today notes'})).toBeTruthy()
    expect(within(screen.getByRole('complementary',{name:'Backlinks'})).getAllByRole('button')).toHaveLength(9)
    const originalCanvas=HTMLCanvasElement.prototype.getContext;HTMLCanvasElement.prototype.getContext=(()=>null) as never
    try{const result=await axe.run(view.container,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']},rules:{'color-contrast':{enabled:false}}});expect(result.violations.map(item=>item.id)).toEqual([])}
    finally{HTMLCanvasElement.prototype.getContext=originalCanvas}
  })
  it('switching to Wiki or a custom system shows only its own reported folders, no Forest layer map',async()=>{
    vi.mocked(api.memoryPages).mockImplementation(async instance=>instance===wiki.instance?{instance,readOnly:false,listed:true,pages:[{path:'topics/Research/Only wiki.md',title:'Only wiki page',layer:'wiki',updatedAt:''}],dailyNotes:[],dailyFolder:'topics'}:instance===custom.instance?{instance,readOnly:true,listed:false,pages:[],dailyNotes:[],dailyFolder:''}:{...structuredClone(list),instance})
    const view=render(<MemoryView data={dataOf('memory-forest')} refresh={refresh}/>)
    await screen.findByRole('region',{name:'Forest layer hierarchy'})
    view.rerender(<MemoryView data={dataOf('llm-wiki')} refresh={refresh}/>)
    const folders=await screen.findByRole('group',{name:'Pages by folder'});expect(await within(folders).findByRole('button',{name:'Only wiki page'})).toBeTruthy()
    expect(screen.queryByRole('region',{name:'Forest layer hierarchy'})).toBeNull();expect(screen.queryByText('Memory Forest')).toBeNull()
    const graph=within(screen.getByRole('region',{name:'Memory graph'}))
    expect(graph.getByRole('button',{name:'Open page Only wiki page'})).toBeTruthy()
    expect(graph.queryByRole('button',{name:'Open page 여행 계획'})).toBeNull()
    expect(within(folders).getByText('Research')).toBeTruthy();expect(within(folders).queryByRole('button',{name:'여행 계획'})).toBeNull()
    view.rerender(<MemoryView data={dataOf('custom:fixture')} refresh={refresh}/>)
    await screen.findByText('This memory does not list its pages. Open a page from search.')
    expect(screen.queryByRole('region',{name:'Memory graph'})).toBeNull()
    expect(screen.queryByText('Only wiki page')).toBeNull();expect(screen.queryByText('LLM Wiki')).toBeNull();expect(screen.queryByRole('region',{name:'Forest layer hierarchy'})).toBeNull()
    expect(vi.mocked(api.memoryPages).mock.calls.map(([instance])=>instance)).toEqual(['one','wiki-1','custom-1'])
  })
  it('does not carry a prior engine save status or late result into another active memory',async()=>{
    const forest=dataOf('memory-forest')
    const proposal:Bootstrap['memoryProposals'][number]={id:'p-qa',system:'memory-forest',path:'05-daily/synthetic.md',layer:'daily',content:'QA only',mode:'replace',baseRevision:'r1',authorModel:'fixture',provenance:'user_direct',evidenceRefs:[],status:'pending',createdAt:new Date().toISOString()}
    forest.memoryProposals=[proposal]
    const commit=vi.spyOn(api,'commit').mockImplementation(async()=>({} as Awaited<ReturnType<typeof api.commit>>))
    const view=render(<MemoryView data={forest} refresh={refresh}/>)
    fireEvent.click(screen.getByRole('button',{name:'Approve & Commit'}));await screen.findByText('Saved 05-daily/synthetic.md.')
    view.rerender(<MemoryView data={dataOf('llm-wiki')} refresh={refresh}/>);expect(screen.queryByText('Saved 05-daily/synthetic.md.')).toBeNull()
    view.rerender(<MemoryView data={forest} refresh={refresh}/>);expect(screen.queryByText('Saved 05-daily/synthetic.md.')).toBeNull()
    let resolve!:()=>void;commit.mockImplementationOnce(()=>new Promise(r=>{resolve=()=>r({} as Awaited<ReturnType<typeof api.commit>>) }))
    fireEvent.click(screen.getByRole('button',{name:'Approve & Commit'}));view.rerender(<MemoryView data={dataOf('llm-wiki')} refresh={refresh}/>)
    await act(async()=>resolve());expect(screen.queryByText('Saved 05-daily/synthetic.md.')).toBeNull()
    view.rerender(<MemoryView data={forest} refresh={refresh}/>);expect(screen.queryByText('Saved 05-daily/synthetic.md.')).toBeNull()
  })
  it('shows authors only from the real dated-entry receipt and opens that page',async()=>{
    const data=dataOf('memory-forest'),now=new Date().toISOString()
    vi.spyOn(api,'recentMemory').mockResolvedValue({system:'memory-forest',instance:'one',revision:'r1',readAt:now,changed:false,incomplete:false,truncated:false,authors:['fixture-agent'],entries:[{date:today,title:'Reported entry',path:trip,layer:'mtm',excerpt:'Synthetic dated receipt',authors:['fixture-agent']}]})
    render(<MemoryView data={data} refresh={refresh}/>)
    const disclosure=screen.getByText(/Timeline of the last/).closest('details')!;disclosure.open=true;fireEvent(disclosure,new Event('toggle'))
    await screen.findByRole('button',{name:'Reported entry'});expect(screen.getAllByText('fixture-agent').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button',{name:'Reported entry'}));await screen.findByRole('heading',{name:'여행 계획',level:3})
    expect(vi.mocked(api.memoryPage)).toHaveBeenCalledWith('one',trip)
  })
})

describe('memory graph', () => {
  async function mount() {
    render(<MemoryPages workspace="/a" memory={memory()} refresh={refresh}/>)
    return screen.findByRole('region', { name:'Memory graph' })
  }

  it('starts with real directed links without prefetching any page, and respects edits while following them', async () => {
    list.graph = { edges:[[0,1], [0,1], [1,0], [1,1], [0,88]], truncated:false }
    const graph = await mount()
    const buttons = within(graph)
    expect(api.memoryPage).not.toHaveBeenCalled()
    expect(graph.querySelectorAll('path[marker-end]')).toHaveLength(2)
    fireEvent.click(graph.querySelector('path[marker-end]')!)
    expect(api.memoryPage).toHaveBeenCalledWith('one', notes)
    await screen.findByRole('heading', { name:'Today notes', level:3 })
    write('keep this')
    fireEvent.click(buttons.getByRole('button', { name:'Open page 여행 계획' }))
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    press('Keep writing')
    expect(field().value).toBe('keep this')
    expect(api.memoryPage).toHaveBeenCalledTimes(1)
    fireEvent.click(buttons.getByText('Page links (2)'))
    fireEvent.click(buttons.getByRole('button', { name:'Open the link from Today notes to 여행 계획' }))
    press('Discard')
    await screen.findByRole('heading', { name:'여행 계획', level:3 })
    expect(buttons.getByRole('button', { name:'Open page 여행 계획' }).getAttribute('aria-current')).toBe('page')
  })

  it('filters the graph and list together, keeps disconnected pages, and zooms independently of the reader', async () => {
    list.graph = { edges:[[0,1]], truncated:false }
    const graph = await mount()
    press('Zoom in')
    expect(within(graph).getByText('125%')).toBeTruthy()
    press('Reset zoom')
    expect(within(graph).getByText('100%')).toBeTruthy()
    press('MTM: 1 pages')
    expect(graph.querySelector('path[marker-end]')).toBeNull()
    expect(within(graph).queryByRole('button',{name:'Open page Today notes'})).toBeNull()
    expect(within(browser()).queryByText('Today notes')).toBeNull()
    press('All layers')
    fireEvent.change(screen.getByRole('searchbox', { name:'Filter pages' }), {target:{value:'2026-12-20'}})
    expect(within(graph).getByRole('button',{name:'Open page 2026-12-20'})).toBeTruthy()
    expect(within(graph).queryByRole('button',{name:'Open page 여행 계획'})).toBeNull()
    expect(graph.querySelector('path[marker-end]')).toBeNull()
    press('All layers')
    expect(graph.querySelectorAll('path[marker-end]')).toHaveLength(1)
    expect(api.memoryPage).not.toHaveBeenCalled()
  })

  it('narrows the graph and the reader to an exact folder prefix', async () => {
    list.pages = [
      {path:'docs/A.md', title:'Alpha', layer:'wiki'},
      {path:'docs-old/B.md', title:'Beta', layer:'wiki'},
      {path:'Index.md', title:'Index', layer:'wiki'},
    ]
    list.dailyNotes = []
    render(<MemoryPages workspace="/a" memory={{...memory(),kind:'llm-wiki'}} refresh={refresh}/>)
    const graph = within(await screen.findByRole('region', {name:'Memory graph'}))
    fireEvent.click(graph.getByRole('button', {name:'docs: 1 pages'}))
    expect(graph.getByRole('button', {name:'Open page Alpha'})).toBeTruthy()
    expect(screen.queryByText('Beta')).toBeNull()
    expect(screen.queryByText('Index')).toBeNull()
    fireEvent.click(graph.getByRole('button', {name:'All pages'}))
    expect(graph.getByRole('button', {name:'Open page Beta'})).toBeTruthy()
    expect(graph.getByRole('button', {name:'Open page Index'})).toBeTruthy()
  })

  it('does not invent a page or link for a new empty memory', async () => {
    list.pages = []; list.dailyNotes = []
    const graph = await mount()
    expect(within(graph).getByText('Start with Today to add your first page.')).toBeTruthy()
    expect(graph.querySelector('path[marker-end]')).toBeNull()
    expect(within(graph).queryByRole('button',{name:/^Open page/})).toBeNull()
    expect(api.memoryPage).not.toHaveBeenCalled()
  })

  it('bounds dense networks and keeps the chosen page and its real neighbors in view', () => {
    const pages = Array.from({length:10_000}, (_, i) => ({path:'04-stm/' + i + '.md', title:'A'.repeat(500), layer:'stm' as const}))
    const edges:[number,number][] = []
    for (let i=0; i<64; i++) for (let j=0; j<64; j++) edges.push([i,j])
    const data = {...list, pages, graph:{edges, truncated:false}}
    const selected = page(pages.at(-1)!.path, 'End', '', { links:[link('[[last]]','Last',pages.at(-2)!.path)] })
    for (const width of [360, 720, 1080]) {
      const graph = memoryGraph(data, pages, true, selected, width)
      expect(graph.nodes.length).toBeLessThanOrEqual(24)
      expect(graph.edges.length).toBeLessThanOrEqual(32)
      expect(graph.truncated).toBe(true)
      expect(graph.edges[0]!.from.page.path).toBe(selected.path)
      expect(graph.edges[0]!.to.page.path).toBe(pages.at(-2)!.path)
      for (const edge of graph.edges) expect(linkLine(edge)).not.toMatch(/NaN|Infinity/)
      for (const node of graph.nodes) {
        expect(node.x - graph.labelWidth / 2).toBeGreaterThanOrEqual(0)
        expect(node.x + graph.labelWidth / 2).toBeLessThanOrEqual(width)
        expect(node.y + 52).toBeLessThanOrEqual(graph.height)
      }
    }
  })
})

describe('the menu of a memory page', () => {
  let stop: (() => void) | undefined
  beforeEach(() => {
    list.versions = 'kept'
    stop = installContextMenu({ development: false, onRefresh: vi.fn() })
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false }
  })
  afterEach(() => { stop?.(); stop = undefined })
  const rightClick = (element: Element) => { const event = createEvent.contextMenu(element, { clientX: 1, clientY: 2 }); fireEvent(element, event); return event }

  it('offers Open, Copy link, Rename and Move to trash, and changes the heading of the page', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<><ContextMenuLayer/><MemoryPages workspace="/a" memory={memory()} refresh={refresh}/></>)
    const item = await within(browser()).findByRole('button', { name: '여행 계획' })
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
    fireEvent.click(within(browser()).getByRole('button', { name: '여행 계획' }))
    await screen.findByRole('heading', { name: '새 제목', level: 3 })
    const remove = vi.spyOn(api, 'deleteMemoryPage').mockResolvedValue({ path: trip, revision: 'rev-1' })
    rightClick(within(browser()).getByRole('button', { name: '여행 계획' })); fireEvent.click(screen.getByRole('menuitem', { name: 'Move to trash' }))
    await waitFor(() => expect(remove).toHaveBeenCalledWith({ instance: 'one', path: trip, seen: stored[trip]!.seen }))
    await screen.findByText('“여행 계획” is deleted.')
    expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy()
  })

  it('does not offer to trash a page that its memory keeps itself, and opens the page on Open', async () => {
    list.versions = 'plugin'
    render(<><ContextMenuLayer/><MemoryPages workspace="/a" memory={memory()} refresh={refresh}/></>)
    const item = await within(browser()).findByRole('button', { name: '여행 계획' })
    rightClick(item)
    expect(screen.getByRole('menuitem', { name: 'Move to trash' }).getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open' }))
    await screen.findByRole('heading', { name: '여행 계획', level: 3 })
  })
})
