import { createContext, useContext, useSyncExternalStore } from 'react'
import { LANGUAGES, languageFor, type Language } from '../../../../packages/core/src/languages'
import type { LanguagePreference, SolumSettings } from '../../../../packages/core/src/types'
import { en, type MessageKey } from './locales/en'
import { ja } from './locales/ja'
import { ko } from './locales/ko'

export type { MessageKey }
export type SupportedLocale = Language
export const SUPPORTED_LOCALES = LANGUAGES
/** A language that is loaded later can lack texts, so that a change does not have to write all of them. They are shown in English. */
export type Catalog = Partial<Record<MessageKey, string>>
/** The same as it is in its file. It may have a text that English has no longer, so that one who changes an English text need not touch it. */
export type LoadedTexts = Record<string, string>
interface Locale {
  /** What the language calls itself. */
  name: string
  /** Decides how dates and numbers look. */
  intl: string
  /** Absent until `load` has brought them. */
  messages?: Catalog
  load?: () => Promise<Catalog>
}
export const LOCALES: Record<SupportedLocale, Locale> = {
  en: { name: 'English', intl: 'en-US', messages: en },
  ko: { name: '한국어', intl: 'ko-KR', messages: ko },
  ja: { name: '日本語', intl: 'ja-JP', messages: ja },
  'zh-Hans': { name: '简体中文', intl: 'zh-CN', load: async () => (await import('./locales/zh-Hans')).zhHans },
  'zh-Hant': { name: '繁體中文', intl: 'zh-TW', load: async () => (await import('./locales/zh-Hant')).zhHant },
  // `es` alone means the same to Intl. With the region it is the one of SPOKEN, as for the others.
  es: { name: 'Español', intl: 'es-ES', load: async () => (await import('./locales/es')).es },
  'pt-BR': { name: 'Português (Brasil)', intl: 'pt-BR', load: async () => (await import('./locales/pt-BR')).ptBR },
  fr: { name: 'Français', intl: 'fr-FR', load: async () => (await import('./locales/fr')).fr },
  de: { name: 'Deutsch', intl: 'de-DE', load: async () => (await import('./locales/de')).de },
  sv: { name: 'Svenska', intl: 'sv-SE', load: async () => (await import('./locales/sv')).sv },
}
export const RTL_LOCALES: readonly string[] = ['ar', 'fa', 'he', 'ur']
export const languageStorageKey = 'solum.language'

const isLocale = (value: unknown): value is SupportedLocale => (LANGUAGES as readonly unknown[]).includes(value)

export function firstSupported(navigatorLanguages: readonly string[], supported: readonly string[] = LANGUAGES) {
  for (const tag of navigatorLanguages) {
    const locale = languageFor(tag, supported)
    if (locale) return locale
  }
  return undefined
}

export function resolveLocale(preference: LanguagePreference, navigatorLanguages: readonly string[] = []): SupportedLocale {
  const locale = preference === 'system' ? firstSupported(navigatorLanguages) : preference
  return isLocale(locale) ? locale : 'en'
}

export function translate(locale: SupportedLocale, key: MessageKey, params: Record<string, string | number> = {}): string {
  const message = LOCALES[locale].messages?.[key] || en[key] || key
  return message.replace(/\{(\w+)\}/g, (token, name: string) => Object.hasOwn(params, name) ? String(params[name]) : token)
}
/** For everything of `Intl`, so that dates and numbers follow the language of the app. */
export const intlLocale = (locale: SupportedLocale) => LOCALES[locale].intl
/** Nothing for a date that cannot be read, because `Intl` throws then. */
export const formatDate = (locale: SupportedLocale, value: string | number | Date) => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(intlLocale(locale), { year: 'numeric', month: 'short', day: 'numeric' }).format(date)
}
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
  let disposed = false
  // `locale` is the language that is shown. It becomes the chosen one when its texts are there, and that draws the whole app again.
  const apply = () => {
    const chosen = resolveLocale(state.preference, languages()), { messages, load } = LOCALES[chosen]
    state = { ...state, locale: messages ? chosen : 'en' }
    if (!messages && load) void load().then(loaded => { LOCALES[chosen].messages = loaded; if (!disposed) apply() }, () => { /* It stays in English. */ })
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
    dispose() { disposed = true; events?.removeEventListener('languagechange', onLanguage); events?.removeEventListener('storage', onStorage); listeners.clear() },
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
/** For what answers a message: everything in it is in the language of the message. */
export const MessageLanguage = createContext<SupportedLocale | undefined>(undefined)
export function useI18n() {
  const i18n = initializeI18n(), said = useContext(MessageLanguage)
  const state = useSyncExternalStore(i18n.subscribe, i18n.getSnapshot), locale = said ?? state.locale
  return { ...state, locale, setPreference: i18n.setPreference, syncFromSettings: i18n.syncFromSettings,
    t: (key: MessageKey, params?: Record<string, string | number>) => translate(locale, key, params) }
}
