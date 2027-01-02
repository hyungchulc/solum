// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_SOLUM_SETTINGS } from '../../../packages/core/src/settings/settings'
import { api, type Bootstrap } from './api'
import { OnboardingModal } from './components/OnboardingModal'
import { PackagedConnectionUnavailable } from './components/PackagedConnectionUnavailable'

const data = { settings: DEFAULT_SOLUM_SETTINGS, workspaceKey: 'key', workspaceDir: '/w', models: [], memoryStatuses: [], activeMemorySystem: 'memory-forest', jobs: [], runs: [], records: [], exclusionRules: { excludeApps: [], excludeNotifications: { apps: [], keywords: [] } } } as unknown as Bootstrap
afterEach(() => { cleanup(); vi.restoreAllMocks() })

it('can be dragged on the screens before the workspace, and not on their controls', async () => {
  // As the script of the pinned Tauri does: up from what was pressed, a control stops it, "deep" takes everything inside, anything else only itself.
  const drags = (from: Element) => {
    for (let at: Element | null = from; at; at = at.parentElement) {
      const region = at.getAttribute('data-tauri-drag-region')
      if (region === null) { if (at.matches('a, button, input, select, textarea, label, summary')) return false; continue }
      return region === 'deep' || region !== 'false' && at === from
    }
    return false
  }
  vi.spyOn(api, 'onboarding').mockResolvedValue({ connections: { clis: [], ollama: { installed: false, running: false, modelCount: 0, note: 'Command unavailable on PATH.' }, agents: [], inboxOpen: false, signInChecked: false } })
  const setup = render(<OnboardingModal data={data} refresh={async () => {}} defaultModel="solum-local" close={vi.fn()} firstRun/>)
  const wizard = await screen.findByRole('dialog', { name: 'Setup Wizard' })
  expect([wizard.parentElement!, within(wizard).getByRole('heading', { level: 1 }), within(wizard).getByRole('button', { name: 'Get started' }), wizard.querySelector('.setup-scroll')!].map(drags)).toEqual([true, true, false, false])
  setup.unmount()
  render(<PackagedConnectionUnavailable reason="startup-failed" retry={vi.fn()}/>)
  expect([screen.getByRole('main'), screen.getByRole('button', { name: 'Retry' })].map(drags)).toEqual([true, false])
})
