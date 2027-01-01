// @vitest-environment jsdom
import { setupTo } from './setupTestFlow'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computerAbilities } from '../../../packages/core/src/onboarding/computer'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { PROGRAM_NAMES } from '../../../packages/core/src/models/programNames'
import { API_VENDOR_IDS } from '../../../packages/core/src/models/apiVendors'
import { APPLE_MODEL } from '../../../packages/core/src/models/modelsHere'
import { api, type Bootstrap, type OnboardingConnections } from './api'
import { OnboardingModal } from './components/OnboardingModal'
import { SettingsModal } from './components/SettingsModal'
import { HomeModelControls } from './components/HomeModelControls'
import { brand, brandOfModel, PROGRAM_BRANDS } from './components/ProgramBrand'
import { initializeI18n, LOCALES, SUPPORTED_LOCALES } from './i18n'

type ProgramKey = 'claude' | 'codex' | 'agy' | 'grok' | 'cursor-agent' | 'opencode'
type State = 'ready' | 'signed-out' | 'installed'
const PROGRAMS: readonly { key: ProgramKey; id: string; name: string; display: string }[] = [
  { key: 'claude', id: 'claude', name: 'Claude', display: 'Claude Code' },
  { key: 'codex', id: 'codex', name: 'Codex', display: 'Codex' },
  { key: 'agy', id: 'agy', name: 'Gemini', display: 'Antigravity CLI' },
  { key: 'grok', id: 'grok', name: 'Grok', display: 'Grok CLI' },
  { key: 'cursor-agent', id: 'cursor-agent', name: 'Grok Build', display: 'Grok Build' },
  { key: 'opencode', id: 'opencode', name: 'OpenCode', display: 'OpenCode' },
]

function fixture(state: Partial<Record<ProgramKey, State>> = {}) {
  const models: Bootstrap['models'] = [
    { id: 'solum-local', name: 'Solum Local', kind: 'builtin', available: true, note: 'Offline workspace tools; no language model.' },
    { id: 'auto', name: 'Auto', kind: 'builtin', available: true, note: 'Picks for each message and says why. It may ask Claude Code, Codex.' },
    { id: 'quota', name: 'Quota', kind: 'builtin', available: true, note: 'Picks by what is left of your subscriptions and when that expires, and says why. It may ask Claude Code, Codex.' },
    { id: 'auto_quota', name: 'Auto + Quota', kind: 'builtin', available: true, note: 'Auto picks how strong a model answers, and Quota picks whose. It may ask Claude Code, Codex.' },
  ]
  const clis: OnboardingConnections['clis'] = []
  for (const program of PROGRAMS) {
    const status = state[program.key]
    const installed = !!status
    if (program.key === 'opencode') {
      if (installed) {
        models.push({ id: 'opencode/model-one', name: 'Model One (OpenCode)', kind: 'cli', command: 'opencode', available: true, note: '' })
        clis.push({ id: 'opencode/model-one', name: 'Model One (OpenCode)', command: 'opencode', installed: true, runnable: true, signedIn: status === 'ready' ? true : status === 'signed-out' ? false : null, note: '' })
      } else {
        models.push({ id: 'opencode', name: 'OpenCode', kind: 'cli', command: 'opencode', available: false, note: 'Command unavailable on PATH.' })
        clis.push({ id: 'opencode', name: 'OpenCode', command: 'opencode', installed: false, runnable: false, signedIn: null, note: 'Command unavailable on PATH.' })
      }
      continue
    }
    const runnable = installed
    const available = installed && runnable
    const shownName = program.key === 'cursor-agent' ? installed ? 'Grok Build' : 'Cursor' : program.name
    models.push({ id: program.id, name: shownName, kind: 'cli', command: program.id, installed, available, note: installed ? `Runs through the ${program.id} command.` : 'Command unavailable on PATH.' })
    clis.push({
      id: program.id, name: shownName, command: program.id, installed, runnable,
      signedIn: status === 'ready' ? true : status === 'signed-out' || status === 'installed' ? false : null,
      note: installed ? `Runs through the ${program.id} command.` : 'Command unavailable on PATH.',
    })
  }
  const settings = structuredClone(DEFAULT_SOLUM_SETTINGS)
  settings.general.onboardingCompleted = false
  const data = {
    settings, workspaceDir: '/w', workspaceKey: 'key', models,
    memoryStatuses: [{ kind: 'memory-forest', rootDir: '/memory', fileCount: 0, pendingProposals: 0, currentRevision: '1', instance: 'existing', connected: true }], memoryProposals: [], activeMemorySystem: 'memory-forest',
    exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } },
    budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, since: '2026-12-01T00:00:00Z', resetsAt: '2027-01-01T00:00:00Z', warning: false, usedUp: false, models: [] },
    databaseRights: 'private', nextRuns: {}, schedulerTimeZone: 'UTC', savedViews: [], captures: { total: 0, listed: 0 }, records: [], dashboards: [], evaluatedDashboards: [],
  } as unknown as Bootstrap
  const connections: OnboardingConnections = {
    clis, ollama: { installed: false, running: false, modelCount: 0, note: 'Command unavailable on PATH.' }, agents: [], inboxOpen: false, signInChecked: true,
  }
  return { data, connections }
}

function open(state: Partial<Record<ProgramKey, State>>, extra: Bootstrap['models'] = []) {
  const { data, connections } = fixture(state)
  data.models.push(...extra)
  vi.spyOn(api, 'onboarding').mockResolvedValue({ connections })
  vi.spyOn(api, 'onboardingSignIn').mockResolvedValue({ connections })
  vi.spyOn(api, 'installState').mockResolvedValue({ install: null })
  const verified = structuredClone(data); verified.settings.general.onboardingCompleted = true
  vi.spyOn(api, 'bootstrap').mockResolvedValue(verified)
  const updateSettings = vi.spyOn(api, 'updateSettings').mockResolvedValue({ settings: verified.settings })
  const complete = vi.fn(), close = vi.fn()
  render(<OnboardingModal data={data} refresh={vi.fn()} defaultModel="solum-local" firstRun close={close} complete={complete} />)
  setupTo('models')
  return { data, verified, updateSettings, complete, close, connections }
}

const region = (name: string) => screen.getByRole('region', { name })
const radioOf = (label: Element | null) => label!.querySelector('input') as HTMLInputElement
/** The tiles that are shown at once, outside the “More” disclosure. */
const shownTiles = (scope: HTMLElement) => [...scope.querySelectorAll('label.setup-provider')].filter(label => !label.closest('details')).map(radioOf)
/** The tiles under “More”: the programs that are not installed. */
const moreTiles = (scope: HTMLElement) => [...scope.querySelectorAll('details label.setup-provider')].map(radioOf)
const labelText = (radio: HTMLInputElement) => radio.closest('label')!.querySelector('strong')!.textContent
const assetPath = (url: string) => resolve(process.cwd(), 'src', url.replace(/^.*?\/src\//, ''))
/** The logo files that are kept in the app, by their maker's file name. */
const logoFiles = () => {
  const root = resolve(process.cwd(), 'src/assets/program-logos')
  return Object.fromEntries((readdirSync(root, { recursive: true }) as string[]).filter(name => name.endsWith('.svg')).map(name => [name.split(/[\\/]/).pop()!, resolve(root, name)]))
}
const finish = async () => {
  setupTo('memory')
  const done = screen.getByRole('button', { name: 'Finish setup' }) as HTMLButtonElement
  // It settles for a moment after the last page appears, so that a second press on Next cannot finish Setup (#935).
  await waitFor(() => expect(done.disabled).toBe(false))
  fireEvent.click(done)
}

beforeEach(() => {
  act(() => initializeI18n().setPreference('en'))
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('program catalogue (issue 946)', () => {
  it('has a maker logo or a written reason for every known program, and every reason and file is recorded in docs', () => {
    const doc = readFileSync(resolve(process.cwd(), '../../docs/program-logos.md'), 'utf8')
    const known = [...Object.keys(PROGRAM_NAMES).filter(id => id !== 'cursor' && id !== 'opencode'), 'cursor-agent', 'opencode', 'ollama', APPLE_MODEL, 'solum-local', ...API_VENDOR_IDS]
    for (const id of known) {
      const brandId = brandOfModel(id)
      expect(brandId, id).toBeTruthy()
      const entry = brand(brandId!)
      expect(entry.name.trim(), id).not.toBe('')
      // Solum Local is Solum's own mark, not a maker's logo.
      if (id === 'solum-local') continue
      if (entry.logo) {
        expect(doc, id).toContain(entry.logo.lightFile)
        expect(doc, id).toContain(entry.logo.darkFile)
        expect(entry.logo.lightFile, id).not.toBe(entry.logo.darkFile)
        for (const [url, file] of [[entry.logo.light, entry.logo.lightFile], [entry.logo.dark, entry.logo.darkFile]] as const) {
          // Vite inlines small SVG files as a data URL, which the Content Security Policy allows (img-src 'self' data:).
          expect(url.startsWith('data:image/svg+xml') || existsSync(assetPath(url)), url).toBe(true)
          const kept = logoFiles()[file]
          expect(kept, file).toBeTruthy()
          const svg = readFileSync(kept!, 'utf8')
          expect(svg).toMatch(/^(?:<\?xml[^>]*>\s*)?<svg/)
          expect(svg).not.toMatch(/<script|javascript:|onload=|href="http|xlink:href/i)
          if (url.startsWith('data:')) expect(decodeURIComponent(url.replace(/^data:[^,]*,/, ''))).toMatch(/^(?:<\?xml[^>]*>\s*)?<svg/)
        }
      } else {
        expect(entry.whyNoLogo, id).toBeTruthy()
        expect(doc, id).toContain(entry.whyNoLogo!)
      }
    }
    // A cursor-agent that says it is Grok Build is Grok Build, with the xAI mark; one that says Cursor has its own name.
    expect(brandOfModel('cursor-agent', 'Grok Build')).toBe('grok-build')
    expect(brand('grok-build').logo?.darkFile).toBe('spacex-symbol-white.svg')
    expect(brandOfModel('cursor-agent', 'Cursor')).toBe('cursor-cli')
    expect(brand('cursor-cli').logo).toBeUndefined()
    expect(brand('claude').logo).toBeUndefined()
    expect(brand('claude').whyNoLogo).toMatch(/Anthropic/)
    // Every entry of the catalogue has a light and dark logo file in the same maker folder, or a reason.
    for (const entry of PROGRAM_BRANDS) {
      if (entry.id === 'solum-local') continue
      if (entry.logo) expect(logoFiles()[entry.logo.lightFile], entry.id).toBeTruthy()
      else expect(entry.whyNoLogo, entry.id).toBeTruthy()
    }
  })
})

describe('the first page of Setup in three groups', () => {
  it('allows offline setup with no radio selected and keeps unavailable programs under More', async () => {
    const { updateSettings, complete } = open({})
    expect(screen.queryByText(/Solum Local/)).toBeNull()
    const programs = region('Your AI programs')
    await waitFor(() => expect(within(programs).getByText('More')).toBeTruthy())
    expect(screen.getByRole('heading', { name: 'Your AI programs' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'On this computer' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Which one answers?' })).toBeNull()
    // Installed and signed in come first, so with none installed every program is under More.
    expect(shownTiles(programs)).toEqual([])
    const tiles = moreTiles(programs)
    // The six programs of the issue in the catalogue's order, then Cursor CLI, which cursor-agent is when it says Cursor.
    expect(tiles.map(labelText)).toEqual(['Claude Code', 'Codex', 'Antigravity CLI', 'Grok CLI', 'Grok Build', 'Cursor CLI', 'OpenCode'])
    expect(tiles.every(tile => tile.disabled)).toBe(true)
    expect(screen.queryByRole('radio', { name: /^Solum Local/ })).toBeNull()
    expect(await screen.findByText(/No AI on this computer is signed in yet/)).toBeTruthy()
    await finish()
    await waitFor(() => expect(complete).toHaveBeenCalledOnce())
    expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ general: { onboardingCompleted: true, memoryChoiceOffered: true } })
  })

  it('saves a signed-in program only after the person chooses it', async () => {
    const { updateSettings, complete } = open({ claude: 'ready' })
    const remote = screen.getByRole<HTMLInputElement>('radio', { name: /^Claude Code/ })
    await screen.findByText('Signed in')
    expect(remote.checked).toBe(false)
    fireEvent.click(remote)
    expect(remote.checked).toBe(true)
    expect(screen.queryByRole('heading', { name: 'Which one answers?' })).toBeNull()
    expect(shownTiles(region('Your AI programs')).map(labelText)).toEqual(['Claude Code'])
    await finish()
    await waitFor(() => expect(complete).toHaveBeenCalledOnce())
    expect(updateSettings.mock.calls[0]![0]).toMatchObject({ general: { onboardingCompleted: true }, models: { routingMode: 'manual', defaultProvider: 'claude' } })
  })

  it('lists found programs with logos and saves only ready routes when Auto and Quota are explicitly selected', async () => {
    const { updateSettings, complete } = open({ claude: 'ready', codex: 'ready', agy: 'signed-out', 'cursor-agent': 'ready', opencode: 'ready' }, [
      { id: 'ollama/cloud', name: 'Cloud (Ollama)', kind: 'api', available: true, note: '' },
    ])
    fireEvent.click(await screen.findByText('Which one answers?'))
    const auto = () => screen.getByRole('checkbox', { name: 'Auto' }) as HTMLInputElement
    await waitFor(() => expect(auto().checked).toBe(false))
    const programs = region('Your AI programs')
    const tiles = shownTiles(programs)
    expect(tiles.map(labelText)).toEqual(['Claude Code', 'Codex', 'Grok Build', 'OpenCode', 'Antigravity CLI'])
    expect(tiles.every(tile=>!tile.checked)).toBe(true)
    const routing=region('Which one answers?')
    expect(routing.textContent).toContain('Claude, Codex, Grok Build, Model One (OpenCode)')
    expect(routing.textContent).not.toContain('Gemini')
    expect(routing.textContent).not.toContain('Cloud (Ollama)')
    fireEvent.click(auto())
    // Same logo or name alone everywhere: Claude Code has no logo (written reason), the others show the maker's file.
    const tile = (name: string) => tiles.find(tile => labelText(tile) === name)!.closest('label')!
    expect(tile('Claude Code').querySelector('img')).toBeNull()
    expect(tile('Codex').querySelector('.program-mark')?.getAttribute('data-logo')).toBe('codex')
    expect(tile('Codex').querySelector('img.for-light')?.getAttribute('data-file')).toBe('OAI_OpenAI-Blossom_Black.svg')
    expect(tile('Codex').querySelector('img.for-dark')?.getAttribute('data-file')).toBe('OAI_OpenAI-Blossom_White.svg')
    expect(tile('Antigravity CLI').querySelector('.program-mark')?.getAttribute('data-logo')).toBe('antigravity')
    expect(tile('Grok Build').querySelector('.program-mark')?.getAttribute('data-logo')).toBe('grok-build')
    expect(tile('OpenCode').querySelector('.program-mark')?.getAttribute('data-logo')).toBe('opencode')
    const quota = screen.getByRole('checkbox', { name: 'Quota' }) as HTMLInputElement
    expect(quota.checked).toBe(false)
    fireEvent.click(quota)
    expect(screen.getByText('Auto + Quota')).toBeTruthy()
    await finish()
    await waitFor(() => expect(complete).toHaveBeenCalledOnce())
    expect(updateSettings.mock.calls[0]![0]).toMatchObject({ models: { routingMode: 'auto_quota', providerPriority: ['claude','codex','cursor-agent','opencode/model-one'] } })
  })

  it('turns Auto and Quota off when a program is chosen, because that one is then always the one that answers', async () => {
    const { updateSettings, complete } = open({ claude: 'ready', codex: 'ready', agy: 'ready', 'cursor-agent': 'ready', opencode: 'ready' })
    fireEvent.click(await screen.findByText('Which one answers?'))
    const auto = () => screen.getByRole('checkbox', { name: 'Auto' }) as HTMLInputElement
    await waitFor(() => expect(auto().disabled).toBe(false))
    fireEvent.click(auto())
    expect(auto().checked).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: /^Codex/ }))
    expect(auto().checked).toBe(false)
    expect((screen.getByRole('checkbox', { name: 'Quota' }) as HTMLInputElement).checked).toBe(false)
    await finish()
    await waitFor(() => expect(complete).toHaveBeenCalledOnce())
    expect(updateSettings.mock.calls[0]![0]).toMatchObject({ models: { routingMode: 'manual', defaultProvider: 'codex' } })
  })

  it('preselects Apple Intelligence when ready and never substitutes a signed-in program', async () => {
    const { updateSettings, complete } = open({ claude: 'ready', codex: 'signed-out' }, [
      { id: APPLE_MODEL, name: 'Apple Intelligence', kind: 'local', available: true, note: '' },
      { id: 'ollama/qwen', name: 'Qwen (Ollama)', kind: 'local', available: true, note: '' },
    ])
    await waitFor(() => expect(screen.getByRole('radio', { name: /^Apple Intelligence/ })).toHaveProperty('checked',true))
    expect(screen.getByRole('radio', { name: /^Claude Code/ })).toHaveProperty('checked',false)
    await finish()
    await waitFor(() => expect(complete).toHaveBeenCalledOnce())
    expect(updateSettings.mock.calls[0]![0]).toMatchObject({ models: { routingMode: 'manual', defaultProvider: APPLE_MODEL } })
  })

  it('on a computer without Apple Intelligence, uses an installed on-device chat model rather than an embedding or cloud model', async () => {
    const { updateSettings, complete } = open({ codex:'ready' }, [
      { id: 'ollama/nomic-embed-text', name: 'Embedding (Ollama)', kind: 'local', available: true, note: '' },
      { id: 'ollama/cloud', name: 'Cloud (Ollama)', kind: 'api', available: true, note: '' },
      { id: 'ollama/qwen', name: 'Qwen (Ollama)', kind: 'local', available: true, note: '' },
    ])
    expect(screen.queryByRole('radio', { name: /^Embedding/ })).toBeNull()
    expect(screen.getByRole('radio', { name: /^Qwen/ })).toHaveProperty('checked',true)
    await finish()
    await waitFor(() => expect(complete).toHaveBeenCalledOnce())
    expect(updateSettings.mock.calls[0]![0]).toMatchObject({ models: { routingMode: 'manual', defaultProvider: 'ollama/qwen' } })
  })

})

describe('same logo, name and order in Settings and the pickers', () => {
  it('shows the same program names, logos and order in Settings → Models', async () => {
    const { data, connections } = fixture({ claude: 'ready', codex: 'ready', agy: 'ready', grok: 'signed-out', 'cursor-agent': 'ready', opencode: 'ready' })
    for (const model of data.models) {
      const status = connections.clis.find(cli => cli.id === model.id)?.signedIn
      if (typeof status === 'boolean') model.signedIn = status
    }
    vi.spyOn(api, 'onboarding').mockResolvedValue({connections:{...connections,signInChecked:false,clis:connections.clis.map(cli=>({...cli,signedIn:null}))}})
    data.settings.general.onboardingCompleted = true
    vi.spyOn(api, 'bootstrap').mockResolvedValue(data)
    vi.spyOn(api, 'updateSettings').mockResolvedValue({ settings: data.settings })
    vi.spyOn(api, 'modelSuggestionsSummary').mockResolvedValue({ count: 0, byProvider: {}, requiresConsent: 0, baseline: false, checkedAt: '2026-12-30T03:00:00Z', enabled: true, mutedProviders: [] })
    vi.spyOn(api, 'resetSettings').mockResolvedValue({ settings: data.settings })
    render(<SettingsModal data={data} initialTab="models" close={vi.fn()} onSettings={vi.fn()} onData={vi.fn()} />)
    const section = screen.getByRole('heading', { name: 'Your AI programs' }).closest('section')!
    const group = within(section)
    const names = [...section.querySelectorAll('.ai-program-summary .program-name')].map(node => node.textContent)
    expect(names).toEqual(['Claude Code', 'Codex', 'Antigravity CLI', 'Grok CLI', 'Grok Build', 'OpenCode'])
    const marks = section.querySelectorAll('.program-name .program-mark')
    expect([...marks].map(mark => mark.getAttribute('data-logo'))).toEqual(['codex', 'antigravity', 'grok-cli', 'grok-build', 'opencode'])
    expect(group.getByText('Codex')).toBeTruthy()
    await waitFor(() => {
      expect(within(group.getByRole('listitem', { name: 'Grok Build' })).getByText('Signed in')).toBeTruthy()
      expect(within(group.getByRole('listitem', { name: 'Grok CLI' })).getByText('Not signed in')).toBeTruthy()
    })
  })

  it('uses the same names and order, with the mark of the chosen program, in the model pickers', async () => {
    const { data } = fixture({ claude: 'ready', codex: 'ready', agy: 'ready', grok: 'ready', 'cursor-agent': 'ready', opencode: 'ready' })
    const models = data.models.filter(model => model.id !== 'solum-local' && model.id !== 'opencode/model-one')
    const view = render(<HomeModelControls models={models} picked="codex" defaultModel="claude" disabled={false} change={vi.fn()} />)
    const provider = screen.getByRole('combobox', { name: 'Chat model' }) as HTMLSelectElement
    const picker = [...provider.options].filter(option => option.value && option.value !== '__no_ai__')
    expect(picker.map(option => option.value)).toEqual(['claude', 'codex', 'agy', 'grok', 'cursor-agent', 'auto', 'quota', 'auto_quota'])
    expect(picker.map(option => option.textContent?.split(' · ')[0])).toEqual(['Claude Code', 'Codex', 'Antigravity CLI', 'Grok CLI', 'Grok Build', 'Auto', 'Quota', 'Auto + Quota'])
    expect(view.container.querySelector('.home-model-controls .program-mark')?.getAttribute('data-logo')).toBe('codex')
  })
})

describe('a note is never cut with an ellipsis', () => {
  it('has no line clamp on the setup tiles and wraps long notes', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
    const rule = css.match(/\.setup-provider-note\s*\{[^}]*\}/)?.[0] ?? ''
    expect(rule).not.toBe('')
    expect(rule).not.toMatch(/-webkit-line-clamp|text-overflow:\s*ellipsis|-webkit-box-orient|overflow:\s*hidden/)
    expect(rule).toMatch(/overflow-wrap:\s*anywhere/)
    expect(css).not.toMatch(/\.setup-provider-note[^{]*\{[^}]*-webkit-line-clamp/)
  })

  it('translates the three headings and the hints in all ten languages', async () => {
    for (const locale of SUPPORTED_LOCALES) {
      const entry = LOCALES[locale]
      if (entry.load && !entry.messages) entry.messages = await entry.load()
      expect(entry.messages?.['Your AI programs'], locale).toBeTruthy()
      expect(entry.messages?.['Which one answers?'], locale).toBeTruthy()
      expect(entry.messages?.['More'], locale).toBeTruthy()
      expect(entry.messages?.['These need no account. Solum Local cannot answer questions.'], locale).toBeTruthy()
      expect(entry.messages?.['With Auto and Quota off, the one you choose above answers every message.'], locale).toBeTruthy()
    }
  })
})

describe('Mac setup permission step', () => {
  it.each(['Later', 'Finish setup', 'Finish setup and open again'])('stages %s on Permissions, saves once on Memory and requires no grant', async exit => {
    const { appleConnectionClient } = await import('./appleConnections')
    const permissions = await import('./macPermissions')
    vi.spyOn(appleConnectionClient, 'here').mockReturnValue(true)
    vi.spyOn(permissions, 'readMacPermissions').mockResolvedValue([
      { id: 'screen', name: 'Screen & System Audio Recording', purpose: 'Record the screen', state: 'missing' },
    ])
    const ask = vi.spyOn(permissions, 'askPermission').mockResolvedValue(undefined)
    const reopen = vi.spyOn(permissions, 'reopenForPermissions').mockResolvedValue(undefined)
    vi.spyOn(api, 'capturePermission').mockResolvedValue({ state: 'off', supported: true, permission: 'missing' })
    const change = vi.spyOn(api, 'changeCapture').mockRejectedValue(Error('unexpected recording'))
    const { complete, updateSettings } = open({})
    setupTo('permissions')
    expect(screen.getByRole('heading', { name: 'What Solum may use on this Mac' })).toBeTruthy()
    expect(updateSettings).not.toHaveBeenCalled()
    expect(ask).not.toHaveBeenCalled()
    if (exit === 'Finish setup and open again') {
      const allow = await screen.findByRole('button', { name: 'Allow' })
      await act(async () => { fireEvent.click(allow) })
      expect(ask).toHaveBeenCalledOnce()
    }
    if (exit === 'Finish setup and open again') fireEvent.click(await screen.findByRole('checkbox', { name: 'Reopen Solum after setup' }))
    fireEvent.click(screen.getByRole('button', { name: exit === 'Later' ? 'Later' : 'Next' }))
    expect(updateSettings).not.toHaveBeenCalled()
    const done = screen.getByRole<HTMLButtonElement>('button', { name: exit === 'Later' ? 'Finish setup' : exit })
    await waitFor(() => expect(done.disabled).toBe(false))
    fireEvent.click(done)
    await waitFor(() => expect(complete).toHaveBeenCalledOnce())
    expect(updateSettings).toHaveBeenCalledOnce()
    expect(change).not.toHaveBeenCalled()
    if (exit === 'Finish setup and open again') {
      expect(reopen).toHaveBeenCalledExactlyOnceWith('key')
      expect(updateSettings.mock.invocationCallOrder[0]).toBeLessThan(reopen.mock.invocationCallOrder[0])
    } else {
      expect(ask).not.toHaveBeenCalled()
      expect(reopen).not.toHaveBeenCalled()
    }
  })
})

describe('guided Setup', () => {
  it.each(['win32', 'darwin'] as const)('welcomes %s with the right window controls and keeps typed choices through Back', async platform => {
    const { data, connections } = fixture({codex:'ready'})
    data.computer = computerAbilities(platform)
    vi.spyOn(api, 'onboarding').mockResolvedValue({ connections })
    vi.spyOn(api, 'onboardingSignIn').mockResolvedValue({ connections })
    vi.spyOn(api, 'installState').mockResolvedValue({ install: null })
    const settings = vi.spyOn(api, 'updateSettings')
    const {container} = render(<OnboardingModal data={data} refresh={vi.fn()} defaultModel="solum-local" firstRun close={vi.fn()}/>)
    expect(container.querySelector('.welcome-art')?.getAttribute('data-system')).toBe(platform === 'win32' ? 'windows' : 'mac')
    expect(screen.getByRole('heading', { name: 'Welcome to Solum' })).toBeTruthy()
    expect(screen.getAllByRole('button')).toHaveLength(1)
    setupTo('models')
    const model = await screen.findByRole<HTMLInputElement>('radio', { name: /Codex Signed in/ })
    fireEvent.click(model)
    fireEvent.keyDown(model, {key:'Enter', isComposing:true})
    fireEvent.keyDown(model, {key:'Enter', repeat:true})
    expect(screen.getByText('1 of 4')).toBeTruthy()
    fireEvent.keyDown(model, {key:'Enter'})
    expect(screen.getByText('2 of 4')).toBeTruthy()
    const name = screen.getByRole('textbox', { name: 'Assistant name' })
    fireEvent.change(name, {target:{value:'가온'}})
    fireEvent.keyDown(name, {key:'Enter'})
    fireEvent.click(screen.getByRole('button', {name:'Orbit icon'}))
    fireEvent.click(screen.getByRole('button', {name:'Back'}))
    expect(screen.getByRole<HTMLInputElement>('radio', { name: /Codex/ }).checked).toBe(true)
    setupTo('agents')
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Assistant name' }).value).toBe('가온')
    expect(screen.getByRole('button', {name:'Orbit icon'}).getAttribute('aria-pressed')).toBe('true')
    setupTo('permissions')
    if (platform === 'win32') expect(screen.queryByText('Screen Recording')).toBeNull()
    setupTo('memory')
    fireEvent.submit(container.querySelector('.setup-memory form[id]')!)
    expect(settings).not.toHaveBeenCalled()
  })

  it('retries verification without writing settings again after a successful save', async () => {
    const { data, complete, updateSettings } = open({})
    vi.mocked(api.bootstrap).mockResolvedValueOnce(data).mockResolvedValueOnce(data)
    await finish()
    expect((await screen.findByRole('alert')).textContent).toContain('Setup completion could not be verified')
    expect(complete).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Finish setup' }))
    await waitFor(() => expect(complete).toHaveBeenCalledOnce())
    expect(updateSettings).toHaveBeenCalledOnce()
  })

  it('preserves a first memory choice across Back and connects only that memory on Finish', async () => {
    const { data, connections } = fixture({})
    data.memoryStatuses = (['memory-forest','llm-wiki'] as const).map(kind => ({
      kind, instance: 'i-' + kind, rootDir: '/' + kind, connected: false, fileCount: 0, pendingProposals: 0, currentRevision: '1',
    }))
    vi.spyOn(api, 'onboarding').mockResolvedValue({ connections })
    vi.spyOn(api, 'onboardingSignIn').mockResolvedValue({ connections })
    vi.spyOn(api, 'installState').mockResolvedValue({ install: null })
    const verified = structuredClone(data)
    verified.settings.general.onboardingCompleted = true
    verified.activeMemorySystem = 'llm-wiki'
    verified.memoryStatuses[1].connected = true
    vi.spyOn(api, 'bootstrap').mockResolvedValueOnce(data).mockResolvedValue(verified)
    const choose = vi.spyOn(api, 'switchMemory').mockResolvedValue({active:'llm-wiki',status:verified.memoryStatuses[1]})
    const settings = vi.spyOn(api, 'updateSettings').mockResolvedValue({ settings: verified.settings })
    const complete = vi.fn()
    render(<OnboardingModal data={data} refresh={vi.fn()} defaultModel="solum-local" firstRun close={vi.fn()} complete={complete}/>)
    setupTo('memory')
    expect(screen.queryByRole('radio', { checked: true })).toBeNull()
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)) })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Finish setup' }).disabled).toBe(true)
    fireEvent.click(screen.getByRole('radio', { name: /^Memory Forest/ }))
    fireEvent.click(screen.getByRole('radio', { name: /^LLM Wiki/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    setupTo('memory')
    expect(screen.getByRole('radio', { checked: true })).toBe(screen.getByRole('radio', { name: /^LLM Wiki/ }))
    expect(choose).not.toHaveBeenCalled()
    expect(settings).not.toHaveBeenCalled()
    await finish()
    await waitFor(() => expect(complete).toHaveBeenCalledOnce())
    expect(choose).toHaveBeenCalledExactlyOnceWith('llm-wiki', 'i-llm-wiki', undefined)
    expect(settings).toHaveBeenCalledOnce()
  })

  it('keeps a double click on the model page from skipping the agent choice', async () => {
    const { updateSettings } = open({})
    fireEvent.click(screen.getByRole('button', {name:'Next'}), {detail:1})
    fireEvent.click(screen.getByRole('button', {name:'Next'}), {detail:2})
    expect(screen.getByText('2 of 4')).toBeTruthy()
    expect(updateSettings).not.toHaveBeenCalled()
  })

  it('registers a cloud agent only on its own request and keeps its one-time token on the agent page', async () => {
    const { connections, updateSettings } = open({})
    connections.agents = [
      { id:'pickle', name:'Pickle', available:true, configured:false, connected:false },
      { id:'other', name:'Custom HTTPS / MCP', available:true, configured:false, connected:false },
    ]
    const add = vi.spyOn(api, 'addInboxAgent').mockResolvedValue({ id:'new', token:'sample-once' } as never)
    const local = vi.spyOn(api, 'localAgents')
    setupTo('agents')
    fireEvent.click(await screen.findByRole('button', {name:/^Pickle/}))
    expect(add).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', {name:'Cancel'}))
    fireEvent.click(screen.getByRole('button', {name:/^Custom HTTPS/}))
    expect(screen.getByRole<HTMLButtonElement>('button', {name:'Create agent token'}).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Name of the agent'), {target:{value:'Paper'}})
    fireEvent.change(screen.getByLabelText('How long the token is good'), {target:{value:'30'}})
    expect(add).not.toHaveBeenCalled()
    expect(local).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', {name:'Create agent token'}))
    await screen.findByRole('group', {name:'Token of Paper'})
    expect(add).toHaveBeenCalledExactlyOnceWith('other', 'Paper', {days:30})
    expect(screen.getByRole<HTMLButtonElement>('button', {name:'Next'}).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', {name:'Hide token'}))
    setupTo('permissions')
    fireEvent.click(screen.getByRole('button', {name:'Back'}))
    expect(screen.queryByText('sample-once')).toBeNull()
    expect(screen.getByRole('button', {name:/Custom HTTPS.*Configured, not seen/})).toBeTruthy()
    expect(updateSettings).not.toHaveBeenCalled()
  })
})
