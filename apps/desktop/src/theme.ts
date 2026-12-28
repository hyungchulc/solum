import { useSyncExternalStore } from 'react'

export const themeModes = ['system', 'light', 'dark'] as const
export type ThemeMode = typeof themeModes[number]
export type ResolvedTheme = Exclude<ThemeMode, 'system'>
export const accentColors = ['blue', 'purple', 'pink', 'orange', 'green', 'graphite'] as const
export type AccentColor = typeof accentColors[number]
export const themeStorageKeys = { mode: 'solum.theme', accent: 'solum.accent' } as const
export const colorSchemeQuery = '(prefers-color-scheme: dark)'
export const accentMetadata = {
  blue: { label: 'Blue', light: '#007AFF', dark: '#0A84FF', contrast: '#FFFFFF', darkContrast: '#001E3D' },
  purple: { label: 'Purple', light: '#AF52DE', dark: '#BF5AF2', contrast: '#1D0827', darkContrast: '#1D0827' },
  pink: { label: 'Pink', light: '#FF2D55', dark: '#FF375F', contrast: '#35000C', darkContrast: '#35000C' },
  orange: { label: 'Orange', light: '#FF9500', dark: '#FF9F0A', contrast: '#332000', darkContrast: '#332000' },
  green: { label: 'Green', light: '#34C759', dark: '#30D158', contrast: '#082D13', darkContrast: '#082D13' },
  graphite: { label: 'Graphite', light: '#6E6E73', dark: '#8E8E93', contrast: '#FFFFFF', darkContrast: '#171719' },
} as const
export const appearanceTokens = {
  light: {
    'bg-canvas': '#F5F5F7', 'bg-elevated': '#FFFFFF',
    'surface-sidebar': 'rgba(242, 242, 247, 0.84)', 'surface-toolbar': 'rgba(255, 255, 255, 0.80)',
    'surface-inspector': 'rgba(248, 248, 250, 0.86)', 'label-primary': '#1D1D1F',
    'label-secondary': 'rgba(29, 29, 31, 0.66)', 'label-tertiary': 'rgba(29, 29, 31, 0.44)',
    separator: 'rgba(0, 0, 0, 0.08)', 'fill-subtle': 'rgba(0, 0, 0, 0.04)',
    success: '#28A745', warning: '#D97706', destructive: '#DC2626',
  },
  dark: {
    'bg-canvas': '#161618', 'bg-elevated': '#1F1F22',
    'surface-sidebar': 'rgba(30, 30, 34, 0.84)', 'surface-toolbar': 'rgba(26, 26, 29, 0.80)',
    'surface-inspector': 'rgba(28, 28, 31, 0.88)', 'label-primary': '#F5F5F7',
    'label-secondary': 'rgba(245, 245, 247, 0.68)', 'label-tertiary': 'rgba(245, 245, 247, 0.44)',
    separator: 'rgba(255, 255, 255, 0.10)', 'fill-subtle': 'rgba(255, 255, 255, 0.06)',
    success: '#30D158', warning: '#FF9F0A', destructive: '#FF453A',
  },
} as const

export const isThemeMode = (value: unknown): value is ThemeMode => themeModes.includes(value as ThemeMode)
export const isAccentColor = (value: unknown): value is AccentColor => accentColors.includes(value as AccentColor)
export const resolveTheme = (mode: ThemeMode, prefersDark: boolean): ResolvedTheme => mode === 'system' ? prefersDark ? 'dark' : 'light' : mode
export function resolveTokens(theme: ResolvedTheme, accent: AccentColor) {
  const color = accentMetadata[accent]
  return { ...appearanceTokens[theme], accent: color[theme],
    'accent-hover': `color-mix(in srgb, ${color[theme]}, ${theme === 'dark' ? 'white' : 'black'} 12%)`,
    'accent-soft': `color-mix(in srgb, ${color[theme]} 12%, transparent)`,
    'accent-contrast': theme === 'dark' ? color.darkContrast : color.contrast }
}

export interface ThemeState { mode: ThemeMode; accent: AccentColor; resolved: ResolvedTheme }
// Dependencies are injectable so persistence and OS changes can be tested without a browser.
export interface ThemeEnvironment {
  storage: Pick<Storage, 'getItem' | 'setItem'>
  root: Pick<HTMLElement, 'setAttribute'>
  media: Pick<MediaQueryList, 'matches' | 'addEventListener' | 'removeEventListener'>
  events?: Pick<Window, 'addEventListener' | 'removeEventListener'>
}
export function createThemeController({ storage, root, media, events }: ThemeEnvironment) {
  const read = (key: string) => { try { return storage.getItem(key) } catch { return null } }
  const write = (key: string, value: string) => { try { storage.setItem(key, value) } catch { /* In-memory appearance still works. */ } }
  const savedMode = read(themeStorageKeys.mode), savedAccent = read(themeStorageKeys.accent)
  let state: ThemeState = { mode: isThemeMode(savedMode) ? savedMode : 'system', accent: isAccentColor(savedAccent) ? savedAccent : 'blue', resolved: 'light' }
  const listeners = new Set<() => void>()
  const apply = () => {
    state = { ...state, resolved: resolveTheme(state.mode, media.matches) }
    root.setAttribute('data-theme', state.resolved)
    root.setAttribute('data-accent', state.accent)
    listeners.forEach(listener => listener())
  }
  const onSystemChange = () => { if (state.mode === 'system') apply() }
  const onStorage = (event: StorageEvent) => {
    if (event.key === themeStorageKeys.mode || event.key === themeStorageKeys.accent || event.key === null) {
      const mode = read(themeStorageKeys.mode), accent = read(themeStorageKeys.accent)
      state = { ...state, mode: isThemeMode(mode) ? mode : 'system', accent: isAccentColor(accent) ? accent : 'blue' }
      apply()
    }
  }
  media.addEventListener('change', onSystemChange)
  events?.addEventListener('storage', onStorage)
  apply()
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    setMode(mode: ThemeMode) { if (!isThemeMode(mode)) return; state = { ...state, mode }; write(themeStorageKeys.mode, mode); apply() },
    setAccent(accent: AccentColor) { if (!isAccentColor(accent)) return; state = { ...state, accent }; write(themeStorageKeys.accent, accent); apply() },
    dispose() { media.removeEventListener('change', onSystemChange); events?.removeEventListener('storage', onStorage); listeners.clear() },
  }
}
let controller: ReturnType<typeof createThemeController> | undefined
export function initializeTheme() {
  if (!controller) {
    // Access to localStorage itself can throw in restricted webviews.
    let storage: ThemeEnvironment['storage']
    try { storage = window.localStorage } catch { storage = { getItem: () => null, setItem: () => {} } }
    controller = createThemeController({ storage, root: document.documentElement, media: window.matchMedia(colorSchemeQuery), events: window })
  }
  return controller
}
export function useTheme() {
  const theme = initializeTheme()
  const state = useSyncExternalStore(theme.subscribe, theme.getSnapshot)
  return { ...state, setMode: theme.setMode, setAccent: theme.setAccent }
}
