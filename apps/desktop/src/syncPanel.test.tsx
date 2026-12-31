// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { apiOf, showWorkspace, type SyncConflict, type SyncLook, type SyncStatus } from './api'
import { SyncPanel } from './components/SyncPanel'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'

const PASSPHRASE = 'correct horse battery staple', at = '2026-12-28T10:00:00Z'
const off: SyncStatus = { on: false, dir: '', name: '', suggestedName: 'My laptop', running: false, toSend: 0, waiting: [], excluded: 0, others: 0, devices: [], conflicts: [], conflictCount: 0, filesThere: false, kinds: [], held: { excluded: 0, secret: 0 }, files: 0, bytes: 0 }
const on: SyncStatus = { ...off, on: true, dir: '/cloud', name: 'My laptop', since: at, lastAt: at, filesThere: true, kinds: ['record', 'chat'], agreedAt: at, files: 2, bytes: 2048 }
const look = (more: Partial<SyncLook> = {}): SyncLook => ({ dir: '/real/cloud', there: 'new', kinds: ['record'], devices: 0, seen: 'exactly-this',
  goes: { records: { note: 12, task: 3 }, trashed: 1, chats: 0, messages: 0, bytes: 4096 }, stays: { home: 9, privateMessages: 2, drafts: 0, captures: 5, files: 4, excluded: 1, secret: 1 }, ...more })
const conflict = (more: Partial<SyncConflict> = {}): SyncConflict => ({ id: 7, kind: 'record', title: 'Plan', device: 'Desktop', foundAt: at, mineAt: at, theirsAt: at, seen: 'both-of-them',
  differences: [{ field: 'body', mine: 'from here', theirs: 'from there' }, { field: 'due_at', mine: null, theirs: '2026-05-01' }], ...more })

/** The real api.ts on made-up answers. */
let answers: Record<string, () => [number, unknown]>, asked: { what: string; body: unknown; header: string | null }[]
const changed = vi.fn(async () => {})
beforeEach(() => {
  changed.mockClear(); localStorage.clear(); act(() => initializeI18n().setPreference('en'))
  asked = []; answers = {}
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const what = `${init.method ?? 'GET'} ${new URL(url, 'http://127.0.0.1').pathname.replace('/api/', '')}`, [status, body] = answers[what]!()
    asked.push({ what, body: init.body ? JSON.parse(init.body as string) as unknown : undefined, header: new Headers(init.headers).get('X-Solum-Request') })
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  }))
  showWorkspace('key')
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); showWorkspace(undefined) })
const status = (sync: SyncStatus) => () => [200, { sync }] as [number, unknown]
/** Finding wait out a loaded CI machine; the default second is too short for several parallel test files. */
const FIND = { timeout: 5_000 }
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
/** Renders the panel with `sync` loaded, and waits until the loaded status has filled the form fields. */
const show = async (sync: SyncStatus) => {
  answers['GET sync'] = status(sync); render(<WorkspaceApi value={apiOf('key')}><SyncPanel changed={changed}/></WorkspaceApi>)
  await screen.findByText(/Solum encrypts everything there/, undefined, FIND)
  // The folder and name fields are filled from the loaded status by an effect one commit after the text
  // shows. Waiting for the text alone can resolve before that effect runs, and what is typed before it is
  // cleared back to the status' own (empty for `off`), which leaves the button disabled. The name field
  // holds the seeded name until it is edited, so it proves the effect has run even when `sync.dir` is ''.
  if (!sync.on) await waitFor(() => {
    expect((screen.getByLabelText('Sync folder') as HTMLInputElement).value).toBe(sync.dir)
    expect((screen.getByLabelText('What the other devices call this one') as HTMLInputElement).value).toBe(sync.name || sync.suggestedName)
  }, FIND)
}

const choose = (name: RegExp) => fireEvent.click(screen.getByRole('checkbox', { name }))
const RECORDS = /^Records, with their links/, CHATS = /^Older chats/

it('has nothing chosen beforehand, says what never leaves, and shows what would go before it asks for a yes', async () => {
  await show(off)
  expect(screen.getAllByRole<HTMLInputElement>('checkbox').map(({ checked }) => checked)).toEqual([false, false])
  expect(screen.getByText(/^Never leaves: passwords and keys.*the conversation on Home, private and incognito messages, drafts/)).toBeTruthy()
  expect(screen.getByText(/^Not possible yet, so it stays here: settings, memory, and the list of extensions/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull()
  answers['POST sync/look'] = () => [200, { look: look() }]
  type('Sync folder', ' /cloud ')
  expect(button('See what would leave').disabled).toBe(true)
  choose(RECORDS)
  fireEvent.click(button('See what would leave'))
  const form = await screen.findByRole('group', { name: 'Begin a sync folder' }, FIND)
  for (const words of ['/real/cloud', 'Records: 15 (Note 12, Task 3) Of these in the trash: 1.', 'Messages on Home: 9', 'Private messages: 2', 'With what looks like a password or a key: 1', 'Nothing has been written yet', 'Nobody can recover this passphrase']) expect(form.textContent).toContain(words)
  // What was not chosen, and what is not there, is not in the list.
  expect(form.textContent).not.toMatch(/Chats:|Drafts and messages/)
  type('Passphrase', 'short'); type('The same passphrase again', 'short')
  expect(button('Yes, sync exactly this').disabled).toBe(true)
  type('Passphrase', PASSPHRASE); type('The same passphrase again', PASSPHRASE + '!')
  expect([button('Yes, sync exactly this').disabled, within(form).getByRole('status').textContent]).toEqual([true, 'The two are not the same.'])
  type('The same passphrase again', PASSPHRASE)
  answers['POST sync'] = status(on)
  fireEvent.click(button('Yes, sync exactly this'))
  expect(await screen.findByText(/^Last sync:/, undefined, FIND)).toBeTruthy()
  expect(asked.slice(1)).toEqual([
    { what: 'POST sync/look', body: { kinds: ['record'], dir: '/cloud' }, header: '1' },
    { what: 'POST sync', body: { dir: '/real/cloud', passphrase: PASSPHRASE, name: 'My laptop', kinds: ['record'], seen: 'exactly-this' }, header: '1' },
  ])
  expect(document.body.innerHTML).not.toContain(PASSPHRASE)
}, 15_000)

it('lets less leave at once, and more only after another look', async () => {
  await show(on)
  expect(screen.getByText(/^May leave this computer: Records.*Older chats/)).toBeTruthy()
  fireEvent.click(button('Change what may leave…'))
  expect(button('Only this from now on').disabled).toBe(true)
  choose(CHATS)
  answers['PATCH sync'] = status({ ...on, kinds: ['record'] })
  fireEvent.click(button('Only this from now on'))
  await waitFor(() => expect(asked.at(-1)).toEqual({ what: 'PATCH sync', body: { kinds: ['record'] }, header: '1' }))
  await waitFor(() => expect(button('Change what may leave…').disabled).toBe(false))
  fireEvent.click(button('Change what may leave…')); choose(CHATS)
  answers['POST sync/look'] = () => [200, { look: look({ there: 'on', kinds: ['record', 'chat'], seen: 'more' }) }]
  answers['PATCH sync'] = status(on)
  fireEvent.click(button('See what would leave'))
  const card = await screen.findByRole('group', { name: 'Let more leave' }, FIND)
  expect(card.textContent).toContain('Chats: 0, with 0 messages')
  expect(asked.at(-1)).toEqual({ what: 'POST sync/look', body: { kinds: ['record', 'chat'] }, header: '1' })
  fireEvent.click(button('Yes, sync exactly this'))
  await waitFor(() => expect(asked.at(-1)).toEqual({ what: 'PATCH sync', body: { kinds: ['record', 'chat'], seen: 'more' }, header: '1' }))
}, 15_000)

it('says what is left in the folder once it is off, and how to take it away', async () => {
  await show({ ...on, on: false, kinds: [] })
  expect(screen.getByText(/^Sync is off, and nothing goes out. Encrypted files of this device that are still in the folder: 2, 2 kB/).textContent).toContain('solum-sync')
  expect(asked.map(({ what }) => what)).toEqual(['GET sync'])
  expect(button('Remove the files of this device…')).toBeTruthy()
})

it('joins with the passphrase from the other device, and says when it is wrong or when the key is not there yet', async () => {
  await show({ ...off, dir: '/cloud', stopped: 'restored' })
  expect(screen.getByText(/A backup was restored in this workspace/)).toBeTruthy()
  answers['POST sync/look'] = () => [200, { look: look({ there: 'wait' }) }]
  expect(screen.getByText(/Nothing goes out before you have looked and said yes again/)).toBeTruthy()
  choose(RECORDS)
  // The folder field is filled from the loaded status one effect later; a click while it is still empty does nothing.
  await waitFor(() => expect(button('See what would leave').disabled).toBe(false))
  fireEvent.click(button('See what would leave'))
  expect(await screen.findByText(/its key file has not arrived yet/, undefined, FIND)).toBeTruthy()
  fireEvent.click(button('Back'))
  answers['POST sync/look'] = () => [200, { look: look({ there: 'join', devices: 1 }) }]
  fireEvent.click(button('See what would leave'))
  await screen.findByRole('group', { name: 'Join the sync folder' }, FIND)
  expect(screen.queryByLabelText('The same passphrase again')).toBeNull()
  const key = 'This passphrase does not open the sync folder, or its key file is not whole yet. Nothing was changed.'
  answers['POST sync'] = () => [400, { error: key, text: { key } }]
  type('Passphrase', 'wrong')
  fireEvent.click(button('Yes, sync exactly this'))
  expect((await screen.findByRole('alert', undefined, FIND)).textContent).toBe(key)
  expect(changed).not.toHaveBeenCalled()
}, 15_000)

it('shows both versions side by side, and sends the choice for exactly those', async () => {
  await show({ ...on, conflicts: [conflict()], conflictCount: 1 })
  const item = screen.getByRole('listitem', { name: 'Plan' }), side = (name: string) => within(item).getByRole('region', { name }).textContent
  expect(side('On this device')).toMatch(/Notesfrom here.*Due dateEmpty/)
  expect(side('Desktop')).toMatch(/Notesfrom there.*Due date/)
  answers['POST sync/conflicts/7'] = () => [409, { error: 'Stale choice: changed.' }]
  fireEvent.click(within(item).getByRole('button', { name: 'Take the one from Desktop' }))
  expect((await screen.findByRole('alert', undefined, FIND)).textContent).toContain('Stale choice')
  // What it is now was read again.
  await waitFor(() => expect(asked.at(-1)!.what).toBe('GET sync'))
  expect(asked.find(({ what }) => what === 'POST sync/conflicts/7')!.header).toBe('1')
  answers['POST sync/conflicts/7'] = status(on)
  await waitFor(() => expect(within(item).getByRole<HTMLButtonElement>('button', { name: 'Keep both' }).disabled).toBe(false))
  fireEvent.click(within(item).getByRole('button', { name: 'Keep both' }))
  await waitFor(() => expect(screen.queryByRole('region', { name: 'Conflicts' })).toBeNull())
  expect(asked.filter(({ what }) => what.includes('conflicts')).map(({ body }) => body)).toEqual([{ keep: 'theirs', seen: 'both-of-them' }, { keep: 'both', seen: 'both-of-them' }])
  expect(changed).toHaveBeenCalledOnce()
})

it('calls a deletion a deletion, and shows how a chat went on', async () => {
  await show({ ...on, conflictCount: 2, conflicts: [conflict({ gone: 'theirs', differences: [], theirsAt: null, unsent: true, kind: 'chat', title: 'Trip' }),
    conflict({ id: 8, kind: 'chat', title: 'Walk', differences: [{ field: 'turns', mine: [{ message: 'Where?', reply: 'Here.' }], theirs: [] }] })] })
  const trip = within(screen.getByRole('listitem', { name: 'Trip' }))
  expect(trip.getByText('Deleted for good.')).toBeTruthy()
  expect(trip.getByText(/was not sent yet/)).toBeTruthy()
  expect(trip.getAllByRole('button').map(({ textContent }) => textContent)).toEqual(['Keep the one on this device', 'Delete it here too, for good'])
  expect(screen.getByRole('listitem', { name: 'Walk' }).textContent).toContain('Where?\n→ Here.')
})

it('says what waits and why, and turns off or removes files only after a yes', async () => {
  await show({ ...on, toSend: 3, excluded: 1, held: { excluded: 4, secret: 5 }, others: 2, devices: [{ id: 'd1', name: 'Old Mac', at }], problem: { error: 'The disk is full.' }, waiting: [{ device: 'Desktop', file: 5, reason: 'missing' }, { device: 'Mini', file: 2, reason: 'here', problem: { error: 'It is being recorded.' } }] })
  for (const words of [/Changes that still go into the folder: 3/, /The disk is full/, /File 5 of Desktop has not arrived yet/, /File 2 of Mini could not be taken over yet: It is being recorded/, /by your exclusion rules: 1/, /not from Solum.*: 2/, /that you exclude: 4\. .*a key: 5/]) expect(screen.getByText(words)).toBeTruthy()
  answers['DELETE sync/devices/d1'] = answers['DELETE sync'] = status({ ...on, devices: [] })
  fireEvent.click(button('Remove the files of Old Mac…'))
  expect(screen.getByRole('group', { name: 'Remove the files of Old Mac?' }).textContent).toContain('could read the folder')
  fireEvent.click(button('Cancel'))
  expect(asked).toHaveLength(1)
  fireEvent.click(button('Remove the files of Old Mac…')); fireEvent.click(button('Remove its files'))
  await waitFor(() => expect(asked.at(-1)!.what).toBe('DELETE sync/devices/d1'))
  await waitFor(() => expect(button('Turn off…').disabled).toBe(false))
  for (const [ask, yes, remove] of [['Turn off…', 'Turn off', false], ['Turn off and remove the files of this device…', 'Turn off and remove', true]] as const) {
    fireEvent.click(button(ask)); fireEvent.click(button(yes))
    await waitFor(() => expect(asked.at(-1)).toMatchObject({ what: 'DELETE sync', body: { remove }, header: '1' }))
    await waitFor(() => expect(button('Turn off…').disabled).toBe(false))
  }
})


it('shows the grouped unavailable status, with no folder, passphrase, conflict or mutation control', async () => {
  answers['GET sync'] = status({...off, unavailable:true})
  render(<WorkspaceApi value={apiOf('key')}><SyncPanel changed={changed}/></WorkspaceApi>)
  await screen.findByText('Device sync is not available in this build. Records and conversations remain on this device.')
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(asked.map(x=>x.what)).toEqual(['GET sync'])
  expect(changed).not.toHaveBeenCalled()
})
