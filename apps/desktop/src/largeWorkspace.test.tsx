// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api, LocalSearchSnapshot, MemoryAdapterStatus, MemoryPageList } from './api'
import { MemoryPages } from './components/MemoryPages'
import { TimelineSearch } from './components/TimelineSearch'
import { WorkspaceApi } from './workspace'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { cleanup(); vi.useRealTimers() })
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

it('lists the pages of a large memory by their file names and puts the titles in as they are read', async () => {
  const list = (title: string, reading?: number): MemoryPageList => ({ instance: 'one', readOnly: false, listed: true, versions: 'kept', dailyNotes: [], dailyFolder: '05-daily', pages: [{ path: '03-mtm/plan-7.md', title, layer: 'mtm' }], ...(reading && { reading }) })
  const memoryPages = vi.fn().mockResolvedValueOnce(list('plan-7', 5_000)).mockResolvedValueOnce(list('plan-7', 120)).mockResolvedValue(list('Trip to Busan'))
  const deletedMemoryPages = vi.fn().mockResolvedValue({ instance: 'one', pages: [] })
  const api = new Proxy({ memoryPages }, { get: (own, name) => (own as Record<string | symbol, unknown>)[name] ?? deletedMemoryPages }) as unknown as Api
  const view = render(<WorkspaceApi value={api}><MemoryPages workspace="fixture" memory={{ kind: 'memory-forest', instance: 'one' } as MemoryAdapterStatus} refresh={async () => {}}/></WorkspaceApi>)
  await settle()
  expect(memoryPages).toHaveBeenLastCalledWith('one', true)
  expect(screen.getByRole('button', { name: 'plan-7' })).toBeTruthy()
  expect(screen.getByText(/5000 pages are listed by their file names/)).toBeTruthy()
  await settle(1_000)
  expect(screen.getByText(/120 pages are listed by their file names/)).toBeTruthy()
  await settle(1_000)
  expect(screen.getByRole('button', { name: 'Trip to Busan' })).toBeTruthy()
  expect(screen.queryByText(/listed by their file names/)).toBeNull()
  await settle(10_000)
  // Everything is there, so it asks no more.
  expect(memoryPages).toHaveBeenCalledTimes(3)
  view.unmount()
})

it('stops asking for titles when the view is closed', async () => {
  const memoryPages = vi.fn().mockResolvedValue({ instance: 'one', readOnly: false, listed: true, dailyNotes: [], dailyFolder: '05-daily', pages: [], reading: 9 })
  const api = new Proxy({ memoryPages }, { get: (own, name) => (own as Record<string | symbol, unknown>)[name] ?? vi.fn().mockResolvedValue({ instance: 'one', pages: [] }) }) as unknown as Api
  const view = render(<WorkspaceApi value={api}><MemoryPages workspace="fixture" memory={{ kind: 'memory-forest', instance: 'one' } as MemoryAdapterStatus} refresh={async () => {}}/></WorkspaceApi>)
  await settle()
  view.unmount()
  await settle(10_000)
  expect(memoryPages).toHaveBeenCalledTimes(1)
})

it('says that a search can miss something while new records are indexed, and only then', async () => {
  const found: LocalSearchSnapshot = { sessionId: '12345678-1234-4234-8234-123456789abc', workspaceKey: 'fixture', query: 'heron', filters: {}, records: [], memory: { hits: [], skipped: true }, createdAt: '2026-12-31T00:00:00.000Z' }
  const createLocalSearch = vi.fn().mockResolvedValueOnce({ ...found, indexing: 41_000 }).mockResolvedValue(found)
  render(<WorkspaceApi value={{ createLocalSearch } as unknown as Api}><TimelineSearch workspaceKey="fixture" onHandoff={vi.fn()} onCapture={vi.fn()}/></WorkspaceApi>)
  fireEvent.click(screen.getByRole('button', { name: 'Search records and memory' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Search records and memory' }), { target: { value: 'heron' } })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  await settle()
  expect(screen.getByRole('status').textContent).toMatch(/41000 left\), so some can be missing here/)
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  await settle()
  expect(screen.queryByRole('status')).toBeNull()
})
