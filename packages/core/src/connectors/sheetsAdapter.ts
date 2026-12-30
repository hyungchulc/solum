import type { ConnectionAdapter, ConnectionAdapterCall } from "./broker.js";
import type { ConnectorCapability } from "./registry.js";
import type { SheetRangeResult, SheetsReader, SheetValueRenderOption, SpreadsheetMetadata } from "./sheets.js";

/**
 * The Google Sheets read-only connection adapter for the broker (#521, slice 3f of docs/research/connector-catalog.md).
 *
 * It exposes exactly the two read operations of `SheetsReader` — `getSpreadsheetMetadata` and `readRange` — and
 * nothing else. Adding, changing, clearing and formatting cells are not in this build: the adapter refuses any
 * capability but `read` and any action outside the two, and `ConnectionGrants` / the broker refuse `spreadsheets`
 * write before an adapter is called. Every result keeps the provenance `sheets` from `SheetsReader`: it is external
 * data and can never authorize an action. The only scope behind it is `spreadsheets.readonly`.
 */

export const SHEETS_READ_ACTIONS = ["getSpreadsheetMetadata", "readRange"] as const;
export type SheetsReadAction = typeof SHEETS_READ_ACTIONS[number];

export class SheetsAdapterError extends Error {
  constructor(message: string, readonly code: "not_available" | "unknown_action" | "invalid_input" = "invalid_input") {
    super(message);
    this.name = "SheetsAdapterError";
  }
}

function assertObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SheetsAdapterError("The Sheets input must be an object.", "invalid_input");
  return value as Record<string, unknown>;
}

function assertKeys(input: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new SheetsAdapterError(`Unexpected Sheets input field: ${key.slice(0, 40)}.`, "invalid_input");
  }
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new SheetsAdapterError(`${field} must be a number.`, "invalid_input");
  return value;
}

function optionalRenderOption(value: unknown): SheetValueRenderOption | undefined {
  if (value === undefined) return undefined;
  if (value !== "UNFORMATTED_VALUE" && value !== "FORMATTED_VALUE") {
    throw new SheetsAdapterError("valueRenderOption must be UNFORMATTED_VALUE or FORMATTED_VALUE.", "invalid_input");
  }
  return value;
}

export class SheetsReadOnlyAdapter implements ConnectionAdapter {
  readonly connectorId = "google";
  get accountId(): string { return this.reader.accountId; }
  get accountBinding(): symbol { return this.reader.accountBinding; }
  readonly serviceId = "sheets";
  readonly capabilities: readonly ConnectorCapability[] = ["read"];

  constructor(private readonly reader: SheetsReader) {}

  /** The actions this adapter allows for one capability. There are none outside `read`. */
  actionsFor(capability: ConnectorCapability): readonly string[] {
    return capability === "read" ? SHEETS_READ_ACTIONS : [];
  }

  async call(call: ConnectionAdapterCall): Promise<SpreadsheetMetadata | SheetRangeResult> {
    if (call.capability !== "read") {
      throw new SheetsAdapterError("Sheets reading is the only capability in this build; writing is not available.", "not_available");
    }
    if (!(SHEETS_READ_ACTIONS as readonly string[]).includes(call.action)) {
      throw new SheetsAdapterError("That is not a Google Sheets read-only action.", "unknown_action");
    }
    const input = assertObject(call.input ?? {});
    if (call.action === "getSpreadsheetMetadata") {
      assertKeys(input, ["spreadsheetId"]);
      if (typeof input.spreadsheetId !== "string") throw new SheetsAdapterError("spreadsheetId must be text.", "invalid_input");
      return this.reader.getSpreadsheetMetadata(input.spreadsheetId, {
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "readRange") {
      assertKeys(input, ["spreadsheetId", "range", "maxRows", "maxCols", "maxChars", "valueRenderOption"]);
      if (typeof input.spreadsheetId !== "string") throw new SheetsAdapterError("spreadsheetId must be text.", "invalid_input");
      if (typeof input.range !== "string") throw new SheetsAdapterError("range must be text.", "invalid_input");
      const maxRows = optionalNumber(input.maxRows, "maxRows");
      const maxCols = optionalNumber(input.maxCols, "maxCols");
      const maxChars = optionalNumber(input.maxChars, "maxChars");
      const valueRenderOption = optionalRenderOption(input.valueRenderOption);
      return this.reader.readRange(input.spreadsheetId, input.range, {
        ...(maxRows !== undefined && { maxRows }),
        ...(maxCols !== undefined && { maxCols }),
        ...(maxChars !== undefined && { maxChars }),
        ...(valueRenderOption !== undefined && { valueRenderOption }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    throw new SheetsAdapterError("That is not a Google Sheets read-only action.", "unknown_action");
  }
}
