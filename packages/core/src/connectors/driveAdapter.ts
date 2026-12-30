import type { ConnectionAdapter, ConnectionAdapterCall, ConnectionAdapterDenial } from "./broker.js";
import type { DriveFileListResult, DriveFileMetadata, DriveReader, DriveTextResult } from "./drive.js";
import { LEGACY_CONNECTOR_ACCOUNT_ID } from "./connectorStore.js";
import type { PickedDriveFiles } from "./pickedDriveFiles.js";
import type { ConnectorCapability } from "./registry.js";

/**
 * The Google Drive read-only connection adapter for the broker (#521, slice 3c of docs/research/connector-catalog.md,
 * and slice 4c of the picked-file allowlist).
 *
 * It exposes exactly the three read operations of `DriveReader` — `listFiles`, `getFileMetadata` and
 * `readTextExport` — and nothing else. Creating, changing, moving, deleting and sharing files are not in this build:
 * the adapter refuses any capability but `read` and any action outside the three, and `ConnectionGrants` / the broker
 * refuse `drive` write before an adapter is called. Every result keeps the provenance `drive` from `DriveReader`: it
 * is external data and can never authorize an action. The only scope behind it is `drive.file` (files opened with
 * Solum's picker or created by Solum); whole-Drive search is not built.
 *
 * **Picked-file allowlist (slice 4c).** When the adapter is given the picked-file registry (`drive_picked_files`,
 * `PickedDriveFiles`) and the connection holds only `drive.file` — no `drive.readonly` among the scopes Google granted
 * — every read is limited to the files the user picked: `getFileMetadata` and `readTextExport` of a file id that is
 * not in the registry are refused with `DriveAdapterError` code `file_not_picked` (and, through the broker,
 * `denial: "file_not_picked"`) before any request to Google, and `listFiles` returns only the picked files Drive
 * found, marked `pickedOnly: true`. The registry is read from One DB on every call, so a removed (forgotten) pick is
 * refused at the very next call, and the broker's check after a call discards a result whose pick was removed while
 * the call was waiting. When the connection's granted scopes include `drive.readonly` (the advanced whole-Drive
 * choice, explicitly on), the allowlist is lifted and the whole Drive is read as before. Without a registry (a bare
 * adapter) nothing is filtered.
 */

export const DRIVE_READ_ACTIONS = ["listFiles", "getFileMetadata", "readTextExport"] as const;
export type DriveReadAction = typeof DRIVE_READ_ACTIONS[number];

/** The advanced, restricted whole-Drive scope. Only when it is granted is the picked-file allowlist lifted. */
export const DRIVE_READONLY_SCOPE = "https://www.googleapis.com/auth/drive.readonly";

export const FILE_NOT_PICKED_MESSAGE = "That Google Drive file was not picked in Solum's Google Drive picker, so Solum does not read it.";

export type DriveAdapterErrorCode = "not_available" | "unknown_action" | "invalid_input" | "file_not_picked";

export class DriveAdapterError extends Error {
  constructor(message: string, readonly code: DriveAdapterErrorCode = "invalid_input") {
    super(message);
    this.name = "DriveAdapterError";
  }
}

export interface DriveAdapterOptions {
  /**
   * The picked-file registry (`drive_picked_files`) to enforce while the connection holds `drive.file` only. Given a
   * store, every single-file read must be a picked file id and `listFiles` is cut to the picked files.
   */
  pickedFiles?: PickedDriveFiles;
  /**
   * The scopes Google granted to this Drive connection right now. `drive.readonly` in them (the advanced choice,
   * explicitly on) lifts the picked-file allowlist; without this callback the filter fails closed and applies.
   */
  grantedScopes?: () => readonly string[];
}

function assertObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DriveAdapterError("The Drive input must be an object.", "invalid_input");
  return value as Record<string, unknown>;
}

function assertKeys(input: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new DriveAdapterError(`Unexpected Drive input field: ${key.slice(0, 40)}.`, "invalid_input");
  }
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new DriveAdapterError(`${field} must be a number.`, "invalid_input");
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new DriveAdapterError(`${field} must be text.`, "invalid_input");
  return value;
}

/** The `fileId` of a single-file read input, when it is text; anything else is left for the reader to refuse. */
function fileIdOf(input: unknown): string | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  const fileId = (input as Record<string, unknown>).fileId;
  return typeof fileId === "string" ? fileId : undefined;
}

export class DriveReadOnlyAdapter implements ConnectionAdapter {
  readonly connectorId = "google";
  get accountId(): string { return this.reader.accountId; }
  get accountBinding(): symbol { return this.reader.accountBinding; }
  readonly serviceId = "drive";
  readonly capabilities: readonly ConnectorCapability[] = ["read"];

  constructor(private readonly reader: DriveReader, private readonly options: DriveAdapterOptions = {}) {
    if (options.pickedFiles && !reader.ownsSelections(options.pickedFiles)) throw new DriveAdapterError("Picked files belong to another Google connection.");
    if (reader.accountId !== LEGACY_CONNECTOR_ACCOUNT_ID && !options.pickedFiles) throw new DriveAdapterError("An account-specific picked-file registry is required.");
  }

  /** The actions this adapter allows for one capability. There are none outside `read`. */
  actionsFor(capability: ConnectorCapability): readonly string[] {
    return capability === "read" ? DRIVE_READ_ACTIONS : [];
  }

  /**
   * True while reads are limited to the picked-file registry: the registry is given and the connection's granted
   * scopes do not include the advanced whole-Drive `drive.readonly`. Fail-closed: without the scopes the filter applies.
   */
  private pickedOnly(): boolean {
    if (!this.options.pickedFiles) return false;
    const scopes = this.reader.accountId !== LEGACY_CONNECTOR_ACCOUNT_ID ? this.reader.grantedScopes() : this.options.grantedScopes?.() ?? [];
    return !scopes.includes(DRIVE_READONLY_SCOPE);
  }

  /**
   * The broker's pre-call check: a single-file read of a file id that is not in the picked registry is refused with
   * `file_not_picked` before the provider is called. Bad input is left to `call`, so its own refusal is unchanged.
   */
  authorizeCall(call: ConnectionAdapterCall): ConnectionAdapterDenial | undefined {
    if (!this.pickedOnly()) return undefined;
    if (call.action !== "getFileMetadata" && call.action !== "readTextExport") return undefined;
    const fileId = fileIdOf(call.input);
    if (fileId === undefined || this.options.pickedFiles!.has(fileId)) return undefined;
    return { denial: "file_not_picked", reason: FILE_NOT_PICKED_MESSAGE };
  }

  async call(call: ConnectionAdapterCall): Promise<DriveFileListResult | DriveFileMetadata | DriveTextResult> {
    if (call.capability !== "read") {
      throw new DriveAdapterError("Drive reading is the only capability in this build; writing is not available.", "not_available");
    }
    if (!(DRIVE_READ_ACTIONS as readonly string[]).includes(call.action)) {
      throw new DriveAdapterError("That is not a Google Drive read-only action.", "unknown_action");
    }
    const input = assertObject(call.input ?? {});
    if (call.action === "listFiles") {
      assertKeys(input, ["query", "maxResults", "pageToken"]);
      const query = optionalString(input.query, "query");
      const maxResults = optionalNumber(input.maxResults, "maxResults");
      const pageToken = optionalString(input.pageToken, "pageToken");
      const result = await this.reader.listFiles({
        ...(query !== undefined && { query }),
        ...(maxResults !== undefined && { maxResults }),
        ...(pageToken !== undefined && { pageToken }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
      if (!this.pickedOnly()) return result;
      const picked = new Set(this.options.pickedFiles!.ids());
      return { ...result, files: result.files.filter((file) => picked.has(file.id)), pickedOnly: true };
    }
    if (call.action === "getFileMetadata") {
      assertKeys(input, ["fileId"]);
      if (typeof input.fileId !== "string") throw new DriveAdapterError("fileId must be text.", "invalid_input");
      this.assertPicked(input.fileId);
      return this.reader.getFileMetadata(input.fileId, {
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "readTextExport") {
      assertKeys(input, ["fileId", "maxChars"]);
      if (typeof input.fileId !== "string") throw new DriveAdapterError("fileId must be text.", "invalid_input");
      const maxChars = optionalNumber(input.maxChars, "maxChars");
      this.assertPicked(input.fileId);
      return this.reader.readTextExport(input.fileId, {
        ...(maxChars !== undefined && { maxChars }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    throw new DriveAdapterError("That is not a Google Drive read-only action.", "unknown_action");
  }

  /** The same refusal `authorizeCall` gives the broker, kept on the direct `call` path so it holds without the broker. */
  private assertPicked(fileId: string): void {
    if (this.pickedOnly() && !this.options.pickedFiles!.has(fileId)) {
      throw new DriveAdapterError(FILE_NOT_PICKED_MESSAGE, "file_not_picked");
    }
  }
}
