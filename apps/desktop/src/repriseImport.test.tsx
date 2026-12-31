// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RepriseFramesSize, RepriseImportState, RepriseSize } from '../../../packages/core/src/types'
import { api } from './api'
import { RepriseImport } from './components/RepriseImport'

const state = (more: Partial<RepriseImportState> = {}, report: Partial<RepriseImportState['report']> = {}): RepriseImportState => ({
  id: 'job', running: false, what: 'library', step: 'reading', withFiles: true, problems: 0, ...more,
  report: { sourcePath: '/r', scanned: 0, imported: 0, filteredByExcludeApps: 0, indexedInMemory: 0, errors: [], ...report },
})
const sizeOf = (more: Partial<RepriseSize> = {}): RepriseSize => ({
  encrypted: true, libraryBytes: 2_000_000, pictures: { count: 1200, bytes: 6_000_000_000 }, recordings: { count: 3, bytes: 90_000_000 }, movies: { count: 0, bytes: 0 },
  here: 0, unread: false, needs: { text: 4_200_000, files: 6_600_000_000 }, freeBytes: 5_000_000_000, ...more,
})
const refresh = vi.fn(async () => undefined)
const show = async () => { render(<RepriseImport status={{ enabled: false, note: '' } as never} refresh={refresh as never}/>); await act(async () => undefined) }
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })

beforeEach(() => { vi.useFakeTimers(); refresh.mockClear(); vi.spyOn(api, 'repriseFrames').mockResolvedValue({ left: false, here: false }) })
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers() })

describe('the import from Reprise', () => {
  it('sends the recovery key once and forgets it, also when the import fails, and brings files only when asked to', async () => {
    vi.spyOn(api, 'repriseImport').mockResolvedValue(null)
    vi.spyOn(api, 'repriseSize').mockResolvedValue(sizeOf())
    const start = vi.spyOn(api, 'startRepriseImport').mockRejectedValueOnce(new Error('typing mistake')).mockResolvedValue(state())
    await show()
    const key = screen.getByLabelText('Recovery key, if the library is encrypted') as HTMLInputElement
    expect(key.type).toBe('password')
    fireEvent.change(screen.getByLabelText('Reprise export path'), { target: { value: ' /r ' } })
    fireEvent.change(key, { target: { value: ' R1-A ' } })
    await press('See how much it is')
    await press('Import')
    expect([start.mock.calls[0]![0], key.value]).toEqual([{ sourcePath: '/r', recoveryKey: 'R1-A', withFiles: false, language: 'en' }, ''])
    expect(screen.getByText('typing mistake')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox'))
    await press('See how much it is')
    await press('Import')
    expect(start.mock.calls[1]![0]).toEqual({ sourcePath: '/r', withFiles: true, language: 'en' })
  })

  it('shows how much it is and whether it fits before anything can be imported, and looks again for another path', async () => {
    vi.spyOn(api, 'repriseImport').mockResolvedValue(null)
    const look = vi.spyOn(api, 'repriseSize').mockResolvedValue(sizeOf({ here: 7, unread: true, movies: { count: 2, bytes: 70_000_000 } })), start = vi.spyOn(api, 'startRepriseImport')
    await show()
    const go = () => screen.getByRole('button', { name: 'Import' }) as HTMLButtonElement, path = screen.getByLabelText('Reprise export path')
    fireEvent.change(path, { target: { value: ' /r ' } })
    expect(go().disabled).toBe(true)
    // Enter looks, and never imports.
    await act(async () => { fireEvent.submit(path.closest('form')!) })
    expect([look.mock.calls, start.mock.calls.length, go().disabled]).toEqual([[['/r']], 0, false])
    const shown = () => screen.getByRole('group', { name: 'What an import would bring' }).textContent!
    expect(shown()).toMatch(/Pictures of the screen: 1,200, 6 GB\. Recordings: 3, 90 MB\. They are counted by their names/)
    expect(shown()).toMatch(/How many screens and transcripts are in it is known only once.*Not counted are 7 files.*Movies of old screens: 2, 70 MB.*A folder could not be looked at/)
    // Each choice has its own need.
    expect(shown()).toContain('It needs up to 4.2 MB, and 5 GB are free')
    fireEvent.click(screen.getByRole('checkbox'))
    expect(shown()).toContain('It does not fit: it needs up to 6.6 GB, and only 5 GB are free')

    fireEvent.change(path, { target: { value: '/other' } })
    expect([screen.queryByRole('group', { name: 'What an import would bring' }), go().disabled]).toEqual([null, true])
    look.mockRejectedValueOnce(new Error('No library of Reprise was found there.'))
    await press('See how much it is')
    expect([screen.getByRole('alert').textContent, go().disabled]).toEqual(['No library of Reprise was found there.', true])
    look.mockResolvedValue(sizeOf({ encrypted: false, screens: 1500, transcripts: 3, freeBytes: null }))
    await press('See how much it is')
    expect(shown()).toMatch(/Screens: 1,500\. Transcripts: 3\..*How much is free on the drive of your workspace is not known/)
    expect(shown()).not.toContain('counted by their names')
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
    expect(screen.getByText(/12 older pictures are only in the movies/)).toBeTruthy()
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

  describe('the full-size pictures of old screens', () => {
    const framesOf = (more: Partial<RepriseFramesSize> = {}): RepriseFramesSize => ({ count: 1200, gone: 0, movies: { count: 3, bytes: 90_000_000 }, bytes: 1_500_000_000, needs: 2_100_000_000, freeBytes: 9_000_000_000, ...more })
    const group = () => screen.queryByRole('group', { name: 'Full-size pictures of old screens' })
    const bring = () => screen.getByRole('button', { name: 'Bring full-size pictures' }) as HTMLButtonElement

    it('says nothing without such screens, and that a Mac is needed where no movie can be read', async () => {
      vi.spyOn(api, 'repriseImport').mockResolvedValue(null)
      await show()
      expect(group()).toBeNull()
      cleanup()
      vi.mocked(api.repriseFrames).mockResolvedValue({ left: true, here: false })
      await show()
      expect(group()!.textContent).toMatch(/only the Solum app on a Mac can read\. Keep the folder of Reprise/)
      expect(screen.queryByRole('button', { name: 'See how much they are' })).toBeNull()
    })

    it('shows how much they are first, brings no more than that, and forgets the key', async () => {
      vi.mocked(api.repriseFrames).mockResolvedValue({ left: true, here: true })
      vi.spyOn(api, 'repriseImport').mockResolvedValue(null)
      const look = vi.spyOn(api, 'repriseFramesSize').mockResolvedValue(framesOf({ gone: 5 })), start = vi.spyOn(api, 'startRepriseFrames').mockResolvedValue(state({ what: 'frames' }, { pictures: 1100, bytes: 1_500_000_000, gone: 5, unread: 2, atLimit: true }))
      await show()
      const key = screen.getByLabelText('Recovery key, if the library is encrypted') as HTMLInputElement, path = screen.getByLabelText('Reprise export path')
      expect((screen.getByRole('button', { name: 'See how much they are' }) as HTMLButtonElement).disabled).toBe(true)
      fireEvent.change(path, { target: { value: ' /r ' } })
      fireEvent.change(key, { target: { value: ' R1-A ' } })
      expect(bring().disabled).toBe(true)
      await press('See how much they are')
      expect(look).toHaveBeenCalledWith({ sourcePath: '/r', recoveryKey: 'R1-A' })
      expect(group()!.textContent).toMatch(/Without their movie: 5\..*Pictures: 1,200, up to 1\.5 GB, out of 3 movies with 90 MB.*up to 2\.1 GB, and 9 GB are free/)
      // Another folder is another size.
      fireEvent.change(path, { target: { value: '/other' } })
      expect(bring().disabled).toBe(true)
      fireEvent.change(path, { target: { value: '/r' } })
      expect(bring().disabled).toBe(true)
      look.mockResolvedValueOnce(framesOf({ freeBytes: 1_000_000_000 }))
      await press('See how much they are')
      expect([group()!.textContent, bring().disabled]).toEqual([expect.stringContaining('It does not fit'), true])
      await press('See how much they are')
      await press('Bring full-size pictures')
      expect(start.mock.calls).toEqual([[{ sourcePath: '/r', recoveryKey: 'R1-A', atMost: 1_500_000_000 }]])
      expect([key.value, bring().disabled]).toEqual(['', true])
      expect(screen.getByRole('status').textContent).toBe('This has ended.')
      expect(screen.getByText('Full-size pictures: 1,100, 1.5 GB.').parentElement!.textContent).toMatch(/Not readable: 2\..*It stopped at the size that you saw/)
    })

    it('says so when nothing is left, or when it failed', async () => {
      vi.mocked(api.repriseFrames).mockResolvedValue({ left: true, here: true })
      vi.spyOn(api, 'repriseImport').mockResolvedValue(state({ what: 'frames', error: 'There is no room.' }, { pictures: 3 }))
      vi.spyOn(api, 'repriseFramesSize').mockResolvedValue(framesOf({ count: 0 }))
      await show()
      expect(screen.getByRole('alert').textContent).toBe('There is no room.')
      expect(screen.getByRole('status').textContent).toBe('The full-size pictures could not all be brought.')
      fireEvent.change(screen.getByLabelText('Reprise export path'), { target: { value: '/r' } })
      await press('See how much they are')
      expect([group()!.textContent, bring().disabled]).toEqual([expect.stringContaining('All old screens have their full-size picture'), true])
    })
  })
})
