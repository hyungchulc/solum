import type { MemoryTimelineEntry } from "../types.js";

/** A day that is in the calendar. "2026-02-31" and "2026-13-01" are not. */
export function isDay(date: string): boolean {
  const time = Date.parse(date + "T00:00:00Z");
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(date);
}

/**
 * Collects the newest entries, however many come by. It holds twice the limit at most. On one day they stand by page and then
 * as in the page, so that the same pages always give the same list.
 */
export class Newest {
  private items: { entry: MemoryTimelineEntry; order: number }[] = [];
  private order = 0;

  constructor(private readonly limit: number) {}

  add(entry: MemoryTimelineEntry): void {
    this.items.push({ entry, order: this.order++ });
    if (this.items.length > 2 * this.limit) this.cut();
  }

  get full(): boolean { return this.items.length >= this.limit; }

  list(): MemoryTimelineEntry[] {
    this.cut();
    return this.items.map(({ entry }) => entry);
  }

  private cut() {
    const by = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    this.items.sort((a, b) => by(b.entry.date, a.entry.date) || by(a.entry.path, b.entry.path) || a.order - b.order);
    this.items.length = Math.min(this.items.length, this.limit);
  }
}
