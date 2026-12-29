import {
  WorkspaceLayoutStore,
  type DashboardLayout, type OneDb, type SidebarLayout, type WorkspaceLayoutEntry,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import type { Input } from "./validate.js";

/**
 * The daemon's part of the workspace layouts (#518 sidebar, #519 landing dashboard): the stored layout of this
 * workspace in `workspace_layouts` (`layoutStore.ts`), and the REST API the desktop app reads, saves and resets them
 * with. The layouts themselves, their strict validation and their safe restore are the pure core of
 * `sidebarLayout.ts` and `dashboardLayout.ts`.
 *
 * - `GET /api/layouts/sidebar` and `GET /api/layouts/dashboard` return the stored layout after a safe restore, with
 *   `usedDefault`, `repaired`, `ignored` and `updatedAt`. A read never writes.
 * - `PUT` takes the layout itself as the JSON body and validates it strictly: a wrong shape or version, or a layout
 *   that leaves out a protected sidebar page (Home, Connections, Security) or the dashboard's live-activity card, is
 *   refused with 400 (a TypeError) and nothing is saved. The clean layout is stored as canonical JSON. A protected
 *   item may be hidden — it then stays in the layout.
 * - `DELETE` resets the layout: the stored row is removed and the default layout is returned.
 *
 * Nothing here touches `settings.ts`, `types.ts`, the desktop views or the text catalogs.
 */

interface LayoutCall {
  ctx: SolumContext;
  params: string[];
  query: Input;
  body: Input;
}

/** One store per workspace database: it creates `workspace_layouts` the first time the database needs it. */
const stores = new WeakMap<OneDb, WorkspaceLayoutStore>();
export function layoutStoreOf(db: OneDb): WorkspaceLayoutStore {
  let store = stores.get(db);
  if (!store) {
    store = new WorkspaceLayoutStore(db);
    stores.set(db, store);
  }
  return store;
}

/** The stored sidebar layout, restored safely: the default with `usedDefault` when nothing is stored or it is unreadable. */
export function getSidebarLayout({ ctx }: LayoutCall): WorkspaceLayoutEntry<SidebarLayout> {
  return layoutStoreOf(ctx.db).getSidebar();
}

/** Saves the sidebar layout sent as the body. Invalid or protected-page-removing layouts are refused with 400 and nothing is saved. */
export function putSidebarLayout({ ctx, body }: LayoutCall): WorkspaceLayoutEntry<SidebarLayout> {
  return layoutStoreOf(ctx.db).setSidebar(body);
}

/** Resets the sidebar to its default layout by removing the stored row. */
export function resetSidebarLayout({ ctx }: LayoutCall): WorkspaceLayoutEntry<SidebarLayout> {
  return layoutStoreOf(ctx.db).resetSidebar();
}

/** The stored dashboard layout, restored safely: the default with `usedDefault` when nothing is stored or it is unreadable. */
export function getDashboardLayout({ ctx }: LayoutCall): WorkspaceLayoutEntry<DashboardLayout> {
  return layoutStoreOf(ctx.db).getDashboard();
}

/** Saves the dashboard layout sent as the body. Invalid or live-activity-removing layouts are refused with 400 and nothing is saved. */
export function putDashboardLayout({ ctx, body }: LayoutCall): WorkspaceLayoutEntry<DashboardLayout> {
  return layoutStoreOf(ctx.db).setDashboard(body);
}

/** Resets the dashboard to its default layout by removing the stored row. */
export function resetDashboardLayout({ ctx }: LayoutCall): WorkspaceLayoutEntry<DashboardLayout> {
  return layoutStoreOf(ctx.db).resetDashboard();
}
