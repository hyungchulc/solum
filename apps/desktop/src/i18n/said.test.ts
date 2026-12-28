import { describe, expect, it } from 'vitest'
import { SOLUM_TEXTS } from '../../../../packages/core/src/texts'
import { said, saidFirstLine } from './said'

describe('what Solum says from its core', () => {
  it('knows each of its texts again, with anything put in', () => {
    for (const text of SOLUM_TEXTS) {
      const filled = text.replace(/\{(\w+)\}/g, (_, name: string) => `<${name} 1.5 "x">`)
      const korean = said(filled, 'ko')
      expect(korean, text).not.toBe(filled)
      for (const [, name] of text.matchAll(/\{(\w+)\}/g)) expect(korean, text).toContain(`<${name} 1.5 "x">`)
      expect(said(filled, 'en')).toBe(filled)
    }
  })
  it('puts the words of Solum and the reasons inside into the language too', () => {
    expect(said('First available in your list for quick lookup.', 'ko')).toBe('목록에서 빠른 검색에 쓸 수 있는 첫 모델입니다.')
    expect(said('Invalid schedule: "99" is not a valid day of month.', 'ko')).toBe('일정이 올바르지 않습니다: "99"은(는) 일 자리에 쓸 수 없습니다.')
    expect(said('No model in your Auto list could answer. claude: It is not available.\nollama:x: It returned no answer.', 'ko'))
      .toBe('자동 선택 목록의 모델이 모두 답하지 못했습니다. claude: 사용할 수 없습니다.\nollama:x: 답을 보내지 않았습니다.')
    expect(said('The highlights are up to date.\nRemoved 3 records from the trash.', 'ja')).toBe('ハイライトは最新です。\nゴミ箱からレコードを 3 件削除しました。')
  })
  it('leaves everything else as it is', () => {
    for (const text of ['', 'Rate limit exceeded, try later', 'Note: buy milk', 'constructor', 'It is not available. Really.', '한국어']) expect(said(text, 'ko')).toBe(text)
    expect(saidFirstLine('From your workspace\n\n- It is not available.', 'ko')).toBe('작업 공간에서 찾은 내용\n\n- It is not available.')
    // A name that is put in stays, also when it reads like one of the texts.
    expect(said('There is already a view "Tasks".', 'ko')).toBe('"Tasks" 보기가 이미 있습니다.')
  })
})
