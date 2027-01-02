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
const file = (n: number) => ({ attachment: { id: 'text-' + n, name: 'A projector page.txt', kind: 'file' } as never, picture: { id: 'part-' + n, name: 'A projector page.jpg', kind: 'image' } as never, whole: { id: 'whole-' + n, name: 'A projector page (whole screen).jpg', kind: 'image' } as never })
const domRect = (left: number, top: number, width: number, height: number): DOMRect => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect

beforeEach(() => {
  act(() => initializeI18n().setPreference('en'))
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  Object.assign(document.defaultView!, { PointerEvent: class extends MouseEvent { pointerId = 1 } })
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(500)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(domRect(0, 0, 1000, 500))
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
  vi.spyOn(api, 'homeMoment').mockResolvedValue(file(1) as never)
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
/** One free-pen stroke from a point to another, lifted at the end. */
const stroke = (from: [number, number], to: [number, number]) => {
  pointer('pointerDown', from[0], from[1]); pointer('pointerMove', to[0], to[1]); pointer('pointerUp', to[0], to[1])
}

describe('freezing the screen to draw on it', () => {
  it('takes one picture while recording is off and offers the free pen alone, with undo, clear and ask', async () => {
    show()
    await opened()
    expect(api.freezeScreen).toHaveBeenCalledExactlyOnceWith(false)
    // The owner's decision (2027-01-02): the pen is the one tool — no circle, arrow or highlighter to switch to.
    for (const name of ['Pen', 'Circle', 'Arrow', 'Highlighter']) expect(screen.queryByRole('button', { name })).toBeNull()
    expect(screen.queryByRole('toolbar')).toBeNull()
    expect(screen.getByText(/By keyboard: the arrow keys move a box/)).toBeTruthy()
    // Nothing to take back or clear yet.
    expect(button('Undo').disabled).toBe(true)
    expect(button('Clear the drawing').disabled).toBe(true)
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

  it('draws with the free pen: lifting it opens the question at once with the field focused, and Escape stays staged', async () => {
    const take = vi.spyOn(api, 'homeMoment').mockResolvedValue(file(1) as never)
    show()
    await opened()
    stroke([200, 100], [600, 300])
    expect(await screen.findByText('Marked: 20% to 60% from the left, 20% to 60% from the top.')).toBeTruthy()
    expect(button('Undo').disabled).toBe(false)
    expect(button('Clear the drawing').disabled).toBe(false)
    expect(button('Ask about this part').disabled).toBe(false)
    // Lifting the pen (pointerup) already took the marked part along and went straight to the question, with the whole frozen screen beside it (#954).
    await waitFor(() => expect(take).toHaveBeenCalledExactlyOnceWith(FROZEN.id, { region: { x: 0.2, y: 0.2, width: 0.4, height: 0.4 }, picture: '/9j/', whole: '/9j/' }))
    const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message Solum' })
    await waitFor(() => expect(document.activeElement).toBe(field))
    await waitFor(() => expect(home.draft.value).toBe('Explain the part that I marked.'))
    await waitFor(() => expect(home.draft.attachmentIds).toEqual(['text-1', 'part-1', 'whole-1']))
    expect(api.askHome).not.toHaveBeenCalled()
    expect(document.querySelector('.screen-freeze')!.getAttribute('data-stage')).toBe('ask')
    // Escape leaves the question first, keeps the mark, and only the next Escape closes the overlay.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(close).not.toHaveBeenCalled()
    expect(document.querySelector('.screen-freeze')!.getAttribute('data-stage')).toBe('draw')
    expect(screen.getByRole('application', { name: 'Frozen screen to draw on' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(api.releaseFreeze).toHaveBeenCalledWith(FROZEN.id)
  })

  it('takes back the last stroke with ⌘Z, clears the whole drawing, and keeps a stroke being drawn out of a mark', async () => {
    const take = vi.spyOn(api, 'homeMoment').mockResolvedValue(file(1) as never)
    show()
    await opened()
    // A stroke that starts and is taken away (pointercancel) marks nothing and opens nothing.
    pointer('pointerDown', 100, 100); pointer('pointerMove', 200, 200); pointer('pointerCancel', 200, 200)
    expect(button('Undo').disabled).toBe(true)
    expect(take).not.toHaveBeenCalled()
    // A click alone marks nothing either.
    pointer('pointerDown', 100, 100); pointer('pointerUp', 100, 100)
    expect(take).not.toHaveBeenCalled()
    // Two pen strokes make one box around both.
    stroke([100, 100], [300, 200])
    await waitFor(() => expect(take).toHaveBeenCalledTimes(1))
    // Leave the question so the drawing has the focus again, then draw a second stroke.
    fireEvent.keyDown(window, { key: 'Escape' })
    stroke([400, 300], [500, 400])
    expect(await screen.findByText('Marked: 10% to 50% from the left, 20% to 80% from the top.')).toBeTruthy()
    await waitFor(() => expect(take).toHaveBeenCalledTimes(2))
    fireEvent.keyDown(window, { key: 'Escape' })
    // A stroke still under the pointer is taken back first, and the marks stay.
    pointer('pointerDown', 100, 100); pointer('pointerMove', 200, 150)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByText('Marked: 10% to 50% from the left, 20% to 80% from the top.')).toBeTruthy()
    expect(close).not.toHaveBeenCalled()
    // ⌘Z takes the last stroke back; the first one still marks its own box.
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true })
    expect(await screen.findByText('Marked: 10% to 30% from the left, 20% to 40% from the top.')).toBeTruthy()
    // Clear takes all of it, and there is nothing left to take back or ask about.
    fireEvent.click(button('Clear the drawing'))
    await waitFor(() => expect(button('Clear the drawing').disabled).toBe(true))
    expect(button('Undo').disabled).toBe(true)
    expect(button('Ask about this part').disabled).toBe(true)
    expect(screen.queryByText(/^Marked:/)).toBeNull()
  })

  it('still asks through the button after the question was left, and restores the default question only when none was typed', async () => {
    const take = vi.spyOn(api, 'homeMoment').mockResolvedValue(file(1) as never)
    show()
    await opened()
    stroke([200, 100], [600, 300])
    const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message Solum' })
    await waitFor(() => expect(home.draft.value).toBe('Explain the part that I marked.'))
    fireEvent.change(field, { target: { value: 'How does this work?' } })
    // Escape leaves the question and keeps the mark; the button opens it again with the user's own question.
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(document.querySelector('.screen-freeze')!.getAttribute('data-stage')).toBe('draw')
    fireEvent.click(button('Ask about this part'))
    await waitFor(() => expect(take).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(document.activeElement).toBe(field))
    expect(document.querySelector('.screen-freeze')!.getAttribute('data-stage')).toBe('ask')
    expect(field.value).toBe('How does this work?')
    expect(api.askHome).not.toHaveBeenCalled()
  })

  it('puts the question right beside the box around the mark, inside the stage, not over the picture', async () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.classList.contains('screen-freeze')) return domRect(0, 0, 1440, 800)
      if (this.classList.contains('screen-freeze-stage')) return domRect(0, 0, 1440, 720)
      if (this.classList.contains('screen-freeze-draw')) return domRect(0, 0, 1440, 720)
      if (this.classList.contains('screen-freeze-ask')) return domRect(0, 0, 540, 120)
      return domRect(0, 0, 1000, 500)
    })
    show()
    await opened()
    // On the 1440×720 stage the 1000×500 picture fills it: a stroke from 20% to 40% both ways marks x 288–576, y 144–288.
    stroke([288, 144], [576, 288])
    const panel = document.querySelector('.screen-freeze-ask') as HTMLElement
    await waitFor(() => expect(panel.style.left).toBe('588px'))
    expect(panel.style.top).toBe('156px')
    expect(panel.style.transform).toBe('none')
    // 588 is 12px right of the box's right edge (576), and the panel is centered on the box's middle (216).
    expect(panel.style.left).toBe(String(576 + 12) + 'px')
    expect(panel.style.top).toBe(String(216 - 60) + 'px')
  })

  it('can mark a part with the keyboard: arrows move the box, Shift resizes it and Enter marks it', async () => {
    const take = vi.spyOn(api, 'homeMoment').mockResolvedValue(file(1) as never)
    show()
    const drawing = await opened()
    drawing.focus()
    fireEvent.keyDown(drawing, { key: 'ArrowRight' })
    fireEvent.keyDown(drawing, { key: 'ArrowDown', shiftKey: true })
    fireEvent.keyDown(drawing, { key: 'Enter' })
    // 35% + one step and 30% + one step: a box from 37% to 67% wide and 35% to 67% tall.
    expect(await screen.findByText('Marked: 37% to 67% from the left, 35% to 67% from the top.')).toBeTruthy()
    // Enter marks the box and opens the question for it at once, with the whole box as the marked part.
    await waitFor(() => expect(take).toHaveBeenCalledExactlyOnceWith(FROZEN.id, expect.objectContaining({ region: { x: 0.37, y: 0.35, width: 0.3, height: 0.32 } })))
    const field = await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message Solum' })
    await waitFor(() => expect(document.activeElement).toBe(field))
  })
})
