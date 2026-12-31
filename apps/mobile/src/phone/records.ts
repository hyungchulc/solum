import type { Line } from "./chat";
import type { WaitingChange } from "./keep";
import type { Answer } from "./requests";
import type { Trouble } from "./phone";

export type Kind = "task" | "event" | "note" | "project" | "artifact" | "meeting" | "capture";
export interface Item { id: string; kind: Kind; title: string; status: string; priority: string; dueAt?: string; startAt?: string; endAt?: string; tags: string[]; updatedAt: string }
export interface Full extends Item {
  body: string; whole: boolean; createdAt: string; version: string;
  links: { id: string; kind: Kind; title: string; how: "part_of" | "has" | "text" }[];
  files: { name: string; type: string; size: number }[];
  canChange: string[];
}
export type Change = Partial<{ title: string; body: string; status: string; priority: string; dueAt: string | null; tags: string[] }>;
export type RecordTrouble = Trouble | "gone" | "not_now";
/** Why a change is not on the computer. With `both` it was changed there too, and the person chooses. */
export type ChangeTrouble = "gone" | "read_only" | "not_whole" | "tag" | "refused";

export interface RecordsState {
  /** What the person has chosen on the computer. Missing before the first answer. */
  kinds?: string[]; tags?: string[] | null;
  words: string; kind?: Kind;
  items: Item[]; next?: string; total?: number; loading: boolean; trouble?: RecordTrouble;
  /** The one on the screen. `at` is when the phone got it. */
  open?: { id: string; record?: Full; at?: number; loading: boolean; trouble?: RecordTrouble };
  /** What can be read without a connection, the one opened last first. */
  kept: Item[];
  changes: WaitingChange[];
}

/** So much of what was opened stays on the phone. */
export const KEPT = { count: 300, characters: 5_000_000 };
const EMPTY = { kinds: undefined, tags: undefined, words: "", kind: undefined, items: [], next: undefined, total: undefined, loading: false, trouble: undefined, open: undefined };

const same = (one: unknown, other: unknown) => JSON.stringify(one ?? null) === JSON.stringify(other ?? null);
/** Only what is different from what the person saw. */
export const differs = (change: Change, from: Item & { body: string }): Change => Object.fromEntries(Object.entries(change).filter(([field, value]) => !same(value, from[field as "title"])));

/** The records that the person has chosen for this phone: to find, to read, also without a connection, and to change. */
export class Records {
  state: RecordsState;
  private readonly listeners = new Set<() => void>();
  private asked = 0; private opened = 0;
  private sends?: Promise<void>; private once = false;

  constructor(private readonly line: Line) {
    this.state = { ...EMPTY, kept: [], changes: [] };
    this.show();
  }
  readonly subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private show(change: Partial<RecordsState> = {}) {
    const { keep } = this.line;
    this.state = { ...this.state, ...change, kept: keep.pages().map(({ value }) => itemOf(value)), changes: keep.changes() };
    for (const listener of this.listeners) listener();
  }

  /** With the pairing. A change that is not on the computer yet was written here and stays. */
  forget(): void {
    this.asked++; this.opened++;
    this.line.keep.forgetPages();
    this.show(EMPTY);
  }

  // The list

  async look(words = this.state.words, kind = this.state.kind): Promise<void> {
    const mine = ++this.asked, other = words !== this.state.words || kind !== this.state.kind;
    this.show({ words, kind, loading: true, ...(other && { items: [], next: undefined }) });
    const got = await this.ask({ words, kind });
    if (mine !== this.asked) return;
    if ("trouble" in got) { this.show({ loading: false, trouble: got.trouble }); return; }
    const { kinds, tags, items, next, total } = got;
    // What was taken away on the computer is not kept here either.
    this.line.keep.forgetPages(({ value }) => !kinds.includes(value.kind) || !!tags && !value.tags.some((tag) => tags.some((one) => one.toLowerCase() === tag.toLowerCase())));
    this.show({ loading: false, trouble: undefined, kinds, tags, items, next, total });
  }
  /** The page after the last one. A record that moved up meanwhile is there only once. */
  async more(): Promise<void> {
    const { next, loading, words, kind } = this.state, mine = this.asked;
    if (!next || loading) return;
    this.show({ loading: true });
    const got = await this.ask({ words, kind, after: next });
    if (mine !== this.asked) return;
    if ("trouble" in got) { this.show({ loading: false, trouble: got.trouble }); return; }
    const known = new Set(this.state.items.map(({ id }) => id));
    this.show({ loading: false, trouble: undefined, items: [...this.state.items, ...got.items.filter(({ id }) => !known.has(id))], next: got.next });
  }
  private async ask({ words, kind, after }: { words: string; kind?: Kind; after?: string }): Promise<{ trouble: RecordTrouble } | { kinds: string[]; tags: string[] | null; items: Item[]; next?: string; total?: number }> {
    const search = [words.trim() && `q=${encodeURIComponent(words.trim().slice(0, 200))}`, kind && `kind=${kind}`, after && `after=${encodeURIComponent(after)}`].filter(Boolean).join("&");
    const got = await this.line.request("GET", `/v1/records${search && `?${search}`}`);
    if (typeof got === "string" || got.status !== 200 || !Array.isArray(got.data.items)) return { trouble: troubleOf(got) };
    return got.data as never;
  }

  // One of them

  /** What is kept is there at once, and what is true now comes after it. */
  async open(id: string): Promise<void> {
    const mine = ++this.opened, { keep, now } = this.line, before = keep.pages().find(({ value }) => value.id === id);
    this.show({ open: { id, record: before?.value, at: before?.at, loading: true } });
    const got = await this.line.request("GET", `/v1/records/${encodeURIComponent(id)}`);
    if (mine !== this.opened) return;
    if (typeof got !== "string" && got.status === 200) { const record = got.data as unknown as Full; this.keepPage(record); this.show({ open: { id, record, at: now(), loading: false } }); return; }
    const trouble = troubleOf(got);
    if (trouble === "gone") keep.forgetPages(({ value }) => value.id === id);
    this.show({ open: { ...this.state.open!, loading: false, trouble, ...(trouble === "gone" && { record: undefined }) } });
  }
  close(): void { this.opened++; this.show({ open: undefined }); }
  private keepPage(record: Full) { this.line.keep.keepPage(record, this.line.now(), KEPT); }

  // Changes

  /** It is on the disk after this. `version` is of what the person saw when they changed it. */
  change(record: Pick<Full, "id" | "title" | "version">, change: Change): void {
    const { keep, now, key } = this.line;
    // One for each record, and this is all of it. If the one before has come through after all, the computer says that the record is another one now.
    keep.dropChange(record.id);
    if (Object.keys(change).length) keep.addChange({ key: key(), id: record.id, title: record.title, version: record.version, change, at: now() });
    this.show();
    void this.send();
  }
  /** The person has seen both. */
  choose(id: string, mine: boolean): void {
    const one = this.line.keep.changes().find((change) => change.id === id);
    if (!one) return;
    this.line.keep.dropChange(id);
    if (mine && one.now) { this.change(one.now, differs(one.change, one.now)); return; }
    this.show();
  }

  send(): Promise<void> {
    if (this.sends) { this.once = true; return this.sends; }
    return this.sends = (async () => {
      try { do { this.once = false; await this.sendAll(); } while (this.once); } finally { this.sends = undefined; this.show(); }
    })();
  }
  private async sendAll(): Promise<void> {
    const { keep, computer } = this.line;
    for (const { key, id, version, change, why, now } of keep.changes()) {
      const device = computer();
      if (!device || device.ended || !device.may.includes("change")) return;
      if (why || now) continue;
      const got = await this.line.request("POST", `/v1/records/${encodeURIComponent(id)}`, { body: { version, change, key } });
      // Meanwhile the person can have changed it again.
      const still = keep.changes().some((one) => one.key === key), record = typeof got !== "string" ? got.data.record as Full | undefined : undefined;
      if (record) { this.keepPage(record); if (this.state.open?.id === id) this.show({ open: { id, record, at: this.line.now(), loading: false } }); }
      if (typeof got === "string") return;
      if (got.status === 200) {
        if (still) keep.dropChange(id);
        this.show({ items: this.state.items.map((item) => (item.id === id && record ? itemOf(record) : item)) });
        continue;
      }
      const reason = got.data.why;
      if (reason === "changed" && record) { if (still) keep.changeNow(id, record); this.show(); continue; }
      if (got.status === 400 || reason === "gone" || reason === "read_only" || reason === "not_whole" || reason === "tag") { if (still) keep.changeWhy(id, got.status === 400 ? "refused" : reason as string); this.show(); continue; }
      return;
    }
  }
}

const itemOf = ({ id, kind, title, status, priority, dueAt, startAt, endAt, tags, updatedAt }: Item): Item => ({ id, kind, title, status, priority, dueAt, startAt, endAt, tags, updatedAt });
function troubleOf(got: Answer | Trouble): RecordTrouble {
  if (typeof got === "string") return got;
  return got.status === 404 ? "gone" : got.data.why === "not_now" ? "not_now" : "later";
}
