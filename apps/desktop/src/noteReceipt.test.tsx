// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap, type OneDbRecord } from './api'
import { ChatAnswer } from './components/ChatAnswer'
import { HomeView } from './components/HomeView'
import { mockHome } from './homeTestFixture'
import { initializeI18n } from './i18n'

const record = (extra: Partial<OneDbRecord> = {}) => ({ id: 'n1', type: 'note', title: '우유 사기', body: '', createdAt: '2026-12-29T00:00:00Z', updatedAt: '2026-12-29T00:00:00Z', ...extra }) as OneDbRecord
const answer = { reply: 'Saved as a note.', modelUsed: 'solum-local', context: [], tools: [{ server: 'Solum', tool: 'save_note', input: {}, outcome: 'answered' as const, text: '', savedNote: { recordId: 'n1', title: '우유 사기' } }] }
const undo = () => screen.queryByRole('button', { name: 'Undo' })
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => initializeI18n().setPreference('en')) })

describe('a note saved from the chat', () => {
  it('shows its title, opens it, and takes it back', async () => {
    vi.spyOn(api, 'recordsOf').mockResolvedValue({ records: [record()] })
    const remove = vi.spyOn(api, 'remove').mockResolvedValue({ deleted: true }), open = vi.fn()
    render(<ChatAnswer answer={answer} modelName={id => id} visible onOpenRecord={open}/>)
    expect(screen.getByText('Saved as a note.')).toBeTruthy()
    // The line says all of it, so there are no details to open.
    expect(screen.queryByText('Answer details')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '우유 사기' })); expect(open).toHaveBeenCalledExactlyOnceWith('n1')
    await waitFor(() => expect(undo()).toBeTruthy())
    await act(async () => { fireEvent.click(undo()!) })
    expect(remove).toHaveBeenCalledExactlyOnceWith('n1')
    expect(screen.getByText('“우유 사기” is in the trash.')).toBeTruthy()
    expect(undo()).toBeNull()
  })

  it('offers no Undo for one that was worked on, or that is gone', async () => {
    const look = vi.spyOn(api, 'recordsOf').mockResolvedValue({ records: [record({ title: '우유와 계란', updatedAt: '2026-12-29T01:00:00Z' })] })
    render(<ChatAnswer answer={answer} modelName={id => id} visible/>)
    expect(await screen.findByText('우유와 계란')).toBeTruthy(); expect(undo()).toBeNull()
    cleanup(); look.mockResolvedValue({ records: [] })
    render(<ChatAnswer answer={answer} modelName={id => id} visible/>)
    expect(await screen.findByText('“우유 사기” is in the trash.')).toBeTruthy(); expect(undo()).toBeNull()
  })

  it('keeps Undo when it did not work, and says why', async () => {
    vi.spyOn(api, 'recordsOf').mockResolvedValue({ records: [record()] }); vi.spyOn(api, 'remove').mockRejectedValue(new Error('No connection.'))
    render(<ChatAnswer answer={answer} modelName={id => id} visible/>)
    await waitFor(() => expect(undo()).toBeTruthy())
    await act(async () => { fireEvent.click(undo()!) })
    expect(screen.getByRole('alert').textContent).toBe('No connection.'); expect(undo()).toBeTruthy()
  })

  it('can be asked for without any AI, while a question cannot be sent', async () => {
    const home = mockHome('key')
    render(<HomeView data={{ settings: DEFAULT_SOLUM_SETTINGS, workspaceKey: 'key', models: [{ id: 'solum-local', name: 'Solum Local', kind: 'local', available: true, note: '' }], conversations: [], evaluatedDashboards: [], records: [] } as unknown as Bootstrap}
      refresh={async () => {}} visible picked="" defaultModel="solum-local" selectModel={() => {}}/>)
    const send = () => screen.getByRole('button', { name: 'Send message' }) as HTMLButtonElement, write = (value: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value } })
    await waitFor(() => expect(home.get).toHaveBeenCalled())
    write('What is due on Friday?'); expect(send().disabled).toBe(true)
    write('메모해줘: 우유 사기'); await waitFor(() => expect(send().disabled).toBe(false))
    await act(async () => { fireEvent.click(send()) })
    expect(home.ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: '메모해줘: 우유 사기' }))
  })
})
