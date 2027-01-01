import {
  assertExecutionAllowed, assertNotIncognito, checkedWidget, completeDashboardLayout, MadeWidgets, matchWidget, sameWidgetContents, setDashboardCardHidden,
  createDashboardPreset, createSidebarPreset, exportLayout, isLayoutKind, LAYOUT_KINDS,
  LAYOUT_PRESET_IDS, layoutPresetCatalog, readStoredDashboardLayout, readStoredSidebarLayout, validateLayoutImport, WorkspaceLayoutStore,
  type DashboardLayout, type LayoutExportDocument, type LayoutPresetId, type OneDb, type SidebarLayout,
  type WorkspaceLayoutEntry,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import { InputError, optEnum, optString, type Input } from "./validate.js";

/**
 * The daemon's part of the workspace layouts (#518 sidebar, #519 landing dashboard): the stored layout of this
 * workspace in `workspace_layouts` (`layoutStore.ts`), and the REST API the desktop app reads, saves and resets them
 * with. The layouts themselves, their strict validation and their safe restore are the pure core of
 * `sidebarLayout.ts` and `dashboardLayout.ts`.
 *
 * - `GET /api/layouts/sidebar` and `GET /api/layouts/dashboard` return the stored layout after a safe restore, with
 *   `usedDefault`, `repaired`, `ignored` and `updatedAt`. A read never writes: it creates neither a row nor the
 *   `workspace_layouts` table itself, so a workspace that never saved a layout has the default one and no table.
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
 * - `GET /api/layouts/:kind/export` (Slice 4) returns the stored layout of one kind (the default when nothing is stored
 *   or the stored value cannot be read) as one versioned export document `{ format: "solum-layout", formatVersion: 1,
 *   kind, layout }` (`exportLayout`). Read-only: nothing is stored, changed or audited; an unknown kind is 400.
 * - `POST /api/layouts/:kind/import` (Slice 4) reads one such document sent as the JSON body strictly through
 *   `validateLayoutImport` and stores its clean layout as the kind's new layout. It needs `X-Solum-Request: 1` (403
 *   without it), refuses anything `validateLayoutImport` refuses with 400 and changes nothing, and on success goes
 *   through the `settings_change` gate as the user's own (`user_direct`), audited as `workspace layout <kind>
 *   imported` — never the layout. The other kind is untouched.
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

/**
 * The stored sidebar layout, restored safely: the default with `usedDefault` when nothing is stored or it is unreadable.
 * It is read without coming near the store, so a read of a workspace that never saved a layout creates no table and
 * leaves nothing on disk — the one thing a read may not do while Solum is incognito.
 */
export function getSidebarLayout({ ctx }: LayoutCall): WorkspaceLayoutEntry<SidebarLayout> {
  return readStoredSidebarLayout(ctx.db);
}

/** Saves the sidebar layout sent as the body. Invalid or protected-page-removing layouts are refused with 400 and nothing is saved. */
export function putSidebarLayout({ ctx, body }: LayoutCall): WorkspaceLayoutEntry<SidebarLayout> {
  return layoutStoreOf(ctx.db).setSidebar(body);
}

/** Resets the sidebar to its default layout by removing the stored row. */
export function resetSidebarLayout({ ctx }: LayoutCall): WorkspaceLayoutEntry<SidebarLayout> {
  return layoutStoreOf(ctx.db).resetSidebar();
}

/** The stored dashboard layout, restored safely: the default with `usedDefault` when nothing is stored or it is unreadable. Read only. */
export function getDashboardLayout({ ctx }: LayoutCall): WorkspaceLayoutEntry<DashboardLayout> {
  return readStoredDashboardLayout(ctx.db);
}

/** Saves the dashboard layout sent as the body. Invalid or live-activity-removing layouts are refused with 400 and nothing is saved. */
export function putDashboardLayout({ ctx, body, query, asked }: LayoutCall): WorkspaceLayoutEntry<DashboardLayout> {
  const show = optString(query, "show");
  // A proposal in another window can outlive intervening moves. Reveal just that card in the latest layout.
  if (show !== undefined) {
    if (!asked) throw new HttpError(403, "An explicit app request is required.");
    const widget = checkedWidget(body.widget), about = optString(body, "widgetId");
    return ctx.db.transaction(() => {
      assertNotIncognito(ctx.db);
      const layout = completeDashboardLayout(readStoredDashboardLayout(ctx.db).layout);
      const { card, saved } = matchWidget(widget, new MadeWidgets(ctx.db).list(), layout, about);
      if (card?.id !== show || saved?.id !== about || saved && (saved.updatedAt !== body.seen || !sameWidgetContents(widget, saved.widget)))
        throw new HttpError(409, "This widget has changed since you looked at it, so nothing was done. Look at it again.");
      return layoutStoreOf(ctx.db).setDashboard(setDashboardCardHidden(layout, show, false));
    });
  }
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

/**
 * `GET /api/layouts/:kind/export`: the stored layout of one kind, restored safely (the default when nothing is stored
 * or the stored value cannot be read), as one versioned export document `{ format: "solum-layout", formatVersion: 1,
 * kind, layout }` that `POST /api/layouts/:kind/import` accepts back. Read-only: the stored row is not rewritten, no
 * audit entry is written and no `X-Solum-Request` header is needed. An unknown kind is 400.
 */
export function exportWorkspaceLayout({ ctx, params }: LayoutCall): LayoutExportDocument<SidebarLayout | DashboardLayout> {
  const kind = params[0] ?? "";
  if (!isLayoutKind(kind)) throw new InputError(`The layout kind must be one of: ${LAYOUT_KINDS.join(", ")}.`);
  return kind === "sidebar" ? exportLayout("sidebar", readStoredSidebarLayout(ctx.db).layout) : exportLayout("dashboard", readStoredDashboardLayout(ctx.db).layout);
}

/**
 * `POST /api/layouts/:kind/import`: imports one exported layout document of the requested kind, sent as the JSON body
 * `{ format: "solum-layout", formatVersion: 1, kind, layout }`. Needs the `X-Solum-Request: 1` header of the user's
 * app (403 without it). The document goes through `validateLayoutImport(kind, ...)` strictly: an unknown key
 * anywhere, another format or formatVersion, a document of the other kind, text over 1 MiB, anything the strict
 * readers refuse, or a sidebar without a protected page / a dashboard without its live-activity card is 400 (a
 * TypeError) and nothing is stored. On success it goes through the `settings_change` gate as the user's own
 * (`user_direct`) and is audited as `workspace layout <kind> imported` — never the layout — before the clean layout
 * is stored as canonical JSON. The other kind is untouched.
 */
export function importWorkspaceLayout({ ctx, params, body, asked }: LayoutCall) {
  if (!asked) throw new HttpError(403, "Importing a workspace layout needs the header X-Solum-Request: 1.");
  const kind = params[0] ?? "";
  if (!isLayoutKind(kind)) throw new InputError(`The layout kind must be one of: ${LAYOUT_KINDS.join(", ")}.`);
  // The body is measured as canonical JSON text, so the core's 1 MiB limit applies to what is actually imported.
  const layout = validateLayoutImport(kind, JSON.stringify(body));
  assertExecutionAllowed(
    { action: "settings_change", target: `workspace layout ${kind} imported`, provenance: "user_direct", actor: UI_ACTOR },
    (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
  );
  const store = layoutStoreOf(ctx.db);
  const entry = kind === "sidebar" ? store.setSidebar(layout) : store.setDashboard(layout);
  return { kind, ...entry };
}
