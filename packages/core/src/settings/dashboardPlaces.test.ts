import { describe, expect, it } from "vitest";
import { acrossRow, CARD_GAP, exchangeCards, fitRow, inColumns, inReadingOrder, makeRoom, placeCards, roundShare, sharesOfRow, type CardToPlace, type PlacedCard } from "./dashboardPlaces.js";

const at = (cards: PlacedCard[]) => Object.fromEntries(cards.map(({ id, x, top }) => [id, [x, top]]));
const bottom = ({ top, height }: PlacedCard) => top + height;
const meet = (a: PlacedCard, b: PlacedCard) => a.x + a.width > b.x + 0.001 && b.x + b.width > a.x + 0.001;

/** The same numbers with each run. */
function dice(seed: number) {
  let state = seed;
  return (most: number) => { state = (state * 1_103_515_245 + 12_345) % 2_147_483_648; return Math.floor((state / 2_147_483_648) * most); };
}
function someCards(seed: number): CardToPlace[] {
  const roll = dice(seed);
  return Array.from({ length: 2 + roll(14) }, (_, n) => {
    const width = roundShare(0.05 + roll(950) / 1000), x = roundShare(roll(1000) / 1000 * (1 - width));
    return { id: `c${n}`, ...(roll(5) && { x }), width, height: 30 + roll(500) };
  });
}
/** What holds for every arrangement: no card on another one, less than a gap between none, and no hole above one. */
function expectTidy(cards: PlacedCard[]) {
  for (const card of cards) {
    const inTheWay = cards.filter((other) => other !== card && meet(card, other));
    for (const other of inTheWay) expect(other.top >= bottom(card) + CARD_GAP || card.top >= bottom(other) + CARD_GAP, `${card.id} and ${other.id}`).toBe(true);
    expect(card.top === 0 || inTheWay.some((other) => bottom(other) + CARD_GAP === card.top), `${card.id} rests on a card`).toBe(true);
  }
}

describe("placeCards", () => {
  it("puts each card where somebody left it, and lets it rest on what is above it", () => {
    const cards = [
      { id: "a", x: 0, width: 0.5, height: 100 }, { id: "b", x: 0.5, width: 0.25, height: 40 }, { id: "c", x: 0.6, width: 0.4, height: 60 },
      { id: "d", x: 0.1, width: 0.2, height: 50 }, { id: "e", x: 0.8, width: 0.2, height: 50 },
    ];
    // What is left free beside a card stays free: nothing goes to the right of b.
    expect(at(placeCards(cards))).toEqual({ a: [0, 0], b: [0.5, 0], c: [0.6, 54], d: [0.1, 114], e: [0.8, 128] });
  });

  it("finds the highest room for a card that nobody has put anywhere, as the columns did before", () => {
    const cards = [["a", 0.5, 300], ["b", 0.5, 100], ["c", 0.5, 100], ["d", 0.25, 60], ["e", 0.25, 60], ["f", 1, 20], ["g", 0.25, 30]].map(([id, width, height]) => ({ id, width, height }) as CardToPlace);
    expect(at(placeCards(cards))).toEqual({ a: [0, 0], b: [0.5, 0], c: [0.5, 114], d: [0.5, 228], e: [0.75, 228], f: [0, 314], g: [0, 348] });
    // Between two others, where it fits.
    const room = [{ id: "high", x: 0, width: 1, height: 50 }, { id: "left", x: 0, width: 0.5, height: 200 }, { id: "low", x: 0, width: 1, height: 50 }, { id: "new", width: 0.4, height: 90 }];
    expect(at(placeCards(room)).new).toEqual([0.5, 64]);
    expect(at(placeCards([...room.slice(0, 3), { id: "new", width: 0.6, height: 90 }])).new).toEqual([0, 342]);
  });

  it("keeps a card in the row that is a little too wide for the room beside another one", () => {
    expect(at(placeCards([{ id: "a", x: 0, width: 0.5004, height: 50 }, { id: "b", width: 0.5, height: 50 }]))).toEqual({ a: [0, 0], b: [0.5, 0] });
  });
});

describe("makeRoom", () => {
  const stack = placeCards(["a", "b", "c"].map((id) => ({ id, x: 0, width: 0.5, height: 100 })));
  const one = (cards: PlacedCard[], id: string) => cards.find((card) => card.id === id)!;

  it("gives the card the place that is nearest to where it is held, and the others make room and close up", () => {
    const held = (id: string, x: number, top: number) => at(makeRoom(stack, { ...one(stack, id), x, top }));
    expect(held("a", 0, 50)).toEqual({ a: [0, 0], b: [0, 114], c: [0, 228] });
    expect(held("a", 0, 60)).toEqual({ b: [0, 0], a: [0, 114], c: [0, 228] });
    expect(held("a", 0, 900)).toEqual({ b: [0, 0], c: [0, 114], a: [0, 228] });
    expect(held("c", 0, -40)).toEqual({ c: [0, 0], a: [0, 114], b: [0, 228] });
    // Beside the others, and a little over them.
    expect(held("b", 0.5, 300)).toEqual({ a: [0, 0], c: [0, 114], b: [0.5, 0] });
    expect(held("b", 0.3, 120)).toEqual({ a: [0, 0], b: [0.3, 114], c: [0, 228] });
  });

  it("keeps the card that grows where it is, and pushes away only what it reaches", () => {
    const cards = placeCards([
      { id: "top", x: 0, width: 0.25, height: 200 }, { id: "tall", x: 0.25, width: 0.25, height: 800 }, { id: "small", x: 0, width: 0.25, height: 186 }, { id: "last", x: 0, width: 0.25, height: 50 }, { id: "right", x: 0.5, width: 0.5, height: 900 },
    ]);
    // `tall` begins above it, and still gives way below it.
    expect(at(makeRoom(cards, { ...one(cards, "small"), width: 0.4 }, true))).toEqual({ top: [0, 0], right: [0.5, 0], small: [0, 214], tall: [0.25, 414], last: [0, 414] });
    // Smaller than what it stood on, it stays under the pointer. Once it is let go, it closes up.
    const low = placeCards([{ id: "left", x: 0, width: 0.25, height: 20 }, { id: "beside", x: 0.25, width: 0.25, height: 300 }, { id: "wide", x: 0, width: 0.5, height: 90 }]);
    const smaller = makeRoom(low, { ...one(low, "wide"), width: 0.2 }, true);
    expect(at(smaller)).toEqual({ left: [0, 0], beside: [0.25, 0], wide: [0, 314] });
    expect(at(placeCards(inReadingOrder(smaller)))).toEqual({ left: [0, 0], beside: [0.25, 0], wide: [0, 34] });
  });

  it("leaves everything as it was when the card is put back, also where a card below it would find room above it", () => {
    const cards = placeCards([{ id: "high", x: 0, width: 0.25, height: 300 }, { id: "flat", x: 0.25, width: 0.25, height: 20 }, { id: "wide", x: 0, width: 0.5, height: 100 }, { id: "below", x: 0.25, width: 0.25, height: 60 }]);
    expect(at(makeRoom(cards, one(cards, "wide")))).toEqual(at(cards));
    expect(at(makeRoom(cards, { ...one(cards, "wide"), top: 420 }))).toEqual({ ...at(cards), below: [0.25, 34] });
  });

  it("is tidy, comes out the same a second time, and stays as it is when it is placed again in reading order", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const roll = dice(seed + 7_000), cards = placeCards(someCards(seed)), card = cards[roll(cards.length)]!, width = roundShare(0.05 + roll(950) / 1000);
      expect(at(makeRoom(cards, card)), `seed ${seed}`).toEqual(at(cards));
      const moved = makeRoom(cards, { ...card, x: roundShare(roll(1000) / 1000 * (1 - card.width)), top: roll(1500) - 100 });
      const sized = makeRoom(cards, { ...card, width: Math.min(width, roundShare(1 - card.x)), height: 30 + roll(500) }, true);
      expect([one(sized, card.id).x, one(sized, card.id).top]).toEqual([card.x, card.top]);
      expectTidy(moved);
      for (const placed of [cards, moved, placeCards(inReadingOrder(sized))]) {
        expectTidy(placed);
        expect(at(placeCards(inReadingOrder(placed)))).toEqual(at(placed));
      }
    }
  });
});

describe("exchangeCards", () => {
  it("changes the order of two cards above each other, and the sides of two beside each other", () => {
    const cards = placeCards([{ id: "a", x: 0, width: 0.2, height: 90 }, { id: "b", x: 0.2, width: 0.5, height: 60 }, { id: "c", x: 0, width: 0.3, height: 40 }]);
    expect(at(exchangeCards(cards, "b", -1)!)).toEqual({ b: [0, 0], a: [0.5, 0], c: [0, 74] });
    expect(at(exchangeCards(cards, "a", 1)!)).toEqual({ b: [0, 0], a: [0.5, 0], c: [0, 74] });
    expect(at(exchangeCards(cards, "c", -1)!)).toEqual({ a: [0, 0], c: [0, 104], b: [0.2, 158] });
    expect([exchangeCards(cards, "a", -1), exchangeCards(cards, "c", 1), exchangeCards(cards, "gone", 1)]).toEqual([undefined, undefined, undefined]);
  });

  it("always brings the card further, and keeps the board tidy", () => {
    for (let seed = 1; seed <= 200; seed++) {
      const cards = placeCards(someCards(seed)), order = inReadingOrder(cards).map(({ id }) => id);
      for (const [from, id] of order.entries()) for (const way of [-1, 1] as const) {
        const next = exchangeCards(cards, id, way);
        if (!next) continue;
        expectTidy(next);
        expect(way * (inReadingOrder(next).findIndex((card) => card.id === id) - from), `seed ${seed}, ${id}`).toBeGreaterThan(0);
      }
    }
  });
});

describe("the shares of a row", () => {
  it("come back to the pixel in the same row, and always leave one gap between cards that meet", () => {
    for (const row of [320, 683, 1064, 1919, 3000]) for (const left of [0, 1, 77, 131]) for (const width of [44, 150, 151, row - left]) {
      if (left + width > row) continue;
      expect(acrossRow(sharesOfRow({ left, width }, row), row)).toEqual({ left, width });
    }
    for (const row of [801, 1064, 1333]) {
      const quarters = [0, 0.25, 0.5, 0.75].map((x) => acrossRow({ x, width: 0.25 }, row));
      for (const [n, { left, width }] of quarters.entries()) expect(left + width + CARD_GAP).toBe(quarters[n + 1]?.left ?? row + CARD_GAP);
    }
  });
});

describe("a row that is too narrow", () => {
  const half = { id: "a", width: 0.5, height: 80 }, quarter = { id: "b", width: 0.25, height: 80 }, wide = { id: "c", width: 0.75, height: 80 };

  it("is one in which a card would be of no use, which is later for cards that a person has made small", () => {
    expect([800, 799].map((row) => fitRow([half, quarter], row))).toEqual([true, false]);
    expect([700, 480, 479].map((row) => fitRow([{ ...half, x: 0 }, { ...quarter, x: 0.5 }], row))).toEqual([true, true, false]);
    expect(fitRow([half], 799)).toBe(true);
  });

  it("has the cards below each other in their order, in the columns that there is room for, and a wide one across all", () => {
    expect(inColumns([{ ...half, x: 0.4 }, quarter, wide], 700)).toEqual([{ ...half, width: 0.5 }, { ...quarter, width: 0.5 }, { ...wide, width: 1 }]);
    expect(inColumns([half, quarter], 820).map(({ width }) => width)).toEqual([0.33333, 0.33333]);
    expect(inColumns([half, quarter], 300).map(({ width }) => width)).toEqual([1, 1]);
  });
});
