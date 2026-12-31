import type { NoticeList } from "@solum/core";

/** As often as the bell of the app looks. */
const EVERY_MS = 60_000;

/**
 * How many notices nobody has seen yet, for the icon of the app. Every list that the bell gets counts here too, so the two say the
 * same. The menu bar asks every two seconds, and working the notices out reads memories, so an answer never waits for a look.
 */
export class WaitingNotices {
  private count: number | undefined;
  private next = 0;
  private looking = false;
  private begun = 0;
  private counted = 0;

  constructor(private readonly look: () => Promise<NoticeList>, private readonly now: () => number = Date.now) {}

  /** Works a list out for the app. One that began earlier and ends later does not bring an old number back. */
  async list(): Promise<NoticeList> {
    const mine = ++this.begun, list = await this.look();
    if (mine > this.counted) {
      this.counted = mine;
      this.count = list.notices.filter(({ seen }) => !seen).length;
      const at = this.now(), due = list.nextAt ? Date.parse(list.nextAt) : Infinity;
      this.next = Math.max(at + 1000, Math.min(at + EVERY_MS, due));
    }
    return list;
  }

  /** What is known now. Undefined before the first look has ended. */
  current(): number | undefined {
    if (!this.looking && this.now() >= this.next) {
      this.looking = true;
      void this.list().catch(() => { this.next = this.now() + EVERY_MS; }).finally(() => { this.looking = false; });
    }
    return this.count;
  }
}
