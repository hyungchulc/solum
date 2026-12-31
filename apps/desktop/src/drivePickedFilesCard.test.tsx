// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DrivePickedFilesCard, cleanPickedDisplayName, cleanPickedMimeType, cleanPickedTime, parsePickedView, pickedFileRow,
  type DrivePickedFilesClient, type PickedDriveFileView,
} from './components/DrivePickedFilesCard'
import { formatMoment, initializeI18n } from './i18n'

const FILE_A: PickedDriveFileView = {
  fileId: 'file_a-1',
  name: 'Quarterly Report.pdf',
  mimeType: 'application/pdf',
  pickedAt: '2026-12-30T05:00:00.000Z',
}
const FILE_B: PickedDriveFileView = {
  fileId: 'file_b-2',
  name: 'Budget 2027',
  mimeType: 'application/vnd.google-apps.spreadsheet',
  pickedAt: '2026-12-29T23:15:30.000Z',
}

function makeClient() {
  return {
    loadConfig: vi.fn<NonNullable<DrivePickedFilesClient['loadConfig']>>(async () => ({ configured: true, appId: '123456789012' })),
    loadPicked: vi.fn<DrivePickedFilesClient['loadPicked']>(async () => ({ files: [FILE_A, FILE_B], count: 2, max: 200 })),
    removePicked: vi.fn<DrivePickedFilesClient['removePicked']>(async () => ({ removed: true, files: [FILE_B], count: 1, max: 200 })),
  }
}

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

const region = () => screen.getByRole('region', { name: 'Google Drive Picker files' })
const rows = (card: HTMLElement) => Array.from(card.querySelectorAll('li[data-picked-row="true"]')) as HTMLElement[]

beforeEach(() => {
  localStorage.clear()
  act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('DrivePickedFilesCard', () => {
  it('shows loading while the first read is in flight and aborts both reads on unmount', async () => {
    const configDeferred = deferred<unknown>()
    const pickedDeferred = deferred<unknown>()
    let configSignal: AbortSignal | undefined
    let pickedSignal: AbortSignal | undefined
    const client = makeClient()
    client.loadConfig.mockImplementation((signal?: AbortSignal) => { configSignal = signal; return configDeferred.promise })
    client.loadPicked.mockImplementation((signal?: AbortSignal) => { pickedSignal = signal; return pickedDeferred.promise })
    const view = render(<DrivePickedFilesCard client={client} />)
    const card = region()
    expect(card.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByRole('heading', { name: 'Google Drive Picker files' })).toBeTruthy()
    expect((await screen.findByRole('status')).textContent).toBe('Loading…')
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true)
    expect(client.loadConfig).toHaveBeenCalledTimes(1)
    expect(client.loadPicked).toHaveBeenCalledTimes(1)
    expect(configSignal).toBeInstanceOf(AbortSignal)
    expect(pickedSignal).toBeInstanceOf(AbortSignal)
    expect(configSignal?.aborted).toBe(false)
    expect(pickedSignal?.aborted).toBe(false)
    view.unmount()
    expect(configSignal?.aborted).toBe(true)
    expect(pickedSignal?.aborted).toBe(true)
  })

  it('shows a configured Picker with the picked file count and each file’s name, MIME type and pick time', async () => {
    const client = makeClient()
    render(<DrivePickedFilesCard client={client} />)
    await screen.findByText('Picked files: 2 of 200')
    const card = region()
    expect(card.getAttribute('aria-busy')).toBe('false')
    expect(within(card).getByText('Configured')).toBeTruthy()
    expect(screen.queryByText('Not configured')).toBeNull()
    const items = rows(card)
    expect(items).toHaveLength(2)
    expect(items[0].textContent).toContain('Quarterly Report.pdf')
    expect(items[0].textContent).toContain('application/pdf')
    expect(items[0].textContent).toContain('Added ' + formatMoment('en', FILE_A.pickedAt))
    expect(items[1].textContent).toContain('Budget 2027')
    expect(items[1].textContent).toContain('application/vnd.google-apps.spreadsheet')
    expect(items[1].textContent).toContain('Added ' + formatMoment('en', FILE_B.pickedAt))
    expect(screen.getByRole('button', { name: 'Remove Quarterly Report.pdf' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove Budget 2027' })).toBeTruthy()
    // The file id and the Cloud project number in the answer are never rendered.
    expect(card.textContent).not.toContain('file_a-1')
    expect(card.textContent).not.toContain('file_b-2')
    expect(card.textContent).not.toContain('123456789012')
  })

  it('shows a not configured Picker with an empty list', async () => {
    const client = makeClient()
    client.loadConfig.mockResolvedValue({ configured: false, appId: null })
    client.loadPicked.mockResolvedValue({ files: [], count: 0, max: 200 })
    render(<DrivePickedFilesCard client={client} />)
    await screen.findByText('No Google Drive files have been picked yet.')
    const card = region()
    expect(within(card).getByText('Not configured')).toBeTruthy()
    expect(within(card).queryByText('Configured')).toBeNull()
    expect(within(card).getByText('Picked files: 0 of 200')).toBeTruthy()
    expect(rows(card)).toHaveLength(0)
    expect(within(card).queryByRole('button', { name: /Remove/ })).toBeNull()
  })

  it('treats missing or invalid fields as unknown, not as not configured, zero or an empty list', async () => {
    const client = makeClient()
    client.loadConfig.mockResolvedValue({ configured: 'yes', appId: 42 })
    client.loadPicked.mockResolvedValue({ files: 'nope', count: -3, max: 0 })
    render(<DrivePickedFilesCard client={client} />)
    await screen.findByText('Picked files: Unknown')
    const card = region()
    expect(within(card).queryByText('Not configured')).toBeNull()
    expect(within(card).queryByText('Configured')).toBeNull()
    expect(within(card).getAllByText('Unknown').length).toBeGreaterThanOrEqual(1)
    expect(within(card).getByText('Picked files: Unknown')).toBeTruthy()
    expect(within(card).getByText('Picked files could not be read from this answer.')).toBeTruthy()
    expect(card.textContent).not.toContain('0 of 200')
    expect(card.textContent).not.toContain('No Google Drive files have been picked yet.')
    expect(rows(card)).toHaveLength(0)
  })

  it('validates picked entries one by one and drops malformed ones without echoing them', async () => {
    const client = makeClient()
    client.loadPicked.mockResolvedValue({
      files: [
        null,
        'Quarterly Report.pdf',
        { fileId: 'bad id WITH SECRET', name: 'Leaked name' },
        { fileId: 'ok_1', name: '  Line\u202Eone\n two  ', mimeType: 'APPLICATION/PDF; charset=x', pickedAt: '2026-12-30T05:00:00.000Z' },
        { fileId: 'ok_2' },
        { fileId: 'ok_3', name: '   ', mimeType: 'not a mime', pickedAt: 'yesterday' },
      ],
      count: 3,
      max: 200,
    })
    render(<DrivePickedFilesCard client={client} />)
    await screen.findByText('Picked files: 3 of 200')
    const card = region()
    const items = rows(card)
    expect(items).toHaveLength(3)
    expect(items[0].textContent).toContain('Line one two')
    expect(items[0].textContent).toContain('application/pdf')
    expect(items[0].textContent).toContain('Added ' + formatMoment('en', '2026-12-30T05:00:00.000Z'))
    expect(items[0].textContent).not.toContain('\u202E')
    for (const item of items.slice(1)) {
      expect(item.textContent).toContain('Untitled file')
      expect(item.textContent).toContain('Type not provided')
      expect(item.textContent).toContain('Added Time unavailable')
    }
    expect(card.textContent).not.toContain('Leaked name')
    expect(card.textContent).not.toContain('bad id')
    expect(card.textContent).not.toContain('SECRET')
    expect(card.textContent).not.toContain('ok_1')
    expect(screen.getAllByRole('button', { name: 'Remove Untitled file' })).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Remove Line one two' })).toBeTruthy()
  })

  it('notes when only the newest files of a larger registry are listed', async () => {
    const client = makeClient()
    client.loadPicked.mockResolvedValue({ files: [FILE_A, FILE_B], count: 7, max: 200 })
    render(<DrivePickedFilesCard client={client} />)
    await screen.findByText('Picked files: 7 of 200')
    expect(within(region()).getByText('Showing the newest 2 of 7.')).toBeTruthy()
    expect(rows(region())).toHaveLength(2)
  })

  it('removes a file only after the second, explicit confirmation, then re-reads the picked list', async () => {
    const client = makeClient()
    const removal = deferred<unknown>()
    let removeSignal: AbortSignal | undefined
    client.loadPicked
      .mockResolvedValueOnce({ files: [FILE_A, FILE_B], count: 2, max: 200 })
      .mockResolvedValueOnce({ files: [FILE_B], count: 1, max: 200 })
    client.removePicked.mockImplementationOnce((fileId: string, signal?: AbortSignal) => { removeSignal = signal; return removal.promise })
    render(<DrivePickedFilesCard client={client} />)
    await screen.findByText('Picked files: 2 of 200')

    // First step: only opens the confirmation — nothing is removed yet.
    fireEvent.click(screen.getByRole('button', { name: 'Remove Quarterly Report.pdf' }))
    expect(client.removePicked).not.toHaveBeenCalled()
    const card = region()
    expect(within(card).getByText('Remove Quarterly Report.pdf from the picked files? Nothing is deleted in Google Drive.')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Confirm removing Quarterly Report.pdf' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cancel removing Quarterly Report.pdf' })).toBeTruthy()
    // Cancel returns the row to its Remove button without calling the daemon.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel removing Quarterly Report.pdf' }))
    expect(client.removePicked).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Remove Quarterly Report.pdf' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Confirm removing Quarterly Report.pdf' })).toBeNull()

    // Second step: the confirm button calls removePicked with the exact file id.
    fireEvent.click(screen.getByRole('button', { name: 'Remove Quarterly Report.pdf' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing Quarterly Report.pdf' }))
    expect(client.removePicked).toHaveBeenCalledTimes(1)
    expect(client.removePicked.mock.calls[0][0]).toBe('file_a-1')
    expect(removeSignal).toBeInstanceOf(AbortSignal)
    expect(removeSignal?.aborted).toBe(false)

    // While the removal is in flight the row shows Removing…, its buttons and the other row's Remove are disabled.
    const pending = screen.getByRole('button', { name: 'Confirm removing Quarterly Report.pdf' }) as HTMLButtonElement
    expect(pending.textContent).toBe('Removing…')
    expect(pending.disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Cancel removing Quarterly Report.pdf' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Remove Budget 2027' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Refresh' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(pending)
    expect(client.removePicked).toHaveBeenCalledTimes(1)

    await act(async () => { removal.resolve({ removed: true, files: [FILE_B], count: 1, max: 200 }) })
    await screen.findByText('Picked files: 1 of 200')
    expect(client.loadPicked).toHaveBeenCalledTimes(2)
    const items = rows(region())
    expect(items).toHaveLength(1)
    expect(items[0].textContent).toContain('Budget 2027')
    expect(screen.queryByText('Quarterly Report.pdf')).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove Budget 2027' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Confirm removing Quarterly Report.pdf' })).toBeNull()
  })

  it('shows only a generic message when removing fails, keeps the row, and lets the user try again', async () => {
    const client = makeClient()
    client.removePicked.mockRejectedValueOnce(new Error('delete failed: token ya29.SECRET-TOKEN for owner@example.com'))
    render(<DrivePickedFilesCard client={client} />)
    await screen.findByText('Picked files: 2 of 200')
    fireEvent.click(screen.getByRole('button', { name: 'Remove Quarterly Report.pdf' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing Quarterly Report.pdf' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('The picked file could not be removed. Nothing was changed here.')
    expect(document.body.textContent).not.toContain('SECRET-TOKEN')
    expect(document.body.textContent).not.toContain('delete failed')
    expect(document.body.textContent).not.toContain('owner@example.com')
    expect(rows(region())).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Remove Quarterly Report.pdf' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Confirm removing Quarterly Report.pdf' })).toBeNull()
    expect(client.loadPicked).toHaveBeenCalledTimes(1)

    client.removePicked.mockResolvedValueOnce({ removed: true, files: [FILE_B], count: 1, max: 200 })
    client.loadPicked.mockResolvedValueOnce({ files: [FILE_B], count: 1, max: 200 })
    fireEvent.click(screen.getByRole('button', { name: 'Remove Quarterly Report.pdf' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing Quarterly Report.pdf' }))
    await screen.findByText('Picked files: 1 of 200')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(rows(region())).toHaveLength(1)
  })

  it('shows only a generic message when the first read fails and retries on Try again', async () => {
    const client = makeClient()
    client.loadConfig.mockRejectedValueOnce(new Error('db /workspace/path token ya29.SECRET-TOKEN'))
    client.loadPicked.mockRejectedValueOnce(new Error('db /workspace/path token ya29.SECRET-TOKEN'))
    render(<DrivePickedFilesCard client={client} />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Google Drive Picker picked files could not be loaded.')
    expect(alert.textContent).not.toContain('SECRET')
    expect(document.body.textContent).not.toContain('ya29')
    expect(document.body.textContent).not.toContain('/workspace/path')
    expect(screen.queryByText('Configured')).toBeNull()
    expect(screen.queryByText('Not configured')).toBeNull()
    expect(rows(region())).toHaveLength(0)
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await screen.findByText('Picked files: 2 of 200')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(client.loadConfig).toHaveBeenCalledTimes(2)
    expect(client.loadPicked).toHaveBeenCalledTimes(2)
    expect(within(region()).getByText('Configured')).toBeTruthy()
    expect(rows(region())).toHaveLength(2)
  })

  it('shows the picked list with an unknown configuration when only the configuration read fails', async () => {
    const client = makeClient()
    client.loadConfig.mockRejectedValueOnce(new Error('config store failed'))
    render(<DrivePickedFilesCard client={client} />)
    await screen.findByText('Picked files: 2 of 200')
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('Some Google Drive Picker details could not be loaded. What was read is shown.')
    expect(alert.textContent).not.toContain('config store failed')
    expect(within(region()).getAllByText('Unknown').length).toBeGreaterThanOrEqual(1)
    expect(within(region()).getByText('Picked files: 2 of 200')).toBeTruthy()
    expect(rows(region())).toHaveLength(2)
    expect(screen.queryByText('Not configured')).toBeNull()
  })

  it('keeps the last loaded list when a refresh fails, and Try again replaces it', async () => {
    const client = makeClient()
    client.loadConfig
      .mockResolvedValueOnce({ configured: true })
      .mockRejectedValueOnce(new Error('refresh failed'))
    client.loadPicked
      .mockResolvedValueOnce({ files: [FILE_A, FILE_B], count: 2, max: 200 })
      .mockRejectedValueOnce(new Error('refresh failed apiKey AIzaSECRET'))
      .mockResolvedValueOnce({ files: [FILE_B], count: 1, max: 200 })
    render(<DrivePickedFilesCard client={client} />)
    await screen.findByText('Picked files: 2 of 200')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Some Google Drive Picker details could not be loaded. What was read is shown.')
    expect(document.body.textContent).not.toContain('AIzaSECRET')
    expect(within(region()).getByText('Configured')).toBeTruthy()
    expect(rows(region())).toHaveLength(2)
    expect(screen.getByText('Quarterly Report.pdf')).toBeTruthy()
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
    await screen.findByText('Picked files: 1 of 200')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(client.loadPicked).toHaveBeenCalledTimes(3)
    expect(screen.queryByText('Quarterly Report.pdf')).toBeNull()
    expect(screen.getByText('Budget 2027')).toBeTruthy()
  })

  it('reads again on Refresh with the current data kept until the answer arrives', async () => {
    const client = makeClient()
    const refreshPicked = deferred<unknown>()
    client.loadPicked
      .mockResolvedValueOnce({ files: [FILE_A, FILE_B], count: 2, max: 200 })
      .mockImplementationOnce(() => refreshPicked.promise)
    render(<DrivePickedFilesCard client={client} />)
    await screen.findByText('Picked files: 2 of 200')
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(client.loadConfig).toHaveBeenCalledTimes(2)
    expect(client.loadPicked).toHaveBeenCalledTimes(2)
    expect(region().getAttribute('aria-busy')).toBe('true')
    expect(rows(region())).toHaveLength(2)
    await act(async () => { refreshPicked.resolve({ files: [FILE_A], count: 1, max: 200 }) })
    await screen.findByText('Picked files: 1 of 200')
    expect(region().getAttribute('aria-busy')).toBe('false')
    expect(rows(region())).toHaveLength(1)
    expect(screen.queryByText('Budget 2027')).toBeNull()
  })

  it('closes an open confirmation on Refresh, blocks removal while the read runs, and never removes from the stale row', async () => {
    const client = makeClient()
    const refreshConfig = deferred<unknown>()
    const refreshPicked = deferred<unknown>()
    client.loadConfig
      .mockResolvedValueOnce({ configured: true })
      .mockImplementationOnce(() => refreshConfig.promise)
    client.loadPicked
      .mockResolvedValueOnce({ files: [FILE_A, FILE_B], count: 2, max: 200 })
      .mockImplementationOnce(() => refreshPicked.promise)
    render(<DrivePickedFilesCard client={client} />)
    await screen.findByText('Picked files: 2 of 200')
    // Open the confirmation, then start a refresh before confirming.
    fireEvent.click(screen.getByRole('button', { name: 'Remove Quarterly Report.pdf' }))
    expect(screen.getByRole('button', { name: 'Confirm removing Quarterly Report.pdf' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    // The confirmation is closed at once, and while the refresh is pending the row cannot be removed or confirmed.
    expect(screen.queryByRole('button', { name: 'Confirm removing Quarterly Report.pdf' })).toBeNull()
    const removeButton = screen.getByRole('button', { name: 'Remove Quarterly Report.pdf' }) as HTMLButtonElement
    expect(removeButton.disabled).toBe(true)
    fireEvent.click(removeButton)
    expect(screen.queryByRole('button', { name: 'Confirm removing Quarterly Report.pdf' })).toBeNull()
    expect(client.removePicked).not.toHaveBeenCalled()
    // The refreshed list still contains the file: the row shows Remove again, not a confirmation, so a fresh
    // two-step confirmation is required before anything is removed.
    await act(async () => {
      refreshConfig.resolve({ configured: true })
      refreshPicked.resolve({ files: [FILE_A], count: 1, max: 200 })
    })
    await screen.findByText('Picked files: 1 of 200')
    expect(screen.queryByRole('button', { name: 'Confirm removing Quarterly Report.pdf' })).toBeNull()
    expect(client.removePicked).not.toHaveBeenCalled()
    const freshRemove = screen.getByRole('button', { name: 'Remove Quarterly Report.pdf' }) as HTMLButtonElement
    expect(freshRemove.disabled).toBe(false)
    fireEvent.click(freshRemove)
    expect(client.removePicked).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Confirm removing Quarterly Report.pdf' })).toBeTruthy()
  })

  it('ignores a late answer from the previous workspace and clears its files at once', async () => {
    const firstConfig = deferred<unknown>()
    const firstPicked = deferred<unknown>()
    let configSignalA: AbortSignal | undefined
    let pickedSignalA: AbortSignal | undefined
    const clientA = makeClient()
    clientA.loadConfig.mockImplementation((signal?: AbortSignal) => { configSignalA = signal; return firstConfig.promise })
    clientA.loadPicked.mockImplementation((signal?: AbortSignal) => { pickedSignalA = signal; return firstPicked.promise })
    const clientB = makeClient()
    const view = render(<DrivePickedFilesCard workspaceKey="a" client={clientA} />)
    expect((await screen.findByRole('status')).textContent).toBe('Loading…')
    view.rerender(<DrivePickedFilesCard workspaceKey="b" client={clientB} />)
    await screen.findByText('Picked files: 2 of 200')
    expect(configSignalA?.aborted).toBe(true)
    expect(pickedSignalA?.aborted).toBe(true)
    await act(async () => {
      firstConfig.resolve({ configured: false })
      firstPicked.resolve({ files: [{ fileId: 'late_1', name: 'Late file from A', mimeType: 'application/pdf', pickedAt: '2026-12-30T05:00:00.000Z' }], count: 1, max: 200 })
    })
    expect(screen.queryByText('Late file from A')).toBeNull()
    const card = region()
    expect(within(card).getByText('Picked files: 2 of 200')).toBeTruthy()
    expect(within(card).getByText('Configured')).toBeTruthy()
    expect(rows(card)).toHaveLength(2)
  })

  it('clears the previous workspace files when the new workspace read fails', async () => {
    const clientA = makeClient()
    const clientB = makeClient()
    clientB.loadConfig.mockRejectedValue(new Error('workspace B failed'))
    clientB.loadPicked.mockRejectedValue(new Error('workspace B failed'))
    const view = render(<DrivePickedFilesCard workspaceKey="a" client={clientA} />)
    await screen.findByText('Picked files: 2 of 200')
    view.rerender(<DrivePickedFilesCard workspaceKey="b" client={clientB} />)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Google Drive Picker picked files could not be loaded.')
    expect(screen.queryByText('Quarterly Report.pdf')).toBeNull()
    expect(screen.queryByText('Configured')).toBeNull()
    expect(screen.queryByText('Picked files: 2 of 200')).toBeNull()
    expect(rows(region())).toHaveLength(0)
  })

  it('aborts a removal in flight on a workspace switch and ignores its late result', async () => {
    const clientA = makeClient()
    const removal = deferred<unknown>()
    let removeSignal: AbortSignal | undefined
    clientA.removePicked.mockImplementation((fileId: string, signal?: AbortSignal) => { removeSignal = signal; return removal.promise })
    const clientB = makeClient()
    const view = render(<DrivePickedFilesCard workspaceKey="a" client={clientA} />)
    await screen.findByText('Picked files: 2 of 200')
    fireEvent.click(screen.getByRole('button', { name: 'Remove Quarterly Report.pdf' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing Quarterly Report.pdf' }))
    expect(removeSignal?.aborted).toBe(false)
    view.rerender(<DrivePickedFilesCard workspaceKey="b" client={clientB} />)
    expect(removeSignal?.aborted).toBe(true)
    await screen.findByText('Picked files: 2 of 200')
    await act(async () => { removal.resolve({ removed: true, files: [], count: 0, max: 200 }) })
    // The late removal answer neither changes workspace B's list nor starts a reload for it.
    expect(clientB.loadPicked).toHaveBeenCalledTimes(1)
    const card = region()
    expect(within(card).getByText('Picked files: 2 of 200')).toBeTruthy()
    expect(rows(card)).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Confirm removing Quarterly Report.pdf' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove Quarterly Report.pdf' })).toBeTruthy()
  })

  it('does not re-read on a re-render with the same client and workspace, but a new client is a new source', async () => {
    const clientA = makeClient()
    const view = render(<DrivePickedFilesCard workspaceKey="a" client={clientA} />)
    await screen.findByText('Picked files: 2 of 200')
    view.rerender(<DrivePickedFilesCard workspaceKey="a" client={clientA} />)
    expect(clientA.loadConfig).toHaveBeenCalledTimes(1)
    expect(clientA.loadPicked).toHaveBeenCalledTimes(1)

    const clientB = makeClient()
    clientB.loadPicked.mockResolvedValue({ files: [FILE_B], count: 1, max: 200 })
    view.rerender(<DrivePickedFilesCard workspaceKey="a" client={clientB} />)
    await screen.findByText('Picked files: 1 of 200')
    expect(clientB.loadConfig).toHaveBeenCalledTimes(1)
    expect(clientB.loadPicked).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Quarterly Report.pdf')).toBeNull()
    expect(screen.getByText('Budget 2027')).toBeTruthy()
  })

  it('applies the removal answer’s list at once when present and then re-reads the picked list', async () => {
    const client = makeClient()
    const reload = deferred<unknown>()
    client.loadPicked
      .mockResolvedValueOnce({ files: [FILE_A, FILE_B], count: 2, max: 200 })
      .mockImplementationOnce(() => reload.promise)
    client.removePicked.mockResolvedValue({ removed: true, files: [FILE_B], count: 1, max: 200 })
    render(<DrivePickedFilesCard client={client} />)
    await screen.findByText('Picked files: 2 of 200')
    fireEvent.click(screen.getByRole('button', { name: 'Remove Quarterly Report.pdf' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing Quarterly Report.pdf' }))
    await screen.findByText('Picked files: 1 of 200')
    expect(screen.queryByText('Quarterly Report.pdf')).toBeNull()
    expect(rows(region())).toHaveLength(1)
    expect(region().getAttribute('aria-busy')).toBe('true')
    expect(client.loadPicked).toHaveBeenCalledTimes(2)
    await act(async () => { reload.resolve({ files: [FILE_B], count: 1, max: 200 }) })
    await waitFor(() => expect(region().getAttribute('aria-busy')).toBe('false'))
    expect(client.loadPicked).toHaveBeenCalledTimes(2)
    expect(rows(region())).toHaveLength(1)
  })

  it('re-reads the list after a removal answer that carries no list, and keeps the row while that re-read runs', async () => {
    const client = makeClient()
    const reload = deferred<unknown>()
    client.loadPicked
      .mockResolvedValueOnce({ files: [FILE_A, FILE_B], count: 2, max: 200 })
      .mockImplementationOnce(() => reload.promise)
    client.removePicked.mockResolvedValue({ removed: true })
    render(<DrivePickedFilesCard client={client} />)
    await screen.findByText('Picked files: 2 of 200')
    fireEvent.click(screen.getByRole('button', { name: 'Remove Quarterly Report.pdf' }))
    fireEvent.click(screen.getByRole('button', { name: 'Confirm removing Quarterly Report.pdf' }))
    await waitFor(() => expect(client.loadPicked).toHaveBeenCalledTimes(2))
    expect(rows(region())).toHaveLength(2)
    expect(region().getAttribute('aria-busy')).toBe('true')
    await act(async () => { reload.resolve({ files: [FILE_B], count: 1, max: 200 }) })
    await screen.findByText('Picked files: 1 of 200')
    expect(rows(region())).toHaveLength(1)
    expect(screen.queryByText('Quarterly Report.pdf')).toBeNull()
    expect(region().getAttribute('aria-busy')).toBe('false')
  })

  it('never renders tokens, API keys, full emails, the Picker app id, names or file ids that are not display fields', async () => {
    const client = makeClient()
    client.loadConfig.mockResolvedValue({
      configured: true, appId: '987654321098', apiKey: 'AIzaSECRET-PICKER-KEY', accessToken: 'ya29.SECRET-TOKEN',
      refreshToken: '1//SECRET-REFRESH', email: 'owner@example.com', clientSecret: 'GOCSPX-SECRET',
    })
    client.loadPicked.mockResolvedValue({
      files: [{
        ...FILE_A, accessToken: 'ya29.FILE-TOKEN', ownerEmail: 'owner@example.com', body: 'file body text', apiKey: 'AIzaSECRET-PICKER-KEY',
      }],
      count: 1, max: 200, account: 'owner@example.com', apiKey: 'AIzaSECRET-PICKER-KEY',
    })
    render(<DrivePickedFilesCard client={client} />)
    await screen.findByText('Picked files: 1 of 200')
    const text = document.body.textContent ?? ''
    for (const secret of [
      'AIzaSECRET-PICKER-KEY', 'ya29.', '1//SECRET-REFRESH', 'GOCSPX-SECRET', 'owner@example.com', '987654321098',
      'file body text', 'file_a-1', 'accessToken', 'apiKey', 'refreshToken',
    ]) expect(text).not.toContain(secret)
    expect(text).toContain('Quarterly Report.pdf')
    expect(text).toContain('application/pdf')
    expect(text).toContain('Configured')
  })
})

describe('picked file validation', () => {
  it('cleans display names into one bounded line and removes control and format characters', () => {
    expect(cleanPickedDisplayName('  Report\u202E\n 2026  ')).toBe('Report 2026')
    expect(cleanPickedDisplayName('   ')).toBeUndefined()
    expect(cleanPickedDisplayName(null)).toBeUndefined()
    expect(cleanPickedDisplayName(42)).toBeUndefined()
    expect(cleanPickedDisplayName('a'.repeat(400))!.length).toBe(300)
  })

  it('accepts only a bare lower-cased MIME type and a real RFC 3339 time', () => {
    expect(cleanPickedMimeType('APPLICATION/PDF; charset=utf-8')).toBe('application/pdf')
    expect(cleanPickedMimeType('not a mime')).toBeUndefined()
    expect(cleanPickedMimeType('')).toBeUndefined()
    expect(cleanPickedTime('2026-12-30T05:00:00.000Z')).toBe('2026-12-30T05:00:00.000Z')
    expect(cleanPickedTime('2026-12-30T05:00:00+09:00')).toBe('2026-12-30T05:00:00+09:00')
    expect(cleanPickedTime('yesterday')).toBeUndefined()
    expect(cleanPickedTime('2026-13-99T99:99:99Z')).toBeUndefined()
    expect(cleanPickedTime(12345)).toBeUndefined()
  })

  it('validates entries one by one and keeps only the display fields', () => {
    expect(pickedFileRow(null, 0)).toBeUndefined()
    expect(pickedFileRow('Quarterly Report.pdf', 0)).toBeUndefined()
    expect(pickedFileRow({ fileId: 'bad id' }, 0)).toBeUndefined()
    expect(pickedFileRow({ fileId: 'a'.repeat(257) }, 0)).toBeUndefined()
    expect(pickedFileRow({ fileId: 'ok_1' }, 3)).toEqual({ key: 'picked-3', fileId: 'ok_1' })
    expect(parsePickedView({ files: [], count: 4, max: 0 })).toEqual({ files: [], count: 4 })
    expect(parsePickedView({ files: 'x', count: 1.5, max: '200' })).toEqual({})
  })
})

describe('choosing files in Google’s picker', () => {
  const heading = 'Google Drive Picker files', button = () => screen.getByRole('button', { name: 'Choose files in Google Drive' })
  const press = () => act(async () => { fireEvent.click(button()) })
  const later = () => act(async () => { await vi.advanceTimersByTimeAsync(2600) })
  function picking(pick: Record<string, unknown> = { state: 'waiting', until: '2099-01-01T00:00:00.000Z' }) {
    const { loadConfig: _none, ...rest } = makeClient()
    rest.loadPicked.mockResolvedValue({ files: [], count: 0, max: 200 })
    return { ...rest, pick: vi.fn(async () => ({ until: '2099-01-01T00:00:00.000Z' })), answer: (now = pick, files = [FILE_A]) => rest.loadPicked.mockResolvedValue({ files, count: files.length, max: 200, pick: now }) }
  }
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })
  const show = async (client: DrivePickedFilesClient) => { await act(async () => { render(<DrivePickedFilesCard client={client} />) }) }

  it('waits for the browser, then shows what was added and what this account could not read', async () => {
    const client = picking()
    await show(client)
    // No configuration is needed for this picker, so none is spoken of. The setup in Google Cloud is.
    expect(screen.queryByText('Not configured')).toBeNull()
    screen.getByText(/turn on the Google Drive API and the Google Picker API/)
    expect(client.pick).not.toHaveBeenCalled()
    await press()
    expect(client.pick).toHaveBeenCalledTimes(1)
    screen.getByText('Choose the files in the browser. They appear here afterwards.')
    client.answer(undefined, []); await later()
    screen.getByText('Choose the files in the browser. They appear here afterwards.')
    client.answer({ state: 'done', added: 1, unread: 2, over: 0, why: 'SECRET' }); await later()
    screen.getByText('Files added: 1')
    screen.getByText(/this Google account cannot read them: 2/)
    screen.getByText('Quarterly Report.pdf')
    expect(screen.getByRole('region', { name: heading }).textContent).not.toMatch(/file_a|SECRET/)
    // It does not ask on.
    const asked = client.loadPicked.mock.calls.length; await later(); expect(client.loadPicked.mock.calls.length).toBe(asked)
  })

  it('says why nothing was added', async () => {
    const client = picking()
    await show(client)
    for (const [why, text] of [['closed', 'No file was chosen.'], ['late', 'Nobody came back from Google in time. Try again.'], ['failed', 'The files could not be added. Try again.']] as const) {
      await press(); client.answer({ state: 'failed', why }, []); await later()
      screen.getByText(text)
    }
    client.pick.mockRejectedValueOnce(new Error('https://accounts.google.com/?token=SECRET'))
    await press()
    screen.getByText('The page of Google could not be opened. Try again.')
    expect(document.body.textContent).not.toContain('SECRET')
  })

  it('goes on waiting when the card is shown again, and offers nothing to a caller without a picker', async () => {
    const client = picking()
    client.answer(undefined, [])
    await show(client)
    screen.getByText('Choose the files in the browser. They appear here afterwards.')
    cleanup()
    await show(makeClient())
    expect(screen.queryByRole('button', { name: 'Choose files in Google Drive' })).toBeNull()
  })
})
