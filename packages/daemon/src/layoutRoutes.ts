import {
  assertExecutionAllowed, createDashboardPreset, createSidebarPreset, isLayoutKind, LAYOUT_KINDS, LAYOUT_PRESET_IDS,
  layoutPresetCatalog, WorkspaceLayoutStore,
  type DashboardLayout, type LayoutPresetId, type OneDb, type SidebarLayout, type WorkspaceLayoutEntry,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import { InputError, optEnum, type Input } from "./validate.js";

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
 * - `GET /api/layouts/presets` (Slice 3) lists the built-in presets of both kinds (`default`, `minimal`, `focus`) with
 *   the layout each one applies, and the schema of both kinds (version, limits, allowed values, protected pages and the
 *   live-activity anchor). Read-only.
 * - `POST /api/layouts/:kind/reset` (Slice 3) resets one kind to the default (`presetId` missing or `default`: the
 *   stored row is removed) or to a built-in preset (`minimal`, `focus`: that preset's validated layout is stored). It
 *   needs the `X-Solum-Request: 1` header of the user's app (403 without it) and goes through the `settings_change`
 *   gate as the user's own (`user_direct`); the audit entry names the kind and preset id only, never the layout.
 *
 * Nothing here touches `settings.ts`, `types.ts`, the desktop views or the text catalogs.
 */

const UI_ACTOR = "desktop_ui";

interface LayoutCall {
  ctx: SolumContext;
  params: string[];
  query: Input;
  body: Input;
  /** The request has the `X-Solum-Request: 1` header of `startsPrograms`. */
  asked: boolean;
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

/**
 * `GET /api/layouts/presets`: the built-in presets of both layout kinds (`default`, `minimal`, `focus`) with their
 * metadata and the layout each one applies, plus the schema of both kinds (version, limits, allowed values, the
 * protected sidebar pages and the dashboard's live-activity anchor). Read-only: nothing is stored, changed or audited.
 */
export function listLayoutPresets() {
  return layoutPresetCatalog();
}

/**
 * `POST /api/layouts/:kind/reset`: resets the stored layout of one kind to its default (`presetId` missing or
 * `default`: the stored row is removed, so the default applies again) or to a built-in preset (`minimal` or `focus`:
 * the preset's layout is validated and stored). Needs the `X-Solum-Request: 1` header of the user's app (403 without
 * it) and goes through the `settings_change` gate as the user's own (`user_direct`), audited with the kind and preset
 * id only — never the layout. An unknown kind, preset id or body field is 400 and changes nothing.
 */
export function resetLayoutPreset({ ctx, params, body, asked }: LayoutCall) {
  if (!asked) throw new HttpError(403, "Resetting a workspace layout needs the header X-Solum-Request: 1.");
  const kind = params[0] ?? "";
  if (!isLayoutKind(kind)) throw new InputError(`The layout kind must be one of: ${LAYOUT_KINDS.join(", ")}.`);
  if (Object.keys(body).some((key) => key !== "presetId")) throw new InputError("A layout reset accepts only presetId.");
  const presetId: LayoutPresetId = optEnum(body, "presetId", LAYOUT_PRESET_IDS) ?? "default";
  assertExecutionAllowed(
    { action: "settings_change", target: `workspace layout ${kind} reset to ${presetId}`, provenance: "user_direct", actor: UI_ACTOR },
    (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
  );
  const store = layoutStoreOf(ctx.db);
  const entry = kind === "sidebar"
    ? (presetId === "default" ? store.resetSidebar() : store.setSidebar(createSidebarPreset(presetId)))
    : (presetId === "default" ? store.resetDashboard() : store.setDashboard(createDashboardPreset(presetId)));
  return { kind, presetId, ...entry };
}
