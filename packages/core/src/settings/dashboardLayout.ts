/**
 * Landing dashboard layout and side chat panel state (#519), first pure core slice.
 *
 * The owner's landing screen is a live dashboard: what Solum is doing now, today's schedule, a One DB board, notices,
 * notes, connection state and usage, laid out as cards on a four-column grid. A bottom-right launcher opens the one
 * continuous assistant conversation (#385) as a side panel beside the dashboard, and from there into the full chat
 * view. This module holds that screen's own state as one small, versioned value: the cards in their order (each with
 * its optional label, span and hidden flag) and the chat panel (collapsed, side or expanded, its clamped width, and
 * the mode it opens back to after a collapse).
 *
 * Nothing here stores, renders, translates or fetches anything. It validates the layout strictly, reads and writes it
 * as canonical JSON, restores a stored value safely (unknown card kinds are left out, duplicates are removed, the
 * live-activity card that keeps the dashboard alive is put back if missing, and the default is returned when nothing
 * can be read), and edits the layout with pure functions that never change the value they are given. The chat panel
 * state is only an entrance: the conversation, draft, turn and model stay with the single shared chat of
 * #385/#478/#479 and never live here. The desktop app imports this file too, so nothing here may need Node at run time.
 */

import type { WidgetSpec } from "../types.js";
import { WIDGET_SIZES } from "../widgets/description.js";
import { fitRow, inColumns, roundShare, type ArrangedCard } from "./dashboardPlaces.js";

/**
 * A new field comes into this version, and the version stays: an app that does not know the field leaves it out and keeps the rest,
 * while it reads nothing of another version and would start over from the default.
 */
export const DASHBOARD_LAYOUT_VERSION = 1;

/** Most of anything a layout can hold. Bounds what is stored and what an edit may add. */
export const DASHBOARD_LIMITS = {
  /** Cards on a dashboard, shown and hidden together. */
  cards: 24,
  /** Card ids, in code points. */
  id: 120,
  /** A custom card label, in code points. */
  label: 60,
  /** The id of a One DB board or a widget that a card points at, in code points. */
  boardId: 200,
  /** A dashboard is laid out on this many columns, and a card spans 1 to 4 of them (a quarter up to the full row). */
  columns: 4,
  spanMin: 1,
  spanMax: 4,
  /** What a person can give a card of their own: the least share of the row, and a height in CSS pixels. */
  widthMin: 0.02,
  heightMin: 40,
  heightMax: 4000,
} as const;

/** The cards a landing dashboard can hold. Their names come from the app's text catalogs. */
export const DASHBOARD_CARD_KINDS = [
  "live-activity",
  "today-calendar",
  "onedb-board",
  "notifications",
  "notes",
  "connections",
  "usage",
  "widget",
] as const;
export type DashboardCardKind = typeof DASHBOARD_CARD_KINDS[number];

/** Columns a card of each kind spans by default. A card stores its span only when it is another one. */
export const DASHBOARD_CARD_DEFAULT_SPANS: Readonly<Record<DashboardCardKind, number>> = {
  "live-activity": 2,
  "today-calendar": 2,
  "onedb-board": 2,
  "notifications": 1,
  "notes": 1,
  "connections": 1,
  "usage": 1,
  "widget": 2,
};

/** The same for a card with a widget of the user's own, by the size that the widget asks for. */
export const DASHBOARD_WIDGET_SPANS: Readonly<Record<WidgetSpec["size"], number>> = { small: 1, medium: 2, large: 4 };

/** The order the default dashboard lays its cards out in: what is running first, so the screen is alive at a glance. */
const DEFAULT_CARD_ORDER: readonly DashboardCardKind[] = [
  "live-activity", "today-calendar", "onedb-board", "notifications", "notes", "connections", "usage",
];

/**
 * The card that keeps the dashboard alive: Live activity, what Solum is doing and what is running now. A person may
 * hide it, but removing it is refused and a restore puts a missing one back at the top of the dashboard.
 */
export const DASHBOARD_ANCHOR_KIND = "live-activity" as const satisfies DashboardCardKind;
export const isDashboardAnchorCard = (card: Pick<DashboardCard, "kind">): boolean => card.kind === DASHBOARD_ANCHOR_KIND;

/** What the side chat panel is: only the bottom-right launcher (`collapsed`), beside the dashboard (`side`) or the full chat view (`expanded`). */
export const CHAT_PANEL_MODES = ["collapsed", "side", "expanded"] as const;
export type ChatPanelMode = typeof CHAT_PANEL_MODES[number];

/** The modes the panel is open in. What the launcher opens back to after a collapse is one of these. */
export const CHAT_PANEL_OPEN_MODES = ["side", "expanded"] as const;
export type ChatPanelOpenMode = typeof CHAT_PANEL_OPEN_MODES[number];

/** Width of the side panel in CSS pixels, clamped to this range. */
export const CHAT_PANEL_WIDTH = { min: 320, max: 720, default: 400 } as const;

/** At most this share of the window the side panel may take, so the dashboard stays visible beside it. */
export const CHAT_PANEL_MAX_WINDOW_SHARE = 0.6;

export interface ChatPanelState {
  mode: ChatPanelMode;
  /** Width of the side panel in CSS pixels, a whole number from CHAT_PANEL_WIDTH.min to CHAT_PANEL_WIDTH.max. */
  width: number;
  /**
   * While the panel is collapsed: the mode the launcher opens back to, which is the last mode the panel was open in.
   * Omitted while collapsed means `side`; left out while the panel is open, because `mode` itself is the last open one.
   */
  lastOpenMode?: ChatPanelOpenMode;
}

/** Where a person has put a card and how large they made it (#945). What the shares are of is in `dashboardPlaces.ts`. */
export interface DashboardPlace {
  x: number;
  width: number;
  /** In whole CSS pixels. Omitted for a card that is as high as its content. */
  height?: number;
  /** The size that the widget of the card had then. Once it is another one, somebody has asked for that later, and it counts instead. */
  size?: WidgetSpec["size"];
}

export interface DashboardCard {
  /** Stable id; stays the same when the card is moved, renamed or resized. */
  id: string;
  kind: DashboardCardKind;
  /** Shown instead of the kind's own name. Omitted when the card uses the catalog name. */
  label?: string;
  /** Columns on the four-column grid. Omitted when the card spans the default of its kind. */
  span?: number;
  /** Hidden from the dashboard but kept in the layout so it can be shown again or restored by a reset. */
  hidden?: boolean;
  /** The One DB board a `onedb-board` card shows. Omitted shows the current board. Only a `onedb-board` card has one. */
  boardId?: string;
  /** The widget of the user's own that a `widget` card shows. Every `widget` card has one, and no other card. */
  widgetId?: string;
  /** Omitted while nobody has put the card anywhere or resized it. Then it finds its place by its order and its span. */
  place?: DashboardPlace;
  /** The same for a row that is too narrow for `place`. Omitted while the cards just go below each other there. */
  narrowPlace?: DashboardPlace;
}

/** The two widths the dashboard is arranged for: a row in which every card has a useful width, and a narrower one. */
export const DASHBOARD_WIDTHS = ["wide", "narrow"] as const;
export type DashboardWidth = typeof DASHBOARD_WIDTHS[number];

export interface DashboardLayout {
  version: typeof DASHBOARD_LAYOUT_VERSION;
  /** Cards in the order the dashboard shows them at the wide width. */
  cards: DashboardCard[];
  /** The chat launcher and side chat panel: an entrance to the single conversation, never a second one. */
  chat: ChatPanelState;
  /** Card ids in the order of the narrow width, when that order differs from `cards`. Omitted when it is the same. */
  narrowOrder?: string[];
}

/** What a restore did to a stored value. */
export interface DashboardRestore {
  /** The clean layout to use. Always a valid layout of this version. */
  layout: DashboardLayout;
  /** True when the stored value was not readable at all (wrong version or shape), so the default layout was returned. */
  usedDefault: boolean;
  /** True when anything differed from what was stored: ignored, clamped, cut, canonicalized or put back. */
  repaired: boolean;
  /** How many stored cards were left out (unknown kind or shape, over a limit, or a duplicate). */
  ignored: number;
}

export interface DashboardCardInput {
  kind: DashboardCardKind;
  /** Stable id. When missing, the card key is used, with a number added when that is taken. */
  id?: string;
  label?: string;
  /** Columns on the grid, 1 to 4. When missing the kind's default span is used. */
  span?: number;
  hidden?: boolean;
  /** The One DB board to show. Only for `onedb-board`. */
  boardId?: string;
  /** The widget to show. Only for `widget`, which needs it. */
  widgetId?: string;
  /** Where to place it from 0. Appended when missing, clamped to the end when past it. */
  index?: number;
}

/** One card as the app shows it: hidden cards left out, and whether what the card shows is still there. */
export interface VisibleDashboardCard extends DashboardCard {
  /** False when what the card points at no longer exists (for example a deleted One DB board). Kept in its place, marked unavailable. */
  available: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const chars = (text: string): number => [...text].length;
const CONTROL = /[\u0000-\u001f\u007f]/;
const CONTROL_ALL = /[\u0000-\u001f\u007f]/g;
const KIND_SET: ReadonlySet<string> = new Set(DASHBOARD_CARD_KINDS);
const MODE_SET: ReadonlySet<string> = new Set(CHAT_PANEL_MODES);
const OPEN_MODE_SET: ReadonlySet<string> = new Set(CHAT_PANEL_OPEN_MODES);

/** At most `limit` code points. A longer text ends with an ellipsis, and no character is cut in half. */
function cut(text: string, limit: number): string {
  const points = [...text];
  return points.length <= limit ? text : `${points.slice(0, limit - 1).join("")}…`;
}

const defaultSpanOf = (kind: DashboardCardKind): number => DASHBOARD_CARD_DEFAULT_SPANS[kind];

/** The stable key of a card: two cards with the same key show the same thing and are never both kept. */
export function dashboardCardKey({ kind, boardId, widgetId }: Pick<DashboardCard, "kind" | "boardId" | "widgetId">): string {
  const of = boardId ?? widgetId;
  return of ? `${kind}:${of}` : kind;
}

/** Non-empty text without control characters, trimmed, at most `limit` code points. */
function readText(value: unknown, field: string, limit: number): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  const text = value.trim();
  if (!text) throw new TypeError(`${field} must not be blank.`);
  if (CONTROL.test(text)) throw new TypeError(`${field} must not have control characters.`);
  if (chars(text) > limit) throw new TypeError(`${field} must be at most ${limit} characters.`);
  return text;
}

/** A custom label. Blank means "no label"; too long or with control characters is refused. */
function readOptionalLabel(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  if (CONTROL.test(value)) throw new TypeError(`${field} must not have control characters.`);
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  if (chars(text) > DASHBOARD_LIMITS.label) throw new TypeError(`${field} must be at most ${DASHBOARD_LIMITS.label} characters.`);
  return text;
}

function readSpan(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < DASHBOARD_LIMITS.spanMin || value > DASHBOARD_LIMITS.spanMax) {
    throw new TypeError(`${field} must be a whole number from ${DASHBOARD_LIMITS.spanMin} to ${DASHBOARD_LIMITS.spanMax}.`);
  }
  return value;
}

function readWidth(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < CHAT_PANEL_WIDTH.min || value > CHAT_PANEL_WIDTH.max) {
    throw new TypeError(`${field} must be a whole number from ${CHAT_PANEL_WIDTH.min} to ${CHAT_PANEL_WIDTH.max}.`);
  }
  return value;
}

function readHiddenFlag(value: unknown, field: string): { hidden?: true } {
  if (!isRecord(value)) return {};
  const flag = value.hidden;
  if (flag === undefined) return {};
  if (typeof flag !== "boolean") throw new TypeError(`${field}.hidden must be true or false.`);
  return flag ? { hidden: true } : {};
}

function readNumber(value: unknown, field: string, least: number, most: number): number {
  if (typeof value !== "number" || !(value >= least && value <= most)) throw new TypeError(`${field} must be a number from ${least} to ${most}.`);
  return value;
}

/** A place of unknown origin, with its shares rounded, so that the same place is always written the same. */
function readPlace(value: unknown, field: string): DashboardPlace | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new TypeError(`${field} must be an object.`);
  const x = roundShare(readNumber(value.x, `${field}.x`, 0, 1 - DASHBOARD_LIMITS.widthMin));
  const width = roundShare(readNumber(value.width, `${field}.width`, DASHBOARD_LIMITS.widthMin, 1));
  if (roundShare(x + width) > 1) throw new TypeError(`${field} must not reach beyond the row.`);
  const height = value.height === undefined ? undefined : Math.round(readNumber(value.height, `${field}.height`, DASHBOARD_LIMITS.heightMin, DASHBOARD_LIMITS.heightMax));
  const size = WIDGET_SIZES.find((one) => one === value.size);
  if (value.size !== undefined && !size) throw new TypeError(`${field}.size must be one of ${WIDGET_SIZES.join(", ")}.`);
  return { x, width, ...(height !== undefined && { height }), ...(size && { size }) };
}

function readWidgetId(kind: DashboardCardKind, value: unknown, field: string): string | undefined {
  if (kind === "widget") return readText(value, `${field}.widgetId`, DASHBOARD_LIMITS.boardId);
  if (value !== undefined) throw new TypeError(`${field}.widgetId is only for a widget card.`);
  return undefined;
}

/** Reads a card of unknown origin. Anything outside the shape is refused and unknown fields are left out. */
export function readDashboardCard(value: unknown, field = "card"): DashboardCard {
  if (!isRecord(value)) throw new TypeError(`${field} must be an object.`);
  const id = readText(value.id, `${field}.id`, DASHBOARD_LIMITS.id);
  if (typeof value.kind !== "string" || !KIND_SET.has(value.kind)) throw new TypeError(`${field}.kind must be one of ${DASHBOARD_CARD_KINDS.join(", ")}.`);
  const kind = value.kind as DashboardCardKind;
  const label = readOptionalLabel(value.label, `${field}.label`);
  let span: number | undefined;
  if (value.span !== undefined) {
    const read = readSpan(value.span, `${field}.span`);
    if (read !== defaultSpanOf(kind)) span = read;
  }
  const hidden = readHiddenFlag(value, field);
  let boardId: string | undefined;
  if (value.boardId !== undefined) {
    if (kind !== "onedb-board") throw new TypeError(`${field}.boardId is only for a onedb-board card.`);
    boardId = readText(value.boardId, `${field}.boardId`, DASHBOARD_LIMITS.boardId);
  }
  const widgetId = readWidgetId(kind, value.widgetId, field);
  const place = readPlace(value.place, `${field}.place`), narrowPlace = readPlace(value.narrowPlace, `${field}.narrowPlace`);
  return {
    id, kind, ...(label ? { label } : {}), ...(span !== undefined ? { span } : {}), ...hidden, ...(boardId ? { boardId } : {}), ...(widgetId ? { widgetId } : {}),
    ...(place && { place }), ...(narrowPlace && { narrowPlace }),
  };
}

/** Reads the chat panel state of unknown origin strictly. `lastOpenMode` belongs to a collapsed panel only. */
export function readChatPanelState(value: unknown, field = "chat"): ChatPanelState {
  if (!isRecord(value)) throw new TypeError(`${field} must be an object.`);
  if (typeof value.mode !== "string" || !MODE_SET.has(value.mode)) throw new TypeError(`${field}.mode must be one of ${CHAT_PANEL_MODES.join(", ")}.`);
  const mode = value.mode as ChatPanelMode;
  const width = readWidth(value.width, `${field}.width`);
  let lastOpenMode: ChatPanelOpenMode | undefined;
  if (value.lastOpenMode !== undefined) {
    if (mode !== "collapsed") throw new TypeError(`${field}.lastOpenMode belongs to a collapsed chat panel.`);
    if (typeof value.lastOpenMode !== "string" || !OPEN_MODE_SET.has(value.lastOpenMode)) throw new TypeError(`${field}.lastOpenMode must be one of ${CHAT_PANEL_OPEN_MODES.join(", ")}.`);
    lastOpenMode = value.lastOpenMode as ChatPanelOpenMode;
  }
  return { mode, width, ...(lastOpenMode ? { lastOpenMode } : {}) };
}

/**
 * The default landing dashboard, fresh on each call: live activity first (what is running now), then today's
 * calendar, a One DB board, notices, notes, connections and usage. The chat panel starts collapsed to its bottom-right
 * launcher at the default width. This is also what a "Reset dashboard" action stores.
 */
export function createDefaultDashboardLayout(): DashboardLayout {
  return {
    version: DASHBOARD_LAYOUT_VERSION,
    cards: DEFAULT_CARD_ORDER.map((kind) => ({ id: kind, kind })),
    chat: { mode: "collapsed", width: CHAT_PANEL_WIDTH.default },
  };
}

/**
 * Strict reader for a layout of unknown origin. The value must have version 1, a card list within the limits, unique
 * card ids and no two cards for the same thing, a chat panel whose mode and width are in range, and `lastOpenMode`
 * only on a collapsed panel. A version this code does not know is refused too. Only the known fields are returned,
 * in a fixed key order.
 */
export function readDashboardLayout(value: unknown): DashboardLayout {
  if (!isRecord(value)) throw new TypeError("A dashboard layout must be an object.");
  if (value.version !== DASHBOARD_LAYOUT_VERSION) throw new TypeError(`A dashboard layout must have version ${DASHBOARD_LAYOUT_VERSION}.`);
  if (!Array.isArray(value.cards)) throw new TypeError("cards must be a list.");
  if (value.cards.length < 1) throw new TypeError("A dashboard layout needs at least one card.");
  if (value.cards.length > DASHBOARD_LIMITS.cards) throw new TypeError(`A dashboard layout has at most ${DASHBOARD_LIMITS.cards} cards.`);
  const ids = new Set<string>(), keys = new Set<string>();
  const cards = value.cards.map((raw, index) => {
    const card = readDashboardCard(raw, `cards[${index}]`);
    if (ids.has(card.id)) throw new TypeError(`There is more than one dashboard card with id "${card.id}".`);
    ids.add(card.id);
    const key = dashboardCardKey(card);
    if (keys.has(key)) throw new TypeError(`The dashboard already has a card for ${key}.`);
    keys.add(key);
    return card;
  });
  const chat = readChatPanelState(value.chat, "chat");
  let narrowOrder: string[] | undefined;
  if (value.narrowOrder !== undefined) {
    if (!Array.isArray(value.narrowOrder)) throw new TypeError("narrowOrder must be a list.");
    const seen = new Set<string>(), order: string[] = [];
    for (const raw of value.narrowOrder) {
      if (typeof raw !== "string" || !ids.has(raw)) throw new TypeError("narrowOrder must name the cards on the dashboard.");
      if (seen.has(raw)) throw new TypeError(`narrowOrder names "${raw}" more than once.`);
      seen.add(raw); order.push(raw);
    }
    if (order.length !== cards.length) throw new TypeError("narrowOrder must name every card on the dashboard.");
    if (order.some((id, index) => id !== cards[index]!.id)) narrowOrder = order;
  }
  return { version: DASHBOARD_LAYOUT_VERSION, cards, chat, ...(narrowOrder ? { narrowOrder } : {}) };
}

/** The layout as one line of JSON with the fields in a fixed order, so the same layout always writes the same. */
export function serializeDashboardLayout(layout: DashboardLayout): string {
  return JSON.stringify(readDashboardLayout(layout));
}

/** Reads canonical JSON written by `serializeDashboardLayout` (or any JSON of a layout) strictly. */
export function parseDashboardLayout(text: string): DashboardLayout {
  if (typeof text !== "string") throw new TypeError("A dashboard layout must be JSON text.");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new TypeError("A dashboard layout must be valid JSON.");
  }
  return readDashboardLayout(value);
}

/**
 * Clamps a side panel width into its range and rounds it to whole pixels. A value that is not a finite number falls
 * back to the default width. With `windowWidth`, the panel also leaves at least 40% of the window to the dashboard,
 * never going under the minimum width.
 */
export function clampChatPanelWidth(width: number, windowWidth?: number): number {
  const wanted = typeof width === "number" && Number.isFinite(width) ? Math.round(width) : CHAT_PANEL_WIDTH.default;
  let bounded = Math.min(CHAT_PANEL_WIDTH.max, Math.max(CHAT_PANEL_WIDTH.min, wanted));
  if (typeof windowWidth === "number" && Number.isFinite(windowWidth) && windowWidth > 0) {
    const fits = Math.max(CHAT_PANEL_WIDTH.min, Math.min(CHAT_PANEL_WIDTH.max, Math.floor(windowWidth * CHAT_PANEL_MAX_WINDOW_SHARE)));
    bounded = Math.min(bounded, fits);
  }
  return bounded;
}

/** A stored id, or nothing when it is not valid. `changed` says the stored text is not already the clean form. */
function restoreId(value: unknown, limit: number): { id?: string; changed: boolean } {
  if (typeof value !== "string") return { changed: value !== undefined };
  const text = value.trim();
  if (!text || CONTROL.test(text) || chars(text) > limit) return { changed: true };
  return { id: text, changed: text !== value };
}

/** A stored label made safe: control characters become spaces, spaces collapse, long text is cut. */
function restoreLabel(value: unknown, limit: number): { text?: string; changed: boolean } {
  if (value === undefined) return { changed: false };
  if (typeof value !== "string") return { changed: true };
  const stripped = value.replace(CONTROL_ALL, " ").replace(/\s+/g, " ").trim();
  const text = chars(stripped) <= limit ? stripped : cut(stripped, limit);
  return { text: text || undefined, changed: text !== value };
}

function restoreFlag(value: unknown): { flag: boolean; changed: boolean } {
  if (value === undefined) return { flag: false, changed: false };
  if (typeof value !== "boolean") return { flag: false, changed: true };
  return { flag: value, changed: !value };
}

/** A stored board id made safe. An unreadable one is left out (the card then shows the current board) rather than cut. */
function restoreBoardId(value: unknown): { id?: string; changed: boolean } {
  if (typeof value !== "string") return { changed: true };
  const text = value.trim();
  if (!text || CONTROL.test(text) || chars(text) > DASHBOARD_LIMITS.boardId) return { changed: true };
  return { id: text, changed: text !== value };
}

/** A stored span made safe: rounded and clamped into range; a value that cannot be read falls back to the kind's default. */
function restoreSpan(value: unknown, kind: DashboardCardKind): { span?: number; changed: boolean } {
  if (value === undefined) return { changed: false };
  if (typeof value !== "number" || !Number.isFinite(value)) return { changed: true };
  const rounded = Math.min(DASHBOARD_LIMITS.spanMax, Math.max(DASHBOARD_LIMITS.spanMin, Math.round(value)));
  const isDefault = rounded === defaultSpanOf(kind);
  const changed = !Number.isInteger(value) || value < DASHBOARD_LIMITS.spanMin || value > DASHBOARD_LIMITS.spanMax || isDefault;
  return { ...(isDefault ? {} : { span: rounded }), changed };
}

/** A stored place, or nothing when it cannot be read. The card then finds one by its order and its span again. */
function restorePlace(value: unknown): { place?: DashboardPlace; changed: boolean } {
  try {
    const place = readPlace(value, "place");
    return { ...(place && { place }), changed: JSON.stringify(place) !== JSON.stringify(value) };
  } catch {
    return { changed: true };
  }
}

/** An id for a card added without one: the card key while it fits and is free, otherwise `<kind>-<n>`. */
function derivedCardId(key: string, used: ReadonlySet<string>): string {
  const limit = DASHBOARD_LIMITS.id;
  const base = chars(key) <= limit ? key : cut(key, limit);
  if (!used.has(base)) return base;
  const colon = key.indexOf(":");
  const prefix = colon === -1 ? key : key.slice(0, colon);
  for (let n = 1; ; n++) {
    const id = `${prefix}-${n}`;
    if (chars(id) <= limit && !used.has(id)) return id;
  }
}

interface RestoredCard {
  card?: DashboardCard;
  ignored: boolean;
  repaired: boolean;
}

function restoreCard(raw: unknown, cardIds: ReadonlySet<string>, keys: ReadonlySet<string>): RestoredCard {
  if (!isRecord(raw)) return { ignored: true, repaired: true };
  if (typeof raw.kind !== "string" || !KIND_SET.has(raw.kind)) return { ignored: true, repaired: true };
  const kind = raw.kind as DashboardCardKind;
  let repaired = false;
  let boardId: string | undefined;
  if (raw.boardId !== undefined) {
    if (kind !== "onedb-board") {
      repaired = true;
    } else {
      const text = restoreBoardId(raw.boardId);
      if (text.changed) repaired = true;
      boardId = text.id;
    }
  }
  const widgetId = kind === "widget" ? restoreBoardId(raw.widgetId).id : undefined;
  // It says nothing without the widget that it is about.
  if (kind === "widget" && !widgetId) return { ignored: true, repaired: true };
  if (raw.widgetId !== widgetId) repaired = true;
  const key = dashboardCardKey({ kind, ...(boardId ? { boardId } : {}), ...(widgetId ? { widgetId } : {}) });
  if (keys.has(key)) return { ignored: true, repaired: true };
  const id = restoreId(raw.id, DASHBOARD_LIMITS.id);
  if (id.changed) repaired = true;
  const cardId = id.id ?? derivedCardId(key, cardIds);
  if (cardIds.has(cardId)) return { ignored: true, repaired: true };
  const label = restoreLabel(raw.label, DASHBOARD_LIMITS.label);
  const span = restoreSpan(raw.span, kind);
  const hidden = restoreFlag(raw.hidden);
  const place = restorePlace(raw.place), narrowPlace = restorePlace(raw.narrowPlace);
  repaired = repaired || label.changed || span.changed || hidden.changed || place.changed || narrowPlace.changed;
  const card: DashboardCard = {
    id: cardId,
    kind,
    ...(label.text ? { label: label.text } : {}),
    ...(span.span !== undefined ? { span: span.span } : {}),
    ...(hidden.flag ? { hidden: true } : {}),
    ...(boardId ? { boardId } : {}),
    ...(widgetId ? { widgetId } : {}),
    ...(place.place && { place: place.place }),
    ...(narrowPlace.place && { narrowPlace: narrowPlace.place }),
  };
  return { card, ignored: false, repaired };
}

interface RestoredChat {
  chat: ChatPanelState;
  repaired: boolean;
}

function restoreChatPanel(value: unknown): RestoredChat {
  const fallback = (): RestoredChat => ({ chat: { mode: "collapsed", width: CHAT_PANEL_WIDTH.default }, repaired: true });
  if (!isRecord(value)) return fallback();
  let repaired = false;
  let mode: ChatPanelMode = "collapsed";
  if (typeof value.mode === "string" && MODE_SET.has(value.mode)) {
    mode = value.mode as ChatPanelMode;
  } else {
    repaired = true;
  }
  let width: number = CHAT_PANEL_WIDTH.default;
  if (typeof value.width === "number" && Number.isFinite(value.width)) {
    width = clampChatPanelWidth(value.width);
    if (width !== value.width) repaired = true;
  } else {
    repaired = true;
  }
  let lastOpenMode: ChatPanelOpenMode | undefined;
  if (value.lastOpenMode !== undefined) {
    if (mode === "collapsed" && typeof value.lastOpenMode === "string" && OPEN_MODE_SET.has(value.lastOpenMode)) {
      lastOpenMode = value.lastOpenMode as ChatPanelOpenMode;
    } else {
      repaired = true;
    }
  }
  return { chat: { mode, width, ...(lastOpenMode ? { lastOpenMode } : {}) }, repaired };
}

/**
 * Restores a stored dashboard layout of unknown origin without ever throwing. A value this version cannot read at all
 * (missing, another version, not a layout, no cards, or no card left once unknown kinds are left out) returns the
 * default layout with `usedDefault`. Otherwise the stored value is kept as close as it can be:
 * - unknown card kinds and malformed cards are left out and counted in `ignored`;
 * - duplicate card ids and cards for the same thing are removed (the first one stays);
 * - a label too long is cut, control characters are cleaned, blank labels are left out;
 * - a span out of range is rounded and clamped, and a span that is the kind's default is left out;
 * - a place that cannot be read is left out, and the card finds one by its order and its span;
 * - an unreadable chat mode or width falls back to collapsed and the default width, and a width out of range is
 *   clamped into CHAT_PANEL_WIDTH; `lastOpenMode` is kept only on a collapsed panel;
 * - a layout that lost the live-activity card gets it back at the top, with an id of its own when its usual one is
 *   taken; a hidden live-activity card stays hidden in place;
 * - over-limit cards are left out.
 */
export function restoreDashboardLayout(value: unknown): DashboardRestore {
  let repaired = false, ignored = 0;
  const fallback = (): DashboardRestore => ({ layout: createDefaultDashboardLayout(), usedDefault: true, repaired: true, ignored });
  if (!isRecord(value) || value.version !== DASHBOARD_LAYOUT_VERSION || !Array.isArray(value.cards) || value.cards.length === 0) return fallback();

  const cardIds = new Set<string>(), keys = new Set<string>();
  const cards: DashboardCard[] = [];
  for (const raw of value.cards) {
    if (cards.length >= DASHBOARD_LIMITS.cards) {
      ignored++;
      repaired = true;
      continue;
    }
    const restored = restoreCard(raw, cardIds, keys);
    if (restored.repaired) repaired = true;
    if (restored.ignored || !restored.card) {
      ignored++;
      repaired = true;
      continue;
    }
    cards.push(restored.card);
    cardIds.add(restored.card.id);
    keys.add(dashboardCardKey(restored.card));
  }

  // Nothing usable was stored: start over from the default dashboard rather than leave an empty screen.
  if (!cards.length) return fallback();

  // The dashboard stays alive: a layout without live activity gets the card back at the top.
  if (!cards.some(isDashboardAnchorCard)) {
    repaired = true;
    while (cards.length >= DASHBOARD_LIMITS.cards) {
      const dropped = cards.pop()!;
      cardIds.delete(dropped.id);
      keys.delete(dashboardCardKey(dropped));
      ignored++;
    }
    const id = derivedCardId(DASHBOARD_ANCHOR_KIND, cardIds);
    cards.unshift({ id, kind: DASHBOARD_ANCHOR_KIND });
  }

  let narrowOrder: string[] | undefined;
  if (value.narrowOrder !== undefined) {
    if (Array.isArray(value.narrowOrder)) {
      const order: string[] = [];
      for (const raw of value.narrowOrder) {
        if (typeof raw === "string" && cardIds.has(raw) && !order.includes(raw)) order.push(raw);
        else repaired = true;
      }
      for (const card of cards) if (!order.includes(card.id)) { order.push(card.id); repaired = true; }
      if (order.some((id, index) => id !== cards[index]!.id)) narrowOrder = order;
    } else {
      repaired = true;
    }
  }

  const chat = restoreChatPanel(value.chat);
  if (chat.repaired) repaired = true;
  const layout = readDashboardLayout({ version: DASHBOARD_LAYOUT_VERSION, cards, chat: chat.chat, ...(narrowOrder ? { narrowOrder } : {}) });
  return { layout, usedDefault: false, repaired, ignored };
}

/**
 * Adds a card for something. Adding a card that is already on the dashboard changes nothing and returns the layout
 * as it is. Without an id, the card key is used (with a number when that id is taken). The kind, id, label, span,
 * boardId and index are validated strictly; a full dashboard throws a TypeError.
 */
export function addDashboardCard(layout: DashboardLayout, input: DashboardCardInput): DashboardLayout {
  const current = readDashboardLayout(layout);
  if (!isRecord(input)) throw new TypeError("A dashboard card must be an object.");
  if (typeof input.kind !== "string" || !KIND_SET.has(input.kind)) throw new TypeError(`kind must be one of ${DASHBOARD_CARD_KINDS.join(", ")}.`);
  const kind = input.kind;
  let boardId: string | undefined;
  if (input.boardId !== undefined) {
    if (kind !== "onedb-board") throw new TypeError("boardId is only for a onedb-board card.");
    boardId = readText(input.boardId, "boardId", DASHBOARD_LIMITS.boardId);
  }
  const widgetId = readWidgetId(kind, input.widgetId, "card");
  const key = dashboardCardKey({ kind, ...(boardId ? { boardId } : {}), ...(widgetId ? { widgetId } : {}) });
  if (current.cards.some((card) => dashboardCardKey(card) === key)) return current;
  if (current.cards.length >= DASHBOARD_LIMITS.cards) throw new TypeError(`A dashboard layout has at most ${DASHBOARD_LIMITS.cards} cards.`);
  const usedIds = new Set(current.cards.map((card) => card.id));
  const id = input.id === undefined ? derivedCardId(key, usedIds) : readText(input.id, "id", DASHBOARD_LIMITS.id);
  if (usedIds.has(id)) throw new TypeError(`There is already a dashboard card with id "${id}".`);
  const label = readOptionalLabel(input.label, "label");
  let span: number | undefined;
  if (input.span !== undefined) {
    const read = readSpan(input.span, "span");
    if (read !== defaultSpanOf(kind)) span = read;
  }
  const hidden = readHiddenFlag(input, "card");
  if (input.index !== undefined && (typeof input.index !== "number" || !Number.isInteger(input.index) || input.index < 0)) throw new TypeError("index must be a whole number from 0.");
  const card: DashboardCard = { id, kind, ...(label ? { label } : {}), ...(span !== undefined ? { span } : {}), ...hidden, ...(boardId ? { boardId } : {}), ...(widgetId ? { widgetId } : {}) };
  const at = Math.min(input.index ?? current.cards.length, current.cards.length);
  current.cards.splice(at, 0, card);
  if (current.narrowOrder) current.narrowOrder.splice(Math.min(at, current.narrowOrder.length), 0, id);
  return readDashboardLayout(current);
}

/** Removes a card. The live-activity card is refused: hide it instead. */
export function removeDashboardCard(layout: DashboardLayout, cardId: string): DashboardLayout {
  const current = readDashboardLayout(layout);
  const index = current.cards.findIndex((card) => card.id === cardId);
  if (index === -1) return current;
  const card = current.cards[index]!;
  if (isDashboardAnchorCard(card)) throw new TypeError(`The ${dashboardCardKey(card)} card cannot be removed from the dashboard. Hide it instead.`);
  current.cards.splice(index, 1);
  if (current.narrowOrder) current.narrowOrder = current.narrowOrder.filter((id) => id !== cardId);
  return readDashboardLayout(current);
}

/**
 * A layout that has a card of every kind, because a person hides a card and never removes one: a kind that a layout does not have is
 * one that a later version brought. It goes at the end, so that nothing already arranged moves. A layout with nothing but live
 * activity (the `minimal` preset) leaves the others out on purpose, so they come hidden. A full layout stays as it is.
 */
export function completeDashboardLayout(layout: DashboardLayout): DashboardLayout {
  const current = readDashboardLayout(layout);
  const hidden = current.cards.every(isDashboardAnchorCard);
  for (const kind of DEFAULT_CARD_ORDER) {
    if (current.cards.length >= DASHBOARD_LIMITS.cards || current.cards.some((card) => card.kind === kind)) continue;
    const id = derivedCardId(kind, new Set(current.cards.map((card) => card.id)));
    current.cards.push({ id, kind, ...(hidden && { hidden }) });
    if (current.narrowOrder) current.narrowOrder.push(id);
  }
  return readDashboardLayout(current);
}

/**
 * A layout with a card for each of these widgets and for no other one. One that has none yet, such as a new one or any after a reset, comes
 * at the end. So whether a widget is there is said in one place only, and the layout says where it stands and whether it is hidden.
 */
export function withWidgetCards(layout: DashboardLayout, widgetIds: readonly string[]): DashboardLayout {
  const current = readDashboardLayout(layout);
  current.cards = current.cards.filter((card) => card.kind !== "widget" || widgetIds.includes(card.widgetId!));
  if (current.narrowOrder) current.narrowOrder = current.narrowOrder.filter((id) => current.cards.some((card) => card.id === id));
  for (const widgetId of widgetIds) {
    if (current.cards.length >= DASHBOARD_LIMITS.cards || current.cards.some((card) => card.widgetId === widgetId)) continue;
    const id = derivedCardId(dashboardCardKey({ kind: "widget", widgetId }), new Set(current.cards.map((card) => card.id)));
    current.cards.push({ id, kind: "widget", widgetId });
    if (current.narrowOrder) current.narrowOrder.push(id);
  }
  return readDashboardLayout(current);
}

/** Shows or hides a card. Hiding keeps the card in the layout, and the live-activity card may be hidden too. */
export function setDashboardCardHidden(layout: DashboardLayout, cardId: string, hidden: boolean): DashboardLayout {
  if (typeof hidden !== "boolean") throw new TypeError("hidden must be true or false.");
  const current = readDashboardLayout(layout);
  const card = current.cards.find((candidate) => candidate.id === cardId);
  if (!card) return current;
  if (hidden) card.hidden = true;
  else delete card.hidden;
  return readDashboardLayout(current);
}

/** Renames a card with a custom label. `null` or blank goes back to the kind's own name. */
export function renameDashboardCard(layout: DashboardLayout, cardId: string, label: string | null): DashboardLayout {
  const current = readDashboardLayout(layout);
  if (label !== null && typeof label !== "string") throw new TypeError("label must be text or null.");
  const card = current.cards.find((candidate) => candidate.id === cardId);
  if (!card) return current;
  const text = readOptionalLabel(label ?? undefined, "label");
  if (text) card.label = text;
  else delete card.label;
  return readDashboardLayout(current);
}

/** The cards in the order of one width: the wide order of `cards`, or the narrow order when one is kept. */
export function orderedDashboardCards(layout: DashboardLayout, width: DashboardWidth = "wide"): DashboardCard[] {
  const current = readDashboardLayout(layout);
  if (width !== "narrow" || !current.narrowOrder) return current.cards;
  const byId = new Map(current.cards.map((card) => [card.id, card]));
  return current.narrowOrder.map((id) => byId.get(id)!);
}

/** Moves a card to another position at one width; the index is clamped to the list. The other width keeps its own order. */
export function moveDashboardCard(layout: DashboardLayout, cardId: string, toIndex: number, width: DashboardWidth = "wide"): DashboardLayout {
  if (typeof toIndex !== "number" || !Number.isInteger(toIndex) || toIndex < 0) throw new TypeError("toIndex must be a whole number from 0.");
  if (!(DASHBOARD_WIDTHS as readonly string[]).includes(width)) throw new TypeError(`width must be one of ${DASHBOARD_WIDTHS.join(", ")}.`);
  const current = readDashboardLayout(layout);
  const order = orderedDashboardCards(current, width).map((card) => card.id);
  const from = order.indexOf(cardId);
  if (from === -1) return current;
  order.splice(from, 1);
  order.splice(Math.min(toIndex, order.length), 0, cardId);
  if (width === "wide") {
    const byId = new Map(current.cards.map((card) => [card.id, card]));
    current.cards = order.map((id) => byId.get(id)!);
  } else if (order.every((id, index) => id === current.cards[index]!.id)) {
    delete current.narrowOrder;
  } else {
    current.narrowOrder = order;
  }
  return readDashboardLayout(current);
}

/**
 * Keeps where the person has put the cards at one width, and how large they are. `places` are the cards on the screen in their order.
 * A hidden card stays where it is in the order, and the other width as it is.
 *
 * An app from before #945 knows no places. The order and the nearest number of columns tell it nearly the same.
 */
export function placeDashboardCards(layout: DashboardLayout, places: readonly ({ id: string } & DashboardPlace)[], width: DashboardWidth = "wide"): DashboardLayout {
  if (!(DASHBOARD_WIDTHS as readonly string[]).includes(width)) throw new TypeError(`width must be one of ${DASHBOARD_WIDTHS.join(", ")}.`);
  const current = readDashboardLayout(layout);
  const byId = new Map(current.cards.map((card) => [card.id, card])), placed = places.filter(({ id }) => byId.has(id));
  const ids = new Set(placed.map(({ id }) => id)), next = placed.map(({ id }) => id);
  const order = orderedDashboardCards(current, width).map(({ id }) => ids.has(id) ? next.shift()! : id);
  for (const { id, ...wanted } of placed) {
    const card = byId.get(id)!, share = roundShare(wanted.width), place = { ...wanted, x: Math.min(roundShare(wanted.x), roundShare(1 - share)), width: share };
    if (width === "narrow") { card.narrowPlace = place; continue; }
    card.place = place;
    card.span = Math.max(DASHBOARD_LIMITS.spanMin, Math.round(place.width * DASHBOARD_LIMITS.columns));
  }
  if (width === "wide") current.cards = order.map((id) => byId.get(id)!);
  else current.narrowOrder = order;
  return readDashboardLayout(current);
}

/** A card with its own place, or with the width of its span and no place yet. */
function arranged(card: DashboardCard, place: DashboardPlace | undefined, size: WidgetSpec["size"] | undefined): ArrangedCard {
  if (place && (!size || !place.size || place.size === size)) return { id: card.id, x: place.x, width: place.width, height: place.height };
  const bySize = size && DASHBOARD_WIDGET_SPANS[size], span = (place ? bySize : card.span ?? bySize) ?? defaultSpanOf(card.kind), width = span / DASHBOARD_LIMITS.columns;
  return { id: card.id, width, ...(place && { x: Math.min(place.x, 1 - width) }) };
}

/**
 * The cards on the screen in a row of this many CSS pixels, and which of the two widths they are arranged for. Where they would become too
 * narrow in the wide arrangement, they stand as the person has put them in a narrow one, or else below each other. That is only worked out,
 * and never kept in place of the wide one. `sizeOf` says which size the widget of a card has.
 */
export function arrangeDashboard(layout: DashboardLayout, row: number, sizeOf: (card: DashboardCard) => WidgetSpec["size"] | undefined): { width: DashboardWidth; cards: ArrangedCard[] } {
  const shown = (width: DashboardWidth) => orderedDashboardCards(layout, width).filter((card) => !card.hidden);
  const wide = shown("wide").map((card) => arranged(card, card.place, sizeOf(card)));
  if (fitRow(wide, row)) return { width: "wide", cards: wide };
  const below = inColumns(shown("narrow").map((card) => arranged(card, card.narrowPlace ?? card.place, sizeOf(card))), row);
  if (!shown("narrow").some((card) => card.narrowPlace)) return { width: "narrow", cards: below };
  const narrow = shown("narrow").map((card, index) => card.narrowPlace ? arranged(card, card.narrowPlace, sizeOf(card)) : below[index]!);
  return { width: "narrow", cards: fitRow(narrow, row) ? narrow : below };
}

/**
 * What the app draws: hidden cards are left out, the order stays, and `exists` marks a card whose board or calendar
 * is no longer there as `available: false` while keeping it in its place.
 */
export function visibleDashboardCards(layout: DashboardLayout, options: { exists?: (card: DashboardCard) => boolean } = {}): VisibleDashboardCard[] {
  const current = readDashboardLayout(layout);
  const exists = options.exists;
  return current.cards.filter((card) => !card.hidden).map((card) => ({ ...card, available: exists ? exists(card) : true }));
}

/**
 * Sets the chat panel mode. `collapsed` remembers the mode the panel was open in as `lastOpenMode`; `side` and
 * `expanded` open the panel and leave `lastOpenMode` out, because the mode itself is now the last open one.
 */
export function setChatPanelMode(layout: DashboardLayout, mode: ChatPanelMode): DashboardLayout {
  if (typeof mode !== "string" || !MODE_SET.has(mode)) throw new TypeError(`mode must be one of ${CHAT_PANEL_MODES.join(", ")}.`);
  const current = readDashboardLayout(layout);
  if (mode === "collapsed") {
    if (current.chat.mode === "collapsed") return current;
    current.chat = { mode: "collapsed", width: current.chat.width, lastOpenMode: current.chat.mode === "expanded" ? "expanded" : "side" };
  } else {
    current.chat = { mode, width: current.chat.width };
  }
  return readDashboardLayout(current);
}

/** Opens the collapsed chat panel to the mode it was last open in (`side` when it never was). Opens nothing when already open. */
export function openChatPanel(layout: DashboardLayout): DashboardLayout {
  const current = readDashboardLayout(layout);
  if (current.chat.mode !== "collapsed") return current;
  current.chat = { mode: current.chat.lastOpenMode ?? "side", width: current.chat.width };
  return readDashboardLayout(current);
}

/** Collapses the chat panel to its bottom-right launcher, keeping the mode it was open in for the next open. */
export function collapseChatPanel(layout: DashboardLayout): DashboardLayout {
  return setChatPanelMode(layout, "collapsed");
}

/** Opens the chat panel into the full chat view, the same single conversation. */
export function expandChatPanel(layout: DashboardLayout): DashboardLayout {
  return setChatPanelMode(layout, "expanded");
}

/** The launcher's click: opens a collapsed panel to where it was last open, and collapses an open one. */
export function toggleChatPanel(layout: DashboardLayout): DashboardLayout {
  const current = readDashboardLayout(layout);
  return current.chat.mode === "collapsed" ? openChatPanel(current) : collapseChatPanel(current);
}

/** Sets the side panel width in pixels, clamped to CHAT_PANEL_WIDTH (and, with a window width, to 60% of it). */
export function setChatPanelWidth(layout: DashboardLayout, width: number, windowWidth?: number): DashboardLayout {
  if (typeof width !== "number" || !Number.isFinite(width)) throw new TypeError("width must be a number of pixels.");
  if (windowWidth !== undefined && (typeof windowWidth !== "number" || !Number.isFinite(windowWidth) || windowWidth <= 0)) throw new TypeError("windowWidth must be a positive number of pixels.");
  const current = readDashboardLayout(layout);
  const clamped = clampChatPanelWidth(width, windowWidth);
  if (clamped === current.chat.width) return current;
  current.chat = { ...current.chat, width: clamped };
  return readDashboardLayout(current);
}
