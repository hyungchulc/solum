import { useSyncExternalStore } from 'react'
import type { LanguagePreference, SolumSettings } from '../../../../packages/core/src/types'
import { en, type MessageKey } from './locales/en'
import { ko } from './locales/ko'

export type { MessageKey }
export const SUPPORTED_LOCALES = ['en', 'ko'] as const
export type SupportedLocale = typeof SUPPORTED_LOCALES[number]
export const LANGUAGE_OPTIONS = [
  { value: 'system', label: { en: 'System language', ko: '시스템 언어' } },
  { value: 'en', label: { en: 'English', ko: 'English' } },
  { value: 'ko', label: { en: '한국어', ko: '한국어' } },
] as const
export const RTL_LOCALES: readonly string[] = ['ar', 'fa', 'he', 'ur']
export const languageStorageKey = 'solum.language'

export function resolveLocale(preference: LanguagePreference, navigatorLanguages: readonly string[] = []): SupportedLocale {
  if (preference === 'en' || preference === 'ko') return preference
  if (preference !== 'system') return 'en'
  for (const tag of navigatorLanguages) {
    const base = tag.toLowerCase().split('-')[0]
    if (base === 'en' || base === 'ko') return base
  }
  return 'en'
}

export function translate(locale: SupportedLocale, key: MessageKey, params: Record<string, string | number> = {}): string {
  const messages: Partial<Record<MessageKey, string>> = locale === 'ko' ? ko : en
  const message = messages[key] || en[key] || key
  return message.replace(/\{(\w+)\}/g, (token, name: string) => Object.hasOwn(params, name) ? String(params[name]) : token)
}
const intlLocale = (locale: SupportedLocale) => locale === 'ko' ? 'ko-KR' : 'en-US'
export const formatDate = (locale: SupportedLocale, value: string | number | Date) => new Intl.DateTimeFormat(intlLocale(locale), { year: 'numeric', month: 'short', day: 'numeric' }).format(new Date(value))
export const formatNumber = (locale: SupportedLocale, value: number) => new Intl.NumberFormat(intlLocale(locale)).format(value)
export const formatCurrency = (locale: SupportedLocale, value: number, currency = 'USD') => new Intl.NumberFormat(intlLocale(locale), { style: 'currency', currency }).format(value)

interface I18nEnvironment {
  storage: Pick<Storage, 'getItem' | 'setItem'>
  root: Pick<HTMLElement, 'setAttribute'>
  languages: () => readonly string[]
  events?: Pick<Window, 'addEventListener' | 'removeEventListener'>
}
const preferenceOf = (value: unknown): LanguagePreference => value === 'en' || value === 'ko' || value === 'system' ? value : value == null ? 'system' : 'en'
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
