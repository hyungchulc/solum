import { ONE_DB_SCREENS, VIEW_GROUPS, type OneDbScreen, type RecordViewSpec } from '../../../packages/core/src/db/recordViews'
import type { SolumSettings } from '../../../packages/core/src/types'

/**
 * What One DB showed last, for each workspace on this computer: the kind of view and the columns of the board, and nothing of what is
 * in it. It is how a window looks and no choice about the workspace, so it is in no backup and goes to no other device.
 */
export const ONE_DB_SCREEN_KEY = 'solum.one-db.'

export interface OneDbStart { screen: OneDbScreen; group: RecordViewSpec['group'] }
/** Before anything was used. The table shows every kind of record, and says what to do while there is none. See docs/decisions.md. */
const FIRST: OneDbStart = { screen: 'Table', group: 'status' }

type Store = Pick<Storage, 'getItem' | 'setItem'>
function local(): Store | undefined {
  try { return window.localStorage } catch { return undefined }
}

export function lastOneDb(workspaceKey: string | undefined, storage: Store | undefined = local()): OneDbStart {
  if (!workspaceKey) return FIRST
  try {
    const kept = JSON.parse(storage?.getItem(ONE_DB_SCREEN_KEY + workspaceKey) ?? '{}') as Partial<OneDbStart> | null
    return { screen: ONE_DB_SCREENS.find(name => name === kept?.screen) ?? FIRST.screen, group: VIEW_GROUPS.find(name => name === kept?.group) ?? FIRST.group }
  } catch { return FIRST }
}

export function rememberOneDb(workspaceKey: string | undefined, used: OneDbStart, storage: Store | undefined = local()): void {
  if (!workspaceKey) return
  try { storage?.setItem(ONE_DB_SCREEN_KEY + workspaceKey, JSON.stringify(used)) } catch { /* It opens as it did before. */ }
}

/** The columns stay those of last time also where the kind of view is fixed. */
export function oneDbStart(workspaceKey: string | undefined, opensWith: SolumSettings['general']['oneDbOpensWith']): OneDbStart {
  const last = lastOneDb(workspaceKey)
  return opensWith === 'last' ? last : { ...last, screen: opensWith }
}
