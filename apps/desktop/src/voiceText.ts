// How spoken words are joined with each other and with what is written already. An engine gives them without the spaces around them.

/** Written without spaces between words: Japanese and Chinese with their marks, and Thai. Korean has spaces, so it is not one of them. */
const TIGHT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\u3000-\u303f\u30fc\uff00-\uffef]/u
const HANGUL = /\p{Script=Hangul}/u, OPENS = /[([{“‘「『（［｛【《〈]/u, CLOSES = /[.,!?;:%)\]}”’」』）］｝】》〉、。，．！？：；…]/u

/** What belongs between two texts: a space, or nothing. */
function gap(left: string, right: string): string {
  const before = Array.from(left.slice(-2)).at(-1), after = Array.from(right.slice(0, 2))[0]
  if (!before || !after || /\s/.test(before) || /\s/.test(after) || OPENS.test(before) || CLOSES.test(after)) return ''
  return (TIGHT.test(before) || TIGHT.test(after)) && !HANGUL.test(before) && !HANGUL.test(after) ? '' : ' '
}

/** One text of all that was heard. Some engines put spaces between the words of Japanese, which has none. */
export const joinSpoken = (parts: readonly string[]) => parts.join(' ').split(/\s+/).filter(Boolean).reduce((all, part) => all + gap(all, part) + part, '')

/** Puts it where the cursor is, and says where the cursor is after that. Nothing that was written is taken away. */
export function insertSpoken(value: string, at: number, spoken: string): { value: string; caret: number } {
  const left = value.slice(0, at), right = value.slice(at), written = left + gap(left, spoken) + spoken
  return { value: written + gap(written, right) + right, caret: written.length }
}
