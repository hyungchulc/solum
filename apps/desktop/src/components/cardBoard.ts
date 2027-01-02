import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { DASHBOARD_LIMITS, type DashboardWidth } from '../../../../packages/core/src/settings/dashboardLayout'
import { acrossRow, CARD_GAP, exchangeCards, inReadingOrder, makeRoom, placeCards, roundShare, SMALLEST_CARD, type ArrangedCard, type CardToPlace, type PlacedCard } from '../../../../packages/core/src/settings/dashboardPlaces'
import { keepsNativeMenu } from '../contextMenu'
import { scrollAtEdges } from './edgeScroll'

/** How near to the edge of another card an edge is pulled to it, and how far the pointer goes before a press moves or resizes a card: further on a line or a button, because a hand that slips there still means to click it. */
const PULL = 6, STARTS = { move: 5, clicked: 8, size: 3 }
/** As long as the cards glide to their places (see `data-glide` in index.css). */
const GLIDE_MS = 180
/** A press on one of these is meant for it, and not for the card. */
const CONTROLS = 'input, select, textarea, label, dialog, pre, code, [contenteditable], [draggable="true"], [role="menu"]'
/** A press on one of these clicks it, and moves the card once the pointer goes. */
const CLICKED = 'button, a, summary, [role="button"], [role="link"]'
/** What somebody holds of a card: all of it, or the edge that changes its size. */
export type Grip = 'move' | 'end' | 'bottom' | 'corner'
export interface Arrangement { width: DashboardWidth; cards: ArrangedCard[] }
/** What the person has changed, with every card as it is now, in reading order. A `height` is there for a card that has one of its own. */
export interface BoardChange { id: string; what: 'moved' | 'sized' | /** With a key. */ 'stepped' | 'fitted'; width: DashboardWidth; cards: (ArrangedCard & { x: number })[]; size: { width: number; height: number } }

interface Pointer { x: number; y: number; /** Nothing pulls while Command or Control is held. */ free: boolean }
interface Box { left: number; top: number; width: number; height: number }
/** A line that an edge can be pulled to: where the edge is then, as a share of the row or in pixels from the top, and the card that it comes from. */
interface Mark { at: number; share: number; of?: PlacedCard; line?: 'start' | 'end' | 'before' | 'after' | 'wide' | 'bottom' | 'high' }

const px = (value: number) => `${value}px`
const between = (value: number, least: number, most: number) => Math.min(Math.max(value, least), Math.max(least, most))
const endOf = ({ top, height }: { top: number; height: number }) => top + height + CARD_GAP
const heightOf = (cards: readonly PlacedCard[]) => Math.max(0, ...cards.map(card => endOf(card) - CARD_GAP))
const boxOf = (card: PlacedCard, row: number): Box => ({ ...acrossRow(card, row), top: card.top, height: card.height })
const samePicture = (a: readonly PlacedCard[], b: readonly PlacedCard[]) => a.every(one => b.some(other => one.id === other.id && one.x === other.x && one.top === other.top && one.width === other.width && one.height === other.height))
/** The cards beside it, above it and below it. Those further away would pull at every other pixel. */
const near = (cards: readonly PlacedCard[], { top, height }: { top: number; height: number }) => cards.filter(other => other.top < top + height + 2 * CARD_GAP && endOf(other) > top - CARD_GAP)
const pullOf = (marks: readonly Mark[], edge: number) => marks.reduce<Mark | undefined>((best, mark) => Math.abs(mark.at - edge) <= Math.min(PULL, best ? Math.abs(best.at - edge) - 0.01 : PULL) ? mark : best, undefined)

/** Where the start of a card that is moved lines up. */
function startMarks({ width }: PlacedCard, others: readonly PlacedCard[], row: number): Mark[] {
  const last = roundShare(1 - width)
  return [{ share: 0 }, { share: last }, ...others.flatMap(of => [
    { share: of.x, of, line: 'start' as const }, { share: of.x + of.width - width, of, line: 'end' as const }, { share: of.x + of.width, of, line: 'after' as const }, { share: of.x - width, of, line: 'before' as const },
  ])].map(mark => ({ ...mark, share: roundShare(mark.share) })).filter(({ share }) => share >= 0 && share <= last).map(mark => ({ ...mark, at: acrossRow({ x: mark.share, width }, row).left }))
}
/** Where the end of a card that is resized lines up. */
function endMarks({ x }: PlacedCard, others: readonly PlacedCard[], row: number): Mark[] {
  return [{ share: 1 }, ...others.flatMap(of => [{ share: of.x + of.width, of, line: 'end' as const }, { share: of.x, of, line: 'before' as const }, { share: x + of.width, of, line: 'wide' as const }])]
    .map(mark => ({ ...mark, share: roundShare(mark.share) })).filter(({ share }) => share > x && share <= 1).map(mark => ({ ...mark, at: Math.round(mark.share * (row + CARD_GAP)) - CARD_GAP }))
}
/** Where the bottom of a card that is resized lines up. What is above or below it moves with it, so there only the same height counts. */
function bottomMarks(card: PlacedCard, others: readonly PlacedCard[]): Mark[] {
  return others.flatMap(of => [
    ...(of.x + of.width <= card.x || of.x >= card.x + card.width ? [{ at: of.top + of.height, share: 0, of, line: 'bottom' as const }] : []), { at: card.top + of.height, share: 0, of, line: 'high' as const },
  ])
}

/** The thin lines that say what the card lines up with now. */
function linesOf(marks: readonly Mark[], own: Box, cards: readonly PlacedCard[], row: number): Box[] {
  const lines: Box[] = [], middle = CARD_GAP / 2
  for (const { of, line } of marks) {
    const found = of && cards.find(({ id }) => id === of.id)
    if (!found || !line) continue
    const other = boxOf(found, row), top = Math.min(own.top, other.top), left = Math.min(own.left, other.left)
    const down = { top, width: 0, height: Math.max(own.top + own.height, other.top + other.height) - top }
    if (line === 'start') lines.push({ ...down, left: own.left })
    else if (line === 'end') lines.push({ ...down, left: own.left + own.width })
    else if (line === 'after') lines.push({ ...down, left: own.left - middle })
    else if (line === 'before') lines.push({ ...down, left: own.left + own.width + middle })
    else if (line === 'bottom') lines.push({ left, top: own.top + own.height, width: Math.max(own.left + own.width, other.left + other.width) - left, height: 0 })
    else for (const box of [own, other]) lines.push(line === 'wide' ? { left: box.left, top: box.top - middle, width: box.width, height: 0 } : { left: box.left - middle, top: box.top, width: 0, height: box.height })
  }
  return lines
}

/** A press that has moved something does not click it as well, also when it was broken off and the button is still down. */
function dropClick() {
  const press = new AbortController(), { signal } = press
  // The click of a key has no detail.
  window.addEventListener('click', click => { if (click.detail) { click.preventDefault(); click.stopPropagation() } }, { signal, capture: true })
  for (const kind of ['pointerup', 'pointercancel', 'pointerdown']) window.addEventListener(kind, () => setTimeout(() => press.abort()), { signal, capture: true })
}

/** The part of the board that works on the page. `arrange` and `tell` are asked when they are needed, so they say what is true then. */
function openBoard({ grid, marks, arrange, tell, onWidth, onGlide }: {
  grid: HTMLElement; marks: HTMLElement; arrange: (row: number) => Arrangement | undefined; tell: (change: BoardChange) => Promise<boolean>; onWidth: (width: DashboardWidth) => void; onGlide: (glides: boolean) => void
}) {
  let row = 0, width: DashboardWidth = 'wide', placed: PlacedCard[] = [], session: AbortController | undefined, gliding: ReturnType<typeof setTimeout> | undefined
  /** The heights that the person has given, and where each element stands. */
  let heights = new Map<string, number | undefined>()
  const stands = new WeakMap<HTMLElement, string>(), watched = new Set<Element>()
  const elements = () => new Map([...grid.children].flatMap(element => element instanceof HTMLElement && element.dataset.cardId ? [[element.dataset.cardId, element] as const] : []))
  const backwards = () => getComputedStyle(grid).direction === 'rtl'

  /** Each card as high as it is on the page. All are set before the first is read, so the page is laid out once. */
  function measured(cards: readonly ArrangedCard[]): CardToPlace[] {
    const all = elements(), there = cards.flatMap(card => { const element = all.get(card.id); return element ? [{ card, element }] : [] })
    for (const { card: { id, x = placed.find(one => one.id === id)?.x ?? 0, width, height }, element } of there) {
      element.style.inlineSize = px(acrossRow({ x, width }, row).width)
      element.style.blockSize = height === undefined ? '' : px(height)
      element.toggleAttribute('data-sized', height !== undefined)
    }
    return there.map(({ card, element }) => ({ ...card, height: element.offsetHeight }))
  }
  function stand(element: HTMLElement, left: number, top: number) {
    const place = `translate(${px(backwards() ? -left : left)}, ${px(top)})`
    if (stands.get(element) === place) return
    stands.set(element, place); element.style.transform = place
  }
  /** Puts the cards where they belong. They glide there, apart from `held`, which follows the pointer, and from one that is new. */
  function paint(cards: readonly PlacedCard[], { glide = true, held, height = 0 }: { glide?: boolean; held?: string; height?: number } = {}) {
    grid.toggleAttribute('data-glide', glide)
    const all = elements(), fresh: HTMLElement[] = []
    for (const card of cards) {
      const element = all.get(card.id)
      if (!element || card.id === held) continue
      const { left } = acrossRow(card, row)
      if (!element.hasAttribute('data-placed')) fresh.push(element)
      stand(element, left, card.top)
    }
    grid.style.blockSize = px(Math.max(height, heightOf(cards)))
    if (!fresh.length) return
    // Without this, a new card would come from the corner of the board.
    void grid.offsetHeight
    for (const element of fresh) element.setAttribute('data-placed', '')
  }
  function lay(glide = true) {
    const across = grid.clientWidth, same = across === row
    if (session || !across) return
    const now = arrange(across)
    if (!now) return
    row = across; width = now.width; heights = new Map(now.cards.map(card => [card.id, card.height]))
    onWidth(width)
    placed = placeCards(measured(now.cards))
    // How many whole pixels a card without a place of its own takes is known once it has one.
    const all = elements()
    if (placed.some(card => all.get(card.id)!.style.inlineSize !== px(acrossRow(card, row).width))) placed = placeCards(measured(now.cards))
    paint(placed, { glide: glide && same })
    for (const element of watched) if (!element.isConnected) { observer?.unobserve(element); watched.delete(element) }
    for (const element of all.values()) if (!watched.has(element)) { watched.add(element); observer?.observe(element) }
  }
  const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => lay())
  // The row is as wide as what it is in. The height of the board itself changes with each look at it.
  if (grid.parentElement) observer?.observe(grid.parentElement)

  /** The outline of the place that the card gets, and the lines. */
  let drawn = ''
  function draw(landing?: Box, lines: readonly Box[] = []) {
    const now = JSON.stringify([landing, lines])
    if (now === drawn) return
    drawn = now
    marks.replaceChildren(...[...(landing ? [landing] : []), ...lines].map((box, at) => {
      const element = document.createElement('i')
      element.className = landing && !at ? 'first-landing' : 'first-line'
      Object.assign(element.style, { insetInlineStart: px(box.left), insetBlockStart: px(box.top), inlineSize: px(box.width || 1), blockSize: px(box.height || 1) })
      return element
    }))
  }
  /** Keeps what the person has done. When it cannot be kept, the cards go back to where they were. */
  function keep(id: string, what: BoardChange['what'], next: readonly PlacedCard[]) {
    placed = placeCards(inReadingOrder(next)); paint(placed)
    onGlide(true); clearTimeout(gliding); gliding = setTimeout(() => onGlide(false), GLIDE_MS)
    const card = placed.find(one => one.id === id)!
    void tell({ id, what, width, size: { width: acrossRow(card, row).width, height: Math.round(card.height) }, cards: inReadingOrder(placed).map(({ id, x, width }) => ({ id, x, width, height: heights.get(id) })) }).then(kept => { if (!kept) lay() })
  }
  const inGrid = ({ x, y }: { x: number; y: number }) => { const box = grid.getBoundingClientRect(); return { across: backwards() ? box.right - x : x - box.left, down: y - box.top } }

  /** Follows one press until it is let go, or broken off. `begin` is asked for what to do with each move once it has gone far enough. */
  function follow(event: ReactPointerEvent<HTMLElement>, grip: Grip, begin: () => (at: Pointer) => void, end: (kept: boolean) => void) {
    const { pointerId, buttons, clientX, clientY } = event, stop = new AbortController(), { signal } = stop
    const clicks = grip === 'move' && event.target instanceof Element && !!event.target.closest(CLICKED), starts = clicks ? STARTS.clicked : STARTS[grip === 'move' ? 'move' : 'size']
    let at: Pointer = { x: clientX, y: clientY, free: false }, move: ((at: Pointer) => void) | undefined
    session = stop
    // WebKit can start a text selection before the first pointermove. What is clicked has no text to select, and gets the focus by its press.
    if (!clicks) event.preventDefault()
    const finish = (kept: boolean) => {
      if (signal.aborted) return
      stop.abort(); session = undefined
      grid.removeAttribute('data-held')
      // Nothing was laid out during the press.
      if (move) end(kept); else lay()
    }
    const go = (next: PointerEvent) => {
      at = { x: next.clientX, y: next.clientY, free: next.metaKey || next.ctrlKey }
      if (!move) {
        if (Math.hypot(at.x - clientX, at.y - clientY) < starts) return
        const selection = window.getSelection()
        if (selection?.anchorNode && grid.contains(selection.anchorNode)) selection.removeAllRanges()
        grid.setAttribute('data-held', grip)
        // Before this, the click would go to the board, and not to what was pressed.
        grid.setPointerCapture?.(pointerId)
        dropClick()
        move = begin()
      }
      move(at)
    }
    signal.addEventListener('abort', () => { if (grid.hasPointerCapture?.(pointerId)) grid.releasePointerCapture(pointerId) }, { once: true })
    // A finger has been captured by what it touched, which loses it to the board.
    grid.addEventListener('lostpointercapture', gone => { if (gone.target === grid && gone.pointerId === pointerId) finish(false) }, { signal })
    for (const kind of ['selectstart', 'dragstart']) document.addEventListener(kind, start => start.preventDefault(), { signal })
    window.addEventListener('pointermove', next => {
      if (next.pointerId !== pointerId) return
      // WebKit can report a primary press and its drag with an empty buttons mask.
      if ((buttons & 1) && !(next.buttons & 1)) { finish(false); return }
      go(next)
      if (move) next.preventDefault()
    }, { signal })
    window.addEventListener('pointerup', up => { if (up.pointerId === pointerId) { go(up); finish(true) } }, { signal })
    window.addEventListener('pointercancel', gone => { if (gone.pointerId === pointerId) finish(false) }, { signal })
    window.addEventListener('blur', () => finish(false), { signal })
    const key = (pressed: KeyboardEvent) => {
      if (pressed.type === 'keydown' && pressed.key === 'Escape') {
        if (move) { pressed.preventDefault(); pressed.stopImmediatePropagation() }
        finish(false)
        return
      }
      const free = pressed.metaKey || pressed.ctrlKey
      if (free !== at.free) { at = { ...at, free }; move?.(at) }
    }
    window.addEventListener('keydown', key, { signal, capture: true })
    window.addEventListener('keyup', key, { signal, capture: true })
    // The cards move below a pointer that rests when the page is scrolled.
    document.addEventListener('scroll', () => move?.(at), { signal, capture: true })
    if (grip === 'move') scrollAtEdges(() => grid, () => move && at, signal)
  }

  /** The card with another size, as near to it as it can be, and what it lines up with. Sizes are in pixels. */
  function resized(card: PlacedCard, wanted: { width?: number; height?: number }, pulls: boolean) {
    const { left, width: wide } = acrossRow(card, row), others = near(placed.filter(one => one !== card), card), found: Mark[] = []
    let next: ArrangedCard = { id: card.id, x: card.x, width: card.width, height: heights.get(card.id) }
    if (wanted.width !== undefined) {
      const end = left + Math.round(between(wanted.width, Math.min(SMALLEST_CARD.width, wide), row - left)), all = pulls ? endMarks(card, others, row) : [], pull = pullOf(all, end)
      next = { ...next, width: roundShare(Math.min(1, pull?.share ?? (end + CARD_GAP) / (row + CARD_GAP)) - card.x) }
      if (pull) found.push(...all.filter(({ at }) => at === pull.at))
    }
    if (wanted.height !== undefined) {
      const bottom = card.top + Math.round(between(wanted.height, Math.min(SMALLEST_CARD.height, card.height), DASHBOARD_LIMITS.heightMax)), all = pulls ? bottomMarks({ ...card, width: next.width }, others) : [], pull = pullOf(all, bottom)
      // One that is as high as its content stays so while nobody pulls it up or down.
      if (next.height !== undefined || !pulls || Math.abs(bottom - card.top - card.height) > PULL) {
        next = { ...next, height: Math.round((pull?.at ?? bottom) - card.top) }
        if (pull) found.push(...all.filter(({ at }) => at === pull.at))
      }
    }
    const [now] = measured([next])
    return { own: next.height, found, cards: makeRoom(placed, { ...card, width: next.width, height: now?.height ?? card.height }, true) }
  }

  const cardOf = (id: string) => session ? undefined : placed.find(one => one.id === id)
  return {
    lay,
    /** A press on a card that moves it once the pointer goes. */
    grab(event: ReactPointerEvent<HTMLElement>, id: string) {
      // Touch and pen scroll the page. With Shift or Option, the person selects text on the card, and with Control a press opens its menu on a Mac.
      if (event.defaultPrevented || event.button !== 0 || event.pointerType !== 'mouse' || event.ctrlKey || event.shiftKey || event.altKey) return
      const { target, currentTarget } = event
      // The menu of the card is not in it on the page, and its presses come here all the same.
      if (!(target instanceof Element) || !currentTarget.contains(target) || keepsNativeMenu(event.nativeEvent)) return
      const control = target.closest(CONTROLS)
      // What scrolls in the card can be pressed on its scroll bar.
      if (control && currentTarget.contains(control) || target.matches('[tabindex]') && !target.matches(CLICKED)) return
      const card = cardOf(id), element = elements().get(id)
      if (!card || !element) return
      const before = placed, height = grid.offsetHeight, others = before.filter(one => one !== card), alone = placeCards(inReadingOrder(others))
      const press = inGrid({ x: event.clientX, y: event.clientY }), own = boxOf(card, row), hold = { across: press.across - own.left, down: press.down - own.top }
      let next = before
      follow(event, 'move', () => {
        element.setAttribute('data-dragging', '')
        return at => {
          const { across, down } = inGrid(at), left = Math.round(between(across - hold.across, 0, row - own.width)), top = Math.round(between(down - hold.down, 0, Math.max(0, ...alone.map(endOf))))
          const all = at.free ? [] : startMarks(card, near(alone, { top, height: card.height }), row), pull = pullOf(all, left), now = { ...own, left: pull?.at ?? left, top }
          next = makeRoom(before, { ...card, x: pull?.share ?? Math.min(roundShare(left / (row + CARD_GAP)), roundShare(1 - card.width)), top })
          paint(next, { held: id, height })
          stand(element, now.left, now.top)
          draw(boxOf(next.find(one => one.id === id)!, row), pull && linesOf(all.filter(one => one.at === pull.at), now, next, row))
        }
      }, kept => {
        element.removeAttribute('data-dragging')
        draw()
        if (kept && !samePicture(next, before)) keep(id, 'moved', next)
        else lay()
      })
    },
    /** A press on an edge or on the corner of a card, which changes its size with the pointer. */
    stretch(event: ReactPointerEvent<HTMLElement>, id: string, grip: Exclude<Grip, 'move'>) {
      const card = cardOf(id)
      // On the edges, touch and pen scroll the page. The corner is for them too.
      if (!card || event.button !== 0 || grip !== 'corner' && event.pointerType !== 'mouse') return
      event.stopPropagation()
      const before = placed, height = grid.offsetHeight, press = inGrid({ x: event.clientX, y: event.clientY }), own = boxOf(card, row)
      let now: ReturnType<typeof resized> | undefined
      follow(event, grip, () => at => {
        const { across, down } = inGrid(at)
        now = resized(card, { ...(grip !== 'bottom' && { width: own.width + across - press.across }), ...(grip !== 'end' && { height: own.height + down - press.down }) }, !at.free)
        paint(now.cards, { height })
        draw(undefined, linesOf(now.found, boxOf(now.cards.find(one => one.id === id)!, row), now.cards, row))
      }, kept => {
        draw()
        if (!kept || !now || samePicture(now.cards, before)) { lay(); return }
        heights.set(id, now.own); keep(id, 'sized', now.cards)
      })
    },
    /** The same with the keys, by this many pixels. */
    step(id: string, by: { width?: number; height?: number }) {
      const card = cardOf(id)
      if (!card) return
      const now = resized(card, { ...(by.width && { width: acrossRow(card, row).width + (backwards() ? -by.width : by.width) }), ...(by.height && { height: card.height + by.height }) }, false)
      if (samePicture(now.cards, placed)) return
      heights.set(id, now.own); keep(id, 'stepped', now.cards)
    },
    /** As high as its content again. */
    fit(id: string) {
      const card = cardOf(id)
      if (!card) return
      heights.set(id, undefined)
      const [now] = measured([{ id, x: card.x, width: card.width }])
      keep(id, 'fitted', inReadingOrder(placed).map(one => one === card ? { ...card, height: now?.height ?? card.height } : one))
    },
    /** One place further up or down among the cards, for somebody who does not drag. */
    exchange(id: string, way: -1 | 1) {
      const next = cardOf(id) && exchangeCards(placed, id, way)
      if (next) keep(id, 'moved', next)
    },
    close() { session?.abort(); observer?.disconnect(); clearTimeout(gliding) },
  }
}

/**
 * Stands the cards of the first screen where the person has put them, and lets them be moved and resized with the pointer and the keys
 * (#945). `arrange` is how they are in a row of so many pixels, and `onChange` gets each change once, when it is done, and says whether
 * it was kept.
 *
 * While a card is held, this changes the elements themselves and React draws nothing, so the card stays under the pointer.
 */
export function useCardBoard(arrange: (row: number) => Arrangement | undefined, onChange: (change: BoardChange) => Promise<boolean>) {
  const grid = useRef<HTMLDivElement>(null), marks = useRef<HTMLDivElement>(null), board = useRef<ReturnType<typeof openBoard>>(undefined)
  const [width, setWidth] = useState<DashboardWidth>('wide'), [glides, setGlides] = useState(false), latest = useRef({ arrange, onChange }), drawn = useRef<string[]>([])
  latest.current = { arrange, onChange }
  useLayoutEffect(() => {
    board.current = openBoard({ grid: grid.current!, marks: marks.current!, arrange: row => latest.current.arrange(row), tell: change => latest.current.onChange(change), onWidth: setWidth, onGlide: setGlides })
    return () => { board.current?.close(); board.current = undefined }
  }, [])
  useLayoutEffect(() => board.current?.lay(), [arrange])
  /** The cards in the order to draw them in. An element that gets another place in the page stops gliding, so that waits until they have arrived. */
  const inOrder = <T extends { id: string }>(cards: T[]): T[] => {
    const before = drawn.current.flatMap(id => cards.find(card => card.id === id) ?? []), now = glides && before.length === cards.length ? before : cards
    drawn.current = now.map(({ id }) => id)
    return now
  }
  return { grid, marks, board, width, inOrder }
}
