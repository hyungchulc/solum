import { describe, expect, it } from 'vitest'
import { DASHBOARD_TEXTS, ERROR_TEXTS, GATE_TEXTS, LOCAL_TEXTS, NOTE_TEXTS, PICK_TEXTS, RUN_TEXTS, type SolumText } from '../../../../packages/core/src/texts'
import { errorText, inLocale, said, saidFirst, saidLines } from './said'

describe('an error of Solum', () => {
  it('is translated by its key, with everything that was put in as it is', () => {
    for (const key of ERROR_TEXTS) {
      const params = Object.fromEntries([...key.matchAll(/\{(\w+)\}/g)].map(([, name]) => [name, `<${name} "$&" {x}>`]))
      const korean = inLocale({ key, params }, 'ko')!
      if (key !== '{name}: {reason}') expect(korean).not.toBe(inLocale({ key, params }, 'en'))
      for (const value of Object.values(params)) expect(korean, key).toContain(value)
    }
  })
  it('translates a reason only when it has a key itself', () => {
    const own: SolumText = { key: 'It returned no answer.' }
    const failed = (reason: string | SolumText): SolumText => ({ key: 'No model in your Auto list could answer. {reasons}', params: { reasons: [{ key: '{name}: {reason}', params: { name: 'ollama:x', reason } }, { key: '{name}: {reason}', params: { name: 'It is not available.', reason: own } }] } })
    expect(inLocale(failed(own), 'ko')).toBe('자동 선택 목록의 모델이 모두 답하지 못했습니다. ollama:x: 답을 보내지 않았습니다.\nIt is not available.: 답을 보내지 않았습니다.')
    // A command can say the same words. They are its own then.
    expect(inLocale(failed('It returned no answer.'), 'ko')).toContain('ollama:x: It returned no answer.\n')
  })
  it('stays in its own words without a key, or with one that this app does not know', () => {
    expect(errorText('It returned no answer.', undefined, 'ko')).toBe('It returned no answer.')
    expect(errorText('From a newer Solum', { key: 'From a newer Solum' as never }, 'ko')).toBe('From a newer Solum')
    expect(errorText('A: new', { key: '{name}: {reason}', params: { name: 'A', reason: { key: 'new' as never } } }, 'ko')).toBe('A: new')
    expect(errorText('x', { key: 'constructor' as never }, 'ko')).toBe('x')
  })
  it('puts the fields of a schedule into the language', () => {
    expect(inLocale({ key: 'Invalid schedule: "{part}" is not a valid {field}.', params: { part: 'hour', field: 'day of month' } }, 'ko')).toBe('일정이 올바르지 않습니다: "hour"은(는) 일 자리에 쓸 수 없습니다.')
  })
})

describe('a field that only Solum writes', () => {
  it('is found in the list for it', () => {
    for (const list of [PICK_TEXTS, RUN_TEXTS, GATE_TEXTS, LOCAL_TEXTS, DASHBOARD_TEXTS, NOTE_TEXTS]) for (const key of list) {
      const text = key.replace(/\{(\w+)\}/g, (_, name: string) => `<${name} 1.5>`), korean = said(text, list, 'ko')
      expect(korean, key).not.toBe(text)
      for (const [, name] of key.matchAll(/\{(\w+)\}/g)) expect(korean, key).toContain(`<${name} 1.5>`)
      expect(said(text, list, 'en')).toBe(text)
    }
    expect(said('First available in your list for quick lookup.', PICK_TEXTS, 'ko')).toBe('목록에서 빠른 검색에 쓸 수 있는 첫 모델입니다.')
    expect(saidLines('The highlights are up to date.\nRemoved 3 records from the trash.', RUN_TEXTS, 'ja')).toBe('ハイライトは最新です。\nゴミ箱からレコードを 3 件削除しました。')
  })
  it('stays as it is otherwise', () => {
    for (const text of ['', 'constructor', 'Chosen by you. Really.', 'Requested directly by the user.', 'Your choice for '.repeat(100_000)]) expect(said(text, PICK_TEXTS, 'ko')).toBe(text)
    expect(saidFirst('From your workspace\n\n- From your workspace', LOCAL_TEXTS, 'ko')).toBe('작업 공간에서 찾은 내용\n\n- From your workspace')
    expect(said('Created “Tasks” with live One DB queries.', LOCAL_TEXTS, 'ko')).toContain('“Tasks”')
  })
})
