// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { en, type MessageKey } from './locales/en'
import { ja } from './locales/ja'
import { ko } from './locales/ko'
import { ONLY_TEXT_HERE } from '../../../../packages/core/src/adapters/channelAttachments'
import { createI18nController, formatCurrency, formatDate, firstSupported, formatNumber, intlLocale, languageStorageKey, LOCALES, resolveLocale, SUPPORTED_LOCALES, translate } from './index'

const placeholders = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
const loaded = SUPPORTED_LOCALES.filter(locale => !['en', 'ko', 'ja'].includes(locale))
describe('translation catalogs', () => {
  it.each([['en', en], ['ko', ko], ['ja', ja]] as const)('has exactly the English keys, non-empty translations and matching placeholders in %s', (locale, messages: Record<MessageKey, string>) => {
    expect(LOCALES[locale].messages).toBe(messages)
    expect(Object.keys(messages).sort()).toEqual(Object.keys(en).sort())
    for (const key of Object.keys(en) as MessageKey[]) {
      expect(messages[key].trim(), key).not.toBe('')
      expect(placeholders(messages[key]), key).toEqual(placeholders(en[key]))
    }
  })
  // They may lack texts, and keep one that English has no longer until the next import. scripts/translations.mjs --check lists what is missing.
  it.each(loaded)('has no empty text and matching placeholders in %s', async locale => {
    const messages = Object.entries(await LOCALES[locale].load!()).filter(([key]) => Object.hasOwn(en, key))
    expect(messages.length).toBeGreaterThan(Object.keys(en).length / 2)
    for (const [key, text] of messages) {
      expect(text.trim(), key).not.toBe('')
      expect(placeholders(text), key).toEqual(placeholders(en[key as MessageKey]))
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
  it.each(['en', 'ko', 'ja'] as const)('has the sentence that solumd itself writes into a chat with the same words in %s', locale => {
    expect(translate(locale, ONLY_TEXT_HERE.en as MessageKey)).toBe(ONLY_TEXT_HERE[locale])
  })
  it('explains no setting with a zero code', () => {
    // A switch, a choice or a field with a unit says it; nobody has to know that 0 means off or always.
    const zero = /\b0\s+(means|tells|keeps|turns|leaves)\b|\bfrom 0 to 23\b/i
    expect(Object.keys(en).filter(key => zero.test(key) || zero.test(en[key as MessageKey]))).toEqual([])
  })
  it('gives Quick note the same name in each language, in Settings, Help and the shortcuts', async () => {
    for (const locale of SUPPORTED_LOCALES) {
      const messages: Partial<Record<MessageKey, string>> = ['en', 'ko', 'ja'].includes(locale) ? LOCALES[locale].messages! : await LOCALES[locale].load!()
      const name = messages['Quick note']?.toLowerCase()
      expect(name, locale).toBeTruthy()
      for (const key of ['Quick note shortcut', 'Global Quick note on this device', 'In Quick note'] as const) expect(messages[key]?.toLowerCase(), `${locale}: ${key}`).toContain(name!)
    }
  })
  it('calls every language by its own name', () => {
    expect(SUPPORTED_LOCALES.map(locale => LOCALES[locale].name)).toEqual(['English', '한국어', '日本語', '简体中文', '繁體中文', 'Español', 'Português (Brasil)', 'Français', 'Deutsch', 'Svenska'])
  })
  it('never says microphone or speech recognition together, in any of the ten languages', async () => {
    const old = 'Solum may not use the microphone or the speech recognition. Allow it in the settings of your computer, and try again.'
    const translations = [
      old,
      'Solum이 마이크나 음성 인식을 사용할 수 없습니다. 컴퓨터 설정에서 허용한 다음 다시 시도하세요.',
      'Solumはマイクまたは音声認識を使用できません。コンピュータの設定で許可してから、もう一度お試しください。',
      'Solum 没有麦克风或语音识别的权限。请在电脑的设置中允许，然后重试。',
      'Solum 沒有使用麥克風或語音辨識的權限。請在電腦的設定中允許，再試一次。',
      'Solum no tiene permiso para usar el micrófono o el reconocimiento de voz. Permítelo en los ajustes de tu equipo e inténtalo de nuevo.',
      'O Solum não tem permissão para usar o microfone ou o reconhecimento de fala. Permita nos ajustes do computador e tente de novo.',
      'Solum n’a pas le droit d’utiliser le microphone ou la reconnaissance vocale. Autorisez-le dans les réglages de votre ordinateur, puis réessayez.',
      'Solum darf das Mikrofon oder die Spracherkennung nicht benutzen. Erlaube es in den Einstellungen deines Computers und versuche es erneut.',
      'Solum får inte använda mikrofonen eller röstigenkänningen. Tillåt det i datorns inställningar och försök igen.',
    ]
    expect(Object.hasOwn(en, old)).toBe(false)
    for (const locale of SUPPORTED_LOCALES) {
      const messages: Record<string, string> = LOCALES[locale].messages ?? await LOCALES[locale].load!()
      expect(Object.hasOwn(messages, old), locale).toBe(false)
      expect(Object.values(messages).filter(text => translations.includes(text)), locale).toEqual([])
    }
  })
  it('names the memory that the nightly run works on in all ten languages', async () => {
    const keys = [
      "Works on Solum's own memory. Your other memories stay as they are.",
      'Works on the connected memory. Your other memories stay as they are.',
      'Solum only reads this memory. Its night work is done elsewhere, and these steps are left out.',
      'The connected memory cannot be reached right now. The night run waits for it.',
    ] as const
    for (const locale of SUPPORTED_LOCALES) {
      const messages = LOCALES[locale].messages ?? await LOCALES[locale].load!()
      for (const key of keys) {
        expect(messages[key], `${locale}: ${key}`).toBeTruthy()
        expect(placeholders(messages[key]!), `${locale}: ${key}`).toEqual(placeholders(key))
      }
    }
  })
  it('names a watch and its silent runs in all ten languages', async () => {
    const keys = [
      'Nothing new',
      'When it tells you',
      'Only when there is something new. A run that finds nothing new stays silent.',
      'Every time it runs, whether or not anything has changed.',
      'Only tell me when something changes',
      'Without this, the job tells you every time it runs, also when little has changed.',
      'Looked once since yesterday, nothing new.',
      'Looked {count} times since yesterday, nothing new.',
    ] as const
    for (const locale of SUPPORTED_LOCALES) {
      const messages = LOCALES[locale].messages ?? await LOCALES[locale].load!()
      for (const key of keys) {
        expect(messages[key], `${locale}: ${key}`).toBeTruthy()
        expect(placeholders(messages[key]!), `${locale}: ${key}`).toEqual(placeholders(key))
      }
    }
  })
})

describe('locale resolution', () => {
  it.each([
    [['ko-KR'],'ko'], [['en-US'],'en'], [['en-GB'],'en'], [['KO-kr'],'ko'],
    [['nb-NO','ko-KR'],'ko'], [['nb-NO','it-IT'],'en'], [['ja-JP'],'ja'], [['th','ja'],'ja'], [['ja-JP','ko-KR','en-US'],'ja'], [['nb-NO','ko-KR','ja-JP'],'ko'], [['en-US','ja-JP'],'en'], [['not a tag','ko'],'ko'], [[], 'en'],
    [['ko','en-US'],'ko'], [['en','ko-KR'],'en'],
    [['fr-CA'],'fr'], [['de-AT','en'],'de'], [['es-MX'],'es'], [['es-419'],'es'], [['pt'],'pt-BR'], [['pt-PT'],'pt-BR'], [['pt-BR'],'pt-BR'], [['sv-SE','ko-KR'],'sv'], [['sv-FI'],'sv'],
    [['zh-CN'],'zh-Hans'], [['zh-SG'],'zh-Hans'], [['zh-TW'],'zh-Hant'], [['zh-HK'],'zh-Hant'], [['zh-MO'],'zh-Hant'],
  ] as const)('resolves system languages %j to %s', (languages,locale) => {
    expect(resolveLocale('system',languages)).toBe(locale)
  })
  it.each([['zh-CN','zh-Hans'],['zh','zh-Hans'],['zh-TW','zh-Hant'],['zh-HK','zh-Hant'],['zh-Hant-CN','zh-Hant'],['sv-FI','sv']])('tells the Chinese scripts apart: %s is %s', (tag, locale) => {
    expect(firstSupported([tag], ['en','zh-Hans','zh-Hant','sv'])).toBe(locale)
  })
  it('explicit choices override OS and unsupported preferences fall back to English', () => {
    expect(resolveLocale('en',['ko-KR'])).toBe('en')
    expect(resolveLocale('ko',['en-US'])).toBe('ko')
    expect(resolveLocale('it' as never,['ko-KR'])).toBe('en')
  })
  it('formats dates, currency, and numbers for each locale', () => {
    expect(formatNumber('en',1234.5)).toBe('1,234.5')
    expect(formatCurrency('en',12.5,'USD')).toBe('$12.50')
    expect(formatCurrency('ko',1200,'KRW')).toBe('₩1,200')
    expect(formatDate('ko',new Date(2026,11,28))).toContain('2026년')
    expect(formatDate('ja',new Date(2026,11,28))).toBe('2026年12月28日')
    expect(formatCurrency('ja',1200,'JPY')).toBe('￥1,200')
    expect(formatDate('en',new Date(2026,11,28))).toBe('Dec 28, 2026')
    expect(formatDate('en','not a date')).toBe('')
    expect(formatDate('de',new Date(2026,11,28))).toBe('28. Dez. 2026')
    expect(formatDate('zh-Hans',new Date(2026,11,28))).toBe('2026年12月28日')
    expect(formatNumber('de',1234.5)).toBe('1.234,5')
    expect(formatDate('sv',new Date(2026,11,28))).toBe('28 dec. 2026')
    expect(formatNumber('sv',1234.5)).toBe('1\u00a0234,5')
    expect(formatNumber('pt-BR',1234.5)).toBe('1.234,5')
    expect(SUPPORTED_LOCALES.map(intlLocale)).toEqual(['en-US','ko-KR','ja-JP','zh-CN','zh-TW','es-ES','pt-BR','fr-FR','de-DE','sv-SE'])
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
    languages=['ja-JP']; events.dispatchEvent(new Event('languagechange')); expect(root.lang).toBe('ja')
    languages=['it-IT']; events.dispatchEvent(new Event('languagechange')); expect(root.lang).toBe('en')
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

describe('a language that is loaded when it is chosen', () => {
  const german = LOCALES.de
  const plain = { getItem: () => null, setItem: () => {} }
  afterEach(() => { LOCALES.de = german; vi.restoreAllMocks() })

  it('is in English until its texts are there, and then draws everything again', async () => {
    let arrive!: (catalog: Partial<Record<MessageKey, string>>) => void
    const load = vi.fn(() => new Promise<Partial<Record<MessageKey, string>>>(resolve => { arrive = resolve }))
    LOCALES.de = { name: 'Deutsch', intl: 'de-DE', load }
    const root = document.createElement('html'), drawn = vi.fn()
    const controller = createI18nController({ root, storage: plain, languages: () => ['ko-KR'] })
    expect(load).not.toHaveBeenCalled()
    controller.subscribe(drawn)
    controller.setPreference('de')
    expect(controller.getSnapshot()).toEqual({ preference: 'de', locale: 'en' })
    expect(root.lang).toBe('en')
    expect(translate('de', 'Settings')).toBe('Settings')
    drawn.mockClear()

    arrive({ Settings: 'Einstellungen', 'Remove {item}': '{item} entfernen' })
    await vi.waitFor(() => expect(controller.getSnapshot()).toEqual({ preference: 'de', locale: 'de' }))
    expect(drawn).toHaveBeenCalledOnce()
    expect(root.lang).toBe('de')
    expect(translate('de', 'Settings')).toBe('Einstellungen')
    expect(translate('de', 'Remove {item}', { item: 'A' })).toBe('A entfernen')
    expect(translate('de', 'Save')).toBe('Save')

    controller.setPreference('ko'); controller.setPreference('de')
    expect(controller.getSnapshot().locale).toBe('de')
    expect(load).toHaveBeenCalledOnce()
    controller.dispose()
  })
  it('does not come back over a choice that was made in the meantime', async () => {
    let arrive!: (catalog: Partial<Record<MessageKey, string>>) => void
    LOCALES.de = { name: 'Deutsch', intl: 'de-DE', load: () => new Promise(resolve => { arrive = resolve }) }
    const controller = createI18nController({ root: document.createElement('html'), storage: plain, languages: () => ['de-DE'] })
    controller.setPreference('ko')
    arrive({ Settings: 'Einstellungen' })
    await vi.waitFor(() => expect(LOCALES.de.messages).toBeDefined())
    expect(controller.getSnapshot().locale).toBe('ko')
    controller.dispose()
  })
  it('stays in English when its texts cannot be loaded', async () => {
    const load = vi.fn(() => Promise.reject(Error('gone')))
    LOCALES.de = { name: 'Deutsch', intl: 'de-DE', load }
    const controller = createI18nController({ root: document.createElement('html'), storage: plain, languages: () => ['de-DE'] })
    await Promise.allSettled(load.mock.results.map(result => result.value))
    expect(controller.getSnapshot()).toEqual({ preference: 'system', locale: 'en' })
    controller.dispose()
  })
  it.each(loaded)('brings the file of %s', async locale => {
    const root = document.createElement('html')
    const controller = createI18nController({ root, storage: plain, languages: () => [] })
    controller.setPreference(locale)
    await vi.waitFor(() => expect(root.lang).toBe(locale))
    controller.dispose()
  })
})
