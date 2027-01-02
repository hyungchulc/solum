/**
 * Built-in workspace layout presets and version-safe export/import (#518 sidebar, #519 landing dashboard), Slice 3.
 *
 * `sidebarLayout.ts` and `dashboardLayout.ts` hold a person's layouts as pure values and `layoutStore.ts` keeps them
 * in One DB. This module adds what a "Reset to a preset" action and a later export/import screen need:
 *
 * - three built-in presets per layout kind: `default` (what main has today), `minimal` (only what must stay: the
 *   protected sidebar pages Home, Connections and Security; the dashboard's live-activity card alone, full width) and
 *   `focus` (the daily workspace kept, the rest hidden in place so it can be shown again). Every preset is a valid
 *   layout of version 1 that keeps its kind's invariants: a sidebar keeps its protected pages (hidden is fine), a
 *   dashboard keeps its live-activity card (hidden is fine).
 * - `layoutSchema()`: the shape a layout of each kind takes (version, limits, allowed pages/target kinds/card kinds,
 *   defaults and the protected or anchor entries), for a UI to render the editor or a preset picker without
 *   duplicating the constants.
 * - `layoutPresetCatalog()`: the schema together with every built-in preset of both kinds, fresh on each call.
 * - `exportLayout(kind, layout)` / `serializeLayoutExport(...)`: one versioned export document
 *   `{ format: "solum-layout", formatVersion: 1, kind, layout }` holding the canonical layout.
 * - `validateLayoutImport(kind, raw)`: reads such a document (JSON text or an already parsed value) strictly. It
 *   refuses an unknown key anywhere in the document or the layout, another format or version, a document of the
 *   other kind, a document over `LAYOUT_IMPORT_MAX_BYTES` when given as text, and anything the strict readers refuse
 *   (shape, limits, duplicates), and it refuses a sidebar missing a protected page or a dashboard missing its
 *   live-activity card. What comes back is the clean, canonical layout of the requested kind.
 *
 * Nothing here stores, renders or translates anything, and nothing here needs Node at run time: the desktop app
 * imports this file too.
 */

import {
  CHAT_PANEL_MAX_WINDOW_SHARE, CHAT_PANEL_MODES, CHAT_PANEL_OPEN_MODES, CHAT_PANEL_WIDTH, createDefaultDashboardLayout,
  DASHBOARD_ANCHOR_KIND, DASHBOARD_CARD_DEFAULT_SPANS, DASHBOARD_CARD_KINDS, DASHBOARD_LAYOUT_VERSION, DASHBOARD_LIMITS,
  readDashboardLayout, type DashboardCard, type DashboardCardKind, type DashboardLayout,
} from "./dashboardLayout.js";
import { hasDashboardAnchorCard, missingProtectedSidebarPages } from "./layoutStore.js";
import {
  createDefaultSidebarLayout, readSidebarLayout, SIDEBAR_DEFAULT_SECTIONS, SIDEBAR_LAYOUT_VERSION, SIDEBAR_LIMITS,
  SIDEBAR_PAGES, SIDEBAR_PROTECTED_PAGES, SIDEBAR_SETTINGS_TABS, SIDEBAR_TARGET_KINDS, type SidebarItem,
  type SidebarLayout, type SidebarPage, type SidebarTargetKind,
} from "./sidebarLayout.js";

/** The two layouts a workspace keeps a preset for. */
export const LAYOUT_KINDS = ["sidebar", "dashboard"] as const;
export type LayoutKind = typeof LAYOUT_KINDS[number];
export const isLayoutKind = (value: string): value is LayoutKind => (LAYOUT_KINDS as readonly string[]).includes(value);

/** The built-in presets every layout kind has, in the order a picker shows them. */
export const LAYOUT_PRESET_IDS = ["default", "minimal", "focus"] as const;
export type LayoutPresetId = typeof LAYOUT_PRESET_IDS[number];
export const isLayoutPresetId = (value: string): value is LayoutPresetId => (LAYOUT_PRESET_IDS as readonly string[]).includes(value);

/** Pages that the `focus` sidebar hides in place (they stay in the layout, so "show" or a reset brings them back). */
const FOCUS_HIDDEN_PAGES: readonly SidebarPage[] = ["rules", "usage"];

/** Cards that the `focus` dashboard hides in place (they stay in the layout, so "show" or a reset brings them back). */
const FOCUS_HIDDEN_CARDS: readonly DashboardCardKind[] = ["onedb-board", "notifications", "connections", "usage"];
/** Cards that the `focus` dashboard shows: what is running now, today's schedule and quick notes. */
const FOCUS_VISIBLE_CARDS: readonly DashboardCardKind[] = ["live-activity", "today-calendar", "notes"];
/** The live-activity card spans the full row in the `minimal` dashboard, the only card there. */
const MINIMAL_ANCHOR_SPAN = 4;

/** The format marker and version of one exported layout document. */
export const LAYOUT_EXPORT_FORMAT = "solum-layout";
export const LAYOUT_EXPORT_VERSION = 1;

/** The largest export document `validateLayoutImport` accepts as text, in UTF-8 bytes. */
export const LAYOUT_IMPORT_MAX_BYTES = 1024 * 1024;

/** One built-in preset: its id, its kind, whether it is the kind's default, and a fresh layout each call. */
export interface LayoutPresetInfo<L> {
  id: LayoutPresetId;
  kind: LayoutKind;
  /** True for the kind's `default` preset: what a reset without a preset applies. */
  isDefault: boolean;
  layout: L;
}

/** The schema of both layout kinds: the constants a client needs to edit or import a layout without copying them. */
export function layoutSchema() {
  return {
    sidebar: {
      kind: "sidebar" as const,
      version: SIDEBAR_LAYOUT_VERSION,
      limits: { ...SIDEBAR_LIMITS },
      sections: [...SIDEBAR_DEFAULT_SECTIONS],
      pages: [...SIDEBAR_PAGES],
      settingsTabs: [...SIDEBAR_SETTINGS_TABS],
      targetKinds: [...SIDEBAR_TARGET_KINDS],
      protectedPages: [...SIDEBAR_PROTECTED_PAGES],
    },
    dashboard: {
      kind: "dashboard" as const,
      version: DASHBOARD_LAYOUT_VERSION,
      limits: { ...DASHBOARD_LIMITS },
      cardKinds: [...DASHBOARD_CARD_KINDS],
      cardDefaultSpans: { ...DASHBOARD_CARD_DEFAULT_SPANS },
      anchorCard: DASHBOARD_ANCHOR_KIND,
      chatPanel: {
        modes: [...CHAT_PANEL_MODES],
        openModes: [...CHAT_PANEL_OPEN_MODES],
        width: { ...CHAT_PANEL_WIDTH },
        maxWindowShare: CHAT_PANEL_MAX_WINDOW_SHARE,
      },
    },
    export: { format: LAYOUT_EXPORT_FORMAT, formatVersion: LAYOUT_EXPORT_VERSION, maxBytes: LAYOUT_IMPORT_MAX_BYTES },
  };
}

/** The layout of both kinds as a client can read it: everything `layoutSchema` names, freshly built. */
export type LayoutSchema = ReturnType<typeof layoutSchema>;

/** One exported layout: a versioned document around the canonical layout of one kind. */
export interface LayoutExportDocument<L> {
  format: typeof LAYOUT_EXPORT_FORMAT;
  formatVersion: typeof LAYOUT_EXPORT_VERSION;
  kind: LayoutKind;
  layout: L;
}

/** Everything `GET /api/layouts/presets` answers: the schema and every built-in preset of both kinds. */
export interface LayoutPresetCatalog {
  schema: LayoutSchema;
  presets: {
    sidebar: LayoutPresetInfo<SidebarLayout>[];
    dashboard: LayoutPresetInfo<DashboardLayout>[];
  };
}

/** A sidebar holding the listed pages at their default places; a hidden page stays in the layout, any other page is left out. */
function sidebarFromPages(visible: readonly SidebarPage[], hidden: readonly SidebarPage[] = []): SidebarLayout {
  const show = new Set(visible), hide = new Set(hidden);
  const sections = createDefaultSidebarLayout().sections.map((section) => ({
    ...section,
    items: section.items.flatMap((item): SidebarItem[] => {
      if (item.target.kind !== "page") return [];
      const page = item.target.page;
      if (show.has(page)) return [item];
      if (hide.has(page)) return [{ ...item, hidden: true }];
      return [];
    }),
  }));
  return readSidebarLayout({ version: SIDEBAR_LAYOUT_VERSION, sections });
}

/** A dashboard holding the listed cards at their default places; a hidden card stays in the layout, any other card is left out. */
function dashboardFromKinds(
  visible: readonly DashboardCardKind[],
  hidden: readonly DashboardCardKind[] = [],
  spans: Partial<Record<DashboardCardKind, number>> = {},
): DashboardLayout {
  const show = new Set(visible), hide = new Set(hidden);
  const base = createDefaultDashboardLayout();
  const cards = base.cards.flatMap((card): DashboardCard[] => {
    const span = spans[card.kind];
    const sized = span === undefined ? card : { ...card, span };
    if (show.has(card.kind)) return [sized];
    if (hide.has(card.kind)) return [{ ...sized, hidden: true }];
    return [];
  });
  return readDashboardLayout({ version: DASHBOARD_LAYOUT_VERSION, cards, chat: base.chat });
}

/**
 * The layout of a built-in sidebar preset, fresh on each call. Every preset is a valid version 1 layout and keeps
 * the protected pages Home, Connections and Security:
 * - `default`: the ten built-in pages in their two built-in sections, as main has them today;
 * - `minimal`: only the protected pages Home, Connections and Security;
 * - `focus`: the workspace pages and the essential Automation pages (Scheduler, Connections, Security) shown, with
 *   Rules and Usage hidden in place so they can be shown again or reset away.
 */
export function createSidebarPreset(id: LayoutPresetId): SidebarLayout {
  switch (id) {
    case "default": return createDefaultSidebarLayout();
    case "minimal": return sidebarFromPages(SIDEBAR_PROTECTED_PAGES);
    case "focus": return sidebarFromPages(SIDEBAR_PAGES.filter((page) => !FOCUS_HIDDEN_PAGES.includes(page)), FOCUS_HIDDEN_PAGES);
    default: throw new TypeError(`The sidebar preset must be one of: ${LAYOUT_PRESET_IDS.join(", ")}.`);
  }
}

/**
 * The layout of a built-in dashboard preset, fresh on each call. Every preset is a valid version 1 layout and keeps
 * the live-activity card, with the bottom-right chat launcher collapsed at its default width:
 * - `default`: the seven cards in the default order (live activity first);
 * - `minimal`: the live-activity card alone, spanning the full four-column row;
 * - `focus`: what is running now, today's calendar and notes shown, with the One DB board, notices, connections and
 *   usage hidden in place so they can be shown again or reset away.
 */
export function createDashboardPreset(id: LayoutPresetId): DashboardLayout {
  switch (id) {
    case "default": return createDefaultDashboardLayout();
    case "minimal": return dashboardFromKinds([DASHBOARD_ANCHOR_KIND], [], { [DASHBOARD_ANCHOR_KIND]: MINIMAL_ANCHOR_SPAN });
    case "focus": return dashboardFromKinds(FOCUS_VISIBLE_CARDS, FOCUS_HIDDEN_CARDS);
    default: throw new TypeError(`The dashboard preset must be one of: ${LAYOUT_PRESET_IDS.join(", ")}.`);
  }
}

/** One built-in preset with its metadata and a fresh layout. An unknown id is refused with a TypeError. */
export function layoutPresetInfo(kind: "sidebar", id: LayoutPresetId): LayoutPresetInfo<SidebarLayout>;
export function layoutPresetInfo(kind: "dashboard", id: LayoutPresetId): LayoutPresetInfo<DashboardLayout>;
export function layoutPresetInfo(kind: LayoutKind, id: LayoutPresetId): LayoutPresetInfo<SidebarLayout | DashboardLayout>;
export function layoutPresetInfo(kind: LayoutKind, id: LayoutPresetId): LayoutPresetInfo<SidebarLayout | DashboardLayout> {
  if (!isLayoutPresetId(id)) throw new TypeError(`The layout preset must be one of: ${LAYOUT_PRESET_IDS.join(", ")}.`);
  const isDefault = id === "default";
  if (kind === "sidebar") return { id, kind, isDefault, layout: createSidebarPreset(id) };
  if (kind === "dashboard") return { id, kind, isDefault, layout: createDashboardPreset(id) };
  throw new TypeError(`The layout kind must be one of: ${LAYOUT_KINDS.join(", ")}.`);
}

/** The schema and every built-in preset of both kinds, fresh on each call. Read-only: nothing is stored or changed. */
export function layoutPresetCatalog(): LayoutPresetCatalog {
  return {
    schema: layoutSchema(),
    presets: {
      sidebar: LAYOUT_PRESET_IDS.map((id) => layoutPresetInfo("sidebar", id)),
      dashboard: LAYOUT_PRESET_IDS.map((id) => layoutPresetInfo("dashboard", id)),
    },
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A text's size in UTF-8 bytes, the same as `TextEncoder` / `Buffer.byteLength`, without a Node or browser global. */
function bytesOf(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

/** A key shown in an error message: at most 40 characters, control characters replaced. */
const shownKey = (key: string): string => {
  const clean = key.replace(/[\u0000-\u001f\u007f]/g, "?");
  return clean.length > 40 ? `${clean.slice(0, 40)}…` : clean;
};

function assertKeys(value: object, allowed: readonly string[], field: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new TypeError(`${field} has an unknown key "${shownKey(key)}".`);
  }
}

const EXPORT_DOCUMENT_KEYS = ["format", "formatVersion", "kind", "layout"] as const;
const SIDEBAR_LAYOUT_KEYS = ["version", "sections"] as const;
const SIDEBAR_SECTION_KEYS = ["id", "name", "collapsed", "items"] as const;
const SIDEBAR_ITEM_KEYS = ["id", "target", "label", "hidden", "pinned"] as const;
const SIDEBAR_TARGET_KEYS: Readonly<Record<SidebarTargetKind, readonly string[]>> = {
  page: ["kind", "page"],
  settings: ["kind", "tab"],
  view: ["kind", "viewId"],
  record: ["kind", "recordId"],
  memory: ["kind", "path"],
  job: ["kind", "jobId"],
  command: ["kind", "commandId"],
  link: ["kind", "url"],
};
const DASHBOARD_LAYOUT_KEYS = ["version", "cards", "chat", "narrowOrder"] as const;
const DASHBOARD_CARD_KEYS = ["id", "kind", "label", "span", "hidden", "boardId", "widgetId", "place", "narrowPlace"] as const;
const DASHBOARD_PLACE_KEYS = ["x", "width", "height", "size"] as const;
const DASHBOARD_CHAT_KEYS = ["mode", "width", "lastOpenMode"] as const;

function assertSidebarKeys(layout: unknown): void {
  if (!isRecord(layout)) return;
  assertKeys(layout, SIDEBAR_LAYOUT_KEYS, "sidebar layout");
  if (!Array.isArray(layout.sections)) return;
  layout.sections.forEach((section, index) => {
    const field = `sidebar layout sections[${index}]`;
    if (!isRecord(section)) return;
    assertKeys(section, SIDEBAR_SECTION_KEYS, field);
    if (!Array.isArray(section.items)) return;
    section.items.forEach((item, itemIndex) => {
      const itemField = `${field}.items[${itemIndex}]`;
      if (!isRecord(item)) return;
      assertKeys(item, SIDEBAR_ITEM_KEYS, itemField);
      if (!isRecord(item.target)) return;
      const kind = item.target.kind;
      const allowed = typeof kind === "string" && Object.hasOwn(SIDEBAR_TARGET_KEYS, kind) ? SIDEBAR_TARGET_KEYS[kind as SidebarTargetKind] : ["kind"];
      assertKeys(item.target, allowed, `${itemField}.target`);
    });
  });
}

function assertDashboardKeys(layout: unknown): void {
  if (!isRecord(layout)) return;
  assertKeys(layout, DASHBOARD_LAYOUT_KEYS, "dashboard layout");
  if (Array.isArray(layout.cards)) {
    layout.cards.forEach((card, index) => {
      if (!isRecord(card)) return;
      assertKeys(card, DASHBOARD_CARD_KEYS, `dashboard layout cards[${index}]`);
      for (const width of ["place", "narrowPlace"]) if (isRecord(card[width])) assertKeys(card[width], DASHBOARD_PLACE_KEYS, `dashboard layout cards[${index}].${width}`);
    });
  }
  if (isRecord(layout.chat)) assertKeys(layout.chat, DASHBOARD_CHAT_KEYS, "dashboard layout chat");
  if (Array.isArray(layout.narrowOrder)) {
    for (const id of layout.narrowOrder) if (typeof id !== "string") throw new TypeError("dashboard layout narrowOrder must be a list of card ids.");
  }
}

/** The layout inside an export document, after the document itself is checked (text size, format, version, kind). */
function readExportDocument(kind: LayoutKind, raw: unknown): unknown {
  let value: unknown = raw;
  if (typeof raw === "string") {
    if (bytesOf(raw) > LAYOUT_IMPORT_MAX_BYTES) throw new TypeError(`A layout export must be at most ${LAYOUT_IMPORT_MAX_BYTES} bytes.`);
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      throw new TypeError("A layout export must be valid JSON.");
    }
  }
  if (!isRecord(value)) throw new TypeError("A layout export must be an object.");
  assertKeys(value, EXPORT_DOCUMENT_KEYS, "layout export");
  if (value.format !== LAYOUT_EXPORT_FORMAT) throw new TypeError(`A layout export must have format "${LAYOUT_EXPORT_FORMAT}".`);
  if (value.formatVersion !== LAYOUT_EXPORT_VERSION) throw new TypeError(`A layout export must have formatVersion ${LAYOUT_EXPORT_VERSION}.`);
  if (value.kind !== kind) throw new TypeError(`A layout export of kind "${kind}" is needed.`);
  return value.layout;
}

/** The clean sidebar an export document of kind `sidebar` holds. Unknown keys, another version and missing protected pages are refused. */
function readSidebarImport(raw: unknown): SidebarLayout {
  const layout = readExportDocument("sidebar", raw);
  assertSidebarKeys(layout);
  const clean = readSidebarLayout(layout);
  const missing = missingProtectedSidebarPages(clean);
  if (missing.length) throw new TypeError(`A sidebar layout must keep the protected pages: ${missing.join(", ")}. Hide them instead of removing them.`);
  return clean;
}

/** The clean dashboard an export document of kind `dashboard` holds. Unknown keys, another version and a missing live-activity card are refused. */
function readDashboardImport(raw: unknown): DashboardLayout {
  const layout = readExportDocument("dashboard", raw);
  assertDashboardKeys(layout);
  const clean = readDashboardLayout(layout);
  if (!hasDashboardAnchorCard(clean)) throw new TypeError(`A dashboard layout must keep the ${DASHBOARD_ANCHOR_KIND} card. Hide it instead of removing it.`);
  return clean;
}

/** One exported layout document of a built-in sidebar: canonical, validated, keeping its protected pages. */
export function exportLayout(kind: "sidebar", layout: SidebarLayout): LayoutExportDocument<SidebarLayout>;
/** One exported layout document of a built-in dashboard: canonical, validated, keeping its live-activity card. */
export function exportLayout(kind: "dashboard", layout: DashboardLayout): LayoutExportDocument<DashboardLayout>;
export function exportLayout(kind: LayoutKind, layout: SidebarLayout | DashboardLayout): LayoutExportDocument<SidebarLayout | DashboardLayout>;
export function exportLayout(kind: LayoutKind, layout: unknown): LayoutExportDocument<SidebarLayout | DashboardLayout> {
  if (kind === "sidebar") {
    const clean = readSidebarLayout(layout);
    const missing = missingProtectedSidebarPages(clean);
    if (missing.length) throw new TypeError(`A sidebar layout must keep the protected pages: ${missing.join(", ")}. Hide them instead of removing them.`);
    return { format: LAYOUT_EXPORT_FORMAT, formatVersion: LAYOUT_EXPORT_VERSION, kind: "sidebar", layout: clean };
  }
  if (kind === "dashboard") {
    const clean = readDashboardLayout(layout);
    if (!hasDashboardAnchorCard(clean)) throw new TypeError(`A dashboard layout must keep the ${DASHBOARD_ANCHOR_KIND} card. Hide it instead of removing it.`);
    return { format: LAYOUT_EXPORT_FORMAT, formatVersion: LAYOUT_EXPORT_VERSION, kind: "dashboard", layout: clean };
  }
  throw new TypeError(`The layout kind must be one of: ${LAYOUT_KINDS.join(", ")}.`);
}

/** The export document of one layout as one line of canonical JSON, ready to write to a file. */
export function serializeLayoutExport(kind: "sidebar", layout: SidebarLayout): string;
export function serializeLayoutExport(kind: "dashboard", layout: DashboardLayout): string;
export function serializeLayoutExport(kind: LayoutKind, layout: SidebarLayout | DashboardLayout): string;
export function serializeLayoutExport(kind: LayoutKind, layout: unknown): string {
  return JSON.stringify(exportLayout(kind as LayoutKind, layout as SidebarLayout | DashboardLayout));
}

/**
 * Reads one exported layout document of the requested kind — JSON text or an already parsed value — and returns the
 * clean, canonical layout. It refuses, with a TypeError and without changing anything:
 * - text over `LAYOUT_IMPORT_MAX_BYTES`, invalid JSON, or anything that is not an object;
 * - an unknown key in the document, the layout, a section or item or target, a card or the chat panel;
 * - another format marker or format version, or a document of the other kind;
 * - anything `readSidebarLayout` / `readDashboardLayout` refuses (shape, a layout version this build does not know,
 *   over the limits, duplicate ids or targets/cards, a chat panel out of range);
 * - a sidebar that lost a protected page (Home, Connections, Security) or a dashboard that lost its live-activity
 *   card. Hiding either is fine: a hidden item or card stays in the layout.
 */
export function validateLayoutImport(kind: "sidebar", raw: unknown): SidebarLayout;
export function validateLayoutImport(kind: "dashboard", raw: unknown): DashboardLayout;
export function validateLayoutImport(kind: LayoutKind, raw: unknown): SidebarLayout | DashboardLayout;
export function validateLayoutImport(kind: LayoutKind, raw: unknown): SidebarLayout | DashboardLayout {
  if (kind === "sidebar") return readSidebarImport(raw);
  if (kind === "dashboard") return readDashboardImport(raw);
  throw new TypeError(`The layout kind must be one of: ${LAYOUT_KINDS.join(", ")}.`);
}
