// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Api, MemoryAdapterStatus, MemoryPageList } from './api'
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

it('says that the search in the timeline can miss something while new records are indexed, and only then', async () => {
  const searchRecords = vi.fn().mockResolvedValueOnce({ hits: [], indexing: 41_000 }).mockResolvedValue({ hits: [] })
  render(<WorkspaceApi value={{ searchRecords } as unknown as Api}><TimelineSearch go={vi.fn()}/></WorkspaceApi>)
  fireEvent.click(screen.getByRole('button', { name: 'Find a moment' }))
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'heron' } })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  await settle()
  expect(screen.getByText(/41000 left\), so some can be missing here/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  await settle()
  expect(screen.getByText('No capture has “heron”.')).toBeTruthy()
  expect(screen.queryByText(/missing here/)).toBeNull()
})
