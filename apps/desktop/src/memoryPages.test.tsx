// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, type Bootstrap, type MemoryAdapterStatus, type MemoryPage, type MemoryPageList } from './api'
import { MemoryPages, memoryDrafts } from './components/MemoryPages'
import { MemoryView } from './components/MemoryView'
import { dayKey } from './components/ui'
import { initializeI18n } from './i18n'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'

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

describe('memory search hits', () => {
  it('open the page they point to', async () => {
    vi.spyOn(api, 'search').mockResolvedValue([{ path: trip, title: '여행 계획', layer: 'mtm', line: 1, excerpt: '본문', score: 1, system: 'memory-forest' }])
    const data = { settings: structuredClone(DEFAULT_SOLUM_SETTINGS), activeMemorySystem: 'memory-forest', memoryProposals: [], memoryStatuses: [memory()] } as unknown as Bootstrap
    render(<MemoryView data={data} refresh={refresh}/>)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search memory' }), { target: { value: '여행' } })
    await screen.findByText('본문')
    fireEvent.click(screen.getAllByRole('button', { name: '여행 계획' }).at(-1)!)
    await screen.findByRole('heading', { name: '여행 계획', level: 3 })
  })
})
