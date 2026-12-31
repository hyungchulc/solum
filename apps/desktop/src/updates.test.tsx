// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UpdateView } from '../../../packages/core/src/updates/updateView'
import { api, type Api } from './api'
import { appPlace, appUpdate, createAppUpdate, nobodyHere, type AppPlace } from './appUpdate'
import { PackagedConnectionUnavailable } from './components/PackagedConnectionUnavailable'
import { UpdateNotice, UpdateSettings } from './components/Updates'
import * as connection from './daemonConnection'
import { initializeI18n, LOCALES, SUPPORTED_LOCALES } from './i18n'
import { en } from './i18n/locales/en'
import { microphone } from './microphone'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

const found = { version: '1.5.0', notes: 'Faster **search**.', notesIn: { ko: '더 빠른 검색' }, publishedAt: '2026-12-31T00:00:00Z', bytes: 90_000_000 }
const ready = { version: '1.5.0', sha256: 'a'.repeat(64), size: 90_000_000, dataFormat: 1, backup: 'solum-backup-20261231-120000' }
const viewOf = (more: Partial<UpdateView> = {}): UpdateView => ({ version: '1.4.0', offered: true, channel: 'stable', phase: 'idle', checkedAt: '2026-12-31T09:00:00.000Z', ...more })
let now: UpdateView, place: AppPlace, calls: string[]

beforeEach(async () => {
  [now, place, calls] = [viewOf(), {}, []]
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  vi.spyOn(connection, 'usesManagedDaemon').mockReturnValue(true)
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
  invoke.mockReset().mockImplementation(async (command: string) => { calls.push(command); if (command === 'update_place') return place })
  act(() => { initializeI18n().syncFromSettings({ ...DEFAULT_SOLUM_SETTINGS.general, language: 'en' }) })
  vi.spyOn(api, 'updates').mockImplementation(async () => now)
  vi.spyOn(api, 'checkUpdates').mockImplementation(async () => { calls.push('check'); return now = { ...now, found } })
  vi.spyOn(api, 'getUpdate').mockImplementation(async () => { calls.push('download'); return now = { ...now, phase: 'downloading', doneBytes: 45_000_000 } })
  vi.spyOn(api, 'stopUpdate').mockImplementation(async () => { calls.push('stop'); return now = { ...now, phase: 'idle' } })
  vi.spyOn(api, 'prepareUpdate').mockImplementation(async () => { calls.push('prepare'); return { ready } })
  vi.spyOn(api, 'goUpdate').mockImplementation(async () => { calls.push('go'); return [] })
  vi.spyOn(api, 'updateWaits').mockResolvedValue([])
  vi.spyOn(api, 'seenUpdate').mockImplementation(async () => now = viewOf())
})
afterEach(async () => {
  appUpdate.cancel()
  cleanup()
  await vi.advanceTimersByTimeAsync(130_000)
  // The store is one for the whole window, so the next test begins with an empty one.
  await appUpdate.check({ checkUpdates: async () => viewOf() } as unknown as Api)
  vi.useRealTimers(); vi.restoreAllMocks()
})
/** Also what is imported on demand has come then, which no clock of a test moves. */
const settle = () => act(async () => { for (let i = 0; i < 6; i++) { await vi.advanceTimersByTimeAsync(2); await new Promise(done => setImmediate(done)) } })
const openBackups = vi.fn()
const settings = async () => { render(<UpdateSettings looks={<p>LOOKS</p>} installs={<p>INSTALLS</p>} channel={<p>CHANNEL</p>} openBackups={openBackups}/>); await settle() }
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole('button', { name })); await settle() }

describe('updates in the settings', () => {
  it('say plainly that a build without a place for them has none, and offer nothing', async () => {
    now = viewOf({ offered: false, checkedAt: undefined })
    await settings()
    expect(screen.getByText('Version 1.4.0')).toBeTruthy()
    expect(screen.getByText('This build of Solum has no updates yet, because no place for them is set in it.')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByText('LOOKS')).toBeNull()
  })

  it('go from the check over the download to the new version, each step after a press', async () => {
    await settings()
    expect(screen.getByText(/This is the newest version/)).toBeTruthy()
    await press('Check for updates')
    expect(screen.getByText('Solum 1.5.0 is available')).toBeTruthy()
    expect(screen.getByText('search').tagName).toBe('STRONG')
    await press(/^Download \(/)
    expect(screen.getByRole<HTMLProgressElement>('progressbar').value).toBe(45_000_000)
    now = viewOf({ found, phase: 'ready' })
    await act(() => vi.advanceTimersByTimeAsync(800))
    calls = []
    await press('Install and restart')
    expect(calls).toEqual(['prepare', 'update_stage', 'go', 'update_install'])
    expect(invoke).toHaveBeenCalledWith('update_stage', { version: '1.5.0', sha256: ready.sha256, size: ready.size })
    expect(invoke).toHaveBeenCalledWith('update_install', { version: '1.5.0', dataFormat: 1, backup: ready.backup, quiet: false })
    expect(screen.getByText('Solum closes now and opens again…')).toBeTruthy()
  })

  it('stop a download', async () => {
    now = viewOf({ found, phase: 'downloading', doneBytes: 1 })
    await settings()
    await press('Stop')
    expect(calls).toContain('stop')
    expect(screen.getByRole('button', { name: /^Download/ })).toBeTruthy()
  })

  it('say what they wait for, go on when that is over, and can be called off until then', async () => {
    now = viewOf({ found, phase: 'ready' })
    const prepare = vi.mocked(api.prepareUpdate).mockResolvedValue({ waits: ['recording', 'task'] })
    await settings()
    await press('Install and restart')
    expect(screen.getByText('Waiting for: the microphone, which is in use and a Task that is at work. Then it goes on by itself.')).toBeTruthy()
    await press('Cancel')
    expect(screen.getByRole('button', { name: 'Install and restart' })).toBeTruthy()
    await act(() => vi.advanceTimersByTimeAsync(20_000))
    expect(prepare).toHaveBeenCalledTimes(1)
    await press('Install and restart')
    prepare.mockResolvedValue({ ready })
    vi.mocked(api.goUpdate).mockResolvedValueOnce(['answer'])
    await act(() => vi.advanceTimersByTimeAsync(3100))
    expect(screen.getByText(/an answer that is being written/)).toBeTruthy()
    expect(calls).not.toContain('update_install')
    await act(() => vi.advanceTimersByTimeAsync(3100))
    expect(calls.at(-1)).toBe('update_install')
    expect(prepare).toHaveBeenCalledTimes(3)
  })

  it('ask for a folder for backups, and go without one only after a press that says so', async () => {
    now = viewOf({ found, phase: 'ready' })
    vi.mocked(api.prepareUpdate).mockImplementation(async (_, __, without) => without ? { ready: { ...ready, backup: undefined } } : { needsBackupFolder: true })
    await settings()
    await press('Install and restart')
    await press('Choose a folder in Advanced')
    expect(openBackups).toHaveBeenCalled()
    expect(calls).not.toContain('update_stage')
    await press('Install without a backup')
    expect(invoke).toHaveBeenCalledWith('update_install', expect.objectContaining({ backup: null }))
  })

  it.each([['signature', 'The new version is not signed like this one, so Solum did not install it.'], ['newer-system', 'The new version needs a newer macOS.'], ['something', 'The new version could not be put in place. Solum is as it was.']])('say why the app refused: %s', async (code, text) => {
    now = viewOf({ found, phase: 'ready' })
    invoke.mockImplementation(async (command: string) => { if (command === 'update_place') return place; if (command === 'update_stage') throw code })
    await settings()
    await press('Install and restart')
    expect(screen.getByRole('alert').textContent).toBe(text)
    expect(screen.getByRole('button', { name: 'Install and restart' })).toBeTruthy()
  })

  it.each([['read-only', /disk image/], ['no-rights', /This account may not change/], ['unsigned', /not signed by its maker/], ['not-packaged', /Only the installed app/]] as const)('offer no install where none is possible: %s', async (reason, text) => {
    place = { reason }
    now = viewOf({ found })
    await settings()
    expect(screen.getByText(text)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Download|Install/ })).toBeNull()
    expect(screen.queryByText('INSTALLS')).toBeNull()
    expect(screen.getByText('LOOKS')).toBeTruthy()
  })

  it('lead to the page of the version on Linux, where the package manager installs it', async () => {
    place = {}
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
    now = viewOf({ found: { ...found, bytes: undefined, page: 'https://updates.example/1.5.0' } })
    await settings()
    expect(screen.getByRole<HTMLAnchorElement>('link', { name: 'Open the page' }).href).toBe('https://updates.example/1.5.0')
    expect(screen.queryByRole('button', { name: /Download|Install/ })).toBeNull()
  })

  it('go back to the version before after a second press, and not to one that cannot read the workspace', async () => {
    place = { before: { version: '1.3.0', backup: ready.backup, tooOld: false }, step: 'healthy' }
    await settings()
    await press('Go back to 1.3.0')
    expect(calls).not.toContain('update_go_back')
    vi.mocked(api.updateWaits).mockResolvedValueOnce(['job'])
    await press('Go back to it')
    expect(screen.getByRole('alert').textContent).toContain('Something is still running')
    await press('Go back to 1.3.0')
    await press('Go back to it')
    expect(calls).toContain('update_go_back')
    cleanup()
    place = { before: { version: '1.3.0', backup: ready.backup, tooOld: true }, step: 'healthy' }
    await settings()
    expect(screen.getByText(/cannot read your workspace any more.*solum-backup-20261231-120000/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Go back/ })).toBeNull()
  })
})

describe('the notice above the page', () => {
  const on = { updateCheck: true, updateInstall: false }
  const show = async (general: { updateCheck: boolean; updateInstall: boolean }, openSettings = vi.fn()) => { render(<UpdateNotice general={general} openSettings={openSettings}/>); await settle(); return openSettings }

  it('says that there is a newer version only to those who let Solum look, and can be closed', async () => {
    now = viewOf({ found })
    await show({ updateCheck: false, updateInstall: true })
    expect(screen.queryByRole('status')).toBeNull()
    cleanup()
    const openSettings = await show(on)
    expect(screen.getByRole('status').textContent).toContain('Solum 1.5.0 is available')
    await press('Show')
    expect(openSettings).toHaveBeenCalled()
    await press('Close')
    expect(screen.queryByRole('status')).toBeNull()
    expect(calls).not.toContain('download')
  })

  it('tells once what is new, in the language of the app', async () => {
    now = viewOf({ version: '1.5.0', news: { ...found, from: '1.4.0' } })
    act(() => { initializeI18n().syncFromSettings({ ...DEFAULT_SOLUM_SETTINGS.general, language: 'ko' }) })
    await show({ updateCheck: false, updateInstall: false })
    expect(within(screen.getByRole('status')).getByText('더 빠른 검색')).toBeTruthy()
    fireEvent.click(screen.getByRole('button'))
    await settle()
    expect(api.seenUpdate).toHaveBeenCalled()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('opens the settings and asks when the menu of the app wants it', async () => {
    const openSettings = await show({ updateCheck: false, updateInstall: false })
    act(() => { window.dispatchEvent(new Event('solum:check-updates')) })
    await settle()
    expect(openSettings).toHaveBeenCalled()
    expect(calls).toContain('check')
  })

  it('gets and installs by itself only with both switches, while nobody is at the window, and behind it', async () => {
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    now = viewOf({ found })
    await show({ updateCheck: true, updateInstall: true })
    await settle()
    expect(calls).toContain('download')
    now = viewOf({ found, phase: 'ready' })
    await act(() => vi.advanceTimersByTimeAsync(30 * 60_000))
    expect(calls).not.toContain('prepare')
    focus.mockReturnValue(false)
    fireEvent.keyDown(window)
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000))
    expect(calls).not.toContain('prepare')
    await act(() => vi.advanceTimersByTimeAsync(7 * 60_000))
    expect(invoke).toHaveBeenCalledWith('update_install', expect.objectContaining({ quiet: true }))
  })

  it('does nothing by itself where it cannot, after somebody went back, or when something is running', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    now = viewOf({ found: { ...found, wentBack: true } })
    await show({ updateCheck: true, updateInstall: true })
    await act(() => vi.advanceTimersByTimeAsync(20 * 60_000))
    cleanup()
    place = { reason: 'read-only' }
    await appUpdate.lookAtPlace()
    now = viewOf({ found })
    await show({ updateCheck: true, updateInstall: true })
    await act(() => vi.advanceTimersByTimeAsync(20 * 60_000))
    expect(calls).not.toContain('download')
    cleanup()
    place = {}
    await appUpdate.lookAtPlace()
    now = viewOf({ found, phase: 'ready' })
    await appUpdate.look(api)
    vi.mocked(api.prepareUpdate).mockResolvedValue({ waits: ['answer'] })
    await show({ updateCheck: true, updateInstall: true })
    await act(() => vi.advanceTimersByTimeAsync(20 * 60_000))
    expect(api.prepareUpdate).toHaveBeenCalled()
    expect(calls).not.toContain('update_stage')
    // Without a folder for backups it asks once, in the settings, and never goes without one.
    vi.mocked(api.prepareUpdate).mockReset().mockResolvedValue({ needsBackupFolder: true })
    await act(() => vi.advanceTimersByTimeAsync(20 * 60_000))
    expect(api.prepareUpdate).toHaveBeenCalledTimes(1)
    expect(api.prepareUpdate).toHaveBeenCalledWith('1.5.0', false, false)
  })
})

describe('the way between solumd and the app', () => {
  it('counts a window with something written or open in it as in use', () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    const long = Date.now() - 3600_000
    expect(nobodyHere(long)).toBe(true)
    expect(nobodyHere(Date.now())).toBe(false)
    document.body.innerHTML = '<textarea></textarea>'
    expect(nobodyHere(long)).toBe(true)
    document.querySelector('textarea')!.value = 'a draft'
    expect(nobodyHere(long)).toBe(false)
    document.body.innerHTML = '<dialog open></dialog>'
    expect(nobodyHere(long)).toBe(false)
    document.body.innerHTML = ''
  })

  it('begins no second install beside the first, and says when the microphone is in use', async () => {
    const update = createAppUpdate({ place: async () => ({}), invoke }, 1)
    vi.spyOn(microphone, 'used').mockReturnValue(true)
    await Promise.all([update.install(api, { version: '1.5.0' }), update.install(api, { version: '1.5.0' })])
    expect(calls).toEqual(['prepare', 'update_stage', 'go', 'update_install'])
    expect(api.prepareUpdate).toHaveBeenCalledWith('1.5.0', true, false)
  })

  it('knows no place for a new version outside of a Mac, in a browser, or when the app says something odd', async () => {
    invoke.mockResolvedValue({ reason: 'odd', before: { version: 5 }, step: 'odd' })
    expect(await appPlace()).toEqual({ reason: 'not-packaged' })
    vi.spyOn(connection, 'usesManagedDaemon').mockReturnValue(false)
    expect(await appPlace()).toEqual({ reason: 'not-packaged' })
    vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Linux x86_64')
    expect(await appPlace()).toEqual({ reason: 'system' })
  })
})

describe('a new version that does not start', () => {
  it('offers the one from before, on the screen that says so', async () => {
    place = { before: { version: '1.4.0', tooOld: false }, step: 'trying', to: '1.5.0' }
    render(<PackagedConnectionUnavailable reason="child-exited" retry={() => {}}/>)
    await settle()
    expect(screen.getByText(/Solum was updated to 1.5.0 before. You can go back to 1.4.0/)).toBeTruthy()
    await press('Go back to 1.4.0')
    expect(calls).toContain('update_go_back')
  })

  it('says that a newer version has used the workspace, when that is why', async () => {
    vi.spyOn(connection, 'managedLastError').mockResolvedValue({ kind: 'NewerDataError', place: 'core/dist/db/oneDb.js:1:1', version: '1.4.0', at: '2026-12-31T00:00:00.000Z' })
    render(<PackagedConnectionUnavailable reason="child-exited" retry={() => {}}/>)
    await settle()
    expect(screen.getByText('This workspace was last used with a newer version of Solum. Install that version again to open it.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Go back/ })).toBeNull()
  })
})

describe('the texts of updates', () => {
  // The other catalogs may lack a text for a while and show it in English. Around a step that replaces the app, nobody should have to guess.
  it.each(SUPPORTED_LOCALES)('are all there in %s', async locale => {
    const sources = ['src/appUpdate.ts', 'src/components/Updates.tsx', '../../packages/core/src/updates/updateFetch.ts', '../../packages/daemon/src/updates.ts', '../../packages/core/src/db/oneDb.ts']
    const texts = new Set(sources.flatMap(file => [...readFileSync(file, 'utf8').matchAll(/'([^'\n]+)'|"([^"\n]+)"/g)].map(([, one, two]) => (one ?? two)!)).filter(text => Object.hasOwn(en, text)))
    expect(texts.size).toBeGreaterThan(50)
    const messages: Partial<Record<string, string>> = LOCALES[locale].messages ?? await LOCALES[locale].load!()
    expect([...texts].filter(text => !messages[text])).toEqual([])
  })
})
