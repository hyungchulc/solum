// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TimelineFrame, TimelineLines, TimelineWindow } from '../../../packages/core/src/timeline/timeline'
import type { Api } from './api'
import { joinHistory, Timeline } from './components/Timeline'
import { WorkspaceApi } from './workspace'

const start = new Date(2026, 11, 1, 9).getTime()
/** One capture every ten seconds, and a day without any after number 300. */
const history = (count: number): TimelineFrame[] => Array.from({ length: count }, (_, i) => ({
  id: 'c' + i, at: start + i * 10_000 + (i > 300 ? 86_400_000 : 0), app: i % 2 ? 'Safari' : 'Code', title: 'Window ' + i, text: 'Screen ' + i, bookmarked: i === 1,
}))

let all: TimelineFrame[], fail = false
const asked: string[] = []
const timeline = vi.fn(async (place: Parameters<Api['timeline']>[0]) => {
  asked.push(place.before ? 'before ' + place.before.id : place.after ? 'after ' + place.after.id : place.around === undefined ? 'newest' : 'around')
  if (fail) throw new Error('No connection')
  const at = (id: string) => all.findIndex(frame => frame.id === id)
  const near = all.findIndex(frame => frame.at >= (place.around ?? 0)), middle = near < 0 ? all.length : near
  const [from, to] = place.before ? [at(place.before.id) - 200, at(place.before.id)] : place.after ? [at(place.after.id) + 1, at(place.after.id) + 201]
    : place.around === undefined ? [all.length - 200, all.length] : [middle - 100, middle + 100]
  return { frames: all.slice(Math.max(0, from), to), older: from > 0, newer: to < all.length }
})
const timelineLines = vi.fn(async (_place: Parameters<Api['timelineLines']>[0]): Promise<TimelineLines> => ({ lines: [] }))
const picture = vi.fn(async () => ({ dataUrl: 'data:image/png;base64,eA==' }))
const close = vi.fn(), openRecord = vi.fn()
const strip = () => screen.getByRole('slider')
const title = () => screen.getByRole('figure').querySelector('.timeline-title')!.textContent
const key = (name: string, shiftKey = false) => fireEvent.keyDown(strip(), { key: name, shiftKey })
/** That many captures to the left, at once. */
const back = (count: number) => fireEvent.wheel(strip(), { deltaY: -136 * count })
const show = async () => {
  render(<WorkspaceApi value={{ timeline, timelineLines, picture } as unknown as Api}><Timeline shortcut="CommandOrControl+Shift+Space" close={close} openRecord={openRecord}/></WorkspaceApi>)
  await waitFor(() => expect(screen.queryByText('Loading the timeline…')).toBeNull())
}

beforeEach(() => {
  all = history(500); fail = false; asked.length = 0
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals() })

describe('Timeline', () => {
  it('opens at the newest capture and goes by captures and by 30 seconds', async () => {
    await show()
    expect([title(), asked]).toEqual(['Window 499', ['newest']])
    key('ArrowLeft'); expect(title()).toBe('Window 498')
    key('ArrowLeft', true); expect(title()).toBe('Window 495')
    key('ArrowRight', true); expect(title()).toBe('Window 498')
    key('ArrowRight'); key('ArrowRight'); key('ArrowRight'); expect(title()).toBe('Window 499')
    expect(strip().getAttribute('aria-valuetext')).toContain('Safari, Window 499')
    expect(asked).toEqual(['newest'])
    // Only what is on the screen.
    expect(strip().querySelectorAll('.timeline-frame').length).toBeLessThan(10)
    fireEvent.click(screen.getByRole('button', { name: 'Open the record' }))
    expect(openRecord).toHaveBeenCalledWith('c499')
    key('Escape'); expect(close).toHaveBeenCalledOnce()
  })

  it('loads what comes next before it is reached, and nothing moves by that', async () => {
    await show()
    back(139)
    expect(asked).toEqual(['newest'])
    key('ArrowLeft')
    const before = strip().innerHTML
    await waitFor(() => expect(strip().getAttribute('aria-valuemax')).toBe('399'))
    expect([title(), asked, strip().innerHTML === before]).toEqual(['Window 359', ['newest', 'before c300'], true])
    back(59)
    expect(screen.getByText('1 day without captures')).toBeTruthy()
    // Over a gap it goes on, although it is longer than 30 seconds.
    key('ArrowLeft'); key('ArrowRight'); key('ArrowRight', true); expect(title()).toBe('Window 301')
    key('ArrowLeft', true); expect(title()).toBe('Window 300')
    key('ArrowLeft', true); expect(title()).toBe('Window 297')
  })

  it('goes to a day, or says that it has nothing of it', async () => {
    await show()
    const day = screen.getByLabelText('Go to a day') as HTMLInputElement
    expect(day.value).toBe('2026-12-02')
    // While the year is typed, nothing is asked for.
    fireEvent.change(day, { target: { value: '0002-12-01' } })
    expect([asked, day.value]).toEqual([['newest'], '0002-12-01'])
    fireEvent.change(day, { target: { value: '2026-12-01' } })
    await waitFor(() => expect(title()).toBe('Window 0'))
    fireEvent.change(day, { target: { value: '2026-12-09' } })
    await screen.findByText('Nothing was captured on that day. This is the nearest moment.')
    expect(title()).toBe('Window 499')
    key('Home'); await waitFor(() => expect(title()).toBe('Window 0'))
    key('End'); await waitFor(() => expect(title()).toBe('Window 499'))
  })

  it('counts only the last place that was asked for', async () => {
    await show()
    let late!: () => void
    timeline.mockImplementationOnce(() => new Promise(resolve => { late = () => resolve({ frames: all.slice(0, 5), older: false, newer: true }) }))
    key('Home'); key('End')
    await waitFor(() => expect(asked).toEqual(['newest', 'newest']))
    await act(async () => late())
    expect(title()).toBe('Window 499')
  })

  it('is moved by dragging, and a click takes the capture that is there', async () => {
    await show()
    // jsdom has none, and events without a place would be made.
    vi.stubGlobal('PointerEvent', MouseEvent)
    strip().getBoundingClientRect = () => ({ left: 0, width: 1000 }) as DOMRect
    const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', clientX: number) => fireEvent[type](strip(), { clientX, button: 0 })
    pointer('pointerDown', 500); pointer('pointerMove', 640); pointer('pointerMove', 780)
    expect([title(), strip().dataset.moving]).toEqual(['Window 497', 'true'])
    pointer('pointerUp', 780); expect(strip().dataset.moving).toBeUndefined()
    pointer('pointerDown', 364); pointer('pointerUp', 364); expect(title()).toBe('Window 496')
    // Next to all captures.
    key('End'); await waitFor(() => expect(title()).toBe('Window 499'))
    pointer('pointerDown', 900); pointer('pointerUp', 900); expect(title()).toBe('Window 499')
    fireEvent.wheel(strip(), { deltaY: -272 }); expect(title()).toBe('Window 497')
  })

  it('shows the kept picture', async () => {
    all = all.slice(0, 2).map(frame => ({ ...frame, picture: 'p-' + frame.id }))
    await show()
    expect(screen.getByRole('figure').textContent).toContain('Screen 1')
    await waitFor(() => expect(screen.getByRole('figure').querySelector('img')?.src).toContain('data:image/png'))
    expect(screen.getByRole('img', { name: 'Bookmarked' }).tagName).toBe('svg')
  })

  it('shows what was said at the capture, and goes on from there', async () => {
    all = all.slice(0, 5)
    const line = (id: string, at: number) => ({ id, at, app: '', text: 'Said ' + id })
    const at = all[4]!.at
    timelineLines.mockImplementation(async place => 'at' in place ? { lines: [line('now', place.at)], earlier: { at, id: 'tied' } }
      : 'until' in place ? { lines: [line(place.until.id, at)], later: { at, id: 'now' } } : { lines: [line(place.from.id + ' again', at)] })
    await show()
    // Nothing is claimed before it is known.
    expect([screen.getByText('Loading what was said…').tagName, screen.queryByText('There is no transcript of this moment.')]).toEqual(['P', null])
    await screen.findByText('Said now')
    fireEvent.click(screen.getByRole('button', { name: /^Said before, at/ })); await screen.findByText('Said tied')
    expect([timelineLines.mock.lastCall, screen.queryByText('Said now')]).toEqual([[{ until: { at, id: 'tied' } }], null])
    fireEvent.click(screen.getByRole('button', { name: /^Said after, at/ })); await screen.findByText('Said now again')
    fireEvent.click(screen.getByRole('button', { name: 'Back to this capture' })); await screen.findByText('Said now')
    // Captures that are only passed by are not asked about.
    timelineLines.mockClear(); timelineLines.mockRejectedValueOnce(new Error('No connection'))
    key('ArrowLeft'); key('ArrowLeft'); key('ArrowLeft')
    expect((await screen.findByRole('alert')).textContent).toContain('What was said could not be loaded. No connection')
    expect(timelineLines.mock.calls).toEqual([[{ at: all[1]!.at }]])
    timelineLines.mockResolvedValue({ lines: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' })); await screen.findByText('There is no transcript of this moment.')
  })

  it('forgets a part that was on its way when it goes somewhere else', async () => {
    await show()
    const late: { resolve: (part: TimelineWindow) => void; reject: (error: Error) => void }[] = []
    const hold = () => timeline.mockImplementationOnce(() => new Promise((resolve, reject) => { late.push({ resolve, reject }) }))
    hold(); back(150)
    key('End'); await waitFor(() => expect(title()).toBe('Window 499'))
    await act(async () => late[0]!.reject(new Error('Too late')))
    expect(screen.queryByRole('alert')).toBeNull()
    hold(); back(150)
    key('End'); await waitFor(() => expect(title()).toBe('Window 499'))
    await act(async () => late[1]!.resolve({ frames: all.slice(100, 300), older: true, newer: true }))
    expect([title(), strip().getAttribute('aria-valuemax')]).toEqual(['Window 499', '199'])
    // The next one is still loaded.
    back(150)
    await waitFor(() => expect(strip().getAttribute('aria-valuemax')).toBe('399'))
  })

  it('says why it cannot load and tries again only when it is asked to', async () => {
    fail = true
    await show().catch(() => undefined)
    expect((await screen.findByRole('alert')).textContent).toContain('No connection')
    fail = false; fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(title()).toBe('Window 499'))
    fail = true
    back(150)
    await screen.findByRole('alert'); key('ArrowLeft'); key('ArrowLeft')
    expect(asked.filter(ask => ask === 'before c300')).toHaveLength(1)
    fail = false; fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(strip().getAttribute('aria-valuemax')).toBe('399'))
  })

  it('scrubs the native explorer surface but leaves its transcript, controls and zoom alone', async () => {
    render(<WorkspaceApi value={{timeline,timelineLines,picture} as unknown as Api}><Timeline shortcut="CommandOrControl+Shift+Space" close={close} nativeOverlay/></WorkspaceApi>)
    await waitFor(()=>expect(title()).toBe('Window 499'))
    const stage=document.querySelector('.timeline-stage')!
    fireEvent.wheel(stage,{deltaY:-136});expect(title()).toBe('Window 498')
    fireEvent.wheel(screen.getByRole('region',{name:'What was said'}),{deltaY:-136});expect(title()).toBe('Window 498')
    fireEvent.wheel(screen.getByRole('button',{name:'Newest'}),{deltaY:-136});expect(title()).toBe('Window 498')
    fireEvent.wheel(stage,{deltaY:-136,ctrlKey:true});expect(title()).toBe('Window 498')
  })

  it('is empty without captures', async () => {
    all = []; await show()
    expect(screen.getByRole('heading', { name: 'Nothing is captured yet' })).toBeTruthy()
    expect(strip().tabIndex).toBe(-1)
    expect(document.activeElement).toBe(screen.getByRole('button',{name:'Close'}))
    key('ArrowLeft', true); fireEvent.click(screen.getAllByRole('button', { name: '30 s' })[0]!)
  })

  it('holds only a part of a long history', () => {
    const frames = history(900), part = (from: number, to: number): TimelineWindow => ({ frames: frames.slice(from, to), older: from > 0, newer: to < 900 })
    const older = joinHistory({ history: part(200, 500), index: 20, shift: 7 }, part(0, 200), 'older', 400)
    expect([older.history.frames.length, older.history.frames[older.index]!.id, older.history.older, older.history.newer, older.shift]).toEqual([400, 'c220', false, true, 7])
    const newer = joinHistory({ history: part(200, 500), index: 280, shift: 0 }, part(500, 700), 'newer', 400)
    expect([newer.history.frames.length, newer.history.frames[newer.index]!.id, newer.history.older, newer.history.newer]).toEqual([400, 'c480', true, true])
  })
})
