import type { Point } from './letters'

export interface Rect { x: number; y: number; width: number; height: number }

const CELL = 5
/** What it costs when words stand on other words, on a line, and on a part that is not theirs. Per cell. */
const WORDS = 12, INK = 6, PART = 1.5, AIR = 0.02

/**
 * What is where in a drawing, in small squares: lines, the inside of each part, what only has a tint, and words. So it is found out quickly
 * whether words can stand somewhere, whatever form is there.
 */
export class Sheet {
  private readonly across: number
  private readonly down: number
  private readonly ink: Uint8Array
  private readonly words: Uint8Array
  /** The part that lies on top, by its number from 1, and the last tint. */
  private readonly top: Int16Array
  private readonly air: Int16Array

  constructor({ width, height }: { width: number; height: number }) {
    this.across = Math.ceil(width / CELL)
    this.down = Math.ceil(height / CELL)
    const count = this.across * this.down
    this.ink = new Uint8Array(count); this.words = new Uint8Array(count); this.top = new Int16Array(count); this.air = new Int16Array(count)
  }

  private at([x, y]: Point): number {
    const [column, row] = [Math.floor(x / CELL), Math.floor(y / CELL)]
    return column < 0 || row < 0 || column >= this.across || row >= this.down ? -1 : row * this.across + column
  }
  private each({ x, y, width, height }: Rect, use: (cell: number) => boolean | void): boolean {
    const [left, top, right, bottom] = [Math.floor(x / CELL), Math.floor(y / CELL), Math.floor((x + width) / CELL), Math.floor((y + height) / CELL)]
    for (let row = top; row <= bottom; row++) for (let column = left; column <= right; column++)
      if (use(column < 0 || row < 0 || column >= this.across || row >= this.down ? -1 : row * this.across + column) === false) return false
    return true
  }
  /** Each cell whose middle is inside the lines. */
  private in(lines: readonly (readonly Point[])[], use: (cell: number) => void) {
    for (let row = 0; row < this.down; row++) {
      const y = (row + 0.5) * CELL, cuts: number[] = []
      for (const line of lines) for (let at = 1; at < line.length; at++) {
        const [x1, y1] = line[at - 1]!, [x2, y2] = line[at]!
        if (y1 <= y !== y2 <= y) cuts.push(x1 + (y - y1) / (y2 - y1) * (x2 - x1))
      }
      cuts.sort((a, b) => a - b)
      for (let at = 1; at < cuts.length; at += 2)
        for (let column = Math.max(0, Math.ceil(cuts[at - 1]! / CELL - 0.5)); column < this.across && (column + 0.5) * CELL < cuts[at]!; column++) use(row * this.across + column)
    }
  }
  private walk([x1, y1]: Point, [x2, y2]: Point, use: (cell: number) => void) {
    const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / (CELL * 0.6)))
    let last = -1
    for (let step = 0; step <= steps; step++) { const cell = this.at([x1 + (x2 - x1) * step / steps, y1 + (y2 - y1) * step / steps]); if (cell >= 0 && cell !== last) use(last = cell) }
  }

  draw(points: readonly Point[]) { for (let at = 1; at < points.length; at++) this.walk(points[at - 1]!, points[at]!, cell => { this.ink[cell] = 1 }) }
  fill(rect: Rect) { this.each(rect, cell => { if (cell >= 0) this.ink[cell] = 1 }) }
  write(rect: Rect) { this.each(rect, cell => { if (cell >= 0) this.words[cell] = 1 }) }
  /** A part lies on what was there before, and hides it. */
  ground(lines: readonly (readonly Point[])[], index: number) { this.in(lines, cell => { this.top[cell] = index + 1; this.ink[cell] = 0; this.air[cell] = 0 }) }
  /** What is filled with an area, which is not seen outside of `of`. */
  tint(lines: readonly (readonly Point[])[], index: number, of?: readonly (readonly Point[])[]) {
    const there = of && new Set<number>()
    if (of) this.in(of, cell => { there!.add(cell) })
    this.in(lines, cell => { if (there && !there.has(cell)) return; this.air[cell] = index + 1; this.top[cell] = 0 })
  }

  isIn(rect: Rect, index: number): boolean { return this.each(rect, cell => cell >= 0 && this.top[cell] === index + 1 && !this.ink[cell] && !this.words[cell]) }
  isTinted(rect: Rect, index: number): boolean { return this.each(rect, cell => cell >= 0 && this.air[cell] === index + 1 && !this.top[cell] && !this.ink[cell] && !this.words[cell]) }
  /** Some points of a tint where nothing stands. */
  freeOf(index: number): Point[] | undefined {
    const found: Point[] = []
    for (let row = 1; row < this.down; row += 2) for (let column = 1; column < this.across; column += 2) {
      const cell = row * this.across + column
      if (this.air[cell] === index + 1 && !this.top[cell] && !this.ink[cell] && !this.words[cell]) found.push([(column + 0.5) * CELL, (row + 0.5) * CELL])
    }
    return found.length ? found : undefined
  }

  /** How much is under words that stand there. They are not to cover the part that they name either, but the parts around it are free. */
  cost(rect: Rect, index: number, around: ReadonlySet<number>): number {
    let sum = 0
    this.each(rect, cell => {
      if (cell < 0) { sum += WORDS; return }
      const top = this.top[cell]! - 1
      if (this.words[cell]) sum += WORDS
      if (this.ink[cell]) sum += INK
      if (top >= 0) sum += top === index ? 2 * PART : around.has(top) ? AIR : PART
      if (this.air[cell]) sum += AIR
    })
    return sum
  }
  /** What a thin line from words to their part goes over. */
  cross(from: Point, to: Point, index: number): number {
    let sum = 0
    this.walk(from, to, cell => { sum += this.words[cell] ? WORDS : this.top[cell] === index + 1 ? 0 : this.ink[cell] ? 1.6 : this.top[cell] ? 0.35 : 0 })
    return sum
  }
}
