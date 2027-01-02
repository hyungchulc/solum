// @vitest-environment jsdom
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TimelineFrame, TimelineLines, TimelineOverview, TimelineWindow } from '../../../packages/core/src/timeline/timeline'
import type { CaptureStatus } from '../../../packages/core/src/capture/captureConsent'
import type { Api } from './api'
import { CurrentFramePicture, joinHistory, Timeline } from './components/Timeline'
import { noteTimelineMoment, OVERLAY_PLACE_MS } from './overlayPlace'
import { entryOfCapture, TimelineAxis } from './repriseTimelineMath'
import { WorkspaceApi } from './workspace'
import { ContextMenuLayer, installContextMenu } from './contextMenu'

const start = new Date(2026, 11, 1, 9).getTime()
/** One capture every ten seconds, and a day without any after number 300. */
const history = (count: number): TimelineFrame[] => Array.from({ length: count }, (_, i) => ({
  id: 'c' + i, at: start + i * 10_000 + (i > 300 ? 86_400_000 : 0), app: i % 2 ? 'Safari' : 'Code', title: 'Window ' + i, text: 'Screen ' + i, bookmarked: i === 1,
}))

let all: TimelineFrame[], fail = false, pauses: TimelineWindow['pauses']
const asked: string[] = []
const timeline = vi.fn(async (place: Parameters<Api['timeline']>[0]) => {
  asked.push(place.before ? 'before ' + place.before.id : place.after ? 'after ' + place.after.id : place.around === undefined ? 'newest' : 'around')
  if (fail) throw new Error('No connection')
  const at = (id: string) => all.findIndex(frame => frame.id === id)
  const near = all.findIndex(frame => frame.at >= (place.around ?? 0)), middle = near < 0 ? all.length : near
  const [from, to] = place.before ? [at(place.before.id) - 200, at(place.before.id)] : place.after ? [at(place.after.id) + 1, at(place.after.id) + 201]
    : place.around === undefined ? [all.length - 200, all.length] : [middle - 100, middle + 100]
  return { frames: all.slice(Math.max(0, from), to), older: from > 0, newer: to < all.length, ...(pauses && { pauses }) }
})
/** The light list behind the rail: everything up to that much of it on both sides of a moment. */
const overview = async ({ around, span }: { around: number; span: number }): Promise<TimelineOverview> => {
  const axis = new TimelineAxis(all.map(entryOfCapture)), middle = axis.positionOf(around)
  const here = all.filter((_, i) => Math.abs(axis.positions[i]! - middle) <= span)
  return { captures: here.map(({ id, at, app }) => ({ id, at, app })), older: here[0]?.id !== all[0]?.id, newer: here.at(-1)?.id !== all.at(-1)?.id }
}
const timelineOverview = vi.fn(overview)
const capture = vi.fn(async (): Promise<CaptureStatus> => ({ supported: false, state: 'off', permission: 'unknown' }))
const timelineLines = vi.fn(async (_place: Parameters<Api['timelineLines']>[0]): Promise<TimelineLines> => ({ lines: [] }))
const picture = vi.fn(async () => ({ dataUrl: 'data:image/png;base64,eA==' }))
const close = vi.fn(), openRecord = vi.fn()
const api = { timeline, timelineLines, timelineOverview, picture, capture } as unknown as Api
const rail = () => screen.getByRole('slider')
const title = () => screen.getByRole('figure').querySelector('.timeline-title')!.textContent
const key = (name: string, shiftKey = false) => fireEvent.keyDown(rail(), { key: name, shiftKey })
/** That many captures back, at once: they are ten seconds apart, and a point is four. */
const back = (count: number, surface: Element = rail()) => fireEvent.wheel(surface, { deltaY: 2.5 * count })
/** What the marks of the silences on the rail say. */
const gaps = () => [...rail().querySelectorAll<HTMLElement>('.timeline-rail-gap')].map(({ title }) => title)
/** What was asked for has come, and is on the page. */
const settle = () => act(async () => {})
const show = async () => {
  render(<WorkspaceApi value={api}><Timeline shortcut="CommandOrControl+Shift+Space" close={close} openRecord={openRecord}/></WorkspaceApi>)
  await waitFor(() => expect(document.querySelector('.timeline-image-stage')?.getAttribute('aria-busy')).toBe('false'))
}

beforeEach(() => {
  all = history(500); fail = false; pauses = undefined; asked.length = 0
  capture.mockResolvedValue({ supported: false, state: 'off', permission: 'unknown' })
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); localStorage.clear() })

describe('Timeline', () => {
  it.each([['permission', 'No screen recording permission'], ['incognito', 'Incognito'], ['paused', 'Capture paused']] as const)('names a %s gap and its times', async (reason, label) => {
    all = history(20)
    const between = all[17]!.at
    pauses = [{ from: between + 2000, until: between + 8000, reason }]
    await show()
    expect(gaps()).toHaveLength(1)
    expect(gaps()[0]).toMatch(/^No captures from Dec 1.* to Dec 1/)
    expect(gaps()[0]).toContain(label)
  })
  it('names the disk where it was almost full, also for a short while, and says that it still is', async () => {
    all = history(20)
    const between = all[17]!.at
    pauses = [{ from: between + 2000, until: between + 8000 }]
    await show()
    expect(gaps()).toEqual([expect.stringMatching(/^The disk was almost full from Dec 1.* until Dec 1.*, so Solum captured nothing then\.$/)])
    cleanup()
    pauses = [{ from: all[19]!.at + 1000 }]
    await show()
    expect(gaps()).toEqual([])
    expect(screen.getByText(/^The disk has been almost full since Dec 1.*, so Solum captures nothing until there is room\.$/)).toBeTruthy()
    key('ArrowLeft'); expect(screen.queryByText(/almost full since/)).toBeNull()
  })
  it('opens at the newest capture and goes by captures and by 30 seconds', async () => {
    await show()
    expect([title(), asked]).toEqual(['Window 499', ['newest']])
    key('ArrowLeft'); expect(title()).toBe('Window 498')
    key('ArrowLeft', true); expect(title()).toBe('Window 495')
    key('ArrowRight', true); expect(title()).toBe('Window 498')
    key('ArrowRight'); key('ArrowRight'); key('ArrowRight'); expect(title()).toBe('Window 499')
    expect(rail().getAttribute('aria-valuetext')).toContain('Safari, Window 499')
    expect(rail().getAttribute('aria-valuenow')).toBe(String(all[499]!.at))
    expect(asked).toEqual(['newest'])
    // A capture is no record of One DB: no button leads away from it to come back to the same picture.
    expect(screen.queryByRole('button', { name: 'Open the record' })).toBeNull()
    key('Escape'); expect(close).toHaveBeenCalledOnce()
  })

  it('opens again at the capture the user had gone back to, and at the newest one otherwise', async () => {
    const open = async (workspaceKey = 'key') => {
      const page = render(<WorkspaceApi value={api}><Timeline shortcut="CommandOrControl+Shift+Space" close={close} workspaceKey={workspaceKey}/></WorkspaceApi>)
      await waitFor(() => expect(document.querySelector('.timeline-image-stage')?.getAttribute('aria-busy')).toBe('false'))
      return page
    }
    let page = await open()
    expect(title()).toBe('Window 499')
    page.unmount()
    // Nothing was chosen, so what is captured since then is what it opens with.
    all = history(501); page = await open()
    expect(title()).toBe('Window 500')
    back(20); await settle(); expect(title()).toBe('Window 480')
    page.unmount()
    all = history(520); page = await open()
    expect(title()).toBe('Window 480')
    expect(screen.getByText(/This is the moment you were at/)).toBeTruthy()
    page.unmount()
    page = await open('other'); expect(title()).toBe('Window 519'); page.unmount()
    // The capture is gone: the nearest one. And the button leaves the moment behind.
    noteTimelineMoment('key', { id: 'gone', time: start + 86_400_000 + 4501_000 }); page = await open()
    expect(title()).toBe('Window 450')
    fireEvent.click(screen.getByRole('button', { name: 'Newest' }))
    await waitFor(() => expect(title()).toBe('Window 519'))
    page.unmount(); page = await open(); expect(title()).toBe('Window 519'); page.unmount()
    noteTimelineMoment('key', { id: 'c480', time: start })
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + OVERLAY_PLACE_MS + 1000)
    await open(); expect(title()).toBe('Window 519')
    vi.mocked(Date.now).mockRestore()
  })

  it('loads what comes next before it is reached, and nothing moves by that', async () => {
    await show(); await settle()
    back(139); await settle()
    expect([title(), asked]).toEqual(['Window 360', ['newest']])
    key('ArrowLeft')
    const before = rail().innerHTML
    await settle()
    expect([title(), asked, rail().innerHTML === before]).toEqual(['Window 359', ['newest', 'before c300'], true])
    back(59)
    expect(title()).toBe('Window 300')
    // Why there is nothing, without naming what is left out.
    expect(gaps()).toEqual([expect.stringMatching(/^1 day without captures\nNothing was captured here.* was left out by your privacy rules\.$/)])
    // Over a gap it goes on, although it is longer than 30 seconds.
    key('ArrowLeft'); key('ArrowRight'); key('ArrowRight', true); expect(title()).toBe('Window 301')
    key('ArrowLeft', true); expect(title()).toBe('Window 300')
    key('ArrowLeft', true); expect(title()).toBe('Window 297')
  })

  it('reads an overview for the rail, and goes to a moment that is further away than what is loaded', async () => {
    all = history(5000)
    await show()
    // The rail is 1400 points wide, and it is asked for before its end comes near.
    await waitFor(() => expect(timelineOverview).toHaveBeenCalledWith({ around: all[4999]!.at, span: 1400 * 4000 / 2 + 1_600_000 }))
    await settle()
    expect(Number(rail().getAttribute('aria-valuemin'))).toBe(all[4999 - 440]!.at)
    back(420)
    // What is loaded ends at 4800: the nearest of it stays until the part around the moment is here.
    expect([title(), rail().getAttribute('aria-valuenow')]).toEqual(['Window 4800', String(all[4579]!.at)])
    await waitFor(() => expect(title()).toBe('Window 4579'))
    expect([asked, rail().getAttribute('aria-valuenow')]).toEqual([['newest', 'around'], String(all[4579]!.at)])
    // The next overview is asked for around the new moment, one at a time.
    expect(timelineOverview).toHaveBeenCalledTimes(2)
    expect(timelineOverview.mock.lastCall![0].around).toBe(all[4579]!.at)
  })

  it('shows what is loaded on the rail when the overview cannot be read', async () => {
    timelineOverview.mockRejectedValue(new Error('No connection'))
    try {
      await show(); await settle()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(Number(rail().getAttribute('aria-valuemin'))).toBe(all[300]!.at)
      key('ArrowLeft'); expect(title()).toBe('Window 498')
    } finally { timelineOverview.mockReset().mockImplementation(overview) }
  })

  it('goes to a day from the calendar, or says that it has nothing of it', async () => {
    await show()
    const opener = () => screen.getByRole('button', { name: /^Go to a day/ })
    // The button names the day and the time in the middle of the rail, and opens the calendar over it.
    expect(opener().textContent).toMatch(/^Dec 2, 10:23\sAM$/)
    fireEvent.click(opener())
    expect(screen.getByRole('dialog', { name: 'Calendar' })).toBeTruthy()
    // The days and hours that hold a capture carry a mark in the calendar.
    expect(screen.getByRole('button', { name: 'Wednesday, December 2, 2026' }).hasAttribute('data-recorded')).toBe(true)
    expect(screen.getByRole('button', { name: 'Wednesday, December 9, 2026' }).hasAttribute('data-recorded')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Tuesday, December 1, 2026' }))
    fireEvent.click(screen.getByRole('button', { name: 'Go to this moment' }))
    await waitFor(() => expect(title()).toBe('Window 300'))
    expect(screen.queryByRole('dialog', { name: 'Calendar' })).toBeNull()
    // A day on which nothing was captured goes to the nearest moment and says so.
    fireEvent.click(opener())
    fireEvent.click(screen.getByRole('button', { name: 'Wednesday, December 9, 2026' }))
    fireEvent.click(screen.getByRole('button', { name: 'Go to this moment' }))
    await screen.findByText('Nothing was captured on that day. This is the nearest moment.')
    expect(title()).toBe('Window 499')
    key('Home'); await waitFor(() => expect(title()).toBe('Window 0'))
    key('End'); await waitFor(() => expect(title()).toBe('Window 499'))
  })

  it('closes the calendar on Escape or a press outside, before closing the Timeline', async () => {
    await show()
    const opener = () => screen.getByRole('button', { name: /^Go to a day/ })
    const calendar = () => screen.queryByRole('dialog', { name: 'Calendar' })
    fireEvent.click(opener())
    expect(calendar()).toBeTruthy()
    expect(opener().getAttribute('aria-expanded')).toBe('true')
    // Escape closes only the calendar, and the day button has the focus again.
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Calendar' }), { key: 'Escape' })
    expect(calendar()).toBeNull()
    expect(close).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(opener())
    // A press on the picture closes it too.
    fireEvent.click(opener())
    fireEvent.pointerDown(document.querySelector('.timeline-stage')!)
    expect(calendar()).toBeNull()
    expect(close).not.toHaveBeenCalled()
    // The arrow keys move the chosen day in the calendar, not the capture behind it.
    fireEvent.click(opener())
    const before = title()
    fireEvent.keyDown(screen.getByRole('button', { name: 'Wednesday, December 2, 2026' }), { key: 'ArrowLeft' })
    expect(title()).toBe(before)
    expect(screen.getByRole('dialog', { name: 'Calendar' }).textContent).toContain('Tuesday, December 1')
  })

  it('is moved by dragging the rail, and a tap goes to the capture that is there', async () => {
    // jsdom has none, and events without a place would be made.
    vi.stubGlobal('PointerEvent', MouseEvent)
    await show(); await settle()
    expect(screen.getAllByRole('slider')).toHaveLength(1)
    expect(rail().querySelectorAll('[data-rail-segment]').length).toBeGreaterThan(0)
    const pointer = (type: 'pointerDown' | 'pointerMove' | 'pointerUp', clientX: number) => fireEvent[type](rail(), { clientX, button: 0 })
    // It follows the pointer: twenty points to the right are eighty seconds back.
    pointer('pointerDown', 500); pointer('pointerMove', 510); pointer('pointerMove', 520)
    expect(title()).toBe('Window 491')
    pointer('pointerUp', 520); expect(title()).toBe('Window 491')
    // Ten points to the left of the middle are forty seconds before it.
    pointer('pointerDown', 690); pointer('pointerUp', 690); expect(title()).toBe('Window 487')
    // Next to all captures.
    key('End'); await waitFor(() => expect(title()).toBe('Window 499'))
    pointer('pointerDown', 900); pointer('pointerUp', 900); expect(title()).toBe('Window 499')
  })

  it('glows around the edge for the first 1.8 seconds after it opens', async () => {
    vi.useFakeTimers()
    try {
      render(<WorkspaceApi value={api}><Timeline shortcut="CommandOrControl+Shift+Space" close={close}/></WorkspaceApi>)
      await act(async () => {})
      expect(document.querySelector('.memory-edge-glow')).not.toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(1799) })
      expect(document.querySelector('.memory-edge-glow')).not.toBeNull()
      await act(async () => { await vi.advanceTimersByTimeAsync(1) })
      expect(document.querySelector('.memory-edge-glow')).toBeNull()
    } finally { vi.useRealTimers() }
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

  it('keeps the preview available during a continuous seek, without waiting for a pause', async () => {
    vi.useFakeTimers()
    try {
      all=all.slice(0,30).map(frame=>({...frame,picture:'p-'+frame.id}))
      render(<WorkspaceApi value={api}><Timeline shortcut="CommandOrControl+Shift+Space" close={close}/></WorkspaceApi>)
      await act(async()=>{})
      for(let i=0;i<8;i++){
        await act(async()=>vi.advanceTimersByTimeAsync(40))
        key('ArrowLeft')
      }
      await act(async()=>vi.advanceTimersByTimeAsync(40))
      expect(title()).toContain('Window 21')
      expect(screen.getByRole('figure').querySelector('img')).not.toBeNull()
    }finally{vi.useRealTimers()}
  })
  it('shows the kept picture', async () => {
    all = all.slice(0, 2).map(frame => ({ ...frame, picture: 'p-' + frame.id }))
    let finish!:(value:{dataUrl:string})=>void
    picture.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve}))
    await show()
    expect(screen.getByRole('figure').getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByText('Screen 1')).toBeNull()
    expect(screen.queryByText(/Loading|Previous capture/)).toBeNull()
    await act(async()=>finish({dataUrl:'data:image/png;base64,eA=='}))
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
    // Nothing of it lies over the picture until it is wanted.
    expect(screen.queryByRole('region', { name: 'What was said' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'What was said' }))
    // Nothing is claimed before it is known.
    expect([screen.getByRole('region', {name: 'What was said'}).querySelector('[aria-busy="true"]')?.tagName, screen.queryByText('There is no transcript of this moment.')]).toEqual(['P', null])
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

  it('finds a moment by its words: what was on the screen, and what was said at the nearest capture', async () => {
    const hit = (recordId: string, at: number, more = {}) => ({ recordId, type: 'capture' as const, title: 'Found ' + recordId, at: new Date(at).toISOString(), app: 'Safari', excerpt: 'About ' + recordId, inText: true, score: 1, ...more })
    const said = all[30]!.at + 4000
    const searchWords = vi.fn<Api['searchWords']>().mockResolvedValue({ hits: [hit('c42', all[42]!.at), hit('line', said, { spoken: true }), hit('nowhere', 0, { at: 'some day' })] })
    timelineLines.mockImplementation(async place => 'from' in place ? { lines: [{ id: place.from.id, at: place.from.at, app: '', text: 'We take the train' }] } : { lines: [] })
    render(<WorkspaceApi value={{ ...api, capture: undefined, searchWords } as unknown as Api}><Timeline shortcut="CommandOrControl+Shift+Space" close={close}/></WorkspaceApi>)
    await waitFor(() => expect(title()).toBe('Window 499'))
    fireEvent.click(screen.getByRole('button', { name: 'What was said' }))
    fireEvent.click(screen.getByRole('button', { name: 'Find a moment' }))
    const words = screen.getByRole('searchbox', { name: 'Words that were on the screen or were said' })
    expect(document.activeElement).toBe(words)
    fireEvent.compositionStart(words)
    fireEvent.change(words, {target:{value:'입력'}})
    fireEvent.keyDown(words, {key:'Escape'})
    expect(screen.getByRole('searchbox')).toBe(words)
    fireEvent.compositionEnd(words)
    // Keys in the field are for the field.
    fireEvent.change(words, { target: { value: ' train ' } }); fireEvent.keyDown(words, { key: 'ArrowLeft' }); expect(title()).toBe('Window 499')
    const find = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Find a moment' }))
      const input = screen.getByRole('searchbox')
      fireEvent.change(input, { target: { value: 'train' } })
      return input
    }
    const first = await screen.findByRole('option', { name: /Found c42/ })
    expect(screen.queryByText('Found nowhere')).toBeNull()
    fireEvent.click(first); await waitFor(() => expect(title()).toBe('Window 42'))
    expect(searchWords.mock.calls).toEqual([['train', { type: 'capture' }, expect.any(AbortSignal)]])
    const reopenLine = async () => {
      await find()
      const line = await screen.findByRole('option', { name: /Found line/ })
      expect(line.textContent).toContain('What was said')
      fireEvent.click(line); await screen.findByText('We take the train')
    }
    await reopenLine()
    expect([title(), screen.getByText('This was said then. The picture is the nearest one.').tagName, timelineLines.mock.lastCall]).toEqual(['Window 30', 'P', [{ from: { at: said, id: 'line' } }]])
    fireEvent.click(screen.getByRole('button', { name: 'Back to this capture' })); await screen.findByText('There is no transcript of this moment.')
    expect(timelineLines.mock.lastCall).toEqual([{ at: all[30]!.at }])
    await reopenLine()
    key('ArrowRight'); expect([title(), screen.queryByText('We take the train')]).toEqual(['Window 31', null])
    searchWords.mockResolvedValueOnce({ hits: [] }).mockRejectedValueOnce(new Error('No connection'))
    const retry = await find(); await screen.findByText('No capture has “train”.')
    fireEvent.submit(retry.closest('form')!); expect((await screen.findByRole('alert')).textContent).toBe('No connection')
  })
  it('shows what was said also when nothing was ever captured', async () => {
    all = []
    timelineLines.mockImplementation(async place => 'from' in place ? { lines: [{ id: 'line', at: start, app: '', text: 'We take the train' }] } : { lines: [] })
    render(<WorkspaceApi value={api}><Timeline shortcut="CommandOrControl+Shift+Space" close={close} start={{ id: 'line', at: start, spoken: true }}/></WorkspaceApi>)
    fireEvent.click(await screen.findByRole('button', { name: 'What was said' }))
    await screen.findByText('We take the train')
    expect(screen.queryByRole('button', { name: 'Back to this capture' })).toBeNull()
  })
  it('forgets a part that was on its way when it goes somewhere else', async () => {
    await show()
    const late: { resolve: (part: TimelineWindow) => void; reject: (error: Error) => void }[] = []
    const hold = () => timeline.mockImplementationOnce(() => new Promise((resolve, reject) => { late.push({ resolve, reject }) }))
    await settle(); hold(); back(150)
    key('End'); await waitFor(() => expect(title()).toBe('Window 499'))
    await act(async () => late[0]!.reject(new Error('Too late')))
    expect(screen.queryByRole('alert')).toBeNull()
    hold(); back(150)
    key('End'); await waitFor(() => expect(title()).toBe('Window 499'))
    await act(async () => late[1]!.resolve({ frames: all.slice(100, 300), older: true, newer: true }))
    expect(title()).toBe('Window 499')
    // The next one is still loaded, and it is the one before what is here.
    asked.length = 0
    back(150); await settle()
    expect([title(), asked]).toEqual(['Window 349', ['before c300']])
    back(40); expect(title()).toBe('Window 309')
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
    await waitFor(() => expect(asked.filter(ask => ask === 'before c300')).toHaveLength(2))
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
    back(40); expect(title()).toBe('Window 307')
  })

  it.each([['the window of the app', false], ['the overlay', true]])('is moved by the wheel over the whole picture in %s, but not over its panels, controls and zoom', async (_, nativeOverlay) => {
    render(<WorkspaceApi value={api}><Timeline shortcut="CommandOrControl+Shift+Space" close={close} nativeOverlay={nativeOverlay}/></WorkspaceApi>)
    await waitFor(() => expect(title()).toBe('Window 499'))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'What was said' }))
    const stage = document.querySelector('.timeline-stage')!
    back(1, stage); expect(title()).toBe('Window 498')
    for (const still of [screen.getByRole('region', { name: 'What was said' }), screen.getByRole('button', { name: 'Newest' }), screen.getByRole('button', { name: 'Close' })]) back(1, still)
    fireEvent.wheel(stage, { deltaY: 2.5, ctrlKey: true })
    expect(title()).toBe('Window 498')
    // To the side as well, and a wheel that counts lines goes ten times as far.
    fireEvent.wheel(stage, { deltaX: -2.5 }); expect(title()).toBe('Window 497')
    fireEvent.wheel(stage, { deltaY: 1, deltaMode: WheelEvent.DOM_DELTA_LINE }); expect(title()).toBe('Window 493')
    back(-2, stage); expect(title()).toBe('Window 495')
  })

  it('is empty without captures', async () => {
    all = []; await show()
    expect(screen.getByRole('heading', { name: 'No captures yet' })).toBeTruthy()
    expect(screen.queryByRole('slider')).toBeNull()
    expect(screen.queryByRole('button', { name: '30 seconds back' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Zoom in' })).toBeNull()
    const close = screen.getByRole('button', { name: 'Close' })
    expect(document.activeElement).toBe(close)
    fireEvent.click(screen.getByRole('button', { name: 'Find a moment' }))
    expect(document.activeElement).toBe(screen.getByRole('searchbox'))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(document.activeElement).toBe(close)
  })

  it('holds only a part of a long history', () => {
    const frames = history(900), part = (from: number, to: number): TimelineWindow => ({ frames: frames.slice(from, to), older: from > 0, newer: to < 900 })
    const older = joinHistory({ history: part(200, 500), index: 20, at: 7 }, part(0, 200), 'older', 400)
    expect([older.history.frames.length, older.history.frames[older.index]!.id, older.history.older, older.history.newer, older.at]).toEqual([400, 'c220', false, true, 7])
    const newer = joinHistory({ history: part(200, 500), index: 280, at: 0 }, part(500, 700), 'newer', 400)
    expect([newer.history.frames.length, newer.history.frames[newer.index]!.id, newer.history.older, newer.history.newer]).toEqual([400, 'c480', true, true])
  })
})

describe('the picture over the whole window (#956)', () => {
  const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name })
  const preview = () => document.querySelector<HTMLElement>('.timeline-preview')!
  /** The newest captures have a picture, which is what can be made larger. */
  const withPictures = async (count = 3) => {
    all = all.slice(0, count).map(frame => ({ ...frame, picture: 'p-' + frame.id }))
    await show()
    await waitFor(() => expect(document.querySelector('.timeline-preview')).not.toBeNull())
    // The Timeline learns that the picture is shown from the picture itself, a moment after it appears: until then it is not yet one that can be made larger.
    await waitFor(() => expect(button('Zoom in').disabled).toBe(false))
  }

  it('lies alone over the picture until a panel is wanted, and Esc closes the panel before the Timeline', async () => {
    await show()
    expect(screen.queryByRole('region', { name: 'What was said' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Text on this screen' })).toBeNull()
    const said = button('What was said'), text = button('Text on this screen')
    expect([said.getAttribute('aria-pressed'), text.getAttribute('aria-pressed')]).toEqual(['false', 'false'])
    fireEvent.click(text)
    expect(screen.getByRole('region', { name: 'Text on this screen' }).textContent).toContain('Screen 499')
    expect(text.getAttribute('aria-pressed')).toBe('true')
    // The two panels of the capture stand in the same place: one at a time.
    fireEvent.click(said)
    expect(screen.queryByRole('region', { name: 'Text on this screen' })).toBeNull()
    expect(screen.getByRole('region', { name: 'What was said' })).toBeTruthy()
    expect(said.getAttribute('aria-pressed')).toBe('true')
    // Esc closes the panel first, and only then the Timeline.
    key('Escape')
    expect(screen.queryByRole('region', { name: 'What was said' })).toBeNull()
    expect(close).not.toHaveBeenCalled()
    key('Escape')
    expect(close).toHaveBeenCalledOnce()
  })

  it('says that there is no text when nothing was read on the screen', async () => {
    all = history(2).map(frame => ({ ...frame, text: '' }))
    await show()
    fireEvent.click(button('Text on this screen'))
    expect(screen.getByRole('region', { name: 'Text on this screen' }).textContent).toContain('No text')
  })

  it('makes the picture larger, smaller and whole again, with the buttons and the keys', async () => {
    await withPictures()
    const zoom = () => preview().style.getPropertyValue('--view-zoom'), level = () => screen.queryByRole('button', { name: /Show the whole picture$/ })
    // The whole picture is the size that needs no word.
    expect([zoom(), level(), button('Zoom out').disabled, button('Zoom in').disabled]).toEqual(['1', null, true, false])
    fireEvent.click(button('Zoom in'))
    expect([zoom(), level()!.textContent, button('Zoom out').disabled]).toEqual(['1.25', '125%', false])
    fireEvent.click(level()!)
    expect([zoom(), level()]).toEqual(['1', null])
    fireEvent.click(button('Zoom in')); fireEvent.click(button('Zoom in')); expect(zoom()).toBe('1.5')
    // The keys do the same while no field has the focus.
    key('+'); expect(zoom()).toBe('2')
    key('-'); expect(zoom()).toBe('1.5')
    // With Command or Control they belong to the window.
    for (const held of [{ metaKey: true }, { ctrlKey: true }]) for (const name of ['+', '-', '0']) expect(fireEvent.keyDown(rail(), { key: name, ...held })).toBe(true)
    expect(zoom()).toBe('1.5')
    key('0'); expect([zoom(), button('Zoom out').disabled]).toEqual(['1', true])
    // Another capture is shown whole again.
    key('+'); expect(zoom()).toBe('1.25')
    key('ArrowLeft'); await waitFor(() => expect(title()).toBe('Window 1'))
    expect(zoom()).toBe('1')
  })

  it('cannot be made larger when the capture has only its text', async () => {
    await show()
    expect(button('Zoom in').disabled).toBe(true)
    key('+'); expect(screen.queryByRole('button', { name: /Show the whole picture$/ })).toBeNull()
  })

  it('moves a zoomed picture with the pointer and with the arrow keys while the picture has the focus', async () => {
    vi.stubGlobal('PointerEvent', MouseEvent)
    // A window of 400 by 200 points on a stage of 1000 by 500: at 125% it is still smaller than the stage.
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return (this.classList?.contains('timeline-picture') ? { left: 0, top: 0, width: 400, height: 200 } : { left: 0, top: 0, width: 1000, height: 500 }) as DOMRect
    })
    try {
      await withPictures()
      const stage = document.querySelector<HTMLElement>('.timeline-stage')!
      // The whole picture is not moved.
      expect(stage.getAttribute('role')).toBeNull()
      fireEvent.pointerDown(stage, { clientX: 300, clientY: 200, button: 0 })
      fireEvent.pointerMove(stage, { clientX: 360, clientY: 200 })
      fireEvent.pointerUp(stage, { clientX: 360, clientY: 200 })
      expect(preview().style.getPropertyValue('--view-x')).toBe('0px')
      fireEvent.click(button('Zoom in'))
      expect(stage.getAttribute('role')).toBe('group')
      expect(stage.getAttribute('aria-label')).toBe('Move the picture while zoomed')
      // Arrow keys over the picture move it, and go to no other capture.
      fireEvent.keyDown(stage, { key: 'ArrowLeft' })
      expect([title(), preview().style.getPropertyValue('--view-x')]).toEqual(['Window 2', '-60px'])
      fireEvent.keyDown(stage, { key: 'ArrowDown' })
      expect(preview().style.getPropertyValue('--view-y')).toBe('60px')
      // The pointer moves it: 40 points to the right.
      fireEvent.pointerDown(stage, { clientX: 300, clientY: 200, button: 0 })
      fireEvent.pointerMove(stage, { clientX: 340, clientY: 200 })
      fireEvent.pointerUp(stage, { clientX: 340, clientY: 200 })
      expect(preview().style.getPropertyValue('--view-x')).toBe('-20px')
      // The rail still goes to another capture, which is shown whole again.
      key('ArrowLeft')
      await waitFor(() => expect(title()).toBe('Window 1'))
      expect(preview().style.getPropertyValue('--view-x')).toBe('0px')
    } finally {
      rect.mockRestore()
    }
  })

  it('says at the top how the recording of the screen stands, when this computer can record it', async () => {
    capture.mockResolvedValue({ supported: true, state: 'recording', permission: 'allowed' })
    await show()
    expect(await screen.findByText('Recording the screen')).toBeTruthy()
    cleanup()
    capture.mockResolvedValue({ supported: true, state: 'paused', permission: 'allowed' })
    await show()
    expect(await screen.findByText('Capture paused')).toBeTruthy()
    cleanup()
    capture.mockResolvedValue({ supported: false, state: 'off', permission: 'unknown' })
    await show()
    expect(screen.queryByText('Off')).toBeNull()
  })
})

describe('latest pending large timeline picture',()=>{
  const captures=history(3).map((frame,i)=>({...frame,picture:['A','B','C'][i]}))
  const url=(id:string)=>'data:image/png;base64,'+btoa(id)
  function pendingReader(){
    const requests:{id:string;signal?:AbortSignal;resolve:(value:{dataUrl:string})=>void;reject:(error:Error)=>void}[]=[]
    const read=vi.fn((id:string,signal?:AbortSignal)=>new Promise<{dataUrl:string}>((resolve,reject)=>requests.push({id,signal,resolve,reject})))
    return {requests,api:{picture:read} as unknown as Api}
  }
  const preview=(api:Api,frame:TimelineFrame)=><WorkspaceApi value={api}><CurrentFramePicture frame={frame}/></WorkspaceApi>
  it('keeps the pixels, the time and the title together while the next picture is decoded, and shows the very element that was decoded', async () => {
    all = captures
    let finish!: () => void
    const wait = new Promise<void>(resolve => { finish = resolve }), decoded: HTMLImageElement[] = []
    const decode = vi.spyOn(HTMLImageElement.prototype, 'decode').mockImplementation(async function (this: HTMLImageElement) {
      if (this.src === url('B')) await wait
      decoded.push(this)
    })
    picture.mockImplementationOnce(async () => ({dataUrl: url('C')}))
      .mockImplementationOnce(async () => ({dataUrl: url('B')}))
    try {
      await show()
      const figure = () => screen.getByRole('figure'), image = () => figure().querySelector('img')
      const visible = () => [image()?.src, figure().querySelector('time')?.dateTime, title()]
      const capture = (i: number) => [url(captures[i]!.picture!), new Date(captures[i]!.at).toISOString(), captures[i]!.title]
      await waitFor(() => expect(visible()).toEqual(capture(2)))
      expect(image()).toBe(decoded[0])
      key('ArrowLeft'); await settle()
      // The rail is there already. The picture before it stays, and it is the one that the buttons are about.
      expect([visible(), image() === decoded[0], figure().getAttribute('aria-busy')]).toEqual([capture(2), true, 'true'])
      expect(rail().getAttribute('aria-valuetext')).toContain('Window 1')
      expect(screen.queryByText(/Screen [012]|Loading|Previous capture/)).toBeNull()
      fireEvent.click(screen.getByRole('button', {name:'Zoom in'}))
      expect(document.querySelector<HTMLElement>('.timeline-preview')!.style.getPropertyValue('--view-zoom')).toBe('1.25')
      await act(async () => finish())
      expect([visible(), image() === decoded[1], figure().getAttribute('aria-busy')]).toEqual([capture(1), true, 'false'])
      expect(document.querySelector<HTMLElement>('.timeline-preview')!.style.getPropertyValue('--view-zoom')).toBe('1')
    } finally { decode.mockRestore() }
  })
  it('finishes A, skips pending B, keeps the picture without a loading label and clears it if C fails',async()=>{
    const reader=pendingReader()
    const {container,rerender}=render(preview(reader.api,captures[0]!))
    await waitFor(()=>expect(reader.requests.map(r=>r.id)).toEqual(['A']))
    rerender(preview(reader.api,captures[1]!));rerender(preview(reader.api,captures[2]!))
    expect(reader.requests.map(r=>r.id)).toEqual(['A']);expect(reader.requests[0]?.signal?.aborted).toBe(false)
    await act(async()=>reader.requests[0]!.resolve({dataUrl:url('A')}))
    expect(reader.requests.map(r=>r.id)).toEqual(['A','C'])
    expect(container.querySelector('img')?.getAttribute('src')).toBe(url('A'))
    expect(screen.queryByRole('status')).toBeNull()
    await act(async()=>reader.requests[1]!.reject(new Error('Synthetic decode failure')))
    expect(container.querySelector('img')).toBeNull();expect(screen.queryByRole('status')).toBeNull()
    expect(screen.getByText('Screen 2')).toBeTruthy()
  })
  it('clears prior picture when the selected one cannot be decoded',async()=>{
    const decode=vi.spyOn(HTMLImageElement.prototype,'decode').mockImplementation(async function(this:HTMLImageElement){if(this.src===url('C'))throw new Error('Synthetic decode failure')})
    try {
      const reader=pendingReader();const {container,rerender}=render(preview(reader.api,captures[0]!))
      await act(async()=>reader.requests[0]!.resolve({dataUrl:url('A')}))
      rerender(preview(reader.api,captures[2]!))
      expect(container.querySelector('img')?.getAttribute('src')).toBe(url('A'))
      await act(async()=>reader.requests[1]!.resolve({dataUrl:url('C')}))
      expect(container.querySelector('img')).toBeNull();expect(screen.getByText('Screen 2')).toBeTruthy()
    } finally { decode.mockRestore() }
  })
  it('does not attempt a URL load on a malformed image reply',async()=>{
    const reader=pendingReader();const {container}=render(preview(reader.api,captures[0]!))
    await act(async()=>reader.requests[0]!.resolve({dataUrl:'https://example.invalid/fixture'}))
    expect(container.querySelector('img')).toBeNull();expect(screen.getByText('Screen 0')).toBeTruthy()
  })
  it('aborts on close and ignores late A after reopen, even with a matching frame id',async()=>{
    const reader=pendingReader();const first=render(preview(reader.api,captures[0]!))
    expect(reader.requests).toHaveLength(1)
    first.unmount();expect(reader.requests[0]?.signal?.aborted).toBe(true)
    const again=render(preview(reader.api,captures[0]!))
    expect(reader.requests).toHaveLength(2)
    await act(async()=>reader.requests[0]!.resolve({dataUrl:url('old')}))
    expect(again.container.querySelector('img')).toBeNull()
    await act(async()=>reader.requests[1]!.resolve({dataUrl:url('new')}))
    expect(again.container.querySelector('img')?.getAttribute('src')).toBe(url('new'))
  })
  it('shows the whole picture as large as the area has room for, whatever pixels it has, and keeps the zoom and the move it was shown with',async()=>{
    const sizes={A:[3456,2234],C:[800,600]} as Record<string,[number,number]>
    const size=(side:0|1)=>function(this:HTMLImageElement){return sizes[atob(this.src.split(',')[1]!)]![side]}
    const wide=vi.spyOn(HTMLImageElement.prototype,'naturalWidth','get').mockImplementation(size(0)),high=vi.spyOn(HTMLImageElement.prototype,'naturalHeight','get').mockImplementation(size(1))
    try {
      const reader=pendingReader()
      const view=(frame:TimelineFrame)=><WorkspaceApi value={reader.api}><CurrentFramePicture frame={frame} view={{zoom:2,x:40,y:-30}}/></WorkspaceApi>
      const page=render(view(captures[0]!))
      await act(async()=>reader.requests[0]!.resolve({dataUrl:url('A')}))
      const shown=()=>page.container.querySelector<HTMLElement>('.timeline-preview')!,value=(name:string)=>shown().style.getPropertyValue(name)
      // Only the shape counts: the pixels of a picture say nothing about how large it is shown.
      expect([shown().hasAttribute('data-sized'),Number(value('--picture-ratio'))]).toEqual([true,3456/2234])
      expect(['--view-zoom','--view-x','--view-y'].map(value)).toEqual(['2','40px','-30px'])
      page.rerender(view(captures[2]!))
      await act(async()=>reader.requests[1]!.resolve({dataUrl:url('C')}))
      expect(Number(value('--picture-ratio'))).toBe(800/600)
    } finally { wide.mockRestore();high.mockRestore() }
  })
  it('never carries a visible or unfinished image into another workspace reader',async()=>{
    const old=pendingReader(),next=pendingReader()
    const {container,rerender}=render(preview(old.api,captures[0]!))
    await act(async()=>old.requests[0]!.resolve({dataUrl:url('old A')}))
    rerender(preview(old.api,captures[2]!));expect(screen.queryByRole('status')).toBeNull()
    rerender(preview(next.api,captures[2]!))
    expect(old.requests[1]?.signal?.aborted).toBe(true)
    expect(container.querySelector('img')).toBeNull();expect(screen.queryByRole('status')).toBeNull()
    await act(async()=>old.requests[1]!.resolve({dataUrl:url('old C')}))
    expect(container.querySelector('img')).toBeNull()
    await act(async()=>next.requests[0]!.resolve({dataUrl:url('new C')}))
    expect(container.querySelector('img')?.getAttribute('src')).toBe(url('new C'))
  })
})

it('gives the picture on the timeline Copy text, Ask about this and Delete on a right click', async () => {
  stopMenu = installContextMenu({ development: false, onRefresh: vi.fn() })
  all = history(20)
  const writeText = vi.fn(async () => undefined), remove = vi.fn(async () => ({ deleted: true }))
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  render(<WorkspaceApi value={{ ...api, remove } as unknown as Api}><ContextMenuLayer/><Timeline shortcut="CommandOrControl+Shift+Space" close={close} openRecord={openRecord}/></WorkspaceApi>)
  await waitFor(() => expect(document.querySelector('.timeline-image-stage')?.getAttribute('aria-busy')).toBe('false'))
  const screenArea = screen.getByRole('figure').querySelector('.timeline-screen')!
  const event = createEvent.contextMenu(screenArea, { clientX: 5, clientY: 6 })
  fireEvent(screenArea, event)
  expect(event.defaultPrevented).toBe(true)
  expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual(['Copy text', 'Ask about this', 'Delete'])
  // There is no conversation beside this timeline to ask in, so that item does nothing yet.
  expect(screen.getByRole('menuitem', { name: 'Ask about this' }).getAttribute('aria-disabled')).toBe('true')
  fireEvent.click(screen.getByRole('menuitem', { name: 'Copy text' }))
  expect(writeText).toHaveBeenCalledWith('Screen 19')
  const around = asked.length
  fireEvent(screenArea, createEvent.contextMenu(screenArea))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
  await waitFor(() => expect(remove).toHaveBeenCalledWith('c19'))
  await waitFor(() => expect(asked.length).toBe(around + 1))
})
let stopMenu: (() => void) | undefined
afterEach(() => { stopMenu?.(); stopMenu = undefined })
