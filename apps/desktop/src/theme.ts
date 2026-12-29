import type { DensityMode, ReducedMotionPreference, SolumSettings, TextSize } from '../../../packages/core/src/types'
import { useSyncExternalStore } from 'react'

export const themeModes = ['system', 'light', 'dark'] as const
export type ThemeMode = typeof themeModes[number]
export type ResolvedTheme = Exclude<ThemeMode, 'system'>
export const accentColors = ['blue', 'purple', 'pink', 'orange', 'green', 'graphite'] as const
export type AccentColor = typeof accentColors[number]
export const themeStorageKeys = { mode: 'solum.theme', accent: 'solum.accent', density: 'solum.density', reducedMotion: 'solum.reducedMotion', highContrast: 'solum.highContrast', textSize: 'solum.textSize' } as const
export const textSizes = ['default', 'large', 'larger'] as const
export const reducedMotionModes = ['system', 'on', 'off'] as const
export const colorSchemeQuery = '(prefers-color-scheme: dark)'
export const accentMetadata = {
  blue: { label: 'Blue', light: '#2563EB', dark: '#4D8BFF', contrast: '#FFFFFF', darkContrast: '#FFFFFF' },
  purple: { label: 'Purple', light: '#7C3AED', dark: '#A78BFA', contrast: '#FFFFFF', darkContrast: '#161124' },
  pink: { label: 'Pink', light: '#D93860', dark: '#F47296', contrast: '#FFFFFF', darkContrast: '#240911' },
  orange: { label: 'Orange', light: '#C96A2B', dark: '#E08A4B', contrast: '#FFFFFF', darkContrast: '#1E1107' },
  green: { label: 'Green', light: '#1F8A4C', dark: '#4ADE80', contrast: '#FFFFFF', darkContrast: '#062111' },
  graphite: { label: 'Graphite', light: '#1A1918', dark: '#EDEDEF', contrast: '#FFFFFF', darkContrast: '#141416' },
} as const
export const appearanceTokens = {
  light: {
    'bg-canvas': '#FAF9F6', 'bg-elevated': '#FFFFFF',
    'surface-sidebar': 'rgba(243, 242, 237, 0.90)', 'surface-toolbar': 'rgba(250, 249, 246, 0.86)',
    'surface-inspector': 'rgba(247, 246, 242, 0.92)', 'label-primary': '#1A1918',
    'label-secondary': 'rgba(26, 25, 24, 0.62)', 'label-tertiary': 'rgba(26, 25, 24, 0.42)',
    separator: 'rgba(26, 25, 24, 0.08)', 'fill-subtle': 'rgba(26, 25, 24, 0.045)',
    success: '#1F8A4C', warning: '#C47A12', destructive: '#C93B3B',
  },
  dark: {
    'bg-canvas': '#18181A', 'bg-elevated': '#202023',
    'surface-sidebar': 'rgba(19, 19, 20, 0.92)', 'surface-toolbar': 'rgba(24, 24, 26, 0.86)',
    'surface-inspector': 'rgba(21, 21, 23, 0.94)', 'label-primary': '#EDEDEF',
    'label-secondary': 'rgba(237, 237, 239, 0.60)', 'label-tertiary': 'rgba(237, 237, 239, 0.38)',
    separator: 'rgba(255, 255, 255, 0.08)', 'fill-subtle': 'rgba(255, 255, 255, 0.05)',
    success: '#34C759', warning: '#E5A024', destructive: '#E5534B',
  },
} as const

export const isThemeMode = (value: unknown): value is ThemeMode => themeModes.includes(value as ThemeMode)
/** Token overrides for Increase contrast. The same values as in index.css. */
export const highContrastTokens = {
  light: { 'label-secondary': 'rgba(26, 25, 24, 0.82)', 'label-tertiary': 'rgba(26, 25, 24, 0.66)', separator: 'rgba(26, 25, 24, 0.26)', 'fill-subtle': 'rgba(26, 25, 24, 0.08)', 'fill-active': 'rgba(26, 25, 24, 0.14)' },
  dark: { 'label-secondary': 'rgba(237, 237, 239, 0.82)', 'label-tertiary': 'rgba(237, 237, 239, 0.66)', separator: 'rgba(255, 255, 255, 0.26)', 'fill-subtle': 'rgba(255, 255, 255, 0.09)', 'fill-active': 'rgba(255, 255, 255, 0.15)' },
} as const

/** The same factors as --text-scale in index.css. SVG charts size their text in JS, so they read this. */
export const textScaleFactors: Record<TextSize, number> = { default: 1, large: 1.15, larger: 1.3 }
export const textScaleOf = (size: TextSize): number => textScaleFactors[size] ?? 1
export const isTextSize = (value: unknown): value is TextSize => textSizes.includes(value as TextSize)
export const isReducedMotionMode = (value: unknown): value is ReducedMotionPreference => reducedMotionModes.includes(value as ReducedMotionPreference)
export const isAccentColor = (value: unknown): value is AccentColor => accentColors.includes(value as AccentColor)
export const resolveTheme = (mode: ThemeMode, prefersDark: boolean): ResolvedTheme => mode === 'system' ? prefersDark ? 'dark' : 'light' : mode
export function resolveTokens(theme: ResolvedTheme, accent: AccentColor) {
  const color = accentMetadata[accent]
  return { ...appearanceTokens[theme], accent: color[theme],
    'accent-hover': `color-mix(in srgb, ${color[theme]}, ${theme === 'dark' ? 'white' : 'black'} 12%)`,
    'accent-soft': `color-mix(in srgb, ${color[theme]} 12%, transparent)`,
    'accent-contrast': theme === 'dark' ? color.darkContrast : color.contrast }
}

export interface ThemeState { mode: ThemeMode; accent: AccentColor; resolved: ResolvedTheme; density: DensityMode; reducedMotion: ReducedMotionPreference; highContrast: boolean; textSize: TextSize }
// Dependencies are injectable so persistence and OS changes can be tested without a browser.
export interface ThemeEnvironment {
  storage: Pick<Storage, 'getItem' | 'setItem'>
  root: Pick<HTMLElement, 'setAttribute'>
  media: Pick<MediaQueryList, 'matches' | 'addEventListener' | 'removeEventListener'>
  events?: Pick<Window, 'addEventListener' | 'removeEventListener'>
}
const densityOf = (value: unknown): DensityMode => value === 'compact' || value === 'spacious' ? value : 'comfortable'
// Saved values of older versions were true or false; false followed the system setting.
const motionOf = (value: unknown): ReducedMotionPreference => value === 'on' || value === 'true' ? 'on' : value === 'off' ? 'off' : 'system'
export function createThemeController({ storage, root, media, events }: ThemeEnvironment) {
  const read = (key: string) => { try { return storage.getItem(key) } catch { return null } }
  const write = (key: string, value: string) => { try { storage.setItem(key, value) } catch { /* In-memory appearance still works. */ } }
  const savedMode = read(themeStorageKeys.mode), savedAccent = read(themeStorageKeys.accent)
  const sizeOf = (value: unknown): TextSize => isTextSize(value) ? value : 'default'
  let state: ThemeState = { mode: isThemeMode(savedMode) ? savedMode : 'system', accent: isAccentColor(savedAccent) ? savedAccent : 'blue', resolved: 'light', density: densityOf(read(themeStorageKeys.density)), reducedMotion: motionOf(read(themeStorageKeys.reducedMotion)), highContrast: read(themeStorageKeys.highContrast) === 'true', textSize: sizeOf(read(themeStorageKeys.textSize)) }
  const listeners = new Set<() => void>()
  const apply = () => {
    state = { ...state, resolved: resolveTheme(state.mode, media.matches) }
    root.setAttribute('data-theme', state.resolved)
    root.setAttribute('data-accent', state.accent)
    root.setAttribute('data-density', state.density)
    root.setAttribute('data-reduced-motion', state.reducedMotion)
    root.setAttribute('data-contrast', state.highContrast ? 'more' : 'normal')
    root.setAttribute('data-text-size', state.textSize)
    listeners.forEach(listener => listener())
  }
  const onSystemChange = () => { if (state.mode === 'system') apply() }
  const onStorage = (event: StorageEvent) => {
    if (Object.values(themeStorageKeys).includes(event.key as typeof themeStorageKeys[keyof typeof themeStorageKeys]) || event.key === null) {
      const mode = read(themeStorageKeys.mode), accent = read(themeStorageKeys.accent)
      state = { ...state, mode: isThemeMode(mode) ? mode : 'system', accent: isAccentColor(accent) ? accent : 'blue', density: densityOf(read(themeStorageKeys.density)), reducedMotion: motionOf(read(themeStorageKeys.reducedMotion)), highContrast: read(themeStorageKeys.highContrast) === 'true', textSize: sizeOf(read(themeStorageKeys.textSize)) }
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
    setDensity(density: DensityMode) { state = { ...state, density: densityOf(density) }; write(themeStorageKeys.density, state.density); apply() },
    setReducedMotion(reducedMotion: ReducedMotionPreference) { if (!isReducedMotionMode(reducedMotion)) return; state = { ...state, reducedMotion }; write(themeStorageKeys.reducedMotion, reducedMotion); apply() },
    setHighContrast(highContrast: boolean) { state = { ...state, highContrast: !!highContrast }; write(themeStorageKeys.highContrast, String(state.highContrast)); apply() },
    setTextSize(textSize: TextSize) { if (!isTextSize(textSize)) return; state = { ...state, textSize }; write(themeStorageKeys.textSize, textSize); apply() },
    syncFromSettings(appearance: SolumSettings['appearance']) {
      state = { ...state, mode: appearance.theme, accent: appearance.accent, density: appearance.density, reducedMotion: motionOf(appearance.reducedMotion), highContrast: appearance.highContrast, textSize: sizeOf(appearance.textSize) }
      write(themeStorageKeys.mode, state.mode); write(themeStorageKeys.accent, state.accent)
      write(themeStorageKeys.density, state.density); write(themeStorageKeys.reducedMotion, state.reducedMotion); write(themeStorageKeys.highContrast, String(state.highContrast)); write(themeStorageKeys.textSize, state.textSize); apply()
    },
    dispose() { media.removeEventListener('change', onSystemChange); events?.removeEventListener('storage', onStorage); listeners.clear() },
  }
}
let controller: ReturnType<typeof createThemeController> | undefined
export function initializeTheme() {
  if (!controller) {
    // Access to localStorage itself can throw in restricted webviews.
    let storage: ThemeEnvironment['storage']
    try { storage = window.localStorage } catch { storage = { getItem: () => null, setItem: () => {} } }
    // A webview or a test without matchMedia still gets a controller; the system theme then reads as light.
    const media: ThemeEnvironment['media'] = typeof window.matchMedia === 'function'
      ? window.matchMedia(colorSchemeQuery)
      : { matches: false, addEventListener: () => {}, removeEventListener: () => {} }
    controller = createThemeController({ storage, root: document.documentElement, media, events: window })
  }
  return controller
}
export function useTheme() {
  const theme = initializeTheme()
  const state = useSyncExternalStore(theme.subscribe, theme.getSnapshot)
  return { ...state, setMode: theme.setMode, setAccent: theme.setAccent, setDensity: theme.setDensity, setReducedMotion: theme.setReducedMotion, setHighContrast: theme.setHighContrast, setTextSize: theme.setTextSize, syncFromSettings: theme.syncFromSettings }
}
