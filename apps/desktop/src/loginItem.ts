import { isNativeQuickCapture } from './nativeQuickCapture'

/**
 * Device-local login item state for #149. The shell reads the actual OS
 * state (login_item.rs); nothing here stores it or registers at startup. The
 * native command checks who calls; this controller is no authorization boundary.
 */
export type LoginItemStatus = 'enabled' | 'disabled' | 'requires-approval' | 'unsupported' | 'unknown'

export interface LoginItemAdapter {
  /** Actual observed OS state, never an app/workspace preference. */
  readStatus(): Promise<unknown>
  /** Request this explicit user-selected state; the controller re-reads it. */
  setEnabled(enabled: boolean): Promise<void>
}

export interface LoginItemResult {
  status: LoginItemStatus
  outcome: 'observed' | 'unchanged' | 'applied' | 'approval-required' | 'refused' | 'unavailable' | 'unverified' | 'busy'
}

function statusOf(value: unknown): LoginItemStatus {
  switch (value) {
    case 'enabled': case 'disabled': case 'requires-approval': case 'unsupported': return value
    default: return 'unknown'
  }
}

/**
 * Constructing, inspecting or refreshing a controller never registers an item.
 * With no native adapter (e.g. browser/dev), no operation is possible.
 *
 * setEnabled is reserved for an explicit human UI action; don't call it
 * automatically during bootstrap, settings sync, restore or from a model.
 * Serialize operations by refusing while another is pending (no deferred
 * opt-in). The adapter must settle its operations; this controller does not
 * impose a timeout which could hide a late OS mutation. Always re-read actual
 * state before and after a change. A refusal
 * with the previous state confirmed leaves that state intact; a failed
 * verification is unknown, not an optimistic enabled or disabled checkbox.
 */
export function createLoginItemController(adapter?: LoginItemAdapter) {
  let status: LoginItemStatus = adapter ? 'unknown' : 'unsupported'
  let busy = false
  const result = (outcome: LoginItemResult['outcome']): LoginItemResult => ({status,outcome})

  const read = async (): Promise<LoginItemStatus> => {
    if (!adapter) return status = 'unsupported'
    try {status = statusOf(await adapter.readStatus())}
    catch {status = 'unknown'}
    return status
  }

  function observed(): LoginItemResult {
    if (status === 'unknown') return result('unverified')
    if (status === 'unsupported') return result('unavailable')
    if (status === 'requires-approval') return result('approval-required')
    return result('observed')
  }

  return {
    getSnapshot: () => ({status,busy}),
    async refresh(): Promise<LoginItemResult> {
      if (busy) return result('busy')
      busy = true
      try {
        await read()
        return observed()
      } finally {busy = false}
    },
    async setEnabled(enabled: boolean): Promise<LoginItemResult> {
      if (busy) return result('busy')
      if (typeof enabled !== 'boolean') return result('unverified')
      busy = true
      try {
        const before = await read()
        if (!adapter || before === 'unknown' || before === 'unsupported') return observed()
        const wanted: LoginItemStatus = enabled ? 'enabled' : 'disabled'
        if (before === wanted) return result('unchanged')
        // Already awaiting system approval: do not silently repeat registration
        // or prompt the OS again. An explicit off action can still revoke it.
        if (enabled && before === 'requires-approval') return result('approval-required')
        let reportedFailure = false
        try {await adapter.setEnabled(enabled)}
        catch {reportedFailure = true}
        const after = await read()
        // Use a fresh observation, not the result of requesting the change.
        // The OS might have changed the state despite a thrown adapter error;
        // report what is observed, without attributing success to the request.
        if (after === wanted) return result(reportedFailure ? 'observed' : 'applied')
        if (after === 'unknown' || after === 'unsupported') return result('unverified')
        if (enabled && after === 'requires-approval') return result('approval-required')
        return result('refused')
      } finally {busy = false}
    },
  }
}

/** The shell has the two commands on a Mac and on Linux. A browser and Windows get no adapter, so no switch. */
export function nativeLoginItem(): LoginItemAdapter | undefined {
  if (!isNativeQuickCapture() || !/Mac|Linux/.test(navigator.platform)) return
  const core = () => import('@tauri-apps/api/core')
  return {
    readStatus: async () => (await core()).invoke('login_item_status'),
    setEnabled: async enabled => (await core()).invoke('set_login_item', {enabled}),
  }
}
