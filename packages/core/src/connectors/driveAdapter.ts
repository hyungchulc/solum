import type { ConnectionAdapter, ConnectionAdapterCall } from "./broker.js";
import type { DriveFileListResult, DriveFileMetadata, DriveReader, DriveTextResult } from "./drive.js";
import type { ConnectorCapability } from "./registry.js";

/**
 * The Google Drive read-only connection adapter for the broker (#521, slice 3c of docs/research/connector-catalog.md).
 *
 * It exposes exactly the three read operations of `DriveReader` — `listFiles`, `getFileMetadata` and
 * `readTextExport` — and nothing else. Creating, changing, moving, deleting and sharing files are not in this build:
 * the adapter refuses any capability but `read` and any action outside the three, and `ConnectionGrants` / the broker
 * refuse `drive` write before an adapter is called. Every result keeps the provenance `drive` from `DriveReader`: it
 * is external data and can never authorize an action. The only scope behind it is `drive.file` (files opened with
 * Solum's picker or created by Solum); whole-Drive search is not built.
 */

export const DRIVE_READ_ACTIONS = ["listFiles", "getFileMetadata", "readTextExport"] as const;
export type DriveReadAction = typeof DRIVE_READ_ACTIONS[number];

export class DriveAdapterError extends Error {
  constructor(message: string, readonly code: "not_available" | "unknown_action" | "invalid_input" = "invalid_input") {
    super(message);
    this.name = "DriveAdapterError";
  }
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

export class DriveReadOnlyAdapter implements ConnectionAdapter {
  readonly connectorId = "google";
  readonly serviceId = "drive";
  readonly capabilities: readonly ConnectorCapability[] = ["read"];

  constructor(private readonly reader: DriveReader) {}

  /** The actions this adapter allows for one capability. There are none outside `read`. */
  actionsFor(capability: ConnectorCapability): readonly string[] {
    return capability === "read" ? DRIVE_READ_ACTIONS : [];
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
      return this.reader.listFiles({
        ...(query !== undefined && { query }),
        ...(maxResults !== undefined && { maxResults }),
        ...(pageToken !== undefined && { pageToken }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "getFileMetadata") {
      assertKeys(input, ["fileId"]);
      if (typeof input.fileId !== "string") throw new DriveAdapterError("fileId must be text.", "invalid_input");
      return this.reader.getFileMetadata(input.fileId, {
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "readTextExport") {
      assertKeys(input, ["fileId", "maxChars"]);
      if (typeof input.fileId !== "string") throw new DriveAdapterError("fileId must be text.", "invalid_input");
      const maxChars = optionalNumber(input.maxChars, "maxChars");
      return this.reader.readTextExport(input.fileId, {
        ...(maxChars !== undefined && { maxChars }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    throw new DriveAdapterError("That is not a Google Drive read-only action.", "unknown_action");
  }
}
