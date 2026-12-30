/**
 * A text as a QR code (ISO/IEC 18004), so that no library is needed for it: bytes in UTF-8 with error correction L, in the
 * smallest version that holds them. L, because a screen has no stains, and fewer squares are larger ones.
 */

/** For each version from 1 to 40 at level L: the bytes for correction in one block, and the blocks. */
const CORRECTION = [7,10,15,20,26,18,20,24,30,18,20,24,26,30,22,24,28,30,28,28,28,28,30,30,26,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30]
const BLOCKS = [1,1,1,1,1,2,2,2,2,4,4,4,4,4,6,6,6,6,7,8,8,9,9,10,12,12,12,13,14,15,16,17,18,19,19,20,21,22,24,25]

/** All bytes that the squares of a version have room for, with those for correction. */
function bytesIn(version: number) {
  const across = version < 2 ? 0 : Math.floor(version / 7) + 2
  return Math.floor(((16 * version + 128) * version + 64 - (across && (25 * across - 10) * across - 55) - (version < 7 ? 0 : 36)) / 8)
}

/** In the field of 256 numbers of the standard, x^8 + x^4 + x^3 + x^2 + 1. */
function times(a: number, b: number) {
  let product = 0
  for (let bit = 7; bit >= 0; bit--) product = product << 1 ^ (product >> 7) * 0x11d ^ (b >> bit & 1) * a
  return product
}
/** What Reed and Solomon add to a block: the rest of a division by (x - 1)(x - 2)(x - 4)… */
export function correctionOf(block: readonly number[], count: number): number[] {
  const divisor: number[] = [...Array<number>(count - 1).fill(0), 1]
  for (let i = 0, root = 1; i < count; i++, root = times(root, 2)) for (let j = 0; j < count; j++) divisor[j] = times(divisor[j]!, root) ^ (divisor[j + 1] ?? 0)
  const rest = Array<number>(count).fill(0)
  for (const byte of block) {
    const factor = byte ^ rest.shift()!
    rest.push(0)
    divisor.forEach((part, i) => { rest[i]! ^= times(part, factor) })
  }
  return rest
}

/** The bits, and behind them the rest of a division, by which a reader finds mistakes in them. */
function guarded(bits: number, length: number, divisor: number) {
  let rest = bits
  for (let i = 0; i < length; i++) rest = rest << 1 ^ (rest >> length - 1) * divisor
  return bits << length | rest
}
/** Says "level L" and the mask. */
export const formatBits = (mask: number) => guarded(1 << 3 | mask, 10, 0x537) ^ 0x5412
export const versionBits = (version: number) => guarded(version, 12, 0x1f25)

const MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_, y) => y % 2 === 0, x => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => x * y % 2 + x * y % 3 === 0,
  (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0,
]

/** The text with its length, filled up, in blocks with their correction, one byte of each block in turn. Undefined when it is too long. */
function bytesOf(text: string): { version: number; bytes: number[] } | undefined {
  const given = [...new TextEncoder().encode(text)]
  const roomIn = (version: number) => bytesIn(version) - CORRECTION[version - 1]! * BLOCKS[version - 1]!
  const version = CORRECTION.findIndex((_, i) => given.length + (i < 9 ? 2 : 3) <= roomIn(i + 1)) + 1
  if (!version) return
  const all = roomIn(version), length = version < 10 ? [given.length] : [given.length >> 8, given.length & 255]
  // 4 bits say "bytes", so all that follows is moved by half a byte. The 4 bits at the end say that it is over.
  const halves = [4, ...[...length, ...given].flatMap(byte => [byte >> 4, byte & 15]), 0], data: number[] = []
  for (let i = 0; i < halves.length; i += 2) data.push(halves[i]! << 4 | halves[i + 1]!)
  for (let i = 0; data.length < all; i++) data.push(i % 2 ? 0x11 : 0xec)

  // The last blocks have one byte more when it does not come out even.
  const count = BLOCKS[version - 1]!, size = Math.floor(all / count), short = count - all % count
  const blocks = Array.from({ length: count }, (_, i) => { const from = i * size + Math.max(0, i - short); return data.slice(from, from + size + (i < short ? 0 : 1)) })
  const checks = blocks.map(block => correctionOf(block, CORRECTION[version - 1]!))
  const inTurn = (parts: number[][]) => Array.from({ length: Math.max(...parts.map(part => part.length)) }, (_, i) => parts.flatMap(part => part[i] ?? [])).flat()
  return { version, bytes: [...inTurn(blocks), ...inTurn(checks)] }
}

/** How hard it is to read, by the four rules of the standard. */
function badness(rows: boolean[][]) {
  let points = 0, dark = 0
  const lines = rows.map(row => row.map(Number).join('')), size = rows.length
  for (const line of [...lines, ...rows.map((_, x) => lines.map(line => line[x]).join(''))]) {
    for (const [run] of line.matchAll(/0{5,}|1{5,}/g)) points += run.length - 2
    points += 40 * [...line.matchAll(/(?=10111010000|00001011101)/g)].length
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    dark += Number(rows[y]![x])
    if (x && y && rows[y]![x] === rows[y]![x - 1] && rows[y]![x] === rows[y - 1]![x] && rows[y]![x] === rows[y - 1]![x - 1]) points += 3
  }
  return points + 10 * Math.floor(Math.abs(dark * 20 / size ** 2 - 10))
}

/** The rows from the top, true is dark, without the light border of 4 squares that a reader needs. Undefined for a text that no version holds. */
export function qrCode(text: string): boolean[][] | undefined {
  const made = bytesOf(text)
  if (!made) return
  const { version, bytes } = made, size = version * 4 + 17
  /** What is no data. */
  const fixed: (boolean | undefined)[][] = Array.from({ length: size }, () => Array<undefined>(size).fill(undefined))
  const put = (x: number, y: number, dark: boolean) => { if (x >= 0 && y >= 0 && x < size && y < size) fixed[y]![x] = dark }

  for (let i = 0; i < size; i++) { put(i, 6, i % 2 === 0); put(6, i, i % 2 === 0) }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) {
    const ring = Math.max(Math.abs(x), Math.abs(y))
    put(cx + x, cy + y, ring !== 2 && ring !== 4)
  }
  const across = version < 2 ? 0 : Math.floor(version / 7) + 2, step = Math.floor((version * 8 + across * 3 + 5) / (across * 4 - 4)) * 2
  const centers = Array.from({ length: across }, (_, i) => i ? size - 7 - (across - 1 - i) * step : 6)
  for (const cy of centers) for (const cx of centers) {
    // Not where the three large ones are.
    if (cx === 6 && (cy === 6 || cy === size - 7) || cy === 6 && cx === size - 7) continue
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) put(cx + x, cy + y, Math.max(Math.abs(x), Math.abs(y)) !== 1)
  }
  if (version >= 7) for (let i = 0, bits = versionBits(version); i < 18; i++) {
    const a = size - 11 + i % 3, b = Math.floor(i / 3), dark = (bits >> i & 1) === 1
    put(a, b, dark); put(b, a, dark)
  }
  /** Twice, each with 15 bits, and the square that is always dark. */
  const format = (mask: number) => {
    for (let i = 0, bits = formatBits(mask); i < 15; i++) {
      const dark = (bits >> i & 1) === 1
      put(8, i < 6 ? i : i < 8 ? i + 1 : size - 15 + i, dark)
      put(i < 8 ? size - 1 - i : i < 9 ? 7 : 14 - i, 8, dark)
    }
    put(8, size - 8, true)
  }
  format(0)

  /** Two columns at a time from the right, up and down in turn, past the column of the line of dots. */
  const places: [number, number][] = []
  for (let right = size - 1, up = true; right > 0; right -= right === 8 ? 3 : 2, up = !up) for (let i = 0; i < size; i++) for (const x of [right, right - 1]) {
    const y = up ? size - 1 - i : i
    if (fixed[y]![x] === undefined) places.push([x, y])
  }
  const candidates = MASKS.map((masked, mask) => {
    format(mask)
    const rows = fixed.map(row => row.map(dark => dark ?? false))
    // A few squares at the end can be left over. They count as light.
    places.forEach(([x, y], i) => { rows[y]![x] = ((bytes[i >> 3] ?? 0) >> 7 - i % 8 & 1) === 1 !== masked(x, y) })
    return { rows, points: badness(rows) }
  })
  return candidates.reduce((best, next) => next.points < best.points ? next : best).rows
}
