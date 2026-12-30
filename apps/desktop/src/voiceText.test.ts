import { expect, it } from 'vitest'
import { insertSpoken, joinSpoken } from './voiceText'

/** The cursor is at the bar, before and after. */
const put = (field: string, spoken: string) => { const at = field.indexOf('|'), { value, caret } = insertSpoken(field.replace('|', ''), at, spoken); return value.slice(0, caret) + '|' + value.slice(caret) }

it.each([
  ['|', '안녕하세요', '안녕하세요|'], ['회의는|', '세 시예요', '회의는 세 시예요|'], ['회의는 |', '세 시예요', '회의는 세 시예요|'], ['|내일 봐요', '그럼', '그럼| 내일 봐요'],
  ['Meet|at noon', 'me', 'Meet me| at noon'], ['Hello|, Ana', 'there', 'Hello there|, Ana'], ['(|)', 'maybe', '(maybe|)'], ['One\n|', 'two', 'One\ntwo|'], ['“|”', 'yes', '“yes|”'],
  ['明日は|', '会議です', '明日は会議です|'], ['今日は|です', '雨', '今日は雨|です'], ['Solumを|', '開いて', 'Solumを開いて|'], ['東京。|', 'OK', '東京。OK|'], ['Tokyo |', '東京', 'Tokyo 東京|'],
  ['이건 東京|', '이에요', '이건 東京 이에요|'], ['한국어|', 'English', '한국어 English|'], ['今天|', '下雨', '今天下雨|'], ['a😀|', 'b', 'a😀 b|'],
])('puts words at the cursor as that language is written: %s + %s', (field, spoken, after) => expect(put(field, spoken)).toBe(after))

it('makes one text of what an engine gives in pieces', () => {
  expect(joinSpoken(['오늘', '세 시에  만나요'])).toBe('오늘 세 시에 만나요')
  expect(joinSpoken(['今日 は', '雨 です', 'OK'])).toBe('今日は雨ですOK')
  expect(joinSpoken(['Hello', ', Ana', ' '])).toBe('Hello, Ana')
  expect(joinSpoken(['', ' '])).toBe('')
})
