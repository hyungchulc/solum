// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CardFace, CardList, fitLines, type CardLine } from './components/CardFace'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

const MORE = 24
/** Lines of this height below each other, with a pixel between them. */
const lines = (count: number, height = 20, of: Partial<CardLine> = { entries: 1 }, from = 0): CardLine[] => Array.from({ length: count }, (_, at) => ({ top: from + at * (height + 1), bottom: from + at * (height + 1) + height, ...of }))

describe('what a card shows that has less room than it needs', () => {
  it('is all of it while there is room for it', () => {
    expect(fitLines(lines(5), 104, MORE)).toEqual({ over: [], below: [] })
    expect(fitLines([], 0, MORE)).toEqual({ over: [], below: [] })
  })
  it('is whole lines, and a last one that says how many more there are', () => {
    const shown = fitLines(lines(10), 110, MORE)
    expect(shown).toMatchObject({ end: 83, hidden: 6 }); expect(shown.below).toHaveLength(6)
    // Those that are not in the page count too.
    expect(fitLines(lines(10), 110, MORE, 30).hidden).toBe(36)
    expect(fitLines(lines(2), 500, MORE, 30)).toMatchObject({ end: 41, hidden: 30, below: [] })
  })
  it('never ends in the middle of a line, whatever its height', () => {
    // A heading, a line of text with a higher chip beside it, entries, another heading with entries, and plain text.
    const all: CardLine[] = [
      { top: 0, bottom: 17, heads: true }, { top: 23, bottom: 39 }, { top: 20, bottom: 44 }, ...lines(4, 27, { entries: 1 }, 50),
      { top: 170, bottom: 187, heads: true }, ...lines(2, 40, { entries: 1 }, 191), { top: 280, bottom: 296 }, { top: 295, bottom: 311 },
    ]
    for (let room = 0; room < 310; room++) {
      const { end = NaN, hidden, below } = fitLines(all, room, MORE)
      expect(end, `${room}`).toBeLessThanOrEqual(room + 1)
      expect(all.filter(({ top, bottom }) => top < end - 2 && bottom > end + 2), `${room}`).toEqual([])
      expect(all.filter(({ bottom }) => Math.abs(bottom - end) <= 2).some(({ heads }) => !heads) || !end, `${room}`).toBe(true)
      if (hidden !== undefined) { expect(end + MORE, `${room}`).toBeLessThanOrEqual(room + 1); expect(hidden).toBe(below.filter(({ entries }) => entries).length) }
    }
  })
  it('keeps a name on two lines with the number beside it', () => {
    // As in a small card of Usage: a program, and what is left of it at the end of the row.
    const rows = [0, 38].flatMap(top => [{ top, bottom: top + 34, heads: true }, { top, bottom: top + 15, entries: 1 }])
    expect(fitLines(rows, 40, MORE)).toEqual({ end: 34, over: [], below: rows.slice(2) })
    expect(fitLines(rows, 30, MORE)).toMatchObject({ end: 0 })
  })
  it('has that last line wherever something fits above it, and else the first line alone', () => {
    expect(fitLines(lines(6), 50, MORE)).toMatchObject({ end: 20, hidden: 5 })
    expect(fitLines(lines(6), 30, MORE)).toEqual({ end: 20, over: [], below: expect.objectContaining({ length: 5 }) })
    expect(fitLines(lines(6), 12, MORE)).toMatchObject({ end: 0 })
  })
  it('keeps what a small card is for, also where that leaves no room for the last line', () => {
    // The time, what comes next on two lines, and the day.
    const day = [{ top: 0, bottom: 17 }, { top: 17, bottom: 51, stays: true }, ...lines(5, 22, { entries: 1 }, 52)]
    expect(fitLines(day, 60, MORE)).toEqual({ end: 51, over: [], below: day.slice(2) })
    expect(fitLines(day, 80, MORE)).toMatchObject({ end: 51, hidden: 5 })
    expect(fitLines(day, 45, MORE)).toMatchObject({ end: 17, hidden: 5 })
  })
  it('is what comes next, and what is over leaves first', () => {
    const day = lines(6).map((line, at) => ({ ...line, over: at < 3, at })), shown = fitLines(day, 90, MORE)
    expect(shown.over.map(({ at }) => at)).toEqual([0, 1, 2]); expect(shown).toMatchObject({ end: 62, hidden: 3, below: [] })
    // Only as much of it as is in the way, and the earliest first.
    expect(fitLines(day, 110, MORE).over.map(({ at }) => at)).toEqual([0, 1])
  })
})

describe('a card with a list', () => {
  const HIGH = 20
  /** What the page would measure: entries of one height, and a card with this much room. */
  const measured = (room: () => number) => {
    const sizes: (() => void)[] = []
    vi.stubGlobal('ResizeObserver', class { constructor(change: () => void) { sizes.push(change) } observe() {} disconnect() {} })
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return this.classList.contains('first-card-body') ? room() : 0 })
    // "Entry 3" is the third.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return this.matches('li') ? new DOMRect(0, (parseInt(this.textContent!.slice(6)) - 1) * HIGH, 100, HIGH) : new DOMRect() })
    return () => act(() => { for (const change of sizes) change() })
  }
  const items = (count: number) => Array.from({ length: count }, (_, at) => ({ id: String(at), title: `Entry ${at + 1}` }))
  const draw = (count: number, sized: boolean) => <section data-sized={sized || undefined}><CardFace name="Tasks"><CardList items={items(count)} extra={(_, at) => at >= 4} total={count}>{({ title }) => <button type="button">{title}</button>}</CardList></CardFace></section>
  const gone = () => screen.queryAllByText(/^Entry/).filter(one => one.closest('[data-out]')).length

  it('shows whole entries and opens the others in the card', () => {
    let room = 110
    const resize = measured(() => room), high = () => document.querySelector<HTMLElement>('.first-card-content')!.style.getPropertyValue('--first-card-most')
    render(draw(12, true))
    expect(gone()).toBe(8); expect(high()).toBe('80px')
    fireEvent.click(screen.getByRole('button', { name: '8 more' }))
    expect(gone()).toBe(0); expect(screen.getByRole('group', { name: 'Tasks' }).tabIndex).toBe(0)
    // What is open ends after a whole entry too, in any size of the card.
    expect(high()).toBe('80px'); room = 138; resize(); expect(high()).toBe('100px'); room = 110; resize()
    const less = screen.getByRole('button', { name: 'Show less' }); expect(less.getAttribute('aria-expanded')).toBe('true')
    fireEvent.click(less)
    expect(gone()).toBe(8); expect(screen.queryByRole('group')).toBeNull()
    // It follows the size of the card.
    room = 260; resize()
    expect(gone()).toBe(0); expect(screen.queryByRole('button', { name: /more|less/ })).toBeNull()
  })
  it('has no such line while it is only one or two lines high, and closes what was open', () => {
    let room = 110
    const resize = measured(() => room), small = document.createElement('style')
    render(draw(12, true))
    fireEvent.click(screen.getByRole('button', { name: '8 more' }))
    // As index.css has it for such a card.
    small.textContent = '.first-card-content { --first-card-lines: 2 }'; document.head.append(small)
    try {
      room = 50; resize()
      expect(gone()).toBe(10); expect(screen.queryByRole('button', { name: /more|less/ })).toBeNull()
    } finally { small.remove() }
  })
  it('follows what it lists', async () => {
    measured(() => 110)
    const { rerender } = render(draw(12, true))
    await act(async () => { rerender(draw(7, true)) })
    expect(screen.getByRole('button', { name: '3 more' })).toBeTruthy(); expect(gone()).toBe(3)
    await act(async () => { rerender(draw(5, true)) })
    expect(screen.queryByRole('button', { name: /more/ })).toBeNull(); expect(gone()).toBe(0)
  })
  it('leaves what is over its usual number to that line while it is as high as its content', () => {
    measured(() => 0)
    render(draw(9, false))
    expect(gone()).toBe(0); expect(screen.getAllByRole('listitem').filter(one => one.hasAttribute('data-extra'))).toHaveLength(5)
    fireEvent.click(screen.getByRole('button', { name: '5 more' }))
    expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy()
  })
  it('ends a text with a whole line, and lets nothing of the next one be seen', () => {
    measured(() => 110)
    Object.assign(Range.prototype, { getClientRects: () => Array.from({ length: 12 }, (_, at) => new DOMRect(0, at * 18, 100, 17)) })
    try {
      render(<section data-sized><CardFace name="Remember"><p>Slow is smooth, and smooth is fast.</p></CardFace></section>)
      const { style } = document.querySelector<HTMLElement>('.first-card-content')!
      expect(['most', 'past'].map(name => style.getPropertyValue(`--first-card-${name}`))).toEqual(['71px', '1px'])
      expect(screen.getByRole('button', { name: 'Show more' })).toBeTruthy()
    } finally { Reflect.deleteProperty(Range.prototype, 'getClientRects') }
  })
  it('draws no more of a very long list than fits in any card, and says the whole number', () => {
    measured(() => 110)
    render(draw(1234, true))
    expect(screen.getAllByRole('listitem').length).toBeLessThan(300)
    fireEvent.click(screen.getByRole('button', { name: '1,230 more' }))
    expect(screen.getAllByRole('listitem')).toHaveLength(1234)
  })
})
