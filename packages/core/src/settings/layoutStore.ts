/**
 * Where a workspace keeps the person's sidebar layout (#518) and landing dashboard layout (#519).
 *
 * `sidebarLayout.ts` and `dashboardLayout.ts` hold the layouts themselves as pure values. This module is their one
 * place in One DB: one table, `workspace_layouts`, with one row per layout — `sidebar` and `dashboard` — each holding
 * the canonical JSON text of the layout and when it was last saved. Nothing here touches `settings.ts` or `types.ts`.
 *
 * Saving validates strictly with `readSidebarLayout` / `readDashboardLayout`: a wrong shape or version is refused, and
 * so is a layout that leaves out a protected sidebar page (Home, Connections, Security) or the dashboard's
 * live-activity card — a protected item may be hidden, never removed. Nothing is written when the check fails.
 * Reading never throws on a stored value: it is restored safely with `restoreSidebarLayout` / `restoreDashboardLayout`
 * and says what the restore did (`usedDefault`, `repaired`, `ignored`). The stored row is not rewritten by a read; the
 * next save stores the clean value. A reset removes the stored row, so the default layout applies again.
 *
 * The whole layout stays on this computer: it is not synced or exported (see `sync/contents.ts`,
 * `transfer/exportTables.ts`).
 */

import type { OneDb } from "../db/oneDb.js";
import {
  createDefaultDashboardLayout,
  DASHBOARD_ANCHOR_KIND,
  isDashboardAnchorCard,
  readDashboardLayout,
  restoreDashboardLayout,
  serializeDashboardLayout,
  type DashboardLayout,
} from "./dashboardLayout.js";
import {
  createDefaultSidebarLayout,
  readSidebarLayout,
  restoreSidebarLayout,
  serializeSidebarLayout,
  SIDEBAR_PROTECTED_PAGES,
  type SidebarLayout,
  type SidebarPage,
} from "./sidebarLayout.js";

/** The two layouts a workspace keeps. One row of `workspace_layouts` per key. */
export const WORKSPACE_LAYOUT_KEYS = ["sidebar", "dashboard"] as const;
export type WorkspaceLayoutKey = typeof WORKSPACE_LAYOUT_KEYS[number];

export const WORKSPACE_LAYOUT_TABLE = "workspace_layouts";

const TABLE = `
CREATE TABLE IF NOT EXISTS workspace_layouts (
  key TEXT PRIMARY KEY CHECK (key IN ('sidebar', 'dashboard')),
  layout TEXT NOT NULL,
  updated_at TEXT NOT NULL
) WITHOUT ROWID`;

/**
 * One layout as it is read or saved, with what happened to it.
 *
 * - `usedDefault`: the default layout is what is used — nothing is stored (never saved, or after a reset), or the
 *   stored value could not be read at all (then `repaired` is true as well).
 * - `repaired`: the stored value differed from the clean layout: something was ignored, clipped, de-duplicated,
 *   canonicalized or put back (a missing protected page or the live-activity card).
 * - `ignored`: how many stored sections, items or cards were left out.
 * - `updatedAt`: when the stored layout was last saved, as a UTC ISO 8601 time; null while nothing is stored.
 */
export interface WorkspaceLayoutEntry<L> {
  layout: L;
  usedDefault: boolean;
  repaired: boolean;
  ignored: number;
  updatedAt: string | null;
}

function isoOf(at: unknown): string {
  if (!(at instanceof Date) || !Number.isFinite(at.getTime())) throw new RangeError("The time must be a valid date.");
  return at.toISOString();
}

/**
 * The protected sidebar pages (Home, Connections, Security) that a layout leaves out. A layout submitted for saving
 * must keep all of them: they may be hidden, never removed (`removeSidebarItem` refuses it the same way).
 */
export function missingProtectedSidebarPages(layout: SidebarLayout): SidebarPage[] {
  const present = new Set<SidebarPage>();
  for (const section of layout.sections) {
    for (const item of section.items) {
      if (item.target.kind === "page") present.add(item.target.page);
    }
  }
  return SIDEBAR_PROTECTED_PAGES.filter((page) => !present.has(page));
}

/** Whether a dashboard layout keeps its live-activity card (it may be hidden, never removed). */
export const hasDashboardAnchorCard = (layout: DashboardLayout): boolean => layout.cards.some(isDashboardAnchorCard);

/** A stored row's text and time, or null when the key has no row. */
interface StoredRow {
  layout: string;
  updatedAt: string | null;
}

/** Whether this database has the layouts table at all. A read asks this first, so that reading creates nothing. */
export function hasWorkspaceLayoutTable(db: OneDb): boolean {
  return db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(WORKSPACE_LAYOUT_TABLE) !== undefined;
}

/** The one stored row of a key, or null when the workspace has no table or no row for it. Reads only. */
function storedRow(db: OneDb, key: WorkspaceLayoutKey): StoredRow | null {
  if (!hasWorkspaceLayoutTable(db)) return null;
  const row = db.sqlite.prepare("SELECT layout, updated_at FROM workspace_layouts WHERE key = ?").get(key) as
    { layout?: unknown; updated_at?: unknown } | undefined;
  if (!row) return null;
  return {
    layout: typeof row.layout === "string" ? row.layout : "",
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : null,
  };
}

/**
 * The stored sidebar layout, restored safely, read without creating the table: a workspace that never saved one has
 * the default layout, exactly as the store reads it. A read writes nothing — no table, no row, no migration.
 */
export function readStoredSidebarLayout(db: OneDb): WorkspaceLayoutEntry<SidebarLayout> {
  const row = storedRow(db, "sidebar");
  if (!row) return { layout: createDefaultSidebarLayout(), usedDefault: true, repaired: false, ignored: 0, updatedAt: null };
  let value: unknown = null;
  try {
    value = JSON.parse(row.layout) as unknown;
  } catch {
    // Unreadable JSON restores as the default layout, with repaired: true.
  }
  const restored = restoreSidebarLayout(value);
  return { layout: restored.layout, usedDefault: restored.usedDefault, repaired: restored.repaired, ignored: restored.ignored, updatedAt: row.updatedAt };
}

/** The same read for the landing dashboard layout. It creates nothing either. */
export function readStoredDashboardLayout(db: OneDb): WorkspaceLayoutEntry<DashboardLayout> {
  const row = storedRow(db, "dashboard");
  if (!row) return { layout: createDefaultDashboardLayout(), usedDefault: true, repaired: false, ignored: 0, updatedAt: null };
  let value: unknown = null;
  try {
    value = JSON.parse(row.layout) as unknown;
  } catch {
    // Unreadable JSON restores as the default layout, with repaired: true.
  }
  const restored = restoreDashboardLayout(value);
  return { layout: restored.layout, usedDefault: restored.usedDefault, repaired: restored.repaired, ignored: restored.ignored, updatedAt: row.updatedAt };
}

/**
 * The workspace's stored layouts in One DB. One store per database creates the table the first time it is made; every
 * call reads or writes the row as it is now.
 */
export class WorkspaceLayoutStore {
  constructor(private readonly db: OneDb, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(TABLE);
  }

  /** The stored sidebar layout, restored safely. The default layout when nothing is stored or it cannot be read. */
  getSidebar(): WorkspaceLayoutEntry<SidebarLayout> {
    return readStoredSidebarLayout(this.db);
  }

  /**
   * Stores a sidebar layout. The value must pass `readSidebarLayout` (version 1, within the limits, unique ids and
   * targets) and must keep the protected pages Home, Connections and Security; otherwise a TypeError is thrown and
   * nothing is saved. The clean layout is stored as canonical JSON. Returns the stored layout and its time.
   */
  setSidebar(value: unknown, now: Date = this.now()): WorkspaceLayoutEntry<SidebarLayout> {
    const layout = readSidebarLayout(value);
    const missing = missingProtectedSidebarPages(layout);
    if (missing.length) {
      throw new TypeError(`A sidebar layout must keep the protected pages: ${missing.join(", ")}. Hide them instead of removing them.`);
    }
    return this.write("sidebar", serializeSidebarLayout(layout), layout, now);
  }

  /**
   * Removes the stored sidebar layout, so the default sidebar applies again. Returns what a read returns now:
   * the default layout with `usedDefault: true`. Resetting a layout that is not stored changes nothing.
   */
  resetSidebar(): WorkspaceLayoutEntry<SidebarLayout> {
    return this.db.transaction(() => {
      this.db.sqlite.prepare("DELETE FROM workspace_layouts WHERE key = ?").run("sidebar");
      return this.getSidebar();
    });
  }

  /** The stored dashboard layout, restored safely. The default layout when nothing is stored or it cannot be read. */
  getDashboard(): WorkspaceLayoutEntry<DashboardLayout> {
    return readStoredDashboardLayout(this.db);
  }

  /**
   * Stores a dashboard layout. The value must pass `readDashboardLayout` (version 1, within the limits, unique ids
   * and cards, a chat panel in range) and must keep the live-activity card; otherwise a TypeError is thrown and
   * nothing is saved. The clean layout is stored as canonical JSON. Returns the stored layout and its time.
   */
  setDashboard(value: unknown, now: Date = this.now()): WorkspaceLayoutEntry<DashboardLayout> {
    const layout = readDashboardLayout(value);
    if (!hasDashboardAnchorCard(layout)) {
      throw new TypeError(`A dashboard layout must keep the ${DASHBOARD_ANCHOR_KIND} card. Hide it instead of removing it.`);
    }
    return this.write("dashboard", serializeDashboardLayout(layout), layout, now);
  }

  /**
   * Removes the stored dashboard layout, so the default dashboard applies again. Returns what a read returns now:
   * the default layout with `usedDefault: true`. Resetting a layout that is not stored changes nothing.
   */
  resetDashboard(): WorkspaceLayoutEntry<DashboardLayout> {
    return this.db.transaction(() => {
      this.db.sqlite.prepare("DELETE FROM workspace_layouts WHERE key = ?").run("dashboard");
      return this.getDashboard();
    });
  }

  private write<L>(key: WorkspaceLayoutKey, text: string, layout: L, now: Date): WorkspaceLayoutEntry<L> {
    const at = isoOf(now);
    return this.db.transaction(() => {
      this.db.sqlite.prepare(`INSERT INTO workspace_layouts (key, layout, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET layout = excluded.layout, updated_at = excluded.updated_at`).run(key, text, at);
      return { layout, usedDefault: false, repaired: false, ignored: 0, updatedAt: at };
    });
  }
}
