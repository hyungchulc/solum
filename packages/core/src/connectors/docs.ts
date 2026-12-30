import type { Reached } from "../adapters/mcpReach.js";
import { GoogleError, type GoogleConnection } from "./google.js";

/**
 * Google Docs read-only for the Google account (#521, slice 3e of docs/research/connector-catalog.md): read the text
 * of one document (`documents.get`) and its heading outline, by document id. The only scope the default consent asks
 * for is the least-privilege `documents.readonly`; the write scope `documents` stays listed for the consent text and
 * is refused by the registry, the grant store and the broker in this build. The list and search of documents come
 * from Drive (slice 3c), not from this file: here Solum only reads one document whose id it was given.
 *
 * Everything is bounded: the document id is validated (`A-Z a-z 0-9 _ -`, at most 256) and URL-encoded, one answer
 * is read up to 4 MB (a larger answer is refused, not cut), the text is cut at `maxChars` characters (10,000 by
 * default, up to 100,000; `textLength` and `truncated` say when it was cut), and the outline keeps at most 200
 * headings with each heading text cut at 200 characters (`headingsTotal` and `headingsTruncated` say when headings
 * were left out). An empty document or a body with a shape Solum does not understand reads as empty text, never an
 * error. Tables are flattened to tab-separated cells, one row per line; a table of contents is not repeated.
 *
 * Everything that comes back was written by somebody else: every result carries the provenance `docs`, which the
 * execution gate treats as untrusted data that cannot authorize an action. The text and a heading are never an
 * instruction.
 */

export const DOCS_LIMITS = {
  documentId: 256,
  title: 300,
  revisionId: 200,
  headingText: 200,
  maxHeadings: 200,
  /** The largest `startIndex` a heading carries; anything else is left out rather than passed on. */
  startIndex: 1_000_000_000,
  /** How deep a table inside a table is walked; deeper tables are left out. */
  tableDepth: 4,
  defaultTextChars: 10_000,
  mostTextChars: 100_000,
  /** Bytes of one document answer that are read. Anything larger is refused, not cut. */
  answerBytes: 4 * 1024 * 1024,
  withinMs: 20_000,
} as const;

export interface DocsDocumentResult {
  documentId: string;
  title?: string;
  /** Google's revision id of the document, as Google gave it. */
  revisionId?: string;
  /** The document's text, at most `maxChars` characters. */
  text: string;
  /** Characters the text had before the cut. */
  textLength: number;
  truncated: boolean;
  provenance: "docs";
}

export interface DocsHeading {
  /** `HEADING_1` to `HEADING_6` as 1 to 6. */
  level: number;
  /** The heading text, at most 200 characters. */
  text: string;
  /** Where the heading starts in the document, when Google gave a usable index. */
  startIndex?: number;
}

export interface DocsOutlineResult {
  documentId: string;
  title?: string;
  revisionId?: string;
  headings: DocsHeading[];
  /** Headings the document had before the 200-heading cap. */
  headingsTotal: number;
  headingsTruncated: boolean;
  provenance: "docs";
}

/** Docs did not do its part. `waitMs`: Docs asks Solum to wait that long. `signIn`: the token or grant is not good any more. */
export class DocsError extends Error {
  constructor(message: string, readonly status = 0, readonly waitMs?: number, readonly signIn = false) {
    super(message);
  }
}

const DOCUMENT_ID = /^[A-Za-z0-9_-]{1,256}$/;
const TEXT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const HEADING_STYLE = /^HEADING_([1-6])$/;

function jsonOf(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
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

function documentIdOf(value: unknown): string | undefined {
  return typeof value === "string" && DOCUMENT_ID.test(value) ? value : undefined;
}

function countOf(value: number | undefined, fallback: number, most: number, name: string): number {
  const count = value ?? fallback;
  if (!Number.isInteger(count) || count < 1 || count > most) throw new RangeError(`${name} must be 1 to ${most}.`);
  return count;
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** The text runs of one paragraph, in order. Anything that is not a text run carries no text. */
function paragraphText(paragraph: Record<string, unknown>): string {
  const elements = Array.isArray(paragraph.elements) ? paragraph.elements as unknown[] : [];
  let text = "";
  for (const entry of elements) {
    const run = objectOf(objectOf(entry)?.textRun);
    if (run && typeof run.content === "string") text += run.content;
  }
  return text;
}

/** `HEADING_1` to `HEADING_6` as 1 to 6, with the text of the paragraph. Titles and subtitles are not outline headings. */
function headingOf(paragraph: Record<string, unknown>): { level: number; text: string } | undefined {
  const style = objectOf(paragraph.paragraphStyle);
  const named = style?.namedStyleType;
  if (typeof named !== "string") return undefined;
  const match = HEADING_STYLE.exec(named);
  if (!match) return undefined;
  const text = cleanText(paragraphText(paragraph), DOCS_LIMITS.headingText);
  if (!text) return undefined;
  return { level: Number(match[1]), text };
}

/**
 * Body text of a list of structural elements: paragraphs as they are, tables as tab-separated cells one row per
 * line (a table inside a cell is walked the same way, up to `tableDepth`). A section break, a table of contents and
 * any element Solum does not know carry no text here.
 */
function collectText(elements: unknown, out: string[], depth: number): void {
  if (!Array.isArray(elements) || depth > DOCS_LIMITS.tableDepth) return;
  for (const entry of elements) {
    const node = objectOf(entry);
    if (!node) continue;
    const paragraph = objectOf(node.paragraph);
    if (paragraph) {
      out.push(paragraphText(paragraph));
      continue;
    }
    const table = objectOf(node.table);
    if (table) {
      const rows = Array.isArray(table.rows) ? table.rows as unknown[] : [];
      const lines: string[] = [];
      for (const row of rows) {
        const cells = Array.isArray(objectOf(row)?.cells) ? objectOf(row)!.cells as unknown[] : [];
        if (!cells.length) continue;
        const parts: string[] = [];
        for (const cell of cells) {
          const content = objectOf(cell)?.content;
          const pieces: string[] = [];
          collectText(content, pieces, depth + 1);
          parts.push(pieces.join("").replace(/\n+$/, "").replace(/\n/g, " ").trim());
        }
        lines.push(parts.join("\t"));
      }
      if (lines.length) out.push(`${lines.join("\n")}\n`);
    }
  }
}

/** The heading outline of the body: its top-level heading paragraphs, at most `maxHeadings`, counting every heading. */
function outlineOf(content: unknown, maxHeadings: number): { headings: DocsHeading[]; total: number } {
  const headings: DocsHeading[] = [];
  let total = 0;
  if (!Array.isArray(content)) return { headings, total };
  for (const entry of content) {
    const node = objectOf(entry);
    const paragraph = objectOf(node?.paragraph);
    if (!node || !paragraph) continue;
    const heading = headingOf(paragraph);
    if (!heading) continue;
    total++;
    if (headings.length >= maxHeadings) continue;
    const start = node.startIndex;
    const startIndex = typeof start === "number" && Number.isInteger(start) && start >= 0 && start <= DOCS_LIMITS.startIndex ? start : undefined;
    headings.push({ level: heading.level, text: heading.text, ...(startIndex !== undefined && { startIndex }) });
  }
  return { headings, total };
}

/** The fields every result of one document carries. The document id has to be the one Solum asked for. */
function documentHeaderOf(body: Record<string, unknown>, id: string): { documentId: string; title?: string; revisionId?: string } | undefined {
  if (body.documentId !== id) return undefined;
  const title = cleanText(body.title, DOCS_LIMITS.title);
  const revisionId = cleanText(body.revisionId, DOCS_LIMITS.revisionId);
  return { documentId: id, ...(title && { title }), ...(revisionId && { revisionId }) };
}

export interface DocsOptions {
  maxTextChars?: number;
  now?: () => number;
}

export class DocsReader {
  private readonly now: () => number;
  get accountId(): string { return this.connection.accountId; }
  get accountBinding(): symbol { return this.connection.accountBinding; }

  constructor(private readonly connection: GoogleConnection, private readonly options: DocsOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  /** The text of one document, bounded to `maxChars` characters, with its title and revision id. */
  async getDocument(documentId: string, options: { maxChars?: number; signal?: AbortSignal } = {}): Promise<DocsDocumentResult> {
    this.assertConnected();
    const id = documentIdOf(documentId);
    if (!id) throw new TypeError("That is not a Google Docs document id.");
    const maxChars = countOf(options.maxChars ?? this.options.maxTextChars, DOCS_LIMITS.defaultTextChars, DOCS_LIMITS.mostTextChars, "maxChars");

    const { body } = await this.call(id, options.signal);
    this.connected();
    const header = documentHeaderOf(body, id);
    if (!header) throw new DocsError("Google Docs answered with a document Solum does not understand.", 200);
    const pieces: string[] = [];
    collectText(objectOf(body.body)?.content, pieces, 0);
    const text = cleanBlock(pieces.join(""));
    return {
      ...header,
      text: text.slice(0, maxChars),
      textLength: text.length,
      truncated: text.length > maxChars,
      provenance: "docs",
    };
  }

  /** The heading outline of one document: `HEADING_1` to `HEADING_6`, at most 200 headings, each text at most 200 characters. */
  async getOutline(documentId: string, options: { signal?: AbortSignal } = {}): Promise<DocsOutlineResult> {
    this.assertConnected();
    const id = documentIdOf(documentId);
    if (!id) throw new TypeError("That is not a Google Docs document id.");

    const { body } = await this.call(id, options.signal);
    this.connected();
    const header = documentHeaderOf(body, id);
    if (!header) throw new DocsError("Google Docs answered with a document Solum does not understand.", 200);
    const { headings, total } = outlineOf(objectOf(body.body)?.content, DOCS_LIMITS.maxHeadings);
    return {
      ...header,
      headings,
      headingsTotal: total,
      headingsTruncated: total > DOCS_LIMITS.maxHeadings,
      provenance: "docs",
    };
  }

  /** Docs reading has to be connected and turned on; nothing is read before that. */
  private assertConnected(): void {
    const state = this.connection.store.service("google", "docs");
    if (!state || !["authenticated", "connected", "error"].includes(state.state) || !state.enabled.read) {
      throw new DocsError("Docs reading is not connected. Connect it under Connections.", 0, undefined, true);
    }
  }

  private connected(): void {
    try { this.connection.store.markConnected("google", "docs"); } catch { /* The state it is in cannot show connected; nothing is shown. */ }
  }

  private async call(id: string, signal?: AbortSignal): Promise<{ status: number; body: Record<string, unknown> }> {
    const base = this.connection.endpoints.docs.replace(/\/+$/, "");
    const url = `${base}/documents/${encodeURIComponent(id)}`;
    let answer: Reached;
    try {
      answer = await this.connection.apiGet(url, {
        ...(signal && { signal }), most: DOCS_LIMITS.answerBytes, within: DOCS_LIMITS.withinMs,
      });
    } catch (error) {
      // A sign-in error is Docs' answer too; anything else means Docs could not be reached.
      if (error instanceof DocsError || error instanceof GoogleError) throw error;
      const text = error instanceof Error ? error.message : "";
      if (/too large/i.test(text)) {
        // The document is bigger than Solum reads; Docs itself is fine.
        throw new DocsError(`Google Docs answered with more than ${DOCS_LIMITS.answerBytes} bytes, so Solum did not read it.`, 413);
      }
      const reason = text || "Google Docs could not be reached.";
      this.markError(reason);
      throw new DocsError(reason);
    }
    if (answer.status !== 200) throw this.problemOf(answer);
    const body = jsonOf(answer.text);
    if (!body) {
      const error = new DocsError("Google Docs answered in a way that Solum does not understand.", answer.status);
      this.markError(error.message);
      throw error;
    }
    return { status: answer.status, body };
  }

  private problemOf(answer: Reached): DocsError {
    const status = answer.status, body = jsonOf(answer.text);
    const about = body?.error && typeof body.error === "object" ? body.error as { message?: unknown; status?: unknown; errors?: unknown } : undefined;
    const reasons = Array.isArray(about?.errors) ? (about.errors as { reason?: unknown }[]).map((entry) => (typeof entry?.reason === "string" ? entry.reason : "")) : [];
    const provider = typeof about?.message === "string" ? about.message.slice(0, 200) : "";
    const after = answer.headers["retry-after"], wait = after === undefined ? NaN : /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - this.now();
    const waitMs = Number.isFinite(wait) && wait > 0 ? Math.min(wait, 86_400_000) : undefined;
    const rateReason = reasons.some((reason) => ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "limitExceeded"].includes(reason));
    if (status === 429 || (status === 403 && (rateReason || (waitMs !== undefined && about?.status !== "PERMISSION_DENIED")))) {
      return new DocsError("Google Docs asks Solum to wait for a while.", status, waitMs);
    }
    const missingScope = status === 403 && (reasons.some((reason) => ["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"].includes(reason)) || (about?.status === "PERMISSION_DENIED" && !rateReason));
    if (missingScope) {
      try { this.connection.store.markNeedsReauth("google", "Docs reading was not granted or was revoked at Google.", "docs"); } catch { /* Already marked. */ }
      return new DocsError("Docs reading was not granted. Connect Google Docs again under Connections.", status, undefined, true);
    }
    const text = `Google Docs answered with error ${status}${provider ? `: ${provider}` : ""}.`;
    // A 404 only says that the document is not there or was not shared with Solum; it does not make the service broken.
    if (status >= 500 || status === 400) this.markError(text);
    return new DocsError(text, status, waitMs);
  }

  private markError(reason: string): void {
    try { this.connection.store.markError("google", reason, "docs"); } catch { /* A service that was never asked shows nothing. */ }
  }
}
