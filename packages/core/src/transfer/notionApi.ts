import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isHere, reach, type Reached } from "../adapters/mcpReach.js";
import { decoded } from "../memory/links.js";
import { textOf, told, type SolumText } from "../texts.js";
import { freeFile, linkTarget, safeName } from "./names.js";
import type { ViewColumn } from "./notionViews.js";
import { blocksHtml, commentHtml, commentsHtml, emojiOf, isUnknown, listOf, linkHtml, notionAddress, objectOf, pageHtml, plainId, plainText, richText, tableHtml, textIn, type CellContext, type Json, type NotionBlock } from "./notionApiHtml.js";
import { tooMuch, TRANSFER_LIMITS, TransferError, type BundleFile } from "./zip.js";

/** The only place that gets the token. */
const NOTION_API = "https://api.notion.com/v1";
/** The last one whose databases are asked directly for their rows. */
const VERSION = "2022-06-28";
/** For what the one above does not know: views, and databases with several sources. */
const NEWER = "2026-03-11";
/** Notion takes about three requests in a second. */
const EVERY = 0.35;
const TRIES = 5;
const MOST_WAIT = 120;
/** Notion is not there when this many different things fail after each other. */
const MOST_FAILED = 3;
const ANSWER_BYTES = 50_000_000, ANSWER_MS = 60_000, FILE_MS = 600_000;
/** An address for a download is good for an hour. */
const FRESH_MS = 30 * 60_000;
/** Deeper than Notion shows anything. */
const MOST_DEEP = 50;

/** Notion did not give what was asked for. The message is for the user. */
export class NotionError extends TransferError {}
/** It answered, and will answer the same again. Only what was asked for is left out. */
class Refused extends Error {
  constructor(readonly status: number) {
    super(`Notion answered with ${status}.`);
  }
}

/** What came from Notion, in the form of an export. `attached` are files whatever they are called: a page can have a .csv or an .md as a file. */
export interface NotionCopy {
  pages: BundleFile[];
  attached: BundleFile[];
  /** The paths of those that did not come. */
  missing: string[];
  /** The views of the tables that came, as Notion says them, and the columns that they speak of. */
  views: { id: string; table: string; data: Json }[];
  columns: Record<string, ViewColumn[]>;
  /** Tables of which Notion did not give all views. */
  viewless: string[];
  /** "pages": those on a page as a whole. "all": also those beside a text. "refused": the connection may not read them. */
  comments: { how: "pages" | "all" | "refused"; count: number };
  /** Pages of which it did not give all comments, although the connection may read them. */
  uncommented: string[];
}

export interface NotionProgress {
  /** Pages and databases that were read, and how many are known by now. */
  read: number;
  known: number;
  files: number;
}

/** Another place and a shorter second are for tests. No request and no setting can give them. */
export interface NotionPlace {
  api?: string;
  second?: number;
}

export interface NotionReading {
  /** Only in memory, and only until the reading ends. */
  token: string;
  signal: AbortSignal;
  /** Also the comments beside a text. Notion gives them only block by block, which takes many times as long. */
  everyComment?: boolean;
  onProgress?(progress: NotionProgress): void;
  place?: NotionPlace;
}

interface Found {
  id: string;
  isTable: boolean;
  title: string;
  /** The page or database that it is below, where Notion says it. */
  parent: string;
  data: Json;
  /** When it came. The addresses of its files are good for an hour from then on. */
  at: number;
  unread: boolean;
  isRead: boolean;
  /** Its text as HTML. Nothing for a row that has only its columns. */
  body: string;
  notGiven: string[];
  rows: string[];
  /** Of a database that has several: each is a table of its own. */
  sources?: string[];
  /** This table is one of those. */
  isSource?: true;
  /** As HTML. Nothing when they could not be read. */
  comments?: { page: string; lines?: string };
  /** Files in the order in which they were found. `null` for one that did not come. */
  files: { name: string; bytes: Uint8Array | null; path: string }[];
  /** Which file of `files` stands where in the properties, and which one is the cover. */
  held: Map<string, number>;
}

const heldAt = (property: Json, index: number) => `${textIn(property.id)} ${index}`;
const isEmptyPage = (found: Found) => !found.body && !found.notGiven.length && !emojiOf(found.data.icon) && !found.held.has("cover") && !found.comments?.page && !found.comments?.lines;
const titleIn = (data: Json) => plainText(data.title) || plainText(Object.values(objectOf(data.properties)).map(objectOf).find(({ type }) => type === "title")?.title);

class Reader {
  private readonly known = new Map<string, Found>();
  private readonly waiting: { tables: Found[]; pages: Found[] } = { tables: [], pages: [] };
  /** Stands for the address of a file until all paths are known. Nobody can have written it into a page. */
  private readonly mark = `file-${randomUUID()}`;
  private readonly api: string;
  private readonly second: number;
  private next = 0;
  private failed = 0;
  private bytes = 0;
  private files = 0;
  private done = 0;
  private readonly views: NotionCopy["views"] = [];
  private readonly viewless = new Set<string>();
  private comments: NotionCopy["comments"];
  /** Notion has answered for comments once, so the connection may read them. */
  private mayComment = false;
  /** Which database a source is of. A view says only the source. */
  private readonly homes = new Map<string, string>();

  constructor(private readonly reading: NotionReading) {
    this.api = reading.place?.api ?? NOTION_API;
    this.second = reading.place?.second ?? 1000;
    this.comments = { how: reading.everyComment ? "all" : "pages", count: 0 };
  }

  // Requests

  private wait = (seconds: number) => sleep(seconds * this.second, undefined, { signal: this.reading.signal });

  private async ask(path: string, body?: Json, version = VERSION): Promise<Json> {
    const { token, signal } = this.reading, url = new URL(this.api + path);
    for (let tries = 1; ; tries++) {
      signal.throwIfAborted();
      const now = Date.now(), at = Math.max(now, this.next);
      this.next = at + EVERY * this.second;
      if (at > now) await sleep(at - now, undefined, { signal });
      let answer: Reached;
      try {
        answer = await reach(url, { ...(body && { json: body }), headers: { Authorization: `Bearer ${token}`, "Notion-Version": version }, local: isHere(url), signal, most: ANSWER_BYTES, within: ANSWER_MS });
      } catch {
        // Its own words are not passed on: they are about a request that has the token in it.
        signal.throwIfAborted();
        if (tries >= TRIES) throw told(NotionError, "Notion could not be reached. Nothing was imported. Try again later.");
        await this.wait(2 ** (tries - 1));
        continue;
      }
      const { status } = answer;
      if (status === 200) {
        const json = parsed(answer.text);
        if (json) {
          this.failed = 0;
          return json;
        }
      }
      if (status === 401) throw told(NotionError, "Notion did not accept this token. Copy it again from the settings of the connection.");
      const isBusy = status === 429 || status === 529;
      if (!isBusy && status !== 200 && status !== 409 && status < 500) {
        this.failed = 0;
        throw new Refused(status);
      }
      if (tries >= TRIES) {
        if (isBusy) throw told(NotionError, "Notion wants Solum to wait for longer. Nothing was imported. Try again later.");
        if (++this.failed >= MOST_FAILED) throw told(NotionError, "Notion could not be reached. Nothing was imported. Try again later.");
        throw new Refused(status);
      }
      const asked = Number(answer.headers["retry-after"]);
      await this.wait(Number.isFinite(asked) && asked > 0 ? Math.min(asked, MOST_WAIT) : 2 ** (tries - 1));
    }
  }

  /** All pages of a list, one after the other. A list that breaks off is an error, and never a short list. */
  private async *lists(path: string, body?: Json, version = VERSION): AsyncGenerator<Json> {
    for (let cursor = "", seen = new Set<string>(); ; seen.add(cursor)) {
      const from = cursor && `&start_cursor=${encodeURIComponent(cursor)}`;
      const answer = await (body ? this.ask(path, { ...body, page_size: 100, ...(cursor && { start_cursor: cursor }) }, version) : this.ask(`${path}${path.includes("?") ? "&" : "?"}page_size=100${from}`, undefined, version));
      yield answer;
      if (answer.has_more !== true) return;
      cursor = textIn(answer.next_cursor);
      if (!cursor || seen.has(cursor)) throw new Refused(200);
    }
  }

  /** The file behind an address that Notion gave. It gets no token, and one that leads on to somewhere else is not followed. */
  private async download(address: string): Promise<Uint8Array | null> {
    const { signal } = this.reading, room = TRANSFER_LIMITS.bytes * 7 / 8 - this.bytes;
    if (!URL.canParse(address)) return null;
    for (let tries = 1; ; tries++) {
      try {
        const { status, bytes } = await reach(new URL(address), { headers: { Accept: "*/*" }, local: isHere(new URL(this.api)), signal, most: room, within: FILE_MS, longest: 16_000, raw: true });
        if (status === 200 && bytes) {
          this.bytes += bytes.byteLength;
          return bytes;
        }
        if (status < 500) return null;
      } catch (error) {
        signal.throwIfAborted();
        if (textOf(error)?.key !== "Could not reach {host}.") return null;
      }
      if (tries >= 2) return null;
      await this.wait(1);
    }
  }

  // Pages

  private add(id: string, data: Json, isTable: boolean, more: Partial<Found> = {}): Found {
    const before = this.known.get(id);
    if (before) return before;
    const parent = objectOf(data.parent), found: Found = {
      id, isTable, title: titleIn(data), parent: plainId(parent.page_id) || plainId(parent.database_id), data, at: Date.now(), unread: false, isRead: false, body: "", notGiven: [], rows: [], files: [], held: new Map(), ...more,
    };
    this.known.set(id, found);
    this.waiting[isTable ? "tables" : "pages"].push(found);
    if (this.known.size + this.files > TRANSFER_LIMITS.files) throw tooMuch();
    this.tell();
    return found;
  }

  private tell() {
    this.reading.onProgress?.({ read: this.done, known: this.known.size, files: this.files });
  }

  /** Takes a file that Notion keeps. One that is somewhere else stays a link, as in an export. Gives its place in `files`. */
  private async take(found: Found, holder: Json, name = ""): Promise<number | undefined> {
    const address = textIn(objectOf(holder.file).url);
    if (!address) return undefined;
    const bytes = await this.download(address), last = URL.canParse(address) ? posix.basename(decoded(new URL(address).pathname)) : "";
    if (this.known.size + ++this.files > TRANSFER_LIMITS.files) throw tooMuch();
    this.tell();
    return found.files.push({ name: name || last || "file", bytes, path: "" }) - 1;
  }

  private async takeHeld(found: Found): Promise<void> {
    if (found.held.size) return;
    const cover = await this.take(found, objectOf(found.data.cover));
    if (cover !== undefined) found.held.set("cover", cover);
    for (const property of Object.values(objectOf(found.data.properties)).map(objectOf)) {
      if (property.type !== "files") continue;
      for (const [i, file] of listOf(property.files).entries()) {
        const at = await this.take(found, file, textIn(file.name));
        if (at !== undefined) found.held.set(heldAt(property, i), at);
      }
    }
  }

  /** A page says only the first 25 of a long relation, and of the people and pages that a text mentions. */
  private async complete(found: Found): Promise<void> {
    for (const property of Object.values(objectOf(found.data.properties)).map(objectOf)) {
      const type = textIn(property.type), list = listOf(property[type]);
      const isCut = type === "relation" ? property.has_more === true : type === "people" ? list.length >= 25 : /^(?:title|rich_text)$/.test(type) && list.filter((run) => run.type === "mention").length >= 25;
      if (!isCut) continue;
      const all: unknown[] = [];
      for await (const { results } of this.lists(`/pages/${found.id}/properties/${encodeURIComponent(decoded(textIn(property.id)))}`)) all.push(...listOf(results).map((item) => item[type]));
      property[type] = all;
    }
  }

  private async tree(found: Found, id: string, depth = 0): Promise<NotionBlock[]> {
    const blocks: NotionBlock[] = [], parents: NotionBlock[] = [];
    for await (const { results } of this.lists(`/blocks/${id}/children`)) {
      for (const item of listOf(results)) {
        const own = plainId(item.id), type = textIn(item.type), data = objectOf(item[type]), block: NotionBlock = { id: own, type, data, children: [] };
        if (!own || !type || item.in_trash === true || item.archived === true) continue;
        blocks.push(block);
        if (type === "child_page" || type === "child_database") await this.child(found, block);
        else if (item.has_children === true) parents.push(block);
        if (/^(?:image|video|audio|pdf|file)$/.test(type)) {
          const web = textIn(objectOf(data.external).url), at = await this.take(found, data, textIn(data.name));
          if (at !== undefined) block.file = { href: `${this.mark}/${at}`, name: found.files[at]!.name };
          else if (web) block.file = { href: web, name: textIn(data.name) };
        }
      }
    }
    // After the files of this list, because their addresses do not last.
    for (const block of parents) {
      if (depth < MOST_DEEP) block.children = await this.tree(found, block.id, depth + 1);
      else found.notGiven.push(block.type);
    }
    return blocks;
  }

  /** A database, also one that the search did not have. Nothing when Notion does not know it. */
  private async database(id: string): Promise<Found | undefined> {
    try {
      return this.known.get(id) ?? this.add(id, await this.ask(`/databases/${id}`), true);
    } catch (error) {
      if (!(error instanceof Refused) || error.status >= 500) throw error;
    }
    // The older version refuses one with several sources, and its search leaves it out.
    const data = await this.ask(`/databases/${id}`, undefined, NEWER).catch((error: unknown): Json => {
      if (error instanceof Refused && error.status < 500) return {};
      throw error;
    });
    const sources = listOf(data.data_sources).map((source) => ({ id: plainId(source.id), name: textIn(source.name) })).filter((source) => source.id);
    if (sources.length < 2 || data.in_trash === true) return undefined;
    const whole = this.add(id, data, false, { sources: sources.map((source) => source.id) });
    for (const source of sources) this.add(source.id, {}, true, { title: source.name || whole.title, parent: id, isSource: true });
    return whole;
  }

  /** The databases that only the search of the newer version has. */
  private async searchSources(): Promise<void> {
    try {
      for await (const { results } of this.lists("/search", { filter: { property: "object", value: "data_source" } }, NEWER)) {
        for (const data of listOf(results)) if (data.object === "data_source" && data.in_trash !== true) this.homes.set(plainId(data.id), plainId(objectOf(data.parent).database_id));
      }
    } catch (error) {
      // What the first search has found is still there.
      if (!(error instanceof Refused)) throw error;
    }
    for (const id of new Set(this.homes.values())) {
      if (!id || this.known.has(id)) continue;
      try {
        await this.database(id);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        this.add(id, {}, true, { unread: true, isRead: true });
      }
    }
  }

  /** A page or a database that stands on a page. The search does not always have them all. */
  private async child(on: Found, { id, type, data }: NotionBlock): Promise<void> {
    const isTable = type === "child_database";
    let found = this.known.get(id);
    try {
      found ??= isTable ? await this.database(id) : this.add(id, await this.ask(`/pages/${id}`), false);
      // A view of a database that is elsewhere looks like one, and the API does not know it.
      if (!found) on.notGiven.push(textIn(data.title) || type);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      found = this.add(id, {}, isTable, { title: textIn(data.title), unread: true, isRead: true });
    }
    if (found && found !== on) found.parent ||= on.id;
  }

  private async readTable(found: Found): Promise<void> {
    const [place, version] = found.isSource ? [`/data_sources/${found.id}`, NEWER] : [`/databases/${found.id}`, VERSION];
    if (!Object.keys(objectOf(found.data.properties)).length) found.data = await this.ask(place, undefined, version);
    for await (const { results, request_status: said } of this.lists(`${place}/query`, {}, version)) {
      for (const data of listOf(results)) {
        const id = plainId(data.id);
        if (!id || data.object !== "page") continue;
        const row = this.add(id, data, false);
        // The search had it earlier, so this one is newer.
        if (!row.isRead) Object.assign(row, { data, title: titleIn(data), at: Date.now(), parent: found.id });
        found.rows.push(id);
        await this.takeHeld(row);
      }
      if (textIn(objectOf(said).incomplete_reason)) found.notGiven.push(`${found.title} (> ${found.rows.length})`);
    }
  }

  /** Each view is asked for by itself, because the list has only their ids. */
  private async readViews(database: Found): Promise<void> {
    const tables = database.sources ?? [database.id];
    const orLess = (error: unknown) => {
      if (!(error instanceof Refused)) throw error;
      for (const id of tables) this.viewless.add(id);
    };
    const ids: string[] = [];
    try {
      for await (const { results } of this.lists(`/views?database_id=${database.id}`, undefined, NEWER)) ids.push(...listOf(results).flatMap(({ id }) => plainId(id) || []));
    } catch (error) {
      orLess(error);
    }
    for (const id of ids) {
      try {
        const data = await this.ask(`/views/${id}`, undefined, NEWER), table = plainId(data.data_source_id);
        // It can show the rows of another database.
        // A dashboard is of no source. One of rows that this token cannot see is named with the database that it stands in.
        const isOwn = !table || (!database.sources && ![...this.homes.values()].includes(database.id));
        const of = isOwn ? tables[0]! : this.known.get(table)?.isSource ? table : this.homes.get(table) ?? "";
        if (this.known.get(of)?.isTable) this.views.push({ id, table: of, data });
        else this.viewless.add(tables[0]!);
      } catch (error) {
        orLess(error);
      }
    }
  }

  /** Of a page, or of one block. Nothing when Notion does not give them. The first answer tells whether the connection may read any. */
  private async commentsOf(found: Found, id: string, seen: Set<string>): Promise<Json[] | undefined> {
    if (this.comments.how === "refused") return undefined;
    const all: Json[] = [];
    try {
      for await (const { results } of this.lists(`/comments?block_id=${id}`, undefined, NEWER)) all.push(...listOf(results).filter((comment) => comment.object === "comment" && !seen.has(textIn(comment.id))));
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      if (error.status === 403 && !this.mayComment) this.comments.how = "refused";
      return undefined;
    }
    this.mayComment = true;
    for (const comment of all) {
      seen.add(textIn(comment.id));
      const files: string[] = [];
      for (const attachment of listOf(comment.attachments)) {
        const at = await this.take(found, attachment);
        if (at !== undefined) files.push(`${this.mark}/${at}`, found.files[at]!.name);
      }
      comment.files = files;
    }
    this.comments.count += all.length;
    return all;
  }
  private async readComments(found: Found, blocks: NotionBlock[]): Promise<void> {
    const seen = new Set<string>(), texts = new Map<string, string>(), order: string[] = [];
    const walk = (list: NotionBlock[]) => {
      for (const { id, type, data, children } of list) {
        if (type === "child_page" || type === "child_database") continue;
        order.push(id);
        texts.set(id, (plainText(data.rich_text) || plainText(data.caption) || (Array.isArray(data.cells) ? data.cells.map(plainText).join(" | ") : "")).replace(/\s+/g, " ").trim());
        walk(children);
      }
    };
    walk(blocks);
    const write = (comments: Json[]) => {
      let place = "";
      return comments.map((comment) => {
        const at = plainId(objectOf(comment.parent).block_id), isNew = at !== place;
        place = at;
        return commentHtml(comment, isNew ? texts.get(at) : undefined);
      }).join("");
    };
    const page = await this.commentsOf(found, found.id, seen);
    if (!page) return;
    found.comments = { page: write(page) };
    if (this.comments.how !== "all") return;
    const lines: Json[] = [];
    for (const id of order) {
      const own = await this.commentsOf(found, id, seen);
      // Without one of them, all of them stay as they were.
      if (!own) return;
      lines.push(...own);
    }
    found.comments.lines = write(lines);
  }

  private async readPage(found: Found): Promise<void> {
    const isRow = this.known.get(found.parent)?.isTable;
    if (!isRow && Date.now() - found.at > FRESH_MS) Object.assign(found, { data: await this.ask(`/pages/${found.id}`), at: Date.now() });
    await this.takeHeld(found);
    await this.complete(found);
    const blocks = await this.tree(found, found.id);
    // A row that was only opened once has an empty line, and is still no page.
    if (blocks.some(({ type, data, children }) => type !== "paragraph" || children.length || plainText(data.rich_text).trim())) found.body = blocksHtml(blocks, (id) => this.titleOf(id));
    await this.readComments(found, blocks);
    this.bytes += found.body.length + (found.comments?.page.length ?? 0) + (found.comments?.lines?.length ?? 0);
  }

  private titleOf(id: string): string {
    const found = this.known.get(id);
    return found ? found.title.replace(/\s+/g, " ").trim() || "Untitled" : notionAddress(id);
  }

  async read(): Promise<NotionCopy> {
    try {
      for await (const { results } of this.lists("/search", {})) {
        for (const data of listOf(results)) {
          const id = plainId(data.id);
          if (id && /^(?:page|database)$/.test(textIn(data.object)) && data.in_trash !== true && data.archived !== true) this.add(id, data, data.object === "database");
        }
      }
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      throw told(NotionError, "Notion does not let this token read. Allow it to read content in the settings of the connection.");
    }
    await this.searchSources();
    if (!this.known.size) throw told(NotionError, "This token cannot see any page. In Notion, open a page and add the connection in its menu under Connections. Then read again.");
    // The tables first: they say which pages are rows, and what is in their columns.
    for (;;) {
      const found = this.waiting.tables.pop() ?? this.waiting.pages.pop();
      if (!found) break;
      if (!found.isRead) {
        try {
          await (found.sources ? this.takeHeld(found) : found.isTable ? this.readTable(found) : this.readPage(found));
          if (found.sources || (found.isTable && !found.isSource)) await this.readViews(found);
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          found.unread = true;
        }
        found.isRead = true;
      }
      this.done++;
      this.tell();
    }
    return this.written();
  }

  // The form of an export

  private written(): NotionCopy {
    const all = [...this.known.values()].sort((a, b) => (a.id < b.id ? -1 : 1)), columns: NotionCopy["columns"] = {}, uncommented: string[] = [], pages: BundleFile[] = [], attached: BundleFile[] = [], missing: string[] = [], taken = new Map<string, Set<string>>();
    // Without its table, a row would lose what the table says about it. So it waits for the next time too.
    for (const found of all) found.unread ||= this.known.get(found.parent)?.isTable === true && this.known.get(found.parent)!.unread;
    const places = new Map<Found, string>(), placeOf = (found: Found): string => {
      const before = places.get(found);
      if (before !== undefined) return before;
      // For a circle, which only a broken answer can have.
      places.set(found, "");
      const above = this.known.get(found.parent), place = above ? posix.join(placeOf(above), this.nameOf(above)) : "";
      places.set(found, place);
      return place;
    };
    for (const found of all) {
      const folder = posix.join(placeOf(found), safeName(found.title || "Untitled")), names = taken.get(folder) ?? new Set<string>();
      taken.set(folder, names);
      for (const file of found.files) {
        file.path = posix.join(folder, freeFile(file.name, names));
        if (file.bytes) attached.push({ path: file.path, bytes: file.bytes });
        else missing.push(file.path);
      }
    }
    const contextOf = (found: Found): CellContext => ({
      titleOf: (id) => this.titleOf(id),
      // From the top, because the table and the page of the row both name it.
      fileAt: (property, index) => {
        const at = found.held.get(heldAt(property, index));
        return at === undefined ? undefined : "/" + linkTarget(found.files[at]!.path);
      },
    });
    for (const found of all) {
      const { id, data, unread } = found, path = posix.join(placeOf(found), this.nameOf(found) + ".html"), above = this.known.get(found.parent), isRow = above?.isTable && !above.unread;
      if (!found.isTable && !found.sources && !unread && this.comments.how !== "refused" && (!found.comments || (this.comments.how === "all" && found.comments.lines === undefined))) uncommented.push(id);
      if (isRow && !unread && isEmptyPage(found)) continue;
      const properties = Object.entries(objectOf(data.properties)).map(([name, property]): [string, Json] => [name, objectOf(property)]);
      const rows = found.rows.map((row) => this.known.get(row)!), cover = found.held.get("cover");
      const unknown = found.isTable ? properties.filter(([name]) => rows.some((row) => isUnknown(objectOf(objectOf(row.data.properties)[name])))) : isRow ? [] : properties.filter(([, property]) => isUnknown(property));
      const placed = (html: string) => html.replaceAll(new RegExp(`${this.mark}/(\\d+)`, "g"), (_, at: string) => linkTarget(posix.relative(posix.dirname(path), found.files[Number(at)]!.path)));
      const sources = found.sources?.map((source) => this.known.get(source)!);
      const body = found.isTable ? this.tableOf(found, properties, rows, contextOf) : sources ? sources.map((source) => `<p>${linkHtml(source.id, this.titleOf(source.id))}</p>`).join("") : placed(found.body);
      if (found.isTable && !unread) columns[id] = properties.map(([name, property]) => columnOf(name, property));
      pages.push({ path, bytes: Buffer.from(pageHtml({
        id, title: found.title, unread, icon: emojiOf(data.icon), cover: cover === undefined ? "" : "/" + linkTarget(found.files[cover]!.path), description: richText(data.description),
        notGiven: [...found.notGiven, ...unknown.map(([name]) => name)], body: unread ? "" : body, ...(!found.isTable && { properties }),
        ...(sources && { sources: sources.map((source) => `${this.titleOf(source.id)}: ${source.unread ? "?" : source.rows.length}`) }),
        comments: found.comments ? commentsHtml(placed(found.comments.page), found.comments.lines === undefined ? undefined : placed(found.comments.lines)) : "",
      }, contextOf(found))) });
    }
    return { pages, attached, missing, views: this.views, columns, viewless: [...this.viewless], comments: this.comments, uncommented };
  }

  private nameOf = (found: Found) => `${safeName(found.title || "Untitled")} ${found.id}`;

  private tableOf(found: Found, columns: [string, Json][], rows: Found[], contextOf: (row: Found) => CellContext): string {
    // Each row has files of its own.
    return tableHtml(found.id, columns.map(([name, { type }]) => [name, textIn(type)]), rows.map((row) => ({ id: row.id, properties: objectOf(row.data.properties), context: contextOf(row) })));
  }
}

/** What is said about a column where a view speaks of it. */
function columnOf(name: string, property: Json): ViewColumn {
  const type = textIn(property.type);
  return { id: decoded(textIn(property.id)), name: name.replace(/\s+/g, " ").trim(), type, options: listOf(objectOf(property[type]).options).map((option) => textIn(option.name)).filter(Boolean) };
}

function parsed(text: string): Json | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : undefined;
  } catch {
    return undefined;
  }
}

/** Refuses what cannot be a token before anything is sent, and never says it back. */
export function checkNotionToken(token: string): string {
  const plain = token.trim();
  if (!/^[\x21-\x7e]{20,400}$/.test(plain)) throw told(NotionError, "This is not a token of Notion. Copy it from the settings of the connection.");
  return plain;
}

/**
 * Reads all that the token can see, and changes nothing in Notion: only GET, and the requests of the API that search and that ask a
 * database for its rows. When it is stopped or Notion goes away, there is nothing. When only one page does not come, that page says so.
 */
export function readNotion(reading: NotionReading): Promise<NotionCopy> {
  return new Reader(reading).read();
}

/** A reading in solumd, as the app shows it. The token is no part of it. */
export interface NotionReadingState extends NotionProgress {
  id: string;
  running: boolean;
  /** All of it is there, and can be looked at and imported. */
  ready?: true;
  stopped?: true;
  error?: string;
  errorText?: SolumText;
}
