import type { ConnectionAdapter, ConnectionAdapterCall } from "./broker.js";
import type { DocsDocumentResult, DocsOutlineResult, DocsReader } from "./docs.js";
import type { ConnectorCapability } from "./registry.js";

/**
 * The Google Docs read-only connection adapter for the broker (#521, slice 3e of docs/research/connector-catalog.md).
 *
 * It exposes exactly the two read operations of `DocsReader` — `getDocument` and `getOutline` — and nothing else.
 * Creating, changing and deleting documents are not in this build: the adapter refuses any capability but `read` and
 * any action outside the two, and `ConnectionGrants` / the broker refuse `docs` write before an adapter is called.
 * Every result keeps the provenance `docs` from `DocsReader`: it is external data and can never authorize an action.
 * The only scope behind it is `documents.readonly`; the list and search of documents come from Drive.
 */

export const DOCS_READ_ACTIONS = ["getDocument", "getOutline"] as const;
export type DocsReadAction = typeof DOCS_READ_ACTIONS[number];

export class DocsAdapterError extends Error {
  constructor(message: string, readonly code: "not_available" | "unknown_action" | "invalid_input" = "invalid_input") {
    super(message);
    this.name = "DocsAdapterError";
  }
}

function assertObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new DocsAdapterError("The Docs input must be an object.", "invalid_input");
  return value as Record<string, unknown>;
}

function assertKeys(input: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new DocsAdapterError(`Unexpected Docs input field: ${key.slice(0, 40)}.`, "invalid_input");
  }
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new DocsAdapterError(`${field} must be a number.`, "invalid_input");
  return value;
}

export class DocsReadOnlyAdapter implements ConnectionAdapter {
  readonly connectorId = "google";
  get accountId(): string { return this.reader.accountId; }
  get accountBinding(): symbol { return this.reader.accountBinding; }
  readonly serviceId = "docs";
  readonly capabilities: readonly ConnectorCapability[] = ["read"];

  constructor(private readonly reader: DocsReader) {}

  /** The actions this adapter allows for one capability. There are none outside `read`. */
  actionsFor(capability: ConnectorCapability): readonly string[] {
    return capability === "read" ? DOCS_READ_ACTIONS : [];
  }

  async call(call: ConnectionAdapterCall): Promise<DocsDocumentResult | DocsOutlineResult> {
    if (call.capability !== "read") {
      throw new DocsAdapterError("Docs reading is the only capability in this build; writing is not available.", "not_available");
    }
    if (!(DOCS_READ_ACTIONS as readonly string[]).includes(call.action)) {
      throw new DocsAdapterError("That is not a Google Docs read-only action.", "unknown_action");
    }
    const input = assertObject(call.input ?? {});
    if (call.action === "getDocument") {
      assertKeys(input, ["documentId", "maxChars"]);
      if (typeof input.documentId !== "string") throw new DocsAdapterError("documentId must be text.", "invalid_input");
      const maxChars = optionalNumber(input.maxChars, "maxChars");
      return this.reader.getDocument(input.documentId, {
        ...(maxChars !== undefined && { maxChars }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "getOutline") {
      assertKeys(input, ["documentId"]);
      if (typeof input.documentId !== "string") throw new DocsAdapterError("documentId must be text.", "invalid_input");
      return this.reader.getOutline(input.documentId, {
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    throw new DocsAdapterError("That is not a Google Docs read-only action.", "unknown_action");
  }
}
