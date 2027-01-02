// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import type { AiAccountsOf, AiOneLogin } from '../../../packages/core/src/models/aiAccounts'
import { ONE_LOGIN } from '../../../packages/core/src/models/accountPrograms'
import { apiOf, showWorkspace, type Bootstrap } from './api'
import { AiAccounts } from './components/AiAccounts'
import { ChatAnswer } from './components/ChatAnswer'
import { CompactUsage } from './components/CompactUsage'
import { HomeModelControls } from './components/HomeModelControls'
import { Programs } from './components/ModelChoice'
import { initializeI18n } from './i18n'
import { choicesIn } from './menuTestFixture'
import { modelName } from './modelChoice'
import { WorkspaceApi } from './workspace'

const WORK = 'claude@1a2b3c4d'
let programs: AiAccountsOf[], oneLogin: AiOneLogin[], sent: { method: string; path: string; body?: any; asked: boolean }[], answers: Record<string, () => [number, object]>
beforeEach(() => {
  localStorage.clear(); act(() => initializeI18n().setPreference('en'))
  programs = [{ program: 'claude', product: 'Claude Code', installed: true, asked: true, answers: 'claude@login', accounts: [] }, { program: 'codex', product: 'Codex', installed: false, asked: true, answers: 'codex@login', accounts: [] }]
  oneLogin = []; sent = []; answers = { 'GET onboarding/install': () => [200, { install: null }] }
  vi.stubGlobal('fetch', async (url: string, { method, body, headers }: RequestInit) => {
    const path = decodeURIComponent(url.slice('/api/'.length))
    sent.push({ method: method!, path, asked: new Headers(headers).get('X-Solum-Request') === '1', ...(body !== undefined && { body: JSON.parse(body as string) }) })
    const [status, answer] = answers[`${method} ${path}`]?.() ?? [200, { programs, oneLogin }]
    return new Response(JSON.stringify(answer), { status })
  })
  showWorkspace('key')
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); showWorkspace(undefined) })
const work = (more: Partial<AiAccountsOf> = {}) => { programs = [{ ...programs[0]!, accounts: [{ id: WORK, program: 'claude', name: 'Work', createdAt: '' }], ...more }, programs[1]!] }
const show = async (changed?: () => void) => { render(<WorkspaceApi value={apiOf('key')}><AiAccounts changed={changed}/></WorkspaceApi>); await act(async () => {}) }
const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const calls = () => sent.filter(({ method, path }) => method !== 'GET' || !/^(ai-accounts|onboarding)/.test(path)).map(({ method, path, body }) => [method, path, body])

describe('the accounts of a program', () => {
  it('are one button for somebody with one account, and nothing starts by looking', async () => {
    await show()
    expect(screen.getAllByRole('article').map(item => item.getAttribute('aria-label'))).toEqual(['Accounts of Claude Code'])
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(calls()).toEqual([])
    expect(sent.every(({ asked }) => asked)).toBe(true)
  })
  it('are not there in a browser without the app, and a failure is told', async () => {
    answers['GET ai-accounts'] = () => [403, { error: 'Only the app itself can change the accounts of your AI programs.' }]
    await show()
    expect(document.body.textContent).toBe('')
    cleanup()
    answers['GET ai-accounts'] = () => [500, { error: 'It broke.' }]
    await show()
    expect(screen.getByRole('alert').textContent).toContain('It broke.')
  })
  it('are offered for a program that answers nothing yet with that said, and one that keeps one login says why', async () => {
    programs = [{ program: 'grok', product: 'Grok CLI', installed: true, asked: false, answers: 'grok@login', accounts: [{ id: 'grok@1a2b3c4d', program: 'grok', name: 'Work', createdAt: '' }] }]
    oneLogin = [{ program: 'agy', ...ONE_LOGIN.agy! }]
    await show()
    const grok = screen.getByRole('article', { name: 'Accounts of Grok CLI' })
    expect(grok.textContent).toContain('Solum sends nothing to Grok CLI yet, so none of its accounts answers.')
    expect(within(grok).queryByRole('combobox')).toBeNull()
    expect(within(grok).getByRole('button', { name: 'Sign in to the account Work' })).toBeTruthy()
    const agy = screen.getByRole('article', { name: 'Antigravity CLI' })
    expect(agy.textContent).toContain('Antigravity CLI keeps one login for the whole computer')
    expect(within(agy).queryByRole('button')).toBeNull()
    act(() => initializeI18n().setPreference('ko'))
    expect(agy.textContent).toContain('로그인을 하나만 보관하고')
  })
  it('are added with a name, and the sign-in of the program follows until it is done', async () => {
    vi.useFakeTimers()
    const changed = vi.fn(); await show(changed)
    await press('Add an account for Claude Code')
    fireEvent.change(screen.getByRole('textbox', { name: 'Name of the account' }), { target: { value: ' Work ' } })
    answers['POST ai-accounts'] = () => { work(); return [200, { added: WORK, programs }] }
    answers[`POST ai-accounts/${WORK}/sign-in`] = () => [200, { install: { id: 'claude', step: 'sign_in', run: 'r', account: WORK } }]
    await press('Add and sign in')
    expect(calls()).toEqual([['POST', 'ai-accounts', { program: 'claude', name: 'Work' }], ['POST', `ai-accounts/${WORK}/sign-in`, {}]])
    expect(changed).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('status').textContent).toContain('If another account is open there')
    // Nothing else can be changed meanwhile.
    expect((screen.getByRole('combobox', { name: 'Account that answers for Claude Code' }) as HTMLSelectElement).disabled).toBe(true)
    answers['GET onboarding/install'] = () => [200, { install: { id: 'claude', step: 'done', run: 'r', account: WORK } }]
    answers[`POST ai-accounts/${WORK}/status`] = () => [200, { status: { signedIn: true, who: { email: 'work@example.com', plan: 'max' }, same: 'claude' } }]
    await act(async () => { await vi.advanceTimersByTimeAsync(1100) })
    expect(screen.getByText('work@example.com · max')).toBeTruthy()
    expect(screen.getByText(/This is the same account as “Login of this computer”/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Sign in to the account Work' })).toBeNull()
  })
  it('say why one is not used, and which one answers is a choice of its own', async () => {
    work(); await show()
    answers[`POST ai-accounts/${WORK}/status`] = () => [200, { status: { signedIn: true, problem: { key: 'This sign-in is of a kind that {product} does not keep for each folder, so it could mix with your other accounts. Solum does not use it. Remove the account, add it again, and sign in with your subscription.', params: { product: 'Claude Code' } } } }]
    await press('Check who is signed in: Work')
    expect(screen.getByText('Not used')).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toContain('Claude Code does not keep for each folder')
    answers['POST ai-accounts/choice'] = () => { work({ answers: WORK }); return [200, { programs }] }
    await act(async () => { fireEvent.change(screen.getByRole('combobox', { name: 'Account that answers for Claude Code' }), { target: { value: WORK } }) })
    expect(calls().at(-1)).toEqual(['POST', 'ai-accounts/choice', { account: WORK }])
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe(WORK)
  })
  it('never show a choice that cannot be read as the login of this computer', async () => {
    work({ answers: null }); await show()
    expect((screen.getByRole('combobox') as HTMLSelectElement).selectedOptions[0]!.textContent).toBe('Not known. Choose one.')
  })
  it('are removed after a yes that says what happens, and an unconfirmed sign-out is told', async () => {
    work({ answers: WORK }); await show()
    await press('Remove the account Work')
    const box = screen.getByRole('group', { name: 'Remove the account Work' })
    expect(box.textContent).toMatch(/its folder on this computer is deleted.*the login of this computer answers again/)
    expect(calls()).toEqual([])
    answers[`DELETE ai-accounts/${WORK}`] = () => { programs = [{ ...programs[0]!, accounts: [], answers: 'claude@login' }, programs[1]!]; return [200, { signedOut: false, programs }] }
    await act(async () => { fireEvent.click(within(box).getByRole('button', { name: 'Remove the account' })) })
    expect(calls()).toEqual([['DELETE', `ai-accounts/${WORK}`, undefined]])
    expect(screen.getByRole('status').textContent).toContain('did not confirm that it signed out')
    expect(screen.queryByText('Work')).toBeNull()
  })
  it('show what went wrong and stay as they were', async () => {
    work(); await show()
    await press('Rename the account Work')
    fireEvent.change(screen.getByRole('textbox', { name: 'Name of the account' }), { target: { value: 'Job' } })
    answers[`PATCH ai-accounts/${WORK}`] = () => [400, { error: 'Another account has this name already.', text: { key: 'Another account has this name already.' } }]
    await press('Save')
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Another account has this name already.'))
    expect(screen.getByText('Work', { selector: 'strong' })).toBeTruthy()
  })
})

const row = (id: string, name: string, more = {}) => ({ id, name, kind: 'cli', command: id.split('@')[0], available: true, note: '', ...more })
const models = [row('claude', 'Claude'), row('claude@login', 'Claude', { account: { program: 'claude', account: 'login' } }), row(WORK, 'Claude (Work)', { account: { program: 'claude', account: '1a2b3c4d', name: 'Work' } }),
  row('claude/opus', 'Claude Opus (latest)', { provider: 'claude', model: 'opus' }), row('codex', 'Codex')] as unknown as Bootstrap['models']

describe('an account elsewhere in the app', () => {
  it('has its name behind the model, also once it is gone', () => {
    const said = (key: string) => key
    expect([`${WORK}/opus`, 'claude@login', 'claude', 'claude@99999999'].map(id => modelName(models, id, said as never))).toEqual(['Claude Opus (latest) (Work)', 'Claude (login of this computer)', 'Claude', 'Claude (removed account)'])
    render(<ChatAnswer answer={{ reply: 'Hi', modelUsed: `${WORK}/opus`, context: [] } as never} modelName={id => id} models={models}/>)
    expect(document.querySelector('.chat-answer-header')!.textContent).toBe('Claude Opus (latest) (Work)')
  })
  it('can be put beside the programs that Solum may choose, and is in no menu of the chat', () => {
    const save = vi.fn(async () => true)
    render(<Programs models={models} settings={{ ...DEFAULT_SOLUM_SETTINGS.models, providerPriority: ['claude', 'codex'] }} save={save} busy={false}/>)
    expect(screen.getAllByRole('listitem').map(item => item.querySelector(':scope > span:not(.program-mark)')!.textContent)).toEqual(['Claude (chosen account)', 'Codex'])
    fireEvent.click(screen.getByText('Details'))
    const add = screen.getByRole('combobox') as HTMLSelectElement
    expect([...add.options].map(option => option.textContent)).toEqual(['Add a model…', 'Claude (login of this computer)', 'Claude (Work)', 'Claude Opus (latest)'])
    fireEvent.change(add, { target: { value: WORK } })
    expect(save).toHaveBeenCalledWith({ providerPriority: ['claude', 'codex', WORK], providersOff: [] })
    cleanup()
    render(<HomeModelControls models={models} picked="" defaultModel="claude" disabled={false} change={vi.fn()}/>)
    expect(choicesIn('Provider')).toEqual(['Claude', 'Codex'])
  })
  it('has its own line in the sidebar, and numbers from before a change of account are gone', () => {
    const at = new Date().toISOString(), limit = (model: string, usedPct: number) => ({ model, window: 'seven_day', usedPct, reached: false, over: false, room: false, at, resetsAt: new Date(Date.now() + 86_400_000).toISOString() })
    const data = { settings: DEFAULT_SOLUM_SETTINGS, models: models.filter(({ id }) => id !== 'codex' && id !== 'claude/opus'), limits: [limit('claude', 90), limit(WORK, 40)], providerActivity: [] } as unknown as Bootstrap
    const lines = () => [...document.querySelectorAll('.compact-quota-provider')].map(item => item.textContent)
    const { rerender } = render(<CompactUsage data={data} current={false} open={vi.fn()}/>)
    expect(lines()).toEqual([expect.stringMatching(/^Claude \(login of this computer\).*10% left/), expect.stringMatching(/^Claude \(Work\).*60% left/)])
    rerender(<CompactUsage data={data} current={false} open={vi.fn()} live={[{ model: 'claude', at, signedIn: true, supported: false, readings: [], since: new Date(Date.now() + 1000).toISOString() }]}/>)
    expect(lines()).toEqual([expect.stringMatching(/^Claude \(login of this computer\)No quota reported/), expect.stringMatching(/60% left/)])
  })
})
