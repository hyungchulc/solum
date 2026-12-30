import type { ConnectionAdapter, ConnectionAdapterCall } from "./broker.js";
import type { ContactDetail, ContactListResult, ContactsReader, ContactSearchResult } from "./contacts.js";
import type { ConnectorCapability } from "./registry.js";

/**
 * The Google Contacts read-only connection adapter for the broker (#521, slice 3a of docs/research/connector-catalog.md).
 *
 * It exposes exactly the three read operations of `ContactsReader` — `search`, `list` and `readContact` — and
 * nothing else. Creating, changing and deleting contacts are not in this build: the adapter refuses any capability
 * but `read` and any action outside the three, and `ConnectionGrants` / the broker refuse `contacts.write` before an
 * adapter is called. Every result keeps the provenance `contacts` from `ContactsReader`: it is external data and can
 * never authorize an action.
 */

export const CONTACTS_READ_ACTIONS = ["search", "list", "readContact"] as const;
export type ContactsReadAction = typeof CONTACTS_READ_ACTIONS[number];

export class ContactsAdapterError extends Error {
  constructor(message: string, readonly code: "not_available" | "unknown_action" | "invalid_input" = "invalid_input") {
    super(message);
    this.name = "ContactsAdapterError";
  }
}

function assertObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ContactsAdapterError("The Contacts input must be an object.", "invalid_input");
  return value as Record<string, unknown>;
}

function assertKeys(input: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new ContactsAdapterError(`Unexpected Contacts input field: ${key.slice(0, 40)}.`, "invalid_input");
  }
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new ContactsAdapterError(`${field} must be a number.`, "invalid_input");
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new ContactsAdapterError(`${field} must be text.`, "invalid_input");
  return value;
}

export class ContactsReadOnlyAdapter implements ConnectionAdapter {
  readonly connectorId = "google";
  get accountId(): string { return this.reader.accountId; }
  get accountBinding(): symbol { return this.reader.accountBinding; }
  readonly serviceId = "contacts";
  readonly capabilities: readonly ConnectorCapability[] = ["read"];

  constructor(private readonly reader: ContactsReader) {}

  /** The actions this adapter allows for one capability. There are none outside `read`. */
  actionsFor(capability: ConnectorCapability): readonly string[] {
    return capability === "read" ? CONTACTS_READ_ACTIONS : [];
  }

  async call(call: ConnectionAdapterCall): Promise<ContactSearchResult | ContactListResult | ContactDetail> {
    if (call.capability !== "read") {
      throw new ContactsAdapterError("Contacts reading is the only capability in this build; writing is not available.", "not_available");
    }
    if (!(CONTACTS_READ_ACTIONS as readonly string[]).includes(call.action)) {
      throw new ContactsAdapterError("That is not a Contacts read-only action.", "unknown_action");
    }
    const input = assertObject(call.input ?? {});
    if (call.action === "search") {
      assertKeys(input, ["query", "maxResults"]);
      if (typeof input.query !== "string") throw new ContactsAdapterError("The Contacts search query must be text.", "invalid_input");
      const maxResults = optionalNumber(input.maxResults, "maxResults");
      return this.reader.search(input.query, {
        ...(maxResults !== undefined && { maxResults }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "list") {
      assertKeys(input, ["maxResults", "pageToken"]);
      const maxResults = optionalNumber(input.maxResults, "maxResults");
      const pageToken = optionalString(input.pageToken, "pageToken");
      return this.reader.list({
        ...(maxResults !== undefined && { maxResults }),
        ...(pageToken !== undefined && { pageToken }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "readContact") {
      assertKeys(input, ["resourceName", "maxNotesChars"]);
      const resourceName = input.resourceName;
      if (typeof resourceName !== "string") throw new ContactsAdapterError("resourceName must be text.", "invalid_input");
      const maxNotesChars = optionalNumber(input.maxNotesChars, "maxNotesChars");
      return this.reader.readContact(resourceName, {
        ...(maxNotesChars !== undefined && { maxNotesChars }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    throw new ContactsAdapterError("That is not a Contacts read-only action.", "unknown_action");
  }
}
