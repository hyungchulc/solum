/**
 * Only for tests: reads a QR code back from its squares. It shares nothing with `qrCode.ts`. What it knows comes from the tables that
 * the standard and its readers publish, and it finds a wrong square instead of correcting it.
 */

/** Table 9 at level L, by version: bytes for correction in a block, then how many blocks with how many bytes of data. */
const LEVEL_L: Record<number, readonly [number, ...(readonly [number, number])[]]> = {
  1: [7, [1, 19]], 2: [10, [1, 34]], 3: [15, [1, 55]], 4: [20, [1, 80]], 5: [26, [1, 108]], 6: [18, [2, 68]], 7: [20, [2, 78]], 8: [24, [2, 97]], 9: [30, [2, 116]],
  10: [18, [2, 68], [2, 69]], 11: [20, [4, 81]], 12: [24, [2, 92], [2, 93]], 13: [26, [4, 107]], 14: [30, [3, 115], [1, 116]], 15: [22, [5, 87], [1, 88]], 16: [24, [5, 98], [1, 99]],
  17: [28, [1, 107], [5, 108]], 18: [30, [5, 120], [1, 121]], 19: [28, [3, 113], [4, 114]], 20: [28, [3, 107], [5, 108]], 21: [28, [4, 116], [4, 117]], 22: [28, [2, 111], [7, 112]],
  32: [30, [17, 115]], 40: [30, [19, 118], [6, 119]],
}
/** Annex E: the middles of the small squares. */
const SMALL: Record<number, readonly number[]> = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50], 11: [6, 30, 54], 12: [6, 32, 58], 13: [6, 34, 62],
  14: [6, 26, 46, 66], 15: [6, 26, 48, 70], 16: [6, 26, 50, 74], 17: [6, 30, 54, 78], 18: [6, 30, 56, 82], 19: [6, 30, 58, 86], 20: [6, 34, 62, 90], 21: [6, 28, 50, 72, 94], 22: [6, 26, 50, 74, 98],
  32: [6, 34, 60, 86, 112, 138], 40: [6, 30, 58, 86, 114, 142, 170],
}
/** Annex C: level L with each mask. */
export const FORMATS = ['111011111000100', '111001011110011', '111110110101010', '111100010011101', '110011000101111', '110001100011000', '110110001000001', '110100101110110']
/** Annex D. */
export const VERSIONS: Record<number, string> = {
  7: '000111110010010100', 8: '001000010110111100', 9: '001001101010011001', 10: '001010010011010011', 11: '001011101111110110', 12: '001100011101100010', 13: '001101100001000111', 14: '001110011000001101',
  15: '001111100100101000', 16: '010000101101111000', 17: '010001010001011101', 18: '010010101000010111', 19: '010011010100110010', 20: '010100100110100110', 21: '010101011010000011', 22: '010110100011001001', 32: '100000100111010101', 40: '101000110001101001',
}
const FINDER = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111']

/** The powers of 2 in the field, and back. */
const power: number[] = [], log: number[] = []
for (let i = 0, value = 1; i < 255; i++) { power[i] = value; log[value] = i; value *= 2; if (value > 255) value ^= 0b1_0001_1101 }

function must(good: boolean, what: string): asserts good { if (!good) throw new Error('No QR code: ' + what) }

export function readQrCode(rows: readonly (readonly boolean[])[]): { text: string; version: number; mask: number } {
  const size = rows.length, version = (size - 17) / 4, table = LEVEL_L[version], middles = SMALL[version]
  must(!!table && !!middles && rows.every(row => row.length === size), 'its size')
  const at = (row: number, column: number) => rows[row]![column] ? '1' : '0'
  const seen = rows.map(row => row.map(() => false))
  const expect = (row: number, column: number, wanted: string, what: string) => { must(at(row, column) === wanted, `${what} at row ${row}, column ${column}`); seen[row]![column] = true }

  for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]] as const) {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) if (top + r >= 0 && left + c >= 0 && top + r < size && left + c < size) expect(top + r, left + c, FINDER[r]?.[c] ?? '0', 'a large square')
  }
  for (let i = 8; i < size - 8; i++) { expect(6, i, i % 2 ? '0' : '1', 'the line'); expect(i, 6, i % 2 ? '0' : '1', 'the line') }
  for (const row of middles) for (const column of middles) if (!(row < 9 && column < 9 || row < 9 && column > size - 9 || row > size - 9 && column < 9)) {
    ['11111', '10001', '10101', '10001', '11111'].forEach((line, r) => [...line].forEach((wanted, c) => expect(row - 2 + r, column - 2 + c, wanted, 'a small square')))
  }
  expect(size - 8, 8, '1', 'the dark one')
  // From the highest bit: figure 25 of the standard.
  const first = [...[0, 1, 2, 3, 4, 5, 7, 8].map(column => [8, column] as const), ...[7, 5, 4, 3, 2, 1, 0].map(row => [row, 8] as const)]
  const second = [...[1, 2, 3, 4, 5, 6, 7].map(row => [size - row, 8] as const), ...[8, 7, 6, 5, 4, 3, 2, 1].map(column => [8, size - column] as const)]
  const [format, again] = [first, second].map(places => places.map(([row, column]) => { seen[row]![column] = true; return at(row, column) }).join(''))
  const mask = FORMATS.indexOf(format!)
  must(mask >= 0 && again === format, 'its format')
  if (version >= 7) for (let i = 0; i < 18; i++) {
    const wanted = VERSIONS[version]?.[17 - i], a = Math.floor(i / 3), b = size - 11 + i % 3
    must(!!wanted, 'no known bits of version ' + version)
    expect(a, b, wanted, 'the version'); expect(b, a, wanted, 'the version')
  }

  const masked = [
    (i: number, j: number) => (i + j) % 2, (i: number) => i % 2, (_: number, j: number) => j % 3, (i: number, j: number) => (i + j) % 3, (i: number, j: number) => ((i >> 1) + Math.trunc(j / 3)) % 2,
    (i: number, j: number) => (i * j) % 6, (i: number, j: number) => ((i * j) % 2 + (i * j) % 3) % 2, (i: number, j: number) => ((i * j) % 3 + (i + j) % 2) % 2,
  ][mask]!
  let bits = '', row = size - 1, column = size - 1, up = true
  while (column > 0) {
    for (const c of [column, column - 1]) if (!seen[row]![c]) bits += masked(row, c) === 0 ? at(row, c) === '1' ? '0' : '1' : at(row, c)
    row += up ? -1 : 1
    if (row < 0 || row === size) { up = !up; row += up ? -1 : 1; column -= 2; if (column === 6) column-- }
  }
  const [checks, ...groups] = table, sizes = groups.flatMap(([count, bytes]) => Array<number>(count).fill(bytes))
  const all = Array.from({ length: Math.floor(bits.length / 8) }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8), 2)), blocks = sizes.map((): number[] => [])
  must(all.length === sizes.reduce((sum, bytes) => sum + bytes + checks, 0) && /^0*$/.test(bits.slice(all.length * 8).replace(/./g, '0')), 'as many bytes as its version has')
  let next = 0
  for (let i = 0; i < Math.max(...sizes); i++) sizes.forEach((bytes, b) => { if (i < bytes) blocks[b]!.push(all[next++]!) })
  for (let i = 0; i < checks; i++) blocks.forEach(block => block.push(all[next++]!))
  for (const block of blocks) for (let root = 0; root < checks; root++) {
    // Each block, read as a polynomial, is 0 at each power of 2.
    let value = 0
    for (const byte of block) value = (value ? power[(log[value]! + root) % 255]! : 0) ^ byte
    must(value === 0, 'a mistake in a block')
  }

  const data = blocks.flatMap((block, b) => block.slice(0, sizes[b])).map(byte => byte.toString(2).padStart(8, '0')).join(''), long = version < 10 ? 8 : 16
  must(data.startsWith('0100'), 'it holds no bytes')
  const length = parseInt(data.slice(4, 4 + long), 2), end = 4 + long + length * 8
  must(end <= data.length && /^0{0,4}$/.test(data.slice(end, end + 4)), 'its length')
  const bytes = Array.from({ length }, (_, i) => parseInt(data.slice(4 + long + i * 8, 12 + long + i * 8), 2))
  return { text: new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes)), version, mask }
}
