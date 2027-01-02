import { describe, expect, it } from "vitest";
import {
  CHAT_PANEL_MODES, CHAT_PANEL_OPEN_MODES, CHAT_PANEL_WIDTH, DASHBOARD_ANCHOR_KIND, DASHBOARD_CARD_DEFAULT_SPANS, DASHBOARD_CARD_KINDS,
  DASHBOARD_LIMITS, DASHBOARD_LAYOUT_VERSION,
  addDashboardCard, arrangeDashboard, clampChatPanelWidth, collapseChatPanel, completeDashboardLayout, createDefaultDashboardLayout, dashboardCardKey, expandChatPanel, isDashboardAnchorCard,
  moveDashboardCard, openChatPanel, orderedDashboardCards, parseDashboardLayout, placeDashboardCards, readChatPanelState, readDashboardCard, readDashboardLayout, removeDashboardCard,
  renameDashboardCard, restoreDashboardLayout, serializeDashboardLayout, setChatPanelMode, setChatPanelWidth, setDashboardCardHidden,
  toggleChatPanel, visibleDashboardCards, withWidgetCards,
  type DashboardCard, type DashboardLayout,
} from "./dashboardLayout.js";
import { placeCards } from "./dashboardPlaces.js";

const idsOf = (layout: DashboardLayout) => layout.cards.map((card) => card.id);
const kindsOf = (layout: DashboardLayout) => layout.cards.map((card) => card.kind);
const cardOf = (layout: DashboardLayout, id: string) => layout.cards.find((card) => card.id === id)!;
const NORMAL_CHAT = { mode: "collapsed", width: 400 } as const;
const boardCards = (count: number, offset = 0) =>
  Array.from({ length: count }, (_, i) => ({ id: `board-${offset + i}`, kind: "onedb-board", boardId: `b-${offset + i}` }));
const deepFreeze = <T>(value: T): T => {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const child of Object.values(value as object)) deepFreeze(child);
  }
  return value;
};

/** All but the widgets, which the user makes. */
const COMES_WITH = DASHBOARD_CARD_KINDS.filter((kind) => kind !== "widget");

describe("createDefaultDashboardLayout", () => {
  it("lays out the seven live cards in the default order with the chat launcher collapsed", () => {
    const layout = createDefaultDashboardLayout();
    expect(layout.version).toBe(DASHBOARD_LAYOUT_VERSION);
    expect(kindsOf(layout)).toEqual(["live-activity", "today-calendar", "onedb-board", "notifications", "notes", "connections", "usage"]);
    expect(idsOf(layout)).toEqual([...COMES_WITH]);
    for (const card of layout.cards) {
      expect(card.label).toBeUndefined();
      expect(card.span).toBeUndefined();
      expect(card.hidden).toBeUndefined();
      expect(card.boardId).toBeUndefined();
    }
    expect(layout.chat).toEqual({ mode: "collapsed", width: CHAT_PANEL_WIDTH.default });
    expect(readDashboardLayout(layout)).toEqual(layout);
    expect(parseDashboardLayout(serializeDashboardLayout(layout))).toEqual(layout);
  });

  it("returns a fresh value each time, so a reset never shares state with an edited layout", () => {
    const first = createDefaultDashboardLayout();
    first.cards[0]!.label = "Changed";
    first.cards.pop();
    first.chat = { mode: "expanded", width: 600 };
    expect(createDefaultDashboardLayout()).toEqual({
      version: 1,
      cards: COMES_WITH.map((kind) => ({ id: kind, kind })),
      chat: { mode: "collapsed", width: 400 },
    });
  });

  it("keeps live activity as the anchor card and gives every kind a default span inside the four columns", () => {
    expect(DASHBOARD_ANCHOR_KIND).toBe("live-activity");
    expect(DASHBOARD_LIMITS.columns).toBe(4);
    expect([DASHBOARD_LIMITS.spanMin, DASHBOARD_LIMITS.spanMax]).toEqual([1, 4]);
    expect([...CHAT_PANEL_MODES]).toEqual(["collapsed", "side", "expanded"]);
    expect([...CHAT_PANEL_OPEN_MODES]).toEqual(["side", "expanded"]);
    for (const kind of DASHBOARD_CARD_KINDS) {
      expect(DASHBOARD_CARD_DEFAULT_SPANS[kind]).toBeGreaterThanOrEqual(DASHBOARD_LIMITS.spanMin);
      expect(DASHBOARD_CARD_DEFAULT_SPANS[kind]).toBeLessThanOrEqual(DASHBOARD_LIMITS.spanMax);
      expect(isDashboardAnchorCard({ kind })).toBe(kind === "live-activity");
    }
    expect(isDashboardAnchorCard({ kind: "notes" })).toBe(false);
  });
});

describe("dashboardCardKey and readDashboardCard", () => {
  it("gives a key per kind, and one per board for onedb-board cards", () => {
    expect(dashboardCardKey({ kind: "notes" })).toBe("notes");
    expect(dashboardCardKey({ kind: "live-activity" })).toBe("live-activity");
    expect(dashboardCardKey({ kind: "onedb-board", boardId: "b-1" })).toBe("onedb-board:b-1");
    expect(dashboardCardKey({ kind: "onedb-board", boardId: "b-2" })).not.toBe(dashboardCardKey({ kind: "onedb-board", boardId: "b-1" }));
  });

  it("reads a canonical card: trims a label, folds whitespace and leaves out default spans and false flags", () => {
    expect(readDashboardCard({ id: "n", kind: "notes", label: "  My   notes ", hidden: false, span: 1 })).toEqual({ id: "n", kind: "notes", label: "My notes" });
    expect(readDashboardCard({ id: "n", kind: "notes", span: 2, hidden: true })).toEqual({ id: "n", kind: "notes", span: 2, hidden: true });
    expect(readDashboardCard({ id: "live-activity", kind: "live-activity", span: 2 })).toEqual({ id: "live-activity", kind: "live-activity" });
    expect(readDashboardCard({ id: "b", kind: "onedb-board", boardId: " board-1 " })).toEqual({ id: "b", kind: "onedb-board", boardId: "board-1" });
    expect(readDashboardCard({ id: "c", kind: "today-calendar", span: 4, label: "   " })).toEqual({ id: "c", kind: "today-calendar", span: 4 });
  });

  it("refuses malformed cards", () => {
    expect(() => readDashboardCard(null)).toThrow(/must be an object/);
    expect(() => readDashboardCard({ id: "  ", kind: "notes" })).toThrow(/id must not be blank/);
    expect(() => readDashboardCard({ id: "a\u0000b", kind: "notes" })).toThrow(/control characters/);
    expect(() => readDashboardCard({ id: "x".repeat(DASHBOARD_LIMITS.id + 1), kind: "notes" })).toThrow(/at most 120 characters/);
    expect(() => readDashboardCard({ id: "n", kind: "weather" })).toThrow(/kind must be one of/);
    expect(() => readDashboardCard({ id: "n", kind: "notes", span: 0 })).toThrow(/whole number from 1 to 4/);
    expect(() => readDashboardCard({ id: "n", kind: "notes", span: 5 })).toThrow(/whole number from 1 to 4/);
    expect(() => readDashboardCard({ id: "n", kind: "notes", span: 1.5 })).toThrow(/whole number from 1 to 4/);
    expect(() => readDashboardCard({ id: "n", kind: "notes", span: "2" })).toThrow(/whole number from 1 to 4/);
    expect(() => readDashboardCard({ id: "n", kind: "notes", hidden: "yes" })).toThrow(/hidden must be true or false/);
    expect(() => readDashboardCard({ id: "n", kind: "notes", boardId: "b-1" })).toThrow(/boardId is only for a onedb-board card/);
    expect(() => readDashboardCard({ id: "n", kind: "onedb-board", boardId: " " })).toThrow(/boardId must not be blank/);
    expect(() => readDashboardCard({ id: "n", kind: "onedb-board", boardId: "x".repeat(DASHBOARD_LIMITS.boardId + 1) })).toThrow(/at most 200 characters/);
    expect(() => readDashboardCard({ id: "n", kind: "notes", label: "x".repeat(DASHBOARD_LIMITS.label + 1) })).toThrow(/at most 60 characters/);
    expect(() => readDashboardCard({ id: "n", kind: "notes", label: "a\nb" })).toThrow(/control characters/);
  });

  it("leaves out unknown fields", () => {
    expect(readDashboardCard({ id: "n", kind: "notes", color: "red", pinned: true, accent: 3 })).toEqual({ id: "n", kind: "notes" });
  });
});

describe("readChatPanelState and readDashboardLayout", () => {
  it("reads each chat panel mode, with lastOpenMode only on a collapsed panel", () => {
    expect(readChatPanelState({ mode: "collapsed", width: CHAT_PANEL_WIDTH.min })).toEqual({ mode: "collapsed", width: 320 });
    expect(readChatPanelState({ mode: "collapsed", width: 500, lastOpenMode: "expanded" })).toEqual({ mode: "collapsed", width: 500, lastOpenMode: "expanded" });
    expect(readChatPanelState({ mode: "side", width: 400 })).toEqual({ mode: "side", width: 400 });
    expect(readChatPanelState({ mode: "expanded", width: CHAT_PANEL_WIDTH.max })).toEqual({ mode: "expanded", width: 720 });
  });

  it("refuses a bad chat mode, width or lastOpenMode", () => {
    expect(() => readChatPanelState(null)).toThrow(/must be an object/);
    expect(() => readChatPanelState({ mode: "open", width: 400 })).toThrow(/mode must be one of collapsed, side, expanded/);
    expect(() => readChatPanelState({ mode: "collapsed", width: CHAT_PANEL_WIDTH.min - 1 })).toThrow(/whole number from 320 to 720/);
    expect(() => readChatPanelState({ mode: "collapsed", width: CHAT_PANEL_WIDTH.max + 1 })).toThrow(/whole number from 320 to 720/);
    expect(() => readChatPanelState({ mode: "collapsed", width: 400.5 })).toThrow(/whole number from 320 to 720/);
    expect(() => readChatPanelState({ mode: "side", width: 400, lastOpenMode: "expanded" })).toThrow(/lastOpenMode belongs to a collapsed chat panel/);
    expect(() => readChatPanelState({ mode: "expanded", width: 400, lastOpenMode: "side" })).toThrow(/lastOpenMode belongs to a collapsed chat panel/);
    expect(() => readChatPanelState({ mode: "collapsed", width: 400, lastOpenMode: "collapsed" })).toThrow(/lastOpenMode must be one of side, expanded/);
  });

  it("refuses a layout with the wrong version, no cards, too many cards, duplicate ids or duplicate cards", () => {
    const chat = NORMAL_CHAT;
    expect(() => readDashboardLayout({ version: 2, cards: [{ id: "n", kind: "notes" }], chat })).toThrow(/must have version 1/);
    expect(() => readDashboardLayout({ version: 1, cards: [], chat })).toThrow(/needs at least one card/);
    expect(() => readDashboardLayout({ version: 1, cards: boardCards(DASHBOARD_LIMITS.cards + 1), chat })).toThrow(/at most 24 cards/);
    expect(() => readDashboardLayout({ version: 1, cards: [{ id: "same", kind: "notes" }, { id: "same", kind: "usage" }], chat })).toThrow(/more than one dashboard card with id "same"/);
    expect(() => readDashboardLayout({ version: 1, cards: [{ id: "a", kind: "notes" }, { id: "b", kind: "notes" }], chat })).toThrow(/already has a card for notes/);
    expect(() => readDashboardLayout({
      version: 1, cards: [{ id: "a", kind: "onedb-board", boardId: "b-1" }, { id: "b", kind: "onedb-board", boardId: "b-1" }], chat,
    })).toThrow(/already has a card for onedb-board:b-1/);
    expect(() => readDashboardLayout({ version: 1, cards: [{ id: "n", kind: "notes" }] })).toThrow(/chat must be an object/);
    expect(() => readDashboardLayout(null)).toThrow(/must be an object/);
  });

  it("serializes canonically and parses back, refusing broken JSON", () => {
    const layout = readDashboardLayout({
      version: 1,
      cards: [{ id: "live-activity", kind: "live-activity" }, { id: "b", kind: "onedb-board", boardId: "b-1", span: 3, label: "Boards" }],
      chat: { mode: "collapsed", width: 480, lastOpenMode: "expanded" },
    });
    const text = serializeDashboardLayout(layout);
    expect(text).toBe('{"version":1,"cards":[{"id":"live-activity","kind":"live-activity"},{"id":"b","kind":"onedb-board","label":"Boards","span":3,"boardId":"b-1"}],"chat":{"mode":"collapsed","width":480,"lastOpenMode":"expanded"}}');
    expect(parseDashboardLayout(text)).toEqual(layout);
    expect(serializeDashboardLayout(parseDashboardLayout(text))).toBe(text);
    expect(() => parseDashboardLayout("{not json")).toThrow(/valid JSON/);
    expect(() => parseDashboardLayout(42 as unknown as string)).toThrow(/must be JSON text/);
  });
});

describe("clampChatPanelWidth", () => {
  it("clamps to the panel range and rounds to whole pixels", () => {
    expect(clampChatPanelWidth(CHAT_PANEL_WIDTH.min - 50)).toBe(CHAT_PANEL_WIDTH.min);
    expect(clampChatPanelWidth(CHAT_PANEL_WIDTH.max + 50)).toBe(CHAT_PANEL_WIDTH.max);
    expect(clampChatPanelWidth(420.6)).toBe(421);
    expect(clampChatPanelWidth(420.4)).toBe(420);
    expect(clampChatPanelWidth(400)).toBe(400);
  });

  it("leaves at least 40% of the window to the dashboard without going under the minimum", () => {
    expect(clampChatPanelWidth(600, 800)).toBe(480);
    expect(clampChatPanelWidth(400, 800)).toBe(400);
    expect(clampChatPanelWidth(200, 800)).toBe(320);
    expect(clampChatPanelWidth(720, 980)).toBe(588);
    expect(clampChatPanelWidth(700, 300)).toBe(320);
    expect(clampChatPanelWidth(700, 5000)).toBe(700);
    expect(clampChatPanelWidth(900, 5000)).toBe(720);
    expect(clampChatPanelWidth(700, undefined)).toBe(700);
    expect(clampChatPanelWidth(700, Number.NaN)).toBe(700);
    expect(clampChatPanelWidth(700, 0)).toBe(700);
  });

  it("falls back to the default width for a value that is not a finite number", () => {
    expect(clampChatPanelWidth(Number.NaN)).toBe(CHAT_PANEL_WIDTH.default);
    expect(clampChatPanelWidth(Number.POSITIVE_INFINITY)).toBe(CHAT_PANEL_WIDTH.default);
  });
});

describe("restoreDashboardLayout", () => {
  it("returns the default layout for a value it cannot read at all", () => {
    for (const value of [undefined, null, "layout", 3, [], {}, { version: 2, cards: [{ id: "n", kind: "notes" }], chat: NORMAL_CHAT }, { version: 1, cards: "no", chat: NORMAL_CHAT }, { version: 1, cards: [], chat: NORMAL_CHAT }]) {
      const restored = restoreDashboardLayout(value);
      expect(restored.usedDefault).toBe(true);
      expect(restored.repaired).toBe(true);
      expect(restored.ignored).toBe(0);
      expect(restored.layout).toEqual(createDefaultDashboardLayout());
    }
  });

  it("ignores unknown card kinds and counts them, keeping the rest in order", () => {
    const restored = restoreDashboardLayout({
      version: 1,
      cards: [
        { id: "live-activity", kind: "live-activity" },
        { id: "w", kind: "weather" },
        { id: "u", kind: "usage" },
        "not a card",
        { id: "n", kind: "notes", color: "red" },
      ],
      chat: NORMAL_CHAT,
    });
    expect(restored.usedDefault).toBe(false);
    expect(restored.repaired).toBe(true);
    expect(restored.ignored).toBe(2);
    expect(idsOf(restored.layout)).toEqual(["live-activity", "u", "n"]);
    expect(cardOf(restored.layout, "n")).toEqual({ id: "n", kind: "notes" });
    expect(readDashboardLayout(restored.layout)).toEqual(restored.layout);
  });

  it("returns the default when no stored card is a kind this version knows", () => {
    const restored = restoreDashboardLayout({
      version: 1,
      cards: [{ id: "w", kind: "weather" }, { id: "f", kind: "finance" }],
      chat: { mode: "side", width: 500 },
    });
    expect(restored.usedDefault).toBe(true);
    expect(restored.ignored).toBe(2);
    expect(restored.layout).toEqual(createDefaultDashboardLayout());
  });

  it("removes duplicate card ids and cards for the same thing, keeping the first", () => {
    const sameId = restoreDashboardLayout({
      version: 1,
      cards: [{ id: "a", kind: "notes" }, { id: "a", kind: "usage" }],
      chat: NORMAL_CHAT,
    });
    expect(idsOf(sameId.layout)).toEqual(["live-activity", "a"]);
    expect(cardOf(sameId.layout, "a").kind).toBe("notes");
    expect(sameId.ignored).toBe(1);

    const sameKey = restoreDashboardLayout({
      version: 1,
      cards: [{ id: "n1", kind: "notes", label: "First" }, { id: "n2", kind: "notes", label: "Second" }],
      chat: NORMAL_CHAT,
    });
    expect(idsOf(sameKey.layout)).toEqual(["live-activity", "n1"]);
    expect(cardOf(sameKey.layout, "n1").label).toBe("First");
    expect(sameKey.ignored).toBe(1);

    const sameBoard = restoreDashboardLayout({
      version: 1,
      cards: [
        { id: "live-activity", kind: "live-activity" },
        { id: "b1", kind: "onedb-board", boardId: "b-1" },
        { id: "b2", kind: "onedb-board", boardId: "b-1" },
        { id: "b3", kind: "onedb-board" },
        { id: "b4", kind: "onedb-board", boardId: "b-2" },
      ],
      chat: NORMAL_CHAT,
    });
    expect(idsOf(sameBoard.layout)).toEqual(["live-activity", "b1", "b3", "b4"]);
    expect(sameBoard.ignored).toBe(1);
  });

  it("derives a missing card id from its key and leaves out a duplicate one", () => {
    const restored = restoreDashboardLayout({
      version: 1,
      cards: [
        { kind: "notes" },
        { id: "  ", kind: "usage" },
        { kind: "onedb-board", boardId: "b-1" },
        { id: "x".repeat(200), kind: "connections" },
      ],
      chat: NORMAL_CHAT,
    });
    expect(idsOf(restored.layout)).toEqual(["live-activity", "notes", "usage", "onedb-board:b-1", "connections"]);
    expect(restored.ignored).toBe(0);
    expect(restored.repaired).toBe(true);
    expect(readDashboardLayout(restored.layout)).toEqual(restored.layout);
  });

  it("cleans labels, flags and spans instead of refusing the card", () => {
    const restored = restoreDashboardLayout({
      version: 1,
      cards: [
        { id: "live-activity", kind: "live-activity" },
        { id: "cal", kind: "today-calendar", label: "  My\t\ncalendar\u0000 ", span: 9, hidden: "yes" },
        { id: "n", kind: "notes", label: "   ", span: 1, hidden: false },
        { id: "u", kind: "usage", span: "wide" },
        { id: "c", kind: "connections", span: 0 },
        { id: "b", kind: "onedb-board", boardId: "  board-1  ", span: 2 },
        { id: "long", kind: "notifications", label: "x".repeat(DASHBOARD_LIMITS.label + 20) },
      ],
      chat: NORMAL_CHAT,
    });
    expect(restored.usedDefault).toBe(false);
    expect(restored.repaired).toBe(true);
    expect(restored.ignored).toBe(0);
    expect(cardOf(restored.layout, "cal")).toEqual({ id: "cal", kind: "today-calendar", label: "My calendar", span: 4 });
    expect(cardOf(restored.layout, "n")).toEqual({ id: "n", kind: "notes" });
    expect(cardOf(restored.layout, "u")).toEqual({ id: "u", kind: "usage" });
    expect(cardOf(restored.layout, "c")).toEqual({ id: "c", kind: "connections" });
    expect(cardOf(restored.layout, "b")).toEqual({ id: "b", kind: "onedb-board", boardId: "board-1" });
    expect(cardOf(restored.layout, "long").label).toHaveLength(DASHBOARD_LIMITS.label);
    expect(cardOf(restored.layout, "long").label!.endsWith("…")).toBe(true);
    expect(readDashboardLayout(restored.layout)).toEqual(restored.layout);
  });

  it("leaves out boardIds that cannot be read or do not belong to the card kind", () => {
    const restored = restoreDashboardLayout({
      version: 1,
      cards: [
        { id: "live-activity", kind: "live-activity" },
        { id: "n", kind: "notes", boardId: "b-1" },
        { id: "b1", kind: "onedb-board", boardId: "   " },
        { id: "b2", kind: "onedb-board", boardId: 7 },
        { id: "b3", kind: "onedb-board", boardId: "x".repeat(DASHBOARD_LIMITS.boardId + 1) },
      ],
      chat: NORMAL_CHAT,
    });
    expect(restored.repaired).toBe(true);
    expect(restored.ignored).toBe(2);
    expect(cardOf(restored.layout, "n")).toEqual({ id: "n", kind: "notes" });
    expect(cardOf(restored.layout, "b1")).toEqual({ id: "b1", kind: "onedb-board" });
    expect(idsOf(restored.layout)).toEqual(["live-activity", "n", "b1"]);
  });

  it("puts a missing live-activity card back at the top", () => {
    const restored = restoreDashboardLayout({
      version: 1,
      cards: [{ id: "cal", kind: "today-calendar" }, { id: "u", kind: "usage" }],
      chat: NORMAL_CHAT,
    });
    expect(restored.repaired).toBe(true);
    expect(restored.ignored).toBe(0);
    expect(idsOf(restored.layout)).toEqual(["live-activity", "cal", "u"]);
    expect(restored.layout.cards[0]).toEqual({ id: "live-activity", kind: "live-activity" });
  });

  it("gives the put-back live-activity card an id of its own when its usual id is taken, dropping the last card at the limit", () => {
    const taken = restoreDashboardLayout({
      version: 1,
      cards: [{ id: "live-activity", kind: "notes" }, { id: "u", kind: "usage" }],
      chat: NORMAL_CHAT,
    });
    expect(idsOf(taken.layout)).toEqual(["live-activity-1", "live-activity", "u"]);
    expect(taken.repaired).toBe(true);

    const full = restoreDashboardLayout({
      version: 1,
      cards: [
        { id: "today-calendar", kind: "today-calendar" },
        { id: "notifications", kind: "notifications" },
        { id: "notes", kind: "notes" },
        { id: "connections", kind: "connections" },
        { id: "usage", kind: "usage" },
        ...boardCards(19),
      ],
      chat: NORMAL_CHAT,
    });
    expect(full.layout.cards).toHaveLength(DASHBOARD_LIMITS.cards);
    expect(full.layout.cards[0]).toEqual({ id: "live-activity", kind: "live-activity" });
    expect(full.ignored).toBe(1);
    expect(idsOf(full.layout)).not.toContain("board-18");
    expect(readDashboardLayout(full.layout)).toEqual(full.layout);
  });

  it("keeps a hidden live-activity card hidden in place", () => {
    const restored = restoreDashboardLayout({
      version: 1,
      cards: [{ id: "u", kind: "usage" }, { id: "live-activity", kind: "live-activity", hidden: true }],
      chat: NORMAL_CHAT,
    });
    expect(restored.repaired).toBe(false);
    expect(idsOf(restored.layout)).toEqual(["u", "live-activity"]);
    expect(cardOf(restored.layout, "live-activity").hidden).toBe(true);
  });

  it("restores the chat panel: bad mode or width falls back, out-of-range width is clamped, lastOpenMode only on collapsed", () => {
    const anchor = [{ id: "live-activity", kind: "live-activity" }];
    const restoreChat = (chat: unknown) => restoreDashboardLayout({ version: 1, cards: anchor, chat });

    expect(restoreChat({ mode: "collapsed", width: 480 }).layout.chat).toEqual({ mode: "collapsed", width: 480 });
    expect(restoreChat({ mode: "collapsed", width: 480 }).repaired).toBe(false);
    expect(restoreChat({ mode: "collapsed", width: 480, lastOpenMode: "expanded" })).toEqual({
      layout: expect.objectContaining({ chat: { mode: "collapsed", width: 480, lastOpenMode: "expanded" } }), usedDefault: false, repaired: false, ignored: 0,
    });
    expect(restoreChat({ mode: "open", width: 5000, lastOpenMode: "nope" }).layout.chat).toEqual({ mode: "collapsed", width: 720 });
    expect(restoreChat({ mode: "side", width: 400, lastOpenMode: "expanded" }).layout.chat).toEqual({ mode: "side", width: 400 });
    expect(restoreChat({ mode: "expanded", width: 100 }).layout.chat).toEqual({ mode: "expanded", width: 320 });
    expect(restoreChat({ mode: "side", width: 400.6 }).layout.chat).toEqual({ mode: "side", width: 401 });
    expect(restoreChat({ mode: "side", width: "wide" }).layout.chat).toEqual({ mode: "side", width: 400 });
    const broken = restoreChat("collapsed");
    expect(broken.layout.chat).toEqual({ mode: "collapsed", width: 400 });
    expect(broken.repaired).toBe(true);
    expect(restoreChat({ mode: "side", width: 400, lastOpenMode: "expanded" }).repaired).toBe(true);
    expect(restoreChat({ mode: "side", width: 5000 }).repaired).toBe(true);
    expect(restoreChat({ mode: "side", width: 400 }).repaired).toBe(false);
  });

  it("returns a canonical layout unchanged and does not change the stored value it is given", () => {
    const stored = deepFreeze({
      version: 1,
      cards: [
        { id: "live-activity", kind: "live-activity" },
        { id: "b", kind: "onedb-board", label: "Boards", span: 3, hidden: true, boardId: "b-1" },
        { id: "n", kind: "notes" },
      ],
      chat: { mode: "collapsed", width: 480, lastOpenMode: "side" },
    });
    const snapshot = JSON.stringify(stored);
    const restored = restoreDashboardLayout(stored);
    expect(restored.usedDefault).toBe(false);
    expect(restored.repaired).toBe(false);
    expect(restored.ignored).toBe(0);
    expect(JSON.stringify(stored)).toBe(snapshot);
    expect(serializeDashboardLayout(restored.layout)).toBe(JSON.stringify(stored));
  });

  it("never throws on garbage of any shape", () => {
    const values: unknown[] = [
      0, true, "x", [], [1, 2], { version: 1, cards: [null, 3, "x"], chat: 1 }, { version: 1, cards: [{ kind: "notes" }], chat: { mode: "side", width: 400 } },
      { version: 1, cards: [{ id: "live-activity", kind: "live-activity" }], chat: { mode: "side", width: 400 } },
    ];
    for (const value of values) {
      const restored = restoreDashboardLayout(value);
      expect(readDashboardLayout(restored.layout)).toEqual(restored.layout);
    }
    const mixed = restoreDashboardLayout(values[5]);
    expect(mixed.usedDefault).toBe(true);
    expect(mixed.ignored).toBe(3);
  });
});

describe("editing cards", () => {
  it("adds cards of every kind and never adds the same thing twice", () => {
    let layout = readDashboardLayout({ version: 1, cards: [{ id: "live-activity", kind: "live-activity" }], chat: NORMAL_CHAT });
    layout = addDashboardCard(layout, { kind: "today-calendar" });
    layout = addDashboardCard(layout, { kind: "onedb-board" });
    layout = addDashboardCard(layout, { kind: "onedb-board", boardId: "b-1" });
    layout = addDashboardCard(layout, { kind: "notifications", span: 2, label: "  Alerts  " });
    layout = addDashboardCard(layout, { kind: "notes", hidden: true });
    layout = addDashboardCard(layout, { kind: "connections" });
    layout = addDashboardCard(layout, { kind: "usage" });
    expect(idsOf(layout)).toEqual(["live-activity", "today-calendar", "onedb-board", "onedb-board:b-1", "notifications", "notes", "connections", "usage"]);
    expect(cardOf(layout, "notifications")).toEqual({ id: "notifications", kind: "notifications", label: "Alerts", span: 2 });
    expect(cardOf(layout, "notes")).toEqual({ id: "notes", kind: "notes", hidden: true });
    expect(readDashboardLayout(layout)).toEqual(layout);
    expect(addDashboardCard(layout, { kind: "onedb-board", boardId: "b-1" })).toEqual(layout);
    expect(addDashboardCard(layout, { kind: "today-calendar" })).toEqual(layout);
    expect(addDashboardCard(layout, { kind: "notes" })).toEqual(layout);
  });

  it("places an added card at the index or appends, and derives an id when the key is taken", () => {
    const base = createDefaultDashboardLayout();
    const first = addDashboardCard(base, { kind: "onedb-board", boardId: "b-new", index: 0 });
    expect(idsOf(first)[0]).toBe("onedb-board:b-new");
    const past = addDashboardCard(base, { kind: "onedb-board", boardId: "b-new", index: 100 });
    expect(idsOf(past).at(-1)).toBe("onedb-board:b-new");
    const odd = readDashboardLayout({ version: 1, cards: [{ id: "today-calendar", kind: "notes" }], chat: NORMAL_CHAT });
    const added = addDashboardCard(odd, { kind: "today-calendar" });
    expect(idsOf(added)).toEqual(["today-calendar", "today-calendar-1"]);
    expect(added.cards[1]).toEqual({ id: "today-calendar-1", kind: "today-calendar" });
  });

  it("validates what is added and refuses a full dashboard", () => {
    const layout = createDefaultDashboardLayout();
    expect(() => addDashboardCard(layout, null as unknown as Parameters<typeof addDashboardCard>[1])).toThrow(/must be an object/);
    expect(() => addDashboardCard(layout, { kind: "weather" as unknown as DashboardCard["kind"] })).toThrow(/kind must be one of/);
    expect(() => addDashboardCard(layout, { kind: "onedb-board", boardId: "b-1", id: "notes" })).toThrow(/already a dashboard card with id "notes"/);
    expect(() => addDashboardCard(layout, { kind: "notes", boardId: "b-1" })).toThrow(/boardId is only for/);
    expect(() => addDashboardCard(layout, { kind: "onedb-board", boardId: "b-1", span: 5 })).toThrow(/whole number from 1 to 4/);
    expect(() => addDashboardCard(layout, { kind: "onedb-board", boardId: "b-1", span: 2.5 })).toThrow(/whole number from 1 to 4/);
    expect(() => addDashboardCard(layout, { kind: "onedb-board", boardId: "b-1", hidden: "yes" as unknown as boolean })).toThrow(/hidden must be true or false/);
    expect(() => addDashboardCard(layout, { kind: "onedb-board", boardId: "b-1", index: -1 })).toThrow(/index must be a whole number from 0/);
    expect(() => addDashboardCard(layout, { kind: "onedb-board", boardId: "b-1", index: 1.5 })).toThrow(/index must be a whole number from 0/);
    expect(() => addDashboardCard(layout, { kind: "onedb-board", boardId: "b-1", label: "x".repeat(DASHBOARD_LIMITS.label + 1) })).toThrow(/at most 60 characters/);
    const full = readDashboardLayout({
      version: 1,
      cards: [
        { id: "live-activity", kind: "live-activity" }, { id: "today-calendar", kind: "today-calendar" }, { id: "notifications", kind: "notifications" },
        { id: "notes", kind: "notes" }, { id: "connections", kind: "connections" }, { id: "usage", kind: "usage" }, ...boardCards(18),
      ],
      chat: NORMAL_CHAT,
    });
    expect(full.cards).toHaveLength(DASHBOARD_LIMITS.cards);
    expect(() => addDashboardCard(full, { kind: "onedb-board", boardId: "b-new" })).toThrow(/at most 24 cards/);
  });

  it("removes a custom card, keeps the layout on an unknown id, and refuses to remove live activity", () => {
    let layout = addDashboardCard(createDefaultDashboardLayout(), { kind: "onedb-board", boardId: "b-1" });
    layout = removeDashboardCard(layout, "onedb-board:b-1");
    expect(layout).toEqual(createDefaultDashboardLayout());
    expect(removeDashboardCard(layout, "missing")).toEqual(layout);
    expect(() => removeDashboardCard(layout, "live-activity")).toThrow(/live-activity card cannot be removed from the dashboard. Hide it instead/);
  });

  it("hides and shows a card, keeping it in the layout and the order", () => {
    const hidden = setDashboardCardHidden(createDefaultDashboardLayout(), "notes", true);
    expect(cardOf(hidden, "notes")).toEqual({ id: "notes", kind: "notes", hidden: true });
    expect(idsOf(hidden)).toEqual(idsOf(createDefaultDashboardLayout()));
    expect(setDashboardCardHidden(hidden, "notes", false)).toEqual(createDefaultDashboardLayout());
    expect(setDashboardCardHidden(hidden, "missing", true)).toEqual(hidden);
    expect(() => setDashboardCardHidden(hidden, "notes", "yes" as unknown as boolean)).toThrow(/hidden must be true or false/);
  });

  it("renames a card, and null or blank goes back to the catalog name", () => {
    const layout = createDefaultDashboardLayout();
    const renamed = renameDashboardCard(layout, "notes", "  Quick   notes ");
    expect(cardOf(renamed, "notes").label).toBe("Quick notes");
    expect(renameDashboardCard(renamed, "notes", null)).toEqual(layout);
    expect(renameDashboardCard(renamed, "notes", "   ")).toEqual(layout);
    expect(renameDashboardCard(layout, "missing", "Hi")).toEqual(layout);
    expect(() => renameDashboardCard(layout, "notes", 5 as unknown as string)).toThrow(/label must be text or null/);
    expect(() => renameDashboardCard(layout, "notes", "x".repeat(DASHBOARD_LIMITS.label + 1))).toThrow(/at most 60 characters/);
  });

  it("moves a card to another position, clamping the index to the list", () => {
    const base = createDefaultDashboardLayout();
    const moved = moveDashboardCard(base, "usage", 0);
    expect(idsOf(moved)).toEqual(["usage", "live-activity", "today-calendar", "onedb-board", "notifications", "notes", "connections"]);
    expect(idsOf(moveDashboardCard(base, "live-activity", 100))).toEqual(["today-calendar", "onedb-board", "notifications", "notes", "connections", "usage", "live-activity"]);
    expect(moveDashboardCard(base, "missing", 2)).toEqual(base);
    expect(moveDashboardCard(moved, "usage", 5)).toEqual(moveDashboardCard(base, "usage", 5));
    expect(() => moveDashboardCard(base, "usage", -1)).toThrow(/toIndex must be a whole number from 0/);
    expect(() => moveDashboardCard(base, "usage", 1.5)).toThrow(/toIndex must be a whole number from 0/);
  });

  it("visibleDashboardCards leaves out hidden cards and marks an unavailable one in its place", () => {
    let layout = createDefaultDashboardLayout();
    layout = addDashboardCard(layout, { kind: "onedb-board", boardId: "b-gone" });
    layout = setDashboardCardHidden(layout, "notes", true);
    const shown = visibleDashboardCards(layout, { exists: (card) => card.boardId !== "b-gone" });
    expect(shown.map((card) => card.id)).toEqual(["live-activity", "today-calendar", "onedb-board", "notifications", "connections", "usage", "onedb-board:b-gone"]);
    expect(shown.some((card) => !card.available)).toBe(true);
    expect(shown.find((card) => card.id === "onedb-board:b-gone")!.available).toBe(false);
    expect(shown.filter((card) => card.id !== "onedb-board:b-gone").every((card) => card.available)).toBe(true);
    expect(visibleDashboardCards(layout).every((card) => card.available)).toBe(true);
  });
});

describe("editing the chat panel", () => {
  it("collapses and opens the panel, remembering the last open mode", () => {
    const base = createDefaultDashboardLayout();
    const side = setChatPanelMode(base, "side");
    expect(side.chat).toEqual({ mode: "side", width: 400 });
    const expanded = setChatPanelMode(side, "expanded");
    expect(expanded.chat).toEqual({ mode: "expanded", width: 400 });
    const collapsed = collapseChatPanel(expanded);
    expect(collapsed.chat).toEqual({ mode: "collapsed", width: 400, lastOpenMode: "expanded" });
    expect(openChatPanel(collapsed).chat).toEqual({ mode: "expanded", width: 400 });
    expect(collapseChatPanel(side).chat).toEqual({ mode: "collapsed", width: 400, lastOpenMode: "side" });
    expect(openChatPanel(base).chat).toEqual({ mode: "side", width: 400 });
    expect(openChatPanel(side)).toEqual(side);
    expect(setChatPanelMode(base, "collapsed")).toEqual(base);
    expect(collapseChatPanel(base)).toEqual(base);
    expect(readChatPanelState(collapseChatPanel(setChatPanelWidth(expanded, 560)).chat).lastOpenMode).toBe("expanded");
  });

  it("toggles the launcher and expands from collapsed", () => {
    const base = createDefaultDashboardLayout();
    const opened = toggleChatPanel(base);
    expect(opened.chat).toEqual({ mode: "side", width: 400 });
    const closed = toggleChatPanel(opened);
    expect(closed.chat).toEqual({ mode: "collapsed", width: 400, lastOpenMode: "side" });
    expect(toggleChatPanel(closed).chat).toEqual({ mode: "side", width: 400 });
    expect(expandChatPanel(base).chat).toEqual({ mode: "expanded", width: 400 });
    expect(collapseChatPanel(expandChatPanel(base)).chat).toEqual({ mode: "collapsed", width: 400, lastOpenMode: "expanded" });
  });

  it("sets the panel width clamped, with and without a window", () => {
    const base = createDefaultDashboardLayout();
    expect(setChatPanelWidth(base, 100).chat.width).toBe(320);
    expect(setChatPanelWidth(base, 999).chat.width).toBe(720);
    expect(setChatPanelWidth(base, 420.6).chat.width).toBe(421);
    expect(setChatPanelWidth(base, 600, 800).chat.width).toBe(480);
    expect(setChatPanelWidth(base, 200, 800).chat.width).toBe(320);
    expect(setChatPanelWidth(base, 700, 980).chat.width).toBe(588);
    expect(setChatPanelWidth(base, 400)).toEqual(base);
    const collapsed = collapseChatPanel(base);
    const widened = setChatPanelWidth(collapsed, 500);
    expect(widened.chat).toEqual({ mode: "collapsed", width: 500 });
  });

  it("refuses a chat mode and a width that are not settable", () => {
    const base = createDefaultDashboardLayout();
    expect(() => setChatPanelMode(base, "open" as unknown as "side")).toThrow(/mode must be one of collapsed, side, expanded/);
    expect(() => setChatPanelMode(base, 1 as unknown as "side")).toThrow(/mode must be one of collapsed, side, expanded/);
    expect(() => setChatPanelWidth(base, Number.NaN)).toThrow(/width must be a number of pixels/);
    expect(() => setChatPanelWidth(base, Number.POSITIVE_INFINITY)).toThrow(/width must be a number of pixels/);
    expect(() => setChatPanelWidth(base, "wide" as unknown as number)).toThrow(/width must be a number of pixels/);
    expect(() => setChatPanelWidth(base, 500, 0)).toThrow(/windowWidth must be a positive number/);
    expect(() => setChatPanelWidth(base, 500, -10)).toThrow(/windowWidth must be a positive number/);
    expect(() => setChatPanelWidth(base, 500, Number.NaN)).toThrow(/windowWidth must be a positive number/);
  });

  it("editing operations never change the layout they are given", () => {
    const layout = deepFreeze(createDefaultDashboardLayout());
    const snapshot = JSON.stringify(layout);
    expect(addDashboardCard(layout, { kind: "onedb-board", boardId: "b-1" })).not.toEqual(layout);
    expect(removeDashboardCard(layout, "notes")).not.toEqual(layout);
    expect(setDashboardCardHidden(layout, "notes", true)).not.toEqual(layout);
    expect(placeDashboardCards(layout, [{ id: "notes", x: 0, width: 0.7 }])).not.toEqual(layout);
    expect(renameDashboardCard(layout, "notes", "Memo")).not.toEqual(layout);
    expect(moveDashboardCard(layout, "notes", 0)).not.toEqual(layout);
    expect(setChatPanelMode(layout, "expanded").chat.mode).toBe("expanded");
    expect(setChatPanelWidth(layout, 600).chat.width).toBe(600);
    expect(collapseChatPanel(expandChatPanel(layout)).chat).toEqual({ mode: "collapsed", width: 400, lastOpenMode: "expanded" });
    expect(JSON.stringify(layout)).toBe(snapshot);
  });
});

describe("completeDashboardLayout", () => {
  const chat = { mode: "collapsed" as const, width: CHAT_PANEL_WIDTH.default };
  const withCards = (...cards: DashboardCard[]): DashboardLayout => ({ version: 1, cards, chat });

  it("leaves a layout with every kind as it is, whatever is hidden or moved", () => {
    const own = setDashboardCardHidden(moveDashboardCard(createDefaultDashboardLayout(), "usage", 0), "notes", true);
    expect(completeDashboardLayout(own)).toEqual(own);
  });

  it("puts a kind that the layout does not know yet at the end, shown, and changes nothing else", () => {
    const older = removeDashboardCard(removeDashboardCard(moveDashboardCard(createDefaultDashboardLayout(), "notifications", 0), "notes"), "usage");
    const layout = completeDashboardLayout(older);
    expect(idsOf(layout)).toEqual(["notifications", "live-activity", "today-calendar", "onedb-board", "connections", "notes", "usage"]);
    expect(layout.cards.some((card) => card.hidden)).toBe(false);
    expect(older.cards).toHaveLength(5);
  });

  it("brings what the minimal layout leaves out as hidden", () => {
    const layout = completeDashboardLayout(withCards({ id: "live-activity", kind: "live-activity", span: 4 }));
    expect(kindsOf(layout)).toEqual([...COMES_WITH]);
    expect(visibleDashboardCards(layout).map((card) => card.id)).toEqual(["live-activity"]);
  });

  it("counts a board of its own as the board, takes a free id, and adds nothing to a full layout", () => {
    const board = completeDashboardLayout(withCards({ id: "live-activity", kind: "live-activity" }, { id: "notes", kind: "onedb-board", boardId: "b-1" }));
    expect(board.cards.filter((card) => card.kind === "onedb-board")).toHaveLength(1);
    expect(board.cards.find((card) => card.kind === "notes")!.id).toBe("notes-1");
    const full = withCards(...Array.from({ length: DASHBOARD_LIMITS.cards }, (_, n): DashboardCard => ({ id: `b${n}`, kind: "onedb-board", boardId: `b-${n}` })));
    expect(completeDashboardLayout(full)).toEqual(full);
  });
});

describe("cards of widgets", () => {
  const card = (n: number): DashboardCard => ({ id: `w${n}`, kind: "widget", widgetId: `w-${n}` });

  it("needs the widget that it is about, and only there", () => {
    expect(readDashboardCard({ ...card(1), hidden: true })).toEqual({ ...card(1), hidden: true });
    expect(dashboardCardKey(card(1))).toBe("widget:w-1");
    expect(() => readDashboardCard({ id: "w", kind: "widget" })).toThrow(/widgetId/);
    expect(() => readDashboardCard({ id: "notes", kind: "notes", widgetId: "w-1" })).toThrow(/only for a widget card/);
    expect(addDashboardCard(createDefaultDashboardLayout(), { kind: "widget", widgetId: "w-1", index: 0 }).cards[0]).toEqual({ id: "widget:w-1", kind: "widget", widgetId: "w-1" });
  });

  it("is restored with its widget, and left out without one or a second time", () => {
    const { layout, ignored } = restoreDashboardLayout({ ...createDefaultDashboardLayout(), cards: [{ id: "live-activity", kind: "live-activity" }, card(1), { ...card(1), id: "again" }, { id: "w2", kind: "widget" }, card(3)] });
    expect(layout.cards.slice(1)).toEqual([card(1), card(3)]);
    expect(ignored).toBe(2);
  });

  it("is there for each widget that there is, at its place or at the end, and for no other one", () => {
    const own = readDashboardLayout({ ...createDefaultDashboardLayout(), cards: [{ ...card(2), hidden: true }, card(9), { id: "live-activity", kind: "live-activity" }] });
    const layout = withWidgetCards(own, ["w-1", "w-2"]);
    expect(layout.cards).toEqual([{ ...card(2), hidden: true }, { id: "live-activity", kind: "live-activity" }, { id: "widget:w-1", kind: "widget", widgetId: "w-1" }]);
    expect(withWidgetCards(layout, ["w-1", "w-2"])).toEqual(layout);
    expect(withWidgetCards(layout, []).cards).toEqual([{ id: "live-activity", kind: "live-activity" }]);
  });
});

describe("the order of each width", () => {
  it("keeps the narrow order apart from the wide one, and leaves it out when both are the same", () => {
    const base = createDefaultDashboardLayout();
    const narrow = moveDashboardCard(base, "usage", 0, "narrow");
    expect(idsOf(narrow)).toEqual(idsOf(base));
    expect(narrow.narrowOrder).toEqual(["usage", ...idsOf(base).slice(0, 6)]);
    expect(orderedDashboardCards(narrow, "narrow").map((card) => card.id)).toEqual(narrow.narrowOrder);
    expect(orderedDashboardCards(narrow, "wide").map((card) => card.id)).toEqual(idsOf(base));
    expect(idsOf(moveDashboardCard(narrow, "today-calendar", 0))).toEqual(["today-calendar", "live-activity", "onedb-board", "notifications", "notes", "connections", "usage"]);
    expect(moveDashboardCard(narrow, "today-calendar", 0).narrowOrder).toEqual(narrow.narrowOrder);
    // Moving it back to where the wide order has it leaves no narrow order behind.
    expect(moveDashboardCard(narrow, "usage", 6, "narrow").narrowOrder).toBeUndefined();
  });

  it("is read and written strictly, restored safely, and kept in step with added and removed cards", () => {
    const base = createDefaultDashboardLayout();
    const narrow = moveDashboardCard(base, "usage", 0, "narrow");
    expect(readDashboardLayout(JSON.parse(serializeDashboardLayout(narrow)))).toEqual(narrow);
    expect(() => readDashboardLayout({ ...narrow, narrowOrder: ["missing", ...idsOf(base).slice(0, 6)] })).toThrow(/narrowOrder must name the cards/);
    expect(() => readDashboardLayout({ ...narrow, narrowOrder: [...narrow.narrowOrder!.slice(0, 6), "usage"] })).toThrow(/more than once/);
    expect(() => readDashboardLayout({ ...narrow, narrowOrder: narrow.narrowOrder!.slice(0, 6) })).toThrow(/every card/);
    expect(() => readDashboardLayout({ ...narrow, narrowOrder: "usage" })).toThrow(/narrowOrder must be a list/);
    const restored = restoreDashboardLayout({ ...narrow, narrowOrder: ["usage", "gone", ...idsOf(base).slice(0, 3)] });
    expect(restored.repaired).toBe(true);
    expect(orderedDashboardCards(restored.layout, "narrow").map((card) => card.id)).toEqual(["usage", ...idsOf(base).slice(0, 3), ...idsOf(base).slice(3).filter((id) => !["usage", ...idsOf(base).slice(0, 3)].includes(id))]);
    const added = addDashboardCard(narrow, { kind: "widget", widgetId: "w-1" });
    expect(added.narrowOrder).toEqual([...narrow.narrowOrder!, added.cards.at(-1)!.id]);
    const removed = removeDashboardCard(narrow, "notes");
    expect(removed.narrowOrder).not.toContain("notes");
    const completed = completeDashboardLayout(removeDashboardCard(narrow, "notes"));
    expect(completed.narrowOrder!.at(-1)).toBe("notes");
  });
});

describe("where a person has put the cards", () => {
  const base = createDefaultDashboardLayout(), noSize = () => undefined;
  const place = (id: string, x: number, width: number, height?: number) => ({ id, x, width, ...(height !== undefined && { height }) });
  const mine = [place("usage", 0, 0.14, 44), place("live-activity", 0.2, 0.33), place("today-calendar", 0.53, 0.47, 300), place("onedb-board", 0, 0.5), place("notifications", 0.5, 0.25), place("notes", 0.75, 0.25), place("connections", 0, 1, 90)];

  it("is written the same each time, and read strictly", () => {
    const layout = placeDashboardCards(base, [{ ...mine[0]!, x: 1 / 3, width: 2 / 3, height: 44.4 }, ...mine.slice(1)]);
    expect(layout.cards[0]).toEqual({ id: "usage", kind: "usage", span: 3, place: { x: 0.33333, width: 0.66667, height: 44 } });
    expect(readDashboardLayout(JSON.parse(serializeDashboardLayout(layout)))).toEqual(layout);
    expect(serializeDashboardLayout(readDashboardLayout(JSON.parse(serializeDashboardLayout(layout))))).toBe(serializeDashboardLayout(layout));
    for (const [wrong, why] of [
      ["left", /lace must be an object/], [{ x: -0.1, width: 0.5 }, /x must be a number from 0/], [{ x: 0, width: 0 }, /width must be a number from 0.02 to 1/], [{ x: 0.6, width: 0.5 }, /beyond the row/],
      [{ x: 0, width: Number.NaN }, /width must be a number/], [{ width: 0.5 }, /x must be a number/], [{ x: 0, width: 0.5, height: 4001 }, /height must be a number from 40 to 4000/], [{ x: 0, width: 0.5, size: "huge" }, /size must be one of small, medium, large/],
    ] as const) for (const field of ["place", "narrowPlace"]) expect(() => readDashboardCard({ id: "n", kind: "notes", [field]: wrong })).toThrow(why);
  });

  it("is left out alone when it cannot be read", () => {
    const restored = restoreDashboardLayout({ ...base, cards: [{ id: "live-activity", kind: "live-activity", place: { x: 2, width: 1 } }, { id: "usage", kind: "usage", span: 3, place: { x: 0, width: 0.7 }, narrowPlace: { x: 0.25, width: 0.5, height: 80 } }] });
    expect(restored).toMatchObject({ usedDefault: false, repaired: true, ignored: 0 });
    expect(restored.layout.cards).toEqual([{ id: "live-activity", kind: "live-activity" }, { id: "usage", kind: "usage", span: 3, place: { x: 0, width: 0.7 }, narrowPlace: { x: 0.25, width: 0.5, height: 80 } }]);
    expect(restoreDashboardLayout(placeDashboardCards(base, mine)).repaired).toBe(false);
  });

  it("leaves an app that knows no places the order and the nearest number of columns", () => {
    const stored = JSON.parse(serializeDashboardLayout(placeDashboardCards(placeDashboardCards(base, mine), [...mine].reverse(), "narrow"))) as DashboardLayout;
    // That app reads version 1, and of a card only the fields that it knows.
    const older = readDashboardLayout({ ...stored, cards: stored.cards.map(({ place: _, narrowPlace: __, ...card }) => card) });
    expect(older.version).toBe(1);
    expect(older.cards.map(({ id, span }) => [id, span])).toEqual([["usage", undefined], ["live-activity", 1], ["today-calendar", undefined], ["onedb-board", undefined], ["notifications", undefined], ["notes", undefined], ["connections", 4]]);
    expect(older.narrowOrder).toEqual(mine.map(({ id }) => id).reverse());
  });

  it("keeps a hidden card at its place in the order, and each width apart from the other", () => {
    const hidden = setDashboardCardHidden(base, "onedb-board", true), shown = mine.filter(({ id }) => id !== "onedb-board");
    const wide = placeDashboardCards(hidden, shown);
    expect(idsOf(wide)).toEqual(["usage", "live-activity", "onedb-board", "today-calendar", "notifications", "notes", "connections"]);
    expect(cardOf(wide, "onedb-board")).toEqual({ id: "onedb-board", kind: "onedb-board", hidden: true });
    const both = placeDashboardCards(wide, [place("notes", 0, 1), ...shown.filter(({ id }) => id !== "notes")], "narrow");
    expect(idsOf(both)).toEqual(idsOf(wide));
    expect(both.narrowOrder).toEqual(["notes", "usage", "onedb-board", "live-activity", "today-calendar", "notifications", "connections"]);
    expect([cardOf(both, "notes").place, cardOf(both, "notes").narrowPlace]).toEqual([{ x: 0.75, width: 0.25 }, { x: 0, width: 1 }]);
  });

  it("stands in a wide row as it was left, and below each other in a narrow one, which changes nothing that is kept", () => {
    const layout = placeDashboardCards(base, mine), before = serializeDashboardLayout(layout);
    expect(arrangeDashboard(layout, 1064, noSize)).toEqual({ width: "wide", cards: mine });
    expect(arrangeDashboard(layout, 2400, noSize).cards).toEqual(arrangeDashboard(layout, 1064, noSize).cards);
    // 0.14 of this row is 100 pixels. The height that a card was given stays.
    const narrow = arrangeDashboard(layout, 700, noSize);
    expect(narrow.width).toBe("narrow");
    expect(narrow.cards.map(({ id, x, width, height }) => [id, x, width, height])).toEqual([["usage", undefined, 0.5, 44], ["live-activity", undefined, 0.5, undefined], ["today-calendar", undefined, 0.5, 300], ["onedb-board", undefined, 0.5, undefined], ["notifications", undefined, 0.5, undefined], ["notes", undefined, 0.5, undefined], ["connections", undefined, 1, 90]]);
    expect(serializeDashboardLayout(layout)).toBe(before);
  });

  it("is what the person has arranged for a narrow row, as long as that one fits", () => {
    const narrow = [place("usage", 0, 0.4, 60), place("live-activity", 0.4, 0.6), ...mine.slice(2).map(({ id }) => place(id, 0, 1))];
    const layout = placeDashboardCards(placeDashboardCards(base, mine), narrow, "narrow");
    expect(arrangeDashboard(layout, 700, noSize).cards.slice(0, 2)).toEqual(narrow.slice(0, 2));
    expect(arrangeDashboard(layout, 1064, noSize).width).toBe("wide");
    expect(arrangeDashboard(layout, 290, noSize).cards.every(({ x, width }) => x === undefined && width === 1)).toBe(true);
    // One that came later finds its room among them.
    const more = withWidgetCards(layout, ["w-1"]);
    expect(arrangeDashboard(more, 700, () => "small").cards.at(-1)).toEqual({ id: "widget:w-1", width: 0.5 });
  });

  it("gives way to a size that somebody asks for later", () => {
    const layout = placeDashboardCards(withWidgetCards(base, ["w-1"]), [...mine, { id: "widget:w-1", x: 0.6, width: 0.3, height: 120, size: "small" }]);
    const last = (size: "small" | "medium" | "large") => arrangeDashboard(layout, 1064, () => size).cards.at(-1);
    expect(last("small")).toEqual(place("widget:w-1", 0.6, 0.3, 120));
    expect(last("medium")).toEqual(place("widget:w-1", 0.5, 0.5));
    expect(last("large")).toEqual(place("widget:w-1", 0, 1));
  });

  it("shows what was arranged in columns before as the same picture", () => {
    /** What `grid-auto-flow: dense` did with four columns, rows of one pixel, and a card that spans its height and the gap. */
    const grid = (cards: { id: string; span: number; height: number }[]) => {
      const taken = Array.from({ length: 4 }, () => new Set<number>()), found: Record<string, [number, number]> = {};
      for (const { id, span, height } of cards) {
        const fits = (row: number, column: number) => taken.slice(column, column + span).every((rows) => Array.from({ length: height + 14 }, (_, n) => row + n).every((n) => !rows.has(n)));
        for (let row = 0; !found[id]; row++) for (let column = 0; column + span <= 4 && !found[id]; column++) if (fits(row, column)) {
          found[id] = [column / 4, row];
          for (const rows of taken.slice(column, column + span)) for (let n = 0; n < height + 14; n++) rows.add(row + n);
        }
      }
      return found;
    };
    for (let n = 1; n <= 40; n++) {
      const spans = base.cards.map((_, index) => 1 + (n * (index + 3) * 7 + index) % 4), heights = base.cards.map((_, index) => 30 + (n * 37 + index * 61) % 90);
      const old = readDashboardLayout({ ...base, cards: base.cards.map((card, index) => ({ ...card, span: spans[index] })) });
      const { width, cards } = arrangeDashboard(old, 1064, noSize), placed = placeCards(cards.map((card, index) => ({ ...card, height: heights[index]! })));
      expect(width).toBe("wide");
      expect(Object.fromEntries(placed.map(({ id, x, top }) => [id, [x, top]]))).toEqual(grid(base.cards.map(({ id }, index) => ({ id, span: spans[index]!, height: heights[index]! }))));
    }
  });
});
