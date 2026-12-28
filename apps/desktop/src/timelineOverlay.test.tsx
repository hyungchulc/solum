// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import { buildTimeline, type Timeline } from '../../../packages/core/src/timeline/timeline'
import type { OneDbRecord, SolumSettings } from '../../../packages/core/src/types'
import { api, type Bootstrap } from './api'
import App from './App'
import { TimelineOverlay, scrubberLayout, TIMELINE_TOGGLE_EVENT } from './components/TimelineOverlay'
import { initializeI18n } from './i18n'

let stored: SolumSettings
function fixture(): Bootstrap {
  return {
    settings: structuredClone(stored), workspaceDir: '/workspace/solum', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
    budget: {limitUsd:0,spentUsd:0,callsWithoutCost:0,since:'2026-12-01T00:00:00Z',resetsAt:'2027-01-01T00:00:00Z',warning:false,usedUp:false},
    models: [
      {id:'codex',name:'Codex',kind:'cli',command:'codex',available:true,note:'Detected'},
      {id:'claude',name:'Claude',kind:'cli',command:'claude',available:false,note:'Command unavailable on PATH.'},
      {id:'ollama/small',name:'Small',kind:'local',command:'ollama',available:true,note:'On this computer'},
      {id:'auto',name:'Auto',kind:'builtin',available:true,note:'Picks for each message'},
    ], records:[],dashboards:[],evaluatedDashboards:[],activeMemorySystem:'memory-forest',memoryStatuses:[{kind:'memory-forest',rootDir:'/f',fileCount:1,pendingProposals:0,currentRevision:'1'},{kind:'llm-wiki',rootDir:'/w',fileCount:1,pendingProposals:0,currentRevision:'1'},{kind:'custom:notes',rootDir:'/n',fileCount:1,pendingProposals:0,currentRevision:'1'}],memoryProposals:[],
    jobs:[],runs:[],overlaps:[],channels:[{id:'slack',name:'Slack',protocol:'api',configured:false,enabled:false,docsUrl:'',requiredConfig:[],statusNote:''}],agentServices:[],
    grokBotMcpConfig:{mcpServers:{solum:{type:'http',url:'http://localhost:47821/mcp'}}},
    exclusionRules:{excludeApps:[],excludeNotifications:{apps:[],keywords:[]}},audit:[],
    repriseStatus:{enabled:false,capturing:false,stage:'staged',platform:'linux',platformSupported:true,nativeBackendAvailable:false,requiredPermissions:[],note:'Staged',config:{enabled:false,captureScreen:true,captureAudio:false,intervalSeconds:10}},
  }
}

const base = new Date(2026, 11, 28, 12).getTime()
const shortcut = DEFAULT_SOLUM_SETTINGS.general.globalShortcut
const records = [0, 10, 20, 30, 40, 50, 60, 3600, 86400].map((seconds, index): OneDbRecord => ({
  id: 'frame-' + index, type: 'capture', title: 'Screen ' + index, body: 'Captured content ' + index,
  status: 'inbox', priority: 'medium', tags: [], provenance: 'ocr', attachments: [],
  properties: { appName: index % 2 ? 'Safari' : 'Visual Studio Code', capturedAt: new Date(base + seconds * 1000).toISOString() },
  createdAt: new Date(base).toISOString(), updatedAt: new Date(base).toISOString(),
}))
const data = (): Timeline & { shortcut: string } => ({ ...buildTimeline(records), shortcut,
  transcripts: [{ id: 'words', at: base + 30000, end: base + 35000, app: 'Zoom', speaker: 'Lee', text: 'We can ship this.' }] })
const current = () => document.querySelector('.timeline-current')?.getAttribute('data-frame-id')
const press = (key: string, more = {}) => fireEvent.keyDown(window, { key, ...more })
const toggle = () => press(' ', { code: 'Space', ctrlKey: true, shiftKey: true })
const show = async () => {
  const close = vi.fn()
  const view = render(<TimelineOverlay shortcut={shortcut} open close={close}/>)
  await waitFor(() => expect(current()).toBe('frame-8'))
  return { ...view, close }
}
beforeEach(() => {
  stored = structuredClone(DEFAULT_SOLUM_SETTINGS)
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux' })
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
  HTMLElement.prototype.scrollTo = vi.fn(function (this: HTMLElement, options?: ScrollToOptions | number, y?: number) { this.scrollLeft = typeof options === 'number' ? options : options?.left ?? 0 })
  localStorage.clear(); window.history.replaceState({}, '', '/')
  act(() => initializeI18n().setPreference('en'))
  vi.spyOn(api, 'timeline').mockImplementation(async () => data())
  vi.spyOn(api, 'bootstrap').mockImplementation(async () => fixture())
  vi.spyOn(api, 'updateSettings').mockImplementation(async patch => { stored = mergeSettings(stored, patch); return { settings: structuredClone(stored) } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ })

describe('Timeline overlay', () => {
  it('opens and closes from every main view with the configured shortcut and Escape', async () => {
    render(<App/>); await screen.findByRole('heading', { name: 'Home' })
    for (const name of ['Home', 'One DB', 'Memory', 'Scheduler', 'Connections', 'Security']) {
      fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name }))
      toggle(); expect(screen.getByRole('dialog', { name: 'Timeline' })).toBeTruthy()
      toggle(); expect(screen.queryByRole('dialog', { name: 'Timeline' })).toBeNull()
    }
    toggle(); press('Escape'); expect(screen.queryByRole('dialog', { name: 'Timeline' })).toBeNull()
    press(' ', { code: 'Space', ctrlKey: true, shiftKey: true, repeat: true })
    expect(screen.queryByRole('dialog', { name: 'Timeline' })).toBeNull()
  })
  it('uses Command on macOS and ignores the Control-only variant', async () => {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
    render(<App/>); await screen.findByRole('heading', { name: 'Home' })
    toggle(); expect(screen.queryByRole('dialog', { name: 'Timeline' })).toBeNull()
    press(' ', { code: 'Space', metaKey: true, shiftKey: true })
    expect(screen.getByRole('dialog', { name: 'Timeline' })).toBeTruthy()
    press(' ', { code: 'Space', metaKey: true, shiftKey: true })
    expect(screen.queryByRole('dialog', { name: 'Timeline' })).toBeNull()
  })
  it('records, persists and applies a new shortcut immediately from General > Shortcuts', async () => {
    render(<App/>); await screen.findByRole('heading', { name: 'Home' })
    press(',', { metaKey: true })
    const recorder = screen.getByRole('button', { name: 'Timeline overlay shortcut' })
    fireEvent.click(recorder)
    press('Control', { ctrlKey: true, code: 'ControlLeft' })
    expect(api.updateSettings).not.toHaveBeenCalled()
    press('t', { code: 'KeyT', ctrlKey: true, altKey: true })
    await waitFor(() => expect(stored.general.globalShortcut).toBe('CommandOrControl+Alt+T'))
    expect(api.updateSettings).toHaveBeenCalledWith({ general: { globalShortcut: 'CommandOrControl+Alt+T' } })
    toggle(); expect(screen.queryByRole('dialog', { name: 'Timeline' })).toBeNull()
    press('t', { code: 'KeyT', ctrlKey: true, altKey: true })
    expect(screen.getByRole('dialog', { name: 'Timeline' })).toBeTruthy()
    press('Escape'); expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()
    fireEvent.click(recorder); press('Escape')
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()
    expect(api.updateSettings).toHaveBeenCalledTimes(1)
  })
  it('keeps the saved shortcut when native registration conflicts, and rolls back if persistence fails', async () => {
    const invoke = vi.fn(async (_command: string, _args: unknown) => {})
    ;(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = { invoke }
    render(<App/>); await screen.findByRole('heading', { name: 'Home' })
    press(',', { metaKey: true })
    const recorder = screen.getByRole('button', { name: 'Timeline overlay shortcut' })
    invoke.mockImplementation(async (command, args) => {
      if (command === 'set_timeline_shortcut' && (args as { shortcut: string }).shortcut === 'CommandOrControl+Alt+T') throw Error('Shortcut conflict')
    })
    fireEvent.click(recorder); press('t', { code: 'KeyT', ctrlKey: true, altKey: true })
    expect((await screen.findByRole('alert')).textContent).toContain('Shortcut conflict')
    expect(api.updateSettings).not.toHaveBeenCalled()
    expect(stored.general.globalShortcut).toBe(shortcut)
    invoke.mockResolvedValue(undefined)
    vi.mocked(api.updateSettings).mockRejectedValueOnce(Error('Save failed'))
    fireEvent.click(recorder); press('t', { code: 'KeyT', ctrlKey: true, altKey: true })
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Save failed'))
    expect(invoke).toHaveBeenLastCalledWith('set_timeline_shortcut', { shortcut })
    expect(stored.general.globalShortcut).toBe(shortcut)
  })
  it('reflects external shortcut changes on refresh and shows native registration failures', async () => {
    const invoke = vi.fn(async () => {})
    ;(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = { invoke }
    render(<App/>); await screen.findByRole('heading', { name: 'Home' })
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('set_timeline_shortcut', { shortcut }))
    // The OS owns the accelerator in Tauri; its DOM bridge toggles exactly once.
    toggle(); expect(screen.queryByRole('dialog', { name: 'Timeline' })).toBeNull()
    act(() => window.dispatchEvent(new Event(TIMELINE_TOGGLE_EVENT)))
    expect(screen.getByRole('dialog', { name: 'Timeline' })).toBeTruthy()
    expect(invoke).toHaveBeenCalledWith('set_timeline_visible', { open: true })
    press('Escape'); expect(invoke).toHaveBeenCalledWith('set_timeline_visible', { open: false })
    stored.general.globalShortcut = 'Control+Alt+T'
    invoke.mockRejectedValueOnce(Error('Shortcut already registered'))
    await act(async () => window.dispatchEvent(new Event('focus')))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('set_timeline_shortcut', { shortcut: 'Control+Alt+T' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Shortcut already registered')
    press('t', { code: 'KeyT', ctrlKey: true, altKey: true })
    expect(screen.getByRole('dialog', { name: 'Timeline' })).toBeTruthy()
  })
  it('uses fixed-width gaps and centers before paint without an opening smooth scroll', async () => {
    await show()
    const layout = scrubberLayout(data())
    expect(layout.placed.filter(p => p.item.kind === 'gap').map(p => p.width)).toEqual([112, 112])
    const scrubber = screen.getByRole('listbox', { name: 'Timeline scrubber' })
    expect(scrubber.scrollLeft).toBe(layout.offsets[8] + 66)
    expect(HTMLElement.prototype.scrollTo).not.toHaveBeenCalled()
    expect(screen.getAllByRole('separator').length).toBeGreaterThan(0)
    expect(document.querySelector('.timeline-thumb.current')).toBeTruthy()
  })
  it('navigates ±30 seconds with buttons and keyboard and preserves both context sides', async () => {
    await show(); press('Home')
    fireEvent.click(screen.getByRole('button', { name: '+30 s' }))
    expect(current()).toBe('frame-3')
    expect([...document.querySelectorAll('[data-side="left"]')].map(e => e.getAttribute('data-frame-id'))).toEqual(['frame-0', 'frame-1', 'frame-2'])
    expect([...document.querySelectorAll('[data-side="right"]')].map(e => e.getAttribute('data-frame-id'))).toEqual(['frame-4', 'frame-5', 'frame-6'])
    fireEvent.click(screen.getByRole('button', { name: '−30 s' })); expect(current()).toBe('frame-0')
    press('ArrowRight', { shiftKey: true }); expect(current()).toBe('frame-3')
    press('ArrowRight'); expect(current()).toBe('frame-4')
    press('ArrowLeft', { shiftKey: true }); expect(current()).toBe('frame-1')
    expect(HTMLElement.prototype.scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'smooth' }))
  })
  it('jumps by calendar day, uses nearest missing day, and leaves field arrow keys alone', async () => {
    await show()
    const date = screen.getByLabelText('Jump to date')
    fireEvent.change(date, { target: { value: '2026-12-28' } }); expect(current()).toBe('frame-0')
    fireEvent.change(date, { target: { value: '2026-12-29' } }); expect(current()).toBe('frame-8')
    fireEvent.change(date, { target: { value: '2026-12-27' } }); expect(current()).toBe('frame-0')
    expect(screen.getByRole('status').textContent).toContain('nearest moment')
    fireEvent.keyDown(date, { key: 'ArrowRight' }); expect(current()).toBe('frame-0')
  })
  it('synchronizes the lower transcript bar and renders its empty state', async () => {
    await show(); press('Home')
    const transcript = screen.getByRole('region', { name: 'Transcript' })
    expect(within(transcript).getByText('No transcript for this moment.')).toBeTruthy()
    press('ArrowRight', { shiftKey: true })
    expect(within(transcript).getByText('We can ship this.')).toBeTruthy()
    expect(within(transcript).getByText('Lee')).toBeTruthy()
    press('ArrowRight'); expect(within(transcript).queryByText('We can ship this.')).toBeNull()
    expect(within(transcript).getByText('No transcript for this moment.')).toBeTruthy()
  })
  it('keeps the selected moment on reopening and respects reduced motion', async () => {
    const view = await show(); press('Home'); press('ArrowRight', { shiftKey: true })
    view.rerender(<TimelineOverlay shortcut={shortcut} open={false} close={view.close}/>)
    expect(screen.queryByRole('dialog')).toBeNull()
    view.rerender(<TimelineOverlay shortcut={shortcut} open close={view.close}/>)
    await waitFor(() => expect(current()).toBe('frame-3'))
    document.documentElement.dataset.reducedMotion = 'true'
    press('ArrowRight')
    expect(HTMLElement.prototype.scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ behavior: 'auto' }))
    delete document.documentElement.dataset.reducedMotion
  })
  it('scrubs by pointer and wheel without fighting the user with recentering', async () => {
    await show(); press('Home')
    const scrubber = screen.getByRole('listbox')
    const before = scrubber.scrollLeft
    // jsdom has no PointerEvent constructor; provide the mouse coordinates explicitly.
    const pointer = new MouseEvent('pointerdown', { bubbles: true, clientX: 780 })
    fireEvent(scrubber, pointer)
    expect(current()).toBe('frame-2')
    expect(scrubber.scrollLeft).toBe(before)
    fireEvent.pointerUp(scrubber)
    fireEvent.wheel(scrubber, { deltaY: 420 })
    expect(current()).toBe('frame-3')
  })
  it('virtualizes a large archive while retaining the selected frame', async () => {
    const many = Array.from({ length: 10000 }, (_, index) => ({ ...records[0], id: 'large-' + index, properties: { capturedAt: new Date(base + index * 10000).toISOString() } }))
    vi.mocked(api.timeline).mockResolvedValue({ ...buildTimeline(many), shortcut })
    render(<TimelineOverlay shortcut={shortcut} open close={vi.fn()}/>)
    await waitFor(() => expect(current()).toBe('large-9999'))
    expect(screen.getAllByRole('option').length).toBeLessThan(30)
    expect(document.querySelector('.timeline-thumb.current')).toBeTruthy()
  })
  it('localizes controls, gaps, dates and transcript state in Korean', async () => {
    act(() => initializeI18n().setPreference('ko'))
    await show()
    expect(screen.getByRole('dialog', { name: '타임라인' })).toBeTruthy()
    expect(screen.getByLabelText('날짜로 이동')).toBeTruthy()
    expect(screen.getByRole('button', { name: '+30초' })).toBeTruthy()
    expect(screen.getByRole('region', { name: '대화 기록' })).toBeTruthy()
    expect(screen.getByText('이 순간의 대화 기록이 없습니다.')).toBeTruthy()
    expect(screen.getAllByRole('separator')[0].getAttribute('aria-label')).toMatch(/일시 중지/)
    expect(document.querySelector('.timeline-when')?.textContent).toContain('2026년')
  })
  it('renders empty and failed loads cleanly and remains dismissible', async () => {
    vi.mocked(api.timeline).mockResolvedValueOnce({ frames: [], transcripts: [], items: [], shortcut })
    const close = vi.fn(), view = render(<TimelineOverlay shortcut={shortcut} open close={close}/>)
    expect(await screen.findByText('No screen captures yet')).toBeTruthy()
    expect((screen.getByRole('button', { name: '+30 s' }) as HTMLButtonElement).disabled).toBe(true)
    press('Escape'); expect(close).toHaveBeenCalledOnce(); view.unmount()
    vi.mocked(api.timeline).mockRejectedValueOnce(Error('Offline'))
    render(<TimelineOverlay shortcut={shortcut} open close={close}/>)
    expect((await screen.findByRole('alert')).textContent).toContain('Offline')
  })
})
