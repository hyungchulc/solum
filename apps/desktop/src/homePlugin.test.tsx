// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap } from './api'
import { SettingsModal } from './components/SettingsModal'

beforeEach(() => {
  window.matchMedia = vi.fn(() => Object.assign(new EventTarget(), { matches: false })) as unknown as typeof window.matchMedia
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const show = (activeSystem: 'memory-forest' | `custom:${string}`, homePlugin = '') => {
  const settings = structuredClone(DEFAULT_SOLUM_SETTINGS)
  Object.assign(settings.memory, { activeSystem, homePlugin })
  const memoryStatuses = [{ kind: activeSystem, name: 'Mem0', rootDir: '/x', fileCount: 1, pendingProposals: 0, currentRevision: 'r' }]
  return render(<SettingsModal data={{ settings, models: [], memoryStatuses, jobs: [], workspaceKey: 'key', activeMemorySystem: activeSystem } as unknown as Bootstrap} initialTab="memory" close={vi.fn()} onSettings={vi.fn()}/>)
}
const control = () => screen.queryByRole('switch', { name: 'Let Home search this memory' })

it('lets Home search a plugin only after a switch that says what that means, for that plugin alone', async () => {
  const save = vi.spyOn(api, 'updateSettings').mockImplementation(async (patch) => ({ settings: { ...structuredClone(DEFAULT_SOLUM_SETTINGS), memory: { ...DEFAULT_SOLUM_SETTINGS.memory, activeSystem: 'custom:mem0', ...patch.memory } } }) as never)
  show('custom:mem0', 'custom:other')
  expect(control()!.getAttribute('aria-checked')).toBe('false')
  expect(screen.getByText(/^Mem0 is a plugin\. Its program gets words of your questions/)).toBeTruthy()
  fireEvent.click(control()!)
  await waitFor(() => expect(save.mock.calls[0]![0]).toEqual({ memory: { homePlugin: 'custom:mem0' } }))
  await waitFor(() => expect(control()!.getAttribute('aria-checked')).toBe('true'))
  fireEvent.click(control()!)
  await waitFor(() => expect(save.mock.calls[1]![0]).toEqual({ memory: { homePlugin: '' } }))
  cleanup()
  show('memory-forest')
  expect(control()).toBeNull()
})
