import { useSyncExternalStore } from 'react'

export const themeModes = ['system', 'light', 'dark'] as const
export type ThemeMode = typeof themeModes[number]
export type ResolvedTheme = Exclude<ThemeMode, 'system'>
export const accentColors = ['blue', 'purple', 'pink', 'orange', 'green', 'graphite'] as const
export type AccentColor = typeof accentColors[number]
export const themeStorageKeys = { mode: 'solum.theme', accent: 'solum.accent' } as const
export const colorSchemeQuery = '(prefers-color-scheme: dark)'
export const accentMetadata = {
  blue: { label: 'Blue', light: '#007AFF', dark: '#0A84FF', contrast: '#FFFFFF', darkContrast: '#FFFFFF' },
  purple: { label: 'Purple', light: '#9F42D4', dark: '#BF5AF2', contrast: '#FFFFFF', darkContrast: '#FFFFFF' },
  pink: { label: 'Pink', light: '#E52550', dark: '#FF375F', contrast: '#FFFFFF', darkContrast: '#FFFFFF' },
  orange: { label: 'Orange', light: '#E67E00', dark: '#FF9F0A', contrast: '#FFFFFF', darkContrast: '#1A1200' },
  green: { label: 'Green', light: '#24A148', dark: '#30D158', contrast: '#FFFFFF', darkContrast: '#041D0B' },
  graphite: { label: 'Graphite', light: '#5C5C62', dark: '#8E8E93', contrast: '#FFFFFF', darkContrast: '#FFFFFF' },
} as const
export const appearanceTokens = {
  light: {
    'bg-canvas': '#F6F6F8', 'bg-elevated': '#FFFFFF',
    'surface-sidebar': 'rgba(244, 244, 247, 0.86)', 'surface-toolbar': 'rgba(255, 255, 255, 0.82)',
    'surface-inspector': 'rgba(250, 250, 252, 0.90)', 'label-primary': '#18181B',
    'label-secondary': 'rgba(24, 24, 27, 0.62)', 'label-tertiary': 'rgba(24, 24, 27, 0.42)',
    separator: 'rgba(24, 24, 27, 0.08)', 'fill-subtle': 'rgba(24, 24, 27, 0.042)',
    success: '#16A34A', warning: '#D97706', destructive: '#DC2626',
  },
  dark: {
    'bg-canvas': '#111113', 'bg-elevated': '#1A1A1E',
    'surface-sidebar': 'rgba(22, 22, 26, 0.88)', 'surface-toolbar': 'rgba(18, 18, 21, 0.84)',
    'surface-inspector': 'rgba(21, 21, 25, 0.92)', 'label-primary': '#F4F4F6',
    'label-secondary': 'rgba(244, 244, 246, 0.64)', 'label-tertiary': 'rgba(244, 244, 246, 0.40)',
    separator: 'rgba(255, 255, 255, 0.085)', 'fill-subtle': 'rgba(255, 255, 255, 0.055)',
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
