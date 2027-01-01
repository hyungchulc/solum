import { useEffect, useRef } from 'react'
import { apiOf, type Bootstrap } from './api'
import { appleConnectionClient } from './appleConnections'
import { readNativePermissions } from './devicePermissions'
import { consumePermissionResume, permissionEvent } from './macPermissions'
import { nativeNotices } from './nativeNotices'
import { quickWriteAccessibility } from './nativeQuickWrite'

/** Remember only that we showed a repair. A new grant or turning the feature off clears it. */
export function newlyMissing(workspace: string, checks: Record<string, boolean | undefined>) {
  const key = 'solum.permissions.shown.' + workspace
  try {
    const previous = new Set((localStorage.getItem(key) ?? '').split(','))
    const missing = Object.keys(checks).filter(id => checks[id] ?? previous.has(id))
    localStorage.setItem(key, missing.join(','))
    return missing.some(id => !previous.has(id))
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
        enabled === false ? false : !enabled || !status || status === 'unknown' ? undefined : status !== 'granted' && status !== 'limited'
      const missing = newlyMissing(workspace, {
        screen: lacks(screen || meetings?.others, native.screen),
        microphone: lacks(quick || (meetings && meetings.own.length > 0), native.microphone),
        speech: lacks(quick, native.speech),
        accessibility: !quick ? false : !access || access.scope === 'unknown' ? undefined : access.scope === 'none',
        notifications: lacks(nativeNotices.enabled(), native.notifications),
      })
      // Setup just showed these permissions. Record that baseline without covering the landing page.
      const justFinished = setupWorkspace.current === workspace
      setupWorkspace.current = undefined
      if (consumePermissionResume(workspace) || (missing && !justFinished)) visit()
    }
    void check()
    window.addEventListener('focus', check)
    window.addEventListener(permissionEvent, visit)
    return () => {
      live = false
      window.removeEventListener('focus', check)
      window.removeEventListener(permissionEvent, visit)
    }
  }, [workspace, inSetup, blocked, screen, quick, incognito])
}
