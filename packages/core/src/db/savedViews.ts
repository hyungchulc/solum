import { randomUUID } from "node:crypto";
import type { OneDb } from "./oneDb.js";
import { parseView, type RecordViewSpec } from "./recordViews.js";
import { told } from "../texts.js";

const NAME_MAX = 80;

export interface SavedView {
  id: string;
  name: string;
  /** Shown in the sidebar. */
  pinned: boolean;
  view: RecordViewSpec;
}

/** Views of One DB that the user gave a name. */
export class SavedViews {
  constructor(private readonly db: OneDb) {
    db.sqlite.exec("CREATE TABLE IF NOT EXISTS saved_views (id TEXT PRIMARY KEY, name TEXT NOT NULL, pinned INTEGER NOT NULL, view TEXT NOT NULL, created_at TEXT NOT NULL)");
    // Which view elsewhere became which one here, and what the import wrote. It stays when the user deletes the view, so that it does not come back by itself.
    db.sqlite.exec("CREATE TABLE IF NOT EXISTS imported_views (identity TEXT PRIMARY KEY, view_id TEXT NOT NULL, written TEXT NOT NULL) WITHOUT ROWID");
  }

  names(): string[] {
    return this.db.sqlite.prepare("SELECT name FROM saved_views").all().map((row) => row.name as string);
  }

  /** What an import has made of a view before. Without `view` when this version cannot read it. */
  imported(identity: string): { exists: boolean; view?: SavedView; written: unknown } | null {
    const row = this.db.sqlite.prepare("SELECT view_id, written, EXISTS (SELECT 1 FROM saved_views WHERE id = view_id) AS here FROM imported_views WHERE identity = ?").get(identity);
    if (!row) return null;
    const view = this.get(row.view_id as string);
    return { exists: row.here === 1, ...(view && { view }), written: JSON.parse(row.written as string) };
  }

  remember(identity: string, id: string, written: unknown): void {
    this.db.sqlite.prepare("INSERT OR REPLACE INTO imported_views (identity, view_id, written) VALUES (?, ?, ?)").run(identity, id, JSON.stringify(written));
  }

  /** In the order they were made. One that this version cannot read, such as one of a newer version, is left out and stays stored. */
  list(): SavedView[] {
    return this.db.sqlite.prepare("SELECT * FROM saved_views ORDER BY created_at, rowid").all().flatMap((row) => {
      try {
        return [{ id: row.id as string, name: row.name as string, pinned: row.pinned === 1, view: parseView(JSON.parse(row.view as string)) }];
      } catch {
        return [];
      }
    });
  }

  create(name: string, view: unknown, pinned = false): SavedView {
    const id = randomUUID(), text = JSON.stringify(parseView(view));
    return this.db.transaction(() => {
      this.db.sqlite.prepare("INSERT INTO saved_views (id, name, pinned, view, created_at) VALUES (?, ?, ?, ?, ?)")
        .run(id, this.freeName(name), Number(pinned), text, new Date().toISOString());
      return this.get(id)!;
    });
  }

  /** Null when there is no such view. */
  update(id: string, patch: { name?: string; view?: unknown; pinned?: boolean }): SavedView | null {
    const view = patch.view === undefined ? undefined : JSON.stringify(parseView(patch.view));
    return this.db.transaction(() => {
      if (!this.get(id)) return null;
      const set = (column: string, value: string | number) => this.db.sqlite.prepare(`UPDATE saved_views SET ${column} = ? WHERE id = ?`).run(value, id);
      if (patch.name !== undefined) set("name", this.freeName(patch.name, id));
      if (view !== undefined) set("view", view);
      if (patch.pinned !== undefined) set("pinned", Number(patch.pinned));
      return this.get(id);
    });
  }

  remove(id: string): boolean {
    return this.db.sqlite.prepare("DELETE FROM saved_views WHERE id = ?").run(id).changes > 0;
  }

  private get(id: string): SavedView | null {
    return this.list().find((view) => view.id === id) ?? null;
  }

  private freeName(name: string, own = ""): string {
    const text = name.trim();
    if (!text || text.length > NAME_MAX) throw told(TypeError, "A view needs a name of at most {count} characters.", { count: NAME_MAX });
    if (this.db.sqlite.prepare("SELECT 1 FROM saved_views WHERE name = ? AND id <> ?").get(text, own)) throw told(TypeError, "There is already a view \"{name}\".", { name: text });
    return text;
  }
}
