// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, type MemoryPage, type MemoryPageList } from './api'
import { MemoryPages } from './components/MemoryPages'
import { MemoryView } from './components/MemoryView'
import { dayKey } from './components/ui'
import { initializeI18n } from './i18n'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import type { Bootstrap } from './api'

const today = dayKey(new Date())

const list = (): MemoryPageList => ({
  system: 'memory-forest', readOnly: false, listed: true, revision: 'r1',
  pages: [
    { path: '03-mtm/여행 계획.md', title: '여행 계획', layer: 'mtm' },
    { path: '04-stm/today.md', title: 'Today notes', layer: 'stm' },
    { path: '05-daily/2026-12-20.md', title: '2026-12-20', layer: 'daily' },
  ],
  dailyNotes: [{ date: '2026-12-20', path: '05-daily/2026-12-20.md', title: '2026-12-20' }],
})

const pages: Record<string, MemoryPage> = {
  '03-mtm/여행 계획.md': {
    path: '03-mtm/여행 계획.md', title: '여행 계획', layer: 'mtm', revision: 'r1', totalLines: 4, system: 'memory-forest', readOnly: false, listed: true,
    content: '# 여행 계획\n\n<script>alert(1)<\/script>\n\nSee [[Today notes]] and [[없는 곳]].\n',
    links: [
      { kind: 'wiki', raw: '[[Today notes]]', target: 'Today notes', label: 'Today notes', line: 4, path: '04-stm/today.md', suggestedPath: '03-mtm/Today notes.md' },
      { kind: 'wiki', raw: '[[없는 곳]]', target: '없는 곳', label: '없는 곳', line: 4, path: null, suggestedPath: '03-mtm/없는 곳.md' },
    ],
    backlinks: [{ path: '04-stm/today.md', title: 'Today notes', layer: 'stm', line: 3, excerpt: 'Plan: [[여행 계획]]' }],
  },
  '04-stm/today.md': {
    path: '04-stm/today.md', title: 'Today notes', layer: 'stm', revision: 'r1', totalLines: 3, system: 'memory-forest', readOnly: false, listed: true,
    content: '# Today notes\n\nPlan: [[여행 계획]]\n',
    links: [{ kind: 'wiki', raw: '[[여행 계획]]', target: '여행 계획', label: '여행 계획', line: 2, path: '03-mtm/여행 계획.md', suggestedPath: '' }],
    backlinks: [],
  },
}

beforeEach(() => {
  vi.clearAllMocks()
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  localStorage.clear(); act(() => initializeI18n().setPreference('en'))
  vi.spyOn(api, 'memoryPages').mockImplementation(async () => list())
  vi.spyOn(api, 'memoryPage').mockImplementation(async (path) => {
    const found = pages[path] ?? (path.startsWith('05-daily/') ? { ...pages['04-stm/today.md']!, path, title: path.slice(9, -3), layer: 'daily' as const, links: [], content: '# ' + path.slice(9, -3) } : undefined)
    if (!found) throw new Error('ENOENT: no such memory page, ' + path)
    return structuredClone(found)
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const openTrip = async () => {
  render(<MemoryPages version="v1" onChanged={async () => {}}/>)
  fireEvent.click(await screen.findByRole('button', { name: '여행 계획' }))
  await screen.findByRole('heading', { name: '여행 계획', level: 2 })
}

describe('Memory page reader', () => {
  it('reads a page, keeps raw HTML as text, and follows wikilinks and backlinks', async () => {
    await openTrip()
    expect(document.querySelector('script')).toBeNull()
    expect(screen.getByText('<script>alert(1)<\/script>')).toBeTruthy()
    const backlinks = screen.getByRole('complementary', { name: 'Backlinks' })
    expect(within(backlinks).getByText('Plan: [[여행 계획]]')).toBeTruthy()
    fireEvent.click(within(screen.getByRole('article')).getByRole('button', { name: 'Today notes' }))
    await waitFor(() => expect(api.memoryPage).toHaveBeenCalledWith('04-stm/today.md'))
    fireEvent.click(await within(screen.getByRole('article')).findByRole('button', { name: '여행 계획' }))
    await screen.findByRole('heading', { name: '여행 계획', level: 2 })
    fireEvent.click(within(screen.getByRole('complementary', { name: 'Backlinks' })).getByRole('button'))
    await waitFor(() => expect(api.memoryPage).toHaveBeenLastCalledWith('04-stm/today.md'))
  })

  it('shows a missing link and creates that page', async () => {
    const save = vi.spyOn(api, 'saveMemoryPage').mockResolvedValue({ saved: true, unchanged: false, path: '03-mtm/없는 곳.md', created: true })
    await openTrip()
    const missing = screen.getByRole('button', { name: '없는 곳' })
    expect(missing.className).toContain('missing')
    fireEvent.click(missing)
    fireEvent.click(await screen.findByRole('button', { name: 'Create this page' }))
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ path: '03-mtm/없는 곳.md', createOnly: true })))
  })

  it('edits and saves a page, and does not save while Korean text is being composed', async () => {
    const save = vi.spyOn(api, 'saveMemoryPage').mockResolvedValue({ saved: true, unchanged: false, path: '03-mtm/여행 계획.md', revision: 'r2' })
    await openTrip()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    const editor = screen.getByRole('textbox', { name: 'Markdown source of 03-mtm/여행 계획.md' })
    fireEvent.change(editor, { target: { value: '# 여행 계획\n\n부산\n' } })
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true, isComposing: true })
    fireEvent.keyDown(editor, { key: 'Enter', keyCode: 229 })
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: 'Markdown source of 03-mtm/여행 계획.md' })).toBeTruthy()
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true })
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ path: '03-mtm/여행 계획.md', content: '# 여행 계획\n\n부산\n', baseRevision: 'r1' })))
  })

  it('tells the user when a save waits for approval', async () => {
    vi.spyOn(api, 'saveMemoryPage').mockResolvedValue({ saved: false, unchanged: false, path: '03-mtm/여행 계획.md', proposal: { id: 'p1' } as never })
    await openTrip()
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Markdown source of 03-mtm/여행 계획.md' }), { target: { value: '# changed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Sent to the approval queue. 03-mtm/여행 계획.md changes after you approve it.')
  })

  it('opens today with the local date and lists recent daily notes', async () => {
    const daily = vi.spyOn(api, 'dailyNote').mockResolvedValue({ saved: true, unchanged: false, created: true, path: '05-daily/' + today + '.md', date: today, previous: '', next: '', dailyNotes: [] })
    render(<MemoryPages version="v1" onChanged={async () => {}}/>)
    expect(await screen.findByRole('button', { name: '2026-12-20' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Today' }))
    await waitFor(() => expect(daily).toHaveBeenCalledWith(today))
    await screen.findByText('Created the daily note for ' + today + '.')
    expect(screen.getByRole('button', { name: 'Previous day' })).toBeTruthy()
  })
})

describe('Memory search hits', () => {
  it('open the page they point to', async () => {
    vi.spyOn(api, 'search').mockResolvedValue([{ path: '03-mtm/여행 계획.md', title: '여행 계획', layer: 'mtm', line: 1, excerpt: '본문', score: 1, system: 'memory-forest' }])
    const data = {
      settings: structuredClone(DEFAULT_SOLUM_SETTINGS), activeMemorySystem: 'memory-forest', memoryProposals: [],
      memoryStatuses: [{ kind: 'memory-forest', rootDir: '/m', fileCount: 3, pendingProposals: 0, currentRevision: 'r1' }],
    } as unknown as Bootstrap
    render(<MemoryView data={data} refresh={async () => {}}/>)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search memory' }), { target: { value: '여행' } })
    fireEvent.click(await screen.findByRole('button', { name: '여행 계획' }))
    await screen.findByRole('heading', { name: '여행 계획', level: 2 })
  })
})
