import {
  captureWindow, excludedNow, getSettings, KEPT_BACK, linesAround, mayAnswerFrom, summaryOf, transcriptOf,
  type LinesPlace, type OneDb, type OneDbRecord, type RecordSearchHit, type SpokenLine, type TimelinePlace,
} from "@solum/core";

type TimelineLines = ReturnType<typeof linesAround>;

/** Said in place of the screen history when the user has switched the Timeline off for agents (#957). */
export const TIMELINE_OFF_NOTE = "The user has switched off the Timeline for agents in Solum's settings, so no text of the screen is given.";

/**
 * What an agent gets of a text, over MCP and through the inbox. The model behind it is somebody else's service, so everything counts
 * here that the user excludes at this moment, also in their own notes and pages and in what was saved before that:
 *
 * - Nothing of a capture whose app, site, title or text is excluded.
 * - Nothing of a record whose title, tags or properties have an excluded word. They say what all of it is about.
 * - Of any other text, not the lines with such a word and not the next one, and nothing under a heading with one.
 * - Nothing of a moment of the screen when the user has switched the Timeline off for agents in Solum's settings (#957).
 *
 * `keptBack` says afterwards that there was something, and never what. An answer to words that the agent has chosen must not say it:
 * whoever may try one word after the other would learn what is there.
 */
export class AgentView {
  keptBack = false;
  /** Whether agents may read the Timeline: the moments of the screen (#957). On unless the user switched it off. */
  readonly timeline: boolean;
  private readonly excluded: ReturnType<typeof excludedNow>;

  constructor(private readonly db: OneDb) { this.excluded = excludedNow(db); this.timeline = getSettings(db).connections.agentTimelineEnabled !== false; }

  /** Goes into an answer whose agent has not chosen the words. */
  get said() { return this.keptBack ? { keptBack: true as const } : {}; }

  /** Whether any of these has an excluded word. */
  has(...values: unknown[]): boolean { return this.excluded.has(...values) && this.keep(); }

  private keep(): true { this.keptBack = true; return true; }
  /** In place of something that stays here. */
  mark(): string { this.keptBack = true; return KEPT_BACK; }

  /** The lines of a text that stay here, counted from 0. */
  held(text: string): Set<number> { return this.excluded.written(text.split(/\r?\n/)); }

  /** The text without them, or some of its lines. Each line keeps its number, and only the first of several in a row says that it was there. */
  text(text: string, { from = 0, until = Infinity, held = this.held(text) }: { from?: number; until?: number; held?: ReadonlySet<number> } = {}): string {
    const lines = text.split("\n");
    if (!held.size && !from && until >= lines.length) return text;
    let last = -2;
    return lines.map((line, index) => {
      if (index < from || index >= until) return "";
      if (!held.has(index)) { if (line.trim()) last = -2; return line; }
      const mark = this.mark(), first = last < 0;
      last = index;
      return first ? mark : "";
    }).slice(from, until).join("\n");
  }

  /** What was said, with a line in place of each that stays here. */
  spoken(lines: readonly SpokenLine[], from = 0, until = lines.length): SpokenLine[] {
    const held = new Set(this.excluded.said(lines.map(({ speaker, text }) => (speaker && `${speaker}: `) + text)));
    return lines.slice(from, until).map((line, index) => (held.has(from + index) ? { ...(line.ms !== undefined && { ms: line.ms }), speaker: "", text: this.mark() } : line));
  }

  /** Undefined when nothing of it may go out. */
  record<T extends OneDbRecord>(record: T): T | undefined {
    if (record.type === "capture" && !this.timeline) return undefined;
    if (!this.any(record)) return undefined;
    // Who speaks stands between the halves of a word in a transcript, so that one is looked at line by line in any case.
    const held = record.type !== "capture" && (record.properties.kind === "meeting" || this.excluded.in(record.body)) ? this.held(record.body) : new Set<number>();
    const attachments = record.attachments.filter(({ name }) => !this.has(name));
    return held.size || attachments.length < record.attachments.length ? { ...record, body: this.text(record.body, { held }), attachments } : record;
  }

  /** Whether anything of a record may go out. */
  any(record: OneDbRecord): boolean {
    if (record.type === "capture" && !this.timeline) return false;
    const out = !this.mayGo(record) || this.excluded.has(record.title, record.tags, record.properties) || record.type === "capture" && (this.excluded.in(record.body) || isSpoken(record) && this.line(record));
    return !(out && this.keep());
  }

  private mayGo(record: OneDbRecord) { return mayAnswerFrom(this.db, record, this.excluded.rules); }

  /** A line that was said is a record of its own, so what stands before it says whether it stays here. */
  private line({ id, startAt, createdAt }: OneDbRecord): boolean {
    const { lines, later } = linesAround(this.db, { until: { at: Date.parse(startAt ?? createdAt), id } });
    return this.heldLines(lines, later).has(lines.length - 1);
  }

  private heldLines(lines: TimelineLines["lines"], later?: { id: string }, before: string[] = []): Set<number> {
    const bodyOf = (id: string) => this.db.getRecord(id)?.body ?? "";
    // The answer cuts a long line, and the word can be in the rest of it.
    return new Set(this.excluded.said(lines.map(({ id }) => bodyOf(id)), before, later && bodyOf(later.id)));
  }

  /** A record that somebody has found by its words. Undefined also when the line that was found stays here, because the hit would say what is in it. */
  hit<T extends RecordSearchHit>(hit: T): T | undefined {
    const record = this.db.getRecord(hit.recordId), shown = record && this.record(record);
    if (!shown) return undefined;
    // The line of a hit is counted as the search does it.
    const held = shown === record ? undefined : this.held(record!.body), line = (hit.line ?? 1) - 1;
    if (!held?.has(line)) return hit;
    return hit.inText ? undefined : { ...hit, excerpt: "" };
  }

  /** The summary of a meeting and its lines, or undefined when it is one that stays here as a whole. */
  meeting(record: OneDbRecord, from: number, until: number) {
    if (!this.record(record)) return undefined;
    this.keptBack = false;
    const lines = transcriptOf(record.body), summary = this.text(summaryOf(record.body));
    return { summary, total: lines.length, lines: this.spoken(lines, from, until) };
  }

  frames(place: TimelinePlace): ReturnType<typeof captureWindow> & { keptBack?: true; timelineOff?: true } {
    if (!this.timeline) return { frames: [], older: false, newer: false, timelineOff: true };
    const window = captureWindow(this.db, place, undefined, (id) => { const record = this.db.getRecord(id); return !!record && !!this.record(record); });
    return { ...window, ...this.said };
  }

  lines(place: LinesPlace): TimelineLines & { keptBack?: true; timelineOff?: true } {
    if (!this.timeline) return { lines: [], timelineOff: true };
    const found = linesAround(this.db, place), before = found.earlier ? linesAround(this.db, { until: found.earlier }).lines.slice(-2).map(({ text }) => text) : [];
    const held = this.heldLines(found.lines, found.later, before);
    const lines = found.lines.map((line, index) => {
      const record = this.db.getRecord(line.id);
      return record && this.mayGo(record) && !held.has(index) && !this.has(record.title) ? line : { id: line.id, at: line.at, app: "", text: this.mark() };
    });
    return { ...found, lines, ...this.said };
  }

  /** Any text in it, at whatever depth. */
  texts<T>(value: T): T {
    if (typeof value === "string") return this.text(value) as T;
    if (Array.isArray(value)) return value.map((one) => this.texts(one)) as T;
    return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, this.texts(one)])) as T : value;
  }
}

/** What tells one thing from another and says nothing about it. */
const IDS = /^(?:id|[a-z]+Id|resourceName|provenance)$/;
/** Whoever searches or lists has chosen what to look for. */
const LOOKS = /search|list|query/i;

/**
 * What a connected service, such as Gmail, has answered to `action`. A mail, an event or a contact with an excluded word in any of its
 * own texts stays here as a whole, because the code can be anywhere in it. Of a document, only the lines with one do. Where the agent has
 * searched, such a thing is not in the answer and nothing says so. Where it has opened one, only the ids of it are left.
 */
export function fromConnection(db: OneDb, action: string, result: unknown): { result: unknown; keptBack?: true } {
  const view = new AgentView(db), looked = LOOKS.test(action);
  const ofRows = (rows: unknown[][]) => {
    const held = view.held(rows.map((row) => row.map(String).join(" ").replace(/\s+/g, " ")).join("\n"));
    return rows.map((row, index) => (held.has(index) ? [view.mark()] : row));
  };
  const show = (value: unknown): unknown => {
    if (Array.isArray(value)) {
      if (value.length && value.every(Array.isArray)) return ofRows(value as unknown[][]);
      return value.flatMap((one) => { const seen = typeof one === "string" && view.has(one) ? undefined : show(one); return seen === undefined ? [] : [seen]; });
    }
    if (typeof value !== "object" || value === null) return value;
    const own = Object.entries(value), text = own.find(([key, one]) => key === "text" && typeof one === "string" && !("threadId" in value))?.[1] as string | undefined;
    const others = own.filter(([key, one]) => typeof one === "string" && !(key === "text" && text !== undefined));
    if (view.has(others.map(([, one]) => one))) return looked ? undefined : { ...Object.fromEntries(others.filter(([key]) => IDS.test(key))), keptBack: true };
    return Object.fromEntries(own.map(([key, one]) => [key, one === text && text !== undefined ? view.text(text) : show(one)]));
  };
  const seen = show(result);
  // A thread or a document whose title has the word.
  return { result: seen ?? null, ...(!looked && view.said) };
}

/** As `captureWindow.ts` tells what was said from a frame. */
const isSpoken = ({ properties }: OneDbRecord) => properties.kind === "transcript" || typeof properties.sourceId === "string" && properties.sourceId.startsWith("transcripts:");
