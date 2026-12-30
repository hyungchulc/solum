import { createHash } from "node:crypto";
import { McpError } from "../adapters/mcpReach.js";
import type { OneDb } from "../db/oneDb.js";
import { told } from "../texts.js";
import { isElement, parseHtml, textOf, type HtmlElement, type HtmlNode } from "../transfer/html.js";
import { importNotes, previewImport, type ConflictChoice, type ImportOptions, type ImportPreview, type ImportTarget } from "../transfer/importNotes.js";
import type { ImportSource } from "../transfer/notes.js";
import { markdownOf } from "../transfer/notionHtml.js";
import { frontText } from "../transfer/yaml.js";
import { askAppleNotes } from "./appleNotesScript.js";

/** Which folders the user has chosen, and how Notes answered last. No export, sync or restore takes it along: it is a yes for this Mac. */
export const APPLE_NOTES_KEY = "appleNotes.choice";
export const APPLE_NOTES_LIMITS = { folders: 500, chosen: 50, found: 50, texts: 300, notes: 50, noteChars: 400_000, chars: 5_000_000, query: 200 } as const;

export type AppleNotesState = "not-asked" | "allowed" | "refused" | "no-answer" | "unknown";
export interface AppleNotesFolder { id: string; name: string; account: string; /** The folders that it is in, from the top. */ within: string[] }
export interface AppleNotesStatus {
  /** Only a Mac has Apple Notes. */
  supported: boolean;
  /** How it was at `at`. macOS is not asked again to show this. */
  state: AppleNotesState;
  at?: string;
  chosen: AppleNotesFolder[];
  running: boolean;
}
export interface FoundAppleNote { id: string; title: string; folder: string; modifiedAt?: string }
export interface AppleNotesHits {
  notes: FoundAppleNote[];
  /** Notes in the chosen folders that have no password. */
  all: number;
  /** Notes with a password. Only their number is known. */
  locked: number;
  /** Chosen folders that are not there any more. */
  missing: number;
  more: boolean;
  /** Notes with another title whose text was not looked through, because there are too many. */
  unread: number;
}
export interface AppleNoteLeft { id: string; title?: string; reason: "locked" | "gone" | "long" }
export interface AppleNotesPreview {
  preview: ImportPreview;
  /** What comes from Notes, by the `source` in the preview. */
  notes: { source: string; id: string; title: string; folder: string; modifiedAt?: string; text: string; attachments: string[] }[];
  left: AppleNoteLeft[];
}

/** Apple Notes did not give what was asked for. */
export class AppleNotesError extends McpError {}

interface Stored { state: AppleNotesState; at: string; chosen: AppleNotesFolder[] }
interface ReadAppleNote { id: string; title: string; html: string; folder: string; created: string | null; modified: string | null; attachments: string[] }
export interface AppleNotesOptions { platform?: NodeJS.Platform; /** Only a test gives another one. */ program?: string; now?: () => Date; /** The first one waits for a person who reads the question of macOS. */ waitMs?: { ask: number; read: number }; maxBytes?: number }

const nfc = (text: string) => text.normalize("NFC");
const RENAMED: Record<string, string> = { tt: "code", strike: "s" };
const BLOCKS = new Set(["div", "p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "table", "object", "blockquote", "pre"]);
const isBlock = (node: HtmlNode) => isElement(node) && BLOCKS.has(node.tag);
const BREAK: HtmlNode = { tag: "br", attrs: new Map(), children: [] };

/** In Notes every line is a <div>. Lines that follow each other become one text with breaks, and an empty one ends a paragraph. */
function tidy(nodes: readonly HtmlNode[]): HtmlNode[] {
  const result: HtmlNode[] = [];
  for (const node of nodes) {
    if (!isElement(node)) {
      // Only how the HTML is written, between two lines.
      if (node.trim() || !node.includes("\n")) result.push(node);
      continue;
    }
    const { tag, children } = node, last = result.at(-1), end = children.at(-1);
    // A picture is an attachment, and those are named.
    if (tag === "img") continue;
    if (tag === "object" || (tag === "div" && children.some(isBlock))) result.push(...tidy(children));
    else if (tag === "div") result.push(...tidy(children), ...(end && isElement(end) && end.tag === "br" ? [] : [BREAK]));
    // Notes puts a list in a list beside the point that it belongs to.
    else if ((tag === "ul" || tag === "ol") && last && isElement(last) && last.tag === "li") last.children.push({ ...node, children: tidy(children) });
    else result.push({ ...node, tag: RENAMED[tag] ?? tag, children: tidy(children) });
  }
  return result;
}

/** The text of a note as Markdown, without the first line when it is the title: Notes takes the title from there. */
export function appleNoteText(html: string, title: string): string {
  const nodes = tidy(parseHtml(nfc(html)).children), end = nodes.findIndex((node) => isElement(node) && (node.tag === "br" || isBlock(node))), top = nodes[0];
  const first = end < 0 ? nodes.length : end > 0 && isBlock(nodes[end]!) ? end : end + 1;
  const isTitle = !!top && (!isBlock(top) || /^h\d$/.test((top as HtmlElement).tag)) && nodes.slice(0, first).map(textOf).join("").trim() === nfc(title).trim();
  return markdownOf(isTitle ? nodes.slice(first) : nodes);
}

/** The same for the same note, however it is called and wherever it is moved. An id of Notes is no name for a file. */
const sourceOf = (id: string) => `${createHash("sha256").update(id).digest("hex").slice(0, 24)}.md`;

/** As the notes that the importer reads, so that it is the one who knows what is new, what has changed and what the user has edited here. */
function filesOf(notes: readonly ReadAppleNote[]): ImportSource {
  return {
    files: notes.map(({ id, title, html, folder, created, modified, attachments }) => {
      const front: [string, unknown][] = [
        ["title", nfc(title).trim() || "Apple Notes"], ["apple_notes_id", id], ["apple_notes_folder", nfc(folder)],
        ...(created ? [["apple_notes_created", created] as [string, unknown]] : []), ...(modified ? [["apple_notes_modified", modified] as [string, unknown]] : []),
        ...(attachments.length ? [["attachments_not_copied", attachments.map(nfc)] as [string, unknown]] : []),
      ];
      return { path: `apple-notes/${sourceOf(id)}`, contentBase64: Buffer.from(`${frontText(front)}\n${appleNoteText(html, title)}\n`).toString("base64") };
    }),
  };
}

/**
 * The notes of the Notes app on this Mac, over its own scripting interface. Solum only reads them, only in folders that the user has
 * chosen, and only when the user asks for something. Its database is never opened.
 */
export class AppleNotes {
  private running?: { stop: AbortController; done: Promise<void> };
  /** The folders as the user saw them last. Only one of these can be chosen. */
  private seen = new Map<string, AppleNotesFolder>();

  constructor(private readonly db: OneDb, private readonly options: AppleNotesOptions = {}) {}

  private get supported() { return (this.options.platform ?? process.platform) === "darwin"; }
  private stored() { return this.db.getSetting<Stored>(APPLE_NOTES_KEY); }

  /** Only what Solum knows already. This never gets to Notes. */
  status(): AppleNotesStatus {
    const stored = this.supported ? this.stored() : null;
    return { supported: this.supported, state: stored?.state ?? "not-asked", ...(stored && { at: stored.at }), chosen: stored?.chosen ?? [], running: !!this.running };
  }

  /** Asks Notes for its folders. The first time, macOS asks the user whether Solum may do that. */
  folders(signal: AbortSignal): Promise<AppleNotesFolder[]> {
    return this.during(signal, async (signal) => {
      const { folders } = await this.ask<{ folders: AppleNotesFolder[] }>({ what: "folders", most: APPLE_NOTES_LIMITS.folders }, signal, this.options.waitMs?.ask ?? 120_000);
      const all = folders.map(({ id, name, account, within }) => ({ id, name: nfc(name), account: nfc(account), within: within.map(nfc) }));
      this.seen = new Map(all.map((folder) => [folder.id, folder]));
      // One that has another name by now is still the same one.
      const stored = this.stored()!;
      this.db.setSetting(APPLE_NOTES_KEY, { ...stored, chosen: stored.chosen.map((folder) => this.seen.get(folder.id) ?? folder) } satisfies Stored);
      return all;
    });
  }

  /** From now on only these. What is being read from others ends. */
  async choose(ids: readonly string[]): Promise<AppleNotesStatus> {
    const chosen = [...new Set(ids)].map((id) => this.seen.get(id)), stored = this.stored();
    if (!stored || chosen.some((folder) => !folder)) throw told(TypeError, "Look at the folders of Apple Notes again before you choose.");
    if (chosen.length > APPLE_NOTES_LIMITS.chosen) throw told(TypeError, "Choose at most {count} folders of Apple Notes.", { count: APPLE_NOTES_LIMITS.chosen });
    await this.stop();
    this.db.setSetting(APPLE_NOTES_KEY, { ...stored, chosen: chosen as AppleNotesFolder[] } satisfies Stored);
    return this.status();
  }

  /** The newest notes, or those with these words in the title or in the text. */
  search(query: string, signal: AbortSignal): Promise<AppleNotesHits> {
    return this.during(signal, async (signal) => {
      const { chosen, folders } = this.chosen();
      const { notes, missing, ...counts } = await this.ask<{ notes: { id: string; title: string; folder: string; modified: string | null }[]; all: number; locked: number; missing: string[]; more: boolean; unread: number }>(
        { what: "list", folders, query: query.slice(0, APPLE_NOTES_LIMITS.query), most: APPLE_NOTES_LIMITS.found, texts: APPLE_NOTES_LIMITS.texts, lookMs: 20_000 }, signal);
      const names = new Map(chosen.map(({ id, name }) => [id, name]));
      return { ...counts, missing: missing.length, notes: notes.map(({ id, title, folder, modified }) => ({ id, title: nfc(title), folder: names.get(folder) ?? "", ...(modified && { modifiedAt: modified }) })) };
    });
  }

  /** What copying these would do. Nothing is written. */
  preview(target: ImportTarget, ids: readonly string[], conflicts: ConflictChoice, signal: AbortSignal): Promise<AppleNotesPreview> {
    return this.during(signal, async (signal) => {
      const { notes, left } = await this.read(ids, signal), files = filesOf(notes);
      return {
        preview: await previewImport(target, files, optionsOf(conflicts)),
        notes: notes.map(({ id, title, html, folder, modified, attachments }) => ({ source: sourceOf(id), id, title: nfc(title), folder: nfc(folder), ...(modified && { modifiedAt: modified }), text: appleNoteText(html, title).slice(0, 1000), attachments: attachments.map(nfc) })),
        left,
      };
    });
  }

  /** Does what the preview with this receipt showed, or nothing. `made` are the new records, for a way back over the trash. */
  copy(target: ImportTarget, ids: readonly string[], conflicts: ConflictChoice, receipt: string, signal: AbortSignal): Promise<{ created: number; updated: number; made: string[] }> {
    return this.during(signal, async (signal) => {
      const { notes } = await this.read(ids, signal), before = this.copies(notes);
      const { created, updated } = await importNotes(target, filesOf(notes), optionsOf(conflicts), receipt);
      return { created, updated, made: [...this.copies(notes)].filter((id) => !before.has(id)) };
    });
  }

  /** Ends what is being read, and waits until the program is over. */
  async stop(): Promise<void> {
    const now = this.running;
    now?.stop.abort();
    await now?.done;
  }

  /** Nothing is read any more and the choice is forgotten. Copies in Solum stay. What macOS allows is changed only there. */
  async disconnect(): Promise<AppleNotesStatus> {
    await this.stop();
    this.seen.clear();
    this.db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(APPLE_NOTES_KEY);
    return this.status();
  }

  private chosen() {
    const chosen = this.stored()?.chosen ?? [];
    if (!chosen.length) throw told(TypeError, "Choose a folder of Apple Notes first.");
    return { chosen, folders: chosen.map(({ id }) => id) };
  }

  private read(ids: readonly string[], signal: AbortSignal) {
    const { folders } = this.chosen(), notes = [...new Set(ids)];
    if (!notes.length || notes.length > APPLE_NOTES_LIMITS.notes) throw told(TypeError, "Choose between 1 and {count} notes.", { count: APPLE_NOTES_LIMITS.notes });
    return this.ask<{ notes: ReadAppleNote[]; left: AppleNoteLeft[] }>({ what: "read", folders, notes, each: APPLE_NOTES_LIMITS.noteChars, room: APPLE_NOTES_LIMITS.chars }, signal);
  }

  private copies(notes: readonly ReadAppleNote[]): Set<string> {
    const find = this.db.sqlite.prepare("SELECT record_id AS id FROM imported_notes WHERE identity = ?");
    return new Set(notes.flatMap(({ id }) => find.all(`apple-notes\n${sourceOf(id)}`).map((row) => row.id as string)));
  }

  /** One at a time: Notes answers one question after the other anyway, and Stop has to know which one is meant. */
  private async during<T>(signal: AbortSignal, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (!this.supported) throw told(AppleNotesError, "Apple Notes can only be read on a Mac.");
    if (this.running) throw told(AppleNotesError, "Solum is still waiting for Apple Notes. Wait for it, or stop it first.");
    const stop = new AbortController(), result = work(AbortSignal.any([signal, stop.signal]));
    this.running = { stop, done: result.then(() => {}, () => {}) };
    try { return await result; } finally { this.running = undefined; }
  }

  private async ask<T>(wanted: object, signal: AbortSignal, timeoutMs = this.options.waitMs?.read ?? 60_000): Promise<T> {
    const end = await askAppleNotes(wanted, { program: this.options.program, timeoutMs, maxBytes: this.options.maxBytes ?? 40_000_000, signal });
    // Stopped, switched off, or somebody has chosen other folders: whatever came until then counts for nothing.
    if (signal.aborted || ("failed" in end && end.failed === "stopped")) throw told(AppleNotesError, "Reading Apple Notes was stopped.");
    const note = (state: AppleNotesState) => this.db.setSetting(APPLE_NOTES_KEY, { chosen: this.stored()?.chosen ?? [], state, at: (this.options.now?.() ?? new Date()).toISOString() } satisfies Stored);
    if ("answer" in end) {
      note("allowed");
      return end.answer as T;
    }
    // It has answered, only with too much.
    if (end.failed === "much") throw told(AppleNotesError, "Apple Notes sent more than Solum takes at once. Choose fewer notes or folders.");
    const code = "code" in end ? end.code : 0;
    if (code === -1743) {
      note("refused");
      throw told(AppleNotesError, "macOS does not let Solum use Apple Notes. Open System Settings, Privacy & Security, Automation, allow Notes for Solum, and try again.");
    }
    // It took too long, it is not open, or it was quit in the middle.
    if (end.failed === "late" || [-1712, -600, -609].includes(code)) {
      note("no-answer");
      throw told(AppleNotesError, "Apple Notes did not answer. Open it, see whether it or macOS waits for you, and try again.");
    }
    note("unknown");
    throw code ? told(AppleNotesError, "Apple Notes answered with the error {code}.", { code }) : told(AppleNotesError, "Apple Notes could not be read. Try again.");
  }
}

const optionsOf = (conflicts: ConflictChoice): ImportOptions => ({ destination: "records", conflicts });
