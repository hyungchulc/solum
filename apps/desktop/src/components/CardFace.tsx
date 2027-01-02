import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { formatNumber, useI18n } from '../i18n'
import { textScaleOf, useTheme } from '../theme'

/** What is shown whole or not at all. Any other text can end after each of its lines. */
const WHOLE = 'li, tr, h3, h4, summary, button:not(.compact-usage), select, input, progress, svg, .first-next, .metric-value, .warning, .evil-chart-fill, .done-card, .dashboard-record, .compact-quota-name, .compact-quota-group-name, .compact-quota-window, [data-more]'
/** These say what comes below them. */
const HEADS = 'h3, h4, thead tr, .compact-quota-name, .compact-quota-group-name'
/** What a small card is for: the next event, and of each program the limit that is used up first. */
const STAYS = '.first-next, [data-least]'
/** What "3 more" counts. */
const ENTRIES = 'li, tbody tr, .dashboard-record, .compact-quota-window'
/** As high as the line that opens the rest is in index.css, with text of the normal size. */
const MORE = 24
/** The highest card has no room for more entries than these, so the others are only drawn once somebody opens the rest. */
const MOST = 200
/** So far below the last line is the ring of the keyboard still drawn, or the shadow of a button, unless another line of text is there. */
const PAST = 4

/** One line of a card, in pixels from the top of what the card says. */
export interface CardLine {
  top: number; bottom: number
  /** It says what comes below it, so it is never the last one. */
  heads?: boolean
  /** It is over, so it leaves before the others. */
  over?: boolean
  /** The line that opens the rest does not take its place. */
  stays?: boolean
  /** As many entries as it stands for. */
  entries?: number
}

/** How far down a card goes that has this much room, cuts no line in half, and ends with none that only says what comes below it. */
function wholeLines(lines: readonly CardLine[], room: number): number {
  const ends = lines.map(({ bottom }) => bottom).filter(bottom => bottom <= room + 1).sort((a, b) => b - a)
  return ends.find(end => {
    // The boxes of two lines of text can reach into each other by a pixel or two. What a line says can also stand beside it.
    const shown = lines.filter(({ bottom }) => bottom <= end + 2), says = Math.max(-Infinity, ...shown.filter(({ heads }) => heads).map(({ top }) => top + 2))
    return shown.some(({ heads, bottom }) => !heads && bottom > says) && lines.every(({ top, bottom }) => bottom <= end + 2 || top >= end - 2)
  }) ?? 0
}

/**
 * What a card shows that has this much room: all of it, or whole lines down to `end`. `hidden` is what its last line says then, which is
 * `more` high: how many entries are not there, or 0 for something that is not counted. Where nothing would fit above it, it is not there.
 */
export function fitLines<T extends CardLine>(lines: readonly T[], room: number, more: number, rest = 0): { end?: number; hidden?: number; over: T[]; below: T[] } {
  const last = Math.max(0, ...lines.map(({ bottom }) => bottom)), over: T[] = [], left: T[] = []
  if (!rest && last <= room + 1) return { over, below: [] }
  let gone = 0
  for (const [at, line] of lines.entries()) {
    if (line.over && last - gone > room - more) { over.push(line); gone += (lines[at + 1]?.top ?? line.bottom) - line.top }
    else left.push({ ...line, top: line.top - gone, bottom: line.bottom - gone })
  }
  const above = wholeLines(left, room - more), all = wholeLines(left, room), stays = Math.max(0, ...left.map(({ stays, bottom }) => stays ? bottom : 0))
  const end = !above || stays > above + 2 && stays <= all + 2 ? all : above, below = left.filter(({ top }) => top >= end - 2)
  return { end, over, below, ...(room - end >= more - 1 && { hidden: [...over, ...below].reduce((sum, { entries = 0 }) => sum + entries, rest) }) }
}

type Drawn = CardLine & { element?: Element }
function linesOf(content: HTMLElement, small: boolean): Drawn[] {
  const lines: Drawn[] = [], from = content.getBoundingClientRect().top - content.scrollTop, range = document.createRange()
  const add = ({ top, bottom }: DOMRect, of: Omit<Drawn, 'top' | 'bottom'> = {}) => { if (bottom - top > 1) lines.push({ top: top - from, bottom: bottom - from, ...of }) }
  const walk = (node: Node) => node.childNodes.forEach(child => {
    if (child instanceof Element) {
      if (child.matches(WHOLE)) add(child.getBoundingClientRect(), { element: child, heads: child.matches(HEADS) && !child.closest('.empty-state'), over: child.hasAttribute('data-over'), stays: small && child.matches(STAYS), entries: child.matches(ENTRIES) ? 1 : Number(child.getAttribute('data-more')) })
      else if (!child.matches('dialog, .sr-only, details:not([open]) > *')) walk(child)
    } else if (child instanceof Text && child.data.trim()) { range.selectNodeContents(child); for (const rect of range.getClientRects?.() ?? []) add(rect) }
  })
  walk(content)
  return lines
}

const sumOf = (content: HTMLElement, of: 'rest' | 'total') => [...content.querySelectorAll(`[data-${of}]`)].reduce((sum, element) => sum + Number(element.getAttribute(`data-${of}`)), 0)

/** Shows what a card has room for, and gives how many entries are not there. All of it is read before the first is written, so the page is laid out once. */
function fit(body: HTMLElement, content: HTMLElement, more: number, open?: number): number | undefined {
  for (const element of content.querySelectorAll('[data-out="over"]')) element.removeAttribute('data-out')
  const rest = sumOf(content, 'rest'), out = new Map<Element, 'over' | 'below'>()
  let most = open, past = PAST, hidden = content.querySelectorAll('[data-extra]').length + rest || undefined
  if (body.closest('[data-sized]')) {
    const style = getComputedStyle(content), room = body.clientHeight - (parseFloat(style.marginBlockStart) || 0), lines = linesOf(content, !!style.getPropertyValue('--first-card-small'))
    if (open !== undefined) {
      // What is open ends after a whole line too, unless a high one would leave most of the card empty.
      const end = wholeLines(lines, room - more)
      most = end > (room - more) / 2 ? end : Math.max(0, room - more)
    } else {
      const shown = fitLines(lines, room, more, rest)
      most = shown.end; hidden = shown.hidden
      for (const { element } of shown.over) out.set(element!, 'over')
      for (const { element, top } of shown.below) if (element) out.set(element, 'below'); else past = Math.max(0, Math.min(past, top - most!))
    }
  }
  for (const element of content.querySelectorAll('[data-out]')) if (!out.has(element)) element.removeAttribute('data-out')
  for (const [element, how] of out) if (element.getAttribute('data-out') !== how) element.setAttribute('data-out', how)
  content.style.setProperty('--first-card-most', most === undefined ? 'none' : `${most}px`)
  content.style.setProperty('--first-card-past', `${past}px`)
  return hidden
}

const Opened = createContext(false)

/**
 * The name of a card and what it says. A card that is as high as its content shows all of it, apart from the entries that are `extra`. One
 * that somebody has given a height shows as many whole lines as it has room for. The last line then says how many more there are, and opens
 * them in the card.
 */
export function CardFace({ name, icon, menu, form, children }: { name: string; icon?: ReactNode; menu?: ReactNode; form?: ReactNode; children: ReactNode }) {
  const { t, locale } = useI18n(), more = MORE * textScaleOf(useTheme().textSize), body = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null)
  const [hidden, setHidden] = useState<number>(), [total, setTotal] = useState(0)
  /** While the rest is open: how high the content was before, and a card that has no height of its own stays so high. */
  const [open, setOpen] = useState<number>(), isOpen = open !== undefined
  useLayoutEffect(() => {
    const look = () => {
      // A card of one or two lines says the essential part only, and none of them goes to what opens the rest (see index.css).
      const little = !!getComputedStyle(content.current!).getPropertyValue('--first-card-lines')
      if (little) setOpen(undefined)
      setHidden(little ? fit(body.current!, content.current!, Infinity) : fit(body.current!, content.current!, more, open)); setTotal(sumOf(content.current!, 'total'))
    }
    look()
    // Before the next picture, so that none shows half of a line or an old number.
    const again = () => flushSync(look), sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(again), changes = new MutationObserver(again)
    sizes?.observe(body.current!)
    changes.observe(content.current!, { subtree: true, childList: true, characterData: true, attributeFilter: ['open', 'data-extra', 'data-over', 'data-rest', 'data-total'] })
    // The letters of another font are wider, and that changes no size that is watched.
    document.fonts?.addEventListener('loadingdone', again)
    return () => { sizes?.disconnect(); changes.disconnect(); document.fonts?.removeEventListener('loadingdone', again) }
  }, [more, open])
  const toggle = () => {
    const element = content.current!, first = isOpen ? undefined : [...element.querySelectorAll('li')].find(entry => entry.offsetHeight), place = first?.getBoundingClientRect().top
    element.scrollTop = 0
    flushSync(() => setOpen(isOpen ? undefined : element.offsetHeight))
    // What was there stays where it is. What is over, for example, comes back above it.
    if (first) element.scrollTop = first.getBoundingClientRect().top - place!
  }
  return <div className="first-card-in">
    <h3>
      {icon}<span className="first-card-name" dir="auto">{name}</span>{!!total && <span className="first-card-total muted">{formatNumber(locale, total)}</span>}
      {menu}
    </h3>
    {form}
    <div ref={body} className="first-card-body" data-open={isOpen || undefined}>
      <div ref={content} className="first-card-content" {...(isOpen && { tabIndex: 0, role: 'group', 'aria-label': name })}><Opened value={isOpen}>{children}</Opened></div>
      {(isOpen || hidden !== undefined) && <button type="button" className="first-card-more" aria-expanded={isOpen} onClick={toggle}>{isOpen ? t('Show less') : hidden ? t('{count} more', { count: formatNumber(locale, hidden) }) : t('Show more')}</button>}
    </div>
  </div>
}

/** The entries of a card, each on a line. */
export function CardList<T extends { id: string }>({ items, extra, total, marks, children }: {
  items: readonly T[]
  /** What a card that is as high as its content leaves to the line that opens the rest. */
  extra: (item: T, at: number) => boolean
  /** Said beside the name of a small card. */
  total?: number
  /** `data-over` and the like, for the line of an entry. */
  marks?: (item: T) => Record<`data-${string}`, boolean | undefined>
  children: (item: T) => ReactNode
}) {
  const open = useContext(Opened), there = open ? items : items.slice(0, MOST)
  return <ul className="first-list" data-total={total} data-rest={items.length - there.length || undefined}>{there.map((item, at) => <li key={item.id} data-extra={extra(item, at) || undefined} {...marks?.(item)}>{children(item)}</li>)}</ul>
}
