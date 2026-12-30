import { describe, expect, it } from 'vitest'
import { correctionOf, formatBits, qrCode, versionBits } from './qrCode'
import { FORMATS, readQrCode, VERSIONS } from './qrReader'

const code = (address: string) => `solum://pair?${new URLSearchParams({ v: '1', address, secret: 'solum_pair_' + 'Ab3_-'.repeat(9).slice(0, 43) })}`
/** With an address of the length that Solum takes at most, `deviceAddress` in packages/core/src/adapters/devices.ts. */
const LONGEST = 'https://' + ('a'.repeat(62) + '.').repeat(5).slice(0, 300 - 'https://'.length - ':9443'.length) + ':9443'
/** What the standard says that each version holds in bytes at level L. */
const HOLDS = [17,32,53,78,106,134,154,192,230,271,321,367,425,458,520,586,644,718,792,858,929,1003,1091,1171,1273,1367,1465,1528,1628,1732,1840,1952,2068,2188,2303,2431,2563,2699,2809,2953]

describe('a QR code', () => {
  it('has the correction of the examples in the standard and in public guides', () => {
    // ISO/IEC 18004, Annex I: 01234567 in version 1-M.
    expect(correctionOf([0x10,0x20,0x0c,0x56,0x61,0x80,0xec,0x11,0xec,0x11,0xec,0x11,0xec,0x11,0xec,0x11], 10)).toEqual([0xa5,0x24,0xd4,0xc1,0xed,0x36,0xc7,0x87,0x2c,0x55])
    // The guide of Thonky: HELLO WORLD in version 1-M.
    expect(correctionOf([32,91,11,120,209,114,220,77,67,64,236,17,236,17,236,17], 10)).toEqual([196,35,39,119,235,215,231,226,93,23])
  })
  it('has the bits for format and version of the tables in the standard', () => {
    expect(FORMATS.map((_, mask) => formatBits(mask).toString(2).padStart(15, '0'))).toEqual(FORMATS)
    for (const [version, bits] of Object.entries(VERSIONS)) expect(versionBits(Number(version)).toString(2).padStart(18, '0'), version).toBe(bits)
  })
  it('is read back as the same text, for a usual code and for the longest address', () => {
    const usual = code('https://my-mac.tail1234.ts.net:9443'), longest = code(LONGEST)
    expect(LONGEST).toHaveLength(300)
    expect(readQrCode(qrCode(usual)!)).toMatchObject({ text: usual, version: 6 })
    expect(readQrCode(qrCode(longest)!)).toMatchObject({ text: longest, version: 13 })
  })
  it('takes the smallest version that holds the bytes, and none for a longer text', () => {
    HOLDS.forEach((bytes, i) => { expect(qrCode('x'.repeat(bytes))!.length, `version ${i + 1}`).toBe(i * 4 + 21); if (HOLDS[i + 1]) expect(qrCode('x'.repeat(bytes + 1))!.length).toBe(i * 4 + 25) })
    expect(qrCode('x'.repeat(2954))).toBeUndefined()
  }, 60_000)
  it('is read back when it is full, short, empty and in other letters, and with every mask', () => {
    const texts = [...HOLDS.flatMap((bytes, i) => i < 22 || i === 31 || i === 39 ? ['x'.repeat(bytes), 'y'.repeat(bytes - 1)] : []), '', '한글 코드 🙂 ü', ...Array.from({ length: 200 }, (_, i) => String(Math.sin(i + 1)).repeat(1 + i % 9))]
    const masks = new Set(texts.map(text => { const read = readQrCode(qrCode(text)!); expect(read.text).toBe(text); return read.mask }))
    expect([...masks].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  }, 60_000)
  it('is not taken as good by the reader of these tests when a square is wrong', () => {
    const rows = qrCode(code('https://my-mac.tail1234.ts.net:9443'))!, size = rows.length
    for (const [x, y] of [[0, 0], [8, 3], [10, 6], [size - 1, size - 1], [20, 20], [9, size - 1]] as const) {
      const wrong = rows.map((row, r) => row.map((dark, c) => r === y && c === x ? !dark : dark))
      expect(() => readQrCode(wrong), `${x}, ${y}`).toThrow('No QR code')
    }
  })
})
