import { describe, expect, it } from "vitest";
import {
  CHAT_PANEL_WIDTH, createDefaultDashboardLayout, DASHBOARD_ANCHOR_KIND, DASHBOARD_CARD_DEFAULT_SPANS, DASHBOARD_CARD_KINDS,
  DASHBOARD_LAYOUT_VERSION, moveDashboardCard, placeDashboardCards, readDashboardLayout, serializeDashboardLayout, setDashboardCardHidden, setChatPanelMode,
  visibleDashboardCards, type DashboardLayout,
} from "./dashboardLayout.js";
import { hasDashboardAnchorCard, missingProtectedSidebarPages } from "./layoutStore.js";
import {
  createDashboardPreset, createSidebarPreset, exportLayout, isLayoutKind, isLayoutPresetId, LAYOUT_EXPORT_FORMAT,
  LAYOUT_EXPORT_VERSION, LAYOUT_IMPORT_MAX_BYTES, LAYOUT_KINDS, LAYOUT_PRESET_IDS, layoutPresetCatalog, layoutPresetInfo,
  layoutSchema, serializeLayoutExport, validateLayoutImport, type LayoutKind, type LayoutPresetId,
} from "./layoutPresets.js";
import {
  addSidebarItem, createDefaultSidebarLayout, readSidebarLayout, serializeSidebarLayout, setSidebarItemHidden,
  SIDEBAR_LAYOUT_VERSION, SIDEBAR_PAGES, SIDEBAR_PROTECTED_PAGES, SIDEBAR_TARGET_KINDS, visibleSidebar,
  type SidebarLayout, type SidebarPage,
} from "./sidebarLayout.js";

const pagesIn = (layout: SidebarLayout): SidebarPage[] =>
  layout.sections.flatMap((section) => section.items).flatMap((item) => (item.target.kind === "page" ? [item.target.page] : []));

/** The default sidebar without one protected page, as a person trying to remove it would export it. */
const sidebarWithout = (page: SidebarPage): SidebarLayout => {
  const layout = createDefaultSidebarLayout();
  layout.sections = layout.sections.map((section) => ({
    ...section, items: section.items.filter((item) => !(item.target.kind === "page" && item.target.page === page)),
  }));
  return layout;
};

const dashboardWithoutAnchor = (): DashboardLayout => {
  const layout = createDefaultDashboardLayout();
  return { ...layout, cards: layout.cards.filter((card) => card.kind !== DASHBOARD_ANCHOR_KIND) };
};

const editedSidebar = (): SidebarLayout =>
  addSidebarItem(setSidebarItemHidden(createDefaultSidebarLayout(), "page:usage", true), {
    target: { kind: "link", url: "https://example.com/docs" }, label: "Docs", pinned: true, sectionId: "workspace",
  });

const editedDashboard = (): DashboardLayout =>
  setChatPanelMode(setDashboardCardHidden(createDefaultDashboardLayout(), "usage", true), "side");

describe("built-in layout presets (#518 sidebar, #519 dashboard)", () => {
  it("offers default, minimal and focus for both kinds, each a valid layout of its kind's version", () => {
    expect(LAYOUT_KINDS).toEqual(["sidebar", "dashboard"]);
    expect(LAYOUT_PRESET_IDS).toEqual(["default", "minimal", "focus"]);
    expect(isLayoutKind("sidebar")).toBe(true);
    expect(isLayoutKind("dashboard")).toBe(true);
    expect(isLayoutKind("presets")).toBe(false);
    expect(isLayoutPresetId("minimal")).toBe(true);
    expect(isLayoutPresetId("custom")).toBe(false);

    for (const id of LAYOUT_PRESET_IDS) {
      const sidebar = createSidebarPreset(id);
      expect(readSidebarLayout(sidebar), id).toEqual(sidebar);
      expect(serializeSidebarLayout(sidebar), id).toBe(JSON.stringify(sidebar));
      expect(missingProtectedSidebarPages(sidebar), id).toEqual([]);

      const dashboard = createDashboardPreset(id);
      expect(readDashboardLayout(dashboard), id).toEqual(dashboard);
      expect(serializeDashboardLayout(dashboard), id).toBe(JSON.stringify(dashboard));
      expect(hasDashboardAnchorCard(dashboard), id).toBe(true);
      expect(dashboard.chat).toEqual({ mode: "collapsed", width: CHAT_PANEL_WIDTH.default });
    }

    expect(createSidebarPreset("default")).toEqual(createDefaultSidebarLayout());
    expect(createDashboardPreset("default")).toEqual(createDefaultDashboardLayout());
  });

  it("returns a fresh layout from every call, so editing one caller's preset changes nothing else", () => {
    const first = createSidebarPreset("minimal");
    first.sections[0]!.items.push({ id: "extra", target: { kind: "page", page: "search" } });
    expect(createSidebarPreset("minimal")).toEqual(createSidebarPreset("minimal"));
    expect(pagesIn(createSidebarPreset("minimal"))).toEqual([...SIDEBAR_PROTECTED_PAGES]);

    const firstDashboard = createDashboardPreset("focus");
    firstDashboard.cards[0]!.label = "Changed";
    expect(createDashboardPreset("focus").cards[0]).toEqual({ id: DASHBOARD_ANCHOR_KIND, kind: DASHBOARD_ANCHOR_KIND });
  });

  it("keeps the minimal sidebar to the protected pages and the minimal dashboard to a full-width live-activity card", () => {
    const minimalSidebar = createSidebarPreset("minimal");
    expect(pagesIn(minimalSidebar)).toEqual([...SIDEBAR_PROTECTED_PAGES]);
    expect(minimalSidebar.sections.map((section) => section.id)).toEqual(["workspace", "automation"]);
    expect(minimalSidebar.sections.flatMap((section) => section.items).every((item) => item.hidden === undefined)).toBe(true);
    expect(visibleSidebar(minimalSidebar).flatMap((section) => section.items).map((item) => item.id))
      .toEqual(["page:home", "page:connections", "page:security"]);

    const minimalDashboard = createDashboardPreset("minimal");
    expect(minimalDashboard.cards).toEqual([{ id: DASHBOARD_ANCHOR_KIND, kind: DASHBOARD_ANCHOR_KIND, span: 4 }]);
    expect(minimalDashboard.chat).toEqual({ mode: "collapsed", width: CHAT_PANEL_WIDTH.default });
  });

  it("shows the daily workspace in the focus sidebar and hides Rules and Usage in place", () => {
    const focus = createSidebarPreset("focus");
    // Every built-in page is still in the layout, so nothing is lost.
    expect(new Set(pagesIn(focus))).toEqual(new Set(SIDEBAR_PAGES));
    expect(focus.sections.flatMap((section) => section.items).filter((item) => item.hidden === true).map((item) => item.id))
      .toEqual(["page:rules", "page:usage"]);
    expect(visibleSidebar(focus).flatMap((section) => section.items).map((item) => item.id))
      .toEqual(["page:home", "page:search", "page:onedb", "page:memory", "page:meetings", "page:scheduler", "page:connections", "page:security"]);
  });

  it("shows live activity, today's calendar and notes in the focus dashboard and hides the rest in place", () => {
    const focus = createDashboardPreset("focus");
    expect(focus.cards.map((card) => card.kind)).toEqual(DASHBOARD_CARD_KINDS.filter((kind) => kind !== "widget"));
    expect(focus.cards.filter((card) => card.hidden === true).map((card) => card.kind))
      .toEqual(["onedb-board", "notifications", "connections", "usage"]);
    expect(visibleDashboardCards(focus).map((card) => card.kind)).toEqual(["live-activity", "today-calendar", "notes"]);
    // The cards that stay keep the default span of their kind.
    for (const card of focus.cards) expect(card.span, card.kind).toBeUndefined();
    expect(DASHBOARD_CARD_DEFAULT_SPANS["live-activity"]).toBe(2);
  });

  it("refuses an unknown preset id or kind when building a preset or a preset entry", () => {
    expect(() => createSidebarPreset("custom" as LayoutPresetId)).toThrow(/sidebar preset must be one of/);
    expect(() => createDashboardPreset("custom" as LayoutPresetId)).toThrow(/dashboard preset must be one of/);
    expect(() => layoutPresetInfo("sidebar", "custom" as LayoutPresetId)).toThrow(/layout preset must be one of/);
    expect(() => layoutPresetInfo("other" as LayoutKind, "default")).toThrow(/layout kind must be one of/);
  });

  it("gives the catalog with the schema and every preset's metadata, fresh on each call", () => {
    const catalog = layoutPresetCatalog();
    expect(catalog.presets.sidebar.map((preset) => preset.id)).toEqual([...LAYOUT_PRESET_IDS]);
    expect(catalog.presets.dashboard.map((preset) => preset.id)).toEqual([...LAYOUT_PRESET_IDS]);
    expect(catalog.presets.sidebar.map((preset) => preset.isDefault)).toEqual([true, false, false]);
    expect(catalog.presets.dashboard.map((preset) => preset.isDefault)).toEqual([true, false, false]);
    for (const preset of catalog.presets.sidebar) {
      expect(preset.kind).toBe("sidebar");
      expect(preset.layout).toEqual(createSidebarPreset(preset.id));
    }
    for (const preset of catalog.presets.dashboard) {
      expect(preset.kind).toBe("dashboard");
      expect(preset.layout).toEqual(createDashboardPreset(preset.id));
    }
    expect(catalog.schema.sidebar).toMatchObject({
      kind: "sidebar", version: SIDEBAR_LAYOUT_VERSION, pages: [...SIDEBAR_PAGES], protectedPages: [...SIDEBAR_PROTECTED_PAGES],
      targetKinds: [...SIDEBAR_TARGET_KINDS],
    });
    expect(catalog.schema.dashboard).toMatchObject({
      kind: "dashboard", version: DASHBOARD_LAYOUT_VERSION, cardKinds: [...DASHBOARD_CARD_KINDS], anchorCard: DASHBOARD_ANCHOR_KIND,
    });
    expect(catalog.schema.export).toEqual({ format: LAYOUT_EXPORT_FORMAT, formatVersion: LAYOUT_EXPORT_VERSION, maxBytes: LAYOUT_IMPORT_MAX_BYTES });
    expect(catalog.schema.sidebar.limits).toEqual(layoutSchema().sidebar.limits);

    // A client that edits what it read changes nothing of the next caller's catalog.
    catalog.schema.sidebar.pages.push("nowhere" as never);
    catalog.presets.sidebar[1]!.layout.sections.length = 0;
    const again = layoutPresetCatalog();
    expect(again.schema.sidebar.pages).toEqual([...SIDEBAR_PAGES]);
    expect(again.presets.sidebar[1]!.layout).toEqual(createSidebarPreset("minimal"));
  });
});

describe("version-safe layout export and import", () => {
  it("round-trips both kinds and every preset through the versioned document, as an object and as JSON text", () => {
    for (const id of LAYOUT_PRESET_IDS) {
      const sidebar = createSidebarPreset(id);
      const sidebarDocument = exportLayout("sidebar", sidebar);
      expect(sidebarDocument).toEqual({ format: "solum-layout", formatVersion: 1, kind: "sidebar", layout: sidebar });
      expect(validateLayoutImport("sidebar", sidebarDocument)).toEqual(sidebar);
      expect(validateLayoutImport("sidebar", serializeLayoutExport("sidebar", sidebar))).toEqual(sidebar);
      expect(validateLayoutImport("sidebar", JSON.stringify(sidebarDocument))).toEqual(sidebar);

      const dashboard = createDashboardPreset(id);
      const dashboardDocument = exportLayout("dashboard", dashboard);
      expect(dashboardDocument).toEqual({ format: "solum-layout", formatVersion: 1, kind: "dashboard", layout: dashboard });
      expect(validateLayoutImport("dashboard", dashboardDocument)).toEqual(dashboard);
      expect(validateLayoutImport("dashboard", serializeLayoutExport("dashboard", dashboard))).toEqual(dashboard);
    }
  });

  it("round-trips an edited layout and drops nothing the editor stored", () => {
    const sidebar = editedSidebar();
    expect(validateLayoutImport("sidebar", serializeLayoutExport("sidebar", sidebar))).toEqual(sidebar);
    const dashboard = editedDashboard();
    expect(validateLayoutImport("dashboard", serializeLayoutExport("dashboard", dashboard))).toEqual(dashboard);
    // Exporting writes canonical JSON, so the same layout always exports to the same text.
    expect(serializeLayoutExport("sidebar", sidebar)).toBe(JSON.stringify(exportLayout("sidebar", readSidebarLayout(sidebar))));
    expect(serializeLayoutExport("dashboard", dashboard)).toBe(JSON.stringify(exportLayout("dashboard", readDashboardLayout(dashboard))));
  });

  it("accepts a hidden protected sidebar page and a hidden live-activity card", () => {
    const hiddenSidebar = setSidebarItemHidden(createDefaultSidebarLayout(), "page:home", true);
    expect(validateLayoutImport("sidebar", serializeLayoutExport("sidebar", hiddenSidebar))).toEqual(hiddenSidebar);
    const hiddenDashboard = setDashboardCardHidden(createDefaultDashboardLayout(), DASHBOARD_ANCHOR_KIND, true);
    expect(validateLayoutImport("dashboard", serializeLayoutExport("dashboard", hiddenDashboard))).toEqual(hiddenDashboard);
  });

  it("refuses an unknown key anywhere in the document or the layout", () => {
    const sidebarDocument = exportLayout("sidebar", createDefaultSidebarLayout());
    const sidebar = sidebarDocument.layout as SidebarLayout;
    const sidebarWith = (layout: unknown) => JSON.parse(JSON.stringify({ ...sidebarDocument, layout })) as unknown;
    const section = sidebar.sections[0]!;
    const item = section.items[0]!;
    const cases: [string, unknown, RegExp][] = [
      ["document key", { ...sidebarDocument, exportedAt: "2026-12-30" }, /layout export has an unknown key "exportedAt"/],
      ["layout key", sidebarWith({ ...sidebar, extra: true }), /sidebar layout has an unknown key "extra"/],
      ["section key", sidebarWith({ ...sidebar, sections: [{ ...section, color: "red" }, ...sidebar.sections.slice(1)] }), /sections\[0\] has an unknown key "color"/],
      ["item key", sidebarWith({ ...sidebar, sections: [{ ...section, items: [{ ...item, note: "x" }, ...section.items.slice(1)] }, ...sidebar.sections.slice(1)] }), /items\[0\] has an unknown key "note"/],
      ["target key", sidebarWith({ ...sidebar, sections: [{ ...section, items: [{ ...item, target: { kind: "page", page: "home", query: "x" } }, ...section.items.slice(1)] }, ...sidebar.sections.slice(1)] }), /target has an unknown key "query"/],
    ];
    for (const [label, raw, pattern] of cases) expect(() => validateLayoutImport("sidebar", raw), label).toThrow(pattern);

    const dashboardDocument = exportLayout("dashboard", createDefaultDashboardLayout());
    const dashboard = dashboardDocument.layout as DashboardLayout;
    const dashboardWith = (layout: unknown) => ({ ...dashboardDocument, layout });
    const card = dashboard.cards[0]!;
    const dashboardCases: [string, unknown, RegExp][] = [
      ["layout key", dashboardWith({ ...dashboard, columns: 6 }), /dashboard layout has an unknown key "columns"/],
      ["card key", dashboardWith({ ...dashboard, cards: [{ ...card, color: "blue" }, ...dashboard.cards.slice(1)] }), /cards\[0\] has an unknown key "color"/],
      ["place key", dashboardWith({ ...dashboard, cards: [{ ...card, place: { x: 0, width: 1, y: 3 } }, ...dashboard.cards.slice(1)] }), /cards\[0\]\.place has an unknown key "y"/],
      ["chat key", dashboardWith({ ...dashboard, chat: { ...dashboard.chat, pinned: true } }), /dashboard layout chat has an unknown key "pinned"/],
    ];
    for (const [label, raw, pattern] of dashboardCases) expect(() => validateLayoutImport("dashboard", raw), label).toThrow(pattern);
  });

  it("refuses another format, another export version, the other kind and a layout version this build does not know", () => {
    const sidebar = exportLayout("sidebar", createDefaultSidebarLayout());
    expect(() => validateLayoutImport("sidebar", { ...sidebar, format: "something-else" })).toThrow(/format "solum-layout"/);
    expect(() => validateLayoutImport("sidebar", { ...sidebar, formatVersion: 2 })).toThrow(/formatVersion 1/);
    expect(() => validateLayoutImport("dashboard", serializeLayoutExport("sidebar", createDefaultSidebarLayout()))).toThrow(/kind "dashboard" is needed/);
    expect(() => validateLayoutImport("sidebar", { ...sidebar, layout: { ...sidebar.layout, version: 2 } })).toThrow(/must have version 1/);
    const dashboard = exportLayout("dashboard", createDefaultDashboardLayout());
    expect(() => validateLayoutImport("dashboard", { ...dashboard, layout: { ...dashboard.layout, version: 99 } })).toThrow(/must have version 1/);
    expect(() => validateLayoutImport("sidebar", serializeLayoutExport("dashboard", createDefaultDashboardLayout()))).toThrow(/kind "sidebar" is needed/);
  });

  it("refuses text over the size limit, invalid JSON and values that are not an export document", () => {
    const tooBig = `${" ".repeat(LAYOUT_IMPORT_MAX_BYTES + 1)}`;
    expect(() => validateLayoutImport("sidebar", tooBig)).toThrow(`at most ${LAYOUT_IMPORT_MAX_BYTES} bytes`);
    expect(() => validateLayoutImport("dashboard", tooBig)).toThrow(`at most ${LAYOUT_IMPORT_MAX_BYTES} bytes`);
    // A document right at a text size the limit allows is read, not refused for its size.
    const padded = ` ${serializeLayoutExport("sidebar", createDefaultSidebarLayout())} `;
    expect(validateLayoutImport("sidebar", padded)).toEqual(createDefaultSidebarLayout());
    expect(() => validateLayoutImport("sidebar", "{not json")).toThrow(/must be valid JSON/);
    expect(() => validateLayoutImport("sidebar", "[]")).toThrow(/must be an object/);
    expect(() => validateLayoutImport("dashboard", null)).toThrow(/must be an object/);
    expect(() => validateLayoutImport("dashboard", 42)).toThrow(/must be an object/);
  });

  it("refuses a sidebar that lost a protected page and a dashboard that lost its live-activity card", () => {
    for (const page of SIDEBAR_PROTECTED_PAGES) {
      expect(() => exportLayout("sidebar", sidebarWithout(page)), page).toThrow(`protected pages: ${page}`);
      const document = { ...exportLayout("sidebar", createDefaultSidebarLayout()), layout: sidebarWithout(page) };
      expect(() => validateLayoutImport("sidebar", document), page).toThrow(`protected pages: ${page}`);
    }
    expect(() => exportLayout("dashboard", dashboardWithoutAnchor())).toThrow(`must keep the ${DASHBOARD_ANCHOR_KIND} card`);
    const document = { ...exportLayout("dashboard", createDefaultDashboardLayout()), layout: dashboardWithoutAnchor() };
    expect(() => validateLayoutImport("dashboard", document)).toThrow(`must keep the ${DASHBOARD_ANCHOR_KIND} card`);
  });

  it("refuses what the strict readers refuse: an unknown target kind, duplicates and over-limit shapes", () => {
    const sidebarDocument = exportLayout("sidebar", createDefaultSidebarLayout());
    const base = sidebarDocument.layout as SidebarLayout;
    const withSections = (sections: unknown) => ({ ...sidebarDocument, layout: { version: 1, sections } });
    expect(() => validateLayoutImport("sidebar", withSections([{ id: "workspace", items: [{ id: "x", target: { kind: "weather" } }] }])))
      .toThrow(/kind must be one of/);
    expect(() => validateLayoutImport("sidebar", withSections([
      { id: "workspace", items: [{ id: "a", target: { kind: "page", page: "home" } }] },
      { id: "mine", name: "Mine", items: [{ id: "b", target: { kind: "page", page: "home" } }] },
    ]))).toThrow(/already has an item for page:home/);
    expect(() => validateLayoutImport("sidebar", withSections([]))).toThrow(/at least one section/);
    expect(() => validateLayoutImport("sidebar", { ...sidebarDocument, layout: { ...base, sections: [...base.sections, ...Array.from({ length: 24 }, (_, i) => ({ id: `s${i}`, name: `S${i}`, items: [] }))] } }))
      .toThrow(/at most 24 sections/);

    const dashboardDocument = exportLayout("dashboard", createDefaultDashboardLayout());
    const dashboard = dashboardDocument.layout as DashboardLayout;
    const withCards = (cards: unknown) => ({ ...dashboardDocument, layout: { ...dashboard, cards } });
    expect(() => validateLayoutImport("dashboard", withCards([{ id: "x", kind: "weather" }]))).toThrow(/kind must be one of/);
    expect(() => validateLayoutImport("dashboard", withCards(dashboard.cards.map((card) => ({ ...card, span: 9 }))))).toThrow(/span must be a whole number from 1 to 4/);
    expect(() => validateLayoutImport("dashboard", { ...dashboardDocument, layout: { ...dashboard, chat: { mode: "collapsed", width: 5000 } } }))
      .toThrow(/width must be a whole number from 320 to 720/);
  });

  it("refuses an unknown kind on export and import as well", () => {
    expect(() => exportLayout("other" as LayoutKind, createDefaultSidebarLayout())).toThrow(/layout kind must be one of/);
    expect(() => validateLayoutImport("other" as LayoutKind, serializeLayoutExport("sidebar", createDefaultSidebarLayout()))).toThrow(/layout kind must be one of/);
  });
});

describe("the narrow order of a dashboard", () => {
  it("goes through an export and import with the places of the cards, and a broken one is refused", () => {
    const layout = placeDashboardCards(moveDashboardCard(createDefaultDashboardLayout(), "usage", 0, "narrow"), [{ id: "notes", x: 0.1, width: 0.35, height: 90 }]);
    const document = exportLayout("dashboard", layout);
    expect(validateLayoutImport("dashboard", JSON.parse(JSON.stringify(document)))).toEqual(layout);
    expect(() => validateLayoutImport("dashboard", { ...document, layout: { ...layout, narrowOrder: "usage" } })).toThrow(/narrowOrder must be a list/);
    expect(() => validateLayoutImport("dashboard", { ...document, layout: { ...layout, narrowOrder: "usage" } })).not.toThrow(/unknown key/);
  });
});
