import type { PickedDriveFiles } from './pickedDriveFiles.js';
import type { Reached } from "../adapters/mcpReach.js";
import { GoogleError, type GoogleConnection } from "./google.js";

/**
 * Google Drive read-only for the Google account (#521, slice 3c of docs/research/connector-catalog.md): list the
 * files Solum may see (`files.list`), read the metadata of one file (`files.get`) and read the text of a Google Doc
 * or Google Sheet (export as `text/plain` / `text/csv`) or of a small text file (`files.get?alt=media`). The only
 * scope the default consent asks for is the least-privilege, non-sensitive `drive.file`: only files the user opened
 * with Solum's picker or that Solum created. `drive.readonly` and `drive.metadata.readonly` stay advanced and off,
 * and writes, deletes, sharing and permissions are not asked for; the registry refuses the write capability in this
 * build. The user hands files to `drive.file` in Google's picker (`drivePick.ts`).
 *
 * Everything is bounded: at most `mostList` files per page, a Drive query of at most `query` characters, text only
 * for Google Docs, Google Sheets and text files up to `maxTextBytes`, cut at `maxTextChars` characters. A binary
 * file, a folder or an app file that has no text export is refused, never downloaded.
 *
 * Everything that comes back was written by somebody else: every result carries the provenance `drive`, which the
 * execution gate treats as untrusted data that cannot authorize an action. The text is never an instruction.
 */

export const DRIVE_LIMITS = {
  fileId: 256,
  query: 1000,
  pageToken: 2000,
  name: 300,
  mimeType: 200,
  description: 500,
  fileExtension: 20,
  ownerName: 200,
  ownerEmail: 254,
  ownerCount: 5,
  link: 2000,
  time: 40,
  parents: 10,
  defaultList: 25,
  mostList: 100,
  defaultTextChars: 10_000,
  mostTextChars: 100_000,
  /** Bytes of one text answer (a file or an export) that are read. Anything larger is refused, not cut. */
  maxTextBytes: 256 * 1024,
  /** Bytes of one list or metadata answer that are read. */
  answerBytes: 4 * 1024 * 1024,
  withinMs: 20_000,
} as const;

/** Google Docs (a document), exported as plain text. */
export const GOOGLE_DOC_MIME = "application/vnd.google-apps.document";
/** Google Sheets (a spreadsheet), exported as CSV (the first sheet, as Google's CSV export gives it). */
export const GOOGLE_SHEET_MIME = "application/vnd.google-apps.spreadsheet";

/** The Google app files that have a bounded text export, and the MIME type each is exported as. */
const EXPORT_MIME: Record<string, string> = {
  [GOOGLE_DOC_MIME]: "text/plain",
  [GOOGLE_SHEET_MIME]: "text/csv",
};

/** The MIME types of regular files whose own text Solum reads (`alt=media`). Everything else is refused. */
const TEXT_MIMES = new Set(["text/plain", "text/markdown", "text/csv", "text/tab-separated-values", "application/json"]);

const LIST_FIELDS = "id,name,mimeType,size,modifiedTime,createdTime,trashed,webViewLink,fileExtension,owners(displayName,emailAddress),parents";
const METADATA_FIELDS = `${LIST_FIELDS},description`;
const META_FIELDS = "id,name,mimeType,size,trashed";

export interface DriveOwner {
  displayName?: string;
  emailAddress?: string;
}

export interface DriveFile {
  /** Google's file id. */
  id: string;
  name?: string;
  mimeType?: string;
  /** Size in bytes, as Google gives it in `size`. Absent for Google Docs/Sheets/Slides and other app files. */
  sizeBytes?: number;
  /** RFC 3339 timestamp, as Google gave it. */
  modifiedTime?: string;
  createdTime?: string;
  trashed?: boolean;
  /** An `https:` link to open the file in Google Drive. */
  webViewLink?: string;
  fileExtension?: string;
  owners?: DriveOwner[];
  /** Ids of the folders the file is in. */
  parents?: string[];
  provenance: "drive";
}

export interface DriveFileMetadata extends DriveFile {
  /** The file's description: at most 500 characters. */
  description?: string;
  provenance: "drive";
}

export interface DriveFileListResult {
  files: DriveFile[];
  nextPageToken?: string;
  /**
   * Set by `DriveReadOnlyAdapter` when the list was cut to the files the user picked in Solum's Google Drive
   * picker (`drive.file` only). `nextPageToken` still walks the rest of Drive's pages; each page is cut the same way.
   */
  pickedOnly?: true;
  provenance: "drive";
}

export interface DriveTextResult {
  fileId: string;
  name?: string;
  /** The file's own MIME type, as Google says. */
  mimeType?: string;
  /** `export`: a Google Doc/Sheet exported as text; `media`: the text of a regular text file. */
  via: "export" | "media";
  /** For an export: the text MIME type Google exported as (`text/plain` for a Doc, `text/csv` for a Sheet). */
  exportMimeType?: string;
  /** The text, at most `maxChars` characters. */
  text: string;
  /** Characters the text had before the cut. */
  textLength: number;
  truncated: boolean;
  provenance: "drive";
}

/** Drive did not do its part. `waitMs`: Drive asks Solum to wait that long. `signIn`: the token or grant is not good any more. */
export class DriveError extends Error {
  constructor(message: string, readonly status = 0, readonly waitMs?: number, readonly signIn = false) {
    super(message);
  }
}

const FILE_ID = /^[A-Za-z0-9_-]{1,256}$/;
const PAGE_TOKEN = /^[\x21-\x7e]{1,2000}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const TEXT_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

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

/** Text keeps its line breaks; control characters other than line breaks and tabs are dropped. */
function tidyText(value: string): string {
  return value.replace(/\r\n?/g, "\n").replace(TEXT_CONTROL, "").replace(/\n{3,}/g, "\n\n").trim();
}

function fileIdOf(value: unknown): string | undefined {
  return typeof value === "string" && FILE_ID.test(value) ? value : undefined;
}

function queryOf(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("The Google Drive query must be text.");
  const query = value.trim();
  if (!query) throw new TypeError("The Google Drive query must say what to look for.");
  if (query.length > DRIVE_LIMITS.query) throw new TypeError(`The Google Drive query must be at most ${DRIVE_LIMITS.query} characters.`);
  if (CONTROL.test(query)) throw new TypeError("The Google Drive query must not contain control characters.");
  return query;
}

function countOf(value: number | undefined, fallback: number, most: number, name: string): number {
  const count = value ?? fallback;
  if (!Number.isInteger(count) || count < 1 || count > most) throw new RangeError(`${name} must be 1 to ${most}.`);
  return count;
}

function sizeOf(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) return value;
  if (typeof value === "string" && /^\d{1,15}$/.test(value)) return Number(value);
  return undefined;
}

function timeOf(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > DRIVE_LIMITS.time) return undefined;
  return TIMESTAMP.test(value) && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function linkOf(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > DRIVE_LIMITS.link) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? value : undefined;
  } catch { return undefined; }
}

function mimeOf(value: unknown): string | undefined {
  const mime = cleanText(value, DRIVE_LIMITS.mimeType)?.toLowerCase();
  if (!mime) return undefined;
  const bare = mime.split(";")[0]!.trim();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]{1,100}$/.test(bare) ? bare : undefined;
}

function ownersOf(raw: unknown): DriveOwner[] {
  if (!Array.isArray(raw)) return [];
  const owners: DriveOwner[] = [];
  for (const entry of raw) {
    if (owners.length >= DRIVE_LIMITS.ownerCount) break;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const node = entry as Record<string, unknown>;
    const displayName = cleanText(node.displayName, DRIVE_LIMITS.ownerName);
    const emailAddress = cleanText(node.emailAddress, DRIVE_LIMITS.ownerEmail);
    if (!displayName && !emailAddress) continue;
    owners.push({ ...(displayName && { displayName }), ...(emailAddress && { emailAddress }) });
  }
  return owners;
}

function fileOf(raw: unknown, withDescription: boolean): DriveFileMetadata | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const node = raw as Record<string, unknown>;
  const id = fileIdOf(node.id);
  if (!id) return undefined;
  const name = cleanText(node.name, DRIVE_LIMITS.name);
  const mimeType = mimeOf(node.mimeType);
  const sizeBytes = sizeOf(node.size);
  const modifiedTime = timeOf(node.modifiedTime);
  const createdTime = timeOf(node.createdTime);
  const webViewLink = linkOf(node.webViewLink);
  const fileExtension = cleanText(node.fileExtension, DRIVE_LIMITS.fileExtension);
  const owners = ownersOf(node.owners);
  const parents = Array.isArray(node.parents)
    ? node.parents.filter((parent): parent is string => typeof parent === "string" && FILE_ID.test(parent)).slice(0, DRIVE_LIMITS.parents)
    : [];
  const description = withDescription ? cleanText(node.description, DRIVE_LIMITS.description) : undefined;
  return {
    id,
    ...(name && { name }),
    ...(mimeType && { mimeType }),
    ...(sizeBytes !== undefined && { sizeBytes }),
    ...(modifiedTime && { modifiedTime }),
    ...(createdTime && { createdTime }),
    ...(node.trashed === true && { trashed: true }),
    ...(webViewLink && { webViewLink }),
    ...(fileExtension && { fileExtension }),
    ...(owners.length && { owners }),
    ...(parents.length && { parents }),
    ...(description && { description }),
    provenance: "drive",
  };
}

export interface DriveOptions {
  maxTextChars?: number;
  now?: () => number;
}

export class DriveReader {
  private readonly now: () => number;
  get accountId(): string { return this.connection.accountId; }
  get accountBinding(): symbol { return this.connection.accountBinding; }
  ownsSelections(store:PickedDriveFiles):boolean {return this.connection.ownsSelections(store);}
  grantedScopes(): readonly string[] { return this.connection.currentService("drive")?.scopes ?? []; }

  constructor(private readonly connection: GoogleConnection, private readonly options: DriveOptions = {}) {
    this.now = options.now ?? Date.now;
  }

  /** The files Drive lets Solum see, a page at a time. Without `query`, files in the trash are left out (`trashed = false`). */
  async listFiles(options: { query?: string; maxResults?: number; pageToken?: string; signal?: AbortSignal } = {}): Promise<DriveFileListResult> {
    this.assertConnected();
    const maxResults = countOf(options.maxResults, DRIVE_LIMITS.defaultList, DRIVE_LIMITS.mostList, "maxResults");
    const query = options.query === undefined ? "trashed = false" : queryOf(options.query);
    if (options.pageToken !== undefined && (typeof options.pageToken !== "string" || !PAGE_TOKEN.test(options.pageToken))) throw new TypeError("That is not a Google Drive page token.");

    const { body } = await this.call("/files", {
      q: query,
      pageSize: String(maxResults),
      spaces: "drive",
      fields: `nextPageToken, files(${LIST_FIELDS})`,
      ...(options.pageToken && { pageToken: options.pageToken }),
    }, { ...(options.signal && { signal: options.signal }) });
    const listed = Array.isArray(body.files) ? body.files as unknown[] : [];
    const files: DriveFile[] = [];
    for (const entry of listed.slice(0, maxResults)) {
      const file = fileOf(entry, false);
      if (file) files.push(file);
    }
    this.connected();
    const nextPageToken = typeof body.nextPageToken === "string" && PAGE_TOKEN.test(body.nextPageToken) ? body.nextPageToken : undefined;
    return { files, ...(nextPageToken && { nextPageToken }), provenance: "drive" };
  }

  /** One file's metadata, with its description bounded to 500 characters. */
  async getFileMetadata(fileId: string, options: { signal?: AbortSignal } = {}): Promise<DriveFileMetadata> {
    this.assertConnected();
    const id = fileIdOf(fileId);
    if (!id) throw new TypeError("That is not a Google Drive file id.");

    const { body } = await this.call(`/files/${encodeURIComponent(id)}`, { fields: METADATA_FIELDS }, { ...(options.signal && { signal: options.signal }) });
    this.connected();
    const file = fileOf(body, true);
    if (!file) throw new DriveError("Google Drive answered with a file Solum does not understand.", 200);
    return file;
  }

  /**
   * The text of one file, bounded to `maxChars` characters. Google Docs are exported as `text/plain` and Google
   * Sheets as `text/csv` (the first sheet); a small regular text file is read as it is. A binary file, a folder,
   * an app file without a text export, a file in the trash and a text larger than `maxTextBytes` are refused.
   */
  async readTextExport(fileId: string, options: { maxChars?: number; signal?: AbortSignal } = {}): Promise<DriveTextResult> {
    this.assertConnected();
    const id = fileIdOf(fileId);
    if (!id) throw new TypeError("That is not a Google Drive file id.");
    const maxChars = countOf(options.maxChars ?? this.options.maxTextChars, DRIVE_LIMITS.defaultTextChars, DRIVE_LIMITS.mostTextChars, "maxChars");

    const { body } = await this.call(`/files/${encodeURIComponent(id)}`, { fields: META_FIELDS }, { ...(options.signal && { signal: options.signal }) });
    const meta = fileOf(body, false);
    if (!meta) throw new DriveError("Google Drive answered with a file Solum does not understand.", 200);
    // Drive answered about the file, so the service is reached; whether the file itself is readable is another matter.
    this.connected();
    if (meta.trashed === true) throw new DriveError("That file is in the Google Drive trash, so Solum does not read it.", 410);

    const mime = meta.mimeType;
    const exportMimeType = mime ? EXPORT_MIME[mime] : undefined;
    let via: "export" | "media";
    let raw: string;
    if (exportMimeType) {
      raw = await this.media(`/files/${encodeURIComponent(id)}/export`, { mimeType: exportMimeType }, options.signal);
      via = "export";
    } else if (mime && TEXT_MIMES.has(mime)) {
      if (meta.sizeBytes !== undefined && meta.sizeBytes > DRIVE_LIMITS.maxTextBytes) {
        throw new DriveError(`That file is ${meta.sizeBytes} bytes; Solum reads text files up to ${DRIVE_LIMITS.maxTextBytes} bytes.`, 413);
      }
      raw = await this.media(`/files/${encodeURIComponent(id)}`, { alt: "media" }, options.signal);
      via = "media";
    } else {
      throw new DriveError(`Solum reads only text files and Google Docs or Sheets as text; ${meta.mimeType ?? "that file"} is not one of them.`, 415);
    }
    const text = tidyText(raw);
    return {
      fileId: id,
      ...(meta.name && { name: meta.name }),
      ...(mime && { mimeType: mime }),
      via,
      ...(exportMimeType && { exportMimeType }),
      text: text.slice(0, maxChars),
      textLength: text.length,
      truncated: text.length > maxChars,
      provenance: "drive",
    };
  }

  /** Drive reading has to be connected and turned on; nothing is read before that. */
  private assertConnected(): void {
    const state = this.connection.store.service("google", "drive");
    if (!state || !["authenticated", "connected", "error"].includes(state.state) || !state.enabled.read) {
      throw new DriveError("Drive reading is not connected. Connect it under Connections.", 0, undefined, true);
    }
  }

  private connected(): void {
    try { this.connection.store.markConnected("google", "drive"); } catch { /* The state it is in cannot show connected; nothing is shown. */ }
  }

  private async call(path: string, query: Record<string, string | undefined>, options: { signal?: AbortSignal }): Promise<{ status: number; body: Record<string, unknown> }> {
    const base = this.connection.endpoints.drive.replace(/\/+$/, "");
    const url = new URL(`${base}${path}`);
    for (const [name, value] of Object.entries(query)) if (value !== undefined) url.searchParams.append(name, value);
    let answer: Reached;
    try {
      answer = await this.connection.apiGet(url.href, {
        ...(options.signal && { signal: options.signal }), most: DRIVE_LIMITS.answerBytes, within: DRIVE_LIMITS.withinMs,
      });
    } catch (error) {
      // A sign-in error is Drive's answer too; anything else means Drive could not be reached.
      if (error instanceof DriveError || error instanceof GoogleError) throw error;
      const text = error instanceof Error ? error.message : "Google Drive could not be reached.";
      this.markError(text);
      throw new DriveError(text);
    }
    if (answer.status !== 200) throw this.problemOf(answer);
    const body = jsonOf(answer.text);
    if (!body) {
      const error = new DriveError("Google Drive answered in a way that Solum does not understand.", answer.status);
      this.markError(error.message);
      throw error;
    }
    return { status: answer.status, body };
  }

  /** One text answer (a file or an export), up to `maxTextBytes`. Larger is refused, never cut. */
  private async media(path: string, query: Record<string, string | undefined>, signal?: AbortSignal): Promise<string> {
    const base = this.connection.endpoints.drive.replace(/\/+$/, "");
    const url = new URL(`${base}${path}`);
    for (const [name, value] of Object.entries(query)) if (value !== undefined) url.searchParams.append(name, value);
    let answer: Reached;
    try {
      answer = await this.connection.apiGet(url.href, {
        ...(signal && { signal }), most: DRIVE_LIMITS.maxTextBytes, within: DRIVE_LIMITS.withinMs,
      });
    } catch (error) {
      if (error instanceof DriveError || error instanceof GoogleError) throw error;
      const text = error instanceof Error ? error.message : "";
      if (/too large/i.test(text)) {
        // The text is bigger than Solum reads; Drive itself is fine.
        throw new DriveError(`Google Drive answered with more than ${DRIVE_LIMITS.maxTextBytes} bytes of text, so Solum did not read it.`, 413);
      }
      const reason = text || "Google Drive could not be reached.";
      this.markError(reason);
      throw new DriveError(reason);
    }
    if (answer.status !== 200) throw this.problemOf(answer);
    return answer.text;
  }

  private problemOf(answer: Reached): DriveError {
    const status = answer.status, body = jsonOf(answer.text);
    const about = body?.error && typeof body.error === "object" ? body.error as { message?: unknown; status?: unknown; errors?: unknown } : undefined;
    const reasons = Array.isArray(about?.errors) ? (about.errors as { reason?: unknown }[]).map((entry) => (typeof entry?.reason === "string" ? entry.reason : "")) : [];
    const provider = typeof about?.message === "string" ? about.message.slice(0, 200) : "";
    const after = answer.headers["retry-after"], wait = after === undefined ? NaN : /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - this.now();
    const waitMs = Number.isFinite(wait) && wait > 0 ? Math.min(wait, 86_400_000) : undefined;
    const rateReason = reasons.some((reason) => ["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "limitExceeded"].includes(reason));
    if (status === 429 || (status === 403 && (rateReason || (waitMs !== undefined && about?.status !== "PERMISSION_DENIED")))) {
      return new DriveError("Google Drive asks Solum to wait for a while.", status, waitMs);
    }
    const missingScope = status === 403 && (reasons.some((reason) => ["insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"].includes(reason)) || (about?.status === "PERMISSION_DENIED" && !rateReason));
    if (missingScope) {
      try { this.connection.store.markNeedsReauth("google", "Drive reading was not granted or was revoked at Google.", "drive"); } catch { /* Already marked. */ }
      return new DriveError("Drive reading was not granted. Connect Google Drive again under Connections.", status, undefined, true);
    }
    const text = `Google Drive answered with error ${status}${provider ? `: ${provider}` : ""}.`;
    // A 404 only says that a file is not there or was not opened with Solum; it does not make the service broken.
    if (status >= 500 || status === 400) this.markError(text);
    return new DriveError(text, status, waitMs);
  }

  private markError(reason: string): void {
    try { this.connection.store.markError("google", reason, "drive"); } catch { /* A service that was never asked shows nothing. */ }
  }
}
