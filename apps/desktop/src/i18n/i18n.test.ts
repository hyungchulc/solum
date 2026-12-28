// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { en, type MessageKey } from './locales/en'
import { ko } from './locales/ko'
import { createI18nController, formatCurrency, formatDate, formatNumber, LANGUAGE_OPTIONS, languageStorageKey, resolveLocale, SUPPORTED_LOCALES, translate } from './index'

const placeholders = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
describe('translation catalogs', () => {
  it('has exactly the English keys, non-empty translations and matching placeholders in Korean', () => {
    expect(Object.keys(ko).sort()).toEqual(Object.keys(en).sort())
    for (const key of Object.keys(en) as MessageKey[]) {
      expect(en[key].trim(),key).not.toBe('')
      expect(ko[key].trim(),key).not.toBe('')
      expect(placeholders(ko[key]),key).toEqual(placeholders(en[key]))
    }
  })
  it('interpolates params and falls back to English for a missing translation', () => {
    expect(translate('ko','Remove {item}',{item:'Private Notes'})).toBe('Private Notes 삭제')
    expect(translate('en','Reset {section}?',{section:'Models'})).toBe('Reset Models?')
    const dictionary: Partial<Record<MessageKey,string>> = ko
    const original = dictionary.Settings
    delete dictionary.Settings
    try { expect(translate('ko','Settings')).toBe('Settings') }
    finally { dictionary.Settings = original }
  })
  it('lists system first followed by the native language names', () => {
    expect(SUPPORTED_LOCALES).toEqual(['en','ko'])
    expect(LANGUAGE_OPTIONS.map(option=>option.value)).toEqual(['system','en','ko'])
    expect(LANGUAGE_OPTIONS[1].label.ko).toBe('English')
    expect(LANGUAGE_OPTIONS[2].label.en).toBe('한국어')
  })
})

describe('locale resolution', () => {
  it.each([
    [['ko-KR'],'ko'], [['en-US'],'en'], [['en-GB'],'en'], [['KO-kr'],'ko'],
    [['fr-FR','ko-KR'],'ko'], [['fr-FR','de-DE'],'en'], [['ja-JP'],'en'], [[], 'en'],
    [['ko','en-US'],'ko'], [['en','ko-KR'],'en'],
  ] as const)('resolves system languages %j to %s', (languages,locale) => {
    expect(resolveLocale('system',languages)).toBe(locale)
  })
  it('explicit choices override OS and unsupported preferences fall back to English', () => {
    expect(resolveLocale('en',['ko-KR'])).toBe('en')
    expect(resolveLocale('ko',['en-US'])).toBe('ko')
    expect(resolveLocale('fr' as never,['ko-KR'])).toBe('en')
  })
  it('formats dates, currency, and numbers for each locale', () => {
    expect(formatNumber('en',1234.5)).toBe('1,234.5')
    expect(formatCurrency('en',12.5,'USD')).toBe('$12.50')
    expect(formatCurrency('ko',1200,'KRW')).toBe('₩1,200')
    expect(formatDate('ko',new Date(2026,11,28))).toContain('2026년')
    expect(formatDate('en',new Date(2026,11,28))).toBe('Dec 28, 2026')
  })
})

describe('i18n controller', () => {
  it('persists choices, updates document semantics, responds to system and cross-window changes, and disposes', () => {
    const values = new Map<string,string>(), root = document.createElement('html'), events = new EventTarget()
    let languages = ['ko-KR']
    const controller = createI18nController({ root, storage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>{values.set(key,value)}}, languages:()=>languages, events:events as Window })
    expect(controller.getSnapshot()).toEqual({preference:'system',locale:'ko'})
    expect(root.lang).toBe('ko'); expect(root.dir).toBe('ltr')
    controller.setPreference('en'); expect(values.get(languageStorageKey)).toBe('en')
    languages=['ko']; events.dispatchEvent(new Event('languagechange')); expect(root.lang).toBe('en')
    controller.setPreference('system'); expect(root.lang).toBe('ko')
    languages=['ja-JP']; events.dispatchEvent(new Event('languagechange')); expect(root.lang).toBe('en')
    values.set(languageStorageKey,'ko'); events.dispatchEvent(new StorageEvent('storage',{key:languageStorageKey})); expect(root.lang).toBe('ko')
    controller.dispose(); values.set(languageStorageKey,'en'); events.dispatchEvent(new StorageEvent('storage',{key:languageStorageKey})); expect(root.lang).toBe('ko')
  })
  it('works when localStorage is unavailable', () => {
    const root=document.createElement('html')
    const controller=createI18nController({root,languages:()=>[],storage:{getItem(){throw Error('blocked')},setItem(){throw Error('blocked')}}})
    controller.setPreference('ko'); expect(root.lang).toBe('ko'); controller.dispose()
  })
})

it('falls back to English for a corrupt saved preference even on a Korean OS', () => {
  const root = document.createElement('html')
  const controller = createI18nController({ root, languages: () => ['ko-KR'], storage: { getItem: () => 'unsupported', setItem: () => {} } })
  expect(controller.getSnapshot().locale).toBe('en')
  controller.setPreference('unsupported' as never)
  expect(root.lang).toBe('en')
  controller.dispose()
})
