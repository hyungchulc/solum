import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { NOT_SYNCED, SYNCED } from "../sync/contents.js";
import { EXPORTED, LEFT_TABLES } from "../transfer/exportTables.js";
import {
  addDashboardCard, createDefaultDashboardLayout, DASHBOARD_ANCHOR_KIND, moveDashboardCard, renameDashboardCard,
  serializeDashboardLayout, setChatPanelMode, setChatPanelWidth, setDashboardCardHidden, type DashboardLayout,
} from "./dashboardLayout.js";
import {
  hasDashboardAnchorCard, missingProtectedSidebarPages, readStoredDashboardLayout, readStoredSidebarLayout, WorkspaceLayoutStore, WORKSPACE_LAYOUT_KEYS,
  WORKSPACE_LAYOUT_TABLE, type WorkspaceLayoutEntry,
} from "./layoutStore.js";
import {
  addSidebarItem, createDefaultSidebarLayout, removeSidebarItem, renameSidebarItem, serializeSidebarLayout,
  setSidebarItemHidden, setSidebarSectionCollapsed, SIDEBAR_PROTECTED_PAGES, type SidebarLayout, type SidebarPage,
} from "./sidebarLayout.js";

let dir: string, workspace: string, db: OneDb, store: WorkspaceLayoutStore;
const now = { at: new Date("2026-12-30T04:00:00.000Z") };
const clock = () => now.at;

beforeEach(() => {
  now.at = new Date("2026-12-30T04:00:00.000Z");
  dir = mkdtempSync(join(tmpdir(), "solum-workspace-layouts-"));
  workspace = join(dir, "workspace");
  db = new OneDb({ workspaceDir: workspace });
  store = new WorkspaceLayoutStore(db, clock);
});
afterEach(() => {
  try { db.close(); } catch { /* Closed by the test. */ }
  rmSync(dir, { recursive: true, force: true });
});

const rows = () => db.sqlite.prepare("SELECT key, layout, updated_at FROM workspace_layouts ORDER BY key").all() as
  { key: string; layout: string; updated_at: string }[];
const rowOf = (key: string) => rows().find((row) => row.key === key);
const writeRaw = (key: string, layout: string, at = "2026-12-29T00:00:00.000Z") =>
  db.sqlite.prepare("INSERT INTO workspace_layouts (key, layout, updated_at) VALUES (?, ?, ?)").run(key, layout, at);

/** The default sidebar layout without one protected page, as a caller trying to remove it would send it. */
const sidebarWithout = (page: SidebarPage): SidebarLayout => {
  const layout = createDefaultSidebarLayout();
  layout.sections = layout.sections.map((section) => ({ ...section, items: section.items.filter((item) => !(item.target.kind === "page" && item.target.page === page)) }));
  return layout;
};

/** A sidebar layout the person edited: a custom section, a link, a renamed and a hidden item, a folded section. */
const editedSidebar = (): SidebarLayout => {
  let layout = createDefaultSidebarLayout();
  layout = addSidebarItem(layout, { target: { kind: "link", url: "https://example.com/docs" }, label: " Docs ", pinned: true, sectionId: "workspace" });
  layout = renameSidebarItem(layout, "page:search", "Find");
  layout = setSidebarItemHidden(layout, "page:usage", true);
  layout = setSidebarSectionCollapsed(layout, "automation", true);
  return layout;
};

const editedDashboard = (): DashboardLayout => {
  let layout = createDefaultDashboardLayout();
  layout = addDashboardCard(layout, { kind: "onedb-board", boardId: "board-1", label: "Inbox board", span: 4 });
  layout = renameDashboardCard(layout, "notes", "Quick notes");
  layout = setDashboardCardHidden(layout, "usage", true);
  layout = moveDashboardCard(layout, "connections", 0);
  layout = setChatPanelWidth(layout, 480);
  return setChatPanelMode(layout, "side");
};

const expectEntry = <L>(entry: WorkspaceLayoutEntry<L>, expected: { layout: L; usedDefault: boolean; repaired: boolean; ignored: number; updatedAt: string | null }) => {
  expect(entry).toEqual(expected);
};

describe("workspace_layouts table", () => {
  it("is one table with one row per layout key, and stays on this device", () => {
    expect(WORKSPACE_LAYOUT_KEYS).toEqual(["sidebar", "dashboard"]);
    expect(WORKSPACE_LAYOUT_TABLE).toBe("workspace_layouts");
    const columns = db.sqlite.prepare("SELECT name FROM pragma_table_info('workspace_layouts') ORDER BY cid").all();
    expect(columns).toEqual([{ name: "key" }, { name: "layout" }, { name: "updated_at" }]);
    // Only the two layouts a workspace keeps have a row.
    expect(() => writeRaw("anything-else", "{}")).toThrow();
    // The whole layout is this computer's view: never synced, never exported, and decided in both registries.
    expect(NOT_SYNCED.has("workspace_layouts")).toBe(true);
    expect(Object.hasOwn(SYNCED, "workspace_layouts")).toBe(false);
    expect(LEFT_TABLES.has("workspace_layouts")).toBe(true);
    expect(Object.hasOwn(EXPORTED, "workspace_layouts")).toBe(false);
  });

  it("creates its table when the store is made, also when another store made it first", () => {
    expect(rows()).toEqual([]);
    void new WorkspaceLayoutStore(db);
    expect(rows()).toEqual([]);
  });

  it("reads a layout without the table, so a read of a workspace that never saved one installs nothing", () => {
    const fresh = new OneDb({ workspaceDir: join(dir, "fresh") });
    const table = () => fresh.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(WORKSPACE_LAYOUT_TABLE);
    try {
      expect(table()).toBeUndefined();
      expect(readStoredSidebarLayout(fresh)).toEqual({ layout: createDefaultSidebarLayout(), usedDefault: true, repaired: false, ignored: 0, updatedAt: null });
      expect(readStoredDashboardLayout(fresh)).toEqual({ layout: createDefaultDashboardLayout(), usedDefault: true, repaired: false, ignored: 0, updatedAt: null });
      // Reading is not saving: the table is still not there, and the store makes one only for the writes it serves.
      expect(table()).toBeUndefined();
      void new WorkspaceLayoutStore(fresh);
      expect(table()).toBeDefined();
    } finally {
      fresh.close();
    }
  });
});

describe("sidebar layout storage (#518)", () => {
  it("starts on the default sidebar, with usedDefault and nothing repaired", () => {
    expectEntry(store.getSidebar(), {
      layout: createDefaultSidebarLayout(), usedDefault: true, repaired: false, ignored: 0, updatedAt: null,
    });
    expect(rows()).toEqual([]);
  });

  it("saves an edited sidebar as canonical JSON and reads it back unchanged", () => {
    const layout = editedSidebar();
    const saved = store.setSidebar(layout);
    expect(saved).toEqual({ layout, usedDefault: false, repaired: false, ignored: 0, updatedAt: "2026-12-30T04:00:00.000Z" });
    expect(rowOf("sidebar")).toEqual({ key: "sidebar", layout: serializeSidebarLayout(layout), updated_at: "2026-12-30T04:00:00.000Z" });
    expect(store.getSidebar()).toEqual(saved);
  });

  it("stores only the known fields in a fixed key order, so the same layout always writes the same text", () => {
    const layout = createDefaultSidebarLayout();
    const withExtras = { ...layout, extra: true, sections: layout.sections.map((section) => ({ ...section, extra: 1 })) };
    const first = store.setSidebar(withExtras);
    const text = rowOf("sidebar")!.layout;
    expect(text).toBe(serializeSidebarLayout(layout));
    expect(JSON.parse(text)).not.toHaveProperty("extra");
    now.at = new Date("2026-12-30T05:00:00.000Z");
    const second = store.setSidebar(layout);
    expect(second.updatedAt).toBe("2026-12-30T05:00:00.000Z");
    expect(rowOf("sidebar")!.layout).toBe(text);
    expect(first.updatedAt).toBe("2026-12-30T04:00:00.000Z");
  });

  it("updates the saved row on a later save rather than adding a second one", () => {
    store.setSidebar(createDefaultSidebarLayout());
    const layout = editedSidebar();
    store.setSidebar(layout);
    expect(rows().filter((row) => row.key === "sidebar")).toHaveLength(1);
    expect(store.getSidebar().layout).toEqual(layout);
  });

  it("refuses with TypeError, and saves nothing, a value that is not a valid layout", () => {
    const before = store.setSidebar(createDefaultSidebarLayout());
    const invalid: [string, unknown][] = [
      ["not an object", "sidebar"],
      ["null", null],
      ["a list", []],
      ["wrong version", { version: 2, sections: createDefaultSidebarLayout().sections }],
      ["no sections", { version: 1, sections: [] }],
      ["a section that is not an object", { version: 1, sections: ["workspace"] }],
      ["an unknown page", { version: 1, sections: [{ id: "workspace", items: [{ id: "x", target: { kind: "page", page: "settings" } }] }] }],
      ["a duplicated target", { version: 1, sections: [
        { id: "workspace", items: [{ id: "a", target: { kind: "page", page: "home" } }] },
        { id: "custom", name: "Mine", items: [{ id: "b", target: { kind: "page", page: "home" } }] },
      ] }],
      ["a link that is not http", sidebarWithLink("javascript:alert(1)")],
    ];
    for (const [label, value] of invalid) {
      expect(() => store.setSidebar(value), label).toThrow(TypeError);
      expect(rows()).toEqual([{ key: "sidebar", layout: serializeSidebarLayout(before.layout), updated_at: before.updatedAt }]);
    }
    now.at = new Date("2026-12-30T06:00:00.000Z");
    expect(store.getSidebar()).toEqual(before);
  });

  it("refuses a layout that removes a protected page (Home, Connections, Security), and saves nothing", () => {
    const before = store.setSidebar(editedSidebar());
    expect(missingProtectedSidebarPages(createDefaultSidebarLayout())).toEqual([]);
    expect(missingProtectedSidebarPages(sidebarWithout("security"))).toEqual(["security"]);
    for (const page of SIDEBAR_PROTECTED_PAGES) {
      const attempt = sidebarWithout(page);
      expect(() => store.setSidebar(attempt), page).toThrow(TypeError);
      expect(() => store.setSidebar(attempt), page).toThrow(/must keep the protected pages: /);
      expect(store.getSidebar()).toEqual(before);
    }
    // The core edit function refuses the removal the same way; hiding is what keeps a protected page reachable.
    expect(() => removeSidebarItem(createDefaultSidebarLayout(), "page:home")).toThrow(/cannot be removed/);
  });

  it("accepts a layout with a protected page hidden or moved to another section", () => {
    const layout = createDefaultSidebarLayout();
    const home = layout.sections[0]!.items.find((item) => item.target.kind === "page" && item.target.page === "home")!;
    layout.sections[0]!.items = layout.sections[0]!.items.filter((item) => item !== home);
    layout.sections[1]!.items.push(home);
    expect(missingProtectedSidebarPages(layout)).toEqual([]);
    const hidden = setSidebarItemHidden(createDefaultSidebarLayout(), "page:security", true);
    expect(store.setSidebar(hidden).layout).toEqual(hidden);
    expect(store.setSidebar(layout).layout).toEqual(layout);
    expect(store.getSidebar().layout).toEqual(layout);
  });

  it("restores a stored layout safely on read: a protected page put back, unknown targets left out and counted", () => {
    const stored = createDefaultSidebarLayout();
    stored.sections[0]!.items = stored.sections[0]!.items.filter((item) => !(item.target.kind === "page" && item.target.page === "home"));
    stored.sections[0]!.items.push({ id: "gone", target: { kind: "page", page: "nope" } } as never);
    stored.sections[0]!.items.push({ id: "link-1", target: { kind: "link", url: "https://example.com/" }, label: "x".repeat(200) });
    writeRaw("sidebar", JSON.stringify(stored));

    const entry = store.getSidebar();
    expect(entry.usedDefault).toBe(false);
    expect(entry.repaired).toBe(true);
    expect(entry.ignored).toBe(1);
    expect(entry.updatedAt).toBe("2026-12-29T00:00:00.000Z");
    expect(missingProtectedSidebarPages(entry.layout)).toEqual([]);
    expect(entry.layout.sections[0]!.items.some((item) => item.id === "gone")).toBe(false);
    const link = entry.layout.sections[0]!.items.find((item) => item.id === "link-1")!;
    expect([...link.label!].length).toBe(60);
    // A read never rewrites the stored row; the next save stores the clean layout.
    expect(rowOf("sidebar")!.layout).toBe(JSON.stringify(stored));
    store.setSidebar(entry.layout);
    expect(rowOf("sidebar")!.layout).toBe(serializeSidebarLayout(entry.layout));
  });

  it("falls back to the default sidebar with usedDefault and repaired when the stored text cannot be read", () => {
    for (const [label, text] of [["not JSON", "{not json"], ["wrong version", JSON.stringify({ version: 7, sections: [] })],
      ["no layout", JSON.stringify({ hello: "world" })], ["empty sections", JSON.stringify({ version: 1, sections: [] })]]) {
      db.sqlite.prepare("DELETE FROM workspace_layouts").run();
      writeRaw("sidebar", text, "2026-12-28T00:00:00.000Z");
      expect(store.getSidebar(), label).toEqual({
        layout: createDefaultSidebarLayout(), usedDefault: true, repaired: true, ignored: 0, updatedAt: "2026-12-28T00:00:00.000Z",
      });
    }
  });

  it("resets the sidebar by removing its row, so the default applies and nothing is reported as stored", () => {
    store.setSidebar(editedSidebar());
    store.setDashboard(createDefaultDashboardLayout());
    const reset = store.resetSidebar();
    expect(reset).toEqual({ layout: createDefaultSidebarLayout(), usedDefault: true, repaired: false, ignored: 0, updatedAt: null });
    expect(rows().map((row) => row.key)).toEqual(["dashboard"]);
    expect(store.getSidebar()).toEqual(reset);
    // Resetting again changes nothing and throws nothing.
    expect(store.resetSidebar()).toEqual(reset);
    expect(store.getSidebar().layout).toEqual(createDefaultSidebarLayout());
  });

  it("refuses a time that is not a valid date before writing anything", () => {
    expect(() => store.setSidebar(createDefaultSidebarLayout(), new Date("not a date"))).toThrow(RangeError);
    expect(rows()).toEqual([]);
  });
});

function sidebarWithLink(url: string): unknown {
  return {
    version: 1,
    sections: [...createDefaultSidebarLayout().sections, { id: "mine", name: "Mine", items: [{ id: "bad-link", target: { kind: "link", url } }] }],
  };
}

describe("dashboard layout storage (#519)", () => {
  it("starts on the default dashboard, with usedDefault and nothing repaired", () => {
    expect(store.getDashboard()).toEqual({
      layout: createDefaultDashboardLayout(), usedDefault: true, repaired: false, ignored: 0, updatedAt: null,
    });
    expect(rows()).toEqual([]);
  });

  it("saves an edited dashboard as canonical JSON and reads it back unchanged", () => {
    const layout = editedDashboard();
    const saved = store.setDashboard(layout);
    expect(saved).toEqual({ layout, usedDefault: false, repaired: false, ignored: 0, updatedAt: "2026-12-30T04:00:00.000Z" });
    expect(rowOf("dashboard")).toEqual({ key: "dashboard", layout: serializeDashboardLayout(layout), updated_at: "2026-12-30T04:00:00.000Z" });
    expect(store.getDashboard()).toEqual(saved);
  });

  it("keeps the sidebar and dashboard rows apart", () => {
    store.setSidebar(editedSidebar());
    store.setDashboard(editedDashboard());
    expect(rows().map((row) => row.key)).toEqual(["dashboard", "sidebar"]);
    expect(store.getSidebar().layout).toEqual(editedSidebar());
    expect(store.getDashboard().layout).toEqual(editedDashboard());
    store.resetDashboard();
    expect(store.getSidebar().layout).toEqual(editedSidebar());
    expect(store.getDashboard().layout).toEqual(createDefaultDashboardLayout());
  });

  it("refuses with TypeError, and saves nothing, a value that is not a valid dashboard layout", () => {
    const before = store.setDashboard(editedDashboard());
    const base = createDefaultDashboardLayout();
    const invalid: [string, unknown][] = [
      ["not an object", "dashboard"],
      ["wrong version", { ...base, version: 2 }],
      ["no cards", { ...base, cards: [] }],
      ["no chat panel", { version: 1, cards: base.cards }],
      ["a span outside the grid", { ...base, cards: base.cards.map((card, i) => (i === 1 ? { ...card, span: 5 } : card)) }],
      ["a chat mode that is not one", { ...base, chat: { mode: "docked", width: 400 } }],
      ["a chat width out of range", { ...base, chat: { mode: "collapsed", width: 5000 } }],
      ["lastOpenMode on an open panel", { ...base, chat: { mode: "side", width: 400, lastOpenMode: "side" } }],
      ["a boardId on a card that is not onedb-board", { ...base, cards: base.cards.map((card, i) => (i === 0 ? { ...card, boardId: "b" } : card)) }],
      ["a duplicate card kind", { ...base, cards: [...base.cards, { id: "second-notes", kind: "notes" }] }],
    ];
    for (const [label, value] of invalid) {
      expect(() => store.setDashboard(value), label).toThrow(TypeError);
      expect(rows()).toEqual([{ key: "dashboard", layout: serializeDashboardLayout(before.layout), updated_at: before.updatedAt }]);
    }
    expect(store.getDashboard()).toEqual(before);
  });

  it("refuses a dashboard layout that removes the live-activity card, and saves nothing", () => {
    const before = store.setDashboard(editedDashboard());
    const withoutAnchor: DashboardLayout = { ...createDefaultDashboardLayout(), cards: createDefaultDashboardLayout().cards.filter((card) => card.kind !== DASHBOARD_ANCHOR_KIND) };
    expect(hasDashboardAnchorCard(withoutAnchor)).toBe(false);
    expect(() => store.setDashboard(withoutAnchor)).toThrow(new RegExp(`must keep the ${DASHBOARD_ANCHOR_KIND} card`));
    expect(() => store.setDashboard(withoutAnchor)).toThrow(TypeError);
    expect(store.getDashboard()).toEqual(before);
  });

  it("accepts a hidden live-activity card", () => {
    const hidden = setDashboardCardHidden(createDefaultDashboardLayout(), DASHBOARD_ANCHOR_KIND, true);
    expect(hasDashboardAnchorCard(hidden)).toBe(true);
    expect(store.setDashboard(hidden).layout).toEqual(hidden);
  });

  it("restores a stored dashboard safely on read: the live-activity card put back, unknown kinds left out and counted", () => {
    const stored = createDefaultDashboardLayout();
    stored.cards = stored.cards.filter((card) => card.kind !== DASHBOARD_ANCHOR_KIND);
    stored.cards.push({ id: "mystery", kind: "weather" as never });
    stored.cards = stored.cards.map((card) => (card.kind === "notes" ? { ...card, span: 99 } : card));
    writeRaw("dashboard", JSON.stringify(stored));

    const entry = store.getDashboard();
    expect(entry.usedDefault).toBe(false);
    expect(entry.repaired).toBe(true);
    expect(entry.ignored).toBe(1);
    expect(entry.updatedAt).toBe("2026-12-29T00:00:00.000Z");
    expect(entry.layout.cards[0]).toEqual({ id: DASHBOARD_ANCHOR_KIND, kind: DASHBOARD_ANCHOR_KIND });
    expect(entry.layout.cards.some((card) => card.id === "mystery")).toBe(false);
    expect(entry.layout.cards.find((card) => card.kind === "notes")!.span).toBe(4);
    expect(rowOf("dashboard")!.layout).toBe(JSON.stringify(stored));
  });

  it("falls back to the default dashboard with usedDefault and repaired when the stored text cannot be read", () => {
    for (const [label, text] of [["not JSON", "not json"], ["wrong version", JSON.stringify({ version: 2, cards: [{ id: "live-activity", kind: "live-activity" }], chat: { mode: "collapsed", width: 400 } })],
      ["no cards", JSON.stringify({ version: 1, cards: [], chat: { mode: "collapsed", width: 400 } })]]) {
      db.sqlite.prepare("DELETE FROM workspace_layouts").run();
      writeRaw("dashboard", text, "2026-12-28T00:00:00.000Z");
      expect(store.getDashboard(), label).toEqual({
        layout: createDefaultDashboardLayout(), usedDefault: true, repaired: true, ignored: 0, updatedAt: "2026-12-28T00:00:00.000Z",
      });
    }
  });

  it("resets the dashboard by removing its row, so the default applies and nothing is reported as stored", () => {
    store.setDashboard(editedDashboard());
    const reset = store.resetDashboard();
    expect(reset).toEqual({ layout: createDefaultDashboardLayout(), usedDefault: true, repaired: false, ignored: 0, updatedAt: null });
    expect(rows()).toEqual([]);
    expect(store.getDashboard()).toEqual(reset);
    expect(store.resetDashboard()).toEqual(reset);
  });
});
