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
/** As much as whole pixels can leave between two shares that meet: one pixel in a row of a thousand. */
const MEET = 0.001;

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
  const last = roundShare(1 - card.width), across = ascending([0, ...others.map(({ x, width }) => roundShare(x + width)).filter((x) => x <= last + MEET).map((x) => Math.min(x, last))]);
  for (const top of ascending([0, ...others.map(endOf)])) {
    for (const x of across) {
      const placed = { ...card, x, top };
      if (others.every((other) => areBeside(other, placed) || endOf(other) <= top || endOf(placed) <= other.top)) return placed;
    }
  }
  return { ...card, x: 0, top: Math.max(0, ...others.map(endOf)) };
}

/** Where each card stands, in the order that puts it there. */
export const placeCards = (cards: readonly CardToPlace[]): PlacedCard[] =>
  cards.reduce<PlacedCard[]>((placed, card) => [...placed, card.x === undefined ? findRoom(card, placed) : rest({ ...card, x: card.x }, placed)], []);

/** From the top, and then across. Placed again in this order, each card stands where it stood. */
export const inReadingOrder = (cards: readonly PlacedCard[]): PlacedCard[] => [...cards].sort((a, b) => a.top - b.top || a.x - b.x);

/**
 * The same cards while somebody moves or resizes one of them. `card` is that one, as large as it is now and where they want it. It takes the
 * place nearest to there, or with `held` exactly that one, as while it is resized.
 *
 * What ends above its place stays as it is. The others make room below it and close up behind it. What comes out depends only on what goes
 * in, so nothing moves while the pointer rests, and a card that is put back leaves everything as it was.
 */
export function makeRoom(placed: readonly PlacedCard[], card: PlacedCard, held = false): PlacedCard[] {
  const before = placed.find(({ id }) => id === card.id), others = inReadingOrder(placed.filter((other) => other !== before));
  const alone = placeCards(others), room = before ? before.height + CARD_GAP : 0;
  // Where the others end without the card. One that was below it comes up by the height of the card here, also where it finds more room.
  const ends = others.map((other, at) => endOf(other) - Math.min(room, other.top - alone[at]!.top));
  const top = held ? card.top : ends.reduce((best, end, at) => !areBeside(others[at]!, card) && Math.abs(end - card.top) < Math.abs(best - card.top) ? end : best, 0);
  const done = placeCards(others.filter((_, at) => ends[at]! <= top));
  done.push(held ? card : rest(card, done));
  for (const [at, other] of others.entries()) if (ends[at]! > top) done.push(rest(other, done));
  return done;
}

/** Two cards in each other's place: one above the other changes the order, one beside the other the side. */
function exchanged(cards: readonly PlacedCard[], from: number, to: number): PlacedCard[] {
  const next = [...cards], one = cards[from]!, other = cards[to]!, [left, right] = one.x < other.x ? [one, other] : [other, one];
  const turned = (card: PlacedCard): PlacedCard => !areBeside(one, other) ? card : { ...card, x: card === left ? roundShare(right.x + right.width - card.width) : left.x };
  next[to] = turned(one);
  next[from] = turned(other);
  return placeCards(next);
}

/** The cards with one of them further up or down in reading order, for somebody who moves it without a pointer. Undefined when it is at the end. */
export function exchangeCards(placed: readonly PlacedCard[], id: string, way: -1 | 1): PlacedCard[] | undefined {
  const cards = inReadingOrder(placed), from = cards.findIndex((card) => card.id === id);
  for (let to = from + way; cards[from] && cards[to]; to += way) {
    const next = exchanged(cards, from, to), now = inReadingOrder(next).findIndex((card) => card.id === id);
    if (way * (now - from) > 0) return next;
  }
  return undefined;
}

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
