/**
 * Customizable sidebar layout (#518), first pure core slice.
 *
 * The sidebar on main is a fixed list of ten pages in two groups. This module holds a person's own sidebar as one
 * small, versioned value: sections (the built-in Workspace and Automation groups and any section of their own) and the
 * items inside them. An item points at a built-in page, a Settings tab, a One DB saved view or record, a Memory page,
 * a Scheduler job, a command-palette entry or a web link, and carries an optional custom label, whether it is hidden
 * from the sidebar, and whether it is pinned to the top of its section.
 *
 * Nothing here stores, renders or translates anything. It validates the layout strictly, reads and writes it as
 * canonical JSON, restores a stored value safely (unknown items are left out, duplicates are removed, the pages that
 * the connection and privacy recovery paths need are put back if missing, and a reset returns the default), and edits
 * the layout with pure functions that never change the value they are given. The desktop app imports this file too, so
 * nothing here may need Node at run time.
 */

import type { SettingsSection } from "../types.js";

export const SIDEBAR_LAYOUT_VERSION = 1;

/** Most of anything a layout can hold. Bounds what is stored and what an edit may add. */
export const SIDEBAR_LIMITS = {
  /** Sections, built-in and custom together. */
  sections: 24,
  /** Items in one section. */
  itemsPerSection: 100,
  /** Items in the whole layout. */
  items: 200,
  /** Section and item ids, in code points. */
  id: 240,
  /** The id of a target (saved view, record, job, command), in code points. */
  targetId: 200,
  /** A Memory page path, in code points. */
  path: 512,
  /** A web link, in code points. */
  url: 2048,
  /** A custom label or section name, in code points. */
  label: 60,
} as const;

/** The ten pages the sidebar on main lists, in their default order. Settings stays in the footer and is not a page. */
export const SIDEBAR_PAGES = ["home", "search", "onedb", "memory", "meetings", "scheduler", "rules", "connections", "usage", "security"] as const;
export type SidebarPage = typeof SIDEBAR_PAGES[number];

/** Settings tabs that an item may open directly (the same tabs as `SettingsSection`). */
export const SIDEBAR_SETTINGS_TABS = ["general", "appearance", "models", "memory", "connections", "scheduler", "privacy", "usage", "advanced"] as const satisfies readonly SettingsSection[];
export type SidebarSettingsTab = typeof SIDEBAR_SETTINGS_TABS[number];

/** The two built-in sections, in their default order. Their names come from the app's text catalogs. */
export const SIDEBAR_DEFAULT_SECTIONS = ["workspace", "automation"] as const;
export type SidebarBuiltinSection = typeof SIDEBAR_DEFAULT_SECTIONS[number];

export const isBuiltinSidebarSection = (id: string): id is SidebarBuiltinSection => (SIDEBAR_DEFAULT_SECTIONS as readonly string[]).includes(id);

/**
 * The pages that must never be lost from the layout: Home, Connections (models, channels and services) and Security
 * (privacy recovery). A person may hide them, but hiding keeps them in the layout, removing them is refused, and a
 * restore puts a missing one back. Settings is reached from the fixed footer button and its shortcut, outside the
 * layout, so it is always reachable as well.
 */
export const SIDEBAR_PROTECTED_PAGES = ["home", "connections", "security"] as const satisfies readonly SidebarPage[];

/** What each built-in section lists by default. */
const DEFAULT_PAGES: Record<SidebarBuiltinSection, readonly SidebarPage[]> = {
  workspace: ["home", "search", "onedb", "memory", "meetings"],
  automation: ["scheduler", "rules", "connections", "usage", "security"],
};

/** What a sidebar item opens. `link` is opened only when clicked, through the app's link handling. */
export type SidebarTarget =
  | { kind: "page"; page: SidebarPage }
  | { kind: "settings"; tab: SidebarSettingsTab }
  | { kind: "view"; viewId: string }
  | { kind: "record"; recordId: string }
  | { kind: "memory"; path: string }
  | { kind: "job"; jobId: string }
  | { kind: "command"; commandId: string }
  | { kind: "link"; url: string };

export type SidebarTargetKind = SidebarTarget["kind"];
export const SIDEBAR_TARGET_KINDS = ["page", "settings", "view", "record", "memory", "job", "command", "link"] as const satisfies readonly SidebarTargetKind[];

/** One entry in a section. `id` stays the same when the item is moved or renamed. */
export interface SidebarItem {
  id: string;
  target: SidebarTarget;
  /** Shown instead of the target's own name. Omitted when the item uses the target's name. */
  label?: string;
  /** Left out of the sidebar, but still in the layout so it can be shown again or restored by a reset. */
  hidden?: boolean;
  /** Sorted to the top of its section and stays shown when the section is collapsed. */
  pinned?: boolean;
}

export interface SidebarSection {
  id: string;
  /** A renamed built-in section, or the name of a custom section (which must have one). */
  name?: string;
  /** Folded in the sidebar: only its pinned items stay shown. */
  collapsed?: boolean;
  items: SidebarItem[];
}

export interface SidebarLayout {
  version: typeof SIDEBAR_LAYOUT_VERSION;
  sections: SidebarSection[];
}

/** What a restore did to a stored value. */
export interface SidebarRestore {
  /** The clean layout to use. Always a valid layout of this version. */
  layout: SidebarLayout;
  /** True when the stored value was not readable at all (wrong version or shape), so the default layout was returned. */
  usedDefault: boolean;
  /** True when anything differed from what was stored: ignored, clipped, de-duplicated, canonicalized or put back. */
  repaired: boolean;
  /** How many stored sections or items were left out (unknown shape or kind, over a limit, or a duplicate). */
  ignored: number;
}

export interface SidebarItemInput {
  target: SidebarTarget;
  /** Stable id. When missing, the target key is used, with a number added when that is taken. */
  id?: string;
  label?: string;
  hidden?: boolean;
  pinned?: boolean;
  /** The section to add it to. `"workspace"` when missing. */
  sectionId?: string;
}

export interface SidebarSectionInput {
  id: string;
  name: string;
  collapsed?: boolean;
}

/** One item as the app shows it: hidden items and folded sections applied, pinned first, availability marked. */
export interface VisibleSidebarItem extends SidebarItem {
  /** False when the target no longer exists (for example a deleted saved view). The item stays in the sidebar marked unavailable. */
  available: boolean;
}

export interface VisibleSidebarSection {
  id: string;
  name?: string;
  collapsed: boolean;
  items: VisibleSidebarItem[];
}

export const SIDEBAR_PROTECTED_TARGETS: readonly string[] = SIDEBAR_PROTECTED_PAGES.map((page) => `page:${page}`);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const chars = (text: string): number => [...text].length;
const CONTROL = /[\u0000-\u001f\u007f]/;
const CONTROL_ALL = /[\u0000-\u001f\u007f]/g;
const PAGE_SET: ReadonlySet<string> = new Set(SIDEBAR_PAGES);
const TAB_SET: ReadonlySet<string> = new Set(SIDEBAR_SETTINGS_TABS);
const PROTECTED_SET: ReadonlySet<string> = new Set(SIDEBAR_PROTECTED_PAGES);

/** At most `limit` code points. A longer text ends with an ellipsis, and no character is cut in half. */
function cut(text: string, limit: number): string {
  const points = [...text];
  return points.length <= limit ? text : `${points.slice(0, limit - 1).join("")}…`;
}

function defaultSectionOfPage(page: SidebarPage): SidebarBuiltinSection {
  return DEFAULT_PAGES.workspace.includes(page) ? "workspace" : "automation";
}

/** The stable key of a target: two items with the same key point at the same thing and are never both kept. */
export function sidebarTargetKey(target: SidebarTarget): string {
  switch (target.kind) {
    case "page": return `page:${target.page}`;
    case "settings": return `settings:${target.tab}`;
    case "view": return `view:${target.viewId}`;
    case "record": return `record:${target.recordId}`;
    case "memory": return `memory:${target.path}`;
    case "job": return `job:${target.jobId}`;
    case "command": return `command:${target.commandId}`;
    case "link": return `link:${target.url}`;
  }
}

/** Whether hiding or removing this target must never lose it from the layout. */
export const isProtectedSidebarTarget = (target: SidebarTarget): boolean => target.kind === "page" && PROTECTED_SET.has(target.page);

/** Non-empty text without control characters, trimmed, at most `limit` code points. */
function readText(value: unknown, field: string, limit: number): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  const text = value.trim();
  if (!text) throw new TypeError(`${field} must not be blank.`);
  if (CONTROL.test(text)) throw new TypeError(`${field} must not have control characters.`);
  if (chars(text) > limit) throw new TypeError(`${field} must be at most ${limit} characters.`);
  return text;
}

/** A custom label or section name. Blank means "no label"; too long or with control characters is refused. */
function readOptionalLabel(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  if (CONTROL.test(value)) throw new TypeError(`${field} must not have control characters.`);
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  if (chars(text) > SIDEBAR_LIMITS.label) throw new TypeError(`${field} must be at most ${SIDEBAR_LIMITS.label} characters.`);
  return text;
}

/**
 * A web link, normalized so the same address always has the same form. Only http and https are accepted: a stored or
 * pasted `javascript:`, `file:` or `data:` link is refused, and so is an address with a user name or password in it.
 */
function readLink(value: unknown, field: string): string {
  const text = readText(value, field, SIDEBAR_LIMITS.url);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new TypeError(`${field} must be a web address.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new TypeError(`${field} must be an http or https address.`);
  if (url.username || url.password) throw new TypeError(`${field} must not include a user name or password.`);
  if (chars(url.href) > SIDEBAR_LIMITS.url) throw new TypeError(`${field} must be at most ${SIDEBAR_LIMITS.url} characters.`);
  return url.href;
}

/** Reads a target of unknown origin. Anything outside the shape is refused and unknown fields are left out. */
export function readSidebarTarget(value: unknown, field = "target"): SidebarTarget {
  if (!isRecord(value)) throw new TypeError(`${field} must be an object.`);
  switch (value.kind) {
    case "page":
      if (typeof value.page !== "string" || !PAGE_SET.has(value.page)) throw new TypeError(`${field}.page must be one of ${SIDEBAR_PAGES.join(", ")}.`);
      return { kind: "page", page: value.page as SidebarPage };
    case "settings":
      if (typeof value.tab !== "string" || !TAB_SET.has(value.tab)) throw new TypeError(`${field}.tab must be one of ${SIDEBAR_SETTINGS_TABS.join(", ")}.`);
      return { kind: "settings", tab: value.tab as SidebarSettingsTab };
    case "view": return { kind: "view", viewId: readText(value.viewId, `${field}.viewId`, SIDEBAR_LIMITS.targetId) };
    case "record": return { kind: "record", recordId: readText(value.recordId, `${field}.recordId`, SIDEBAR_LIMITS.targetId) };
    case "memory": {
      const path = readText(value.path, `${field}.path`, SIDEBAR_LIMITS.path);
      if (path.split(/[\\/]/).includes("..")) throw new TypeError(`${field}.path must not contain "..".`);
      return { kind: "memory", path };
    }
    case "job": return { kind: "job", jobId: readText(value.jobId, `${field}.jobId`, SIDEBAR_LIMITS.targetId) };
    case "command": return { kind: "command", commandId: readText(value.commandId, `${field}.commandId`, SIDEBAR_LIMITS.targetId) };
    case "link": return { kind: "link", url: readLink(value.url, `${field}.url`) };
    default: throw new TypeError(`${field}.kind must be one of ${SIDEBAR_TARGET_KINDS.join(", ")}.`);
  }
}

function readFlags(value: unknown, field: string): Pick<SidebarItem, "hidden" | "pinned"> {
  const flags: Pick<SidebarItem, "hidden" | "pinned"> = {};
  for (const key of ["hidden", "pinned"] as const) {
    const flag = (value as Record<string, unknown>)[key];
    if (flag === undefined) continue;
    if (typeof flag !== "boolean") throw new TypeError(`${field}.${key} must be true or false.`);
    if (flag) flags[key] = true;
  }
  return flags;
}

function readSidebarItem(value: unknown, field: string): SidebarItem {
  if (!isRecord(value)) throw new TypeError(`${field} must be an object.`);
  const id = readText(value.id, `${field}.id`, SIDEBAR_LIMITS.id);
  const target = readSidebarTarget(value.target, `${field}.target`);
  const label = readOptionalLabel(value.label, `${field}.label`);
  return { id, target, ...(label ? { label } : {}), ...readFlags(value, field) };
}

function readSidebarSection(value: unknown, field: string): SidebarSection {
  if (!isRecord(value)) throw new TypeError(`${field} must be an object.`);
  const id = readText(value.id, `${field}.id`, SIDEBAR_LIMITS.id);
  const name = readOptionalLabel(value.name, `${field}.name`);
  if (!isBuiltinSidebarSection(id) && !name) throw new TypeError(`${field}.name is required for a custom section.`);
  if (value.collapsed !== undefined && typeof value.collapsed !== "boolean") throw new TypeError(`${field}.collapsed must be true or false.`);
  if (!Array.isArray(value.items)) throw new TypeError(`${field}.items must be a list.`);
  if (value.items.length > SIDEBAR_LIMITS.itemsPerSection) throw new TypeError(`${field}.items must have at most ${SIDEBAR_LIMITS.itemsPerSection} items.`);
  const items = value.items.map((item, index) => readSidebarItem(item, `${field}.items[${index}]`));
  return { id, ...(name ? { name } : {}), ...(value.collapsed ? { collapsed: true } : {}), items };
}

/**
 * The default sidebar: the ten pages in their two built-in sections, as main has them today. Each call returns a fresh
 * value, and this is also what a "Reset sidebar" action stores.
 */
export function createDefaultSidebarLayout(): SidebarLayout {
  return {
    version: SIDEBAR_LAYOUT_VERSION,
    sections: SIDEBAR_DEFAULT_SECTIONS.map((id) => ({
      id,
      items: DEFAULT_PAGES[id].map((page): SidebarItem => ({ id: `page:${page}`, target: { kind: "page", page } })),
    })),
  };
}

/**
 * Strict reader for a layout of unknown origin. The value must have version 1, a section list within the limits, unique
 * section and item ids, and no two items for the same target. A version this code does not know is refused too. Only
 * the known fields are returned.
 */
export function readSidebarLayout(value: unknown): SidebarLayout {
  if (!isRecord(value)) throw new TypeError("A sidebar layout must be an object.");
  if (value.version !== SIDEBAR_LAYOUT_VERSION) throw new TypeError(`A sidebar layout must have version ${SIDEBAR_LAYOUT_VERSION}.`);
  if (!Array.isArray(value.sections)) throw new TypeError("sections must be a list.");
  if (value.sections.length < 1) throw new TypeError("A sidebar layout needs at least one section.");
  if (value.sections.length > SIDEBAR_LIMITS.sections) throw new TypeError(`A sidebar layout has at most ${SIDEBAR_LIMITS.sections} sections.`);
  const sectionIds = new Set<string>(), itemIds = new Set<string>(), targets = new Set<string>();
  let total = 0;
  const sections = value.sections.map((raw, index) => {
    const section = readSidebarSection(raw, `sections[${index}]`);
    if (sectionIds.has(section.id)) throw new TypeError(`There is more than one sidebar section with id "${section.id}".`);
    sectionIds.add(section.id);
    total += section.items.length;
    if (total > SIDEBAR_LIMITS.items) throw new TypeError(`A sidebar layout has at most ${SIDEBAR_LIMITS.items} items.`);
    for (const item of section.items) {
      if (itemIds.has(item.id)) throw new TypeError(`There is more than one sidebar item with id "${item.id}".`);
      itemIds.add(item.id);
      const key = sidebarTargetKey(item.target);
      if (targets.has(key)) throw new TypeError(`The sidebar already has an item for ${key}.`);
      targets.add(key);
    }
    return section;
  });
  return { version: SIDEBAR_LAYOUT_VERSION, sections };
}

/** The layout as one line of JSON with the fields in a fixed order, so the same layout always writes the same. */
export function serializeSidebarLayout(layout: SidebarLayout): string {
  return JSON.stringify(readSidebarLayout(layout));
}

/** Reads canonical JSON written by `serializeSidebarLayout` (or any JSON of a layout) strictly. */
export function parseSidebarLayout(text: string): SidebarLayout {
  if (typeof text !== "string") throw new TypeError("A sidebar layout must be JSON text.");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new TypeError("A sidebar layout must be valid JSON.");
  }
  return readSidebarLayout(value);
}

/** A stored id, or nothing when it is not valid. `changed` says the stored text is not already the clean form. */
function restoreId(value: unknown, limit: number): { id?: string; changed: boolean } {
  if (typeof value !== "string") return { changed: value !== undefined };
  const text = value.trim();
  if (!text || CONTROL.test(text) || chars(text) > limit) return { changed: true };
  return { id: text, changed: text !== value };
}

/** A stored label or section name made safe: control characters become spaces, spaces collapse, long text is cut. */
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

/** An id for an item added without one: the target key while it fits and is free, otherwise `<kind>-<n>`. */
function derivedItemId(key: string, used: ReadonlySet<string>): string {
  if (chars(key) <= SIDEBAR_LIMITS.id && !used.has(key)) return key;
  const prefix = key.slice(0, Math.max(0, key.indexOf(":")));
  for (let n = 1; ; n++) {
    const id = `${prefix || "item"}-${n}`;
    if (chars(id) <= SIDEBAR_LIMITS.id && !used.has(id)) return id;
  }
}

interface RestoredItem {
  item?: SidebarItem;
  ignored: boolean;
  repaired: boolean;
}

function restoreItem(raw: unknown, itemIds: ReadonlySet<string>, targets: ReadonlySet<string>): RestoredItem {
  if (!isRecord(raw)) return { ignored: true, repaired: true };
  let target: SidebarTarget;
  try {
    target = readSidebarTarget(raw.target);
  } catch {
    return { ignored: true, repaired: true };
  }
  const key = sidebarTargetKey(target);
  if (targets.has(key)) return { ignored: true, repaired: true };
  const id = restoreId(raw.id, SIDEBAR_LIMITS.id);
  const itemId = id.id ?? derivedItemId(key, itemIds);
  if (itemIds.has(itemId)) return { ignored: true, repaired: true };
  let repaired = id.changed;
  const label = restoreLabel(raw.label, SIDEBAR_LIMITS.label);
  const hidden = restoreFlag(raw.hidden), pinned = restoreFlag(raw.pinned);
  repaired = repaired || label.changed || hidden.changed || pinned.changed;
  const item: SidebarItem = {
    id: itemId, target, ...(label.text ? { label: label.text } : {}),
    ...(hidden.flag ? { hidden: true } : {}), ...(pinned.flag ? { pinned: true } : {}),
  };
  return { item, ignored: false, repaired };
}

/** A missing built-in section goes where it stands among the built-in sections, ahead of custom ones before it. */
function insertBuiltinSection(sections: SidebarSection[], section: SidebarSection): void {
  const order: readonly string[] = SIDEBAR_DEFAULT_SECTIONS;
  const mine = order.indexOf(section.id);
  let at = 0;
  for (let i = sections.length - 1; i >= 0; i--) {
    const other = order.indexOf(sections[i]!.id);
    if (other !== -1 && other < mine) {
      at = i + 1;
      break;
    }
  }
  sections.splice(at, 0, section);
}

/** Inserts a page item where the page stands in its default section, ahead of the first default page that comes later. */
function insertPageAtDefaultPosition(items: SidebarItem[], item: SidebarItem & { target: { kind: "page"; page: SidebarPage } }): void {
  const order = DEFAULT_PAGES[defaultSectionOfPage(item.target.page)];
  const mine = order.indexOf(item.target.page);
  const at = items.findIndex((other) => other.target.kind === "page" && order.indexOf(other.target.page) > mine);
  if (at === -1) items.push(item);
  else items.splice(at, 0, item);
}

function sectionItemCount(sections: readonly SidebarSection[]): number {
  return sections.reduce((count, section) => count + section.items.length, 0);
}

/** Drops the last item of a section that is not a protected page. False when the section has nothing else. */
function removeLastUnprotectedItem(section: SidebarSection): boolean {
  for (let i = section.items.length - 1; i >= 0; i--) {
    if (!isProtectedSidebarTarget(section.items[i]!.target)) {
      section.items.splice(i, 1);
      return true;
    }
  }
  return false;
}

/**
 * Restores a stored sidebar layout of unknown origin without ever throwing. A value this version cannot read at all
 * (missing, another version, not a layout) returns the default layout with `usedDefault`. Otherwise the stored value
 * is kept as close as it can be:
 * - unknown target kinds and malformed items or sections are left out and counted in `ignored`;
 * - duplicate section ids, item ids and targets are removed (the first one stays);
 * - a label too long is cut, control characters are cleaned, and blank labels are left out;
 * - a layout that lost a protected page (Home, Connections, Security) gets it back in its default section, and a
 *   missing built-in section needed for it is put back too; a hidden protected page stays hidden;
 * - over-limit sections or items are left out.
 */
export function restoreSidebarLayout(value: unknown): SidebarRestore {
  let repaired = false, ignored = 0;
  const fallback = (): SidebarRestore => ({ layout: createDefaultSidebarLayout(), usedDefault: true, repaired: true, ignored });
  if (!isRecord(value) || value.version !== SIDEBAR_LAYOUT_VERSION || !Array.isArray(value.sections) || value.sections.length === 0) return fallback();

  const sectionIds = new Set<string>(), itemIds = new Set<string>(), targets = new Set<string>();
  const sections: SidebarSection[] = [];
  let total = 0;
  for (const raw of value.sections) {
    if (sections.length >= SIDEBAR_LIMITS.sections) {
      ignored++;
      repaired = true;
      continue;
    }
    if (!isRecord(raw)) {
      ignored++;
      repaired = true;
      continue;
    }
    const id = restoreId(raw.id, SIDEBAR_LIMITS.id);
    if (id.changed) repaired = true;
    if (!id.id || sectionIds.has(id.id)) {
      ignored++;
      repaired = true;
      continue;
    }
    const title = restoreLabel(raw.name, SIDEBAR_LIMITS.label);
    if (title.changed) repaired = true;
    if (!isBuiltinSidebarSection(id.id) && !title.text) {
      ignored++;
      repaired = true;
      continue;
    }
    const collapsed = restoreFlag(raw.collapsed);
    if (collapsed.changed) repaired = true;
    if (!Array.isArray(raw.items)) {
      ignored++;
      repaired = true;
      continue;
    }
    const items: SidebarItem[] = [];
    for (const rawItem of raw.items) {
      if (items.length >= SIDEBAR_LIMITS.itemsPerSection || total >= SIDEBAR_LIMITS.items) {
        ignored++;
        repaired = true;
        continue;
      }
      const restored = restoreItem(rawItem, itemIds, targets);
      if (restored.repaired) repaired = true;
      if (restored.ignored || !restored.item) {
        ignored++;
        repaired = true;
        continue;
      }
      items.push(restored.item);
      itemIds.add(restored.item.id);
      targets.add(sidebarTargetKey(restored.item.target));
      total++;
    }
    sectionIds.add(id.id);
    sections.push({ id: id.id, ...(title.text ? { name: title.text } : {}), ...(collapsed.flag ? { collapsed: true } : {}), items });
  }

  if (!sections.length) return fallback();

  // The connection and privacy recovery pages are never lost: put a missing one back in its default section.
  for (const page of SIDEBAR_PROTECTED_PAGES) {
    const key = `page:${page}`;
    if (targets.has(key)) continue;
    repaired = true;
    const sectionId = defaultSectionOfPage(page);
    let section = sections.find((candidate) => candidate.id === sectionId);
    if (!section) {
      section = { id: sectionId, items: [] };
      insertBuiltinSection(sections, section);
    }
    while (section.items.length >= SIDEBAR_LIMITS.itemsPerSection && removeLastUnprotectedItem(section)) ignored++;
    while (sectionItemCount(sections) >= SIDEBAR_LIMITS.items) {
      const last = [...sections].reverse().find((candidate) => removeLastUnprotectedItem(candidate));
      if (!last) break;
      ignored++;
    }
    insertPageAtDefaultPosition(section.items, { id: key, target: { kind: "page", page } });
    itemIds.add(key);
    targets.add(key);
  }

  const layout = readSidebarLayout({ version: SIDEBAR_LAYOUT_VERSION, sections });
  return { layout, usedDefault: false, repaired, ignored };
}

function locateItem(layout: SidebarLayout, itemId: string): { section: SidebarSection; index: number } | undefined {
  for (const section of layout.sections) {
    const index = section.items.findIndex((item) => item.id === itemId);
    if (index !== -1) return { section, index };
  }
  return undefined;
}

/**
 * Adds an item for a target. Adding a target that is already in the sidebar changes nothing and returns the layout
 * as it is. Without an id, the target key is used (with a number when that id is taken). The target, label and id are
 * validated strictly; a missing section or a full layout throws a TypeError.
 */
export function addSidebarItem(layout: SidebarLayout, input: SidebarItemInput): SidebarLayout {
  const current = readSidebarLayout(layout);
  if (!isRecord(input)) throw new TypeError("A sidebar item must be an object.");
  const target = readSidebarTarget(input.target);
  const key = sidebarTargetKey(target);
  if (current.sections.some((section) => section.items.some((item) => sidebarTargetKey(item.target) === key))) return current;
  const sectionId = input.sectionId ?? SIDEBAR_DEFAULT_SECTIONS[0];
  if (typeof sectionId !== "string") throw new TypeError("sectionId must be text.");
  const section = current.sections.find((candidate) => candidate.id === sectionId);
  if (!section) throw new TypeError(`There is no sidebar section "${sectionId}".`);
  if (sectionItemCount(current.sections) >= SIDEBAR_LIMITS.items) throw new TypeError(`A sidebar layout has at most ${SIDEBAR_LIMITS.items} items.`);
  if (section.items.length >= SIDEBAR_LIMITS.itemsPerSection) throw new TypeError(`A sidebar section has at most ${SIDEBAR_LIMITS.itemsPerSection} items.`);
  const usedIds = new Set(current.sections.flatMap((candidate) => candidate.items.map((item) => item.id)));
  const id = input.id === undefined ? derivedItemId(key, usedIds) : readText(input.id, "id", SIDEBAR_LIMITS.id);
  if (usedIds.has(id)) throw new TypeError(`There is already a sidebar item with id "${id}".`);
  const label = readOptionalLabel(input.label, "label");
  const flags = readFlags(input, "item");
  section.items.push({ id, target, ...(label ? { label } : {}), ...flags });
  return readSidebarLayout(current);
}

/** Removes an item. A protected page (Home, Connections, Security) is refused: hide it instead. */
export function removeSidebarItem(layout: SidebarLayout, itemId: string): SidebarLayout {
  const current = readSidebarLayout(layout);
  const found = locateItem(current, itemId);
  if (!found) return current;
  const item = found.section.items[found.index]!;
  if (isProtectedSidebarTarget(item.target)) throw new TypeError(`The ${sidebarTargetKey(item.target)} item cannot be removed from the sidebar. Hide it instead.`);
  found.section.items.splice(found.index, 1);
  return readSidebarLayout(current);
}

function setItemFlag(layout: SidebarLayout, itemId: string, key: "hidden" | "pinned", on: boolean): SidebarLayout {
  if (typeof on !== "boolean") throw new TypeError(`${key} must be true or false.`);
  const current = readSidebarLayout(layout);
  const found = locateItem(current, itemId);
  if (!found) return current;
  const item = found.section.items[found.index]!;
  if (on) item[key] = true;
  else delete item[key];
  return readSidebarLayout(current);
}

/** Shows or hides an item. Hiding keeps the item in the layout, and protected pages may be hidden too. */
export const setSidebarItemHidden = (layout: SidebarLayout, itemId: string, hidden: boolean): SidebarLayout => setItemFlag(layout, itemId, "hidden", hidden);
/** Pins an item to the top of its section (and keeps it shown while the section is collapsed), or unpins it. */
export const setSidebarItemPinned = (layout: SidebarLayout, itemId: string, pinned: boolean): SidebarLayout => setItemFlag(layout, itemId, "pinned", pinned);

/** Renames an item with a custom label. `null` or blank goes back to the target's own name. */
export function renameSidebarItem(layout: SidebarLayout, itemId: string, label: string | null): SidebarLayout {
  const current = readSidebarLayout(layout);
  if (label !== null && typeof label !== "string") throw new TypeError("label must be text or null.");
  const found = locateItem(current, itemId);
  if (!found) return current;
  const item = found.section.items[found.index]!;
  const text = readOptionalLabel(label ?? undefined, "label");
  if (text) item.label = text;
  else delete item.label;
  return readSidebarLayout(current);
}

/** Moves an item into a section at an index (appended when missing, clamped to the end when past it). */
export function moveSidebarItem(layout: SidebarLayout, itemId: string, to: { sectionId: string; index?: number }): SidebarLayout {
  const current = readSidebarLayout(layout);
  if (!isRecord(to) || typeof to.sectionId !== "string") throw new TypeError("to.sectionId must be text.");
  if (to.index !== undefined && (typeof to.index !== "number" || !Number.isInteger(to.index) || to.index < 0)) throw new TypeError("to.index must be a whole number from 0.");
  const found = locateItem(current, itemId);
  if (!found) return current;
  const target = current.sections.find((section) => section.id === to.sectionId);
  if (!target) throw new TypeError(`There is no sidebar section "${to.sectionId}".`);
  if (target !== found.section && target.items.length >= SIDEBAR_LIMITS.itemsPerSection) throw new TypeError(`A sidebar section has at most ${SIDEBAR_LIMITS.itemsPerSection} items.`);
  const [item] = found.section.items.splice(found.index, 1);
  const at = Math.min(to.index ?? target.items.length, target.items.length);
  target.items.splice(at, 0, item!);
  return readSidebarLayout(current);
}

/** Moves a section (a built-in one too) to another position in the sidebar; the index is clamped to the list. */
export function moveSidebarSection(layout: SidebarLayout, sectionId: string, toIndex: number): SidebarLayout {
  const current = readSidebarLayout(layout);
  if (typeof toIndex !== "number" || !Number.isInteger(toIndex) || toIndex < 0) throw new TypeError("toIndex must be a whole number from 0.");
  const from = current.sections.findIndex((section) => section.id === sectionId);
  if (from === -1) return current;
  const [section] = current.sections.splice(from, 1);
  current.sections.splice(Math.min(toIndex, current.sections.length), 0, section!);
  return readSidebarLayout(current);
}

/** Adds an empty custom section with a name of its own. */
export function addSidebarSection(layout: SidebarLayout, input: SidebarSectionInput): SidebarLayout {
  const current = readSidebarLayout(layout);
  if (!isRecord(input)) throw new TypeError("A sidebar section must be an object.");
  const id = readText(input.id, "id", SIDEBAR_LIMITS.id);
  if (isBuiltinSidebarSection(id)) throw new TypeError(`"${id}" is a built-in section id.`);
  if (current.sections.some((section) => section.id === id)) throw new TypeError(`There is already a sidebar section "${id}".`);
  if (current.sections.length >= SIDEBAR_LIMITS.sections) throw new TypeError(`A sidebar layout has at most ${SIDEBAR_LIMITS.sections} sections.`);
  const name = readOptionalLabel(input.name, "name");
  if (!name) throw new TypeError("A custom section needs a name.");
  if (input.collapsed !== undefined && typeof input.collapsed !== "boolean") throw new TypeError("collapsed must be true or false.");
  current.sections.push({ id, name, ...(input.collapsed ? { collapsed: true } : {}), items: [] });
  return readSidebarLayout(current);
}

/**
 * Removes a custom section. A protected page it held moves back to its default section; its other items are removed
 * with it. A built-in section cannot be removed.
 */
export function removeSidebarSection(layout: SidebarLayout, sectionId: string): SidebarLayout {
  const current = readSidebarLayout(layout);
  const index = current.sections.findIndex((section) => section.id === sectionId);
  if (index === -1) return current;
  if (isBuiltinSidebarSection(sectionId)) throw new TypeError(`The "${sectionId}" section is built in and cannot be removed.`);
  const [removed] = current.sections.splice(index, 1);
  for (const item of removed!.items) {
    if (item.target.kind !== "page" || !isProtectedSidebarTarget(item.target)) continue;
    const page = item.target.page;
    const sectionIdOfPage = defaultSectionOfPage(page);
    let section = current.sections.find((candidate) => candidate.id === sectionIdOfPage);
    if (!section) {
      section = { id: sectionIdOfPage, items: [] };
      insertBuiltinSection(current.sections, section);
    }
    while (section.items.length >= SIDEBAR_LIMITS.itemsPerSection && removeLastUnprotectedItem(section)) continue;
    insertPageAtDefaultPosition(section.items, { ...item, target: { kind: "page", page } });
  }
  return readSidebarLayout(current);
}

/** Folds or unfolds a section. */
export function setSidebarSectionCollapsed(layout: SidebarLayout, sectionId: string, collapsed: boolean): SidebarLayout {
  if (typeof collapsed !== "boolean") throw new TypeError("collapsed must be true or false.");
  const current = readSidebarLayout(layout);
  const section = current.sections.find((candidate) => candidate.id === sectionId);
  if (!section) return current;
  if (collapsed) section.collapsed = true;
  else delete section.collapsed;
  return readSidebarLayout(current);
}

/** Renames a section. `null` or blank goes back to the built-in name; a custom section needs a name and is refused. */
export function renameSidebarSection(layout: SidebarLayout, sectionId: string, name: string | null): SidebarLayout {
  const current = readSidebarLayout(layout);
  if (name !== null && typeof name !== "string") throw new TypeError("name must be text or null.");
  const section = current.sections.find((candidate) => candidate.id === sectionId);
  if (!section) return current;
  const text = readOptionalLabel(name ?? undefined, "name");
  if (text) {
    section.name = text;
  } else if (isBuiltinSidebarSection(section.id)) {
    delete section.name;
  } else {
    throw new TypeError("A custom section needs a name.");
  }
  return readSidebarLayout(current);
}

/**
 * What the app draws: hidden items and the items of a collapsed section that are not pinned are left out, pinned items
 * come first in their order, and `exists` marks an item whose target is no longer there as `available: false` while
 * keeping it in its place. Sections stay, even when nothing is shown in them.
 */
export function visibleSidebar(layout: SidebarLayout, options: { exists?: (target: SidebarTarget) => boolean } = {}): VisibleSidebarSection[] {
  const current = readSidebarLayout(layout);
  const exists = options.exists;
  return current.sections.map((section) => {
    const collapsed = section.collapsed === true;
    const items = section.items
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !item.hidden && (!collapsed || item.pinned))
      .sort((a, b) => Number(b.item.pinned === true) - Number(a.item.pinned === true) || a.index - b.index)
      .map(({ item }) => ({ ...item, available: exists ? exists(item.target) : true }));
    return { id: section.id, ...(section.name ? { name: section.name } : {}), collapsed, items };
  });
}
