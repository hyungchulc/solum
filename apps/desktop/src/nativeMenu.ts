/** The menu of the Mac app. Its texts are in `src-tauri/src/app_menu.rs`; the window says only in which language, and does what is chosen. */
import type { SupportedLocale } from './i18n'
import { isNativeQuickCapture } from './nativeQuickCapture'
import { isApplePlatform } from './shortcuts'

export async function publishMenuLanguage(language: SupportedLocale) {
  if (!isNativeQuickCapture() || !isApplePlatform()) return
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('set_app_menu_language', { language })
}

const events = { settings: 'solum:menu-settings', help: 'solum:menu-help', shortcuts: 'solum:menu-shortcuts' } as const

/** A note has no row here, because it is the same as in the menu of the tray. */
export function onAppMenu(actions: Record<keyof typeof events, () => void>) {
  const rows = (Object.keys(events) as (keyof typeof events)[]).map(name => [events[name], actions[name]] as const)
  for (const [event, act] of rows) window.addEventListener(event, act)
  return () => { for (const [event, act] of rows) window.removeEventListener(event, act) }
}
