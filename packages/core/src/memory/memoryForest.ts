import { isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import { access, chmod, chown, constants, lstat, mkdir, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { countPages, excerptAround, plain, queryTerms, rankPages, type Place, type SearchablePage } from "./ranking.js";
import { datesOf } from "./lineDates.js";
import { retrieve } from "./retrieval.js";
import { assertExecutionAllowed } from "../security/provenanceGate.js";
import type {
  ExecutionGateDecision, MemoryAbout, MemoryAdapter, MemoryAdapterStatus, MemoryApproval, MemoryExportEntry, MemoryLayer,
  MemoryHitScores, MemoryProposal, MemorySearchHit, MemorySystemKind, MemoryTimelineEntry, PageMark, ProvenanceTag, ReviewedChange,
} from "../types.js";
import { outlinedLinks, withoutCode, type MemoryPageListing, type MemoryPageOutline } from "./links.js";
import { proposedText } from "./proposedChange.js";
import { forestProposalReviewDigest } from "./forestReview.js";
import { authorOf, isBy, linesIn, NOBODY } from "./authors.js";
import { isDay, Newest } from "./newest.js";
import { byTime, decidedAt, pageKey, settledTexts, versionAuthor, type DeletedPage, type ForgetPlan, type Forgotten, type MemoryVersions, type PageVersion, type PageVersionList, type PageVersionText, type Revision } from "./versions.js";
import { lockJob } from "../scheduler/jobLock.js";
import { told } from "../texts.js";
import { replaceFile } from "../replaceFile.js";
import { firstSentence } from "../markdown.js";

const READ_AT_ONCE = 16;
const LOOK_AT_ONCE = 128;
/** How much text of one memory stays here between two searches, and for how long. What is over it is read each time. */
const KEPT = { characters: 64_000_000, ms: 30 * 60_000 };
/** A file that changed just now can change again without a new time, because some disks count in steps of up to two seconds. */
const SETTLED_MS = 2_000;
/** How long a change waits for another program that changes the same memory. That takes some milliseconds. */
const LOCK_WAIT_MS = 10_000;

export const folders = {
  xltm: "01-xltm", ltm: "02-ltm", mtm: "03-mtm", stm: "04-stm", daily: "05-daily",
} as const;

/** Receives every decision on a memory commit, allowed or denied. OneDb.recordAudit fits. */
export type MemoryAudit = (entry: ExecutionGateDecision & { actor: string; summary: string }) => void;

type WriteInput = Parameters<MemoryAdapter["proposeWrite"]>[0];
type Page = SearchablePage & { layer: MemoryLayer };
type State = {
  revision: string;
  /** The text of one that is committed or rejected is in `textFile`, because this is read and written whole each time. */
  proposals: MemoryProposal[];
  baseHashes: Record<string, string>;
};
type Snapshot = {
  path: string;
  before: string | null;
  afterHash: string;
  actor: string;
  provenance: ProvenanceTag;
  parent: string;
  /** Missing in one from an earlier version of Solum, as is `action`. */
  at?: string;
  action?: SnapshotAction;
};
type SnapshotAction = "changed" | "deleted" | "restored" | "imported";

/** Where Solum keeps proposals and revisions, apart from the pages. */
export const meta = ".solum-meta";
const stateFile = meta + "/state.json";
const textFile = (proposalId: string) => `${meta}/texts/${proposalId}.txt`;
const revisionFile = (revisionId: string) => `${meta}/revisions/${revisionId}.json`;
const isRevision = /^[\da-f-]{36}$/;
/** What `save` leaves behind when its process ends in the middle. */
const unfinishedFile = /^page\.md\.[\da-f-]{36}\.tmp$/;
/** A save takes milliseconds, so a file of one that is older than this belongs to nobody. */
const UNFINISHED_MS = 60_000;
const DAY_MS = 86_400_000;
/** A state that could not be read, kept under the time at which Solum found that. */
const damagedState = /^state-damaged-(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d\.\d{3}Z)\.json$/;
const dayPattern = /\d{4}-\d{2}-\d{2}/;
const queues = new Map<string, Promise<unknown>>();

/** The looks at folders and files for some pages at once. A look counts from its begin, so that pages that are looked at together share the one at their folder. */
type Looks = Map<string, Promise<void>>;

/** Stands for the exact text of a page, or for no page. */
export function pageHash(content: string | null) {
  return content === null ? "missing" : createHash("sha256").update(content).digest("hex");
}
const hash = pageHash;

/** The page is not the one that its editor saw. `content` is what is there now. */
export class StalePageError extends Error {
  constructor(message: string, readonly content: string | null) {
    super(message);
  }
}

function missing(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** Undefined when it is damaged. After a power cut, a file that was just written can be empty or end in the middle. */
function parsed<T>(data: string): Partial<T> | undefined {
  try {
    const value: unknown = JSON.parse(data);
    return typeof value === "object" && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The system gives no answer for what is there: no permission, a failing disk, or a file that is only in the cloud at the moment. */
function unreadable(error: unknown) {
  return typeof (error as NodeJS.ErrnoException).code === "string" && !missing(error);
}

export function trustedWrite(tag: ProvenanceTag) {
  return tag === "user_direct" || tag === "approved_plan";
}

const isName = (part: string) => !!part && !/[\\:\x00-\x1f]|[. ]$/.test(part);

export function validatePath(path: string) {
  if (!path.split("/").every(isName)) throw new Error("Invalid relative memory path");
}

/** The first top heading of a page. A comment in a block of code begins the same way, and is none. */
export function headingOf(content: string): string | undefined {
  const line = withoutCode(content).findIndex((text) => /^#[ \t]+./.test(text));
  return line < 0 ? undefined : content.split(/\r?\n/)[line]!.slice(1).trim() || undefined;
}

export function titleOf(path: string, content: string) {
  return headingOf(content) ?? basename(path, ".md");
}

/** When a page was changed last, from what `stampOf` has seen. */
const changedIn = (stamp: string) => new Date(Math.round(Number(stamp.split(":", 1)[0]) / 1_000_000));

/** Pages that Solum itself keeps as files. */
export const MARKDOWN: MemoryAbout = { search: "solum", pages: "edit", links: true, copy: true, keeps: "until-changed", outside: "nothing" };

export abstract class MarkdownAdapter implements MemoryAdapter {
  abstract readonly kind: MemorySystemKind;
  readonly rootDir: string;
  protected abstract readonly directories: string[];
  protected abstract layerOf(path: string): MemoryLayer | undefined;
  protected abstract seed(paths: string[]): Promise<void>;
  protected abstract importPath(entry: MemoryExportEntry): string;
  protected async onChange(_paths: string[], _action: string) {}

  /** With a workspace, changes also wait for the other programs on it, such as the solum-mcp of each agent. */
  constructor(rootDir: string, private readonly onAudit?: MemoryAudit, private readonly workspaceDir?: string) {
    this.rootDir = resolve(rootDir);
  }

  // Separate instances connected to the same folder must serialize revision checks.
  private async exclusive<T>(work: () => Promise<T>): Promise<T> {
    const previous = queues.get(this.rootDir) ?? Promise.resolve();
    const next = previous.then(work, work);
    queues.set(this.rootDir, next);
    try {
      return await next;
    } finally {
      if (queues.get(this.rootDir) === next) queues.delete(this.rootDir);
    }
  }

  /**
   * For everything that reads the state and writes it back. Without the lock, the later of two programs would undo what the
   * other had just kept.
   */
  private async changing<T>(work: () => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      const unlock = await this.lock();
      try {
        return await work();
      } finally {
        unlock();
      }
    });
  }

  private async lock(): Promise<() => void> {
    const { workspaceDir } = this;
    if (!workspaceDir) return () => {};
    for (const until = performance.now() + LOCK_WAIT_MS; ;) {
      const unlock = lockJob({ workspaceDir, dbPath: join(workspaceDir, "solum.db") }, `memory ${this.rootDir}`);
      if (unlock) return unlock;
      if (performance.now() > until) throw told(Error, "Another program is changing this memory right now. Nothing was changed here. Try again in a moment.");
      await sleep(2 + Math.random() * 10);
    }
  }

  protected checkPage(path: string) {
    validatePath(path);
    const layer = this.layerOf(path);
    if (!layer || !path.endsWith(".md")) throw new Error("Invalid memory page path");
    return layer;
  }

  // Validate every component, including existing parents of files yet to be created. `checked` holds what was looked at
  // a moment ago, for many pages at once.
  private async local(path: string, checked?: Looks) {
    validatePath(path);
    let current = this.rootDir;
    for (const part of path.split("/")) {
      current = join(current, part);
      let look = checked?.get(current);
      if (!look) {
        // Windows counts letters and not bytes, and only says of such a name that it is not there.
        const long = process.platform === "win32" && part.length > 255;
        look = (long ? Promise.reject(Object.assign(new Error("The name is too long."), { code: "ENAMETOOLONG" })) : lstat(current)).then((found) => { if (found.isSymbolicLink()) throw new Error("Memory path contains a symlink"); });
        checked?.set(current, look);
      }
      try {
        await look;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENAMETOOLONG") throw told(Error, "The name “{name}” is too long for a file. Nothing was changed. A name can have about 250 Latin letters or 80 Korean ones.", { name: [...part].slice(0, 30).join("") + "…" });
        if (!missing(error)) throw error;
        break;
      }
    }
    return join(this.rootDir, path);
  }

  /** The path with the names as the disk has them. A letter such as "é" or "한" can be written in two ways, and files from a Mac often have the other one. */
  private async asOnDisk(path: string): Promise<string> {
    if (/^[\x00-\x7f]*$/.test(path)) return path;
    const found: string[] = [];
    for (const part of path.split("/")) {
      const names = await readdir(join(this.rootDir, ...found)).catch(() => [] as string[]);
      found.push(names.includes(part) ? part : names.find((name) => name.normalize("NFC") === part.normalize("NFC")) ?? part);
    }
    return found.join("/");
  }

  protected async load(path: string, checked?: Looks): Promise<string | null> {
    try {
      return await readFile(await this.local(path, checked), "utf8");
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    }
  }

  /**
   * Pages are read as UTF-8. One in another encoding, such as an old note from Windows, comes in with other characters in
   * place of its own, and writing that back would destroy it. A page that is read-only is so because somebody wants that. `save` puts
   * a new file in its place, which no rights of the old one would stop.
   */
  private async requireEditable(path: string) {
    const file = await this.local(path), bytes = await readFile(file).catch((error: unknown) => {
      if (!missing(error)) throw error;
      return null;
    });
    if (bytes && (!((await stat(file)).mode & 0o222) || await access(file, constants.W_OK).then(() => false, () => true))) throw told(Error, "This page is read-only on the disk, so nothing was changed. To change it, allow that for the file first: {path}", { path });
    if (bytes && !isUtf8(bytes)) throw told(Error, "This page is not saved as UTF-8 text, and a change by Solum would destroy what is in it. Nothing was changed. Save it as UTF-8 in another editor first: {path}", { path });
  }

  protected async save(path: string, content: string) {
    if (!path.startsWith(meta + "/")) await this.requireEditable(path);
    this.kept.delete(path);
    const target = await this.local(path), before = await stat(target).catch((error: unknown) => { if (!missing(error)) throw error; });
    await mkdir(dirname(target), { recursive: true });
    // Not after the page, because with more behind it a long name would not fit any more.
    const tmp = join(dirname(target), `page.md.${randomUUID()}.tmp`);
    try {
      await writeFile(tmp, content, { flag: "wx", mode: 0o600 });
      if (before) {
        // Whoever could read or change the page still can, and nobody else. Where its group cannot be kept, the one of the user gets nothing.
        const { uid, gid } = await stat(tmp), sameGroup = gid === before.gid || await chown(tmp, uid, before.gid).then(() => true, () => false);
        await chmod(tmp, before.mode & (sameGroup ? 0o777 : 0o707)).catch(() => { /* A drive without rights. */ });
      }
      await replaceFile(tmp, target);
    } finally {
      await rm(tmp, { force: true });
    }
  }

  protected async remove(path: string) {
    if (!path.startsWith(meta + "/")) await this.requireEditable(path);
    this.kept.delete(path);
    await rm(await this.local(path), { force: true });
  }

  protected async changedAt(path: string): Promise<Date> {
    return (await stat(await this.local(path))).mtime;
  }

  /** The same, or undefined where that is not known. */
  protected async knownChange(path: string): Promise<Date | undefined> { return this.changedAt(path); }

  /** The day on which a page was changed last, by the calendar of this computer. Undefined where that is not known. */
  protected async changedOn(path: string): Promise<string | undefined> {
    const at = await this.knownChange(path).catch(() => undefined);
    return at && [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
  }

  protected async setChangedAt(path: string, date: Date) {
    await utimes(await this.local(path), date, date);
  }

  private async state(): Promise<State> {
    const data = await this.load(stateFile);
    if (data === null) throw new Error("Memory adapter is not initialized");
    return JSON.parse(data);
  }

  private async keep(state: State) {
    // An earlier version of Solum has left them all in the state.
    const settled = new Set(state.proposals.filter(({ status, content }) => status !== "pending" && content)), texts = [...settled];
    for (let i = 0; i < texts.length; i += READ_AT_ONCE) await Promise.all(texts.slice(i, i + READ_AT_ONCE).map(({ id, content }) => this.save(textFile(id), content)));
    await this.save(stateFile, JSON.stringify({ ...state, proposals: state.proposals.map((item) => (settled.has(item) ? { ...item, content: "" } : item)) }));
  }

  /** `missed` gets the folders that cannot be read. One of them must not hide all the others. */
  protected async pages(missed = new Set<string>()): Promise<string[]> {
    const paths: string[] = [];
    const itemsIn = async (parent: string) => {
      try {
        return await readdir(parent ? await this.local(parent) : this.rootDir, { withFileTypes: true });
      } catch (error) {
        // Without the top there is nothing to show. A folder can be gone since it was listed.
        if (!parent || !(missing(error) || unreadable(error))) throw error;
        if (!missing(error)) missed.add(parent);
        return [];
      }
    };
    const walk = async (parent: string) => {
      for (const item of await itemsIn(parent)) {
        // Other programs take more names, such as "10/3" in the Finder, which is "10:3" on the disk. One of them must not hide the rest.
        if (!isName(item.name)) continue;
        const path = parent ? parent + "/" + item.name : item.name;
        if (item.isDirectory() && (parent || this.directories.includes(item.name))) {
          await walk(path);
        } else if (item.isFile() && path.endsWith(".md") && this.layerOf(path)) {
          paths.push(path);
        }
      }
    };
    await walk("");
    return paths.sort();
  }

  /** The text of a page that `pages` has listed. Null when it is gone since, and when it cannot be read, which `missed` gets. */
  protected async loadListed(path: string, missed: Set<string>, checked?: Looks): Promise<string | null> {
    try {
      return await this.load(path, checked);
    } catch (error) {
      if (!unreadable(error)) throw error;
      missed.add(path);
      return null;
    }
  }

  private missedLast: string[] = [];
  /** The pages and folders that the last `outlines` could not read, so that nobody takes a shorter list for all there is. */
  unreadable(): string[] { return this.missedLast; }

  async init(): Promise<void> {
    await this.changing(async () => {
      for (const folder of [...this.directories, meta + "/revisions"]) {
        await mkdir(await this.local(folder), { recursive: true });
      }
      const data = await this.load(stateFile), state = data === null ? undefined : parsed<State>(data);
      if (typeof state?.revision !== "string" || !Array.isArray(state.proposals)) {
        // The pages are files of their own, so they must not wait for it. Another revision than any before, because nobody knows the last one.
        if (data !== null) await this.setAside();
        await this.save(stateFile, JSON.stringify({ revision: data === null ? "0" : randomUUID(), proposals: [], baseHashes: {} }));
      }
      const missed = new Set<string>(), paths = await this.pages(missed);
      // A memory that cannot be read is not an empty one.
      await this.seed([...paths, ...missed]);
    });
  }

  private async setAside() {
    const name = `state-damaged-${new Date().toISOString().replaceAll(":", "-")}.json`;
    await replaceFile(await this.local(stateFile), await this.local(`${meta}/${name}`)).catch((error: unknown) => { if (!missing(error)) throw error; });
  }

  /** What waited for the user's yes in one of these is in no list any more. */
  async damagedStates(): Promise<{ file: string; at: string }[]> {
    const dir = await this.local(meta);
    return (await readdir(dir)).flatMap((name) => {
      const at = damagedState.exec(name);
      return at ? [{ file: join(dir, name), at: `${at[1]}:${at[2]}:${at[3]}` }] : [];
    });
  }

  async status(): Promise<MemoryAdapterStatus> {
    const state = await this.state();
    return {
      kind: this.kind, rootDir: this.rootDir, fileCount: (await this.pages()).length,
      pendingProposals: state.proposals.filter(p => p.status === "pending").length,
      currentRevision: state.revision, about: MARKDOWN,
    };
  }

  async read(path: string, lineStart?: number, lineEnd?: number) {
    this.checkPage(path);
    path = await this.asOnDisk(path);
    const revision = (await this.state()).revision;
    const text = await this.load(path);
    if (text === null) throw Object.assign(new Error(`ENOENT: no such memory page, ${path}`), { code: "ENOENT" });
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === "") lines.pop();
    const content = lineStart === undefined && lineEnd === undefined ? text :
      lines.slice(Math.max(0, (lineStart ?? 1) - 1), Math.max(0, lineEnd ?? lines.length)).join("\n");
    return { path, content, totalLines: lines.length, revision };
  }

  async search(query: string, options: Parameters<MemoryAdapter["search"]>[1] = {}): Promise<MemorySearchHit[]> {
    const { retrieval } = options;
    const limit = Math.max(0, options.limit ?? 20);
    // Asked before reading, because a memory can be large.
    if (!limit || !queryTerms(query).length) return [];
    const wanted = (path: string) => !options.layer || this.checkPage(path) === options.layer;
    // Links lead across layers, and vectors are kept for all pages, so then the layer is applied at the end. Before anything is
    // read, so that no other page counts for the order of these.
    const allowed = (path: string) => !options.only || options.only(path);
    const pages = await this.texts(retrieval ? allowed : (path) => allowed(path) && wanted(path));
    await countPages(pages);
    const found: { page: typeof pages[number]; score: number; line: number; at: number; also: Place[]; passage?: string; scores?: MemoryHitScores }[] = retrieval
      ? (await retrieve(query, pages, retrieval, options.layer ? Infinity : limit)).filter(({ page }) => wanted(page.path)).slice(0, limit)
      : rankPages(query, pages, limit);
    const authors = await this.authors();
    return Promise.all(found.map(async ({ page, score, line, at, also, passage, scores }) => {
      const texts = page.content.normalize("NFC").split(/\r?\n/), text = texts[line]!, dates = datesOf(texts, page.path);
      const changed = dates[line] ? undefined : await this.changedOn(page.path);
      return { path: page.path, title: page.title, layer: page.layer, line: line + 1,
        excerpt: passage?.trim() ?? excerptAround(text, at), ...(dates[line] ? { date: dates[line], dateOf: "line" as const } : changed && { date: changed, dateOf: "page" as const }),
        ...(also.length && { also: also.map((other) => ({ line: other.line + 1, excerpt: excerptAround(texts[other.line]!, other.at), ...(dates[other.line] && { date: dates[other.line] }) })) }), score, ...(scores && { scores }), system: this.kind, authors: (await authors(page.path))(text) };
    }));
  }

  /**
   * Who wrote a text of a page, line by line: whoever has brought a line that was not there before. A line that came in another
   * way, such as with another editor or an import, has nobody.
   */
  private async authors(): Promise<(path: string) => Promise<(text: string) => string[]>> {
    const written = (await this.state()).proposals.filter(({ status, revisionId }) => status === "committed" && revisionId)
      .sort((a, b) => a.committedAt!.localeCompare(b.committedAt!));
    return async (path) => {
      const by = new Map<string, string>();
      for (const proposal of written) {
        if (proposal.path !== path) continue;
        // What was added is by its author. Of a whole page, only what is new in it.
        const revision = proposal.mode === "append" ? {} : parsed<Snapshot>(await this.load(revisionFile(proposal.revisionId!)) ?? "");
        if (!revision) continue;
        const before = new Set(linesIn(revision.before ?? ""));
        const text = proposal.content || ((await this.load(textFile(proposal.id))) ?? "");
        for (const line of linesIn(text)) if (!before.has(line) && !(proposal.mode === "append" && by.has(line))) by.set(line, authorOf(proposal));
      }
      return (text) => [...new Set(linesIn(text).map((line) => by.get(line) ?? NOBODY))].sort();
    };
  }

  async timeline(options: Parameters<MemoryAdapter["timeline"]>[0] = {}): Promise<MemoryTimelineEntry[]> {
    const entries: MemoryTimelineEntry[] = [];
    const newest = options.newest ? new Newest(Math.max(0, options.limit ?? Infinity)) : undefined;
    const authors = await this.authors(), missed = new Set<string>();
    for (const { path, title, content: text } of await this.texts(undefined, options.signal, missed)) {
      if (options.signal?.aborted) break;
      const by = await authors(path);
      const add = (date: string, excerpt: string) => {
        if (options.since && date < options.since.slice(0, 10)) return;
        if (options.until && date > options.until.slice(0, 10)) return;
        if (options.subject && !plain([title, path, excerpt].join(" ")).includes(plain(options.subject))) return;
        if (!isDay(date)) return;
        const entry = { date, title, path, layer: this.checkPage(path), excerpt: excerpt.slice(0, 280), authors: by(excerpt) };
        options.onAuthors?.(entry.authors);
        if (!isBy(entry.authors, options.author)) return;
        if (newest) newest.add(entry);
        else entries.push(entry);
      };
      const fileDate = basename(path).match(dayPattern)?.[0];
      if (fileDate) add(fileDate, text.trim());
      for (const line of text.split(/\r?\n/)) {
        const date = line.match(dayPattern)?.[0];
        if (date && (date !== fileDate || !line.startsWith("# "))) add(date, line.trim());
      }
    }
    if (missed.size) options.onIncomplete?.();
    if (newest) return newest.list();
    return entries.sort((a, b) => a.date.localeCompare(b.date)).slice(0, Math.max(0, options.limit ?? entries.length));
  }

  async listProposals() {
    return this.exclusive(async () => {
      const { proposals, baseHashes } = await this.state();
      for (const item of proposals) {
        if (item.status !== "pending") continue;
        if (hash(await this.load(item.path)) !== baseHashes[item.id]) item.stale = true;
      }
      return proposals;
    });
  }

  async proposeWrite(input: WriteInput): Promise<MemoryProposal> {
    return this.changing(async () => {
      const state = await this.state(), proposal = await this.propose(state, input);
      if ((input.layer === "stm" || input.layer === "daily") && trustedWrite(input.provenance)) {
        await this.commit(state, proposal, input.authorModel, input.provenance);
      } else {
        await this.keep(state);
      }
      return proposal;
    });
  }

  async proposeAll(inputs: WriteInput[]): Promise<(MemoryProposal | Error)[]> {
    return this.changing(async () => {
      const state = await this.state(), results: (MemoryProposal | Error)[] = [];
      for (const input of inputs) results.push(await this.propose(state, input).catch((error: Error) => error));
      await this.keep(state);
      return results;
    });
  }

  /** Puts it into the state, which the caller keeps. */
  private async propose(state: State, input: WriteInput): Promise<MemoryProposal> {
    if (this.checkPage(input.path) !== input.layer) throw new Error("Path and memory layer do not match");
    const { seen, replaces = [], ...rest } = input, path = await this.asOnDisk(input.path);
    for (const id of replaces) {
      const old = this.pending(state, id);
      if (old.authorModel !== input.authorModel || old.provenance !== input.provenance) throw new Error("A proposal can only take the place of one by the same author");
    }
    await this.requireEditable(path);
    const before = await this.load(path);
    if (seen === undefined) {
      if (state.revision !== input.baseRevision) throw told(Error, "Stale baseRevision");
    } else if (hash(before) !== seen) {
      throw told(StalePageError, "This page was changed elsewhere while it was open here. Nothing was saved.", undefined, before);
    }
    const proposal: MemoryProposal = {
      ...rest, path, baseRevision: state.revision, mode: input.mode ?? "append", id: randomUUID(), system: this.kind,
      status: "pending", createdAt: new Date().toISOString(),
    };
    // Nobody has decided about them, and what they said is in the new one. Under its own id, so a yes to an older one counts for nothing.
    state.proposals = state.proposals.filter(({ id }) => !replaces.includes(id));
    for (const id of replaces) delete state.baseHashes[id];
    state.baseHashes[proposal.id] = hash(before);
    state.proposals.push(proposal);
    return proposal;
  }

  async commitWrite(proposalId: string, actor: string, provenance: ProvenanceTag, approval: MemoryApproval = {}, review?: ReviewedChange) {
    return this.changing(async () => {
      const state = await this.state();
      const proposal = this.pending(state, proposalId);
      // The owner's yes is bound to the exact reviewed change (#524): checked against the in-lock proposal snapshot,
      // before the gate, the audit and the page write, so a same-id change after an earlier read cannot commit.
      if (review !== undefined) {
        const actual = forestProposalReviewDigest({
          id: proposal.id, path: proposal.path, layer: proposal.layer, mode: proposal.mode, baseRevision: proposal.baseRevision, content: proposal.content,
        });
        if (actual !== review.digest) throw new Error("The pending proposal does not match the reviewed change");
      }
      const summary = `Commit ${proposal.path} (${proposal.layer})`;
      // The target is the proposal, not its path, so an approval covers only the content that was reviewed.
      assertExecutionAllowed(
        { ...approval, action: "memory_commit_upper", target: proposalId, provenance, actor, summary },
        decision => this.onAudit?.({ ...decision, actor, summary }),
      );
      await this.requireEditable(proposal.path);
      return this.commit(state, proposal, actor, provenance);
    });
  }

  async rejectWrite(proposalId: string, provenance: ProvenanceTag) {
    return this.changing(async () => {
      if (provenance !== "user_direct") throw new Error("Rejecting a proposal requires user_direct provenance");
      const state = await this.state();
      const proposal = this.pending(state, proposalId);
      proposal.status = "rejected";
      proposal.rejectedAt = new Date().toISOString();
      delete state.baseHashes[proposalId];
      await this.keep(state);
      return proposal;
    });
  }

  private pending(state: State, proposalId: string) {
    const proposal = state.proposals.find(item => item.id === proposalId);
    if (!proposal || proposal.status !== "pending") throw told(Error, "No pending proposal for this id");
    return proposal;
  }

  // A proposal goes stale when its own page changes, never when another page does.
  private expireProposals(state: State, path: string) {
    for (const item of state.proposals) if (item.path === path) delete state.baseHashes[item.id];
  }

  private async commit(state: State, proposal: MemoryProposal, actor: string, provenance: ProvenanceTag) {
    const { path, content } = proposal;
    if (this.checkPage(path) !== proposal.layer || this.kind !== proposal.system) throw new Error("Invalid proposal");
    const before = await this.load(path);
    if (hash(before) !== state.baseHashes[proposal.id]) throw told(Error, "Page changed since proposal");
    const after = proposedText(proposal, before);
    const { revisionId, at } = await this.snapshot(state, { path, before, actor, provenance, afterHash: hash(after), action: "changed" });
    proposal.status = "committed";
    proposal.committedAt = at;
    proposal.revisionId = revisionId;
    this.expireProposals(state, path);
    await this.applyChange(state, path, before, after, "Committed");
    return { revisionId, path };
  }

  /** Keeps the page as it was, before the change. The state names it once the caller keeps that. */
  private async snapshot(state: State, change: Omit<Snapshot, "parent" | "at"> & { action: SnapshotAction }) {
    const revisionId = randomUUID(), at = new Date().toISOString();
    await this.save(revisionFile(revisionId), JSON.stringify({ ...change, parent: state.revision, at } satisfies Snapshot));
    state.revision = revisionId;
    return { revisionId, at };
  }

  private async applyChange(state: State, path: string, before: string | null, after: string | null, action: string) {
    const write = async (value: string | null) => {
      if (value === null) await this.remove(path);
      else await this.save(path, value);
    };
    try {
      // Inside, because a store of a plugin can report a failure after it has kept the page.
      await write(after);
      await this.onChange([path], action);
      await this.keep(state);
    } catch (error) {
      // Nothing has come to the page, such as when another program has it open. Writing it again would fail in the same way.
      if (await this.load(path).then((now) => now === before, () => false)) throw error;
      try {
        await write(before);
      } catch {
        throw new Error(`${path} could not be changed, and putting back its earlier text failed too. Check the page. The reason was: ${(error as Error).message}`, { cause: error });
      }
      throw error;
    }
  }

  async rollback(revisionId: string, actor: string, provenance: ProvenanceTag, seen?: string) {
    return this.changing(async () => {
      if (provenance !== "user_direct") throw new Error("Rollback requires user_direct provenance");
      if (!isRevision.test(revisionId)) throw new Error("Invalid revision id");
      const snapshot = parsed<Snapshot>(await this.load(revisionFile(revisionId)) ?? "") as Snapshot | undefined;
      if (!snapshot) throw new Error("Unknown revision");
      const state = await this.state();
      this.checkPage(snapshot.path);
      const before = await this.load(snapshot.path);
      // Without `seen`, only a page that is as this change left it. With it, the one that somebody has looked at beside the earlier text.
      if (seen === undefined && hash(before) !== snapshot.afterHash) throw new Error("Page changed since that revision");
      if (seen !== undefined && hash(before) !== seen) throw told(StalePageError, "This page was changed elsewhere while it was open here. Nothing was put back.", undefined, before);
      await this.requireEditable(snapshot.path);
      // Restoring earlier text must not make proposals written against it valid again.
      this.expireProposals(state, snapshot.path);
      const { revisionId: restoredRevision } = await this.snapshot(state, { path: snapshot.path, before, actor, provenance, afterHash: hash(snapshot.before), action: "restored" });
      await this.applyChange(state, snapshot.path, before, snapshot.before, "Restored");
      return { restoredRevision };
    });
  }

  /** A page that Solum writes itself, and would write again. */
  protected upkept(_path: string) { return false; }

  /** The texts that `seed` writes. */
  protected readonly starters: readonly string[] = [];

  /** What was kept of the pages before each change. Missing where Solum cannot promise anything about it. */
  readonly versions: MemoryVersions | undefined = {
    list: (path, limit) => this.versionsOf(path, limit), text: (path, revisionId) => this.versionText(path, revisionId), deleted: () => this.deletedPages(),
    mayDelete: (path) => !this.upkept(path), deletePage: (path, seen, actor) => this.deletePage(path, seen, actor), forgetting: (path) => this.exclusive(async () => (await this.forgettable(await this.state(), path)).plan),
    forget: (digest, path) => this.forget(digest, path),
  };

  /** A file of a revision never changes, so each is read once. */
  private readonly revisions = new Map<string, Revision>();

  private async namesIn(folder: string): Promise<string[]> {
    return readdir(await this.local(folder)).catch((error: unknown) => { if (missing(error)) return []; throw error; });
  }

  /** Of a file of Solum's own, also in a memory whose pages are somewhere else. */
  private async writtenAt(path: string) { return (await stat(await this.local(path))).mtime.toISOString(); }

  /** Oldest first. `damaged` are files that say nothing any more, so nobody can put anything back with them. */
  private async history(state: State): Promise<{ revisions: Revision[]; damaged: string[] }> {
    const ids = (await this.namesIn(meta + "/revisions")).flatMap((name) => (name.endsWith(".json") && isRevision.test(name.slice(0, -5)) ? [name.slice(0, -5)] : []));
    const there = new Set(ids), damaged: string[] = [], fresh = ids.filter((id) => !this.revisions.has(id));
    for (const id of this.revisions.keys()) if (!there.has(id)) this.revisions.delete(id);
    const committed = new Map(state.proposals.flatMap((proposal) => (proposal.revisionId ? [[proposal.revisionId, proposal] as const] : [])));
    for (let i = 0; i < fresh.length; i += READ_AT_ONCE) {
      await Promise.all(fresh.slice(i, i + READ_AT_ONCE).map(async (id) => {
        const data = await this.load(revisionFile(id));
        if (data === null) return;
        const { path, before, afterHash, actor = "", provenance = "agent_service", parent = "", at, action } = parsed<Snapshot>(data) ?? {};
        if (typeof path !== "string" || before === undefined || typeof afterHash !== "string") return void damaged.push(id);
        this.revisions.set(id, {
          id, path, at: at ?? committed.get(id)?.committedAt ?? await this.writtenAt(revisionFile(id)), parent, actor, provenance, beforeHash: hash(before), afterHash, title: before === null ? undefined : titleOf(path, before),
          action: action ?? (actor === "reprise_migration" ? "imported" : "changed"),
        });
      }));
    }
    return { revisions: byTime([...this.revisions.values()], state.revision), damaged };
  }

  private async versionsOf(path: string, limit = Infinity): Promise<PageVersionList> {
    return this.exclusive(async () => {
      this.checkPage(path);
      const state = await this.state(), page = await this.load(path), now = hash(page), found = (await this.history(state)).revisions.filter((item) => pageKey(item.path) === pageKey(path));
      const proposals = new Map(state.proposals.map((proposal) => [proposal.revisionId, proposal]));
      const versions = found.map((item, i): PageVersion => ({
        revision: item.id, at: item.at, action: item.afterHash === hash(null) ? "deleted" : item.beforeHash === hash(null) && item.action === "changed" ? "created" : item.action,
        ...versionAuthor(item, proposals.get(item.id)), there: item.beforeHash !== hash(null), isNow: item.afterHash === now, sameAsNow: item.beforeHash === now,
        changedOutside: (found[i + 1]?.beforeHash ?? now) !== item.afterHash,
      })).reverse();
      return { versions: versions.slice(0, limit), total: versions.length };
    });
  }

  private async versionText(path: string, revisionId: string): Promise<PageVersionText> {
    return this.exclusive(async () => {
      this.checkPage(path);
      const state = await this.state(), found = (await this.history(state)).revisions.filter((item) => pageKey(item.path) === pageKey(path)), at = found.findIndex(({ id }) => id === revisionId);
      const textBefore = async (id: string) => (parsed<Snapshot>(await this.load(revisionFile(id)) ?? "")?.before);
      const item = found[at], before = item && await textBefore(item.id);
      if (!item || before === undefined) throw told(Error, "Stale choice: this earlier version is not kept any more. Nothing was changed.");
      const now = await this.load(path);
      // Nobody keeps the text after a change. It is the one before the next change, the page now, or what the proposal said.
      const written = async () => {
        const proposal = state.proposals.find((one) => one.revisionId === revisionId), text = proposal && (proposal.content || await this.load(textFile(proposal.id)));
        return text === undefined || text === null ? undefined : proposedText({ ...proposal!, content: text }, before);
      };
      let after: string | null | undefined;
      for (const text of [async () => (item.afterHash === hash(null) ? null : undefined), async () => now, async () => (found[at + 1] ? textBefore(found[at + 1]!.id) : undefined), written]) {
        const candidate = await text();
        if (candidate !== undefined && hash(candidate) === item.afterHash) { after = candidate; break; }
      }
      return { before, ...(after !== undefined && { after }), now, isNow: hash(now) === item.afterHash };
    });
  }

  /** The last change of each page that is gone now because of it, by the key of its path. */
  private async inTrash(revisions: Revision[]): Promise<Map<string, Revision>> {
    const last = new Map(revisions.map((item) => [pageKey(item.path), item]));
    for (const [key, item] of last) if (item.afterHash !== hash(null) || item.beforeHash === hash(null) || await this.load(item.path).catch(() => "") !== null) last.delete(key);
    return last;
  }

  private async deletedPages(): Promise<DeletedPage[]> {
    return this.exclusive(async () => {
      const state = await this.state(), gone = await this.inTrash((await this.history(state)).revisions);
      return byTime([...gone.values()], state.revision).map((item) => ({ path: item.path, title: item.title!, revision: item.id, at: item.at, ...versionAuthor(item) })).reverse();
    });
  }

  /** Into the trash: its text stays with the change, so that `rollback` brings it back. */
  private async deletePage(path: string, seen: string, actor: string) {
    return this.changing(async () => {
      this.checkPage(path);
      path = await this.asOnDisk(path);
      if (this.upkept(path)) throw told(Error, "Solum writes this page itself, so it cannot be deleted.");
      const before = await this.load(path);
      if (before === null || hash(before) !== seen) throw told(StalePageError, "This page was changed elsewhere while it was open here. Nothing was deleted.", undefined, before);
      await this.requireEditable(path);
      const state = await this.state();
      this.expireProposals(state, path);
      const { revisionId } = await this.snapshot(state, { path, before, actor, provenance: "user_direct", afterHash: hash(null), action: "deleted" });
      await this.applyChange(state, path, before, null, "Deleted");
      return { revisionId };
    });
  }

  /**
   * Everything that has an earlier text of this page, or of all pages. What no page is known for goes with either: it is of no use
   * to anybody, and can have such a text.
   */
  private async forgettable(state: State, path?: string) {
    if (path !== undefined) this.checkPage(path);
    const { revisions, damaged } = await this.history(state), key = path === undefined ? undefined : pageKey(path), ours = (other: string) => key === undefined || pageKey(other) === key;
    const versions = revisions.filter((item) => ours(item.path)), trash = await this.inTrash(revisions);
    const { going, orphans } = await this.settled(state, (proposal) => ours(proposal.path));
    const lists: string[] = [];
    for (const name of (await this.namesIn(meta)).filter((name) => damagedState.test(name))) {
      const data = path === undefined ? "" : await this.load(`${meta}/${name}`) ?? "";
      if (path === undefined || [path.normalize("NFC"), path.normalize("NFD")].some((name) => data.includes(JSON.stringify(name)))) lists.push(`${meta}/${name}`);
    }
    const files = [...damaged.map(revisionFile), ...orphans, ...await this.unfinished()];
    const plan: ForgetPlan = {
      versions: versions.length, proposals: going.length, pages: new Set(versions.map((item) => pageKey(item.path))).size, deletedPages: [...trash.keys()].filter((other) => key === undefined || other === key).length,
      damagedLists: lists.length, otherFiles: files.length, waiting: state.proposals.filter(({ status, path }) => status === "pending" && ours(path)).length,
      ...(versions[0] && { oldest: versions[0].at }), digest: hash(JSON.stringify([this.kind, this.rootDir, key ?? null, versions.map(({ id }) => id), going.map(({ id }) => id).sort(), lists, files.sort()])),
    };
    return { plan, versions, going, files: [...lists, ...files] };
  }

  /** Decided proposals whose text can have what is in no page now, and texts whose proposal nobody knows any more. */
  private async settled(state: State, wanted: (proposal: MemoryProposal) => boolean) {
    const kept = new Set(await this.namesIn(meta + "/texts")), known = new Set(state.proposals.map(({ id }) => id + ".txt")), going: MemoryProposal[] = [];
    const pages = new Map<string, Set<string>>(), linesOf = async (path: string) => {
      const lines = pages.get(path) ?? new Set(linesIn(await this.load(path).catch(() => "") ?? ""));
      pages.set(path, lines);
      return lines;
    };
    for (const proposal of state.proposals) {
      if (proposal.status === "pending" || !wanted(proposal) || !(proposal.content || kept.has(proposal.id + ".txt") || settledTexts(proposal).length < proposal.evidenceRefs.length)) continue;
      // What was added and is all still there is no earlier text. It says who wrote those lines.
      if (proposal.status === "committed" && proposal.mode === "append") {
        const lines = await linesOf(proposal.path), text = proposal.content || await this.load(textFile(proposal.id)) || "";
        if (linesIn(text).every((line) => lines.has(line))) continue;
      }
      going.push(proposal);
    }
    return { going, orphans: [...kept].filter((name) => !known.has(name)).map((name) => `${meta}/texts/${name}`) };
  }

  /** Files of a save that was cut off. They have the text of a page, and nothing ever reads them. */
  private async unfinished(): Promise<string[]> {
    const found: string[] = [], over = async (path: string) => Date.now() - Date.parse(await this.writtenAt(path)) > UNFINISHED_MS;
    const walk = async (parent: string) => {
      for (const item of await readdir(await this.local(parent), { withFileTypes: true }).catch(() => [])) {
        const path = `${parent}/${item.name}`;
        if (item.isDirectory() && isName(item.name)) await walk(path);
        else if (item.isFile() && unfinishedFile.test(item.name) && await over(path)) found.push(path);
      }
    };
    for (const folder of [...this.directories, meta]) await walk(folder);
    for (const name of await readdir(this.rootDir)) if (unfinishedFile.test(name) && await over(name)) found.push(name);
    return found;
  }

  private async forget(digest: string, path?: string): Promise<Forgotten> {
    return this.changing(async () => {
      const state = await this.state(), found = await this.forgettable(state, path);
      if (found.plan.digest !== digest) throw told(Error, "Stale list: an earlier version was added or removed since you looked. Nothing was removed now. Look at the list again.");
      return this.drop(state, found);
    });
  }

  private async drop(state: State, { versions, going, files }: { versions: Revision[]; going: MemoryProposal[]; files: string[] }): Promise<Forgotten> {
    if (!versions.length && !going.length && !files.length) return { versions: 0, proposals: [], filesLeft: 0 };
    for (const proposal of going) Object.assign(proposal, { content: "", evidenceRefs: settledTexts(proposal) });
    if (going.length) await this.keep(state);
    let filesLeft = 0;
    const paths = [...versions.map(({ id }) => revisionFile(id)), ...going.map(({ id }) => textFile(id)), ...files];
    for (let i = 0; i < paths.length; i += READ_AT_ONCE) {
      // One that cannot go must not keep the others. The list has it again the next time.
      await Promise.all(paths.slice(i, i + READ_AT_ONCE).map(async (path) => rm(await this.local(path), { force: true }).catch(() => { filesLeft++; })));
    }
    for (const { id } of versions) this.revisions.delete(id);
    return { versions: versions.length, proposals: going.map(({ id }) => id), filesLeft };
  }

  async forgetOld({ versionDays, trashDays }: { versionDays: number; trashDays: number }, now = new Date()) {
    return this.changing(async () => {
      const before = (days: number) => (days > 0 ? new Date(now.getTime() - days * DAY_MS).toISOString() : ""), old = before(versionDays), oldTrash = before(trashDays);
      const state = await this.state(), { revisions, damaged } = await this.history(state), trash = await this.inTrash(revisions);
      const gone = new Set([...trash].flatMap(([key, item]) => (item.at < oldTrash ? [key] : [])));
      // A page in the trash goes by the days for the trash, so its last text stays until then.
      const versions = revisions.filter((item) => gone.has(pageKey(item.path)) || item.at < old && trash.get(pageKey(item.path)) !== item);
      const { going, orphans } = await this.settled(state, (proposal) => gone.has(pageKey(proposal.path)) || decidedAt(proposal) < old);
      const files: string[] = [];
      for (const path of old ? [...damaged.map(revisionFile), ...orphans, ...(await this.namesIn(meta)).filter((name) => damagedState.test(name)).map((name) => `${meta}/${name}`)] : []) if (await this.writtenAt(path) < old) files.push(path);
      if (old) files.push(...await this.unfinished());
      const dropped = await this.drop(state, { versions, going, files });
      return { ...dropped, versions: versions.filter((item) => !gone.has(pageKey(item.path))).length, pages: gone.size };
    });
  }

  /** All of it or nothing: what is made of this would silently lack the rest. */
  async exportEntries(): Promise<MemoryExportEntry[]> {
    const entries: MemoryExportEntry[] = [], missed = new Set<string>();
    for (const path of await this.pages(missed)) {
      const content = await this.loadListed(path, missed);
      if (missed.size) break;
      if (content === null) continue;
      entries.push({ path, content, title: titleOf(path, content), layer: this.checkPage(path),
        updatedAt: (await this.changedAt(path)).toISOString() });
    }
    for (const path of missed) throw told(Error, "This page or folder of the memory cannot be read: {path}", { path });
    return entries;
  }

  /** What a page has while it is the same, or undefined where only its text can tell. */
  protected async stampOf(path: string, checked?: Looks): Promise<{ stamp: string; settled: boolean } | undefined> {
    const folder = dirname(path);
    if (folder !== ".") await this.local(folder, checked);
    // One look at the file itself is enough, because this comes by for every page at every search. A link is left to `load`, which refuses it.
    const file = join(this.rootDir, path), look = await lstat(file, { bigint: true }), { mtimeNs, ctimeNs, size, ino } = look;
    if (!look.isSymbolicLink()) checked?.set(file, Promise.resolve());
    const changed = Number((mtimeNs > ctimeNs ? mtimeNs : ctimeNs) / 1_000_000n);
    return { stamp: [mtimeNs, ctimeNs, size, ino].join(":"), settled: Date.now() - changed > SETTLED_MS };
  }

  private readonly kept = new Map<string, { stamp: string; page: Page }>();
  private forgetting: NodeJS.Timeout | undefined;

  /**
   * The pages with their texts, by path. Each file is looked at every time, and read when it is not the one from the last time. What
   * was changed or deleted since then is never used, and leaves here with the next look at the latest. `missed` gets what cannot be read.
   */
  private async texts(wanted: (path: string) => boolean = () => true, signal?: AbortSignal, missed = new Set<string>()): Promise<Page[]> {
    const listed = await this.pages(missed), there = new Set(listed), paths = listed.filter(wanted), pages: Page[] = [];
    let room = KEPT.characters;
    for (const [path, { page }] of this.kept) {
      if (there.has(path)) room -= page.content.length;
      else this.kept.delete(path);
    }
    for (let i = 0; i < paths.length && !signal?.aborted; i += LOOK_AT_ONCE) {
      const batch = paths.slice(i, i + LOOK_AT_ONCE), checked: Looks = new Map();
      // Before the texts, so that a change in between counts as one the next time.
      const now = await Promise.all(batch.map((path) => this.stampOf(path, checked).catch((error: unknown) => { if (unreadable(error)) missed.add(path); else if (!missing(error)) throw error; })));
      const found = batch.map((path, j) => {
        const old = this.kept.get(path);
        if (old && old.stamp === now[j]?.stamp) return old.page;
        if (this.kept.delete(path)) room += old!.page.content.length;
        return undefined;
      });
      const changed = batch.flatMap((_, j) => (found[j] ? [] : [j]));
      for (let k = 0; k < changed.length; k += READ_AT_ONCE) {
        await Promise.all(changed.slice(k, k + READ_AT_ONCE).map(async (j) => {
          const path = batch[j]!, content = await this.loadListed(path, missed, checked);
          if (content === null) return;
          const page = found[j] = { path, layer: this.checkPage(path), content, title: titleOf(path, content) };
          if (!now[j]?.settled || content.length > room) return;
          this.kept.set(path, { stamp: now[j]!.stamp, page });
          room -= content.length;
        }));
      }
      for (const page of found) if (page) pages.push(page);
    }
    clearTimeout(this.forgetting);
    this.forgetting = setTimeout(() => this.kept.clear(), KEPT.ms).unref();
    return pages;
  }

  async markOf(path: string, before?: PageMark | null): Promise<PageMark | null> {
    this.checkPage(path);
    try {
      // Before the text, as in `outlines`. The time of a page that changed just now can stay the same with the next change.
      const look = await this.stampOf(path), stamp = look?.settled ? look.stamp : undefined;
      if (stamp !== undefined && before?.stamp === stamp) return before;
      const content = await this.load(path);
      return content === null ? null : { hash: hash(content), stamp };
    } catch (error) {
      if (missing(error)) return null;
      throw error;
    }
  }

  /** What a list has of a page before it is read. */
  private listed(path: string) { return { path, layer: this.checkPage(path), ...(this.upkept(path) && { upkept: true as const }) }; }

  private outlined = new Map<string, { stamp?: string; outline: MemoryPageOutline }>();

  /**
   * Reads only the pages that have changed since the last time, because a memory can be large. `began` gets all of them before the
   * first is read, and when each was changed as soon as that is known.
   */
  async outlines(began?: (paths: string[], times: ReadonlyMap<string, string>) => void): Promise<MemoryPageOutline[]> {
    const missed = new Set<string>(), paths = await this.pages(missed), known = this.outlined, next: typeof known = new Map();
    const stamps = new Map<string, string>(), times = new Map<string, string>();
    const careful = async <T>(path: string, look: () => Promise<T>) => {
      try {
        return await look();
      } catch (error) {
        if (unreadable(error)) missed.add(path);
        else if (!missing(error)) throw error;
        return undefined;
      }
    };
    const outline = (path: string, checked: Looks) => careful(path, async () => {
      if (missed.has(path)) return undefined;
      const stamp = stamps.get(path), old = known.get(path);
      if (stamp !== undefined && old?.stamp === stamp) return old;
      const content = await this.loadListed(path, missed, checked);
      if (content === null) return undefined;
      const found = { stamp, outline: { ...this.listed(path), title: titleOf(path, content), first: firstSentence(content),
        updatedAt: times.get(path) ?? (await this.knownChange(path))?.toISOString(),
        ...(this.starters.includes(content) && { starter: true as const }), links: outlinedLinks(content) } };
      // At once and not at the end, for `outlinesSoon` and for another list that is asked for meanwhile.
      known.set(path, found);
      return found;
    });
    began?.(paths, times);
    // Of all pages before the texts, so that a change in between counts as one the next time, and the newest page is known at once.
    for (let i = 0; i < paths.length; i += LOOK_AT_ONCE) {
      const checked: Looks = new Map();
      await Promise.all(paths.slice(i, i + LOOK_AT_ONCE).map((path) => careful(path, async () => {
        const stamp = (await this.stampOf(path, checked))?.stamp;
        if (stamp === undefined) return;
        stamps.set(path, stamp);
        times.set(path, changedIn(stamp).toISOString());
      })));
    }
    for (let i = 0; i < paths.length; i += READ_AT_ONCE) {
      const batch = paths.slice(i, i + READ_AT_ONCE), checked: Looks = new Map();
      for (const [j, found] of (await Promise.all(batch.map((path) => outline(path, checked)))).entries()) if (found) next.set(batch[j]!, found);
    }
    this.outlined = next;
    this.missedLast = [...missed].sort();
    return [...next.values()].map((found) => found.outline);
  }

  private outlining: { all: Promise<MemoryPageOutline[]>; begun: Promise<[paths: string[], times: ReadonlyMap<string, string>]> } | undefined;

  /**
   * The list for somebody who looks at the screen. The first time, each page has to be read for its title, which takes seconds in a
   * large memory or on a slow disk. Then a page that was not read yet goes by the name of its file, and `reading` says how many do.
   * The reading goes on, so whoever asks again gets more, and in the end the same as from `outlines`.
   */
  async outlinesSoon(patienceMs = 150): Promise<MemoryPageListing> {
    const underWay = this.outlining, waited = new AbortController();
    const { all, begun } = underWay ?? (this.outlining = this.startOutlining());
    try {
      const pages = await Promise.race([all, sleep(patienceMs, undefined, { signal: waited.signal })]);
      if (pages && !underWay) return { pages };
    } catch (error) {
      if (!underWay) throw error;
    } finally { waited.abort(); }
    // Another one began to read before this question. Once it is through, there is only a look at each page left.
    if (!this.outlining && underWay) return { pages: await this.outlines() };
    // The same list that is being read, because to go through the folders once more would have to wait behind all of that.
    const left = new Set(this.missedLast), [paths, times] = await begun, listed = paths.filter((path) => !left.has(path));
    const reading = listed.filter((path) => !this.outlined.has(path)).length;
    if (!reading) return { pages: underWay ? await all.then(() => this.outlines(), () => this.outlines()) : await all };
    return { reading, pages: listed.map((path) => this.outlined.get(path)?.outline ?? { ...this.listed(path), title: basename(path, ".md"), updatedAt: times.get(path) }) };
  }

  private startOutlining() {
    let all!: Promise<MemoryPageOutline[]>;
    const begun = new Promise<[string[], ReadonlyMap<string, string>]>((resolve, reject) => {
      all = this.outlines((...found) => resolve(found)).finally(() => { this.outlining = undefined; });
      all.catch(reject);
    });
    begun.catch(() => {});
    return { all, begun };
  }

  /** Only the dedicated Reprise importer pages are eligible for guarded replacement. */
  async upsertImportedCapture(entry: MemoryExportEntry, previousPageHash?: string, copiedPageHashes: string[] = []): Promise<string> {
    return this.changing(async () => {
      if (entry.layer !== "daily" || !/^05-daily\/reprise\/reprise-[0-9a-f]{32}\.md$/.test(entry.path)) {
        throw new Error("Invalid imported capture path");
      }
      const path = this.importPath(entry);
      if (this.checkPage(path) !== "daily") throw new Error("Invalid imported capture layer");
      const before = await this.load(path);
      const afterHash = hash(entry.content);
      if (before === entry.content) return afterHash; // A prior attempt may have saved the page already.
      const beforeHash = hash(before);
      // A freshly migrated destination may already hold an exact copy of a page indexed elsewhere.
      const copied = previousPageHash === undefined && before !== null && copiedPageHashes.includes(beforeHash);
      if (beforeHash !== (previousPageHash ?? "missing") && !copied) {
        throw new Error("Imported capture page changed or disappeared locally; not overwritten");
      }
      await this.requireEditable(path);
      const state = await this.state();
      await this.snapshot(state, { path, before, afterHash, actor: "reprise_migration", provenance: "ocr", action: "imported" });
      this.expireProposals(state, path);
      await this.applyChange(state, path, before, entry.content, "Imported Reprise capture");
      return afterHash;
    });
  }

  async previewImport(entries: MemoryExportEntry[]) {
    return this.exclusive(async () => {
      const planned = new Map<string, string>(), seen: string[] = [];
      let same = 0, renamed = 0;
      for (const entry of entries) {
        validatePath(entry.path);
        const wanted = this.importPath(entry);
        this.checkPage(wanted);
        const { path, there } = await this.freePath(wanted, entry.content, async (path) => planned.get(path) ?? await this.load(path));
        if (there) same++;
        else {
          planned.set(path, entry.content);
          if (path !== wanted) renamed++;
        }
        seen.push(path, hash(entry.content), String(there));
      }
      return { same, renamed, digest: hash(JSON.stringify([this.kind, this.rootDir, seen])) };
    });
  }

  /** Where a page can go: its own name, or the first one with a number that is free or holds the same text already. */
  private async freePath(wanted: string, content: string, load: (path: string) => Promise<string | null>) {
    let path = wanted, existing = await load(path);
    for (let i = 2; existing !== null && existing !== content; i++) {
      path = wanted.slice(0, -3) + "-" + i + ".md";
      existing = await load(path);
    }
    return { path, there: existing !== null };
  }

  async importEntries(entries: MemoryExportEntry[], actor: string) {
    return this.changing(async () => {
      const state = await this.state();
      const pages = entries.map(entry => {
        validatePath(entry.path);
        const path = this.importPath(entry);
        this.checkPage(path);
        return { ...entry, path };
      });
      const added: string[] = [];
      try {
        for (const entry of pages) {
          const { path, there } = await this.freePath(entry.path, entry.content, (path) => this.load(path));
          if (there) continue;
          added.push(path);
          await this.save(path, entry.content);
          const date = new Date(entry.updatedAt);
          if (Number.isFinite(date.getTime())) await this.setChangedAt(path, date);
        }
        if (added.length) {
          state.revision = randomUUID();
          await this.onChange(added, "Imported by " + actor.replace(/[\r\n]/g, " "));
          await this.keep(state);
        }
        return { imported: added.length };
      } catch (error) {
        for (const path of added) await this.remove(path);
        throw error;
      }
    });
  }
}

/** The first page of a day in a new memory. Solum wrote it, not the user. */
export const WELCOME_NOTE = "# Welcome to Solum\n\nCapture today's notes in your daily journal.\n";
const FIRST_INDEX = "# Memory Forest\n\nKeep enduring workspace principles here.\n";

export class MemoryForestAdapter extends MarkdownAdapter implements MemoryAdapter {
  readonly kind = "memory-forest";
  protected readonly directories = Object.values(folders);
  protected override readonly starters = [FIRST_INDEX, WELCOME_NOTE];

  protected layerOf(path: string) {
    return (Object.keys(folders) as Array<keyof typeof folders>).find(layer => path.startsWith(folders[layer] + "/"));
  }

  protected async seed(paths: string[]) {
    if (paths.length) return;
    await this.save("01-xltm/index.md", FIRST_INDEX);
    // The local day. Before nine in the morning in Seoul, it is still yesterday in UTC.
    const now = new Date(), day = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
    await this.save("05-daily/" + day + ".md", WELCOME_NOTE);
  }

  protected importPath(entry: MemoryExportEntry) {
    const path = entry.path.replace(/^topics\//, "");
    if (this.layerOf(path)) return path;
    return (entry.layer === "wiki" ? "03-mtm/wiki" : folders[entry.layer]) + "/" + entry.path;
  }
}
