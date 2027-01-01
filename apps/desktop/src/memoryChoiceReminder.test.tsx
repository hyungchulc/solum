// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { createDefaultDashboardLayout, restoreDashboardLayout } from '../../../packages/core/src/settings/dashboardLayout'
import { api, type Bootstrap } from './api'
import { FirstScreen } from './components/FirstScreen'
import { initializeI18n } from './i18n'

const memory = (kind: string, name?: string) => ({ kind, name, rootDir: '/' + kind, fileCount: 1, pendingProposals: 0, currentRevision: '1', instance: 'i-' + kind })
const workspace = (general: Partial<typeof DEFAULT_SOLUM_SETTINGS.general> = {}, memoryStatuses = [memory('memory-forest', 'Memory Forest'), memory('llm-wiki')], activeMemorySystem = 'memory-forest') => ({
  settings: { ...structuredClone(DEFAULT_SOLUM_SETTINGS), general: { ...DEFAULT_SOLUM_SETTINGS.general, onboardingCompleted: true, ...general } },
  records: [], jobs: [], nextRuns: {}, models: [], dashboards: [], evaluatedDashboards: [], memoryStatuses, activeMemorySystem,
  budget: { limitUsd: 0, spentUsd: 0, callsWithoutCost: 0, warning: false, usedUp: false, models: [] },
}) as unknown as Bootstrap
const activity = { running: 0, waiting: 0, items: [], groups: [], projects: [], recent: [] }
let refresh: ReturnType<typeof vi.fn<() => Promise<unknown>>>

beforeEach(() => {
  refresh = vi.fn(async () => undefined)
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  vi.spyOn(api, 'dashboardLayout').mockImplementation(async () => ({ usedDefault: true, layout: createDefaultDashboardLayout() }))
  vi.spyOn(api, 'saveDashboardLayout').mockImplementation(async layout => ({ usedDefault: false, layout: restoreDashboardLayout(JSON.parse(JSON.stringify(layout))).layout }))
  vi.spyOn(api, 'notices').mockResolvedValue({ notices: [], unchecked: [] })
  vi.spyOn(api, 'usage').mockRejectedValue(new Error('no usage here'))
  act(() => initializeI18n().setPreference('en'))
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const show = async (data: Bootstrap, chooseMemory = vi.fn()) => {
  render(<FirstScreen data={data} activity={activity} refresh={refresh} open={() => {}} go={() => {}} openModelSettings={() => {}} chooseMemory={chooseMemory}/>)
  await act(async () => {})
  return chooseMemory
}

it('tells a workspace that Setup skipped the memory choice once, with what is in use now, and offers to manage memory', async () => {
  // A workspace finished under the old fault: onboardingCompleted is true, the memory choice never shown.
  const chooseMemory = await show(workspace({ memoryChoiceOffered: false }))
  expect(screen.getByText('You have not chosen a memory yet.')).toBeTruthy()
  expect(screen.getByText('Memory Forest is in use now.')).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Choose a memory' })) })
  expect(chooseMemory).toHaveBeenCalledOnce()
})

it('names the memory that is really in use, such as a plugin', async () => {
  await show(workspace({ memoryChoiceOffered: false }, [memory('memory-forest', 'Memory Forest'), memory('custom:mem0', 'Mem0')], 'custom:mem0'))
  expect(screen.getByText('Mem0 is in use now.')).toBeTruthy()
})

it('honors a saved selection even when the old setup marker is missing', async () => {
  const data = workspace({ memoryChoiceOffered: false })
  data.memoryStatuses[0]!.connected = true
  await show(data)
  expect(screen.queryByRole('button', { name: 'Choose a memory' })).toBeNull()
})

it('does not describe a disconnected or absent memory as active', async () => {
  const data = workspace({ memoryChoiceOffered: false })
  data.memoryStatuses[0]!.connected = false
  await show(data)
  expect(screen.queryByText(/is in use now/)).toBeNull()
  expect(screen.getByRole('button', { name: 'Choose a memory' })).toBeTruthy()
  cleanup()
  await show(workspace({ memoryChoiceOffered: false }, []))
  expect(screen.queryByText(/is in use now/)).toBeNull()
})

it('saves dismissal in the workspace', async () => {
  const save = vi.spyOn(api, 'updateSettings').mockResolvedValue({ settings: workspace().settings })
  await show(workspace({ memoryChoiceOffered: false }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Do not show this again' })) })
  expect(save).toHaveBeenCalledExactlyOnceWith({ general: { memoryChoiceOffered: true } })
  expect(refresh).toHaveBeenCalled()
})

it('never shows the line in a workspace that was set up with the fixed Setup, or one whose line was closed', async () => {
  await show(workspace({ memoryChoiceOffered: true }))
  expect(screen.queryByText('You have not chosen a memory yet.')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Choose a memory' })).toBeNull()
  cleanup()
  // Setup not finished yet: the Dashboard is not shown to such a workspace, and the line waits.
  await show(workspace({ onboardingCompleted: false, memoryChoiceOffered: false }))
  expect(screen.queryByText('You have not chosen a memory yet.')).toBeNull()
})

it('keeps the line when closing it fails, with the reason beside it', async () => {
  vi.spyOn(api, 'updateSettings').mockRejectedValue(new Error('solumd is not answering'))
  await show(workspace({ memoryChoiceOffered: false }))
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Do not show this again' })) })
  expect((await screen.findByRole('alert')).textContent).toBe('solumd is not answering')
  expect(screen.getByText('You have not chosen a memory yet.')).toBeTruthy()
})
