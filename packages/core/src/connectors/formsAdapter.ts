import type { ConnectionAdapter, ConnectionAdapterCall } from "./broker.js";
import type { ConnectorCapability } from "./registry.js";
import type { FormResponseListResult, FormsReader, FormResult } from "./forms.js";

/**
 * The Google Forms read-only connection adapter for the broker (#521, slice 3i of docs/research/connector-catalog.md).
 *
 * It exposes exactly the two read operations of `FormsReader` — `getForm` and `listResponses` — and nothing else.
 * Creating or changing forms, questions and answers are not in this build: the adapter refuses any capability but
 * `read` and any action outside the two, and `ConnectionGrants` / the broker refuse `forms.body` write before an
 * adapter is called. Every result keeps the provenance `forms` from `FormsReader`: it is external data and can never
 * authorize an action. The only scopes behind it are `forms.body.readonly` and `forms.responses.readonly`; the list
 * and search of forms come from Drive.
 */

export const FORMS_READ_ACTIONS = ["getForm", "listResponses"] as const;
export type FormsReadAction = typeof FORMS_READ_ACTIONS[number];

export class FormsAdapterError extends Error {
  constructor(message: string, readonly code: "not_available" | "unknown_action" | "invalid_input" = "invalid_input") {
    super(message);
    this.name = "FormsAdapterError";
  }
}

function assertObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new FormsAdapterError("The Forms input must be an object.", "invalid_input");
  return value as Record<string, unknown>;
}

function assertKeys(input: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new FormsAdapterError(`Unexpected Forms input field: ${key.slice(0, 40)}.`, "invalid_input");
  }
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new FormsAdapterError(`${field} must be a number.`, "invalid_input");
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new FormsAdapterError(`${field} must be text.`, "invalid_input");
  return value;
}

export class FormsReadOnlyAdapter implements ConnectionAdapter {
  readonly connectorId = "google";
  get accountId(): string { return this.reader.accountId; }
  get accountBinding(): symbol { return this.reader.accountBinding; }
  readonly serviceId = "forms";
  readonly capabilities: readonly ConnectorCapability[] = ["read"];

  constructor(private readonly reader: FormsReader) {}

  /** The actions this adapter allows for one capability. There are none outside `read`. */
  actionsFor(capability: ConnectorCapability): readonly string[] {
    return capability === "read" ? FORMS_READ_ACTIONS : [];
  }

  async call(call: ConnectionAdapterCall): Promise<FormResult | FormResponseListResult> {
    if (call.capability !== "read") {
      throw new FormsAdapterError("Forms reading is the only capability in this build; writing is not available.", "not_available");
    }
    if (!(FORMS_READ_ACTIONS as readonly string[]).includes(call.action)) {
      throw new FormsAdapterError("That is not a Google Forms read-only action.", "unknown_action");
    }
    const input = assertObject(call.input ?? {});
    if (call.action === "getForm") {
      assertKeys(input, ["formId", "maxItems", "maxChars"]);
      if (typeof input.formId !== "string") throw new FormsAdapterError("formId must be text.", "invalid_input");
      const maxItems = optionalNumber(input.maxItems, "maxItems");
      const maxChars = optionalNumber(input.maxChars, "maxChars");
      return this.reader.getForm(input.formId, {
        ...(maxItems !== undefined && { maxItems }),
        ...(maxChars !== undefined && { maxChars }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "listResponses") {
      assertKeys(input, ["formId", "pageSize", "pageToken", "maxChars"]);
      if (typeof input.formId !== "string") throw new FormsAdapterError("formId must be text.", "invalid_input");
      const pageSize = optionalNumber(input.pageSize, "pageSize");
      const pageToken = optionalString(input.pageToken, "pageToken");
      const maxChars = optionalNumber(input.maxChars, "maxChars");
      return this.reader.listResponses(input.formId, {
        ...(pageSize !== undefined && { pageSize }),
        ...(pageToken !== undefined && { pageToken }),
        ...(maxChars !== undefined && { maxChars }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    throw new FormsAdapterError("That is not a Google Forms read-only action.", "unknown_action");
  }
}
