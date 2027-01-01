// @vitest-environment jsdom
import { setupTo } from './setupTestFlow'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import type { MemoryAbout } from '../../../packages/core/src/types'
import { api, type Bootstrap } from './api'
import { MemoryManagement } from './components/MemoryManagement'
import { OnboardingModal } from './components/OnboardingModal'
import { RegisteredMemoryCatalog } from './components/RegisteredMemoryCatalog'
import { initializeI18n } from './i18n'

const own: MemoryAbout = { search: 'solum', pages: 'edit', links: true, copy: true, keeps: 'until-changed', outside: 'nothing' }
const forest: MemoryAbout = { search: 'own', pages: 'read', links: false, copy: false, keeps: 'own-rules', outside: 'unknown' }
const mem0: MemoryAbout = { ...own, search: 'own', keeps: 'unknown', outside: { says: 'Pages go to the server.' } }
const status = (kind: Bootstrap['memoryStatuses'][number]['kind'], about?: MemoryAbout, more: object = {}) => ({ kind, rootDir: '/' + kind, fileCount: 1, pendingProposals: 0, currentRevision: '1', instance: 'i-' + kind, ...(about && { about }), ...more })
const data = (more: Partial<Bootstrap> = {}) => ({
  workspaceDir: '/w', workspaceKey: 'key', models: [{ id: 'solum-local', name: 'Solum Local', kind: 'builtin', available: true, note: '' }], activeMemorySystem: 'memory-forest',
  memoryStatuses: [status('memory-forest', own), status('llm-wiki', own)], settings: structuredClone(DEFAULT_SOLUM_SETTINGS), exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, ...more,
}) as unknown as Bootstrap
/** Presses a button once it is there and can be pressed: Finish setup settles for a moment after the last page appears (#935). */
const press = async (name: string) => {
  await waitFor(() => expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled).toBe(false))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
    // Finish refreshes the dialog before it releases its save lock.
    if (name === 'Finish setup') await new Promise(resolve => setTimeout(resolve, 0))
  })
}
const agree = () => fireEvent.click(screen.getByRole('checkbox', { name: /New notes and searches/ }))
const says = (name: string) => within(screen.getByRole('list', { name })).getAllByRole('listitem').map(item => item.textContent)

beforeEach(() => {
  act(() => initializeI18n().setPreference('en'))
  HTMLDialogElement.prototype.showModal = function () { this.open = true }; HTMLDialogElement.prototype.close = function () { this.open = false }
  const connections = { clis: [], ollama: { installed: false, running: false, modelCount: 0, note: '' }, agents: [], inboxOpen: false, signInChecked: true }
  vi.spyOn(api, 'onboarding').mockResolvedValue({ connections }); vi.spyOn(api, 'onboardingSignIn').mockResolvedValue({ connections }); vi.spyOn(api, 'installState').mockResolvedValue({ install: null })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

function setup(first: Bootstrap, then = first) {
  const settings = vi.spyOn(api, 'updateSettings').mockResolvedValue({ settings: first.settings }), close = vi.fn()
  let now = first
  vi.spyOn(api, 'bootstrap').mockImplementation(async () => now)
  const ui = () => <OnboardingModal data={now} refresh={async () => { view.rerender(ui()) }} defaultModel="solum-local" close={close}/>
  const view = render(ui())
  setupTo('memory')
  return { settings, close, change: () => { now = then } }
}

it('says in each card what the memory can do, and leaves nothing out that is not known', () => {
  render(<MemoryManagement data={data({ memoryStatuses: [status('memory-forest', forest, { readOnly: true }), status('llm-wiki', own), status('custom:mem0', mem0, { name: 'Mem0', pluginDir: '/p' }), status('custom:away', undefined, { name: 'Away', problem: 'Gone' })] as never })} refresh={vi.fn()}/>)
  expect(says('What Memory Forest can do')).toEqual(['Search: its own. The search settings of Solum do not count there.', 'Pages: Solum only reads them. Its own agents write there.', 'Links: Solum does not show where they lead.',
    'Copies: its pages cannot be copied out from here.', 'How long: its own rules decide that.', 'This computer: whether something leaves it is not known.'])
  expect(says('What LLM Wiki can do').at(-1)).toBe('This computer: Solum sends nothing of it anywhere. Another program that syncs its folder can.')
  expect(says('What Mem0 can do').slice(4)).toEqual(['How long: not known.', 'What leaves this computer, in its own words: Pages go to the server.'])
  expect(screen.getByText('Solum has not checked what a plugin says of itself.')).toBeTruthy()
  expect(screen.getByText('It is not loaded, so what it can do is not known now.')).toBeTruthy()
  cleanup()
  render(<RegisteredMemoryCatalog memoryStatuses={[status('custom:mem0', mem0, { name: 'Mem0' })] as never} activeMemorySystem="memory-forest"/>)
  fireEvent.click(within(screen.getByRole('article',{name:'Mem0'})).getByRole('button',{name:'Manage'}))
  expect(says('What Mem0 can do')).toHaveLength(6)
})

it('shows in Setup what a folder is before it is connected, and picks the memory that it holds', async () => {
  const look = vi.spyOn(api, 'lookAtMemoryFolder').mockResolvedValueOnce({ is: 'other', pages: 5000, more: true, adds: [] }).mockResolvedValueOnce({ is: 'llm-wiki', kind: 'llm-wiki', pages: 7, more: false, adds: ['log.md'], about: own })
  const connect = vi.spyOn(api, 'connect').mockResolvedValue({} as never), { close } = setup(data())
  expect(says('What Memory Forest can do')).toHaveLength(6)
  const field = screen.getByLabelText('Connect an existing memory folder (optional)')
  fireEvent.change(field, { target: { value: ' /vault ' } })
  expect(screen.queryByRole('list', { name: 'What Memory Forest can do' })).toBeNull()
  await press('Look at this folder')
  expect(look).toHaveBeenLastCalledWith('/vault')
  expect(screen.getByRole('group', { name: 'What is in this folder' }).textContent).toMatch(/5000\+ Markdown files, so it cannot be connected as it is/)
  // It cannot be connected, so Setup does not end with it.
  expect((screen.getByRole('button', { name: 'Finish setup' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(field, { target: { value: '/wiki' } })
  await press('Look at this folder')
  expect((screen.getByRole('radio', { name: /^LLM Wiki/ }) as HTMLInputElement).checked).toBe(true)
  expect(screen.getByRole('group', { name: 'What is in this folder' }).textContent).toContain('This is an LLM Wiki with 7 pages.Connecting it adds what is missing, and changes no page: log.md')
  expect(connect).not.toHaveBeenCalled()
  agree()
  await press('Finish setup')
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(connect).toHaveBeenCalledExactlyOnceWith('llm-wiki', '/wiki', 'i-memory-forest')
})

it('says in Setup who does the night work where the memory is chosen, and that a connected forest is left alone', async () => {
  const look = vi.spyOn(api, 'lookAtMemoryFolder').mockResolvedValue({ is: 'agent-forest', pages: 12, more: false, adds: [], about: forest })
  const connect = vi.spyOn(api, 'connect').mockResolvedValue({} as never), { close } = setup(data())
  screen.getByText('Solum’s nightly run does its night work on this memory.')
  const field = screen.getByLabelText('Connect an existing memory folder (optional)')
  fireEvent.change(field, { target: { value: ' /studio ' } })
  await press('Look at this folder')
  expect(look).toHaveBeenLastCalledWith('/studio')
  screen.getByText('Solum only reads this folder and leaves it as it is. The night work there is done elsewhere.')
  expect(screen.queryByText('Solum’s nightly run does its night work on this memory.')).toBeNull()
  expect((screen.getByRole('radio', { name: /^Memory Forest/ }) as HTMLInputElement).checked).toBe(true)
  agree()
  await press('Finish setup')
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(connect).toHaveBeenCalledExactlyOnceWith('memory-forest', '/studio', 'i-memory-forest')
})

it('adds a plugin in Setup only after what it says was shown, and begins with it when Setup ends', async () => {
  const added = data({ memoryStatuses: [...data().memoryStatuses, status('custom:mem0', mem0, { name: 'Mem0', pluginDir: '/mem0' })] as never })
  vi.spyOn(api, 'lookAtMemoryPlugin').mockResolvedValue({ id: 'mem0', name: 'Mem0', digest: 'd', about: { ...mem0, search: 'unknown' } })
  const switched = vi.spyOn(api, 'switchMemory').mockResolvedValue({} as never), { close, change } = setup(data(), added)
  const add = vi.spyOn(api, 'addMemoryPlugin').mockImplementation(async () => { change(); return { kind: 'custom:mem0', status: added.memoryStatuses[2] } })
  fireEvent.click(screen.getByText('More', {selector:'summary,summary *'}))
  fireEvent.click(screen.getByRole('radio', { name: /^Add another memory/ }))
  fireEvent.change(screen.getByLabelText('Plugin folder'), { target: { value: '/mem0' } })
  await press('Add')
  expect(says('What Mem0 can do')[0]).toBe('Search: known once it runs. Without one of its own, Solum searches it.')
  expect(add).not.toHaveBeenCalled()
  await press('Run and add')
  expect(add).not.toHaveBeenCalled()
  screen.getByText('Ready to connect when you finish setup.')
  agree()
  await press('Finish setup')
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(add).toHaveBeenCalledExactlyOnceWith('/mem0', undefined, 'd', 'i-memory-forest')
  expect(switched).not.toHaveBeenCalled()
})

it('shows no answer for a folder or a plugin that is not in the field any more', async () => {
  let answer: (value: never) => void = () => {}
  vi.spyOn(api, 'lookAtMemoryPlugin').mockImplementation(() => new Promise(resolve => { answer = resolve }))
  render(<MemoryManagement data={data()} refresh={vi.fn()}/>)
  fireEvent.change(screen.getByLabelText('Plugin folder'), { target: { value: '/one' } })
  await press('Add')
  fireEvent.change(screen.getByLabelText('Plugin folder'), { target: { value: '/two' } })
  await act(async () => answer({ id: 'one', name: 'One', digest: 'd', about: mem0 } as never))
  expect(screen.queryByRole('button', { name: 'Run and add' })).toBeNull()
})

it('uses a folder of notes with the plugin that comes with Solum, after one question about that folder', async () => {
  vi.spyOn(api, 'includedMemoryPlugins').mockResolvedValue([{ source: 'solum:memory-plugin-markdown', id: 'markdown-folder', name: 'Markdown folder' }])
  const look = vi.spyOn(api, 'lookAtMemoryPlugin').mockResolvedValue({ id: 'markdown-folder', name: 'Markdown folder', digest: 'd', about: mem0, replaces: 'solum:memory-plugin-markdown#/old' })
  const add = vi.spyOn(api, 'addMemoryPlugin').mockResolvedValue({ kind: 'custom:markdown-folder', status: status('custom:markdown-folder', mem0, { name: 'Markdown folder' }) } as never)
  render(<MemoryManagement data={data({ memoryStatuses: [...data().memoryStatuses, status('custom:markdown-folder', mem0, { name: 'Markdown folder', pluginDir: 'solum:memory-plugin-markdown#/old' })] as never })} refresh={vi.fn()}/>)
  screen.getByText('/old')
  const form = within(await screen.findByRole('form', { name: 'Markdown folder' }))
  expect((form.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.change(form.getByLabelText('Folder with your notes'), { target: { value: ' /Users/me/My notes ' } })
  await act(async () => { fireEvent.click(form.getByRole('button', { name: 'Add' })) })
  expect(look).toHaveBeenCalledExactlyOnceWith('solum:memory-plugin-markdown#/Users/me/My notes')
  const question = within(form.getByRole('group', { name: 'Run this plugin?' }))
  question.getByText(/^This plugin comes with Solum\. It runs with all the rights/); question.getByText('/Users/me/My notes'); question.getByText('It takes the place of the plugin with the same name in /old.')
  expect(add).not.toHaveBeenCalled()
  await press('Run and add')
  expect(add).not.toHaveBeenCalled()
  agree()
  await press('Replace memory')
  expect(add).toHaveBeenCalledExactlyOnceWith('solum:memory-plugin-markdown#/Users/me/My notes', undefined, 'd', 'i-memory-forest')
  expect(screen.queryByRole('group', { name: 'Run this plugin?' })).toBeNull()
  // Another folder of code is asked for in the other card, and never in this one.
  look.mockRejectedValueOnce(new Error('No such folder'))
  fireEvent.change(form.getByLabelText('Folder with your notes'), { target: { value: '/gone' } })
  await act(async () => { fireEvent.click(form.getByRole('button', { name: 'Add' })) })
  form.getByText('No such folder'); expect(screen.getAllByText('No such folder')).toHaveLength(1)
})

it('waits for the first choice, including the built-in default, and saves it only at Finish setup', async () => {
  const initial = data()
  initial.memoryStatuses = initial.memoryStatuses.map(status => ({ ...status, connected: false }))
  const connect = vi.spyOn(api, 'switchMemory').mockResolvedValue({} as never)
  const {close} = setup(initial)
  expect(screen.queryByRole('radio', { checked: true })).toBeNull()
  expect((screen.getByRole('button', { name: 'Finish setup' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('radio', { name: /^Memory Forest/ }))
  expect(connect).not.toHaveBeenCalled()
  expect(screen.queryByRole('checkbox', { name: /New notes and searches/ })).toBeNull()
  await press('Finish setup')
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(connect).toHaveBeenCalledExactlyOnceWith('memory-forest', 'i-memory-forest', undefined)
})

it('retries the remaining settings without connecting the same memory twice', async () => {
  const initial = data(), saved = data({activeMemorySystem:'llm-wiki'})
  saved.memoryStatuses = saved.memoryStatuses.map(row => ({...row,connected:row.kind==='llm-wiki',instance:'new-'+row.kind}))
  const connect = vi.spyOn(api, 'switchMemory').mockResolvedValue({active:'llm-wiki', status:saved.memoryStatuses[1]!})
  const {settings,close,change} = setup(initial,saved)
  settings.mockRejectedValueOnce(new Error('Try again'))
  fireEvent.click(screen.getByRole('radio', {name:/^LLM Wiki/}))
  agree()
  await press('Finish setup')
  expect(close).not.toHaveBeenCalled()
  change()
  await press('Finish setup')
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(settings).toHaveBeenCalledTimes(2)
  expect(connect).toHaveBeenCalledOnce()
})

it('keeps the memory page for a press that comes straight after Next, and draws Finish setup as its own button', async () => {
  const settings = vi.spyOn(api, 'updateSettings').mockResolvedValue({ settings: data().settings }), close = vi.fn()
  vi.spyOn(api, 'bootstrap').mockResolvedValue(data())
  render(<OnboardingModal data={data()} refresh={vi.fn()} defaultModel="solum-local" close={close}/>)
  setupTo('permissions')
  const next = screen.getByRole('button', { name: 'Next' })
  await act(async () => { fireEvent.click(next) })
  // The element that was Next is gone instead of turning into Finish setup (without a key React keeps the one button; issue 935).
  expect(next.isConnected).toBe(false)
  expect(screen.getByRole('heading', { name: 'Workspace & Memory' })).toBeTruthy()
  // A second press that lands on Finish setup at once does nothing: it settles for a moment first (#935).
  const finish = screen.getByRole('button', { name: 'Finish setup' }) as HTMLButtonElement
  expect(finish.disabled).toBe(true)
  await act(async () => { fireEvent.click(finish); fireEvent.click(finish) })
  expect(settings).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled()
  // An explicit press of its own finishes Setup, and records that the memory choice was offered.
  await waitFor(() => expect(finish.disabled).toBe(false))
  await act(async () => { fireEvent.click(finish) })
  await waitFor(() => expect(close).toHaveBeenCalledOnce())
  expect(settings).toHaveBeenCalledExactlyOnceWith({ general: { onboardingCompleted: true, memoryChoiceOffered: true } })
})

it('opens on the memory page when Setup is entered from the Dashboard for the memory choice', async () => {
  vi.spyOn(api, 'bootstrap').mockResolvedValue(data())
  render(<OnboardingModal data={data()} refresh={vi.fn()} defaultModel="solum-local" close={vi.fn()} startAt="memory"/>)
  expect(screen.getByRole('heading', { name: 'Workspace & Memory' })).toBeTruthy()
  expect(screen.getByText('4 of 4')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Next' })).toBeNull()
})

it('goes on to the second page when Enter is pressed in a field of the first page, and saves nothing', async () => {
  const settings = vi.spyOn(api, 'updateSettings').mockResolvedValue({ settings: data().settings }), close = vi.fn()
  vi.spyOn(api, 'bootstrap').mockResolvedValue(data())
  const fixture = data({ models: [{ id: 'apple-intelligence', kind: 'local', name: 'Apple Intelligence', available: true, note: '' }] })
  render(<OnboardingModal data={fixture} refresh={vi.fn()} defaultModel="solum-local" close={close}/>)
  const tile = screen.getByRole('radio', { name:/Apple Intelligence/ })
  tile.focus()
  await act(async () => { fireEvent.keyDown(tile, { key: 'Enter' }) })
  expect(screen.getByRole('heading', { name: 'Choose your agents' })).toBeTruthy()
  expect(settings).not.toHaveBeenCalled(); expect(close).not.toHaveBeenCalled()
})
