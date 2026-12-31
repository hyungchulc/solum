// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap, type ConversationTurn, type MemoryAdapterStatus, type OneDbRecord } from './api'
import { lineNow } from './answerSources'
import App from './App'
import { ChatAnswer } from './components/ChatAnswer'
import { TimelineConversation } from './components/TimelineConversation'
import { homeConversationFixture, homeTurnFixture, mockHome } from './homeTestFixture'
import { initializeI18n } from './i18n'

const at = '2026-12-22T10:00:00Z'
const record = (id: string, title: string, more: Partial<OneDbRecord> = {}): OneDbRecord => ({ id, title, type: 'note', body: 'Text of ' + title, status: 'inbox', priority: 'medium', tags: [], properties: {}, provenance: 'user_direct', attachments: [], createdAt: at, updatedAt: at, ...more })
const memory: MemoryAdapterStatus = { kind: 'memory-forest', instance: 'one', rootDir: '/fixture', fileCount: 1, pendingProposals: 0, currentRevision: 'r1' }
const meeting = record('m', 'Launch call', { type: 'event', startAt: at, properties: { kind: 'meeting' }, body: '## Transcript\n\n- [00:01] A: Hello\n- [12:30] B: January 20 then\n- [13:00] A: Fine\n' })
const fixture = (): Bootstrap => ({
  settings: { ...structuredClone(DEFAULT_SOLUM_SETTINGS), general: { ...DEFAULT_SOLUM_SETTINGS.general, onboardingCompleted: true } }, workspaceDir: '/workspace', workspaceKey: 'key', databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'Asia/Seoul',
  budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: at, resetsAt: at, warning: false, usedUp: false, models: [] },
  models: [{ id: 'claude', name: 'Claude', kind: 'cli', available: true, note: '' }, { id: 'auto', name: 'Auto', kind: 'builtin', available: true, note: '' }, { id: 'ollama/small', name: 'Small', kind: 'local', available: true, note: '' }],
  savedViews: [], captures: { total: 0, listed: 0 }, records: [record('a', 'Launch note'), meeting], dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest', memoryStatuses: [memory], memoryProposals: [],
  jobs: [], runs: [], overlaps: [], channels: [], agentServices: [], grokBotBridge: { command: '' }, grokBotMcpConfig: { mcpServers: { solum: { type: 'http', url: '' } } }, exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } }, audit: [],
  incognito: { chats: [], holds: { chats: 0, turns: 0, files: 0, unanswered: 0 }, mark: ':0' },
  repriseStatus: { enabled: false, capturing: false, stage: 'staged', platform: 'linux', platformSupported: true, nativeBackendAvailable: false, incognito: false, requiredPermissions: [], note: '', config: { enabled: false, captureScreen: true, captureAudio: false, intervalSeconds: 10 } },
})
const cited = { at, updatedAt: at, cited: true }
const turn = homeTurnFixture('When is the launch?', {
  reply: 'January [R1] [R2] [R3] [M1]', context: ['[R1] Launch note', '[M1] Launch (memory)\nThe launch is in January.'],
  recordContext: { sources: [{ ...cited, recordId: 'a', type: 'note', title: 'Launch note', line: 1 }, { ...cited, recordId: 'm', type: 'event', title: 'Launch call', line: 4, ms: 750_000 }, { ...cited, recordId: 'c1', type: 'capture', title: '#launch' }] },
  memoryContext: { revision: 'old', sources: [{ system: 'memory-forest', instance: 'one', path: '02-ltm/launch.md', line: 3, title: 'Launch' }] },
} as Partial<ConversationTurn>)
const page = { instance: 'one', path: '02-ltm/launch.md', title: 'Launch', layer: 'ltm' as const, content: '# Launch\n\nThe launch\n\n- The launch is in **January**.\n- The launch is in January.\n', seen: 'x', readOnly: false, listed: true, links: [], backlinks: [], backlinkCount: 0 }
const button = (name: string | RegExp) => screen.getByRole('button', { name })

beforeEach(() => {
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear(); act(() => initializeI18n().setPreference('en'))
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('No daemon in this test.') }))
  vi.spyOn(api, 'mcpServers').mockResolvedValue({ servers: [], grants: { chat: 'grant', meeting: 'm' } })
  vi.spyOn(api, 'recordsOf').mockResolvedValue({ records: [record('a', 'Launch note'), meeting, record('c1', '#launch', { type: 'capture' })] })
  vi.spyOn(api, 'memoryPage').mockResolvedValue(page)
  vi.spyOn(api, 'memoryPages').mockResolvedValue({ instance: 'one', readOnly: false, listed: true, dailyFolder: '05-daily', pages: [], dailyNotes: [] })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('the sources of an answer', () => {
  it('each open the exact note, second, capture and line', async () => {
    mockHome('key', { conversation: homeConversationFixture(), turns: [turn] })
    vi.spyOn(api, 'bootstrap').mockResolvedValue(fixture())
    const timeline = vi.spyOn(api, 'timeline').mockResolvedValue({ frames: ['c0', 'c1', 'c2'].map((id, index) => ({ id, at: Date.parse(at) + (index - 1) * 1000, app: 'Slack', title: 'Window ' + id, text: '', bookmarked: false })), older: false, newer: false })
    render(<App/>)
    fireEvent.click(await screen.findByRole('button', { name: '[R2]' }))
    expect(document.activeElement?.getAttribute('data-chat-citation')).toBe('[R2]')
    // The meeting, at what was said then. Nothing plays by itself.
    fireEvent.click(button('Open at 12:30'))
    const said = await screen.findByText('January 20 then')
    await waitFor(() => expect(said.closest('li')!.getAttribute('aria-current')).toBe('true'))
    expect(document.activeElement).toBe(said.closest('li'))
    fireEvent.click(button(/^Home/))
    // The page of the memory, at the line where that stands now.
    fireEvent.click(button('Open the page'))
    await waitFor(() => expect(document.activeElement?.textContent).toBe('The launch is in January.'))
    expect(document.activeElement!.previousElementSibling).toBeTruthy()
    expect(screen.getByText('Line 6: - The launch is in January.')).toBeTruthy()
    fireEvent.click(button(/^Home/))
    // The timeline, at that capture and not at the newest one.
    fireEvent.click(button('Show on the timeline'))
    await waitFor(() => expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toContain('Window c1'))
    expect(timeline).toHaveBeenLastCalledWith({ around: Date.parse(at) })
    fireEvent.click(document.querySelector('[data-timeline-close]')!)
    await waitFor(() => expect(screen.queryByRole('slider')).toBeNull())
    fireEvent.click(button('Open the record'))
    expect(await screen.findByDisplayValue('Launch note')).toBeTruthy()
  })

  it('of another memory are not looked for in this one', async () => {
    mockHome('key', { conversation: homeConversationFixture(), turns: [turn] })
    vi.spyOn(api, 'bootstrap').mockResolvedValue({ ...fixture(), memoryStatuses: [{ ...memory, instance: 'two' }] })
    vi.mocked(api.memoryPage).mockRejectedValue(Object.assign(new Error('Another memory.'), { status: 409 }))
    render(<App/>)
    fireEvent.click(await screen.findByRole('button', { name: '[M1]' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open the page' }))
    expect(await screen.findByText('This page is in another memory. Switch to that memory to open it.')).toBeTruthy()
  })

  it('are found again where they stand now, the nearest one of several', () => {
    expect(lineNow('a\nb\nsame\nc\nsame', 'same', 4)).toBe(3)
    expect(lineNow('a\r\nsame', 'same', 9)).toBe(2)
    expect(lineNow('가나'.normalize('NFD'), '가나', 1)).toBe(1)
    expect(lineNow('other', 'same', 1)).toBeUndefined()
  })
})

describe('where nothing was found', () => {
  const show = (tools: ConversationTurn['tools'], more: Partial<ConversationTurn> = {}) => render(<ChatAnswer answer={homeTurnFixture('Q', { reply: 'I do not know.', tools, ...more })} modelName={id => id}/>).container
  const step = (tool: string, looked: NonNullable<ConversationTurn['tools']>[number]['looked'], more = {}) => ({ server: 'One DB', tool, input: {}, outcome: 'answered' as const, text: '', looked, ...more })

  it('says apart what had nothing, what could not be searched, and what was kept back', () => {
    const page = show([step('search_everything', [{ place: 'records', found: 0 }, { place: 'captures', found: 0 }], { keptBack: 2 }), step('search_everything', [{ place: 'memory', found: null }])])
    expect(within(page).getByText('Looked here and found nothing that fits: Notes, tasks and events · Captures of the screen')).toBeTruthy()
    expect(within(page).getByText('Could not look here, so something may be there all the same: Memory')).toBeTruthy()
    expect(within(page).getByText('Kept back because of the apps and words that you exclude: 2. No model got them.')).toBeTruthy()
  })
  it('says that a memory was left out, which is no failure, and how to change that, or that it stopped while it was read', () => {
    const page = show([step('search_everything', [{ place: 'records', found: 1 }]), step('search_everything', [{ place: 'memory', found: null, why: 'not_allowed' }]), step('search_memory', [{ place: 'memory', found: null, why: 'not_allowed' }])])
    expect(within(page).getAllByText(/a plugin that you have not allowed there\. You can allow it in Settings → Memory/)).toHaveLength(1)
    expect(page.textContent).not.toMatch(/Looked here|Could not look/)
    expect(show([step('a', [{ place: 'memory', found: null, why: 'stays_here' }])]).textContent).toContain('this question stays on this computer')
    expect(show([step('a', [{ place: 'memory', found: 1 }]), step('b', [{ place: 'memory', found: null, why: 'read_on' }])]).textContent).toContain('stopped responding while a page was read')
  })
  it('says nothing of a place that was searched at the second try, or when there are sources', () => {
    const page = show([step('a', [{ place: 'memory', found: null }]), step('b', [{ place: 'memory', found: 1 }, { place: 'records', found: 0 }])], { recordContext: turn.recordContext })
    expect(page.textContent).not.toMatch(/Looked here|Could not look/)
  })
})

describe('the timeline and Quick Ask', () => {
  const models = fixture().models
  const mount = (extra: Partial<Parameters<typeof TimelineConversation>[0]> = {}) => render(<TimelineConversation workspaceKey="key" onExpandHome={extra.onExpandHome ?? vi.fn()} nativeOverlay={false} beforeClose={{ current: undefined }} modelChoices={models} modelDefault="claude" {...extra}/>)
  const send = async (text: string) => {
    const input = screen.getByRole('textbox', { name: 'Message Solum' }) as HTMLTextAreaElement
    await waitFor(() => expect(input.disabled).toBe(false))
    fireEvent.change(input, { target: { value: text } })
    fireEvent.click(button('Ask'))
  }
  const tool = { servers: [{ id: 's', name: 'Tickets', enabled: true, check: { ok: true }, tools: [{ name: 'find', mode: 'ask', readOnly: true }] }], grants: { chat: 'grant', meeting: 'm' } }

  it('ask with the same help as Home, and with none of it for a private turn or Auto tools', async () => {
    const daemon = mockHome('key')
    vi.mocked(api.mcpServers).mockResolvedValue(tool as never)
    mount()
    await screen.findByText(/^As on Home/)
    await send('One'); await waitFor(() => expect(daemon.ask).toHaveBeenCalledTimes(1))
    expect(daemon.ask).toHaveBeenLastCalledWith(expect.objectContaining({ web: 'claude', tools: 'claude', toolsGrant: 'grant' }))
    cleanup(); mount({ modelDefault: 'auto' })
    await send('Two'); await waitFor(() => expect(daemon.ask).toHaveBeenCalledTimes(2))
    expect(daemon.ask.mock.lastCall![0].tools).toBeUndefined()
    cleanup(); mount({ policyLocalOnly: true, modelDefault: 'ollama/small' })
    await send('Three'); await waitFor(() => expect(daemon.ask).toHaveBeenCalledTimes(3))
    expect(daemon.ask.mock.lastCall![0]).toMatchObject({ onDevice: true })
    expect(Object.keys(daemon.ask.mock.lastCall![0])).not.toEqual(expect.arrayContaining(['web']))
    expect(screen.queryByText(/^As on Home/)).toBeNull()
  })

  it('lead to Home for a source that their own window cannot show', async () => {
    const daemon = mockHome('key', { conversation: homeConversationFixture(), turns: [] }), expand = vi.fn()
    mount({ onExpandHome: expand })
    await send('When is the launch?')
    await screen.findByText('Answer')
    daemon.set({ turns: [...daemon.read().turns, turn] })
    fireEvent.click(await screen.findByRole('button', { name: '[R1]' }, { timeout: 4000 }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Show on Home' })[0]!)
    await waitFor(() => expect(expand).toHaveBeenCalledTimes(1))
  })
})

it('lead to the card of what a connected service gave, with a link only to Google, and say what was not asked', async () => {
  const from = (label: string, more: object) => ({ label, place: 'gmail' as const, title: 'Order', ...more })
  render(<ChatAnswer modelName={id => id} answer={{ ...turn, recordContext: undefined, memoryContext: undefined, context: [], reply: 'It costs 47 [C1], see [C2].', tools: [
    { server: 'Gmail', tool: 'search_connected', input: { query: 'order' }, outcome: 'answered', text: 'Found: [C1], [C2].', looked: [{ place: 'gmail', found: 2 }], sources: [from('[C1]', { link: 'https://mail.google.com/mail/#all/t1', at, account: 'o***@example.test', cited: true }), from('[C2]', { place: 'apple_mail', title: 'Offer', link: 'https://evil.example/' })] },
    { server: 'Google Calendar', tool: 'search_connected', input: {}, outcome: 'unused', text: '', looked: [{ place: 'google_calendar', found: null }] },
    { server: 'Google Drive', tool: 'search_connected', input: {}, outcome: 'unused', text: '', looked: [{ place: 'google_drive', found: null, why: 'signed_out' }] },
  ] }}/>)
  screen.getByText('Could not look here, so something may be there all the same: Google Calendar')
  screen.getByText(/Google does not let Solum in any more/)
  fireEvent.click(button('[C1]'))
  const card = document.activeElement as HTMLElement
  expect([card.dataset.chatCitation, card.textContent]).toEqual(['[C1]', expect.stringMatching(/Order.*Mail in Gmail · o\*\*\*@example\.test · .*Cited by the model/)])
  expect(within(card).getByRole('link', { name: 'Open at Google' }).getAttribute('href')).toBe('https://mail.google.com/mail/#all/t1')
  fireEvent.click(button('[C2]'))
  expect(within(document.activeElement as HTMLElement).queryByRole('link')).toBeNull()
})

it('name the plugin that gave something, with a link that says where it leads, and tell apart which one was not reached', () => {
  const at = '2026-12-20T09:00:00.000Z', step = { server: 'Plugin: Library', tool: 'search_connected', input: {}, text: '' } as const
  render(<ChatAnswer modelName={id => id} answer={{ ...turn, recordContext: undefined, memoryContext: undefined, context: [], reply: 'It says so [C1].', tools: [
    { ...step, outcome: 'answered', looked: [{ place: 'plugin', name: 'Library', found: 2 }], sources: [{ label: '[C1]', place: 'plugin', plugin: 'Library', title: 'Dune', at, link: 'https://api.example.org/7', cited: true }, { label: '[C2]', place: 'plugin', plugin: 'Library', title: 'Emma', link: 'javascript:alert(1)' }] },
    { ...step, outcome: 'unused', looked: [{ place: 'plugin', name: 'Shop', found: null }] },
  ] }}/>)
  const row = (label: string) => document.querySelector(`[data-chat-citation="${label}"]`)!
  expect(row('[C1]').textContent).toContain('Plugin: Library'); expect(row('[C1]').querySelector('a')!.textContent).toBe('api.example.org'); expect(row('[C1]').querySelector('a')!.href).toBe('https://api.example.org/7')
  expect(row('[C2]').querySelector('a')).toBeNull()
  expect(document.body.textContent).toContain('Could not look here, so something may be there all the same: Plugin: Shop')
})
