import { useSyncExternalStore } from 'react'
import { LANGUAGES, type Language } from '../../../../packages/core/src/languages'
import type { LanguagePreference, SolumSettings } from '../../../../packages/core/src/types'
import { en, type MessageKey } from './locales/en'
import { ja } from './locales/ja'
import { ko } from './locales/ko'

export type { MessageKey }
export type SupportedLocale = Language
export const SUPPORTED_LOCALES = LANGUAGES
/** `name` is what the language calls itself. `intl` decides how dates and numbers look. */
export const LOCALES: Record<SupportedLocale, { name: string; intl: string; messages: Record<MessageKey, string> }> = {
  en: { name: 'English', intl: 'en-US', messages: en },
  ko: { name: '한국어', intl: 'ko-KR', messages: ko },
  ja: { name: '日本語', intl: 'ja-JP', messages: ja },
}
export const RTL_LOCALES: readonly string[] = ['ar', 'fa', 'he', 'ur']
export const languageStorageKey = 'solum.language'

const isLocale = (value: unknown): value is SupportedLocale => (LANGUAGES as readonly unknown[]).includes(value)

/** The app's language for one of the system. The script counts too: zh-TW is written like zh-Hant, not like zh-Hans. */
function localeFor(tag: string, supported: readonly string[]): string | undefined {
  try {
    const { language, script } = new Intl.Locale(tag).maximize()
    return supported.find(locale => locale === language || locale === `${language}-${script}`)
  } catch { return undefined }
}
export function firstSupported(navigatorLanguages: readonly string[], supported: readonly string[] = LANGUAGES) {
  for (const tag of navigatorLanguages) {
    const locale = localeFor(tag, supported)
    if (locale) return locale
  }
  return undefined
}

export function resolveLocale(preference: LanguagePreference, navigatorLanguages: readonly string[] = []): SupportedLocale {
  const locale = preference === 'system' ? firstSupported(navigatorLanguages) : preference
  return isLocale(locale) ? locale : 'en'
}

export function translate(locale: SupportedLocale, key: MessageKey, params: Record<string, string | number> = {}): string {
  const message = LOCALES[locale].messages[key] || en[key] || key
  return message.replace(/\{(\w+)\}/g, (token, name: string) => Object.hasOwn(params, name) ? String(params[name]) : token)
}
/** For everything of `Intl`, so that dates and numbers follow the language of the app. */
export const intlLocale = (locale: SupportedLocale) => LOCALES[locale].intl
export const formatDate = (locale: SupportedLocale, value: string | number | Date) => new Intl.DateTimeFormat(intlLocale(locale), { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(value))
/** Without the year, for something near. */
export const formatMoment = (locale: SupportedLocale, value: string) => new Date(value).toLocaleString(intlLocale(locale), { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
export const formatNumber = (locale: SupportedLocale, value: number) => new Intl.NumberFormat(intlLocale(locale)).format(value)
/** Whole seconds up to a minute, and whole minutes after that. */
export const formatElapsed = (locale: SupportedLocale, seconds: number) => new Intl.NumberFormat(intlLocale(locale), { style: 'unit', unit: seconds < 60 ? 'second' : 'minute', unitDisplay: 'long' }).format(seconds < 60 ? seconds : Math.floor(seconds / 60))
export const formatCurrency = (locale: SupportedLocale, value: number, currency = 'USD') => new Intl.NumberFormat(intlLocale(locale), { style: 'currency', currency }).format(value)

interface I18nEnvironment {
  storage: Pick<Storage, 'getItem' | 'setItem'>
  root: Pick<HTMLElement, 'setAttribute'>
  languages: () => readonly string[]
  events?: Pick<Window, 'addEventListener' | 'removeEventListener'>
}
const preferenceOf = (value: unknown): LanguagePreference => value === 'system' || isLocale(value) ? value : value == null ? 'system' : 'en'
export function createI18nController({ storage, root, languages, events }: I18nEnvironment) {
  const read = () => { try { return preferenceOf(storage.getItem(languageStorageKey)) } catch { return 'system' as const } }
  let state = { preference: read(), locale: 'en' as SupportedLocale }
  const listeners = new Set<() => void>()
  const apply = () => {
    state = { ...state, locale: resolveLocale(state.preference, languages()) }
    root.setAttribute('lang', state.locale)
    root.setAttribute('dir', RTL_LOCALES.includes(state.locale) ? 'rtl' : 'ltr')
    listeners.forEach(listener => listener())
  }
  const setPreference = (preference: LanguagePreference) => {
    state = { ...state, preference: preferenceOf(preference) }
    try { storage.setItem(languageStorageKey, state.preference) } catch { /* Language still works in memory. */ }
    apply()
  }
  const onLanguage = () => { if (state.preference === 'system') apply() }
  const onStorage = (event: StorageEvent) => {
    if (event.key === languageStorageKey || event.key === null) { state = { ...state, preference: read() }; apply() }
  }
  events?.addEventListener('languagechange', onLanguage)
  events?.addEventListener('storage', onStorage)
  apply()
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    setPreference,
    syncFromSettings(general: SolumSettings['general']) { setPreference(general.language) },
    dispose() { events?.removeEventListener('languagechange', onLanguage); events?.removeEventListener('storage', onStorage); listeners.clear() },
  }
}
let controller: ReturnType<typeof createI18nController> | undefined
export function initializeI18n() {
  if (!controller) {
    let storage: I18nEnvironment['storage']
    try { storage = window.localStorage } catch { storage = { getItem: () => null, setItem: () => {} } }
    controller = createI18nController({ storage, root: document.documentElement, languages: () => navigator.languages, events: window })
  }
  return controller
}
export function useI18n() {
  const i18n = initializeI18n()
  const state = useSyncExternalStore(i18n.subscribe, i18n.getSnapshot)
  return { ...state, setPreference: i18n.setPreference, syncFromSettings: i18n.syncFromSettings,
    t: (key: MessageKey, params?: Record<string, string | number>) => translate(state.locale, key, params) }
}
