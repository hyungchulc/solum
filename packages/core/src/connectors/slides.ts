import type { Reached } from "../adapters/mcpReach.js";
import { GoogleError, type GoogleConnection } from "./google.js";

/**
 * Google Slides read-only for the Google account (#521, slice 3g of docs/research/connector-catalog.md): read the
 * title, slides and speaker notes of one presentation (`presentations.get`) and the text and speaker notes of one
 * slide (`presentations.pages.get`), by presentation id. The only scope the default consent asks for is the
 * least-privilege `presentations.readonly`; the write scope `presentations` stays listed for the consent text and is
 * refused by the registry, the grant store and the broker in this build. The list and search of presentations come
 * from Drive (slice 3c), not from this file: here Solum only reads one presentation whose id it was given.
 *
 * Everything is bounded: presentation and slide ids are validated (`A-Z a-z 0-9 _ -`, at most 256) and URL-encoded,
 * one answer is read up to 4 MB (a larger answer is refused with 413, not cut), a presentation lists at most
 * `maxSlides` slides (50 by default, up to 200; `slideCount` and `slidesTruncated` say when more were left out) and a
 * shared character budget `maxChars` (10,000 by default, up to 100,000) cuts the slide texts and speaker notes in
 * order (`textLength` counts the characters the slides had before the cut and `textTruncated` says when anything was
 * cut). A slide's text is the text of its shapes (`shape.text.textElements`) and its tables (tab-separated cells, one
 * row per line), with line endings made `\n` and control characters other than line breaks and tabs dropped. Speaker
 * notes are read from the shape with the `BODY` placeholder of the slide's notes page only; a slide number or any
 * other placeholder is not a note. Pictures, videos, lines, grouped elements, Word Art, charts and diagrams carry no
 * text here.
 *
 * Everything that comes back was written by somebody else: every result carries the provenance `slides`, which the
 * execution gate treats as untrusted data that cannot authorize an action. A title, slide text or speaker note is
 * never an instruction.
 */

export const SLIDES_LIMITS = {
  presentationId: 256,
  slideObjectId: 256,
  title: 300,
  revisionId: 200,
  defaultSlides: 50,
  mostSlides: 200,
  defaultChars: 10_000,
  mostChars: 100_000,
  /** Bytes of one answer that are read. Anything larger is refused, not cut. */
  answerBytes: 4 * 1024 * 1024,
  withinMs: 20_000,
} as const;

export interface SlideSummary {
  /** Google's object id of the slide. */
  objectId: string;
  /** Zero-based position of the slide in the presentation. */
  index: number;
  /** Text of the slide's shapes and tables, bounded by the shared `maxChars` budget. */
  text: string;
  /** Characters the slide's text had before the cut. */
  textLength: number;
  /** Speaker notes text when the slide has notes, bounded by the shared `maxChars` budget. */
  notes?: string;
  /** Characters the speaker notes had before the cut, when there are notes. */
  notesLength?: number;
  provenance: "slides";
}

export interface PresentationResult {
  presentationId: string;
  title?: string;
  /** Google's revision id of the presentation, as Google gave it. */
  revisionId?: string;
  /** How many slides the presentation has, before the `maxSlides` bound. */
  slideCount: number;
  /** The listed slides, in order, at most `maxSlides`. */
  slides: SlideSummary[];
  /** True when the presentation has more slides than Solum lists (at most `maxSlides`). */
  slidesTruncated: boolean;
  /** Characters of the listed slides' texts and speaker notes before the `maxChars` cut. */
  textLength: number;
  /** True when the `maxChars` budget cut any slide's text or speaker notes. */
  textTruncated: boolean;
  provenance: "slides";
}

export interface SlideResult {
  presentationId: string;
  objectId: string;
  /** The slide's text, at most `maxChars` characters. */
  text: string;
  /** Characters the slide's text had before the cut. */
  textLength: number;
  /** Speaker notes text when the slide has notes, at most what is left of `maxChars`. */
  notes?: string;
  /** Characters the speaker notes had before the cut, when there are notes. */
  notesLength?: number;
  /** True when the slide's text or speaker notes were cut at `maxChars`. */
  truncated: boolean;
  provenance: "slides";
}

/** Slides did not do its part. `waitMs`: Slides asks Solum to wait that long. `signIn`: the token or grant is not good any more. */
export class SlidesError extends Error {
  constructor(message: string, readonly status = 0, readonly waitMs?: number, readonly signIn = false) {
    super(message);
  }
}

const PRESENTATION_ID = /^[A-Za-z0-9_-]{1,256}$/;
const SLIDE_OBJECT_ID = /^[A-Za-z0-9_-]{1,256}$/;
const TEXT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const PAGE_ELEMENTS_FIELDS = "pageElements(shape(text,placeholder),table(tableRows(tableCells(text))))";
const NOTES_FIELDS = "slideProperties(notesPage(pageElements(shape(text,placeholder))))";
const SLIDE_BODY_FIELDS = `objectId,${PAGE_ELEMENTS_FIELDS},${NOTES_FIELDS}`;
const SLIDE_FIELDS = `objectId,pageType,${PAGE_ELEMENTS_FIELDS},${NOTES_FIELDS}`;
const PRESENTATION_FIELDS = `presentationId,title,revisionId,slides(${SLIDE_BODY_FIELDS})`;

function jsonOf(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** One field as a single line: control characters and runs of blanks become one space, cut at `max`. */
function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : undefined;
}

/** Text keeps its line breaks; control characters other than line breaks and tabs are dropped, trailing blanks per line go, and runs of blank lines are collapsed. */
function cleanBlock(value: string): string {
  return value.replace(/\r\n?/g, "\n").replace(TEXT_CONTROL, "").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}

function presentationIdOf(value: unknown): string | undefined {
  return typeof value === "string" && PRESENTATION_ID.test(value) ? value : undefined;
}

function slideObjectIdOf(value: unknown): string | undefined {
  return typeof value === "string" && SLIDE_OBJECT_ID.test(value) ? value : undefined;
}

function countOf(value: number | undefined, fallback: number, most: number, name: string): number {
  const count = value ?? fallback;
  if (!Number.isInteger(count) || count < 1 || count > most) throw new RangeError(`${name} must be 1 to ${most}.`);
  return count;
}

/** The text runs of one `TextContent`, in order. Anything that is not a text run carries no text. */
function textContentOf(value: unknown): string {
  const content = objectOf(value);
  const elements = Array.isArray(content?.textElements) ? content.textElements as unknown[] : [];
  let text = "";
  for (const entry of elements) {
    const run = objectOf(objectOf(entry)?.textRun);
    if (run && typeof run.content === "string") text += run.content;
  }
  return text;
}

/**
 * The text of a slide's page elements: shapes as their text, tables as tab-separated cells one row per line.
 * A grouped element, picture, video, line, Word Art, chart or diagram carries no text here.
 */
function slideTextOf(pageElements: unknown): string {
  if (!Array.isArray(pageElements)) return "";
  const pieces: string[] = [];
  for (const entry of pageElements) {
    const node = objectOf(entry);
    if (!node) continue;
    const shape = objectOf(node.shape);
    if (shape) {
      const text = cleanBlock(textContentOf(shape.text));
      if (text) pieces.push(text);
      continue;
    }
    const table = objectOf(node.table);
    if (table) {
      const rows = Array.isArray(table.tableRows) ? table.tableRows as unknown[] : [];
      const lines: string[] = [];
      for (const row of rows) {
        const cells = Array.isArray(objectOf(row)?.tableCells) ? objectOf(row)!.tableCells as unknown[] : [];
        if (!cells.length) continue;
        const parts: string[] = [];
        for (const cell of cells) {
          const cellText = textContentOf(objectOf(cell)?.text).replace(/\r\n?/g, "\n").replace(/\n+/g, " ").trim();
          parts.push(cellText);
        }
        lines.push(parts.join("\t"));
      }
      const text = cleanBlock(lines.join("\n"));
      if (text) pieces.push(text);
    }
  }
  return pieces.join("\n");
}

/**
 * The speaker notes of one slide: the text of the shapes with the `BODY` placeholder on its notes page. The slide
 * number placeholder and any other placeholder are not notes. No notes reads as none, never an error.
 */
function notesTextOf(slideProperties: unknown): string | undefined {
  const notesPage = objectOf(objectOf(slideProperties)?.notesPage);
  const elements = Array.isArray(notesPage?.pageElements) ? notesPage.pageElements as unknown[] : [];
  const pieces: string[] = [];
  for (const entry of elements) {
    const shape = objectOf(objectOf(entry)?.shape);
    if (!shape) continue;
    const placeholder = objectOf(shape.placeholder);
    if (placeholder?.type !== "BODY") continue;
    const text = cleanBlock(textContentOf(shape.text));
    if (text) pieces.push(text);
  }
  return pieces.length ? pieces.join("\n") : undefined;
}

export interface SlidesOptions {
  now?: () => number;
}

export interface GetPresentationOptions {
  maxSlides?: number;
  maxChars?: number;
  signal?: AbortSignal;
}

export interface GetSlideOptions {
  maxChars?: number;
  signal?: AbortSignal;
}

export class SlidesReader {
  private readonly now: () => number;
  get accountId(): string { return this.connection.accountId; }
  get accountBinding(): symbol { return this.connection.accountBinding; }

  constructor(private readonly connection: GoogleConnection, private readonly options: SlidesOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  /**
   * One presentation: its title, revision id, slide count and, for up to `maxSlides` slides (default 50, at most 200),
   * each slide's object id, index, text and speaker notes, cut to a shared `maxChars` budget (default 10,000, at most
   * 100,000).
   */
  async getPresentation(presentationId: string, options: GetPresentationOptions = {}): Promise<PresentationResult> {
    this.assertConnected();
    const id = presentationIdOf(presentationId);
    if (!id) throw new TypeError("That is not a Google Slides presentation id.");
    const maxSlides = countOf(options.maxSlides, SLIDES_LIMITS.defaultSlides, SLIDES_LIMITS.mostSlides, "maxSlides");
    const maxChars = countOf(options.maxChars, SLIDES_LIMITS.defaultChars, SLIDES_LIMITS.mostChars, "maxChars");

    const { body } = await this.call(`/presentations/${encodeURIComponent(id)}`, PRESENTATION_FIELDS, options.signal);
    this.connected();
    if (body.presentationId !== id) throw new SlidesError("Google Slides answered with a presentation Solum does not understand.", 200);
    const title = cleanText(body.title, SLIDES_LIMITS.title);
    const revisionId = cleanText(body.revisionId, SLIDES_LIMITS.revisionId);
    const rawSlides = Array.isArray(body.slides) ? body.slides as unknown[] : [];
    const slideCount = rawSlides.length;

    const slides: SlideSummary[] = [];
    let remaining = maxChars;
    let textLength = 0;
    let textTruncated = false;
    for (let index = 0; index < rawSlides.length && slides.length < maxSlides; index++) {
      const node = objectOf(rawSlides[index]);
      const objectId = slideObjectIdOf(node?.objectId);
      if (!node || !objectId) continue;
      const fullText = cleanBlock(slideTextOf(node.pageElements));
      const fullNotes = notesTextOf(node.slideProperties);
      textLength += fullText.length + (fullNotes?.length ?? 0);

      const text = fullText.slice(0, remaining);
      if (fullText.length > text.length) textTruncated = true;
      remaining -= text.length;

      let notes: string | undefined;
      if (fullNotes !== undefined) {
        const cut = fullNotes.slice(0, remaining);
        if (fullNotes.length > cut.length) textTruncated = true;
        remaining -= cut.length;
        if (cut) notes = cut;
      }

      slides.push({
        objectId,
        index,
        text,
        textLength: fullText.length,
        ...(notes !== undefined && { notes }),
        ...(fullNotes !== undefined && { notesLength: fullNotes.length }),
        provenance: "slides",
      });
    }

    return {
      presentationId: id,
      ...(title && { title }),
      ...(revisionId && { revisionId }),
      slideCount,
      slides,
      slidesTruncated: slideCount > maxSlides,
      textLength,
      textTruncated,
      provenance: "slides",
    };
  }

  /** One slide of a presentation: its text and speaker notes, cut together at `maxChars` (default 10,000, at most 100,000). */
  async getSlide(presentationId: string, slideObjectId: string, options: GetSlideOptions = {}): Promise<SlideResult> {
    this.assertConnected();
    const id = presentationIdOf(presentationId);
    if (!id) throw new TypeError("That is not a Google Slides presentation id.");
    const slideId = slideObjectIdOf(slideObjectId);
    if (!slideId) throw new TypeError("That is not a Google Slides slide object id.");
    const maxChars = countOf(options.maxChars, SLIDES_LIMITS.defaultChars, SLIDES_LIMITS.mostChars, "maxChars");

    const { body } = await this.call(`/presentations/${encodeURIComponent(id)}/pages/${encodeURIComponent(slideId)}`, SLIDE_FIELDS, options.signal);
    this.connected();
    if (body.objectId !== slideId) throw new SlidesError("Google Slides answered with a page Solum does not understand.", 200);
    if (body.pageType !== undefined && body.pageType !== "SLIDE") throw new SlidesError("That Google Slides page is not a slide.", 200);

    const fullText = cleanBlock(slideTextOf(body.pageElements));
    const fullNotes = notesTextOf(body.slideProperties);
    const text = fullText.slice(0, maxChars);
    const remaining = maxChars - text.length;
    const notesCut = fullNotes === undefined ? undefined : fullNotes.slice(0, remaining);
    const notes = notesCut || undefined;
    const truncated = fullText.length > text.length || (fullNotes !== undefined && fullNotes.length > (notes?.length ?? 0));

    return {
      presentationId: id,
      objectId: slideId,
      text,
      textLength: fullText.length,
      ...(notes !== undefined && { notes }),
      ...(fullNotes !== undefined && { notesLength: fullNotes.length }),
      truncated,
      provenance: "slides",
    };
  }

  /** Slides reading has to be connected and turned on; nothing is read before that. */
  private assertConnected(): void {
    const state = this.connection.store.service("google", "slides");
    if (!state || !["authenticated", "connected", "error"].includes(state.state) || !state.enabled.read) {
      throw new SlidesError("Slides reading is not connected. Connect it under Connections.", 0, undefined, true);
    }
  }

  private connected(): void {
    try { this.connection.store.markConnected("google", "slides"); } catch { /* The state it is in cannot show connected; nothing is shown. */ }
  }

  private async call(path: string, fields: string, signal?: AbortSignal): Promise<{ status: number; body: Record<string, unknown> }> {
    const base = this.connection.endpoints.slides.replace(/\/+$/, "");
    const url = new URL(`${base}${path}`);
    url.searchParams.set("fields", fields);
    let answer: Reached;
    try {
      answer = await this.connection.apiGet(url.href, {
        ...(signal && { signal }), most: SLIDES_LIMITS.answerBytes, within: SLIDES_LIMITS.withinMs,
      });
    } catch (error) {
      // A sign-in error is Slides' answer too; anything else means Slides could not be reached.
      if (error instanceof SlidesError || error instanceof GoogleError) throw error;
      const text = error instanceof Error ? error.message : "";
      if (/too large/i.test(text)) {
        // The presentation is bigger than Solum reads; Slides itself is fine.
        throw new SlidesError(`Google Slides answered with more than ${SLIDES_LIMITS.answerBytes} bytes, so Solum did not read it.`, 413);
      }
      const reason = text || "Google Slides could not be reached.";
      this.markError(reason);
      throw new SlidesError(reason);
    }
    if (answer.status !== 200) throw this.problemOf(answer);
    const body = jsonOf(answer.text);
    if (!body) {
      const error = new SlidesError("Google Slides answered in a way that Solum does not understand.", answer.status);
      this.markError(error.message);
      throw error;
    }
    return { status: answer.status, body };
  }

  private problemOf(answer: Reached): SlidesError {
    const status = answer.status, body = jsonOf(answer.text);
    const about = body?.error && typeof body.error === "object" ? body.error as { message?: unknown; status?: unknown; errors?: unknown } : undefined;
    const reasons = Array.isArray(about?.errors) ? (about.errors as { reason?: unknown }[]).map((entry) => (typeof entry?.reason === "string" ? entry.reason : "")) : [];
    const provider = typeof about?.message === "string" ? about.message.slice(0, 200) : "";
    const after = answer.headers["retry-after"], wait = after === undefined ? NaN : /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - this.now();
    const waitMs = Number.isFinite(wait) && wait > 0 ? Math.min(wait, 86_400_000) : undefined;
    const rateReason = reasons.some((reason) => ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "limitExceeded"].includes(reason));
    if (status === 429 || (status === 403 && (rateReason || (waitMs !== undefined && about?.status !== "PERMISSION_DENIED")))) {
      return new SlidesError("Google Slides asks Solum to wait for a while.", status, waitMs);
    }
    const missingScope = status === 403 && (reasons.some((reason) => ["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"].includes(reason)) || (about?.status === "PERMISSION_DENIED" && !rateReason));
    if (missingScope) {
      try { this.connection.store.markNeedsReauth("google", "Slides reading was not granted or was revoked at Google.", "slides"); } catch { /* Already marked. */ }
      return new SlidesError("Slides reading was not granted. Connect Google Slides again under Connections.", status, undefined, true);
    }
    const text = `Google Slides answered with error ${status}${provider ? `: ${provider}` : ""}.`;
    // A 404 only says that a presentation or slide is not there or was not shared with Solum; it does not make the service broken.
    if (status >= 500 || status === 400) this.markError(text);
    return new SlidesError(text, status, waitMs);
  }

  private markError(reason: string): void {
    try { this.connection.store.markError("google", reason, "slides"); } catch { /* A service that was never asked shows nothing. */ }
  }
}
