// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { initializeI18n } from './i18n'
import { WorkspaceApi } from './workspace'
import { ScreenFreeze } from './components/ScreenFreeze'

type HomeSnapshot = Awaited<ReturnType<typeof api.homeConversation>>
const FROZEN = {
  state: 'frozen' as const, id: '12345678-1234-4234-8234-123456789abc', at: '2027-01-02T01:30:00.000Z',
  app: 'Browser', title: 'A projector page', text: 'The lamp is behind the panel.', picture: '/9j/AAAA',
}
let home: HomeSnapshot, close: () => void
const file = (n: number) => ({ attachment: { id: 'text-' + n, name: 'A projector page.txt', kind: 'file' } as never, picture: { id: 'part-' + n, name: 'A projector page.jpg', kind: 'image' } as never })

beforeEach(() => {
  act(() => initializeI18n().setPreference('en'))
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  Object.assign(document.defaultView!, { PointerEvent: class extends MouseEvent { pointerId = 1 } })
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(500)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 500 } as DOMRect)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/')
  home = { workspaceKey: 'fixture', conversation: null, turns: [], queue: [], draft: { value: '', onDevice: false, attachmentIds: [], attachments: [], revision: 0 } } as unknown as HomeSnapshot
  vi.spyOn(api, 'homeConversation').mockImplementation(async () => home)
  vi.spyOn(api, 'homeModelChoices').mockResolvedValue({ workspaceKey: 'fixture', defaultModel: 'claude', models: [{ id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '', efforts: ['low', 'high'] }] } as never)
  vi.spyOn(api, 'mcpServers').mockResolvedValue({ servers: [], grants: { chat: '', meeting: '' } } as never)
  vi.spyOn(api, 'saveHomeDraft').mockImplementation(async (value, onDevice, attachmentIds, expectedRevision, selection) => {
    home = { ...home, draft: { ...home.draft, value, onDevice, attachmentIds, ...(selection && Object.hasOwn(selection, 'modelId') && { modelId: selection.modelId }), revision: expectedRevision + 1 } } as unknown as HomeSnapshot
    return { draft: home.draft } as never
  })
  vi.spyOn(api, 'askHome').mockResolvedValue({} as never)
  vi.spyOn(api, 'releaseFreeze').mockResolvedValue({ released: true })
  vi.spyOn(api, 'freezeScreen').mockResolvedValue({ freeze: FROZEN })
  close = vi.fn()
})

afterEach(() => { cleanup(); vi.restoreAllMocks(); act(() => initializeI18n().setPreference('en')) })

const show = () => render(<WorkspaceApi value={api}><ScreenFreeze workspaceKey="fixture" onExpandHome={vi.fn()} close={close}/></WorkspaceApi>)
const surface = () => screen.findByRole('application', { name: 'Frozen screen to draw on' })
/** Waits for the frozen picture and tells the picture its own size, as loading it does. */
const opened = async () => { const svg = await surface(); fireEvent.load(svg.parentElement!.querySelector('img')!); return svg }
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', x: number, y: number) => fireEvent[type](surfaceSync(), { clientX: x, clientY: y, button: 0, pointerId: 1 })
const surfaceSync = () => screen.getByRole('application', { name: 'Frozen screen to draw on' })
const drag = (tool: string, from: [number, number], to: [number, number]) => {
  fireEvent.click(button(tool))
  pointer('pointerDown', from[0], from[1]); pointer('pointerMove', to[0], to[1]); pointer('pointerUp', to[0], to[1])
}

describe('freezing the screen to draw on it', () => {
  it('takes one picture while recording is off and offers a pen, a circle, an arrow and a highlighter', async () => {
    show()
    await opened()
    expect(api.freezeScreen).toHaveBeenCalledExactlyOnceWith(false)
    for (const name of ['Pen', 'Circle', 'Arrow', 'Highlighter']) expect(button(name).getAttribute('aria-pressed')).toBe(name === 'Pen' ? 'true' : 'false')
    fireEvent.click(button('Arrow'))
    expect(button('Arrow').getAttribute('aria-pressed')).toBe('true')
    expect(button('Pen').getAttribute('aria-pressed')).toBe('false')
    // Nothing to take back yet.
    expect(button('Undo').disabled).toBe(true)
    expect(button('Ask about this part').disabled).toBe(true)
  })

  it('says why the screen was not frozen, and asks macOS only when the user presses the button', async () => {
    vi.mocked(api.freezeScreen).mockResolvedValueOnce({ freeze: { state: 'refused', reason: 'permission', permission: 'missing' } } as never).mockResolvedValueOnce({ freeze: FROZEN } as never)
    show()
    expect((await screen.findByRole('alert')).textContent).toContain('Solum may not record the screen, so nothing was frozen.')
    expect(screen.getByRole('link', { name: 'Open System Settings' }).getAttribute('href')).toContain('Privacy_ScreenCapture')
    fireEvent.click(button('Ask macOS'))
    await opened()
    expect(api.freezeScreen).toHaveBeenNthCalledWith(1, false)
    expect(api.freezeScreen).toHaveBeenNthCalledWith(2, true)
  })

  it.each([
    ['excluded', 'An app or window that your privacy rules leave out is in front'],
    ['secure', 'A password field is in front'],
    ['incognito', 'Solum is incognito, so nothing was frozen'],
    ['unsupported', 'Solum can freeze the screen only in the Mac app.'],
    ['disk', 'The disk is almost full'],
    ['helper', 'The screen could not be frozen. Try again.'],
  ] as const)('fails closed with a clear reason: %s', async (reason, words) => {
    vi.mocked(api.freezeScreen).mockResolvedValue({ freeze: { state: 'refused', reason } } as never)
    show()
    expect((await screen.findByRole('alert')).textContent).toContain(words)
    expect(screen.queryByRole('application')).toBeNull()
    fireEvent.click(button('Retry'))
    await waitFor(() => expect(api.freezeScreen).toHaveBeenCalledTimes(2))
    expect(api.freezeScreen).toHaveBeenLastCalledWith(false)
    fireEvent.click(button('Close'))
    expect(close).toHaveBeenCalledOnce()
    expect(api.releaseFreeze).not.toHaveBeenCalled()
  })

  it('draws a circle, tells where it is, takes back the last mark with ⌘Z, and keeps Escape staged', async () => {
    show()
    await opened()
    drag('Circle', [200, 100], [600, 300])
    expect(await screen.findByText('Marked: 20% to 60% from the left, 20% to 60% from the top.')).toBeTruthy()
    expect(button('Undo').disabled).toBe(false)
    expect(button('Ask about this part').disabled).toBe(false)
    // ⌘Z takes the mark back, a second one has nothing to take.
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    await waitFor(() => expect(button('Undo').disabled).toBe(true))
    expect(screen.queryByText(/^Marked:/)).toBeNull()
    drag('Arrow', [100, 100], [500, 300])
    expect(await screen.findByText('Marked: 10% to 50% from the left, 20% to 60% from the top.')).toBeTruthy()
    // A stroke that is being drawn is cancelled first, and the arrow stays.
    fireEvent.click(button('Pen'))
    pointer('pointerDown', 100, 100); pointer('pointerMove', 200, 150)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByText('Marked: 10% to 50% from the left, 20% to 60% from the top.')).toBeTruthy()
    expect(close).not.toHaveBeenCalled()
    // A second Escape closes the overlay and lets go of the frozen picture.
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(api.releaseFreeze).toHaveBeenCalledWith(FROZEN.id)
  })

  it('hands the marked box and the cut-out part to the same home/moment path and moves on to the question', async () => {
    const take = vi.spyOn(api, 'homeMoment').mockResolvedValue(file(1) as never)
    show()
    await opened()
    drag('Circle', [200, 100], [600, 300])
    fireEvent.click(button('Ask about this part'))
    await waitFor(() => expect(take).toHaveBeenCalledExactlyOnceWith(FROZEN.id, { region: { x: 0.2, y: 0.2, width: 0.4, height: 0.4 }, picture: '/9j/' }))
    // The shared draft gets the two files and the default question, and the question field has the focus.
    const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message Solum' })
    await waitFor(() => expect(home.draft.value).toBe('Explain the part that I marked.'))
    await waitFor(() => expect(home.draft.attachmentIds).toEqual(['text-1', 'part-1']))
    await waitFor(() => expect(document.activeElement).toBe(field))
    expect(api.askHome).not.toHaveBeenCalled()
    // Escape leaves the question first, keeps the mark, and then closes.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(close).not.toHaveBeenCalled()
    expect(screen.getByRole('application', { name: 'Frozen screen to draw on' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
  })

  it('can mark a part with the keyboard: arrows move the box, Shift resizes it and Enter marks it', async () => {
    show()
    const drawing = await opened()
    drawing.focus()
    fireEvent.click(button('Circle'))
    fireEvent.keyDown(drawing, { key: 'ArrowRight' })
    fireEvent.keyDown(drawing, { key: 'ArrowDown', shiftKey: true })
    fireEvent.keyDown(drawing, { key: 'Enter' })
    // 35% + one step and 30% + one step: a box from 37% to 67% wide and 35% to 67% tall.
    expect(await screen.findByText('Marked: 37% to 67% from the left, 35% to 67% from the top.')).toBeTruthy()
  })
})
