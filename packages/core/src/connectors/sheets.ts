import type { Reached } from "../adapters/mcpReach.js";
import { GoogleError, type GoogleConnection } from "./google.js";

/**
 * Google Sheets read-only for the Google account (#521, slice 3f of docs/research/connector-catalog.md): read the
 * metadata of one spreadsheet (its title and sheet tabs, with each tab's row and column counts) and read one range of
 * cells (`spreadsheets.values.get`). The only scope the default consent asks for is the least-privilege
 * `spreadsheets.readonly`; the write scope `spreadsheets` stays listed for the consent text and is refused by the
 * registry, the grant store and the broker in this build.
 *
 * Everything is bounded: spreadsheet ids are validated (`A-Z a-z 0-9 _ -`, at most 256) and URL-encoded, ranges are
 * trimmed, checked for control and URL-breaking characters and limited to 1,000 characters, one answer is read up to
 * 4 MB, metadata lists at most 100 tabs, and a range is cut to `maxRows`, `maxCols` and `maxChars` cells. A cut says
 * so: `rowsTruncated`, `columnsTruncated`, `charsTruncated` and the overall `truncated`. The cell values are either
 * the sheet's stored values (`UNFORMATTED_VALUE`, the default) or its displayed text (`FORMATTED_VALUE`); formulas are
 * never asked for.
 *
 * Everything that comes back was written by somebody else: every result carries the provenance `sheets`, which the
 * execution gate treats as untrusted data that cannot authorize an action. A cell is never an instruction.
 */

export const SHEETS_LIMITS = {
  spreadsheetId: 256,
  range: 1000,
  title: 200,
  tabTitle: 200,
  sheetType: 30,
  tabs: 100,
  defaultRows: 100,
  mostRows: 1000,
  defaultCols: 26,
  mostCols: 100,
  defaultChars: 10_000,
  mostChars: 100_000,
  /** Bytes of one answer that are read. */
  answerBytes: 4 * 1024 * 1024,
  withinMs: 20_000,
} as const;

export const SHEET_VALUE_RENDER_OPTIONS = ["UNFORMATTED_VALUE", "FORMATTED_VALUE"] as const;
export type SheetValueRenderOption = typeof SHEET_VALUE_RENDER_OPTIONS[number];
export type SheetCell = string | number | boolean | null;

export interface SheetTabSummary {
  /** Google's numeric id of the sheet tab. */
  sheetId?: number;
  title?: string;
  index?: number;
  sheetType?: string;
  rowCount?: number;
  columnCount?: number;
  hidden?: boolean;
  provenance: "sheets";
}

export interface SpreadsheetMetadata {
  spreadsheetId: string;
  title?: string;
  tabs: SheetTabSummary[];
  /** True when the spreadsheet has more tabs than Solum lists (at most `SHEETS_LIMITS.tabs`). */
  tabsTruncated: boolean;
  provenance: "sheets";
}

export interface SheetRangeResult {
  spreadsheetId: string;
  /** The range Google says it read, in A1 notation. */
  range: string;
  majorDimension: "ROWS";
  valueRenderOption: SheetValueRenderOption;
  /** Rows of cells, bounded by `maxRows`, `maxCols` and `maxChars`. */
  values: SheetCell[][];
  /** Rows Google returned, before the bounds were applied. */
  rowsReturned: number;
  /** Columns in the widest row Google returned, before the bounds were applied. */
  columnsReturned: number;
  /** Cell characters among the bounded rows and columns, before the `maxChars` cut. */
  chars: number;
  rowsTruncated: boolean;
  columnsTruncated: boolean;
  charsTruncated: boolean;
  /** True when any row, column or character bound cut the answer. */
  truncated: boolean;
  provenance: "sheets";
}

/** Sheets did not do its part. `waitMs`: Sheets asks Solum to wait that long. `signIn`: the token or grant is not good any more. */
export class SheetsError extends Error {
  constructor(message: string, readonly status = 0, readonly waitMs?: number, readonly signIn = false) {
    super(message);
  }
}

const SPREADSHEET_ID = /^[A-Za-z0-9_-]{1,256}$/;
const RANGE_FORBIDDEN = /[\u0000-\u001f\u007f/\\?#]/;
const CELL_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const METADATA_FIELDS = "spreadsheetId,properties(title),sheets(properties(sheetId,title,index,sheetType,hidden,gridProperties(rowCount,columnCount)))";
const RANGE_FIELDS = "range,majorDimension,values";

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

function spreadsheetIdOf(value: unknown): string | undefined {
  return typeof value === "string" && SPREADSHEET_ID.test(value) ? value : undefined;
}

function rangeOf(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("The Google Sheets range must be text.");
  const range = value.trim();
  if (!range) throw new TypeError("The Google Sheets range must say which cells to read.");
  if (range.length > SHEETS_LIMITS.range) throw new TypeError(`The Google Sheets range must be at most ${SHEETS_LIMITS.range} characters.`);
  if (RANGE_FORBIDDEN.test(range)) throw new TypeError("The Google Sheets range has characters a range cannot have.");
  return range;
}

function replyRangeOf(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const range = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, SHEETS_LIMITS.range);
  return range && !RANGE_FORBIDDEN.test(range) ? range : fallback;
}

function renderOptionOf(value: unknown): SheetValueRenderOption {
  if (typeof value === "string" && (SHEET_VALUE_RENDER_OPTIONS as readonly string[]).includes(value)) return value as SheetValueRenderOption;
  throw new TypeError("valueRenderOption must be UNFORMATTED_VALUE or FORMATTED_VALUE.");
}

function countOf(value: number | undefined, fallback: number, most: number, name: string): number {
  const count = value ?? fallback;
  if (!Number.isInteger(count) || count < 1 || count > most) throw new RangeError(`${name} must be 1 to ${most}.`);
  return count;
}

function integerOf(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER) return value;
  if (typeof value === "string" && /^\d{1,15}$/.test(value)) {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : undefined;
  }
  return undefined;
}

/** A cell is a primitive: text has its line endings made `\n` and unsafe control characters dropped. */
function cellOf(value: unknown): SheetCell {
  if (typeof value === "string") return value.replace(/\r\n?/g, "\n").replace(CELL_CONTROL, "");
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  return null;
}

function charsOfCell(cell: SheetCell): number {
  if (cell === null) return 0;
  return typeof cell === "string" ? cell.length : String(cell).length;
}

function tabOf(raw: unknown): SheetTabSummary | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const properties = (raw as Record<string, unknown>).properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return undefined;
  const node = properties as Record<string, unknown>;
  const sheetId = integerOf(node.sheetId);
  const title = cleanText(node.title, SHEETS_LIMITS.tabTitle);
  if (sheetId === undefined && !title) return undefined;
  const index = integerOf(node.index);
  const sheetType = cleanText(node.sheetType, SHEETS_LIMITS.sheetType);
  const grid = node.gridProperties && typeof node.gridProperties === "object" && !Array.isArray(node.gridProperties)
    ? node.gridProperties as Record<string, unknown> : undefined;
  const rowCount = integerOf(grid?.rowCount);
  const columnCount = integerOf(grid?.columnCount);
  return {
    ...(sheetId !== undefined && { sheetId }),
    ...(title && { title }),
    ...(index !== undefined && { index }),
    ...(sheetType && { sheetType }),
    ...(rowCount !== undefined && { rowCount }),
    ...(columnCount !== undefined && { columnCount }),
    ...(node.hidden === true && { hidden: true }),
    provenance: "sheets",
  };
}

function metadataOf(body: Record<string, unknown>, requestedId: string): SpreadsheetMetadata | undefined {
  const spreadsheetId = spreadsheetIdOf(body.spreadsheetId);
  if (!spreadsheetId || spreadsheetId !== requestedId) return undefined;
  const properties = body.properties && typeof body.properties === "object" && !Array.isArray(body.properties)
    ? body.properties as Record<string, unknown> : undefined;
  const title = cleanText(properties?.title, SHEETS_LIMITS.title);
  const rawTabs = Array.isArray(body.sheets) ? body.sheets as unknown[] : [];
  const tabs: SheetTabSummary[] = [];
  for (const raw of rawTabs.slice(0, SHEETS_LIMITS.tabs)) {
    const tab = tabOf(raw);
    if (tab) tabs.push(tab);
  }
  return {
    spreadsheetId,
    ...(title && { title }),
    tabs,
    tabsTruncated: rawTabs.length > SHEETS_LIMITS.tabs,
    provenance: "sheets",
  };
}

export interface SheetsOptions {
  now?: () => number;
}

export interface ReadRangeOptions {
  maxRows?: number;
  maxCols?: number;
  maxChars?: number;
  valueRenderOption?: SheetValueRenderOption;
  signal?: AbortSignal;
}

export class SheetsReader {
  private readonly now: () => number;
  get accountId(): string { return this.connection.accountId; }
  get accountBinding(): symbol { return this.connection.accountBinding; }

  constructor(private readonly connection: GoogleConnection, private readonly options: SheetsOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  /** One spreadsheet's title and sheet tabs, with each tab's row and column counts, bounded to 100 tabs. */
  async getSpreadsheetMetadata(spreadsheetId: string, options: { signal?: AbortSignal } = {}): Promise<SpreadsheetMetadata> {
    this.assertConnected();
    const id = spreadsheetIdOf(spreadsheetId);
    if (!id) throw new TypeError("That is not a Google Sheets spreadsheet id.");

    const { body } = await this.call(`/spreadsheets/${encodeURIComponent(id)}`, { fields: METADATA_FIELDS }, { ...(options.signal && { signal: options.signal }) });
    this.connected();
    const metadata = metadataOf(body, id);
    if (!metadata) throw new SheetsError("Google Sheets answered with a spreadsheet Solum does not understand.", 200);
    return metadata;
  }

  /** One range of cells, bounded by `maxRows` (default 100, at most 1,000), `maxCols` (default 26, at most 100) and `maxChars` (default 10,000, at most 100,000). */
  async readRange(spreadsheetId: string, range: string, options: ReadRangeOptions = {}): Promise<SheetRangeResult> {
    this.assertConnected();
    const id = spreadsheetIdOf(spreadsheetId);
    if (!id) throw new TypeError("That is not a Google Sheets spreadsheet id.");
    const wantedRange = rangeOf(range);
    const maxRows = countOf(options.maxRows, SHEETS_LIMITS.defaultRows, SHEETS_LIMITS.mostRows, "maxRows");
    const maxCols = countOf(options.maxCols, SHEETS_LIMITS.defaultCols, SHEETS_LIMITS.mostCols, "maxCols");
    const maxChars = countOf(options.maxChars, SHEETS_LIMITS.defaultChars, SHEETS_LIMITS.mostChars, "maxChars");
    const valueRenderOption = options.valueRenderOption === undefined
      ? "UNFORMATTED_VALUE" : renderOptionOf(options.valueRenderOption);

    const { body } = await this.call(`/spreadsheets/${encodeURIComponent(id)}/values/${encodeURIComponent(wantedRange)}`, {
      majorDimension: "ROWS", valueRenderOption, fields: RANGE_FIELDS,
    }, { ...(options.signal && { signal: options.signal }) });
    this.connected();
    if (body.majorDimension !== undefined && body.majorDimension !== "ROWS") {
      throw new SheetsError("Google Sheets answered with columns where Solum asked for rows.", 200);
    }
    if (body.values !== undefined && !Array.isArray(body.values)) {
      throw new SheetsError("Google Sheets answered with values Solum does not understand.", 200);
    }

    const rawRows = (body.values as unknown[] | undefined) ?? [];
    const rows: SheetCell[][] = [];
    for (const rawRow of rawRows) {
      if (!Array.isArray(rawRow)) continue;
      rows.push((rawRow as unknown[]).map(cellOf));
    }
    const rowsReturned = rows.length;
    const columnsReturned = rows.reduce((widest, row) => Math.max(widest, row.length), 0);
    const rowsTruncated = rowsReturned > maxRows;
    const columnsTruncated = columnsReturned > maxCols;
    const boundedRows = rows.slice(0, maxRows).map((row) => row.slice(0, maxCols));
    const chars = boundedRows.reduce<number>((total, row) => total + row.reduce<number>((sum, cell) => sum + charsOfCell(cell), 0), 0);
    const charsTruncated = chars > maxChars;

    let values: SheetCell[][];
    if (!charsTruncated) {
      values = boundedRows;
    } else {
      values = [];
      let remaining = maxChars;
      cut: for (const row of boundedRows) {
        const out: SheetCell[] = [];
        for (const cell of row) {
          if (remaining <= 0) break cut;
          if (cell === null) { out.push(null); continue; }
          const length = charsOfCell(cell);
          if (typeof cell === "string") {
            if (length > remaining) {
              const part = cell.slice(0, remaining);
              if (part) out.push(part);
              if (out.length > 0) values.push(out);
              remaining = 0;
              break cut;
            }
            out.push(cell);
            remaining -= length;
          } else {
            if (length > remaining) {
              if (out.length > 0) values.push(out);
              break cut;
            }
            out.push(cell);
            remaining -= length;
          }
        }
        if (out.length > 0) values.push(out);
      }
    }

    return {
      spreadsheetId: id,
      range: replyRangeOf(body.range, wantedRange),
      majorDimension: "ROWS",
      valueRenderOption,
      values,
      rowsReturned,
      columnsReturned,
      chars,
      rowsTruncated,
      columnsTruncated,
      charsTruncated,
      truncated: rowsTruncated || columnsTruncated || charsTruncated,
      provenance: "sheets",
    };
  }

  /** Sheets reading has to be connected and turned on; nothing is read before that. */
  private assertConnected(): void {
    const state = this.connection.store.service("google", "sheets");
    if (!state || !["authenticated", "connected", "error"].includes(state.state) || !state.enabled.read) {
      throw new SheetsError("Sheets reading is not connected. Connect it under Connections.", 0, undefined, true);
    }
  }

  private connected(): void {
    try { this.connection.store.markConnected("google", "sheets"); } catch { /* The state it is in cannot show connected; nothing is shown. */ }
  }

  private async call(path: string, query: Record<string, string | undefined>, options: { signal?: AbortSignal }): Promise<{ status: number; body: Record<string, unknown> }> {
    const base = this.connection.endpoints.sheets.replace(/\/+$/, "");
    const url = new URL(`${base}${path}`);
    for (const [name, value] of Object.entries(query)) if (value !== undefined) url.searchParams.append(name, value);
    let answer: Reached;
    try {
      answer = await this.connection.apiGet(url.href, {
        ...(options.signal && { signal: options.signal }), most: SHEETS_LIMITS.answerBytes, within: SHEETS_LIMITS.withinMs,
      });
    } catch (error) {
      // A sign-in error is Sheets' answer too; anything else means Sheets could not be reached.
      if (error instanceof SheetsError || error instanceof GoogleError) throw error;
      const text = error instanceof Error ? error.message : "Google Sheets could not be reached.";
      if (/too large/i.test(text)) {
        throw new SheetsError(`Google Sheets answered with more than ${SHEETS_LIMITS.answerBytes} bytes, so Solum did not read it.`, 413);
      }
      this.markError(text);
      throw new SheetsError(text);
    }
    if (answer.status !== 200) throw this.problemOf(answer);
    const body = jsonOf(answer.text);
    if (!body) {
      const error = new SheetsError("Google Sheets answered in a way that Solum does not understand.", answer.status);
      this.markError(error.message);
      throw error;
    }
    return { status: answer.status, body };
  }

  private problemOf(answer: Reached): SheetsError {
    const status = answer.status, body = jsonOf(answer.text);
    const about = body?.error && typeof body.error === "object" ? body.error as { message?: unknown; status?: unknown; errors?: unknown } : undefined;
    const reasons = Array.isArray(about?.errors) ? (about.errors as { reason?: unknown }[]).map((entry) => (typeof entry?.reason === "string" ? entry.reason : "")) : [];
    const provider = typeof about?.message === "string" ? about.message.slice(0, 200) : "";
    const after = answer.headers["retry-after"], wait = after === undefined ? NaN : /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - this.now();
    const waitMs = Number.isFinite(wait) && wait > 0 ? Math.min(wait, 86_400_000) : undefined;
    const rateReason = reasons.some((reason) => ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "limitExceeded"].includes(reason));
    if (status === 429 || (status === 403 && (rateReason || (waitMs !== undefined && about?.status !== "PERMISSION_DENIED")))) {
      return new SheetsError("Google Sheets asks Solum to wait for a while.", status, waitMs);
    }
    const missingScope = status === 403 && (reasons.some((reason) => ["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"].includes(reason)) || (about?.status === "PERMISSION_DENIED" && !rateReason));
    if (missingScope) {
      try { this.connection.store.markNeedsReauth("google", "Sheets reading was not granted or was revoked at Google.", "sheets"); } catch { /* Already marked. */ }
      return new SheetsError("Sheets reading was not granted. Connect Google Sheets again under Connections.", status, undefined, true);
    }
    const text = `Google Sheets answered with error ${status}${provider ? `: ${provider}` : ""}.`;
    // A 404 only says that a spreadsheet or range is not there; it does not make the service broken.
    if (status >= 500 || status === 400) this.markError(text);
    return new SheetsError(text, status, waitMs);
  }

  private markError(reason: string): void {
    try { this.connection.store.markError("google", reason, "sheets"); } catch { /* A service that was never asked shows nothing. */ }
  }
}
