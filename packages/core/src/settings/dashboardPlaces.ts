/**
 * Where the cards of the dashboard stand (#945). A person says how far across the row a card is and how large it is. How far down it is
 * follows from the order of the cards: each one rests on what is above it. So nothing overlaps and no gap opens above a card, while the
 * room that somebody left free beside one stays free.
 *
 * `x` and `width` are shares of the row with one gap added to it. So 0.25 is a quarter of the row whatever it measures, and two cards that
 * meet (`x + width` of one is the `x` of the other) have exactly one gap between them. Whether two cards are in each other's way is said
 * by the shares alone, which is why a wider or narrower window keeps the arrangement.
 *
 * The desktop app imports this file too, so nothing here may need Node at run time.
 */

/** Between two cards, beside and below each other, in CSS pixels. */
export const CARD_GAP = 14;
/** As small as a person can make a card: a few words wide, and one line high. */
export const SMALLEST_CARD = { width: 150, height: 44 } as const;
/** Below this width a card is of no use any more, in CSS pixels: one in an arrangement that a person made, and one that nobody has touched. */
const USEFUL_WIDTH = { arranged: 110, untouched: 190 } as const;
/** The least width of a column when the cards go below each other, and from which share of the row a card is a wide one there. */
const COLUMN = { width: 260, wide: 0.6 } as const;
/** As much as rounding can leave between two shares that meet. */
const MEET = 0.0001;

export interface ArrangedCard {
  id: string;
  /** Missing for a card that nobody has put anywhere. It takes the highest room that is free, and there the first across the row. */
  x?: number;
  width: number;
  /** In CSS pixels. Missing for a card that is as high as its content. */
  height?: number;
}
/** The same once somebody has measured the content. */
export interface CardToPlace extends ArrangedCard { height: number }
export interface PlacedCard extends CardToPlace {
  x: number;
  /** In CSS pixels from the top. */
  top: number;
}

/** So that the same place is always written the same. At 3000 pixels this is a fiftieth of one. */
export const roundShare = (share: number): number => Math.round(share * 100_000) / 100_000;

/** Where a card is across a row of this many CSS pixels. */
export function acrossRow({ x, width }: { x: number; width: number }, row: number): { left: number; width: number } {
  const left = Math.round(x * (row + CARD_GAP));
  return { left, width: Math.max(1, Math.round((x + width) * (row + CARD_GAP)) - CARD_GAP - left) };
}
/** The other way round: the shares of a card that is at `left` and this wide. In the same row it comes back to the pixel. */
export function sharesOfRow({ left, width }: { left: number; width: number }, row: number): { x: number; width: number } {
  const x = roundShare(Math.max(0, left / (row + CARD_GAP)));
  return { x, width: roundShare(Math.min(1 - x, (width + CARD_GAP) / (row + CARD_GAP))) };
}

type Across = Pick<PlacedCard, "x" | "width">;
const areBeside = (a: Across, b: Across): boolean => a.x + a.width <= b.x + MEET || b.x + b.width <= a.x + MEET;
const endOf = ({ top, height }: PlacedCard): number => top + height + CARD_GAP;
const ascending = (values: number[]): number[] => [...new Set(values)].sort((a, b) => a - b);

/** Up from below until it meets a card. */
function rest(card: CardToPlace & { x: number }, above: readonly PlacedCard[]): PlacedCard {
  return { ...card, top: Math.max(0, ...above.filter((other) => !areBeside(other, card)).map(endOf)) };
}

/** The highest room that it fits in, also between others. */
function findRoom(card: CardToPlace, others: readonly PlacedCard[]): PlacedCard {
  const across = ascending([0, ...others.map(({ x, width }) => roundShare(x + width))]).filter((x) => x + card.width <= 1 + MEET);
  for (const top of ascending([0, ...others.map(endOf)])) {
    for (const x of across) {
      const placed = { ...card, x, top };
      if (others.every((other) => areBeside(other, placed) || endOf(other) <= top || endOf(placed) <= other.top)) return placed;
    }
  }
  return { ...card, x: 0, top: Math.max(0, ...others.map(endOf)) };
}

const place = (cards: readonly CardToPlace[]): PlacedCard[] =>
  cards.reduce<PlacedCard[]>((placed, card) => [...placed, card.x === undefined ? findRoom(card, placed) : rest({ ...card, x: card.x }, placed)], []);

/**
 * Where each card stands, in the order that puts it there.
 *
 * `moved` is the one that somebody moves or resizes now, with how far down they want it. It comes first: it takes the place in the order
 * that brings it nearest to there, and the others make room below it and close up behind it. What comes out depends only on what goes in,
 * so nothing moves while the pointer rests.
 */
export function placeCards(cards: readonly CardToPlace[], moved?: { id: string; top: number }): PlacedCard[] {
  const card = moved && cards.find(({ id }) => id === moved.id);
  if (!card) return place(cards);
  const others = cards.filter((other) => other !== card);
  let best: PlacedCard[] = [], least = Infinity;
  for (let at = 0; at <= others.length; at++) {
    const placed = place([...others.slice(0, at), card, ...others.slice(at)]), away = Math.abs(placed[at]!.top - moved.top);
    // As late as it can be, so that it pushes away no card that fits above it.
    if (away <= least) { best = placed; least = away; }
  }
  return best;
}

/** From the top, and then across. Placed again in this order, each card stands where it stood. */
export const inReadingOrder = (cards: readonly PlacedCard[]): PlacedCard[] => [...cards].sort((a, b) => a.top - b.top || a.x - b.x);

/** Whether no card becomes too narrow to be of use in a row of this many CSS pixels. */
export function fitRow(cards: readonly ArrangedCard[], row: number): boolean {
  const useful = cards.some(({ x }) => x !== undefined) ? USEFUL_WIDTH.arranged : USEFUL_WIDTH.untouched;
  return cards.every(({ x = 0, width }) => acrossRow({ x, width }, row).width >= useful);
}

/** The cards for a row that is too narrow for their own widths: in the same order below each other, in as many columns as there is room for. */
export function inColumns(cards: readonly ArrangedCard[], row: number): ArrangedCard[] {
  const columns = Math.max(1, Math.floor((row + CARD_GAP) / (COLUMN.width + CARD_GAP)));
  return cards.map(({ id, width, height }) => ({ id, width: width > COLUMN.wide ? 1 : roundShare(1 / columns), height }));
}
