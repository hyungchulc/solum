import { expect, it } from 'vitest'
import { languageOf, toSpoken } from './spokenText'

const named = { code: 'CODE', table: 'TABLE', link: 'LINK', picture: 'PICTURE' }
const say = (text: string, language = 'en') => toSpoken(text, named, language)

it('reads an answer sentence by sentence, without its marks', () => {
  expect(say('# Plan\n\nYou have **two** meetings today. The *first* is at `9:30` with ~~Ana~~ Bo.\n\n- Bring the _notes_\n- [ ] Call back\n\n> Be early.\n\n---')).toEqual([
    'Plan', 'You have two meetings today.', 'The first is at 9:30 with Bo.', 'Bring the notes', 'Call back', 'Be early.'])
  expect(say('3. Open it\n4. Close it')).toEqual(['3, Open it', '4, Close it'])
  expect(say('5 \\* 3 is fifteen.')).toEqual(['5 * 3 is fifteen.'])
})

it('names what has to be seen, and says no address and no code', () => {
  expect(say('Run this:\n\n```sh\nrm -rf /tmp/x\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |')).toEqual(['Run this:', 'CODE', 'TABLE'])
  expect(say('See [the guide](https://example.com/a?b=c), https://example.com/x or [https://example.com](https://example.com). ![](https://e.com/i.png)')).toEqual(['See the guide, LINK or LINK.', 'PICTURE'])
  // An answer that was cut off in the middle of its code.
  expect(say('Here:\n```\nlet x = 1')).toEqual(['Here:', 'CODE'])
})

it('leaves out the marks of sources, comments and pictograms', () => {
  expect(say('It rains [1][R2]. Take a coat [M12]. [3](https://example.com) 🌧️ <!-- hidden -->')).toEqual(['It rains.', 'Take a coat.'])
  expect(say('👍')).toEqual([]); expect(say('')).toEqual([]); expect(say('**\n---\n…')).toEqual([])
  // A number in brackets that is a part of the text of a list of code stays in the code.
  expect(say('The value is `a[1]`.')).toEqual(['The value is a[1].'])
})

it('splits Korean and Japanese at the ends of their sentences, and a sentence that is too long at a comma', () => {
  expect(say('내일 회의가 있습니다. 3시에 시작합니다!', 'ko')).toEqual(['내일 회의가 있습니다.', '3시에 시작합니다!'])
  expect(say('明日は会議です。3時に始まります。', 'ja')).toEqual(['明日は会議です。', '3時に始まります。'])
  const long = say(Array.from({ length: 60 }, (_, i) => `part ${i}`).join(', ') + '.')
  expect([long.length > 1, long.every(text => text.length <= 280), long[0]!.endsWith(','), long.join(' ')]).toEqual([true, true, true, Array.from({ length: 60 }, (_, i) => `part ${i}`).join(', ') + '.'])
  expect(say('x'.repeat(1000)).join('')).toBe('x'.repeat(1000))
  expect(say('𠮷'.repeat(400), 'ja').join('')).toBe('𠮷'.repeat(400))
})

it('stays fast with a text that is made to be slow', () => {
  const began = Date.now()
  for (const text of ['['.repeat(20_000), '*a '.repeat(10_000), '`'.repeat(20_000), '> '.repeat(5000)]) say(text)
  expect(Date.now() - began).toBeLessThan(8000)
})

it('knows the language by the letters, and by what the user speaks where they do not tell', () => {
  for (const [text, expected, found] of [
    ['Your meeting is at three.', 'en-US', 'en-US'], ['회의는 3시입니다.', 'ko-KR', 'ko-KR'], ['Slack과 GitHub API를 확인했습니다.', 'en-US', 'ko'], ['会議は三時です。', 'ko-KR', 'ja'],
    ['会議中', 'ja-JP', 'ja-JP'], ['会议在三点', 'en-US', 'zh-CN'], ['會議在三點', 'zh-TW', 'zh-TW'], ['La réunion est à trois heures.', 'fr-FR', 'fr-FR'], ['It is at three.', 'ko-KR', 'en'],
    ['Встреча в три часа.', 'en-US', 'ru'], ['12:30', 'ja-JP', 'ja-JP'],
  ] as const) expect([text, languageOf(text, expected)]).toEqual([text, found])
})
