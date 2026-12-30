import { hideMarkdownComments, INLINE, MAX_DEPTH, parseMarkdown, type Block } from '../../../packages/core/src/markdown'

/** What is said in place of what nobody can listen to, in the language of the app. */
export interface Named { code: string; table: string; link: string; picture: string }

/** `[R1]`, `[M2]` and `[3]` point at the list of sources on the screen. */
const SOURCE = /\s*\[(?:R|M)?[1-9]\d*\]/g
/** A voice reads their names, which are longer than what they say. */
const PICTOGRAMS = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u200d\ufe0f\u20e3]/gu
const ADDRESS = /^(?:https?:\/\/|mailto:|www\.)/i

function inline(text: string, named: Named, depth = 0): string {
  let said = '', rest = text
  while (rest) {
    const found = depth > MAX_DEPTH ? null : INLINE.exec(rest)
    if (!found) { said += rest.replace(SOURCE, ''); break }
    said += rest.slice(0, found.index).replace(SOURCE, '')
    const [all, , code, label, href, bold, gone, star, underline, address, escaped] = found
    if (code !== undefined) said += code.trim()
    // A label that is only a number is a mark of a source too, and an address as a label says no more than the word for it.
    else if (href !== undefined) {
      const words = label!.trim()
      if (!words || ADDRESS.test(words)) said += all.startsWith('!') ? named.picture : named.link
      else if (!/^(?:R|M)?\d+$/.test(words)) said += inline(words, named, depth + 1)
    }
    else if (address !== undefined) said += named.link
    // Crossed out means that it does not hold any more.
    else if (gone === undefined) said += escaped ?? inline(bold ?? star ?? underline!, named, depth + 1)
    rest = rest.slice(found.index + all.length)
  }
  return said
}

function pieces(blocks: Block[], named: Named): string[] {
  return blocks.flatMap(block => {
    switch (block.kind) {
      case 'code': return [named.code]
      case 'table': return [named.table]
      case 'rule': return []
      case 'quote': return pieces(block.blocks, named)
      case 'list': return block.items.flatMap((item, index) => {
        const said = pieces(item.blocks, named)
        // With a comma, so that no voice and no splitting takes the number for a sentence of its own.
        return block.ordered && said[0] ? [`${block.start + index}, ${said[0]}`, ...said.slice(1)] : said
      })
      default: return [inline(block.text, named)]
    }
  })
}

/** An engine can stop in the middle of a long text, and a stop comes sooner between short ones. */
const LONGEST = 280
function split(text: string): string[] {
  if (text.length <= LONGEST) return [text]
  const half = text.slice(0, LONGEST), at = Math.max(...[', ', '; ', ': ', '、', '，', '；'].map(mark => half.lastIndexOf(mark) + mark.trim().length), 0)
  const cut = at > LONGEST / 3 ? at : half.lastIndexOf(' ') > 0 ? half.lastIndexOf(' ') : LONGEST - (/[\ud800-\udbff]/.test(half.at(-1)!) ? 1 : 0)
  return [text.slice(0, cut).trim(), ...split(text.slice(cut).trim())]
}

/** An answer as somebody would read it to another person: sentence by sentence, without its marks, and with a word for what has to be seen. */
export function toSpoken(markdown: string, named: Named, language?: string): string[] {
  const sentences = new Intl.Segmenter(language, { granularity: 'sentence' })
  return pieces(parseMarkdown(hideMarkdownComments(markdown)), named)
    .flatMap(text => [...sentences.segment(text.replace(PICTOGRAMS, '').replace(/\s+/g, ' ').trim())])
    .map(({ segment }) => segment.trim())
    // Only marks are nothing to say.
    .filter(text => /[\p{L}\p{N}]/u.test(text)).flatMap(split)
}

const SCRIPTS = { ko: /\p{Script=Hangul}/gu, ja: /[\p{Script=Hiragana}\p{Script=Katakana}]/gu, zh: /\p{Script=Han}/gu, ru: /\p{Script=Cyrillic}/gu, th: /\p{Script=Thai}/gu, hi: /\p{Script=Devanagari}/gu, ar: /\p{Script=Arabic}/gu }
/**
 * Which language a text is in, by its letters. `expected` is what the user speaks, and settles what letters cannot: which language it is
 * that is written with Latin ones, and whether only Chinese characters are Japanese. Names and terms in Latin letters are in every language.
 */
export function languageOf(text: string, expected: string): string {
  const mine = expected.split('-')[0]!, letters = text.match(/\p{L}/gu)?.length ?? 0, share = (script: RegExp) => (text.match(script)?.length ?? 0) / letters
  if (!letters) return expected
  const found = share(SCRIPTS.ko) >= 0.2 ? 'ko' : share(SCRIPTS.ja) >= 0.1 ? 'ja' : (['zh', 'ru', 'th', 'hi', 'ar'] as const).find(name => share(SCRIPTS[name]) >= 0.2)
  if (found === 'zh') return mine === 'zh' || mine === 'ja' ? expected : 'zh-CN'
  if (found) return found === mine ? expected : found
  return Object.hasOwn(SCRIPTS, mine) ? 'en' : expected
}
