import { onWindowFocus } from './windowFocus'
import { useEffect, useRef } from 'react'
import { apiOf, type Bootstrap } from './api'
import { appleConnectionClient } from './appleConnections'
import { readNativePermissions } from './devicePermissions'
import { consumePermissionResume, permissionEvent } from './macPermissions'
import { nativeNotices } from './nativeNotices'
import { quickWriteAccessibility } from './nativeQuickWrite'

/** Opening a workspace is not evidence of a revocation. Only an observed grant can be lost. */
export function newlyMissing(workspace: string, checks: Record<string, boolean | 'off' | undefined>) {
  const key = 'solum.permissions.granted.' + workspace
  try {
    const previous = new Set((localStorage.getItem(key) ?? '').split(',').filter(Boolean))
    let lost = false
    for (const [id, missing] of Object.entries(checks)) {
      if (missing === undefined) continue
      if (missing === false) previous.add(id)
      else if (previous.delete(id) && missing === true) lost = true
    }
    localStorage.setItem(key, [...previous].join(','))
    return lost
  } catch { return false }
}

export function usePermissionNavigation(data: Bootstrap | undefined, blocked: boolean, open: () => void) {
  const show = useRef(open)
  show.current = open
  const workspace = data?.workspaceKey
  const inSetup = data && !data.settings.general.onboardingCompleted
  const setupWorkspace = useRef<string | undefined>(undefined)
  const incognito = !!data?.incognito?.session
  const screen = data?.capture?.supported && data.capture.state !== 'off'
  const quick = data?.settings.general.quickWrite
  useEffect(() => {
    if (inSetup) {
      setupWorkspace.current = workspace
      return
    }
    if (!workspace || blocked || !appleConnectionClient.here()) return
    let live = true, generation = 0
    const visit = () => show.current()
    const check = async () => {
      if (incognito) return
      const mine = ++generation
      const [native, access, meetings] = await Promise.all([
        readNativePermissions(), quick ? quickWriteAccessibility() : undefined,
        apiOf(workspace).meetingWatch().catch(() => undefined),
      ])
      if (!live || mine !== generation) return
      const lacks = (enabled: boolean | undefined, status: string | undefined) =>
        enabled === false ? 'off' as const : !enabled || !status || status === 'unknown' ? undefined : status !== 'granted' && status !== 'limited'
      const missing = newlyMissing(workspace, {
        screen: lacks(screen || meetings?.others, native.screen),
        microphone: lacks(quick || (meetings && meetings.own.length > 0), native.microphone),
        speech: lacks(quick, native.speech),
        accessibility: !quick ? 'off' : !access || access.scope === 'unknown' ? undefined : access.scope === 'none',
        notifications: lacks(nativeNotices.enabled(), native.notifications),
      })
      // Setup just showed these permissions. Record that baseline without covering the landing page.
      const justFinished = setupWorkspace.current === workspace
      setupWorkspace.current = undefined
      if (consumePermissionResume(workspace) || (missing && !justFinished)) visit()
    }
    void check()
    const stopFocus = onWindowFocus(check)
    window.addEventListener(permissionEvent, visit)
    return () => {
      live = false
      stopFocus()
      window.removeEventListener(permissionEvent, visit)
    }
  }, [workspace, inSetup, blocked, screen, quick, incognito])
}
