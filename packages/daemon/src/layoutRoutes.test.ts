import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  addDashboardCard, addSidebarItem, createDashboardPreset, createDefaultDashboardLayout, createDefaultSidebarLayout,
  createSidebarPreset, DASHBOARD_ANCHOR_KIND, LAYOUT_PRESET_IDS, layoutPresetCatalog, renameSidebarItem,
  serializeDashboardLayout, serializeSidebarLayout, setChatPanelMode, setChatPanelWidth, setDashboardCardHidden,
  setSidebarItemHidden, setSidebarSectionCollapsed, SIDEBAR_PROTECTED_PAGES,
  type DashboardLayout, type SidebarLayout, type SidebarPage,
} from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-layouts-api-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

async function ok(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const { status, data } = await call(method, route, body, headers);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}

const rows = () => ctx.db.sqlite.prepare("SELECT key, layout, updated_at FROM workspace_layouts ORDER BY key").all() as
  { key: string; layout: string; updated_at: string }[];
/** The header of the user's app that a reset needs. */
const ASKED = { "X-Solum-Request": "1" };
/** Every audit entry recorded for a layout reset, newest first. */
const resetAudit = () => ctx.db.listAudit({ limit: 200 }).filter((entry) => entry.target.startsWith("workspace layout "));
const rowOf = (key: string) => rows().find((row) => row.key === key);
const writeRaw = (key: string, layout: string) =>
  ctx.db.sqlite.prepare("INSERT INTO workspace_layouts (key, layout, updated_at) VALUES (?, ?, ?)").run(key, layout, "2026-12-29T00:00:00.000Z");

/** The default sidebar without one protected page, as a caller trying to remove it would send it. */
const sidebarWithout = (page: SidebarPage): SidebarLayout => {
  const layout = createDefaultSidebarLayout();
  layout.sections = layout.sections.map((section) =>
    ({ ...section, items: section.items.filter((item) => !(item.target.kind === "page" && item.target.page === page)) }));
  return layout;
};

const editedSidebar = (): SidebarLayout => {
  let layout = createDefaultSidebarLayout();
  layout = addSidebarItem(layout, { target: { kind: "link", url: "https://example.com/docs" }, label: "Docs", pinned: true, sectionId: "workspace" });
  layout = renameSidebarItem(layout, "page:search", "Find");
  layout = setSidebarItemHidden(layout, "page:usage", true);
  return setSidebarSectionCollapsed(layout, "automation", true);
};

const editedDashboard = (): DashboardLayout => {
  let layout = createDefaultDashboardLayout();
  layout = addDashboardCard(layout, { kind: "onedb-board", boardId: "board-1", label: "Inbox board", span: 4 });
  layout = setDashboardCardHidden(layout, "usage", true);
  layout = setChatPanelWidth(layout, 480);
  return setChatPanelMode(layout, "side");
};

const dashboardWithoutAnchor = (): DashboardLayout => {
  const layout = createDefaultDashboardLayout();
  return { ...layout, cards: layout.cards.filter((card) => card.kind !== DASHBOARD_ANCHOR_KIND) };
};

describe("workspace layout API (#518 sidebar, #519 dashboard)", () => {
  it("starts both layouts on their defaults, with nothing stored", async () => {
    const sidebar = await ok("GET", "/api/layouts/sidebar");
    expect(sidebar).toEqual({ layout: createDefaultSidebarLayout(), usedDefault: true, repaired: false, ignored: 0, updatedAt: null });
    const dashboard = await ok("GET", "/api/layouts/dashboard");
    expect(dashboard).toEqual({ layout: createDefaultDashboardLayout(), usedDefault: true, repaired: false, ignored: 0, updatedAt: null });
    expect(rows()).toEqual([]);
  });

  it("saves an edited sidebar with PUT, returns it on GET, and stores canonical JSON", async () => {
    const layout = editedSidebar();
    const saved = await ok("PUT", "/api/layouts/sidebar", layout);
    expect(saved.layout).toEqual(layout);
    expect(saved).toMatchObject({ usedDefault: false, repaired: false, ignored: 0 });
    expect(typeof saved.updatedAt).toBe("string");
    expect(Number.isNaN(Date.parse(saved.updatedAt))).toBe(false);
    expect(rowOf("sidebar")).toEqual({ key: "sidebar", layout: serializeSidebarLayout(layout), updated_at: saved.updatedAt });
    expect(await ok("GET", "/api/layouts/sidebar")).toEqual(saved);
    // Saving again replaces the one row.
    const again = await ok("PUT", "/api/layouts/sidebar", createDefaultSidebarLayout());
    expect(rows().filter((row) => row.key === "sidebar")).toHaveLength(1);
    expect(await ok("GET", "/api/layouts/sidebar")).toEqual(again);
  });

  it("refuses with 400, and saves nothing, a sidebar that is not a valid layout or has another version", async () => {
    const before = await ok("PUT", "/api/layouts/sidebar", editedSidebar());
    const invalid: [string, unknown][] = [
      ["not an object", "sidebar"],
      ["a list", []],
      ["wrong version", { ...createDefaultSidebarLayout(), version: 2 }],
      ["no sections", { version: 1, sections: [] }],
      ["unknown target kind", { version: 1, sections: [{ id: "workspace", items: [{ id: "x", target: { kind: "weather" } }] }] }],
      ["a javascript link", { version: 1, sections: [{ id: "workspace", name: "Mine", items: [{ id: "x", target: { kind: "link", url: "javascript:alert(1)" } }] }] }],
      ["duplicated targets", { version: 1, sections: [
        { id: "workspace", items: [{ id: "a", target: { kind: "page", page: "home" } }] },
        { id: "mine", name: "Mine", items: [{ id: "b", target: { kind: "page", page: "home" } }] },
      ] }],
    ];
    for (const [label, body] of invalid) {
      const { status, data } = await call("PUT", "/api/layouts/sidebar", body);
      expect(status, label).toBe(400);
      expect(typeof data.error, label).toBe("string");
      expect(rowOf("sidebar")).toEqual({ key: "sidebar", layout: serializeSidebarLayout(before.layout), updated_at: before.updatedAt });
    }
    expect(await ok("GET", "/api/layouts/sidebar")).toEqual(before);
  });

  it("refuses with 400 a sidebar that removes a protected page (Home, Connections, Security) and saves nothing", async () => {
    const before = await ok("PUT", "/api/layouts/sidebar", editedSidebar());
    for (const page of SIDEBAR_PROTECTED_PAGES) {
      const { status, data } = await call("PUT", "/api/layouts/sidebar", sidebarWithout(page));
      expect(status, page).toBe(400);
      expect(data.error, page).toContain(`protected pages: ${page}`);
      expect(rowOf("sidebar")).toEqual({ key: "sidebar", layout: serializeSidebarLayout(before.layout), updated_at: before.updatedAt });
    }
    expect(await ok("GET", "/api/layouts/sidebar")).toEqual(before);
    // A hidden protected page is kept in the layout, so the same action succeeds.
    const hidden = setSidebarItemHidden(createDefaultSidebarLayout(), "page:home", true);
    expect((await ok("PUT", "/api/layouts/sidebar", hidden)).layout).toEqual(hidden);
  });

  it("saves an edited dashboard with PUT and returns it on GET", async () => {
    const layout = editedDashboard();
    const saved = await ok("PUT", "/api/layouts/dashboard", layout);
    expect(saved.layout).toEqual(layout);
    expect(saved).toMatchObject({ usedDefault: false, repaired: false, ignored: 0 });
    expect(rowOf("dashboard")).toEqual({ key: "dashboard", layout: serializeDashboardLayout(layout), updated_at: saved.updatedAt });
    expect(await ok("GET", "/api/layouts/dashboard")).toEqual(saved);
  });

  it("refuses with 400, and saves nothing, a dashboard that is not valid or removes the live-activity card", async () => {
    const before = await ok("PUT", "/api/layouts/dashboard", editedDashboard());
    const base = createDefaultDashboardLayout();
    const invalid: [string, unknown][] = [
      ["not an object", "dashboard"],
      ["wrong version", { ...base, version: 2 }],
      ["no cards", { ...base, cards: [] }],
      ["no chat panel", { version: 1, cards: base.cards }],
      ["chat width out of range", { ...base, chat: { mode: "collapsed", width: 5000 } }],
      ["span outside the grid", { ...base, cards: base.cards.map((card, i) => (i === 1 ? { ...card, span: 9 } : card)) }],
      ["no live-activity card", dashboardWithoutAnchor()],
    ];
    for (const [label, body] of invalid) {
      const { status, data } = await call("PUT", "/api/layouts/dashboard", body);
      expect(status, label).toBe(400);
      expect(typeof data.error, label).toBe("string");
      expect(rowOf("dashboard")).toEqual({ key: "dashboard", layout: serializeDashboardLayout(before.layout), updated_at: before.updatedAt });
    }
    expect((await call("PUT", "/api/layouts/dashboard", dashboardWithoutAnchor())).data.error)
      .toContain(`must keep the ${DASHBOARD_ANCHOR_KIND} card`);
    expect(await ok("GET", "/api/layouts/dashboard")).toEqual(before);
    // A hidden live-activity card stays in the layout, so it is accepted.
    const hidden = setDashboardCardHidden(createDefaultDashboardLayout(), DASHBOARD_ANCHOR_KIND, true);
    expect((await ok("PUT", "/api/layouts/dashboard", hidden)).layout).toEqual(hidden);
  });

  it("resets one layout with DELETE without touching the other", async () => {
    await ok("PUT", "/api/layouts/sidebar", editedSidebar());
    await ok("PUT", "/api/layouts/dashboard", editedDashboard());

    const resetSidebar = await ok("DELETE", "/api/layouts/sidebar");
    expect(resetSidebar).toEqual({ layout: createDefaultSidebarLayout(), usedDefault: true, repaired: false, ignored: 0, updatedAt: null });
    expect(rows().map((row) => row.key)).toEqual(["dashboard"]);
    expect(await ok("GET", "/api/layouts/sidebar")).toEqual(resetSidebar);
    // Resetting again is not an error and changes nothing.
    expect(await ok("DELETE", "/api/layouts/sidebar")).toEqual(resetSidebar);
    expect((await ok("GET", "/api/layouts/dashboard")).layout).toEqual(editedDashboard());

    const resetDashboard = await ok("DELETE", "/api/layouts/dashboard");
    expect(resetDashboard).toEqual({ layout: createDefaultDashboardLayout(), usedDefault: true, repaired: false, ignored: 0, updatedAt: null });
    expect(rows()).toEqual([]);
    expect(await ok("GET", "/api/layouts/dashboard")).toEqual(resetDashboard);
  });

  it("returns a stored layout restored safely, with repair metadata, instead of failing", async () => {
    // The table is made the first time the API needs it.
    await ok("GET", "/api/layouts/sidebar");
    await ok("GET", "/api/layouts/dashboard");
    // Sidebar: a protected page left out, an unknown target kind, and a label over the limit.
    const sidebar = createDefaultSidebarLayout();
    sidebar.sections[0]!.items = sidebar.sections[0]!.items.filter((item) => !(item.target.kind === "page" && item.target.page === "home"));
    sidebar.sections[0]!.items.push({ id: "bad", target: { kind: "page", page: "nowhere" } } as never);
    sidebar.sections[0]!.items.push({ id: "link-1", target: { kind: "link", url: "https://example.com/" }, label: "x".repeat(120) });
    writeRaw("sidebar", JSON.stringify(sidebar));

    const read = await ok("GET", "/api/layouts/sidebar");
    expect(read.usedDefault).toBe(false);
    expect(read.repaired).toBe(true);
    expect(read.ignored).toBe(1);
    expect(read.updatedAt).toBe("2026-12-29T00:00:00.000Z");
    expect(read.layout.sections.flatMap((s: { items: { target: { kind: string; page?: string } }[] }) => s.items)
      .some((item: { target: { kind: string; page?: string } }) => item.target.kind === "page" && item.target.page === "home")).toBe(true);
    // A read does not rewrite the stored row.
    expect(rowOf("sidebar")!.layout).toBe(JSON.stringify(sidebar));

    // Dashboard: the live-activity card left out and an unknown card kind.
    const dashboard = dashboardWithoutAnchor();
    dashboard.cards.push({ id: "mystery", kind: "weather" as never });
    writeRaw("dashboard", JSON.stringify(dashboard));
    const readDashboard = await ok("GET", "/api/layouts/dashboard");
    expect(readDashboard).toMatchObject({ usedDefault: false, repaired: true, ignored: 1, updatedAt: "2026-12-29T00:00:00.000Z" });
    expect(readDashboard.layout.cards[0]).toEqual({ id: DASHBOARD_ANCHOR_KIND, kind: DASHBOARD_ANCHOR_KIND });
  });

  it("falls back to the default layout with usedDefault and repaired when the stored text is not readable", async () => {
    await ok("GET", "/api/layouts/sidebar");
    await ok("GET", "/api/layouts/dashboard");
    writeRaw("sidebar", "{not json");
    writeRaw("dashboard", JSON.stringify({ version: 99, cards: [] }));
    expect(await ok("GET", "/api/layouts/sidebar")).toEqual({
      layout: createDefaultSidebarLayout(), usedDefault: true, repaired: true, ignored: 0, updatedAt: "2026-12-29T00:00:00.000Z",
    });
    expect(await ok("GET", "/api/layouts/dashboard")).toEqual({
      layout: createDefaultDashboardLayout(), usedDefault: true, repaired: true, ignored: 0, updatedAt: "2026-12-29T00:00:00.000Z",
    });
    // Saving a valid layout replaces the unreadable one.
    await ok("PUT", "/api/layouts/sidebar", createDefaultSidebarLayout());
    expect((await ok("GET", "/api/layouts/sidebar")).usedDefault).toBe(false);
  });

  it("answers 405 to another method and 404 to an unknown layout path", async () => {
    expect((await call("POST", "/api/layouts/sidebar", createDefaultSidebarLayout())).status).toBe(405);
    expect((await call("PATCH", "/api/layouts/dashboard", createDefaultDashboardLayout())).status).toBe(405);
    expect((await call("DELETE", "/api/layouts/presets")).status).toBe(405);
    expect((await call("GET", "/api/layouts/sidebar/reset")).status).toBe(405);
    expect((await call("GET", "/api/layouts/other")).status).toBe(404);
  });
});

describe("built-in layout presets and reset API (#518, #519 Slice 3)", () => {
  it("lists the built-in presets and both schemas on GET /api/layouts/presets, read-only", async () => {
    await ok("PUT", "/api/layouts/sidebar", editedSidebar());
    const stored = rows();
    const presets = await ok("GET", "/api/layouts/presets");
    expect(presets).toEqual(layoutPresetCatalog());
    expect(presets.presets.sidebar.map((preset: { id: string }) => preset.id)).toEqual([...LAYOUT_PRESET_IDS]);
    expect(presets.presets.dashboard.map((preset: { id: string }) => preset.id)).toEqual([...LAYOUT_PRESET_IDS]);
    expect(presets.presets.sidebar[1].layout).toEqual(createSidebarPreset("minimal"));
    expect(presets.presets.dashboard[2].layout).toEqual(createDashboardPreset("focus"));
    expect(presets.schema.sidebar.version).toBe(1);
    expect(presets.schema.dashboard.anchorCard).toBe(DASHBOARD_ANCHOR_KIND);
    expect(presets.schema.export).toMatchObject({ format: "solum-layout", formatVersion: 1 });
    // A read never changes what is stored and leaves nothing in the audit log.
    expect(rows()).toEqual(stored);
    expect(resetAudit()).toEqual([]);
    expect((await ok("GET", "/api/layouts/sidebar")).layout).toEqual(editedSidebar());
  });

  it("refuses a reset without X-Solum-Request: 1 with 403 and changes nothing", async () => {
    await ok("PUT", "/api/layouts/sidebar", editedSidebar());
    await ok("PUT", "/api/layouts/dashboard", editedDashboard());
    const stored = rows();
    for (const route of ["/api/layouts/sidebar/reset", "/api/layouts/dashboard/reset"]) {
      const { status, data } = await call("POST", route, { presetId: "minimal" });
      expect(status, route).toBe(403);
      expect(data.error, route).toContain("X-Solum-Request: 1");
    }
    expect(rows()).toEqual(stored);
    expect(resetAudit()).toEqual([]);
  });

  it("refuses an unknown kind, preset id or body field with 400 and changes nothing", async () => {
    await ok("PUT", "/api/layouts/sidebar", editedSidebar());
    const stored = rows();
    const bad: [string, string, unknown][] = [
      ["unknown kind", "/api/layouts/other/reset", { presetId: "minimal" }],
      ["unknown preset", "/api/layouts/sidebar/reset", { presetId: "custom" }],
      ["preset of the wrong spelling", "/api/layouts/dashboard/reset", { presetId: "Default" }],
      ["unknown body field", "/api/layouts/sidebar/reset", { preset: "minimal" }],
      ["preset id and another field", "/api/layouts/dashboard/reset", { presetId: "focus", extra: true }],
    ];
    for (const [label, route, body] of bad) {
      const { status, data } = await call("POST", route, body, ASKED);
      expect(status, label).toBe(400);
      expect(typeof data.error, label).toBe("string");
    }
    expect(rows()).toEqual(stored);
    expect(resetAudit()).toEqual([]);
  });

  it("resets one layout to a built-in preset and audits the kind and preset id only", async () => {
    await ok("PUT", "/api/layouts/dashboard", editedDashboard());
    const res = await call("POST", "/api/layouts/sidebar/reset", { presetId: "minimal" }, ASKED);
    expect(res.status, JSON.stringify(res.data)).toBe(200);
    expect(res.data).toMatchObject({ kind: "sidebar", presetId: "minimal", usedDefault: false, repaired: false, ignored: 0 });
    expect(res.data.layout).toEqual(createSidebarPreset("minimal"));
    expect(typeof res.data.updatedAt).toBe("string");
    expect(rowOf("sidebar")).toEqual({ key: "sidebar", layout: serializeSidebarLayout(createSidebarPreset("minimal")), updated_at: res.data.updatedAt });
    // The other layout is untouched, and a read returns what the reset stored.
    expect((await ok("GET", "/api/layouts/dashboard")).layout).toEqual(editedDashboard());
    expect(await ok("GET", "/api/layouts/sidebar")).toEqual({
      layout: createSidebarPreset("minimal"), usedDefault: false, repaired: false, ignored: 0, updatedAt: res.data.updatedAt,
    });

    const audit = resetAudit();
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      allowed: true, action: "settings_change", provenance: "user_direct", actor: "desktop_ui",
      target: "workspace layout sidebar reset to minimal",
    });
    // Nothing of the layout itself is written to the audit log.
    expect(audit[0]!.target).not.toContain("page:");
    expect(audit[0]!.target).not.toContain("sections");
  });

  it("resets the dashboard to the focus preset and the sidebar to the default by removing the stored row", async () => {
    await ok("PUT", "/api/layouts/sidebar", editedSidebar());
    await ok("PUT", "/api/layouts/dashboard", editedDashboard());

    const focus = await ok("POST", "/api/layouts/dashboard/reset", { presetId: "focus" }, ASKED);
    expect(focus).toMatchObject({ kind: "dashboard", presetId: "focus", usedDefault: false, repaired: false, ignored: 0 });
    expect(focus.layout).toEqual(createDashboardPreset("focus"));
    expect(rowOf("dashboard")).toEqual({ key: "dashboard", layout: serializeDashboardLayout(createDashboardPreset("focus")), updated_at: focus.updatedAt });
    expect((await ok("GET", "/api/layouts/sidebar")).layout).toEqual(editedSidebar());

    // A reset with no preset (or presetId "default"): the stored row is removed and the default applies again.
    const defaulted = await ok("POST", "/api/layouts/sidebar/reset", {}, ASKED);
    expect(defaulted).toEqual({ kind: "sidebar", presetId: "default", layout: createDefaultSidebarLayout(), usedDefault: true, repaired: false, ignored: 0, updatedAt: null });
    expect(rowOf("sidebar")).toBeUndefined();

    const resetAgain = await ok("POST", "/api/layouts/sidebar/reset", { presetId: "default" }, ASKED);
    expect(resetAgain).toMatchObject({ kind: "sidebar", presetId: "default", layout: createDefaultSidebarLayout(), usedDefault: true, updatedAt: null });
    // Resetting the sidebar left the dashboard's focus preset stored.
    expect(rows().map((row) => row.key)).toEqual(["dashboard"]);
    expect((await ok("GET", "/api/layouts/dashboard")).layout).toEqual(createDashboardPreset("focus"));

    const audit = resetAudit();
    expect(audit.map((entry) => entry.target)).toEqual([
      "workspace layout sidebar reset to default",
      "workspace layout sidebar reset to default",
      "workspace layout dashboard reset to focus",
    ]);
    expect(audit.every((entry) => entry.provenance === "user_direct" && entry.allowed && entry.action === "settings_change")).toBe(true);
  });

  it("stores a preset and returns it with the store's metadata, and resetting to a preset twice stores it once", async () => {
    const first = await ok("POST", "/api/layouts/dashboard/reset", { presetId: "minimal" }, ASKED);
    expect(first.layout).toEqual(createDashboardPreset("minimal"));
    expect(first.layout.cards).toEqual([{ id: DASHBOARD_ANCHOR_KIND, kind: DASHBOARD_ANCHOR_KIND, span: 4 }]);
    const second = await ok("POST", "/api/layouts/dashboard/reset", { presetId: "minimal" }, ASKED);
    expect(second.layout).toEqual(first.layout);
    expect(rows().filter((row) => row.key === "dashboard")).toHaveLength(1);
    expect(rowOf("dashboard")).toEqual({ key: "dashboard", layout: serializeDashboardLayout(first.layout), updated_at: second.updatedAt });
    // Resetting a kind to a preset also resets the other stored layout only when that kind is named.
    expect(rowOf("sidebar")).toBeUndefined();
  });
});
