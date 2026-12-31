// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { ChatAnswer } from './components/ChatAnswer'
import { initializeI18n } from './i18n'

const answer = { reply: 'Saved as a note.', modelUsed: 'claude', context: [], tools: [{ server: 'Solum', tool: 'save_note', input: {}, outcome: 'answered' as const, text: '', savedNote: { recordId: 'n1', receiptId:'receipt1', title: '우유 사기' } }] }
const undo = () => screen.queryByRole('button', { name: 'Undo' })
afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => initializeI18n().setPreference('en')) })

describe('a note saved from the chat', () => {
  it('shows its title, opens it, and takes it back', async () => {
    vi.spyOn(api, 'savedNote').mockResolvedValue({ state: 'new', title: '우유 사기' })
    const back = vi.spyOn(api, 'undoSavedNote').mockResolvedValue({ state: 'trash', title: '우유 사기' }), open = vi.fn()
    render(<ChatAnswer answer={answer} modelName={id => id} visible onOpenRecord={open}/>)
    expect(screen.getByText('Saved as a note.')).toBeTruthy()
    // The line says all of it, so there are no details to open.
    expect(screen.queryByText('Answer details')).toBeNull()
    await screen.findByRole('button', {name:'우유 사기'});
    fireEvent.click(screen.getByRole('button', { name: '우유 사기' })); expect(open).toHaveBeenCalledExactlyOnceWith('n1')
    await waitFor(() => expect(undo()).toBeTruthy())
    await act(async () => { fireEvent.click(undo()!) })
    expect(back).toHaveBeenCalledExactlyOnceWith('n1','receipt1')
    expect(screen.getByText('“우유 사기” is in the trash.')).toBeTruthy()
    expect(undo()).toBeNull()
  })

  it('says of a chat that stays here that the note is an ordinary one', async () => {
    vi.spyOn(api, 'savedNote').mockResolvedValue({ state: 'new' })
    const { rerender } = render(<ChatAnswer answer={answer} modelName={id => id} visible stays/>)
    expect(await screen.findByText(/an AI that may search your notes can find it/)).toBeTruthy()
    rerender(<ChatAnswer answer={answer} modelName={id => id} visible/>)
    expect(screen.queryByText(/an AI that may search your notes/)).toBeNull()
  })

  it('says it in the language of the app', async () => {
    vi.spyOn(api, 'savedNote').mockResolvedValue({ state: 'new' })
    act(() => initializeI18n().setPreference('ko'))
    render(<ChatAnswer answer={answer} modelName={id => id} visible/>)
    expect(await screen.findByText('메모로 저장했어요.')).toBeTruthy()
    expect(await screen.findByRole('button', { name: '되돌리기' })).toBeTruthy()
  })

  it('offers no Undo for one that was worked on or is gone, and claims no trash without knowing', async () => {
    const look = vi.spyOn(api, 'savedNote').mockResolvedValue({ state: 'changed', title: '우유와 계란' })
    const show = () => { cleanup(); render(<ChatAnswer answer={answer} modelName={id => id} visible/>) }
    show(); expect(await screen.findByText('우유와 계란')).toBeTruthy(); expect(undo()).toBeNull()
    look.mockResolvedValue({ state: 'trash', title: '우유 사기' })
    show(); expect(await screen.findByText('“우유 사기” is in the trash.')).toBeTruthy(); expect(undo()).toBeNull()
    look.mockResolvedValue({ state: 'missing' })
    show(); expect(await screen.findByText('“우유 사기” is not in Solum any more.')).toBeTruthy(); expect(undo()).toBeNull()
    look.mockRejectedValue(new Error('No connection.'))
    show(); await act(async () => { await Promise.resolve() })
    expect(screen.getByText('우유 사기')).toBeTruthy(); expect(screen.queryByText(/trash|any more/)).toBeNull(); expect(undo()).toBeNull()
  })

  it('keeps Undo when it did not work, and drops it when the note was changed meanwhile', async () => {
    const look = vi.spyOn(api, 'savedNote').mockResolvedValue({ state: 'new', title: '우유 사기' }), back = vi.spyOn(api, 'undoSavedNote').mockRejectedValue(new Error('No connection.'))
    render(<ChatAnswer answer={answer} modelName={id => id} visible/>)
    await waitFor(() => expect(undo()).toBeTruthy())
    await act(async () => { fireEvent.click(undo()!) })
    expect(screen.getByRole('alert').textContent).toBe('No connection.'); expect(undo()).toBeTruthy()
    back.mockRejectedValue(Object.assign(new Error('This note was changed.'), { status: 409 })); look.mockResolvedValue({ state: 'changed', title: '우유와 계란' })
    await act(async () => { fireEvent.click(undo()!) })
    expect(screen.getByRole('alert').textContent).toBe('This note was changed.'); expect(undo()).toBeNull(); expect(screen.getByText('우유와 계란')).toBeTruthy()
  })
})
