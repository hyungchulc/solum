import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  addDashboardCard, addSidebarItem, createDefaultDashboardLayout, createDefaultSidebarLayout, DASHBOARD_ANCHOR_KIND,
  renameSidebarItem, serializeDashboardLayout, serializeSidebarLayout, setChatPanelMode, setChatPanelWidth,
  setDashboardCardHidden, setSidebarItemHidden, setSidebarSectionCollapsed, SIDEBAR_PROTECTED_PAGES,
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

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

async function ok(method: string, route: string, body?: unknown) {
  const { status, data } = await call(method, route, body);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}

const rows = () => ctx.db.sqlite.prepare("SELECT key, layout, updated_at FROM workspace_layouts ORDER BY key").all() as
  { key: string; layout: string; updated_at: string }[];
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

  it("answers 405 to another method and accepts only the six layout routes", async () => {
    expect((await call("POST", "/api/layouts/sidebar", createDefaultSidebarLayout())).status).toBe(405);
    expect((await call("PATCH", "/api/layouts/dashboard", createDefaultDashboardLayout())).status).toBe(405);
    expect((await call("GET", "/api/layouts/other")).status).toBe(404);
  });
});
