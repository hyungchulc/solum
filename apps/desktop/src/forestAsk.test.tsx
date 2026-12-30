// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { apiOf, showWorkspace, type Bootstrap } from './api'
import { NoticeCenter } from './components/NoticeCenter'
import { SecurityView } from './components/SecurityView'
import { initializeI18n } from './i18n'
import { openedAsk } from './openedAsk'
import { WorkspaceApi } from './workspace'

/** From the bell to the card in Security, through the real calls of the app. The answers are those of solumd (`forestAsk.test.ts` there). */
const at = '2026-12-30T10:00:00.000Z', inboxId = '743be33e-4ab0-49fa-8f34-1861eb5d8a6a'
type Row = Record<string, unknown> & { agentId: string }
let grants: Row[], prompts: Row[]
const data = { workspaceKey: 'key', models: [], audit: [], settings: DEFAULT_SOLUM_SETTINGS, exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } } } as unknown as Bootstrap
const status = () => Response.json({ grants, prompts })
const send = vi.fn(async (url: string, init: RequestInit = {}) => {
  if (url.startsWith('/api/notices')) return Response.json({ unchecked: [], notices: prompts.filter(({ state }) => state === 'asked').map(({ agentId, agentName, viaInbox }) => ({ id: `forest-ask:${agentId}:${at}`, at, seen: false, kind: 'forest_ask', agentId, agent: agentName, ...(viaInbox ? { viaInbox } : {}) })) })
  if (url === '/api/agent-asks') return Response.json({ asks: [], unclear: [] })
  if (url === '/api/permissions') return Response.json({ recordedSince: at, permissions: [] })
  const found = /^\/api\/forest-grants(?:\/([^/]+)(?:\/(\w+))?)?$/.exec(url)
  if (!found) return Response.json({})
  const agentId = found[1] && decodeURIComponent(found[1]), body = init.body ? JSON.parse(init.body as string) : {}
  if (init.method === 'PUT') { grants = [{ agentId: agentId!, enabled: true, createdAt: at, updatedAt: at, ...body }, ...grants.filter(row => row.agentId !== agentId)]; prompts = prompts.filter(row => row.agentId !== agentId) }
  if (found[2] === 'revoke') grants = grants.map(row => row.agentId === agentId ? { ...row, enabled: false, revokedAt: at } : row)
  if (found[2] === 'decline') prompts = prompts.map(row => row.agentId === agentId ? { ...row, state: 'declined', declinedAt: at } : row)
  return status()
})
const changes = () => send.mock.calls.filter(([url, init]) => url.startsWith('/api/forest-grants') && init?.method && init.method !== 'GET').map(([url, init]) => [init!.method, url.slice(18), JSON.parse(init!.body as string), new Headers(init!.headers).get('X-Solum-Request')])
const settle = () => act(async () => { await new Promise(done => setTimeout(done, 5)) })
const go = vi.fn(), refresh = vi.fn(async () => {})
const open = async () => { render(<WorkspaceApi value={apiOf('key')}><NoticeCenter fresh={data} popups memory="memory-forest" go={go}/><SecurityView data={data} refresh={refresh}/></WorkspaceApi>); await settle() }
const click = async (name: string | RegExp, scope: HTMLElement = document.body) => { fireEvent.click(within(scope).getByRole('button', { name })); await settle() }
const card = () => screen.getByRole('region', { name: 'Memory Forest access' })

beforeEach(() => {
  grants = []; prompts = [{ agentId: 'claude-code', agentName: 'claude-code', state: 'asked', askedAt: at }, { agentId: inboxId, agentName: 'Pickle', state: 'asked', askedAt: at, viaInbox: true }]
  vi.stubGlobal('fetch', send); showWorkspace('key'); act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); openedAsk.set(undefined); showWorkspace(undefined); send.mockClear(); go.mockClear(); vi.unstubAllGlobals() })

it('leads from the notice to the ask of that agent, and gives a yes for one folder only after it was shown', async () => {
  await open(); await click('Notices, 2 new')
  const panel = screen.getByRole('region', { name: 'Notices' })
  expect(panel.textContent).toContain('An agent wants to read your memoryIt calls itself “claude-code”, and Solum cannot check that. It reads nothing until you allow it, and then only the pages that you choose.')
  expect(panel.textContent).toContain('“Pickle” comes in through the inbox, with the token that you gave it.')
  fireEvent.click(within(panel).getAllByRole('button', { name: 'Open Security' })[0]!); await settle()
  expect(go).toHaveBeenCalledWith('Security')
  expect(document.activeElement!.textContent).toBe('claude-code'); expect(card().contains(document.activeElement)).toBe(true)
  expect(changes()).toEqual([])

  const ask = document.activeElement!.closest('li')!
  expect(ask.textContent).toContain('The name is only what the agent calls itself, and Solum cannot check it. Every program that gives this name gets what you allow.')
  await click('Allow… claude-code', ask)
  expect(document.activeElement!.textContent).toBe('Allow an agent')
  const scopes = screen.getByRole('radiogroup', { name: 'What may the agent read?' })
  expect(within(scopes).getAllByRole('radio').map(radio => [radio.getAttribute('aria-checked'), radio.tabIndex])).toEqual([['false', 0], ['false', -1], ['false', -1]])
  await click('Review access…'); expect(changes()).toEqual([])
  fireEvent.click(screen.getByRole('radio', { name: 'Only these folders' }))
  fireEvent.change(screen.getByLabelText(/^Folders/), { target: { value: '02-ltm' } })
  await click('Review access…')
  const confirm = screen.getByRole('group', { name: 'Confirm the Memory Forest access' })
  for (const words of ['Allow claude-code to read Memory Forest?', 'Folders: 02-ltm', 'Read only', 'Every program that gives this name']) expect(confirm.textContent).toContain(words)
  expect(changes()).toEqual([])
  await click('Allow access', confirm)
  expect(changes()).toEqual([['PUT', '/claude-code', { scope: { kind: 'folders', folders: ['02-ltm'] }, mode: 'read-only', agentName: 'claude-code' }, '1']])
  expect(document.activeElement!.textContent).toBe('Access saved. The agent can read the chosen scope from its next request.')
  await click('Revoke access…'); await click('Revoke access')
  expect(changes().at(-1)).toEqual(['POST', '/claude-code/revoke', {}, '1'])
})

it('says of an agent of the inbox that its token was checked, and takes a no at once', async () => {
  await open()
  const ask = within(card()).getByRole('heading', { name: `Pickle (${inboxId})` }).closest('li')!
  expect(ask.textContent).toContain('It comes in through the inbox, with the token that you gave it.'); expect(ask.textContent).not.toContain('calls itself')
  await click(/^Do not allow/, ask)
  expect(changes()).toEqual([['POST', `/${inboxId}/decline`, {}, '1']])
  expect(card().textContent).toContain('You said no.')
})

it('finds an ask that is newer than the card, and says so when it is gone', async () => {
  const later = prompts; prompts = []
  await open(); expect(card().textContent).not.toContain('claude-code')
  prompts = later
  act(() => openedAsk.set('claude-code')); await settle()
  expect(document.activeElement!.textContent).toBe('claude-code'); expect(openedAsk.get()).toBeUndefined()
  prompts = []
  await click('Refresh', card()); act(() => openedAsk.set('claude-code')); await settle()
  expect(card().textContent).toContain('This agent does not wait for an answer any more.'); expect(document.activeElement).toBe(card())
})

it.each([['ko', '메모리 포레스트 접근', '스스로 밝힌 이름은 “claude-code”이며, Solum이 확인할 수 없습니다.'], ['ja', 'Memory Forest へのアクセス', '「claude-code」と名乗っていますが、Solum では確認できません。']] as const)('is there in %s', async (locale, heading, words) => {
  act(() => initializeI18n().setPreference(locale)); await open()
  const shown = screen.getByRole('region', { name: heading }).textContent!
  expect(shown).not.toMatch(/Waits for your answer|It wants to read|Allow/)
  fireEvent.click(document.querySelector('.notices button')!); await settle()
  expect(document.querySelector('.notice-panel')!.textContent).toContain(words)
})
