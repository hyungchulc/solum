// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { api, type ImportPreview, type OneDbRecord } from './api'
import { MAX_HELD_BYTES } from './desktopFiles'
import { NoteTransfer } from './components/NoteTransfer'
import { initializeI18n } from './i18n'

const note = (title: string, more: Partial<ImportPreview['notes'][number]> = {}): ImportPreview['notes'][number] =>
  ({ source: title + '.md', kind: 'note', title, action: 'create', target: title, tags: [], links: 0, files: 0, missing: [], unclear: [], differences: [], within: [], ...more })
const preview = (more: Partial<ImportPreview> = {}): { preview: ImportPreview } => ({ preview: {
  destination: 'records', conflicts: 'skip', receipt: 'r1', format: 'obsidian', counts: { create: 1, copy: 0, update: 0, duplicate: 0, conflict: 1 }, leftOut: [], others: 0, readOnly: false, views: [],
  notes: [note('Plan', { tags: ['work'], links: 2, files: 1, missing: ['gone.png'], unclear: ['same.txt'] }), note('Mine', { action: 'conflict', because: 'title' })], ...more,
} })
const record = (id: string) => ({ id, title: 'Record ' + id }) as OneDbRecord
const refresh = vi.fn(async () => {})
const show = () => render(<NoteTransfer workspace="/w" captures={1200} records={[...['a', 'b', 'c'].map(record), { ...record('d'), type: 'capture' }]} shown={[record('a')]} refresh={refresh} close={() => {}}/>)
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const byPath = async (path = '/vault') => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Folder or zip file on this computer' }), { target: { value: path } })
  await act(async () => fireEvent.click(button('Show what would happen')))
}
const pick = async (label: string, files: File[]) => act(async () => { fireEvent.change(screen.getByLabelText(label), { target: { files } }) })
const file = (path: string, text = 'x') => Object.defineProperty(new File([text], path.split('/').pop()!), 'webkitRelativePath', { value: path.includes('/') ? path : '' })

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.spyOn(api, 'notionReading').mockResolvedValue(null)
  refresh.mockClear(); localStorage.clear(); act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('leads to the import of chats, which is a window of its own', () => {
  render(<NoteTransfer workspace="/w" captures={0} records={[]} shown={[]} refresh={async () => {}} close={() => {}}/>)
  fireEvent.click(screen.getByRole('button', { name: 'Import chats' }))
  expect(screen.getByRole('dialog', { name: 'Import chats' })).toBeTruthy()
  cleanup(); render(<NoteTransfer workspace="/w" incognito captures={0} records={[]} shown={[]} refresh={async () => {}} close={() => {}}/>)
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Import chats' }).disabled).toBe(true)
})

it('shows what would happen, then does exactly that', async () => {
  const look = vi.spyOn(api, 'previewNotes').mockResolvedValue(preview()), bring = vi.spyOn(api, 'importNotes').mockResolvedValue({ result: { created: 1, updated: 0, proposed: 0, failed: [] } })
  show()
  expect(button('Show what would happen').disabled).toBe(true)
  await byPath()
  const asked = { workspace: '/w', source: { path: '/vault' }, options: { destination: 'records', conflicts: 'skip', language: 'en' } }
  expect(look).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(asked))
  const [plan, mine] = within(screen.getByRole('list', { name: 'What would happen' })).getAllByRole('listitem').map(item => item.textContent)
  expect(plan).toMatch(/Plan.*New.*#work · Links to other notes: 2 · Files: 1.*not there: gone\.png.*none is taken: same\.txt/)
  expect(mine).toMatch(/Mine.*Skipped.*There is a record with this title/)
  expect(bring).not.toHaveBeenCalled()
  await act(async () => fireEvent.click(button('Import 1')))
  expect(bring).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(asked), 'r1', [])
  expect(screen.getByRole('status').textContent).toBe('Imported: 1.')
  expect(screen.queryByRole('button', { name: 'Import 1' })).toBeNull()
  expect(refresh).toHaveBeenCalledOnce()
})

it('asks again when something changed since the preview', async () => {
  const look = vi.spyOn(api, 'previewNotes').mockResolvedValueOnce(preview()).mockResolvedValueOnce(preview({ receipt: 'r2', notes: [note('New one')], counts: { create: 1, copy: 0, update: 0, duplicate: 0, conflict: 0 } }))
  const bring = vi.spyOn(api, 'importNotes').mockRejectedValueOnce(Object.assign(new Error('changed since the preview'), { status: 409 })).mockResolvedValue({ result: { created: 1, updated: 0, proposed: 0, failed: [] } })
  show()
  await byPath()
  await act(async () => fireEvent.click(button('Import 1')))
  expect([look.mock.calls.length, bring.mock.calls.length, refresh.mock.calls.length]).toEqual([2, 1, 0])
  expect(screen.getByRole('alert').textContent).toBe('changed since the preview')
  expect(screen.getByRole('list', { name: 'What would happen' }).textContent).toContain('New one')
  await act(async () => fireEvent.click(button('Import 1')))
  expect(bring.mock.calls[1]![1]).toBe('r2')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('says what comes another way, what does not come, and what is brought up to date', async () => {
  const saved = vi.fn((_: Blob) => 'blob:x')
  Object.assign(URL, { createObjectURL: saved, revokeObjectURL: vi.fn() }); vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  vi.spyOn(api, 'previewNotes').mockResolvedValue(preview({ format: 'notion', counts: { create: 0, copy: 0, update: 1, duplicate: 1, conflict: 2 }, leftOut: [{ path: 'x.bin', reason: 'unused' }], notes: [
    note('Tasks', { kind: 'table', action: 'update', fields: ['title', 'partOf'], within: ['Home'], differences: [{ what: 'view', names: [] }, { what: 'guessed', names: ['Due: date', 'Cost: number'] }], missing: ['gone.pdf'] }),
    note('Row', { action: 'conflict', because: 'edited', fields: ['body'], differences: [{ what: 'relation', names: ['Old one'] }] }),
    note('Gone', { action: 'conflict', because: 'trash' }),
    note('Same', { action: 'duplicate', because: 'source', differences: [{ what: 'view', names: ['never said again'] }] }),
  ] }))
  const bring = vi.spyOn(api, 'importNotes').mockResolvedValue({ result: { created: 0, updated: 1, proposed: 0, failed: [] } })
  show()
  await byPath()
  const [tasks, row, gone] = within(screen.getByRole('list', { name: 'What would happen' })).getAllByRole('listitem').map(item => item.textContent)
  expect(tasks).toMatch(/Tasks.*Brought up to date.*A database · Part of: Home.*Has changed there: Title, Part of/)
  expect(row).toMatch(/Skipped.*Changed there and in Solum since the last import: Notes\. What is in Solum stays\./)
  expect(gone).toContain('It is in the trash.')
  expect(screen.getByText('Comes over in another way: 1').closest('details')!.textContent).toMatch(/An HTML export says it\.Tasks: Due: date, Cost: number$/)
  expect(screen.getByText('Does not come over: 3').closest('details')!.textContent).toMatch(/not in an export\.Tasks.*only as names\.Row: Old one.*not in the export\.Tasks: gone\.pdf$/)
  await act(async () => fireEvent.click(button('Save the whole list')))
  const text = await new Promise<string>(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result as string); reader.readAsText(saved.mock.calls[0]![0]) })
  expect(text).toMatch(/- Tasks: Due: date, Cost: number\n[^]*- Row: Old one\n[^]*- x\.bin: No page uses it\.\n/)
  expect(text).not.toContain('never said again')
  await waitFor(() => expect(button('Import 1').disabled).toBe(false))
  await act(async () => fireEvent.click(button('Import 1')))
  expect(bring).toHaveBeenCalledOnce()
  expect(screen.getByRole('status').textContent).toBe('Brought up to date: 1.')
})

it('looks again with every choice, and never offers an import by an older one', async () => {
  const look = vi.spyOn(api, 'previewNotes').mockResolvedValueOnce(preview())
  show()
  await byPath()
  let answer!: (value: { preview: ImportPreview }) => void
  look.mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
  await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Where they go' }), { target: { value: 'memory' } }) })
  expect(look.mock.lastCall![0]).toMatchObject({ source: { path: '/vault' }, options: { destination: 'memory', conflicts: 'skip' } })
  expect([screen.queryByRole('button', { name: 'Import 1' }), screen.getByRole('status').textContent]).toEqual([null, 'Reading the notes…'])
  await act(async () => answer(preview({ destination: 'memory', readOnly: true })))
  expect(button('Import 1').disabled).toBe(true)
  expect(screen.getByRole('alert').textContent).toBe('This memory is read-only in Solum.')
  look.mockResolvedValueOnce(preview({ destination: 'memory', others: 3 }))
  await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'When the same name is here, or both sides have changed it' }), { target: { value: 'copy' } }) })
  expect(screen.getByText(/also has records: 3/)).toBeTruthy()
  vi.spyOn(api, 'importNotes').mockResolvedValue({ result: { created: 0, updated: 0, proposed: 1, failed: [{ source: 'Mine.md', reason: { key: 'There is a page at {path} by now.', params: { path: 'x.md' } } }] } })
  await act(async () => fireEvent.click(button('Import 1')))
  expect(screen.getByRole('status').textContent).toBe('Waiting for you in Memory: 1.Not imported: 1Mine.md: There is a page at x.md by now.')
})

it('sends the files of a chosen folder without what apps keep for themselves', async () => {
  const look = vi.spyOn(api, 'previewNotes').mockResolvedValue(preview())
  show()
  await pick('Choose a folder…', [file('vault/.obsidian/app.json'), file('vault/.obsidian/more.json'), file('vault/.trash/old.md'), file('vault/Plan.md', '한글'), file('vault/node_modules/x.md')])
  await waitFor(() => expect(look).toHaveBeenCalledOnce())
  expect(look.mock.calls[0]![0].source.files).toEqual([{ path: 'vault/.obsidian/app.json', contentBase64: 'eA==' }, { path: 'vault/Plan.md', contentBase64: Buffer.from('한글').toString('base64') }])
  const large = file('film.zip')
  Object.defineProperty(large, 'size', { value: 80_000_000 })
  await pick('Choose a zip or notes…', [large])
  expect((await screen.findByRole('alert')).textContent).toMatch(/too large to choose here/)
  expect(look).toHaveBeenCalledOnce()
})

it('exports what is shown, all or the chosen records, and tells what is not in it', async () => {
  const take = vi.spyOn(api, 'exportNotes').mockResolvedValue({ records: 1, pages: 0, captures: 0, leftOut: [{ record: 'Record a', name: 'x.pdf', reason: 'missing' }], folder: '/out' })
  show()
  fireEvent.click(screen.getByRole('radio', { name: 'Export' }))
  expect(screen.getByText('Captures stay out: 1,200. A backup has them.')).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: 'New folder on this computer' }), { target: { value: ' /out ' } })
  const go = () => act(async () => fireEvent.click(button('Save into the folder')))
  await go()
  expect(take).toHaveBeenLastCalledWith('/w', { records: true, ids: ['a'], memory: false, folder: '/out' })
  expect(screen.getByRole('status').textContent).toMatch(/Records: 1\. Memory pages: 0\. \/outAttachments that are not in it: 1Record a, x\.pdf: The file is missing\./)
  fireEvent.click(screen.getByRole('radio', { name: 'All records: 3' }))
  await go()
  expect(take).toHaveBeenLastCalledWith('/w', { records: true, memory: false, folder: '/out' })
  fireEvent.click(screen.getByRole('radio', { name: 'Only chosen ones' }))
  expect(button('Save into the folder').disabled).toBe(true)
  fireEvent.click(screen.getByRole('checkbox', { name: 'Record c' }))
  await go()
  expect(take).toHaveBeenLastCalledWith('/w', { records: true, ids: ['c'], memory: false, folder: '/out' })
  fireEvent.click(screen.getByRole('radio', { name: 'No records' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Also the pages of the memory in use' }))
  await go()
  expect(take).toHaveBeenLastCalledWith('/w', { records: false, memory: true, folder: '/out' })
})

it('saves the zip that solumd made', async () => {
  vi.spyOn(api, 'exportNotes').mockResolvedValue({ records: 1, pages: 0, captures: 0, leftOut: [], zipBase64: btoa('zip') })
  const make = URL.createObjectURL = vi.fn(() => 'blob:x'), click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  show()
  fireEvent.click(screen.getByRole('radio', { name: 'Export' }))
  await act(async () => fireEvent.click(button('Save a zip file')))
  expect([click.mock.instances.length, (click.mock.instances[0] as unknown as HTMLAnchorElement).download]).toEqual([1, expect.stringMatching(/^solum-notes-\d{4}-\d\d-\d\d\.zip$/)])
  expect((make.mock.calls as unknown as [Blob][])[0]![0].size).toBe(3)
})

it('says in the packaged app how large a zip can be, and where more goes', async () => {
  // The same number stands in solumd, which keeps the zip until the app takes it.
  const [, many] = /MAX_DOWNLOAD_BYTES = (\d+) \* 1024 \* 1024;/.exec(readFileSync(join(import.meta.dirname, '../../../packages/daemon/src/heldDownload.ts'), 'utf8'))!
  expect(MAX_HELD_BYTES).toBe(Number(many) * 1024 * 1024)
  const take = vi.spyOn(api, 'exportNotes').mockRejectedValue(new Error('Too much'))
  vi.stubEnv('DEV', false); vi.stubGlobal('__TAURI_INTERNALS__', {})
  try {
    show()
    fireEvent.click(screen.getByRole('radio', { name: 'Export' }))
    expect(screen.getByText(/^A zip file can have up to 2(00|1\d(\.\d)?|09\.7) MB here\./)).toBeTruthy()
    await act(async () => fireEvent.click(button('Save a zip file')))
    expect(take.mock.lastCall![1]).not.toHaveProperty('folder')
    fireEvent.change(screen.getByLabelText('New folder on this computer'), { target: { value: '/out' } })
    expect(screen.queryByText(/^A zip file can have up to/)).toBeNull()
    await act(async () => fireEvent.click(button('Save into the folder')))
    expect(take.mock.lastCall![1]).toMatchObject({ folder: '/out' })
  } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals() }
})

const reading = (more = {}) => ({ id: 'n1', running: true, read: 0, known: 1, files: 0, ...more })
const readNotion = async () => {
  fireEvent.change(screen.getByLabelText('Token of the connection'), { target: { value: ' ntn_secret ' } })
  await act(async () => fireEvent.click(button('Read from Notion')))
}

it('reads from Notion with a token that it does not keep, and shows what would happen before anything is written', async () => {
  vi.useFakeTimers()
  try {
    const start = vi.spyOn(api, 'readNotion').mockResolvedValue(reading()), look = vi.spyOn(api, 'previewNotes').mockResolvedValue(preview({ format: 'notion', notes: [
      note('Plan', { differences: [{ what: 'view', names: [] }, { what: 'unsupported', names: ['ai_block'] }] }), note('Half', { action: 'conflict', because: 'unread' })] }))
    const bring = vi.spyOn(api, 'importNotes').mockResolvedValue({ result: { created: 1, updated: 0, proposed: 0, failed: [] } })
    show()
    await act(async () => {})
    const states = vi.spyOn(api, 'notionReading').mockResolvedValue(reading({ read: 1, known: 1200, files: 2 }))
    await readNotion()
    expect(start).toHaveBeenCalledExactlyOnceWith('/w', 'ntn_secret', false)
    expect((screen.getByLabelText('Token of the connection') as HTMLInputElement).value).toBe('')
    expect(screen.getByRole('status').textContent).toBe('Reading from Notion: 1 of 1,200 pages, 2 files')
    expect(button('Read from Notion').disabled).toBe(true)
    states.mockResolvedValue(reading({ running: false, ready: true, read: 2, known: 2 }))
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(look).toHaveBeenCalledExactlyOnceWith({ workspace: '/w', source: { notion: 'n1' }, options: { destination: 'records', conflicts: 'skip', language: 'en' }, name: 'Notion' })
    expect(bring).not.toHaveBeenCalled()
    expect(screen.getByText('Does not come over: 2').closest('details')!.textContent).toMatch(/Notion did not give all views.*to other apps\.Plan: ai_block$/)
    expect(screen.getByRole('list', { name: 'What would happen' }).textContent).toContain('Notion did not give all of it this time, so Solum leaves it as it is.')
    await act(async () => fireEvent.click(button('Import 1')))
    expect(bring).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ source: { notion: 'n1' } }), 'r1', [])
  } finally { vi.useRealTimers() }
})

it('shows each view with what it loses, brings the ticked ones, and says how far comments were read', async () => {
  const view = (name: string, more: Partial<ImportPreview['views'][number]> = {}): ImportPreview['views'][number] => ({ identity: name, kind: 'table', table: 'Tasks', name, action: 'create', mode: 'Table', lost: [], ...more })
  vi.spyOn(api, 'previewNotes').mockResolvedValue(preview({ format: 'notion', notes: [note('Work', { action: 'duplicate' })], counts: { create: 0, copy: 0, update: 0, duplicate: 1, conflict: 0 }, comments: { how: 'refused', count: 0 }, views: [
    view('Mine', { ticked: true, kind: 'timeline', mode: 'Calendar', lost: [{ what: 'filter', name: 'Owner' }, { what: 'filter', name: 'Kind / Due' }, { what: 'sort', name: 'Name' }] }),
    view('Costs', { kind: 'chart', mode: undefined, action: 'none' }), view('Gone', { action: 'deleted' }), view('Tasks · Board', { suggested: true, mode: 'Board' }), view('Kept', { action: 'edited' }),
  ] }))
  const bring = vi.spyOn(api, 'importNotes').mockResolvedValue({ result: { created: 0, updated: 0, proposed: 0, views: 2, failed: [] } }), start = vi.spyOn(api, 'readNotion').mockResolvedValue(reading())
  show()
  await byPath()
  const box = (name: RegExp) => screen.getByRole('checkbox', { name }) as HTMLInputElement
  expect([/^Mine/, /^Costs/, /^Gone/, /^Tasks · Board/, /^Kept/].map(name => [box(name).checked, box(name).disabled])).toEqual([[true, false], [false, true], [false, false], [false, false], [false, true]])
  expect(box(/^Mine/).closest('li')!.textContent).toBe('Mine Calendar · NewIn Notion it is a timeline. Without its filter by: Owner, Kind / Due. Not sorted by: Name.')
  expect(screen.getByText(/The connection may not read comments/)).toBeTruthy()
  expect(button('Import 1').disabled).toBe(false)
  fireEvent.click(box(/^Tasks · Board/)); fireEvent.click(box(/^Gone/)); fireEvent.click(box(/^Mine/))
  await act(async () => fireEvent.click(button('Import 2')))
  expect(bring).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'r1', ['Tasks · Board', 'Gone'])
  expect(screen.getByRole('status').textContent).toBe('Views: 2.')
  fireEvent.click(box(/^Also comments beside a text/))
  await readNotion()
  expect(start).toHaveBeenCalledExactlyOnceWith('/w', 'ntn_secret', true)
})

it('goes on with a reading that runs already, stops it, and says why one has failed', async () => {
  const states = vi.spyOn(api, 'notionReading').mockResolvedValue(reading()), stop = vi.spyOn(api, 'stopNotion').mockResolvedValue(reading({ running: false, stopped: true }))
  show()
  await act(async () => {})
  states.mockResolvedValue(reading({ running: false, stopped: true }))
  await act(async () => fireEvent.click(button('Stop')))
  expect(stop).toHaveBeenCalledExactlyOnceWith('n1')
  expect(screen.getByRole('status').textContent).toBe('The reading was stopped. Nothing was imported.')
  states.mockResolvedValue(reading({ running: false, error: 'x', errorText: { key: 'Notion could not be reached. Nothing was imported. Try again later.' } }))
  vi.spyOn(api, 'readNotion').mockResolvedValue(reading())
  await readNotion()
  expect(screen.getByRole('alert').textContent).toBe('Notion could not be reached. Nothing was imported. Try again later.')
})
