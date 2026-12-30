import type { ConnectionAdapter, ConnectionAdapterCall } from "./broker.js";
import type { GmailMessage, GmailReader, GmailSearchResult, GmailThread } from "./gmail.js";
import type { ConnectorCapability } from "./registry.js";

/**
 * The Gmail read-only connection adapter for the broker (#521, slice 2 of docs/research/connector-catalog.md).
 *
 * It exposes exactly the three read operations of `GmailReader` — `search`, `readThread` and `readMessage` — and
 * nothing else. Sending, drafts and every other write are not in this build: the adapter refuses any capability but
 * `read` and any action outside the three, and `ConnectionGrants` / the broker refuse `gmail.send` and `gmail.write`
 * before an adapter is called. Every result keeps the provenance `mail` from `GmailReader`: it is external data and
 * can never authorize an action.
 */

export const GMAIL_READ_ACTIONS = ["search", "readThread", "readMessage"] as const;
export type GmailReadAction = typeof GMAIL_READ_ACTIONS[number];

export class GmailAdapterError extends Error {
  constructor(message: string, readonly code: "not_available" | "unknown_action" | "invalid_input" = "invalid_input") {
    super(message);
    this.name = "GmailAdapterError";
  }
}

function assertObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new GmailAdapterError("The Gmail input must be an object.", "invalid_input");
  return value as Record<string, unknown>;
}

function assertKeys(input: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new GmailAdapterError(`Unexpected Gmail input field: ${key.slice(0, 40)}.`, "invalid_input");
  }
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new GmailAdapterError(`${field} must be a number.`, "invalid_input");
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new GmailAdapterError(`${field} must be text.`, "invalid_input");
  return value;
}

export class GmailReadOnlyAdapter implements ConnectionAdapter {
  readonly connectorId = "google";
  get accountId(): string { return this.reader.accountId; }
  get accountBinding(): symbol { return this.reader.accountBinding; }
  readonly serviceId = "gmail";
  readonly capabilities: readonly ConnectorCapability[] = ["read"];

  constructor(private readonly reader: GmailReader) {}

  /** The actions this adapter allows for one capability. There are none outside `read`. */
  actionsFor(capability: ConnectorCapability): readonly string[] {
    return capability === "read" ? GMAIL_READ_ACTIONS : [];
  }

  async call(call: ConnectionAdapterCall): Promise<GmailSearchResult | GmailThread | GmailMessage> {
    if (call.capability !== "read") {
      throw new GmailAdapterError("Gmail reading is the only capability in this build; writing and sending are not available.", "not_available");
    }
    if (!(GMAIL_READ_ACTIONS as readonly string[]).includes(call.action)) {
      throw new GmailAdapterError("That is not a Gmail read-only action.", "unknown_action");
    }
    const input = assertObject(call.input ?? {});
    if (call.action === "search") {
      assertKeys(input, ["query", "maxResults", "pageToken"]);
      if (input.query !== undefined && typeof input.query !== "string") throw new GmailAdapterError("The Gmail search query must be text.", "invalid_input");
      const maxResults = optionalNumber(input.maxResults, "maxResults");
      const pageToken = optionalString(input.pageToken, "pageToken");
      return this.reader.search((input.query as string | undefined) ?? "", {
        ...(maxResults !== undefined && { maxResults }),
        ...(pageToken !== undefined && { pageToken }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "readThread") {
      assertKeys(input, ["threadId", "maxChars", "maxMessageChars"]);
      const threadId = input.threadId;
      if (typeof threadId !== "string") throw new GmailAdapterError("threadId must be text.", "invalid_input");
      const maxChars = optionalNumber(input.maxChars, "maxChars");
      const maxMessageChars = optionalNumber(input.maxMessageChars, "maxMessageChars");
      return this.reader.readThread(threadId, {
        ...(maxChars !== undefined && { maxChars }),
        ...(maxMessageChars !== undefined && { maxMessageChars }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "readMessage") {
      assertKeys(input, ["messageId", "maxMessageChars"]);
      const messageId = input.messageId;
      if (typeof messageId !== "string") throw new GmailAdapterError("messageId must be text.", "invalid_input");
      const maxMessageChars = optionalNumber(input.maxMessageChars, "maxMessageChars");
      return this.reader.readMessage(messageId, {
        ...(maxMessageChars !== undefined && { maxMessageChars }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    throw new GmailAdapterError("That is not a Gmail read-only action.", "unknown_action");
  }
}
