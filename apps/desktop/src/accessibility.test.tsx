// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import axe from 'axe-core'
import { api, type Bootstrap, type OneDbRecord, type SkillPreview, type SkillsState, type UsageReport } from './api'
import App from './App'
import { mockHome } from './homeTestFixture'
import { EmptyState } from './components/ui'
import { DEFAULT_SOLUM_SETTINGS, mergeSettings } from '../../../packages/core/src/settings/settings'
import { initializeTheme } from './theme'
import { initializeI18n } from './i18n'

const record: OneDbRecord = { id: 'task-1', type: 'task', title: 'Plan the launch', body: 'Review the checklist', status: 'todo', priority: 'medium', tags: ['launch'], properties: {}, provenance: 'user_direct', attachments: [], createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z' }
const report: UsageReport = {
  days: 30,
  budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false, models: [] },
  limits: [],
  totals: [{ model: 'claude', calls: 2, failures: 0, inputTokens: 1000, cachedInputTokens: 0, outputTokens: 500, estimatedCalls: 0, unknownCalls: 0, callsWithoutCost: 0, costUsd: 1 }],
  daily: [{ date: '2026-12-28', model: 'claude', calls: 2, failures: 0, inputTokens: 1000, cachedInputTokens: 0, outputTokens: 500, estimatedCalls: 0, unknownCalls: 0, callsWithoutCost: 0, costUsd: 1 }],
  calls: [{ id: '1', at: '2026-12-28T12:00:00Z', model: 'claude', task: 'chat', reason: 'First available in your list for chat.', status: 'ok', inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, usageSource: 'measured', durationMs: 5 }],
}
const fixture = (): Bootstrap => ({
  settings: { ...structuredClone(DEFAULT_SOLUM_SETTINGS), general: { ...DEFAULT_SOLUM_SETTINGS.general, onboardingCompleted: true } },
  budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false, models: [] },
  databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC',
  workspaceDir: '/tmp/solum-test', workspaceKey: 'key',
  models: [
    { id: 'solum-local', name: 'Solum Local', kind: 'builtin', available: true, note: 'Local model' },
    { id: 'claude', name: 'Claude', kind: 'cli', command: 'claude', available: true, note: '' },
    { id: 'ollama/small', name: 'Small (Ollama)', kind: 'local', command: 'ollama', available: true, note: '' },
    { id: 'quota', name: 'Quota', kind: 'builtin', available: true, note: '' },
    { id: 'auto', name: 'Solum chooses', kind: 'builtin', available: true, note: '' },
  ],
  savedViews: [], captures: { total: 0, listed: 0 }, records: [{ ...record }], dashboards: [], evaluatedDashboards: [], activeMemorySystem: 'memory-forest',
  memoryStatuses: [
    { kind: 'memory-forest', rootDir: '/memory/forest', fileCount: 12, pendingProposals: 0, currentRevision: 'revision-1' },
    { kind: 'llm-wiki', rootDir: '/memory/wiki', fileCount: 3, pendingProposals: 0, currentRevision: 'revision-2' },
  ], memoryProposals: [],
  jobs: [{ id: 'brief', name: 'Daily brief', type: 'brief', schedule: '0 9 * * *', owner: 'solum_daemon', enabled: true, description: 'Start the day' }], runs: [], overlaps: [], channels: [],
  agentServices: [{ id: 'grok-bot', name: 'Grok Bot', kind: 'mcp-client', connected: false, enabled: true, provenanceRequired: true, description: 'External assistant', configHint: 'Connect MCP' }],
  grokBotBridge: { command: 'ssh …' }, grokBotMcpConfig: { mcpServers: { solum: { type: 'http', url: 'http://127.0.0.1:47821/mcp' } } },
  exclusionRules: { excludeApps: ['Diary'], excludeNotifications: { apps: [], keywords: [] } },
  incognito: { chats: [], holds: { chats: 0, turns: 0, files: 0, unanswered: 0 }, mark: ':0' },
  capture: { supported: false, state: 'off', permission: 'unknown' }, audit: [],
})

beforeAll(() => {
  // axe cannot read colors in jsdom (no layout). Contrast is checked against the theme tokens in app.test.ts.
  HTMLCanvasElement.prototype.getContext = (() => null) as never
})
beforeEach(() => {
  mockHome(fixture().workspaceKey)
  vi.spyOn(api, 'bootstrap').mockResolvedValue(fixture())
  vi.spyOn(api, 'updateSettings').mockImplementation(async patch => ({ settings: mergeSettings(structuredClone(DEFAULT_SOLUM_SETTINGS), patch) }))
  vi.spyOn(api, 'usage').mockResolvedValue(report)
  vi.spyOn(api, 'searches').mockResolvedValue({ searches: [] })
  vi.spyOn(api, 'rules').mockResolvedValue({ rules: [] })
  vi.spyOn(api, 'ruleVersions').mockResolvedValue({ versions: [] })
  vi.spyOn(api, 'recording').mockResolvedValue({ recording: null })
  vi.spyOn(api, 'meetingWatch').mockResolvedValue({ supported: true, notice: true, own: ['zoom'], others: true, permission: 'missing' })
  vi.spyOn(api, 'meetingPermission').mockResolvedValue({ supported: true, notice: true, own: ['zoom'], others: true, permission: 'missing' })
  vi.spyOn(api, 'sync').mockResolvedValue({ sync: { on: false, dir: '', name: '', suggestedName: 'laptop', running: false, toSend: 0, waiting: [], excluded: 0, others: 0, devices: [], conflicts: [], conflictCount: 0, filesThere: false, kinds: [], held: { excluded: 0, secret: 0 }, files: 0, bytes: 0 } })
  vi.spyOn(api, 'extensions').mockResolvedValue({ state: {
    clis: [{ id: 'codex', name: 'Codex', file: '/home/me/.codex/config.toml', here: true }], choices: { sync: true, out: [] },
    items: [{ id: 'docs', kind: 'mcp', name: 'docs', title: 'Docs', source: { type: 'registry', ref: 'a/docs', version: '1.0.0' }, url: 'https://docs.example/mcp', settings: {}, secrets: [], addedAt: '2026-12-01T00:00:00Z', leaving: false, places: [{ target: 'solum', state: 'absent' }, { target: 'codex', state: 'gone', file: '/home/me/.codex/config.toml' }] }],
    found: [{ cli: 'codex', name: 'mine', url: 'https://mine.example/mcp', settings: {}, secrets: [], more: [] }],
  } })
  vi.spyOn(api, 'devices').mockResolvedValue({
    door: { enabled: true, open: true, port: 47824, address: 'https://mac.tail1.ts.net:9443', refused: 0, questions: 50, awake: false, asked: 0, keepsAwake: false,
      home: { open: false, at: [], networks: [{ id: 'n', subnet: '192.168.1.0/24', router: '192.168.1.1', address: '192.168.1.23', sure: false, yes: false }] } },
    waiting: [{ id: 'w', name: 'Phone', may: ['note', 'today'], check: '012345', until: '2026-12-01T00:05:00Z' }], wishes: [{ id: 'q', device: 'd', name: 'Tablet', may: ['today'], more: ['done'], until: '2026-12-01T00:05:00Z' }], devices: [{ id: 'd', name: 'Tablet', may: ['today', 'records'], mayNot: ['done'], reads: { kinds: ['note'], tags: ['home'] }, since: { today: '2026-12-01T00:00:00Z' }, pairedAt: '2026-12-01T00:00:00Z' }],
  })
  vi.spyOn(api, 'inbox').mockResolvedValue({
    door: { enabled: true, open: true, agentsOff: false, port: 47823, url: 'https://mac.tail1.ts.net', refused: 1 },
    agents: [{ id: 'p', kind: 'pickle', name: 'Pickle', createdAt: '2026-12-01T00:00:00Z', token: 'active', tokenMadeAt: '2026-12-01T00:00:00Z', waiting: 1, claimed: 0,
      tasks: [{ number: 1, id: 't1', text: 'Find a florist', createdAt: '2026-12-01T00:00:00Z', state: 'waiting', claims: 0, notes: [], noteCount: 0, late: [] }] }],
  })
  vi.spyOn(api, 'localAgents').mockResolvedValue({ supported: true, programs: [
    { cli: 'claude', name: 'Claude Code', here: true, file: '/home/me/.claude.json', entry: 'ok', agent: { id: 'l', name: 'Claude Code', cli: 'claude', createdAt: '2026-12-31T00:00:00Z' } }, { cli: 'codex', name: 'Codex', here: true, file: '/home/me/.codex/config.toml', entry: 'none' },
  ], others: [{ id: 'o', name: 'My script', createdAt: '2026-12-31T00:00:00Z', command: '/home/me/.solum/agents/solum-mcp o', config: '{}' }] })
  vi.spyOn(api, 'calendars').mockResolvedValue({ accounts: [] })
  vi.spyOn(api, 'appleLocation').mockResolvedValue({ status: { supported: true, on: true, exact: false } })
  vi.spyOn(api, 'installState').mockResolvedValue({ install: null })
  vi.spyOn(api, 'aiAccounts').mockResolvedValue({ oneLogin: [{ program: 'agy', product: 'Antigravity CLI', why: { key: '{product} keeps one login for the whole computer and describes no way to add a second one, so Solum uses that one.', params: { product: 'Antigravity CLI' } } }], programs: [{ program: 'claude', product: 'Claude Code', installed: true, asked: true, answers: 'claude@login', accounts: [{ id: 'claude@1a2b3c4d', program: 'claude', name: 'Work', createdAt: '' }] }] })
  vi.spyOn(api, 'appleContacts').mockResolvedValue({ status: { supported: true, state: 'allowed', at: '2026-12-30T10:00:00Z', on: true, running: false } })
  vi.spyOn(api, 'appleMail').mockResolvedValue({ status: { supported: true, state: 'allowed', at: '2026-12-30T10:00:00Z', on: true, chosen: [{ id: 'm', name: 'INBOX', account: 'iCloud', within: [] }], running: false } })
  vi.spyOn(api, 'appleNotes').mockResolvedValue({ status: { supported: true, state: 'allowed', at: '2026-12-30T10:00:00Z', chosen: [{ id: 'f', name: 'Work', account: 'iCloud', within: [] }], running: false } })
  vi.spyOn(api, 'appPlugins').mockResolvedValue({ plugins: [], safeMode: false })
  vi.spyOn(api, 'mcpServers').mockResolvedValue({ servers: [], grants: { chat: 'c', meeting: 'm' } })
  vi.spyOn(api, 'agentAsks').mockResolvedValue({ asks: [{ id: 'a', digest: 'd', at: '2026-12-29T10:00:00Z', until: '2026-12-29T11:00:00Z', way: 'mcp_stdio', agent: 'codex', change: { kind: 'record', record: { type: 'note', title: 'Ferns', body: 'Water them' } } }], unclear: [{ id: 'u', at: '2026-12-29T10:00:00Z', way: 'mcp_http', job: { id: 'brief', type: 'brief', name: 'Daily Workspace Brief' } }] })
  vi.spyOn(api, 'forestGrants').mockResolvedValue({
    grants: [{ agentId: 'codex', agentName: 'codex', enabled: true, scope: { kind: 'folders', folders: ['02-ltm'] }, mode: 'read-only', createdAt: '2026-12-29T10:00:00Z', updatedAt: '2026-12-29T10:00:00Z' }],
    prompts: [{ agentId: 'claude-code', agentName: 'claude-code', state: 'asked', askedAt: '2026-12-29T10:00:00Z' }],
  })
  vi.spyOn(api, 'permissions').mockResolvedValue({ recordedSince: '2026-12-01T00:00:00Z', permissions: [
    { id: 'mcp:m', revision: 'r-mcp:m', kind: 'mcp-server', name: 'Mail', level: 'on', server: 'm', place: 'npx mail', toolsOff: 1, tracked: true },
    { id: 'mcp:m:send', revision: 'r-mcp:m:send', kind: 'mcp-tool', name: 'Mail: send', tool: 'send', server: 'm', digest: 'd', level: 'free', readOnly: false, tracked: true },
    { id: 'rule:1', revision: 'r-rule:1', kind: 'rule', name: 'Tidy', subject: 'skill', capability: 'read_files', place: '/notes', level: 'deny', since: '2026-12-02T00:00:00Z', tracked: false },
  ] })
  vi.spyOn(api, 'memoryPages').mockImplementation(async instance => ({ instance, readOnly: false, listed: true, pages: [], dailyNotes: [], dailyFolder: '05-daily' }))
  vi.spyOn(api, 'repriseImport').mockResolvedValue(null)
  vi.spyOn(api, 'repriseFrames').mockResolvedValue({ left: false, here: false })
  vi.spyOn(api, 'historyRuns').mockResolvedValue([])
  vi.spyOn(api, 'timeline').mockResolvedValue({ frames: [], older: false, newer: false })
  vi.spyOn(api, 'timelineLines').mockResolvedValue({ lines: [], older: false, newer: false } as never)
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false, media: '' })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  localStorage.clear(); window.history.replaceState({}, '', '/')
  act(() => { initializeTheme().setMode('system'); initializeTheme().setAccent('blue'); initializeI18n().setPreference('en') })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

/** Runs the WCAG 2.2 A/AA rules of axe on the screen that is open now. */
async function expectNoViolations(where: string, context: Element = document.body) {
  const results = await axe.run(context, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, rules: { 'color-contrast': { enabled: false } } })
  const found = results.violations.map(violation => `${violation.id}: ${violation.nodes.map(node => node.target.join(' ')).join(', ')}`)
  expect(found, `${where}\n${found.join('\n')}`).toEqual([])
}

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })

// Each aggregate test runs ten sequential axe scans; allow loaded CI runners
// time for all scans without weakening assertions or the default test timeout.
const AGGREGATE_AXE_TIMEOUT_MS = 15_000

describe('automated accessibility check', () => {
  it('finds no violations in the main views', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    await settle()
    await expectNoViolations('Home')
    for (const page of ['One DB', 'Memory', 'Meetings', 'Scheduler', 'Rules', 'Connections', 'Usage', 'Security']) {
      fireEvent.click(page === 'Usage' ? screen.getByRole('button', { name: /Open usage dashboard/ }) : within(screen.getByRole('navigation')).getByRole('button', { name: page }))
      await screen.findByRole('heading', { name: page })
      await settle()
      await expectNoViolations(page)
    }
  }, AGGREGATE_AXE_TIMEOUT_MS)

  it('finds no violations in the views of One DB', async () => {
    const plugin: OneDbRecord = { ...record, id: 'task-2', title: 'Water the plants', status: 'inbox', provenance: 'tool_output', properties: { plugin: 'garden' } }
    vi.spyOn(api, 'bootstrap').mockResolvedValue({ ...fixture(), records: [{ ...record, dueAt: '2026-12-30' }, plugin] })
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'One DB' }))
    for (const mode of ['Board', 'Gallery', 'Calendar', 'Dashboard', 'Table']) {
      fireEvent.click(await screen.findByRole('radio', { name: mode }))
      await settle()
      await expectNoViolations(`One DB > ${mode}`)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Made by' }), { target: { value: 'plugin' } })
    expect(screen.getByRole('cell', { name: 'App plugin · garden' })).toBeTruthy()
    await expectNoViolations('One DB > Made by')
  }, AGGREGATE_AXE_TIMEOUT_MS)

  it('finds no violations in the Settings tabs and the Help window', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    fireEvent.keyDown(window, { key: ',', ctrlKey: true })
    const dialog = await screen.findByRole('dialog', { name: 'Settings' })
    for (const name of ['General', 'Appearance', 'Models', 'Memory', 'Connections', 'Scheduler', 'Privacy & Security', 'Usage', 'Advanced']) {
      fireEvent.click(screen.getByRole('tab', { name }))
      await settle()
      await expectNoViolations(`Settings > ${name}`, dialog)
    }
    fireEvent.click(within(dialog).getByRole('button', { name: 'Help: Advanced' }))
    const help = await screen.findByRole('dialog', { name: 'Solum Help' })
    await settle()
    await expectNoViolations('Help', help)
  }, AGGREGATE_AXE_TIMEOUT_MS)

  it('finds no violations in the quick note and timeline dialogs', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    fireEvent.click(screen.getByRole('button', { name: 'Quick note' }))
    await expectNoViolations('Quick note', await screen.findByRole('dialog', { name: 'Quick note' }))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
    const timeline = await screen.findByRole('dialog', { name: 'Timeline' })
    await settle()
    await expectNoViolations('Timeline', timeline)
  })
  it('finds no violations in the views of One DB, the record form and the command palette', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'One DB' }))
    const views = await screen.findByRole('radiogroup', { name: 'Database view' })
    for (const name of ['Board', 'Gallery', 'Calendar', 'Dashboard', 'Table']) {
      fireEvent.click(within(views).getByRole('radio', { name }))
      await settle()
      await expectNoViolations(`One DB > ${name}`)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Plan the launch' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Edit notes' }))
    const notes = await screen.findByRole('textbox', { name: 'Notes' }) as HTMLTextAreaElement
    await expectNoViolations('Record form')
    fireEvent.change(notes, { target: { value: '/' } })
    notes.setSelectionRange(1, 1)
    fireEvent.select(notes)
    await screen.findByRole('listbox', { name: 'Blocks' })
    await expectNoViolations('Record form > Blocks')
    fireEvent.click(screen.getByRole('option', { name: 'Link to a record' }))
    fireEvent.change(notes, { target: { value: '/qqzzxx' } })
    notes.setSelectionRange(7, 7)
    fireEvent.select(notes)
    await screen.findByText('No matching records')
    await expectNoViolations('Record form > no record to link')
    cleanup()
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    fireEvent.click(screen.getByRole('button', { name: /Open command palette/ }))
    const search = await screen.findByRole('combobox', { name: 'Command palette' })
    await expectNoViolations('Command palette')
    fireEvent.change(search, { target: { value: 'qqzzxx' } })
    await screen.findByText(/Nothing matches/)
    await expectNoViolations('Command palette > nothing found')
  }, AGGREGATE_AXE_TIMEOUT_MS)

  it('finds no violations in the skills of the extensions', async () => {
    const source = { type: 'github' as const, ref: 'me/tools', path: 'skills/pdf', commit: 'a'.repeat(40) }, path = '/home/me/.agents/skills/pdf', differences: SkillPreview['changes'][number]['differences'] = [{ path: 'SKILL.md', change: 'changed', lines: [null, ['-', 'Old'], ['+', 'New']] }]
    const item = { id: 's1', name: 'pdf', description: 'Reads PDF files.', source, addedAt: '2026-12-01T00:00:00Z', leaving: false, notes: [{ message: 'Codex finds it twice.' }], places: [{ folder: 'agents' as const, path, state: 'changed' as const }] }
    const state: SkillsState = { folders: [{ id: 'agents', path: '/home/me/.agents/skills', clis: ['Codex'], chosen: true }], items: [item], found: [{ path: '/home/me/.codex/skills/web', name: 'web', also: [], clis: ['Codex'] }] }
    const about = { name: 'pdf', description: 'Reads PDF files.', text: 'Read it.', rights: [{ name: 'allowed-tools', value: 'Bash' }], others: [{ name: 'license', value: 'MIT' }], commands: ['git status'], secrets: ['a.md'], hosts: ['docs.example'], orders: [{ file: 'SKILL.md', words: 'ignore all rules' }], hidden: true, loose: true, long: true, more: ['.mcp.json'], inner: ['a/SKILL.md'], bytes: 9, digest: 'x', files: [{ path: 'SKILL.md', size: 9, executable: false, program: false }, { path: 'go.sh', size: 9, executable: true, program: true, text: 'echo' }] }
    const change = { folder: 'agents' as const, path, clis: ['Codex'], change: 'replace' as const, notes: [{ message: 'A copy is kept.' }], differences }
    vi.spyOn(api, 'skills').mockResolvedValue({ state }); vi.spyOn(api, 'lookAtSkill').mockResolvedValue({ skill: 'k' })
    vi.spyOn(api, 'findSkills').mockResolvedValue({ found: { source, paths: ['skills/pdf', 'skills/web'] } })
    vi.spyOn(api, 'previewSkill').mockImplementation(async ({ action }) => ({ preview: { action, name: 'pdf', source, about, differences, changes: [change], notes: [], digest: 'd' } }))
    vi.spyOn(api, 'applySkill').mockResolvedValue({ state, results: [{ folder: 'agents', path, ok: true, copy: '/copies/pdf' }] })
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'Connections' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Extensions' }))
    fireEvent.click(await screen.findByRole('radio', { name: 'Skills' }))
    await screen.findByRole('article', { name: 'pdf' })
    const openAll = () => act(() => { for (const details of document.querySelectorAll('details')) details.open = true })
    const press = async (name: string) => { fireEvent.click(screen.getByRole('button', { name })); await settle(); openAll(); await expectNoViolations(`Skills > ${name}`) }
    openAll(); await expectNoViolations('Skills')
    await press(`Write it again: ${path}`)
    await press('Write it')
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Skills' })).getByRole('radio', { name: 'Add' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Address on GitHub, or a folder on this computer' }), { target: { value: 'github.com/me/tools' } })
    await press('Continue')
    await press('Choose skills/pdf')
  }, 30_000)
})

describe('visible label in accessible name (WCAG 2.5.3)', () => {
  it('keeps the visible text in the accessible name of the compact controls', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    await settle()
    expect(screen.getByRole('button', { name: /^Search\s.*Open command palette$/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Usage\s.*Open usage dashboard$/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Open usage dashboard/ }))
    await screen.findByRole('heading', { name: 'Usage' })
    await settle()
    expect(screen.getByRole('button', { name: 'Model settings' })).toBeTruthy()
  })
})

describe('keyboard and landmarks', () => {
  it('puts a skip link first and moves the focus to the main content', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Home' })
    const skip = screen.getByRole('link', { name: 'Skip to main content' })
    const main = screen.getByRole('main', { name: 'Home' })
    expect(skip.getAttribute('href')).toBe('#main-content')
    expect(main.id).toBe('main-content')
    expect(main.tabIndex).toBe(-1)
    // Before the navigation in DOM order: the first Tab of the window reaches it.
    expect(skip.compareDocumentPosition(screen.getByRole('navigation')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.querySelector('.workspace-window')?.firstElementChild).toBe(skip)
    skip.focus()
    fireEvent.click(skip)
    expect(document.activeElement).toBe(main)
  })

  it('keeps focus off the page heading on the first load, and moves it to the new heading when another view is chosen', async () => {
    render(<App />)
    const home = await screen.findByRole('heading', { name: 'Home', level: 1 })
    await settle()
    expect(document.activeElement).not.toBe(home)
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'One DB' }))
    const search = await screen.findByRole('heading', { name: 'One DB', level: 1 })
    await settle()
    expect(document.activeElement).toBe(search)
    expect(search.tabIndex).toBe(-1)
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'Memory' }))
    await settle()
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Memory', level: 1 }))
  })

  it('keeps a control that was focused on purpose after choosing a view', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: 'Home', level: 1 })
    await settle()
    const palette = screen.getByRole('button', { name: /Open command palette/ })
    fireEvent.click(within(screen.getByRole('navigation')).getByRole('button', { name: 'One DB' }))
    palette.focus()
    await settle()
    expect(screen.getByRole('heading', { name: 'One DB', level: 1 })).toBeTruthy()
    expect(document.activeElement).toBe(palette)
  })

  it('lets an empty state keep the page heading order', () => {
    const { container } = render(<EmptyState level={2} title="No meetings yet" description="Record one." />)
    expect(within(container).getByRole('heading', { level: 2, name: 'No meetings yet' })).toBeTruthy()
    const plain = render(<EmptyState title="A place for everything" description="Add one." />)
    expect(within(plain.container).getByRole('heading', { level: 3, name: 'A place for everything' })).toBeTruthy()
  })
})
