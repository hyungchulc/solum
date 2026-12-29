// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RepriseImportState } from '../../../packages/core/src/types'
import { api } from './api'
import { RepriseImport } from './components/RepriseImport'

const state = (more: Partial<RepriseImportState> = {}, report: Partial<RepriseImportState['report']> = {}): RepriseImportState => ({
  id: 'job', running: false, step: 'reading', withFiles: true, problems: 0, ...more,
  report: { sourcePath: '/r', scanned: 0, imported: 0, filteredByExcludeApps: 0, indexedInMemory: 0, errors: [], ...report },
})
const refresh = vi.fn(async () => undefined)
const show = async () => { render(<RepriseImport status={{ enabled: false, note: '' } as never} refresh={refresh as never}/>); await act(async () => undefined) }
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

beforeEach(() => { vi.useFakeTimers(); refresh.mockClear() })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })

describe('the import from Reprise', () => {
  it('sends the recovery key once and forgets it, also when the import fails, and brings files only when asked to', async () => {
    vi.spyOn(api, 'repriseImport').mockResolvedValue(null)
    const start = vi.spyOn(api, 'startRepriseImport').mockRejectedValueOnce(new Error('typing mistake')).mockResolvedValue(state())
    await show()
    const key = screen.getByLabelText('Recovery key, if the library is encrypted') as HTMLInputElement
    expect(key.type).toBe('password')
    fireEvent.change(screen.getByLabelText('Reprise export path'), { target: { value: ' /r ' } })
    fireEvent.change(key, { target: { value: ' R1-A ' } })
    await press('Import')
    expect([start.mock.calls[0]![0], key.value]).toEqual([{ sourcePath: '/r', recoveryKey: 'R1-A', withFiles: false, language: 'en' }, ''])
    expect(screen.getByText('typing mistake')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox'))
    await press('Import')
    expect(start.mock.calls[1]![0]).toEqual({ sourcePath: '/r', withFiles: true, language: 'en' })
  })

  it('shows one that is running already, stops it, and brings what came to the other views', async () => {
    const look = vi.spyOn(api, 'repriseImport').mockResolvedValue(state({ running: true, step: 'opening' }))
    await show()
    expect(screen.getByRole('status').textContent).toBe('Opening the library…')
    expect(screen.getByRole('progressbar').hasAttribute('value')).toBe(false)
    expect((screen.getByRole('button', { name: 'Importing…' }) as HTMLButtonElement).disabled).toBe(true)
    look.mockResolvedValue(state({ running: true, problems: 70 }, { scanned: 30, total: 120, secretsRemoved: 3, pictures: 20, bytes: 5_000_000, errors: ['moments row 1: gone'] }))
    await later(1000)
    const bar = screen.getByRole('progressbar') as HTMLProgressElement
    expect([bar.value, bar.max]).toEqual([30, 120])
    expect(screen.getByText(/Keys and passwords removed: 3 · Pictures: 20/)).toBeTruthy()
    expect(screen.getByText('And 69 more like these.')).toBeTruthy()
    expect(refresh).not.toHaveBeenCalled()

    const ended = state({}, { scanned: 40, inMovies: 12, stopped: true })
    vi.spyOn(api, 'stopRepriseImport').mockResolvedValue(ended)
    look.mockResolvedValue(ended)
    await press('Stop')
    expect(api.stopRepriseImport).toHaveBeenCalledWith('job')
    expect(screen.getByRole('status').textContent).toContain('goes on from there')
    expect(screen.getByText(/12 older pictures are in movies/)).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
    const asked = look.mock.calls.length
    await later(20_000)
    expect(look.mock.calls.length).toBe(asked)
    expect(refresh).toHaveBeenCalled()
  })

  it('refreshes the rest when it ends by itself, says why it failed, and goes on asking when solumd does not answer', async () => {
    const look = vi.spyOn(api, 'repriseImport').mockResolvedValue(state({ running: true }))
    await show()
    look.mockRejectedValueOnce(new Error('no answer'))
    await later(1000)
    expect(screen.getByText('no answer')).toBeTruthy()
    const key = 'This library of Reprise is damaged, or it is not one.'
    look.mockResolvedValue(state({ error: key, errorText: { key } }))
    await later(5000)
    expect(screen.queryByText('no answer')).toBeNull()
    expect(screen.getByText(key)).toBeTruthy()
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})
