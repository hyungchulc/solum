// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import type { Api, Bootstrap, OneDbRecord } from './api'
import { ContextMenuLayer, installContextMenu } from './contextMenu'
import { messageMenuItems } from './contextMenus'
import { HomeTurn } from './components/HomeTurn'
import { MeetingsView } from './components/MeetingsView'
import { initializeI18n, translate } from './i18n'
import { WorkspaceApi } from './workspace'

const t = (key: Parameters<typeof translate>[1]) => translate('en', key)
let stop: (() => void) | undefined
const packaged = () => { stop = installContextMenu({ development: false, onRefresh: vi.fn() }) }

beforeEach(() => {
  act(() => initializeI18n().setPreference('en'))
  packaged()
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => { cleanup(); stop?.(); stop = undefined; vi.restoreAllMocks(); vi.clearAllMocks() })

const rightClick = (element: Element) => { const event = createEvent.contextMenu(element, { clientX: 20, clientY: 30 }); fireEvent(element, event); return event }

describe('the menu of a message in Home', () => {
  it('offers Copy, Reply and Make a task of it, and Reply hands the message over', () => {
    const reply = vi.fn(), makeTask = vi.fn(), copy = vi.fn()
    const active = { id: 'a1', message: 'What is on my plate today?', onDevice: false, phase: 'running' as const, startedAt: '2027-01-01T00:00:00Z' }
    render(<><ContextMenuLayer/><HomeTurn active={active} live={{}} several={false} nameOf={id => id} model="auto" deciding={false} decide={vi.fn()} cancel={vi.fn()} stop="Stop"
      messageMenu={text => messageMenuItems({ t, text, onCopy: copy, onReply: reply, onMakeTask: makeTask })}/></>)
    const event = rightClick(screen.getByText('What is on my plate today?'))
    expect(event.defaultPrevented).toBe(true)
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Copy', 'Reply', 'Make a task of it'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Reply' }))
    expect(reply).toHaveBeenCalledWith('What is on my plate today?')
    rightClick(screen.getByText('What is on my plate today?'))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Make a task of it' }))
    expect(makeTask).toHaveBeenCalledWith('What is on my plate today?')
    expect(copy).not.toHaveBeenCalled()
    // A right click in the writing field still belongs to the system.
    render(<><ContextMenuLayer/><textarea aria-label="write"/></>)
    const field = createEvent.contextMenu(screen.getByLabelText('write'))
    fireEvent(screen.getByLabelText('write'), field)
    expect(field.defaultPrevented).toBe(false)
  })
})

describe('the menu of a meeting', () => {
  const meeting = (id: string, more: Partial<OneDbRecord> = {}): OneDbRecord => ({
    id, type: 'event', title: 'Meeting ' + id, body: '', status: 'inbox', priority: 'medium', tags: [], properties: { kind: 'meeting' }, provenance: 'user_direct', attachments: [],
    startAt: `2026-12-0${id}T09:00:00Z`, createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', ...more,
  })
  const api = {
    recording: vi.fn(async () => ({ recording: null })), endRecording: vi.fn(), audio: vi.fn(), update: vi.fn(async (..._: unknown[]) => ({ record: meeting('1') })),
    summarize: vi.fn(), makeMeetingTasks: vi.fn(), undoMeetingTasks: vi.fn(), autoSummary: vi.fn(async () => ({ completion: null, speech: { here: false, canAsk: false } })),
    remove: vi.fn(async () => ({ deleted: true })),
  }
  const models = [{ id: 'auto', name: 'Auto', kind: 'builtin', provider: '' }, { id: 'claude', name: 'Claude', kind: 'cloud', provider: 'anthropic' }]
  const refresh = vi.fn(async () => {}), open = vi.fn(), start = vi.fn()
  const show = async () => {
    const data = { records: [meeting('1')], models, settings: DEFAULT_SOLUM_SETTINGS } as unknown as Bootstrap
    render(<WorkspaceApi value={api as unknown as Api}><ContextMenuLayer/><MeetingsView data={data} visible defaultModel="claude" refresh={refresh} open={open} start={start} openRecord={() => {}}/></WorkspaceApi>)
    await act(async () => {})
  }

  it('offers Open, Copy link, Rename and Move to trash, and does each', async () => {
    const writeText = vi.fn(async () => undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await show()
    const row = screen.getByRole('button', { name: /^Meeting 1/ })
    const items = () => screen.getAllByRole('menuitem').map(item => item.textContent)
    rightClick(row); expect(items()).toEqual(['Open', 'Copy link', 'Rename', 'Move to trash'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open' })); expect(open).toHaveBeenCalledWith('1')
    rightClick(row); fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link' }))
    expect(writeText).toHaveBeenCalledWith('[Meeting 1](solum://record/1)')
    // Rename is asked in a small dialog and saved as a change of the one record.
    rightClick(row); fireEvent.click(screen.getByRole('menuitem', { name: 'Rename' }))
    const input = await screen.findByLabelText('Title') as HTMLInputElement
    expect(input.value).toBe('Meeting 1')
    fireEvent.change(input, { target: { value: 'Weekly planning' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await vi.waitFor(() => expect(api.update).toHaveBeenCalledWith('1', { title: 'Weekly planning' }, { title: 'Meeting 1' }))
    await vi.waitFor(() => expect(screen.queryByLabelText('Title')).toBeNull())
    // Move to trash moves it to the trash of One DB and reads the workspace again.
    rightClick(row); fireEvent.click(screen.getByRole('menuitem', { name: 'Move to trash' }))
    await vi.waitFor(() => expect(api.remove).toHaveBeenCalledWith('1'))
    expect(refresh).toHaveBeenCalled()
  })
})
