// @vitest-environment jsdom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FreezeRefusal } from '../../../packages/core/src/capture/screenFreeze'
import { api } from './api'
import { DrawAndAsk } from './components/DrawAndAsk'
import { activeFixture, mockHomeNext } from './homeNextFixture'
import { initializeI18n } from './i18n'
import { chooseIn } from './menuTestFixture'
import { nativeTimelineWindow } from './nativeTimelineWindow'
import { WorkspaceApi } from './workspace'

const listeners = vi.hoisted(() => new Map<string, (event: { payload: number }) => void>())
vi.mock('@tauri-apps/api/event', () => ({ listen: async (name: string, handler: (event: { payload: number }) => void) => { listeners.set(name, handler); return () => { listeners.delete(name) } } }))

const FROZEN = { state: 'frozen' as const, id: '12345678-1234-4234-8234-123456789abc', at: '2027-01-02T01:30:00.000Z', app: 'Browser', title: 'A projector page', picture: '/9j/AAAA' }
const REGION = { x: 0.2, y: 0.2, width: expect.closeTo(0.4), height: expect.closeTo(0.4) }
let home: ReturnType<typeof mockHomeNext>, close: ReturnType<typeof vi.fn<() => void>>, toHome: ReturnType<typeof vi.fn<() => void>>

beforeEach(() => {
  act(() => initializeI18n().setPreference('en'))
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  Object.assign(document.defaultView!, { PointerEvent: class extends MouseEvent { pointerId = 1 } })
  vi.stubGlobal('Path2D', class {})
  // A picture of 1000 by 500 that lies over the whole window.
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(1000)
  vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(500)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 1000, height: 500 } as DOMRect)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(new Proxy({}, { get: () => vi.fn(), set: () => true }) as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,/9j/')
  home = mockHomeNext()
  vi.spyOn(api, 'homeModelChoices').mockResolvedValue({ workspaceKey: 'key', defaultModel: 'claude', models: [
    { id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '', efforts: ['low', 'high'] }, { id: 'quota', name: 'Quota', kind: 'builtin', available: true, note: '' }] })
  vi.spyOn(api, 'mcpServers').mockResolvedValue({ servers: [], grants: { chat: '', meeting: '' } } as never)
  vi.spyOn(api, 'freezeScreen').mockResolvedValue({ freeze: FROZEN })
  vi.spyOn(api, 'releaseFreeze').mockResolvedValue({ released: true })
  let files = 0
  vi.spyOn(api, 'homeMoment').mockImplementation(async () => { files++; return { attachment: { id: 'text-' + files }, picture: { id: 'part-' + files }, whole: { id: 'whole-' + files } } as never })
  close = vi.fn(); toHome = vi.fn()
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); listeners.clear(); window.history.replaceState({}, '', '/') })

const VOICE = { language: '' as const, elsewhere: false, privateMode: false, speaksHere: true, incognito: false, sendOnRelease: false, captionSpoken: '' as const }
/** As the window does it: it can be seen once there is something to see. */
function Window(props: Partial<Parameters<typeof DrawAndAsk>[0]>) {
  const [shown, setShown] = useState(false)
  return <WorkspaceApi value={api}><DrawAndAsk workspaceKey="key" voice={VOICE} shown={shown} onShown={() => setShown(true)} toHome={toHome} close={close} {...props}/></WorkspaceApi>
}
const surface = () => screen.getByRole('application', { name: 'Picture of the screen to draw on' })
const open = async (props?: Partial<Parameters<typeof DrawAndAsk>[0]>) => { render(<Window {...props}/>); return screen.findByRole('application', { name: 'Picture of the screen to draw on' }) }
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name }), field = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Ask about the marked part' })
const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp' | 'pointerCancel', clientX: number, clientY: number) => fireEvent[type](surface(), { clientX, clientY, button: 0, pointerId: 1 })
const stroke = (from: [number, number], to: [number, number]) => { pointer('pointerDown', ...from); pointer('pointerMove', ...to); pointer('pointerUp', ...to) }
/** Around the same part each time, from 20% to 60%. */
const circle = () => stroke([200, 100], [600, 300])
const lines = () => surface().querySelectorAll('.timeline-draw-line').length
const key = (key: string, more: object = {}) => fireEvent.keyDown(document.activeElement ?? window, { key, ...more })
const write = (value: string) => fireEvent.change(field(), { target: { value } })
const told = (text: string) => screen.findByText(text, { selector: '.draw-question-answer *' }, { timeout: 4000 })
const DRAWING = (place: string) => '\n\n```solum-drawing\n' + JSON.stringify({ place, shapes: [{ kind: 'label', x: 0.3, y: 0.3, text: 'Lens' }, { kind: 'circle', x: 0.4, y: 0.4, r: 0.1 }] }) + '\n```'

describe('the screen as it was, with a pen over it', () => {
  it('takes one picture, is there to draw on at once, and has nothing else but the hint, Undo and Close', async () => {
    window.history.replaceState({}, '', '/?timeline=window&freeze=1&generation=1&at=640,400')
    const svg = await open()
    expect(api.freezeScreen).toHaveBeenCalledExactlyOnceWith(false, { x: 640, y: 400 })
    await waitFor(() => expect(document.activeElement).toBe(svg))
    expect(document.querySelector<HTMLImageElement>('.draw-ask-picture > img')!.src).toBe('data:image/jpeg;base64,/9j/AAAA')
    expect(screen.getByText('Draw around what you want to ask about')).toBeTruthy()
    expect(screen.getAllByRole('button').map(one => one.getAttribute('aria-label'))).toEqual(['Undo', 'Close'])
    expect(button('Undo').disabled).toBe(true)
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('reads nothing else before the picture can be seen', async () => {
    render(<Window shown={false}/>)
    await screen.findByRole('application')
    expect([home.get, api.homeModelChoices, api.mcpServers].map(one => vi.mocked(one).mock.calls.length)).toEqual([0, 0, 0])
  })

  it('goes from the stroke to the question, the answer and the next question by the pointer', async () => {
    await open()
    pointer('pointerDown', 200, 100); pointer('pointerMove', 600, 300)
    // The hint is out of the way for as long as the pen is down.
    expect(screen.getByRole('dialog', { name: 'Draw and ask' }).hasAttribute('data-drawing')).toBe(true)
    pointer('pointerUp', 600, 300)
    expect(document.activeElement).toBe(field())
    expect(within(field().form!).getAllByRole('button').map(one => one.getAttribute('aria-label'))).toEqual(['Speak', 'Ask'])
    expect(screen.getByText('Marked: 20% to 60% from the left, 20% to 60% from the top.')).toBeTruthy()
    expect(api.homeMoment).not.toHaveBeenCalled()
    write('How does this work?')
    fireEvent.click(button('Ask'))
    await waitFor(() => expect(home.ask).toHaveBeenCalledOnce())
    expect(api.homeMoment).toHaveBeenCalledExactlyOnceWith(FROZEN.id, { region: REGION, picture: '/9j/', whole: '/9j/' })
    expect(home.ask.mock.calls[0]![0]).toMatchObject({ message: 'How does this work?', attachmentIds: ['text-1', 'part-1', 'whole-1'], onDevice: false, quick: true })
    await waitFor(() => expect(field().value).toBe(''))
    expect(button('Stop').disabled).toBe(false)
    act(() => home.write('This is the **lens**' + DRAWING('picture').slice(0, 60)))
    // The words as they come, without the part that is not words, and the question is not there again.
    expect((await told('lens')).closest('.draw-question-answer')!.textContent).toBe('This is the lens')
    expect(screen.queryByText('How does this work?')).toBeNull()
    act(() => home.finish('This is the **lens** of it.' + DRAWING('picture')))
    await waitFor(() => expect(document.querySelectorAll('.draw-ask-picture .answer-on-picture path.drawn-words')).toHaveLength(2))
    expect(document.querySelector('.draw-question .answer-drawing')).toBeNull()
    expect(within(screen.getByRole('list', { name: 'Parts of the drawing' })).getAllByRole('listitem')).toHaveLength(2)
    expect([await screen.findByRole('button', { name: 'Copy answer' }), button('Continue in Home chat')].every(Boolean)).toBe(true)
    // The next question is about the same part, and nothing is made twice.
    write('And this?'); key('Enter')
    await waitFor(() => expect(home.ask).toHaveBeenCalledTimes(2))
    expect(home.ask.mock.calls[1]![0]).toMatchObject({ message: 'And this?', attachmentIds: ['text-1', 'part-1', 'whole-1'] })
    expect(api.homeMoment).toHaveBeenCalledOnce()
    act(() => home.finish('That is a fan.' + DRAWING('card')))
    expect(await told('That is a fan.')).toBeTruthy()
    await waitFor(() => expect(document.querySelectorAll('.draw-question .answer-drawing path.drawn-words')).toHaveLength(1))
    expect(document.querySelector('.answer-on-picture')).toBeNull()
    expect(home.read().turns.map(turn => turn.message)).toEqual(['How does this work?', 'And this?'])
  })

  it('goes the same way by the keyboard alone, and back step by step with Escape', async () => {
    await open()
    key('ArrowRight'); key('ArrowRight'); key('ArrowUp', { shiftKey: true })
    expect(screen.getByText('Marked: 37% to 67% from the left, 35% to 63% from the top.')).toBeTruthy()
    key('Enter')
    expect(document.activeElement).toBe(field())
    write('What is this?'); key('Enter')
    await waitFor(() => expect(home.ask).toHaveBeenCalledOnce())
    act(() => home.finish('A lens.'))
    expect(await told('A lens.')).toBeTruthy()
    // With the answer there, once is enough.
    key('Escape')
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(api.releaseFreeze).toHaveBeenCalledExactlyOnceWith(FROZEN.id)
    expect(home.ask).toHaveBeenCalledOnce()
  })

  it('takes back a mark that nothing was asked about before Escape closes it', async () => {
    await open(); circle(); write('Not asked'); key('Escape')
    expect([screen.queryByRole('textbox'), lines(), document.activeElement]).toEqual([null, 0, surface()])
    key('ArrowLeft'); key('Escape')
    expect(screen.queryByText(/^Marked:/)).toBeNull()
    expect(close).not.toHaveBeenCalled()
    key('Escape')
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(home.ask).not.toHaveBeenCalled()
  })

  it('asks for an explanation when nothing was written, and only once', async () => {
    await open(); circle()
    expect(field().placeholder).toBe('Explain the part that I marked.')
    key('Enter')
    await waitFor(() => expect(home.ask.mock.calls[0]?.[0].message).toBe('Explain the part that I marked.'))
    act(() => home.finish('A lens.'))
    await told('A lens.')
    expect(field().placeholder).toBe('Ask more about it')
    await waitFor(() => expect(button('Ask').disabled).toBe(true))
    key('Enter')
    expect(home.ask).toHaveBeenCalledOnce()
  })

  it('takes strokes together until they were asked about, and the next one after that is about something else', async () => {
    await open()
    stroke([100, 100], [300, 200]); write('Which of'); stroke([400, 300], [500, 400])
    expect(lines()).toBe(2)
    expect(screen.getByText('Marked: 10% to 50% from the left, 20% to 80% from the top.')).toBeTruthy()
    expect([field().value, document.activeElement]).toEqual(['Which of', field()])
    write('Which of them?'); key('Enter')
    await waitFor(() => expect(home.ask).toHaveBeenCalledOnce())
    act(() => home.finish('The first one.'))
    await told('The first one.')
    circle()
    expect(lines()).toBe(1)
    expect(screen.queryByText('The first one.')).toBeNull()
    write('And this?'); key('Enter')
    await waitFor(() => expect(home.ask).toHaveBeenCalledTimes(2))
    expect(vi.mocked(api.homeMoment).mock.calls.map(([, part]) => part?.region)).toEqual([{ x: 0.1, y: 0.2, width: 0.4, height: expect.closeTo(0.6) }, REGION])
    expect(home.ask.mock.calls[1]![0].attachmentIds).toEqual(['text-2', 'part-2', 'whole-2'])
  })

  it('marks nothing with a click or a stroke that was taken away, and takes the last one back', async () => {
    await open()
    pointer('pointerDown', 100, 100); pointer('pointerMove', 102, 101); pointer('pointerUp', 102, 101)
    pointer('pointerDown', 100, 100); pointer('pointerMove', 300, 200); pointer('pointerCancel', 300, 200)
    expect([lines(), screen.queryByRole('textbox')]).toEqual([0, null])
    stroke([100, 100], [300, 200]); stroke([400, 300], [500, 400])
    pointer('pointerDown', 10, 10); pointer('pointerMove', 90, 90); key('Escape')
    expect(lines()).toBe(2)
    pointer('pointerUp', 90, 90)
    fireEvent.click(button('Undo')); expect(lines()).toBe(1)
    // What is written has an undo of its own.
    write('Why'); key('z', { ctrlKey: true }); expect(lines()).toBe(1)
    write(''); key('z', { ctrlKey: true })
    expect([lines(), screen.queryByRole('textbox'), document.activeElement]).toEqual([0, null, surface()])
    expect(button('Undo').disabled).toBe(true)
  })
})

describe('the one draft and the one conversation of Home', () => {
  it('puts aside what stands in Home for the moment of sending, and gives it back', async () => {
    home.set({ draft: { value: 'A letter to Ana', onDevice: true, attachmentIds: ['plan'], attachments: [{ id: 'plan' } as never], revision: 4 } })
    await open(); circle(); write('What is this?'); key('Enter')
    await waitFor(() => expect(home.ask).toHaveBeenCalledOnce())
    expect(home.ask.mock.calls[0]![0]).toMatchObject({ message: 'What is this?', attachmentIds: ['text-1', 'part-1', 'whole-1'], onDevice: false })
    await waitFor(() => expect(home.read().draft).toMatchObject({ value: 'A letter to Ana', onDevice: true, attachmentIds: ['plan'] }))
    act(() => home.finish('A lens.'))
    expect(await told('A lens.')).toBeTruthy()
    expect(home.read().draft.value).toBe('A letter to Ana')
  })

  it('leaves the draft alone when it is closed without a question', async () => {
    home.set({ draft: { value: 'A letter to Ana', onDevice: false, attachmentIds: [], attachments: [], revision: 4 } })
    await open(); circle(); write('What is this?')
    fireEvent.click(button('Close'))
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect([home.save.mock.calls.length, home.ask.mock.calls.length, vi.mocked(api.homeMoment).mock.calls.length]).toEqual([0, 0, 0])
    expect(home.read().draft).toMatchObject({ value: 'A letter to Ana', revision: 4 })
  })

  it('waits behind another answer, and then shows its own', async () => {
    home.start('Something else')
    await open(); circle(); write('What is this?')
    await waitFor(() => expect(home.get).toHaveBeenCalled())
    key('Enter')
    expect(await told('Waiting')).toBeTruthy()
    act(() => home.finish('Of no interest here.'))
    await waitFor(() => expect(home.read().active?.message).toBe('What is this?'))
    act(() => home.write('A le'))
    expect(await told('A le')).toBeTruthy()
    expect(screen.queryByText('Of no interest here.')).toBeNull()
  })

  it('stops, and the question stands in the field again', async () => {
    await open(); circle(); write('What is this?'); key('Enter')
    await waitFor(() => expect(button('Stop').disabled).toBe(false))
    fireEvent.click(button('Stop'))
    await waitFor(() => expect(home.cancel).toHaveBeenCalledOnce())
    act(() => { home.set({ active: { ...home.read().active!, end: 'stopped' } }); home.fail('stopped') })
    await told('Cancelled')
    await waitFor(() => expect(field().value).toBe('What is this?'))
    expect(home.read().draft.value).toBe('')
  })

  it('keeps what was written when the part could not be taken', async () => {
    vi.mocked(api.homeMoment).mockRejectedValueOnce(new Error('Invented failure'))
    await open(); circle(); write('What is this?'); key('Enter')
    expect((await screen.findByRole('alert')).textContent).toBe('Invented failure')
    expect([field().value, field().readOnly, home.ask.mock.calls.length, home.read().draft.value]).toEqual(['What is this?', false, 0, ''])
    key('Enter')
    await waitFor(() => expect(home.ask).toHaveBeenCalledOnce())
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('stays with its question when another one is asked beside it', async () => {
    await open(); circle(); write('What is this?'); key('Enter')
    await waitFor(() => expect(home.read().active?.message).toBe('What is this?'))
    act(() => home.set({ beside: [{ ...home.read().active!, partial: 'A l' }], active: activeFixture('And the weather?', { partial: 'Rain.' }) }))
    expect(await told('A l')).toBeTruthy()
    act(() => home.finishBeside('What is this?', 'A lens.'))
    expect(await told('A lens.')).toBeTruthy()
    expect(screen.queryByText('Rain.')).toBeNull()
  })

  it('goes on in Home', async () => {
    await open(); circle(); key('Enter')
    await waitFor(() => expect(home.ask).toHaveBeenCalledOnce())
    act(() => home.finish('A lens.'))
    fireEvent.click(await screen.findByRole('button', { name: 'Continue in Home chat' }))
    await waitFor(() => expect(toHome).toHaveBeenCalledOnce())
    expect(api.releaseFreeze).toHaveBeenCalledExactlyOnceWith(FROZEN.id)
    expect(close).not.toHaveBeenCalled()
  })

  it('has the draft of Home in order before the window is closed from outside, also while a question goes out', async () => {
    home.set({ draft: { value: 'A letter to Ana', onDevice: false, attachmentIds: [], attachments: [], revision: 4 } })
    const finish = vi.spyOn(nativeTimelineWindow, 'finishClose').mockResolvedValue()
    let give!: (files: never) => void
    vi.mocked(api.homeMoment).mockImplementationOnce(() => new Promise(resolve => { give = resolve }))
    await open(); circle(); write('What is this?'); key('Enter')
    await waitFor(() => expect(give).toBeTypeOf('function'))
    await act(async () => listeners.get('solum:timeline-before-close')!({ payload: 7 }))
    await waitFor(() => expect(finish).toHaveBeenCalledExactlyOnceWith(7, true))
    await act(async () => give({ attachment: { id: 'late' } } as never))
    expect([home.ask.mock.calls.length, home.read().draft.value]).toEqual([0, 'A letter to Ana'])
    expect(api.releaseFreeze).toHaveBeenCalledWith(FROZEN.id)
  })
})

describe('which model answers', () => {
  it('stays on this computer where that is the rule', async () => {
    await open({ policyLocalOnly: true }); circle(); write('What is this?'); key('Enter')
    await waitFor(() => expect(home.ask).toHaveBeenCalledOnce())
    expect(home.ask.mock.calls[0]![0]).toMatchObject({ onDevice: true, modelId: 'quota' })
  })

  it('gets the picture of the part only after the yes that is asked for right there', async () => {
    vi.spyOn(api, 'pictureQuestion').mockResolvedValue({ dataUrl: 'data:image/jpeg;base64,/9j/' })
    const decide = vi.spyOn(api, 'decideHomeCall').mockImplementation(async () => { home.set({ active: { ...home.read().active!, phase: 'running', waiting: undefined } }); return {} as never })
    await open(); circle(); write('What is this?'); key('Enter')
    await waitFor(() => expect(home.ask).toHaveBeenCalledOnce())
    act(() => home.set({ active: { ...home.read().active!, phase: 'waiting', waiting: { id: 'call', server: { id: 'solum', name: 'Solum' }, tool: 'picture_consent', readOnly: true, input: {},
      picture: { model: 'claude', to: { kind: 'company', name: 'Anthropic' }, attachmentId: 'part-1', attachmentName: 'A projector page.jpg' } } } }))
    await told('Waiting for your approval')
    button('This time only').focus(); fireEvent.click(button('This time only'))
    await waitFor(() => expect(decide).toHaveBeenCalledExactlyOnceWith('call', true, undefined, { pictureChoice: 'this_time' }))
    await waitFor(() => expect(document.activeElement).toBe(field()))
    act(() => home.finish('A lens.'))
    expect(await told('A lens.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'This time only' })).toBeNull()
  })

  it('says why none can, offers another one, and sends nothing before', async () => {
    vi.mocked(api.homeModelChoices).mockResolvedValue({ workspaceKey: 'key', defaultModel: 'claude', models: [
      { id: 'claude', name: 'Claude', kind: 'cli', available: false, note: '' }, { id: 'codex', name: 'Codex', kind: 'cli', available: true, note: '' }] })
    await open(); circle()
    expect(await told('The default model from Settings is not available now. Choose another one here, or change it in Settings → Models. What you wrote stays.')).toBeTruthy()
    write('What is this?'); key('Enter')
    expect(button('Ask').disabled).toBe(true)
    expect(home.ask).not.toHaveBeenCalled()
    chooseIn('Provider', 'Codex')
    await waitFor(() => expect([button('Ask').disabled, document.activeElement]).toEqual([false, field()]))
    key('Enter')
    await waitFor(() => expect(home.ask.mock.calls[0]?.[0].modelId).toBe('codex'))
  })
})

describe('when there is no picture', () => {
  it.each<[FreezeRefusal, string]>([
    ['excluded', 'An app or window that your privacy rules leave out is in front'], ['secure', 'A password field is in front'], ['incognito', 'Solum is incognito, so it does not look at the screen.'],
    ['disk', 'The disk is almost full'], ['helper', 'The picture of the screen could not be taken. Try again.'],
  ])('says what is in the way and tries again: %s', async (reason, words) => {
    vi.mocked(api.freezeScreen).mockResolvedValueOnce({ freeze: { state: 'refused', reason } })
    render(<Window/>)
    expect((await screen.findByRole('alert')).textContent).toContain(words)
    expect([screen.queryByRole('application'), document.activeElement]).toEqual([null, button('Close')])
    fireEvent.click(button('Retry'))
    expect(await screen.findByRole('application')).toBeTruthy()
    expect(vi.mocked(api.freezeScreen).mock.calls.map(([ask]) => ask)).toEqual([false, false])
  })

  it('lets macOS ask only after a press, and closes with Escape', async () => {
    vi.mocked(api.freezeScreen).mockResolvedValue({ freeze: { state: 'refused', reason: 'permission', permission: 'missing' } })
    render(<Window/>)
    expect((await screen.findByRole('alert')).textContent).toContain('Solum may not see the screen yet.')
    expect(screen.getByRole('link', { name: 'Open System Settings' }).getAttribute('href')).toContain('Privacy_ScreenCapture')
    fireEvent.click(button('Ask macOS'))
    await waitFor(() => expect(vi.mocked(api.freezeScreen).mock.calls.map(([ask]) => ask)).toEqual([false, true]))
    await screen.findByRole('alert')
    key('Escape')
    await waitFor(() => expect(close).toHaveBeenCalledOnce())
    expect(api.releaseFreeze).not.toHaveBeenCalled()
  })

  it('says so when the picture cannot be shown, or solumd did not answer', async () => {
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(0)
    render(<Window/>)
    expect((await screen.findByRole('alert')).textContent).toBe('The picture of the screen could not be taken. Try again.')
    cleanup()
    vi.mocked(api.freezeScreen).mockRejectedValue(new Error('gone'))
    render(<Window/>)
    expect((await screen.findByRole('alert')).textContent).toBe('The picture of the screen could not be taken. Try again.')
  })

  it('says what it waits for when the picture takes long, and can be closed then', async () => {
    let come!: (answer: { freeze: typeof FROZEN }) => void
    vi.mocked(api.freezeScreen).mockReturnValueOnce(new Promise(resolve => { come = resolve }))
    render(<Window/>)
    expect(screen.queryByText('Taking a picture of the screen…')).toBeNull()
    expect(await screen.findByText('Taking a picture of the screen…', {}, { timeout: 4000 })).toBeTruthy()
    await waitFor(() => expect(button('Close')).toBeTruthy())
    await act(async () => come({ freeze: FROZEN }))
    expect(await screen.findByRole('application', { name: 'Picture of the screen to draw on' })).toBeTruthy()
    expect(screen.queryByText('Taking a picture of the screen…')).toBeNull()
  })
  it('lets go of a picture that comes when the window is closed already', async () => {
    let give!: (answer: { freeze: typeof FROZEN }) => void
    vi.mocked(api.freezeScreen).mockReturnValue(new Promise(resolve => { give = resolve }))
    render(<Window/>)
    cleanup()
    await act(async () => give({ freeze: FROZEN }))
    expect(api.releaseFreeze).toHaveBeenCalledExactlyOnceWith(FROZEN.id)
  })
})
