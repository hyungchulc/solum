// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { NativeTimelineWindow } from './components/NativeTimelineWindow'
import { nativeTimelineWindow } from './nativeTimelineWindow'
import { homeConversationFixture, homeTurnFixture, mockHome } from './homeTestFixture'

const callbacks = vi.hoisted(() => new Map<string, (event: { payload: number }) => void>())
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async (name: string, handler: (event: { payload: number }) => void) => { callbacks.set(name, handler); return () => callbacks.delete(name) }) }))

const context = (workspaceKey: string) => ({ workspaceKey, shortcut: 'CommandOrControl+Shift+Space', language: 'en' as const, homeLocalOnly: false, defaultModel: 'quota', pictureOutside: '' as const, identity: { assistantName: '', assistantIcon: 'solum' as const }, appearance: DEFAULT_SOLUM_SETTINGS.appearance, voice: { language: '' as const, elsewhere: false, privateMode: false, speaksHere: false, incognito: false, sendOnRelease: false } })
const frame = (id: string, title: string, text: string, picture: string) => ({ id, at: Date.parse('2026-12-30T05:00:00Z'), app: 'Browser', title, text, bookmarked: false, picture })

const shapes = [{ kind: 'line', from: { x: 0.1, y: 0.2 }, to: { x: 0.5, y: 0.2 } }, { kind: 'label', x: 0.2, y: 0.3, text: 'lens' }]
const drawn = (text: string) => text + '\n\n```solum-drawing\n' + JSON.stringify({ place: 'card', shapes }) + '\n```'
const COPY = 'The lamp shines through the panel.\n\nLine from 10%, 20% to 50%, 20%\nLabel “lens” at 20%, 30%'
const REPLY = drawn('The lamp shines through the panel.')
const PICTURE_SHAPES = [
  { kind: 'line', from: { x: 0.1, y: 0.2 }, to: { x: 0.5, y: 0.2 } },
  { kind: 'circle', x: 0.5, y: 0.5, r: 0.2 },
  { kind: 'label', x: 0.2, y: 0.3, text: 'lens' },
]
const pictureDrawn = (text: string) => text + '\n\n```solum-drawing\n' + JSON.stringify({ place: 'picture', shapes: PICTURE_SHAPES }) + '\n```'
const PICTURE_COPY = 'The lamp shines through the panel.\n\nLine from 10%, 20% to 50%, 20%\nCircle at 50%, 50% with radius 20%\nLabel “lens” at 20%, 30%'

const writeText = vi.fn(async (_: string) => {})
let home: ReturnType<typeof mockHome>
let reply = ''

const surface = () => screen.getByRole('application', { name: 'Picture of the screen to draw on' })
const question = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message Solum' })
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name })
const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', clientX = 0, clientY = 0) => fireEvent[type](surface(), { clientX, clientY, button: 0, pointerId: 1 })
const circle = () => { pointer('pointerDown', 200, 100); pointer('pointerMove', 600, 100); pointer('pointerMove', 600, 300); pointer('pointerMove', 200, 300); pointer('pointerUp', 200, 300) }
const openChat = async () => { const open = await screen.findByRole('button', { name: 'Find a moment' }); if (open.getAttribute('aria-pressed') !== 'true') fireEvent.click(open) }
const drawAndUse = async () => {
  await openChat()
  const draw = await screen.findByRole<HTMLButtonElement>('button', { name: 'Draw to ask' })
  await waitFor(() => expect(draw.disabled).toBe(false))
  fireEvent.click(draw); circle(); fireEvent.click(button('Use this part'))
  await waitFor(() => expect(home.read().draft.attachmentIds).toEqual(['text-1', 'part-1']))
}
const card = () => screen.getByRole('region', { name: 'Answer beside the mark' })

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  callbacks.clear(); localStorage.clear()
  reply = REPLY
  vi.spyOn(api, 'timelineContext').mockResolvedValue(context('fixture'))
  vi.spyOn(api, 'homeModelChoices').mockResolvedValue({ workspaceKey: 'fixture', defaultModel: 'quota', models: [
    { id: 'quota', name: 'Quota', kind: 'builtin', available: true, note: '' },
    { id: 'fixture-model', name: 'Fixture Model', kind: 'cli', available: true, note: '', efforts: ['low', 'high'] },
    { id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '', efforts: ['low', 'medium'] },
  ] })
  vi.spyOn(api, 'timeline').mockResolvedValue({ frames: [frame('other', 'Other page', 'Other words', 'p-other'), frame('moment', 'Invented page', 'Invented words', 'p-moment')], older: false, newer: false })
  vi.spyOn(api, 'picture').mockResolvedValue({ dataUrl: 'data:image/png;base64,eA==' })
  vi.spyOn(nativeTimelineWindow, 'close').mockResolvedValue()
  vi.spyOn(nativeTimelineWindow, 'expandHome').mockResolvedValue()
  vi.spyOn(nativeTimelineWindow, 'finishClose').mockResolvedValue()
  vi.spyOn(nativeTimelineWindow, 'ready').mockResolvedValue()
  vi.spyOn(api, 'create').mockResolvedValue({ record: { id: 'note-1', type: 'note', title: 'x' } } as never)
  let part = 0
  vi.spyOn(api, 'homeMoment').mockImplementation(async () => {
    part++
    return { attachment: { id: 'text-' + part, name: '2026-12-30 14.00 Browser.txt', kind: 'file' }, picture: { id: 'part-' + part, name: '2026-12-30 14.00 Browser.jpg', kind: 'image' } } as never
  })
  home = mockHome('fixture', { draft: { value: '', onDevice: false, attachmentIds: [], attachments: [], revision: 0, modelId: 'fixture-model' } })
  home.ask.mockImplementation(async request => home.accept(request, { reply: reply, modelUsed: 'claude' }))
  // jsdom has no pointer events with a place of their own, and no picture of its own.
  Object.assign(document.defaultView!, { PointerEvent: class extends MouseEvent { pointerId = 1 } })
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  writeText.mockClear()
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(500)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 500 } as DOMRect)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn() } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/')
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('the answer card beside a marked part in Timeline', () => {
  it('appears beside the mark with the sentences then the drawing, and can be enlarged, moved, copied, saved as a note and closed', async () => {
    render(<NativeTimelineWindow />)
    await drawAndUse()
    expect(question().value).toBe('Explain the part that I marked.')
    fireEvent.change(question(), { target: { value: 'How does this work?' } })
    await waitFor(() => expect(button('Ask').disabled).toBe(false))
    fireEvent.click(button('Ask'))

    const shown = await screen.findByRole('region', { name: 'Answer beside the mark' })
    // It lies over the picture itself, beside the mark.
    expect(shown.closest('.timeline-picture')).toBeTruthy()
    await waitFor(() => expect(shown.textContent).toContain('The lamp shines through the panel.'))
    await waitFor(() => expect(shown.querySelector('figure.answer-drawing')).toBeTruthy())
    expect(shown.textContent).not.toContain('solum-drawing')
    const text = shown.querySelector('.mark-answer-text')!, figure = shown.querySelector('figure.answer-drawing')!
    expect(text.compareDocumentPosition(figure) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(shown).getByRole('list', { name: 'Parts of the drawing' })).toBeTruthy()
    // The conversation still holds the answer too.
    expect(screen.getByRole('log').textContent).toContain('The lamp shines through the panel.')
    expect(api.create).not.toHaveBeenCalled()

    fireEvent.click(within(shown).getByRole('button', { name: 'Enlarge' }))
    expect(shown.getAttribute('data-expanded')).toBe('true')
    fireEvent.keyDown(within(shown).getByRole('button', { name: 'Move the answer' }), { key: 'ArrowRight' })
    expect((shown as HTMLElement).style.transform).toBe('translate(16px, 0px)')
    fireEvent.click(within(shown).getByRole('button', { name: 'Copy answer' }))
    expect(writeText).toHaveBeenCalledExactlyOnceWith(COPY)

    fireEvent.click(within(shown).getByRole('button', { name: 'Save as note' }))
    await waitFor(() => expect(api.create).toHaveBeenCalledExactlyOnceWith({ type: 'note', title: 'How does this work?', body: COPY, provenance: 'user_direct' }))
    await within(shown).findByText('Saved as a note.')

    fireEvent.click(within(shown).getByRole('button', { name: 'Close the answer' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Answer beside the mark' })).toBeNull())
    // Closing the card leaves the conversation and the Timeline as they were.
    expect(screen.getByRole('log').textContent).toContain('The lamp shines through the panel.')
    expect(screen.getByRole('textbox', { name: 'Message Solum' })).toBeTruthy()
    expect(nativeTimelineWindow.close).not.toHaveBeenCalled()
  })

  it('closes the card first on Escape, and lets go of it when another capture is shown', async () => {
    render(<NativeTimelineWindow />)
    await drawAndUse()
    fireEvent.click(button('Ask'))
    const shown = await screen.findByRole('region', { name: 'Answer beside the mark' })
    fireEvent.keyDown(within(shown).getByRole('button', { name: 'Enlarge' }), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Answer beside the mark' })).toBeNull())
    expect(screen.getByRole('textbox', { name: 'Message Solum' })).toBeTruthy()
    expect(nativeTimelineWindow.close).not.toHaveBeenCalled()

    // Ask again, then go to another capture: the card belonged to that moment's picture.
    fireEvent.click(await screen.findByRole('button', { name: 'Draw to ask' }))
    circle(); fireEvent.click(button('Use this part'))
    await waitFor(() => expect(button('Ask').disabled).toBe(false))
    fireEvent.click(button('Ask'))
    await screen.findByRole('region', { name: 'Answer beside the mark' })
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowLeft' })
    await screen.findByText('Other page')
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Answer beside the mark' })).toBeNull())
  })

  it('asks a next question about the same mark, and shows its answer in the same card', async () => {
    render(<NativeTimelineWindow />)
    await drawAndUse()
    fireEvent.click(button('Ask'))
    const first = await screen.findByRole('region', { name: 'Answer beside the mark' })
    await waitFor(() => expect(first.textContent).toContain('The lamp shines through the panel.'))
    const firstMark = vi.mocked(api.homeMoment).mock.calls[0]![1]!
    expect(firstMark).toMatchObject({ region: { x: 0.2, y: 0.2, width: expect.closeTo(0.4), height: expect.closeTo(0.4) }, picture: '/9j/' })

    fireEvent.click(within(first).getByRole('button', { name: 'Ask another question about this part' }))
    await waitFor(() => expect(vi.mocked(api.homeMoment).mock.calls).toHaveLength(2))
    expect(vi.mocked(api.homeMoment).mock.calls[1]![1]).toEqual(firstMark)
    await waitFor(() => expect(home.read().draft.attachmentIds).toEqual(['text-2', 'part-2']))
    await waitFor(() => expect(document.activeElement).toBe(question()))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Answer beside the mark' })).toBeNull())
    expect(home.read().draft.value).toBe('Explain the part that I marked.')

    reply = drawn('The lens bends the light the other way.')
    fireEvent.change(question(), { target: { value: 'And the lens?' } })
    fireEvent.click(button('Ask'))
    const second = await screen.findByRole('region', { name: 'Answer beside the mark' })
    await waitFor(() => expect(second.textContent).toContain('The lens bends the light the other way.'))
    expect(second.textContent).not.toContain('The lamp shines through the panel.')
    expect(api.askHome).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'And the lens?', attachmentIds: ['text-2', 'part-2'] }))
  })

  it('keeps a private answer out of the searchable notes', async () => {
    home.replace({ ...home.read(), draft: { ...home.read().draft, privateMode: true } })
    render(<NativeTimelineWindow />)
    await drawAndUse()
    fireEvent.click(button('Ask'))
    const shown = await screen.findByRole('region', { name: 'Answer beside the mark' })
    await waitFor(() => expect(shown.textContent).toContain('The lamp shines through the panel.'))
    expect(within(shown).queryByRole('button', { name: 'Save as note' })).toBeNull()
    expect(within(shown).getByRole('button', { name: 'Ask another question about this part' })).toBeTruthy()
  })

  it('shows the sentences while the answer streams, then the drawing once it is whole, without showing the block', async () => {
    vi.spyOn(api, 'homeLive').mockResolvedValue({ turn: 'live-1', at: 1, partial: 'The lamp shines', ended: false })
    home.ask.mockImplementation(async request => {
      home.set({ conversation: homeConversationFixture(), active: { id: 'live-1', message: request.message, onDevice: false, phase: 'running', startedAt: '2026-12-30T05:00:00Z', modelId: request.modelId } })
      return {} as never
    })
    render(<NativeTimelineWindow />)
    await drawAndUse()
    fireEvent.click(button('Ask'))
    const shown = await screen.findByRole('region', { name: 'Answer beside the mark' })
    await waitFor(() => expect(shown.textContent).toContain('The lamp shines'))
    expect(shown.getAttribute('aria-busy')).toBe('true')
    expect(shown.querySelector('figure.answer-drawing')).toBeNull()
    expect(shown.textContent).not.toContain('solum-drawing')
    expect(within(shown).getByRole<HTMLButtonElement>('button', { name: 'Save as note' }).disabled).toBe(true)

    act(() => {
      home.set({
        active: undefined,
        conversation: homeConversationFixture(),
        turns: [homeTurnFixture('Explain the part that I marked.', { reply: REPLY, modelUsed: 'claude', createdAt: '2026-12-30T05:01:00Z' })],
        draft: { ...home.read().draft, value: '', attachmentIds: [], attachments: [], revision: home.read().draft.revision + 1 },
      })
    })
    await waitFor(() => expect(shown.textContent).toContain('The lamp shines through the panel.'), { timeout: 5000 })
    await waitFor(() => expect(shown.querySelector('figure.answer-drawing')).toBeTruthy())
    expect(shown.getAttribute('aria-busy')).toBeNull()
    expect(within(shown).getByRole<HTMLButtonElement>('button', { name: 'Save as note' }).disabled).toBe(false)
  })

  it('lays a picture-placed drawing over the shown picture in the picture’s coordinates, reads its parts aloud, and removes it when the card closes or another capture is shown', async () => {
    reply = pictureDrawn('The lamp shines through the panel.')
    render(<NativeTimelineWindow />)
    await drawAndUse()
    fireEvent.click(button('Ask'))
    const shown = await screen.findByRole('region', { name: 'Answer beside the mark' })
    await waitFor(() => expect(shown.textContent).toContain('The lamp shines through the panel.'))
    const picture = document.querySelector('.timeline-picture')!
    const overlay = document.querySelector('.answer-on-picture') as HTMLElement
    await waitFor(() => expect(overlay).toBeTruthy())
    // The drawing fills the picture's own box beside the card, the box that is zoomed and moved with the picture.
    expect(overlay.parentElement).toBe(picture)
    expect(shown.parentElement).toBe(picture)
    expect(overlay.style.position).toBe('absolute')
    expect([overlay.style.top, overlay.style.right, overlay.style.bottom, overlay.style.left]).toEqual(['0px', '0px', '0px', '0px'])
    expect(overlay.style.pointerEvents).toBe('none')
    expect(Number(overlay.style.zIndex)).toBeLessThan(Number((shown as HTMLElement).style.zIndex))
    // The picture box in this test is 1000×500: x follows its width and y its height, the same box as the mark.
    const svg = overlay.querySelector('svg')!
    expect(svg.getAttribute('viewBox')).toBe('0 0 1000 500')
    const drawn = [...svg.querySelectorAll('g')].at(-1)!, [line, ring] = [...drawn.querySelectorAll('path.drawn-form')].map(path => path.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number))
    expect(Math.abs(line![0]! - 100)).toBeLessThan(3)
    expect(Math.abs(line![1]! - 100)).toBeLessThan(3)
    // It stands on the whole picture, not on the marked crop sent to the model: x 0.1 is left of the mark (x 0.2)
    // and is still drawn there, at 100 of the picture's 1000 pixels.
    const marked = vi.mocked(api.homeMoment).mock.calls[0]![1]!.region
    expect(marked.x).toBeCloseTo(0.2, 5)
    expect(line![0]!).toBeLessThan(marked.x * 1000)
    const across = ring!.filter((_, at) => at % 2 === 0)
    expect([Math.round(Math.min(...across) / 10), Math.round(Math.max(...across) / 10)]).toEqual([40, 60])
    expect(drawn.querySelectorAll('path.drawn-words')).toHaveLength(1)
    // The card body leaves the drawing out and still reads it aloud as an ordered list of its parts.
    expect(shown.querySelector('figure.answer-drawing')).toBeNull()
    expect(within(shown).getByRole('list', { name: 'Parts of the drawing' })).toBeTruthy()
    expect(shown.textContent).not.toContain('solum-drawing')
    expect(screen.getByRole('log').textContent).toContain('The lamp shines through the panel.')
    fireEvent.click(within(shown).getByRole('button', { name: 'Copy answer' }))
    expect(writeText).toHaveBeenCalledExactlyOnceWith(PICTURE_COPY)

    // Making the picture larger keeps the drawing in the very box of the picture and the mark.
    const zoom = screen.getByRole<HTMLButtonElement>('button', { name: 'Zoom in' })
    expect(zoom.disabled).toBe(false)
    fireEvent.click(zoom)
    expect(document.querySelector<HTMLElement>('.timeline-preview')!.style.getPropertyValue('--view-zoom')).toBe('1.25')
    expect(overlay.parentElement).toBe(picture)
    expect(svg.getAttribute('viewBox')).toBe('0 0 1000 500')

    // Closing the card takes the drawing on the picture with it, and leaves the conversation.
    fireEvent.click(within(shown).getByRole('button', { name: 'Close the answer' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Answer beside the mark' })).toBeNull())
    expect(document.querySelector('.answer-on-picture')).toBeNull()
    expect(screen.getByRole('log').textContent).toContain('The lamp shines through the panel.')

    // Ask again on the same mark; going to another capture takes that card's drawing too.
    reply = pictureDrawn('The lens bends the light.')
    fireEvent.click(await screen.findByRole('button', { name: 'Draw to ask' }))
    circle(); fireEvent.click(button('Use this part'))
    await waitFor(() => expect(button('Ask').disabled).toBe(false))
    fireEvent.click(button('Ask'))
    await screen.findByRole('region', { name: 'Answer beside the mark' })
    await waitFor(() => expect(document.querySelector('.answer-on-picture')).toBeTruthy())
    fireEvent.keyDown(screen.getByRole('slider'), { key: 'ArrowLeft' })
    await screen.findByText('Other page')
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Answer beside the mark' })).toBeNull())
    expect(document.querySelector('.answer-on-picture')).toBeNull()
  })

  it('keeps a picture-placed drawing on the picture when private mode hides saving as a note, and drops it on close', async () => {
    reply = pictureDrawn('The lamp shines through the panel.')
    home.replace({ ...home.read(), draft: { ...home.read().draft, privateMode: true } })
    render(<NativeTimelineWindow />)
    await drawAndUse()
    fireEvent.click(button('Ask'))
    const shown = await screen.findByRole('region', { name: 'Answer beside the mark' })
    await waitFor(() => expect(document.querySelector('.answer-on-picture')).toBeTruthy())
    expect(within(shown).queryByRole('button', { name: 'Save as note' })).toBeNull()
    expect(within(shown).getByRole('list', { name: 'Parts of the drawing' })).toBeTruthy()
    fireEvent.keyDown(within(shown).getByRole('button', { name: 'Enlarge' }), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Answer beside the mark' })).toBeNull())
    expect(document.querySelector('.answer-on-picture')).toBeNull()
  })
})
