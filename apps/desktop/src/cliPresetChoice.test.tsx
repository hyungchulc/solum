// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { CliPermissionPreset } from '../../../packages/core/src/models/cliPermissions'
import { api, type CliCapabilityResult } from './api'
import { ChatAnswer } from './components/ChatAnswer'
import { CliCapabilityReview } from './components/CliCapabilityReview'

let stored: CliPermissionPreset
const allows = { tools: true, fileWrites: true, shell: true, network: true, prompts: 'classifier' as const }
const checked: CliCapabilityResult = {
  agentId: 'claude', status: 'ok', version: '2.1.200', capabilities: { flags: ['--permission-mode'], accepts: ['auto', 'bypassPermissions'] }, invalidated: false, previousMode: 'manual', currentMode: 'manual',
  offers: { auto: { can: true, allows }, bypass: { can: true, allows, capabilityFingerprint: 'abc' } },
}
const click = (role: string, name: string | RegExp) => act(async () => { fireEvent.click(screen.getByRole(role, { name })) })
const radio = (name: RegExp) => screen.getByRole<HTMLInputElement>('radio', { name })

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function () { this.open = true }
  HTMLDialogElement.prototype.close ??= function () { this.open = false }
})
beforeEach(() => {
  stored = 'manual'
  vi.spyOn(api, 'cliProbeHistory').mockResolvedValue({ entries: [], limit: 50 })
  vi.spyOn(api, 'cliPermissions').mockImplementation(async () => ({ clis: [{ cli: 'claude', preset: stored }] }))
  vi.spyOn(api, 'probeCliCapability').mockResolvedValue({ results: [checked] })
  vi.spyOn(api, 'setCliPreset').mockImplementation(async (_, preset) => ({ preset: stored = preset }))
  vi.spyOn(api, 'acceptCliBypass').mockImplementation(async () => { stored = 'bypass'; return { consent: {} } })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })
const open = async () => { render(<CliCapabilityReview/>); await click('button', 'What command-line programs may do') }

it('lets nothing more be chosen before the program was checked, and Auto at once after that', async () => {
  await open()
  expect([radio(/^Manual/).checked, radio(/^Auto/).disabled, radio(/^Bypass/).disabled]).toEqual([true, true, true])
  expect(screen.getByText(/Nobody can answer a question of the program there/)).toBeTruthy()
  await click('button', 'Check CLI capabilities')
  expect(screen.getAllByText('It may: Write files, Run a command, Use the network')).toHaveLength(2)
  await click('radio', /^Auto/)
  expect(api.setCliPreset).toHaveBeenCalledWith('claude', 'auto')
  expect(radio(/^Auto/).checked).toBe(true)
  await click('button', 'Back to Manual now')
  expect(api.setCliPreset).toHaveBeenLastCalledWith('claude', 'manual')
  expect(radio(/^Manual/).checked).toBe(true)
})

it('says why something cannot be chosen', async () => {
  vi.mocked(api.probeCliCapability).mockResolvedValue({ results: [{ ...checked, offers: { auto: { can: false, problem: { key: 'The help of the installed version does not list what this needs: {names}', params: { names: 'auto' } } }, bypass: { can: false, problem: { key: 'This program has no such way to run.' } } } }] })
  await open()
  await click('button', 'Check CLI capabilities')
  expect(screen.getByText('The help of the installed version does not list what this needs: auto')).toBeTruthy()
  expect([radio(/^Auto/).disabled, radio(/^Bypass/).disabled]).toEqual([true, true])
})

it('gives Bypass only after the yes in the warning, for exactly the version that it names', async () => {
  await open()
  await click('button', 'Check CLI capabilities')
  await click('radio', /^Bypass/)
  expect(screen.getByRole('dialog', { name: 'Let Claude Code 2.1.200 do everything?' })).toBeTruthy()
  expect(radio(/^Manual/).checked).toBe(true)
  await click('button', 'Cancel')
  expect(api.acceptCliBypass).not.toHaveBeenCalled()
  await click('radio', /^Bypass/)
  await click('button', 'Let it do everything')
  expect(api.acceptCliBypass).toHaveBeenCalledWith('claude', { cliVersion: '2.1.200', capabilityFingerprint: 'abc', termsVersion: 1, affirmative: true })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(radio(/^Bypass/).checked).toBe(true)
})

it('shows a refusal, and what is stored then', async () => {
  vi.mocked(api.acceptCliBypass).mockRejectedValue(new Error('It has changed.'))
  await open()
  await click('button', 'Check CLI capabilities')
  await click('radio', /^Bypass/)
  await click('button', 'Let it do everything')
  expect(screen.getByRole('alert').textContent).toBe('It has changed.')
  expect(radio(/^Manual/).checked).toBe(true)
})

it('marks an answer of a program that ran with Bypass', () => {
  const answer = { reply: 'Done.', modelUsed: 'claude', context: [], routing: { task: 'chat' as const, reason: '', skipped: [], why: [{ key: 'It could use its own tools without any question: Bypass permissions.' as const }] } }
  const { rerender } = render(<ChatAnswer answer={answer} modelName={id => id}/>)
  expect(screen.getByText('Bypass permissions')).toBeTruthy()
  rerender(<ChatAnswer answer={{ ...answer, routing: { ...answer.routing, why: [{ key: 'Chosen by you.' }] } }} modelName={id => id}/>)
  expect(screen.queryByText('Bypass permissions')).toBeNull()
})

it('shows the runs with Bypass when they are asked for, also after the way back to Manual', async () => {
  const run = (id: number, outcome: 'answered' | 'stopped') => ({ id, recordedAt: '2026-12-30T10:00:05Z', kind: 'cli_permission_bypass' as const, termsVersion: 1 as const, cli: 'claude', cliVersion: '2.1.200', preset: 'bypass' as const, args: ['--permission-mode'], cwd: '/tmp/PRIVATE', path: 'chat' as const, startedAt: '2026-12-30T10:00:00Z', endedAt: '2026-12-30T10:00:05Z', durationMs: 5000, outcome, exitCode: 0 })
  const runs = vi.spyOn(api, 'cliBypassRuns').mockResolvedValueOnce({ entries: [run(2, 'answered')], nextBefore: 2 }).mockResolvedValueOnce({ entries: [run(1, 'stopped')] })
  await open()
  expect(runs).not.toHaveBeenCalled()
  const details = screen.getByText('Runs with Bypass permissions').closest('details')!
  await act(async () => { details.open = true })
  expect(await screen.findByText(/Answered · 5 seconds · 2\.1\.200$/)).toBeTruthy()
  await click('button', 'Show more')
  expect(runs.mock.calls).toEqual([['claude', undefined], ['claude', 2]])
  expect(screen.getByText(/Stopped · 5 seconds/)).toBeTruthy(); expect(screen.getByText(/Answered · 5 seconds/)).toBeTruthy()
  expect(document.body.textContent).not.toContain('PRIVATE')
  expect(document.body.textContent).toContain('and not what the program did in it')
})
