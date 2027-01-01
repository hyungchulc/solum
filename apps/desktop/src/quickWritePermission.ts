import type { MessageKey } from './i18n'

export interface QuickWriteAccess {
  scope: 'all' | 'some' | 'none' | 'unknown'
  pane: 'accessibility' | 'control' | 'override'
}

const names = {
  accessibility: 'Accessibility',
  control: 'Device Control and Data Access',
  override: 'System & App Protection Override',
} as const satisfies Record<QuickWriteAccess['pane'], MessageKey>
const states = {
  all: 'All apps', some: 'Only some apps', none: 'Not allowed', unknown: 'Unknown',
} as const satisfies Record<QuickWriteAccess['scope'], MessageKey>

export function readQuickWriteAccess(value: unknown): QuickWriteAccess | undefined {
  if (!value || typeof value !== 'object' || !('scope' in value) || !('pane' in value)) return
  const { scope, pane } = value
  if (scope !== 'all' && scope !== 'some' && scope !== 'none' && scope !== 'unknown') return
  if (pane !== 'accessibility' && pane !== 'control' && pane !== 'override') return
  return { scope, pane }
}

/** The pane follows the running Mac. A partial grant works as it is. */
export function quickWritePermission(access: QuickWriteAccess | undefined): {
  name: MessageKey; status: MessageKey; steps?: MessageKey; granted: boolean
} {
  if (!access) return { name: 'Quick write', status: 'Unknown', granted: false }
  const { scope, pane } = access
  const name = names[pane], status = states[scope]
  if (scope === 'all') return { name, status, granted: true }
  const steps = pane === 'override'
    ? 'Select Solum or add it with “+”. Use “Choose Apps” for specific apps or “Override System Protections” for all apps.'
    : 'Turn on Solum. If it is missing, click “+” and choose Solum.'
  return { name, status, steps, granted: scope === 'some' }
}
