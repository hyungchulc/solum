/** Where this Mac is, once, from the app's own window. Nothing here is kept, and nothing of it goes to solumd by itself. */
import { NOWHERE, positionOf, type Nowhere, type Position } from '../../../packages/core/src/connectors/position'
import { appleConnectionClient } from './appleConnections'

const PERMISSIONS = ['not-asked', 'restricted', 'denied', 'allowed', 'services-off', 'unknown'] as const
export type LocationPermission = typeof PERMISSIONS[number]
/** `full` is whether macOS would give the exact position. */
export interface LocationState { permission: LocationPermission; full: boolean | null; pending: boolean }
export type Whereabouts = { position: Position } | { nowhere: Nowhere }
export interface LocationClient {
  /** Only the main window of the packaged Mac app. */
  here: () => boolean
  /** Asks the user nothing. */
  state: () => Promise<LocationState>
  /** macOS asks the user. Only for a press of theirs. */
  request: () => Promise<void>
  openSettings: () => Promise<void>
  /** Never asks for the permission. */
  look: (exact: boolean) => Promise<Whereabouts>
}

type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>
type Apple = Pick<typeof appleConnectionClient, 'here' | 'request' | 'openSettings'>
export function createLocationClient(invoke: Invoke, apple: Apple): LocationClient {
  const available = () => { if (!apple.here()) throw Error('The location is not available in this window.') }
  return {
    here: apple.here, request: () => apple.request('location'), openSettings: () => apple.openSettings('location'),
    async state() {
      available()
      const { permission, full, pending } = (await invoke('apple_location_state') ?? {}) as LocationState
      if (!PERMISSIONS.includes(permission) || full !== null && typeof full !== 'boolean' || typeof pending !== 'boolean') throw Error('Invalid location state.')
      return { permission, full, pending }
    },
    async look(exact) {
      available()
      const answer = (await invoke('apple_location_once', { exact }) ?? {}) as { position?: unknown; nowhere?: unknown }
      const position = positionOf(answer.position)
      // An exact one that nobody has chosen goes no further.
      if (position && (exact || !position.exact)) return { position }
      if (NOWHERE.includes(answer.nowhere as Nowhere)) return { nowhere: answer.nowhere as Nowhere }
      throw Error('Invalid position.')
    },
  }
}
export const locationClient = createLocationClient(async (command, args) => { const { invoke } = await import('@tauri-apps/api/core'); return invoke(command, args) }, appleConnectionClient)
