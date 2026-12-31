import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { told } from "../texts.js";
import type { WidgetPart, WidgetSpec } from "../types.js";
import { widgetAdds, type WidgetAddition } from "./adds.js";
import { checkedWidget, readWidget, sameWidget, WIDGET_LIMITS } from "./description.js";

export interface MadeWidget {
  id: string;
  widget: WidgetSpec;
  /** The words that it came from, and under them those of each change. */
  wish?: string;
  createdAt: string;
  updatedAt: string;
}

/** Something else has changed it, or it is not there any more. */
export class StaleWidgetError extends Error {}
/** It would show or do more than before, and nobody has said yes to that. */
export class WidgetAddsError extends Error { constructor(message: string, readonly adds: WidgetAddition[]) { super(message); } }

const WISH = 2000;

/**
 * The widgets that the user has said yes to. They are dashboards of One DB with one more word on them, their version, so there is one kind
 * of description and one place for it. The old ones have none, and are not in here.
 */
export class MadeWidgets {
  constructor(private readonly db: OneDb) {}

  /** In the order in which they were made. One that this version cannot read, such as one of a later version, is left out and stays stored. */
  list(): MadeWidget[] {
    return this.db.sqlite.prepare("SELECT * FROM dashboards WHERE version IS NOT NULL ORDER BY created_at, rowid").all().flatMap((row) => {
      let parts: unknown;
      try { parts = JSON.parse(row.widgets as string); } catch { return []; }
      const read = readWidget({ version: row.version, title: row.title, size: row.size, parts });
      return "widget" in read ? [{ id: row.id as string, widget: read.widget, ...(row.prompt !== null && { wish: row.prompt as string }), createdAt: row.created_at as string, updatedAt: row.updated_at as string }] : [];
    });
  }

  get(id: string): MadeWidget | undefined { return this.list().find((made) => made.id === id); }

  /** `createdAt` is for one that comes back, so that it stands where it stood. */
  add({ id = randomUUID(), widget: given, wish, createdAt }: { id?: string; widget: unknown; wish?: string; createdAt?: string }): MadeWidget {
    const widget = checkedWidget(given), now = new Date().toISOString();
    return this.db.transaction(() => {
      if (this.db.sqlite.prepare("SELECT 1 FROM dashboards WHERE id = ?").get(id)) throw told(StaleWidgetError, "This widget is on the first screen already.");
      if (this.db.sqlite.prepare("SELECT COUNT(*) AS n FROM dashboards WHERE version IS NOT NULL").get()!.n as number >= WIDGET_LIMITS.saved) throw told(StaleWidgetError, "These are {count} widgets already. Remove one first.", { count: WIDGET_LIMITS.saved });
      this.db.sqlite.prepare("INSERT INTO dashboards (id, title, description, prompt, widgets, created_at, updated_at, drawn_by_solum, version, size) VALUES (?, ?, '', ?, ?, ?, ?, 0, ?, ?)")
        .run(id, widget.title, wish?.slice(0, WISH) ?? null, partsOf(widget), createdAt ?? now, now, widget.version, widget.size);
      return this.get(id)!;
    });
  }

  /** Only while it is as it was when somebody looked (`seen`), and with `agreed` when it shows or does more than before. */
  change(id: string, { widget: given, wish, seen, agreed }: { widget: unknown; wish?: string; seen: string; agreed?: boolean }): MadeWidget {
    const widget = checkedWidget(given);
    return this.db.transaction(() => {
      const before = this.seen(id, seen), adds = widgetAdds(before.widget, widget);
      if (sameWidget(before.widget, widget)) return before;
      if (adds.length && !agreed) throw told(WidgetAddsError, "This widget would show or do more than before, so look at it first. Nothing was changed.", undefined, adds);
      this.db.sqlite.prepare("UPDATE dashboards SET title = ?, prompt = ?, widgets = ?, version = ?, size = ?, updated_at = ? WHERE id = ?")
        .run(widget.title, (wish ?? before.wish)?.slice(0, WISH) ?? null, partsOf(widget), widget.version, widget.size, after(before.updatedAt), id);
      return this.get(id)!;
    });
  }

  /** What it was, so that it can come back. */
  remove(id: string, seen: string): MadeWidget {
    return this.db.transaction(() => {
      const before = this.seen(id, seen);
      this.db.sqlite.prepare("DELETE FROM dashboards WHERE id = ?").run(id);
      return before;
    });
  }

  private seen(id: string, at: string): MadeWidget {
    const made = this.get(id);
    if (!made) throw told(StaleWidgetError, "This widget is not there any more.");
    if (made.updatedAt !== at) throw told(StaleWidgetError, "This widget has changed since you looked at it, so nothing was done. Look at it again.");
    return made;
  }
}
const partsOf = ({ parts }: WidgetSpec): string => JSON.stringify(parts satisfies WidgetPart[]);
/** Two changes in the same millisecond are still two. */
const after = (at: string) => new Date(Math.max(Date.now(), Date.parse(at) + 1)).toISOString();
