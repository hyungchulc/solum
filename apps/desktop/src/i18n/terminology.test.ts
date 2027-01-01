import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { en, type MessageKey } from './locales/en'
import { ko } from './locales/ko'
import { ja } from './locales/ja'
import { termContext, termDebt } from './terminologyExceptions'

type Locale = 'ko' | 'ja'
type Catalog = Readonly<Record<string, string>>
type Rule = { id: string; source: RegExp; forbidden: RegExp }

// Narrow lexical checks, not automatic translation. Other nouns are a documented convention.
const rules: Record<Locale, readonly Rule[]> = {
  ko: [
    { id: 'ko:note', source: /\bnotes?\b/i, forbidden: /노트/ },
    { id: 'ko:record', source: /\brecords?\b/i, forbidden: /레코드/ },
    { id: 'ko:chat', source: /\bchats?\b/i, forbidden: /대화/ },
    { id: 'ko:workspace', source: /\bworkspaces?\b/i, forbidden: /작업공간/ },
    { id: 'ko:memory', source: /\bmemory\b/i, forbidden: /기억(?=[ 을은과이,.]|$)/ },
    { id: 'ko:connector', source: /\bconnectors?\b/i, forbidden: /커넥터/ },
    { id: 'ko:inbox', source: /\binbox\b/i, forbidden: /인박스|받은 편지함/ },
  ],
  ja: [
    { id: 'ja:record', source: /\brecords?\b/i, forbidden: /記録/ },
    { id: 'ja:daily-notes', source: /\bdaily notes?\b/i, forbidden: /デイリーノート/ },
    { id: 'ja:connector', source: /\bconnectors?\b/i, forbidden: /コネクター/ },
  ],
}
const identical: Record<Locale, ReadonlySet<MessageKey>> = {
  ko: new Set(['One DB', 'Node.js', '{name}: {reason}', '{cli}: {problem}', 'Agent Memory Forest', 'Ollama', 'OpenAI', 'Solum Local']),
  ja: new Set(['One DB', 'Node.js', 'Memory Forest', 'Agent Memory Forest', 'LLM Wiki', 'Wiki', 'Ollama', 'OpenAI', 'Solum Local']),
}

function violations(locale: Locale, source: Catalog, translations: Catalog): string[] {
  const failures: string[] = []
  for (const [key, english] of Object.entries(source)) {
    const value = translations[key]
    if (value === undefined) continue // structural coverage belongs to i18n.test.ts
    if (value === english && !identical[locale].has(key as MessageKey)) failures.push(`English-identical: ${key}`)
    for (const rule of rules[locale]) {
      if (!rule.source.test(english) || !rule.forbidden.test(value)) continue
      // A known mixed meaning is allowed. Translation debt is exact, never a wildcard.
      if (termContext[rule.id]?.some(context => context === key)) continue
      if (termDebt[rule.id]?.some(([existingKey, existingValue]) => existingKey === key && existingValue === value)) continue
      failures.push(`${rule.id}: ${key}`)
    }
  }
  return failures
}

describe('terminology consistency', () => {
  it.each([['ko', ko], ['ja', ja]] as const)('does not introduce untranslated values or inconsistent core nouns in %s', (locale, catalog) => {
    expect(violations(locale, en, catalog)).toEqual([])
  })

  it('requires debt entries to describe an exact current violation, so fixed terms cannot regress later', () => {
    for (const [locale, catalog] of [['ko', ko], ['ja', ja]] as const) {
      for (const rule of rules[locale]) {
        for (const [key, existingValue] of termDebt[rule.id] ?? []) {
          expect(catalog[key], `Remove stale terminology debt: ${rule.id}: ${key}`).toBe(existingValue)
          expect(rule.source.test(en[key]) && rule.forbidden.test(existingValue), `Remove obsolete terminology debt: ${rule.id}: ${key}`).toBe(true)
        }
      }
    }
  })

  it('speaks to a person: one way of asking in Korean, and no name of a program behind Solum', () => {
    // What an answer in the chat says, and what a person says with a button, may be less formal.
    const informal = new Set<MessageKey>([
      // An answer in the chat
      'Nothing was saved. A note needs an explicit direct request with the exact words to keep.',
      'Nothing was saved. This turn cannot create an ordinary searchable note.',
      'Saved as a note.',
      'No AI is connected yet. Connect one and I can answer.',
      'Solum Local is chosen here, and it cannot answer questions. Choose an AI and I can answer.',
      'None of your AIs could answer this time. Open “Answer details” to see why, then choose one and ask again.',
      'I can only read text here, not pictures, voice messages or other files. Write to me what it is about.',
      // What the chat says of a note it saved, next to its Undo button
      '“{title}” is in the trash.',
      '“{title}” is not in Solum any more.',
      // What a person says with a button
      'It is wrong',
      'Not from my notes',
      'Too long',
      'Yes, all of these are me',
      'I have allowed it, go on',
    ])
    const casual = /(?:어요|아요|여요|해요|예요|에요|돼요)(?=[\s.,!?~…」”’'"()]|$)/
    expect(Object.entries(ko).filter(([key, value]) => casual.test(value) && !informal.has(key as MessageKey)).map(([key]) => key)).toEqual([])
    expect(Object.entries(ko).filter(([, value]) => /십시오/.test(value)).map(([key]) => key)).toEqual([])
    // Two texts for somebody who runs Solum from its source.
    const developer = new Set(['Check that solumd is running at {endpoint}.', 'To change it, restart solumd with SOLUM_WORKSPACE_DIR set to your folder.'])
    for (const catalog of [en, ko, ja] as Catalog[]) expect(Object.entries(catalog).filter(([key, value]) => /solumd|daemon|데몬|デーモン/i.test(value) && !developer.has(key)).map(([key]) => key)).toEqual([])
  })

  it('keeps the Korean asking tone in the texts that a view or a browser page holds outside the catalogs', () => {
    const casual = /십시오|(?:어요|아요|여요|해요|예요|에요|돼요)(?=[\s.,!?~…」”’'"()]|$)/g
    const folder = join(import.meta.dirname, '../components')
    const files = [
      ...readdirSync(folder).filter(name => name.endsWith('.tsx')).map(name => join(folder, name)),
      join(import.meta.dirname, '../../../../packages/core/src/adapters/mcpCallback.ts'),
    ]
    const found = files.flatMap(file => [...readFileSync(file, 'utf8').matchAll(casual)].map(([word]) => `${file.split('/').pop()}: ${word}`))
    expect(found).toEqual([])
  })

  it('sends nobody to a file of the repository or to a variable that the packaged app does not read', () => {
    // The one text is shown only where Solum runs from its source, and the other is of the check that `solum doctor` makes too.
    const source = ['To change it, restart solumd with SOLUM_WORKSPACE_DIR set to your folder.', "Workspace is on a network filesystem. SQLite's WAL mode can be corrupted there; move the workspace to a local disk, or set SOLUM_ALLOW_NETWORK_WORKSPACE=1 to accept the risk.", 'It is on by the variable SOLUM_SAFE_MODE, so it cannot be switched off here.']
    for (const catalog of [en, ko, ja] as Catalog[]) expect(Object.entries(catalog).filter(([key, value]) => /\bdocs\/|SOLUM_[A-Z]/.test(value) && !source.includes(key)).map(([key]) => key)).toEqual([])
  })

  it('speaks of no capture where also the versions of a page and other things are meant', () => {
    for (const key of ['There is nothing to remove.', 'The oldest is from {date}.'] as const) expect(ko[key]).not.toContain('캡처')
  })

  it('uses the Korean product name 메모리 포레스트 and keeps Agent Memory Forest in English', () => {
    expect(Object.entries(ko).filter(([, value]) => /(?<!Agent )Memory Forest/.test(value)).map(([key]) => key)).toEqual([])
    expect(ko['Memory Forest']).toBe('메모리 포레스트')
    expect(ko['Agent Memory Forest']).toBe('Agent Memory Forest')
  })

  it('has no words from before in the texts that a view keeps for itself, outside the catalogs', () => {
    const folder = join(import.meta.dirname, '../components')
    const found = readdirSync(folder).filter(name => name.endsWith('.tsx')).flatMap(name =>
      [...readFileSync(join(folder, name), 'utf8').matchAll(/노트|레코드|작업공간|인박스|커넥터|デイリーノート|コネクター/g)].map(([word]) => `${name}: ${word}`))
    expect(found).toEqual([])
  })

  it('rejects new variants and an English-identical untranslated value', () => {
    expect(violations('ko', { 'New note': 'New note', 'A record': 'A record', 'Open chat': 'Open chat', Settings: 'Settings' }, {
      'New note': '새 노트', 'A record': '레코드 하나', 'Open chat': '대화 열기', Settings: 'Settings',
    })).toEqual(['ko:note: New note', 'ko:record: A record', 'ko:chat: Open chat', 'English-identical: Settings'])
    expect(violations('ja', { 'A record': 'A record' }, { 'A record': '記録を一つ' })).toEqual(['ja:record: A record'])
  })

  it('allows intentional names, explicit messenger context, and rejects old or new variants after a fix', () => {
    expect(violations('ko', { 'One DB': 'One DB', 'Show chats': 'Show chats', 'Edit notes': 'Edit notes' }, {
      'One DB': 'One DB', 'Show chats': '대화 보기', 'Edit notes': '메모 편집',
    })).toEqual([])
    expect(violations('ko', { 'Edit notes': 'Edit notes' }, { 'Edit notes': '노트 편집' })).toEqual(['ko:note: Edit notes'])
    expect(violations('ko', { 'Edit notes': 'Edit notes' }, { 'Edit notes': '노트를 편집' })).toEqual(['ko:note: Edit notes'])
    expect(violations('ja', { 'LLM Wiki': 'LLM Wiki', 'A record': 'A record' }, { 'LLM Wiki': 'LLM Wiki', 'A record': 'レコード' })).toEqual([])
  })
})
