import { access, readdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import type {
  MemoryAbout, MemoryAdapter, MemoryAdapterStatus, MemoryLayer, MemorySearchHit, MemoryTimelineEntry,
} from "../types.js";
import { validatePath } from "./memoryForest.js";
import { isBy, NOBODY } from "./authors.js";
import { datesOf, isNewer } from "./lineDates.js";
import { isDay, Newest } from "./newest.js";
import { plain } from "./ranking.js";
import { askInstalled } from "../startProgram.js";
import { told } from "../texts.js";

/** Runs `forest <args>` and resolves to the JSON it printed. Rejects when the forest refuses. */
export type ForestRunner = (args: string[], signal?: AbortSignal) => Promise<unknown>;

export interface AgentForestOptions {
  /**
   * The agent whose scope applies, as registered in the forest. Without one, the forest answers from its
   * shared trees only, so nothing an agent keeps to itself is shown by accident. Asked for each time.
   */
  reader?: () => string | undefined;
  run?: ForestRunner;
}

/** The forest refused something or could not be asked. The message is for the user. */
export class ForestError extends Error {
  /** The word of the forest for this refusal. `missing` when there is no such program, `unreadable` when it said nothing that Solum can read. */
  code?: string;
}

/** Of anything that took its time to use a folder. */
export const superseded = () => told(Error, "Stale choice: something else was chosen meanwhile, so Solum does not use this folder. If a forest was set up there, it stays.");

type Section = { kind?: string; status?: string; lines?: [number, number]; text?: string; why?: string[] };
type Answer = { results: { path: string; sections: Section[] }[] };

const layers: Record<string, MemoryLayer> = {
  "01 xltm": "xltm", "02 ltm": "ltm", "03 mtm": "mtm", "04 stm": "stm", "05 daily": "daily",
};
const markers = ["forest.toml", ".forest", ...Object.keys(layers)];
const revision = "managed-by-forest";
/** Its own agents write and file there, with programs of their own. What those send away, Solum cannot know. */
export const AGENT_FOREST: MemoryAbout = { search: "own", pages: "read", links: false, copy: false, keeps: "own-rules", outside: "unknown" };
/** For one list of the newest dates: pages in one answer of the forest, answers, and time for all of them. */
const MOST = { pages: 1000, asks: 40, ms: 45_000 };
const datedLine = /^\s*- (?:\[[^\]]*\] )?(\d{4}-\d{2}-\d{2})\b/;
const anyDate = /\d{4}-\d{2}-\d{2}/;

/** True for a folder kept by the agent-memory-forest package, whose layout differs from Solum's own. */
export async function isAgentForest(rootDir: string): Promise<boolean> {
  for (const name of markers) {
    try {
      await access(join(rootDir, name));
      return true;
    } catch {
      // Try the next marker.
    }
  }
  return false;
}

export function runForest(args: string[], signal?: AbortSignal, timeout = 60_000): Promise<unknown> {
  return new Promise((done, fail) => {
    askInstalled("forest", args, { texts: true, timeout, maxBuffer: 64 * 1024 * 1024, windowsHide: true, signal }, (error, stdout) => {
      if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") {
        fail(Object.assign(told(ForestError, "This is an Agent Memory Forest. Install agent-memory-forest so that `forest` is on PATH."), { code: "missing" }));
        return;
      }
      try {
        // A refusal exits with a non-zero code and still explains itself in JSON.
        const answer = JSON.parse(stdout) as { error?: { message?: string; code?: string } };
        if (answer.error) fail(Object.assign(new ForestError("Memory Forest: " + (answer.error.message ?? "request refused")), { code: answer.error.code }));
        else done(answer);
      } catch {
        // One that was ended, such as for taking too long, has said nothing about itself.
        fail(Object.assign(new ForestError("Memory Forest gave no readable answer" + (error ? ": " + error.message : ".")), error?.killed || error?.signal ? {} : { code: "unreadable" }));
      }
    });
  });
}

/** Who wrote a line or a section, in the way that the contract of the forest has it: a tag on the line, and a mark before each block of a day. */
const taggedIn = (text: string) => [...text.matchAll(/\bnoted by `?([a-z0-9][a-z0-9-]*)/gi)].map((match) => match[1]!.toLowerCase());
const blockOf = (text: string) => /^<!-- block: ([a-z0-9][a-z0-9-]*) /m.exec(text)?.[1];
function namedIn(line: string, section: string): string[] {
  const block = blockOf(section), tagged = line === section && block ? [] : taggedIn(line);
  return [...new Set(tagged.length ? tagged : block ? [block] : [])].sort();
}

const dayBefore = (day: string, days: number) => new Date(Date.parse(day + "T00:00:00Z") - days * 86_400_000).toISOString().slice(0, 10);

function layerOf(path: string): MemoryLayer | undefined {
  const folder = path.split("/", 1)[0]!;
  // Own keys only: "constructor/x.md" or "toString/x.md" must not read as a layer.
  return Object.hasOwn(layers, folder) ? layers[folder] : undefined;
}

/** The forest reads "page#section" itself, so only the page part is Solum's path to check. */
function pagePathOf(path: string) {
  return path.split("#", 1)[0]!;
}

function pageOf(path: string) {
  return basename(path.split("#", 1)[0]!, ".md");
}

/**
 * Reads an existing Agent Memory Forest through its own `forest` command, so its reader scopes, masking and
 * retractions hold in Solum too. Never writes: the forest has its own filing run, locks and page rules.
 */
export class AgentForestAdapter implements MemoryAdapter {
  readonly kind = "memory-forest";
  readonly searchesPart = false;
  readonly rootDir: string;
  private readonly reader: () => string | undefined;
  private readonly run: ForestRunner;
  private agents = new Set<string>();
  /** Names in pages that were no agent when the forest was asked. */
  private readonly strangers = new Set<string>();

  constructor(rootDir: string, options: AgentForestOptions = {}) {
    this.rootDir = resolve(rootDir);
    this.reader = options.reader ?? (() => undefined);
    this.run = options.run ?? runForest;
  }

  private async ask(command: string[], value: string, flags: string[] = [], signal?: AbortSignal): Promise<Answer> {
    const id = this.reader(), reader = id === undefined ? [] : ["--as=" + id];
    // Everything after "--" is text, so a query cannot pass options such as --root.
    const answer = await this.run([...command, "--json", "--root", this.rootDir, ...reader, ...flags, "--", value], signal);
    return answer as Answer;
  }

  /** Checks that the forest opens and knows the reader. */
  async init(): Promise<void> {
    const agents = await this.listAgents();
    const reader = this.reader();
    if (reader !== undefined && !agents.some((agent) => agent.id === reader)) {
      const known = agents.map((agent) => agent.id).join(", ") || "none";
      throw new Error(`This forest has no agent "${reader}". Known agents: ${known}.`);
    }
  }

  private async listAgents() {
    const { agents } = (await this.run(["agents", "--json", "--root", this.rootDir])) as { agents: { id: string }[] };
    this.agents = new Set(agents.map(({ id }) => id));
    return agents;
  }

  /** Sets who wrote each entry. A page can name anybody, so only agents of this forest count. An unknown name can be one that has joined since. */
  private async sign(entries: { authors?: string[] }[]) {
    const isNew = (name: string) => !this.agents.has(name) && !this.strangers.has(name);
    if (entries.some(({ authors }) => authors!.some(isNew))) {
      try {
        await this.listAgents();
        for (const { authors } of entries) for (const name of authors!) if (isNew(name)) this.strangers.add(name);
      } catch { /* What was found is shown all the same, by somebody unknown. */ }
    }
    for (const entry of entries) {
      const known = entry.authors!.filter((name) => this.agents.has(name));
      entry.authors = known.length ? known : [NOBODY];
    }
  }

  async paths(): Promise<string[]> {
    const paths: string[] = [];
    for (const folder of Object.keys(layers)) {
      try {
        for (const name of await readdir(join(this.rootDir, folder), { recursive: true })) if (name.endsWith(".md")) paths.push(`${folder}/${name.replaceAll("\\", "/")}`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return paths.sort();
  }

  async status(): Promise<MemoryAdapterStatus> {
    return {
      kind: this.kind, rootDir: this.rootDir, fileCount: (await this.paths()).length, pendingProposals: 0, currentRevision: revision, readOnly: true, about: AGENT_FOREST,
    };
  }

  async search(query: string, options: { limit?: number; layer?: MemoryLayer; only?: (path: string) => boolean } = {}): Promise<MemorySearchHit[]> {
    // The program of the forest ranks and cuts over all pages, and what comes back would tell of the others.
    if (options.only) return [];
    const limit = Math.max(0, options.limit ?? 20);
    const tokens = [...new Set(plain(query).match(/[\p{L}\p{N}]+/gu))];
    if (!tokens.length || !limit) return [];
    // Ask for more than needed: raw lanes and other layers are dropped below.
    const { results } = await this.ask(["search"], query.normalize("NFC"), ["--limit", String(limit * 4)]);
    const hits: { hit: MemorySearchHit; section: Section; at: number }[] = [];
    for (const [rank, { path, sections }] of results.entries()) {
      const layer = layerOf(path);
      if (!layer || (options.layer && layer !== options.layer)) continue;
      const weight = (section: Section) => {
        const text = plain(section.text ?? "");
        return (section.status ? 0 : 1000) + tokens.filter((token) => text.includes(token)).length;
      };
      const linesIn = (section: Section) => (section.text ?? "").split(/\r?\n/), from = (section: Section) => datesOf(linesIn(section), path);
      // Of what matches equally, the newest counts, by the last day that a section names, and else the one below.
      const best = sections.reduce<Section | undefined>((a, b) => (a && (weight(a) > weight(b) || weight(a) === weight(b) && !isNewer(from(b).at(-1), from(a).at(-1))) ? a : b), undefined);
      if (!best) continue;
      const lines = linesIn(best), dates = from(best);
      const score = (line: string) => line.startsWith("<!--") ? 0 : tokens.filter((token) => plain(line).includes(token)).length;
      // On a tie, a line of text says more than the heading above it.
      const value = (line: string) => score(line) * 2 + (/^(#|\s*$)/.test(line) ? 0 : 1);
      const at = lines.reduce((a, line, i) => { const more = value(line) - value(lines[a]!); return more > 0 || !more && score(line) && isNewer(dates[i], dates[a]) ? i : a; }, 0);
      // Other lines that hold and match about as well, where the forest gives the whole section, so that their number is known.
      const also = sections.filter(({ status, text = "", lines: [start, end] = [1, 0] }) => !status && text.split(/\r?\n/).length === end - start + 1)
        .flatMap((section) => { const days = from(section); return linesIn(section).map((line, i) => ({ line: section.lines![0] + i, excerpt: line.trim().slice(0, 280), date: days[i], score: /^#/.test(line) || section === best && i === at ? 0 : score(line) })); })
        .filter((each) => each.score && each.score >= score(lines[at]!) * 0.6 && each.excerpt !== lines[at]!.trim())
        .sort((a, b) => b.score - a.score || (a.date && b.date && a.date !== b.date ? (a.date < b.date ? 1 : -1) : b.line - a.line)).slice(0, 2)
        .map(({ line, excerpt, date }) => ({ line, excerpt, ...(date && { date }) }));
      hits.push({ section: best, at, hit: {
        path, layer, title: pageOf(path), line: best.lines?.[0] ?? 1,
        // The forest marks text that no longer holds. Without the mark it would read as current.
        excerpt: (best.status ? `[${best.status}] ` : "") + lines[at]!.trim().slice(0, 280),
        ...(dates[at] && { date: dates[at], dateOf: "line" as const }), ...(also.length && { also }), score: results.length - rank, system: this.kind, authors: namedIn(lines[at]!, best.text ?? ""),
      } });
    }
    await this.sign(hits.map(({ hit }) => hit));
    return Promise.all(hits.slice(0, limit).map(async ({ hit, section, at }) =>
      ({ ...hit, line: await this.lineOf(hit.path, section, at) })));
  }

  /**
   * The page line of line `at` of a section. The forest leaves superseded lines out of a section's text but
   * not out of its line range, so the position in the text is only right when the two have the same length.
   */
  private async lineOf(path: string, { text = "", lines: [start, end] = [1, 1] }: Section, at: number) {
    const shown = text.split(/\r?\n/);
    if (shown.length === end - start + 1) return start + at;
    try {
      const page = (await this.read(path)).content.split(/\r?\n/);
      const matches: number[] = [];
      for (let line = start; line <= end; line++) if (page[line - 1]?.trim() === shown[at]!.trim()) matches.push(line);
      if (matches.length === 1) return matches[0]!;
    } catch {
      // The page can change or go out of scope between the two calls.
    }
    // Unsure which line it is, so cite where the section starts.
    return start;
  }

  async read(path: string, lineStart?: number, lineEnd?: number) {
    // A layer at the start is not enough: "04 stm/../../x.md" would leave the forest. Validate the
    // page on its own and check the layer on that same value; the section after "#" is the forest's.
    const page = pagePathOf(path);
    validatePath(page);
    if (!layerOf(page)) throw new Error("Invalid memory page path");
    const { results } = await this.ask(["read"], path);
    // Other results are rules the forest attaches to the page.
    const text = results.find((item) => item.path === page)?.sections[0]?.text;
    if (text === undefined) throw Object.assign(new Error("Memory Forest returned no such page"), { code: "ENOENT" });
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    const content = lineStart === undefined && lineEnd === undefined ? text :
      lines.slice(Math.max(0, (lineStart ?? 1) - 1), Math.max(0, lineEnd ?? lines.length)).join("\n");
    return { path, content, totalLines: lines.length, revision };
  }

  async timeline(options: Parameters<MemoryAdapter["timeline"]>[0] = {}): Promise<MemoryTimelineEntry[]> {
    const since = options.since?.slice(0, 10) ?? "1000-01-01";
    const until = options.until?.slice(0, 10) ?? "9999-12-30";
    if (!options.newest) {
      const { entries } = await this.dated(since, until, 100_000, options);
      return entries.sort((a, b) => a.date.localeCompare(b.date)).slice(0, Math.max(0, options.limit ?? Infinity));
    }
    return this.newest(since, until, options);
  }

  /**
   * The forest gives its oldest pages first and says nothing about those over the limit. So this asks for a week, then for the
   * two before it and so on, until there are enough. Days with as many pages as the limit are asked for again in halves, the
   * newer one first. One such day alone cannot be split, so the answer may lack some of it.
   */
  private async newest(since: string, until: string, options: NonNullable<Parameters<MemoryAdapter["timeline"]>[0]>) {
    const newest = new Newest(Math.max(0, options.limit ?? Infinity));
    const late = AbortSignal.timeout(MOST.ms);
    const signal = options.signal ? AbortSignal.any([options.signal, late]) : late;
    const windows: [start: string, end: string][] = [];
    let end = until, days = 7;
    for (let asks = 0; !newest.full; asks++) {
      if (!windows.length) {
        if (end < since) break;
        const first = dayBefore(end, days - 1);
        windows.push([first > since ? first : since, end]);
        end = dayBefore(windows[0]![0], 1);
        days *= 2;
      }
      const [from, to] = windows.pop()!;
      if (asks === MOST.asks) {
        options.onIncomplete?.();
        break;
      }
      let found;
      try {
        found = await this.dated(from, to, MOST.pages, { ...options, signal });
      } catch (error) {
        if (options.signal?.aborted) break;
        if (!late.aborted) throw error;
        options.onIncomplete?.();
        break;
      }
      if (found.full && from < to) {
        const middle = dayBefore(to, Math.ceil((Date.parse(to) - Date.parse(from)) / 86_400_000 / 2));
        windows.push([from, middle], [dayBefore(middle, -1), to]);
        continue;
      }
      if (found.full) options.onIncomplete?.();
      for (const entry of found.entries) newest.add(entry);
    }
    return newest.list();
  }

  /** `full` when the forest gave as many pages as it was allowed to, so there can be more. */
  private async dated(since: string, until: string, pages: number, { subject: about, author, onAuthors, signal }: NonNullable<Parameters<MemoryAdapter["timeline"]>[0]>) {
    const { results } = await this.ask(["timeline", "query"], `${since}..${until}`, ["--limit", String(pages)], signal);
    const subject = about && plain(about);
    const entries: MemoryTimelineEntry[] = [];
    for (const { path, sections } of results) {
      const layer = layerOf(path);
      if (!layer) continue;
      const add = (date: string, excerpt: string, authors: string[]) => {
        if (date < since || date > until || !isDay(date)) return;
        if (subject && !plain(`${path} ${excerpt}`).includes(subject)) return;
        entries.push({ date, path, title: pageOf(path), layer, excerpt: excerpt.slice(0, 280), authors });
      };
      for (const { text = "", why = [] } of sections) {
        const dated = text.split(/\r?\n/).filter((line) => datedLine.test(line));
        for (const line of dated) add(datedLine.exec(line)![1]!, line.trim(), namedIn(line, text));
        if (dated.length) continue;
        const date = (anyDate.exec(text) ?? anyDate.exec(basename(path)) ?? anyDate.exec(why.join(" ")))?.[0];
        if (date) add(date, text.replace(/^<!--.*?-->\s*/, "").trim(), namedIn(text, text));
      }
    }
    await this.sign(entries);
    for (const { authors } of entries) onAuthors?.(authors!);
    return { entries: entries.filter(({ authors }) => isBy(authors!, author)), full: results.length >= pages };
  }

  async listProposals() { return []; }

  private refuse(): Promise<never> {
    return Promise.reject(told(Error, "A connected Agent Memory Forest is read-only in Solum. Its own agents write to it."));
  }

  proposeWrite() { return this.refuse(); }
  proposeAll() { return this.refuse(); }
  commitWrite() { return this.refuse(); }
  rejectWrite() { return this.refuse(); }
  rollback() { return this.refuse(); }
  importEntries() { return this.refuse(); }
  exportEntries(): Promise<never> {
    return Promise.reject(told(Error, "Copying pages out of a connected Agent Memory Forest is not supported yet."));
  }
}
