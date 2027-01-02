/**
 * Letters as a pen writes them: each is a list of strokes in the order of the hand, so that an answer can be written and not only shown,
 * and so that the room a word takes is known without a font. Hangul is put together from its parts, as it is when it is written. What is not
 * here (Chinese characters, kana) has no strokes, and the drawing writes it with a font.
 *
 * All is in hundredths of the size of a letter, from its top left. Words stand on `BASE`.
 */
export type Point = readonly [x: number, y: number]
export type Stroke = readonly Point[]
export interface Letter { strokes: readonly Stroke[]; width: number }

/** The line that words stand on, and how far down a letter goes that hangs under it. */
export const BASE = 82
const STEPS = 8

/** `M` lifts the pen and puts it down, `L` and `Q` are those of SVG, and `O x y rx ry` is a round written from its top to the left, which ends a little after its beginning. */
function read(path: string): Point[][] {
  const strokes: Point[][] = []
  for (const [, command, numbers] of path.matchAll(/([MLQO])([^MLQO]*)/g)) {
    const n = numbers!.trim().split(/[ ,]+/).map(Number), last = strokes.at(-1)
    if (command === 'M') strokes.push([[n[0]!, n[1]!]])
    else if (command === 'L') last!.push([n[0]!, n[1]!])
    else if (command === 'Q') {
      const [x, y] = last!.at(-1)!
      for (let step = 1; step <= STEPS; step++) {
        const t = step / STEPS, a = (1 - t) ** 2, b = 2 * t * (1 - t), c = t * t
        last!.push([a * x + b * n[0]! + c * n[2]!, a * y + b * n[1]! + c * n[3]!])
      }
    } else {
      const [x, y, rx, ry] = n as [number, number, number, number], round: Point[] = []
      for (let step = 0; step <= 20; step++) { const turn = -Math.PI / 2 - 0.25 - step / 20 * (Math.PI * 2 + 0.3); round.push([x + rx * Math.cos(turn), y + ry * Math.sin(turn)]) }
      strokes.push(round)
    }
  }
  return strokes
}

type Box = readonly [left: number, top: number, right: number, bottom: number]
const into = (strokes: Point[][], [left, top, right, bottom]: Box): Point[][] =>
  strokes.map(stroke => stroke.map(([x, y]) => [left + x / 100 * (right - left), top + y / 100 * (bottom - top)]))

/** Consonants in a square of their own: beside a vowel, over one, and under one. */
const BESIDE: Record<string, string> = {
  ㄱ: 'M4 10L90 7Q90 62 30 98', ㄴ: 'M8 4L8 84Q44 92 100 76', ㄷ: 'M6 8L90 6M8 8L8 86Q46 95 100 80', ㄹ: 'M5 6L90 5L88 46M8 48L88 46M8 48L8 88Q48 98 100 82',
  ㅁ: 'M8 8L10 92M8 8L92 7L90 92M10 92L91 91', ㅂ: 'M9 4L11 94M90 4L89 94M10 50L89 49M11 94L90 93', ㅅ: 'M48 2Q46 60 2 98M46 44Q62 78 98 94', ㅇ: 'O50 50 45 46',
  ㅈ: 'M6 10L90 8Q74 66 2 98M52 50Q66 80 98 95', ㅊ: 'M48 0L50 13M8 27L90 25Q74 74 2 99M52 62Q66 84 98 97', ㅋ: 'M4 10L90 7Q90 62 30 98M8 50L84 46',
  ㅌ: 'M6 7L90 5M8 47L84 45M8 7L8 86Q46 95 100 80', ㅍ: 'M4 10L94 8M32 10L36 88M68 9L64 88M2 92Q50 90 100 82', ㅎ: 'M50 0L52 12M8 28L92 26O50 69 38 28',
}
const OVER: Record<string, string> = {
  ...BESIDE, ㄱ: 'M4 9L92 7L84 98', ㄴ: 'M8 4L8 90L98 88', ㄷ: 'M6 8L92 6M8 8L8 92L98 90', ㄹ: 'M5 5L92 5L90 47M8 49L90 47M8 49L8 94L98 91', ㅋ: 'M4 9L92 7L84 98M8 50L88 48',
  ㅌ: 'M6 6L92 5M8 48L88 46M8 6L8 92L98 90', ㅍ: 'M4 10L96 8M32 10L35 90M68 9L65 90M0 93L100 91',
}
const UNDER: Record<string, string> = { ...OVER, ㄱ: 'M4 8L94 7L92 98', ㅋ: 'M4 8L94 7L92 98M8 50L92 48' }
const TWICE: Record<string, string> = { ㄲ: 'ㄱㄱ', ㄸ: 'ㄷㄷ', ㅃ: 'ㅂㅂ', ㅆ: 'ㅅㅅ', ㅉ: 'ㅈㅈ', ㄳ: 'ㄱㅅ', ㄵ: 'ㄴㅈ', ㄶ: 'ㄴㅎ', ㄺ: 'ㄹㄱ', ㄻ: 'ㄹㅁ', ㄼ: 'ㄹㅂ', ㄽ: 'ㄹㅅ', ㄾ: 'ㄹㅌ', ㄿ: 'ㄹㅍ', ㅀ: 'ㄹㅎ', ㅄ: 'ㅂㅅ' }
function consonant(part: string, shapes: Record<string, string>, box: Box): Point[][] {
  const pair = TWICE[part]
  if (!pair) return into(read(shapes[part]!), box)
  const [left, top, right, bottom] = box, half = (right - left) * 0.46
  return [...into(read(shapes[pair[0]!]!), [left, top, left + half, bottom]), ...into(read(shapes[pair[1]!]!), [right - half, top, right, bottom])]
}

/** Vowels that stand to the right, in hundredths of their own box. */
const TALL: Record<string, string> = {
  ㅏ: 'M38 0L36 100M37 46L96 45', ㅐ: 'M16 5L16 93M17 48L74 47M76 0L75 100', ㅑ: 'M38 0L36 100M37 34L96 33M37 60L96 59', ㅒ: 'M16 5L16 93M17 36L74 35M17 60L74 59M76 0L75 100',
  ㅓ: 'M4 47L62 46M64 0L62 100', ㅔ: 'M0 48L40 47M42 5L41 93M84 0L83 100', ㅕ: 'M4 34L62 33M4 60L62 59M64 0L62 100', ㅖ: 'M0 35L40 34M0 60L40 59M42 5L41 93M84 0L83 100', ㅣ: 'M54 0L52 100',
}
/** Vowels that lie under the first consonant. */
const FLAT: Record<string, string> = {
  ㅗ: 'M50 0L50 78M0 84L100 80', ㅛ: 'M34 2L35 80M66 0L65 79M0 84L100 80', ㅜ: 'M0 22L100 18M51 20L50 100', ㅠ: 'M0 22L100 18M34 21L30 96M66 20L67 100', ㅡ: 'M0 52L100 48',
}
const BOTH: Record<string, string> = { ㅘ: 'ㅗㅏ', ㅙ: 'ㅗㅐ', ㅚ: 'ㅗㅣ', ㅝ: 'ㅜㅓ', ㅞ: 'ㅜㅔ', ㅟ: 'ㅜㅣ', ㅢ: 'ㅡㅣ' }

const FIRST = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ', MIDDLE = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ', LAST = ' ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ'
const HANGUL = 0xac00, WIDE = 92

function syllable(code: number): Letter {
  const first = FIRST[Math.floor(code / 588)]!, middle = MIDDLE[Math.floor(code % 588 / 28)]!, last = LAST[code % 28]!, closed = last !== ' '
  const both = BOTH[middle], under: Point[][] = closed ? consonant(last, UNDER, TWICE[last] ? [14, 64, 86, 96] : [22, 65, 80, 96]) : []
  if (both) {
    const flat = both[0]!, tall = both[1]!, bend = flat === 'ㅜ'
    const box: Box = closed ? [10, 4, 50, 31] : [10, 8, 50, 44]
    const low: Box = closed ? [2, bend ? 37 : 34, 60, bend ? 60 : 54] : [2, bend ? 52 : 50, 60, bend ? 94 : 82]
    return { width: WIDE, strokes: [...consonant(first, OVER, box), ...into(read(FLAT[flat]!), low), ...into(read(TALL[tall]!), closed ? [64, 2, 92, 60] : [64, 4, 92, 97]), ...under] }
  }
  if (FLAT[middle]) {
    const bend = middle === 'ㅜ' || middle === 'ㅠ', line = middle === 'ㅡ'
    const box: Box = closed ? [24, 3, 72, 31] : line ? [20, 10, 76, 58] : bend ? [20, 5, 76, 46] : [20, 8, 76, 50]
    const low: Box = closed ? [4, line ? 38 : bend ? 38 : 33, 90, line ? 56 : bend ? 60 : 56] : line ? [4, 68, 90, 88] : bend ? [4, 50, 90, 98] : [4, 54, 90, 94]
    return { width: WIDE, strokes: [...consonant(first, OVER, box), ...into(read(FLAT[middle]!), low), ...under] }
  }
  const two = 'ㅐㅒㅔㅖ'.includes(middle), box: Box = closed ? [8, 9, two ? 44 : 50, 52] : [8, 20, two ? 44 : 50, 78]
  return { width: WIDE, strokes: [...consonant(first, BESIDE, box), ...into(read(TALL[middle]!), closed ? [two ? 50 : 56, 3, 90, 59] : [two ? 50 : 56, 5, 90, 97]), ...under] }
}

/** Width and strokes. Letters of the alphabet stand on `BASE`, tall ones begin at 14 and small ones at 38. */
const SIGNS: Record<string, readonly [number, string]> = {
  A: [64, 'M5 82L32 14L59 82M15 58L50 57'], B: [58, 'M9 14L10 82M9 15Q48 11 46 30Q44 45 11 46Q54 46 52 64Q50 83 10 82'], C: [60, 'M54 26Q44 11 28 15Q6 24 8 50Q10 84 34 83Q46 82 55 70'],
  D: [64, 'M9 14L10 82M9 15Q56 12 57 46Q57 82 10 82'], E: [54, 'M9 15L10 82M9 15L48 14M10 47L42 46M10 82L50 81'], F: [51, 'M9 15L10 82M9 15L47 14M10 48L41 47'],
  G: [66, 'M56 26Q46 11 29 15Q6 24 8 50Q10 84 36 83Q58 80 58 54L36 54'], H: [64, 'M9 14L10 82M54 14L55 82M10 47L54 46'], I: [22, 'M11 14L11 82'], J: [46, 'M37 14L37 64Q35 84 19 83Q7 81 6 68'],
  K: [58, 'M9 14L10 82M50 14L11 52M24 42L53 82'], L: [50, 'M9 14L10 81L47 80'], M: [76, 'M8 82L11 14L38 62L65 14L68 82'], N: [65, 'M9 82L9 14L55 82L55 14'], O: [68, 'O34 48 27 35'],
  P: [56, 'M9 14L10 82M9 15Q52 11 50 33Q48 52 11 51'], Q: [70, 'O34 48 27 35M42 66L62 88'], R: [58, 'M9 14L10 82M9 15Q50 11 48 32Q46 49 11 49M26 49L53 82'],
  S: [54, 'M47 25Q40 12 26 14Q8 18 11 32Q15 44 30 48Q49 54 47 68Q43 84 26 83Q12 82 6 71'], T: [56, 'M3 15L53 14M28 15L28 82'], U: [63, 'M8 14L9 58Q10 83 31 83Q53 83 54 58L54 14'],
  V: [60, 'M4 14L30 82L56 14'], W: [84, 'M4 14L23 82L42 28L61 82L80 14'], X: [58, 'M6 14L53 82M52 14L5 82'], Y: [58, 'M4 14L29 48L54 14M29 48L29 82'], Z: [56, 'M6 15L50 14L5 82L52 81'],
  a: [52, 'M42 46Q32 36 20 40Q6 46 8 62Q10 84 26 82Q40 78 42 60L42 40L43 74Q44 82 49 81'], b: [53, 'M9 12L10 81M10 56Q16 38 32 40Q48 44 46 62Q44 84 26 83Q14 82 10 72'], c: [46, 'M41 47Q32 36 20 40Q6 46 8 63Q10 84 28 83Q37 82 42 74'],
  d: [54, 'M42 48Q32 36 20 40Q6 46 8 62Q10 84 26 82Q40 78 43 62M44 12L44 82'], e: [50, 'M9 60L43 57Q42 38 26 39Q8 42 8 62Q10 84 29 83Q39 82 44 74'], f: [36, 'M33 16Q20 8 18 26L18 82M5 41L32 40'],
  g: [53, 'M43 47Q32 36 20 40Q6 46 8 61Q10 82 26 80Q40 76 43 60M44 40L44 88Q42 106 24 105Q12 104 8 97'], h: [52, 'M9 12L10 82M10 58Q20 38 32 40Q43 42 43 58L43 82'], i: [20, 'M10 40L10 82M10 22L10 25'],
  j: [22, 'M13 40L13 92Q12 106 1 104M13 22L13 25'], k: [47, 'M9 12L10 82M40 40L11 62M21 56L43 82'], l: [21, 'M9 12L10 74Q11 82 18 81'], m: [76, 'M9 40L10 82M10 56Q18 38 28 40Q39 42 39 58L39 82M39 57Q48 38 58 40Q67 42 67 58L67 82'],
  n: [52, 'M9 40L10 82M10 57Q20 38 32 40Q43 42 43 58L43 82'], o: [52, 'O26 61 18 22'], p: [53, 'M9 40L10 106M10 56Q16 38 32 40Q48 44 46 62Q44 84 26 83Q14 82 10 72'], q: [54, 'M42 48Q32 36 20 40Q6 46 8 62Q10 84 26 82Q40 78 43 62M44 40L44 106'],
  r: [37, 'M9 40L10 82M10 58Q18 39 34 42'], s: [43, 'M37 46Q30 37 20 40Q8 44 12 54Q16 60 25 62Q38 66 36 74Q32 84 20 83Q10 82 6 75'], t: [37, 'M17 22L17 70Q18 84 32 81M4 41L31 40'], u: [52, 'M8 40L9 66Q10 83 22 83Q38 82 42 62M42 40L43 82'],
  v: [47, 'M4 40L23 82L43 40'], w: [68, 'M4 40L18 82L34 48L50 82L64 40'], x: [47, 'M5 40L42 82M41 40L4 82'], y: [48, 'M5 40L24 78M44 40L24 80Q16 104 3 104'], z: [46, 'M5 41L40 40L4 82L42 81'],
  0: [55, 'O27 48 20 35'], 1: [38, 'M9 28L24 15L24 82'], 2: [54, 'M8 30Q12 12 28 14Q46 18 42 36Q36 54 7 82L48 81'], 3: [52, 'M8 20Q24 8 38 18Q48 36 21 46Q48 46 45 66Q38 88 8 76'], 4: [56, 'M36 14L5 61L51 60M39 40L39 82'],
  5: [53, 'M43 15L13 16L10 44Q28 36 41 48Q52 66 36 80Q20 86 7 76'], 6: [54, 'M40 15Q12 30 9 58Q8 84 28 83Q46 80 45 62Q42 46 26 48Q12 52 10 64'], 7: [51, 'M6 16L45 15Q30 44 22 82'],
  8: [54, 'M43 24Q34 10 20 16Q6 26 22 42Q52 56 44 72Q34 88 16 80Q0 68 20 48Q46 34 43 24'], 9: [54, 'M44 34Q40 52 25 52Q8 48 9 31Q13 13 29 14Q46 18 45 40Q43 66 31 82'],
  '.': [22, 'M10 79L11 82'], ',': [22, 'M11 78L12 82L7 94'], '!': [22, 'M11 14L11 62M11 79L11 82'], '?': [46, 'M7 28Q10 12 25 14Q42 18 38 34Q34 44 22 54L22 63M22 79L22 82'], ':': [22, 'M11 44L11 47M11 78L11 81'], ';': [22, 'M11 44L11 47M12 77L12 81L7 93'],
  '-': [38, 'M6 56L32 55'], '–': [52, 'M5 56L47 55'], '—': [80, 'M5 56L75 55'], '+': [54, 'M27 32L27 78M5 55L49 55'], '=': [54, 'M6 45L48 44M6 64L48 63'], '/': [44, 'M38 10L5 92'], '(': [30, 'M25 8Q5 48 25 94'], ')': [30, 'M5 8Q25 48 5 94'],
  '%': [72, 'O18 30 12 15M58 14L14 82O54 66 12 15'], '&': [66, 'M60 82L16 34Q12 14 28 14Q42 18 34 34Q6 50 8 66Q14 86 34 82Q50 76 58 52'], '#': [62, 'M24 18L16 80M46 18L38 80M7 38L56 37M5 61L54 60'], '*': [40, 'M20 16L20 44M8 23L32 37M32 23L8 37'],
  "'": [18, 'M9 12L8 26'], '"': [30, 'M9 12L8 26M21 12L20 26'], '·': [26, 'M13 53L13 56'], '°': [34, 'O17 24 9 10'], '×': [52, 'M9 38L42 72M42 38L9 72'], '÷': [54, 'M6 55L48 54M27 36L27 39M27 70L27 73'], '±': [54, 'M27 26L27 62M6 44L48 44M6 78L48 77'],
  '≈': [56, 'M6 48Q18 36 28 46Q40 56 50 44M6 66Q18 54 28 64Q40 74 50 62'], '~': [54, 'M5 58Q16 42 27 54Q38 66 49 50'], '<': [50, 'M43 34L7 55L43 76'], '>': [50, 'M7 34L43 55L7 76'], '→': [84, 'M5 55L78 55M60 38L78 55L60 72'], '←': [84, 'M79 55L6 55M24 38L6 55L24 72'],
  '↑': [50, 'M25 84L25 20M9 38L25 20L41 38'], '↓': [50, 'M25 20L25 84M9 66L25 84L41 66'], '€': [62, 'M56 26Q46 12 32 16Q14 26 15 50Q16 82 38 82Q48 81 56 72M4 42L44 41M4 57L42 56'], $: [54, 'M47 26Q40 14 27 16Q9 19 11 32Q15 44 29 48Q48 53 46 67Q42 82 27 82Q13 81 7 71M27 6L27 92'],
  '£': [58, 'M48 28Q42 12 28 16Q16 22 20 46Q22 66 8 82L52 80M8 50L40 49'], '₩': [84, 'M4 14L23 82L42 28L61 82L80 14M2 44L82 43'], '¥': [58, 'M4 14L29 48L54 14M29 48L29 82M10 52L48 51M10 66L48 65'], ß: [54, 'M9 82L10 32Q12 12 28 14Q44 18 38 34Q30 42 32 48Q50 58 46 72Q38 86 24 80'],
  æ: [76, 'M34 46Q26 36 17 40Q5 46 7 62Q9 84 22 82Q34 78 36 60M36 40L36 60L68 57Q67 38 52 39Q36 42 36 62Q38 84 55 83Q64 82 70 74'], œ: [78, 'O24 61 17 22M40 60L71 57Q70 38 55 39Q40 42 40 62Q42 84 58 83Q67 82 72 74'],
  ø: [52, 'O26 61 18 22M44 34L8 88'], '¿': [46, 'M24 40L24 37M24 54L24 64Q10 74 8 86Q8 102 24 103Q38 102 41 90'], '¡': [22, 'M11 40L11 37M11 54L11 104'], '[': [30, 'M24 9L9 9L9 92L24 92'], ']': [30, 'M6 9L21 9L21 92L6 92'],
  '“': [30, 'M12 12L8 26M24 12L20 26'], '”': [30, 'M10 12L7 26M22 12L19 26'], '‘': [18, 'M11 12L7 26'], '’': [18, 'M11 12L7 26'], '…': [60, 'M10 79L11 82M30 79L31 82M50 79L51 82'],
}
/** Small ones over and under the line, as in Li⁺ and CO₂, by the ones that they are small ones of. */
const RAISED = ['⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ', '0123456789+–=()ni'] as const, LOWERED = ['₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₙ', '0123456789+–=()n'] as const
/** What stands over or under a letter, around the middle of it: over a small one, and 24 higher over a tall one. */
const MARKS: Record<string, string> = {
  '\u0300': 'M-10 16L4 28', '\u0301': 'M10 16L-4 28', '\u0302': 'M-11 28L0 17L11 28', '\u0303': 'M-13 27Q-6 16 0 23Q6 30 13 19', '\u0308': 'M-9 22L-9 25M9 22L9 25', '\u030a': 'O0 20 7 8', '\u0327': 'M0 83L1 90Q10 94 3 101L-7 102', '\u030c': 'M-11 17L0 28L11 17', '\u0304': 'M-11 24L11 23',
}

const SPACE = 30
const known = new Map<string, Letter | undefined>()
/** The strokes of a letter, or nothing when only a font has it. */
export function letter(sign: string): Letter | undefined {
  if (!known.has(sign)) known.set(sign, make(sign))
  return known.get(sign)
}
function make(sign: string): Letter | undefined {
  const code = sign.codePointAt(0)! - HANGUL
  if (code >= 0 && code < 11172) return syllable(code)
  if (/^\s$/.test(sign)) return { width: SPACE, strokes: [] }
  const plain = SIGNS[sign === '−' ? '–' : sign]
  if (plain) return { width: plain[0], strokes: read(plain[1]) }
  for (const [[small, all], top] of [[RAISED, 4], [LOWERED, 56]] as const) {
    const at = small.indexOf(sign), of = at < 0 ? undefined : SIGNS[all[at]!]
    if (of) return { width: of[0] * 0.58 + 3, strokes: read(of[1]).map(stroke => stroke.map(([x, y]) => [x * 0.58, top + (y - 14) * 0.58] as const)) }
  }
  // ① to ⑳: the number, and a round about it.
  const count = sign.codePointAt(0)! - 0x2460 + 1
  if (count >= 1 && count <= 20) {
    const digits = [...String(count)].map(digit => SIGNS[digit]!), small = digits.length > 1 ? 0.52 : 0.66
    let x = 48 - digits.reduce((sum, [width]) => sum + width, 0) * small / 2
    return { width: 100, strokes: [...digits.flatMap(([width, path]) => { const at = x; x += width * small; return read(path).map(stroke => stroke.map(([a, b]): Point => [at + a * small, 50 + (b - 48) * small])) }), ...read('O48 50 42 42')] }
  }
  if (BESIDE[sign] || TWICE[sign]) return { width: WIDE, strokes: consonant(sign, OVER, [16, 20, 78, 82]) }
  // A letter with a mark. What stands over an i takes the place of its dot.
  const [base, ...marks] = [...sign.normalize('NFD')], under = base && SIGNS[base]
  if (!under || !marks.length || marks.some(mark => !MARKS[mark])) return undefined
  const over = marks.some(mark => mark !== '\u0327'), strokes = read(under[1]), up = /[a-z]/.test(base!) ? 0 : -24
  return { width: under[0], strokes: [...(over && 'ij'.includes(base!) ? strokes.slice(0, 1) : strokes), ...marks.flatMap(mark => read(MARKS[mark]!).map(stroke => stroke.map(([x, y]) => [x + under[0] / 2, y + (mark === '\u0327' ? 0 : up)] as const)))] }
}

/** How wide a sign is that only a font has: as wide as it is high for those of East Asia, and half of that for others. */
const unknown = (sign: string) => /[\u1100-\u11ff\u2e80-\u9fff\uf900-\ufaff\uff00-\uff60]|[\ud840-\ud8ff]/.test(sign) ? 100 : 56
/** What is one letter for a reader, with its marks. */
const signs = (text: string): string[] => {
  const split = [...text.normalize('NFC')], out: string[] = []
  for (const sign of split) if (/^\p{M}$/u.test(sign) && out.length) out[out.length - 1] += sign; else out.push(sign)
  return out
}
export const widthOf = (text: string, size: number): number => signs(text).reduce((sum, sign) => sum + (letter(sign)?.width ?? unknown(sign)), 0) * size / 100

export interface Written { x: number; sign: string; letter?: Letter }
/** Each letter of a line of words with where it begins. */
export function line(text: string, size: number): Written[] {
  let x = 0
  return signs(text).map(sign => { const found = letter(sign), at = x; x += (found?.width ?? unknown(sign)) * size / 100; return { x: at, sign, ...(found && { letter: found }) } })
}
