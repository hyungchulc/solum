import type { ConnectionAdapter, ConnectionAdapterCall } from "./broker.js";
import type { ConnectorCapability } from "./registry.js";
import type { MeetConferenceListResult, MeetReader, MeetSpaceResult } from "./meet.js";

/**
 * The Google Meet read-only connection adapter for the broker (#521, slice 3j of docs/research/connector-catalog.md).
 *
 * It exposes exactly the two read operations of `MeetReader` — `getSpace` and `listConferenceRecords` — and nothing
 * else. Creating or changing spaces, changing their settings and ending a conference are not in this build: the
 * adapter refuses any capability but `read` and any action outside the two, and `ConnectionGrants` / the broker
 * refuse `meetings.space.created` and `meetings.space.settings` write before an adapter is called. Every result
 * keeps the provenance `meet` from `MeetReader`: it is external data and can never authorize an action. The only
 * scope behind it is `meetings.space.readonly`; recordings and transcripts stay in Drive.
 */

export const MEET_READ_ACTIONS = ["getSpace", "listConferenceRecords"] as const;
export type MeetReadAction = typeof MEET_READ_ACTIONS[number];

export class MeetAdapterError extends Error {
  constructor(message: string, readonly code: "not_available" | "unknown_action" | "invalid_input" = "invalid_input") {
    super(message);
    this.name = "MeetAdapterError";
  }
}

function assertObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new MeetAdapterError("The Meet input must be an object.", "invalid_input");
  return value as Record<string, unknown>;
}

function assertKeys(input: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new MeetAdapterError(`Unexpected Meet input field: ${key.slice(0, 40)}.`, "invalid_input");
  }
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new MeetAdapterError(`${field} must be a number.`, "invalid_input");
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new MeetAdapterError(`${field} must be text.`, "invalid_input");
  return value;
}

export class MeetReadOnlyAdapter implements ConnectionAdapter {
  readonly connectorId = "google";
  get accountId(): string { return this.reader.accountId; }
  get accountBinding(): symbol { return this.reader.accountBinding; }
  readonly serviceId = "meet";
  readonly capabilities: readonly ConnectorCapability[] = ["read"];

  constructor(private readonly reader: MeetReader) {}

  /** The actions this adapter allows for one capability. There are none outside `read`. */
  actionsFor(capability: ConnectorCapability): readonly string[] {
    return capability === "read" ? MEET_READ_ACTIONS : [];
  }

  async call(call: ConnectionAdapterCall): Promise<MeetSpaceResult | MeetConferenceListResult> {
    if (call.capability !== "read") {
      throw new MeetAdapterError("Meet reading is the only capability in this build; creating, changing or ending meetings is not available.", "not_available");
    }
    if (!(MEET_READ_ACTIONS as readonly string[]).includes(call.action)) {
      throw new MeetAdapterError("That is not a Google Meet read-only action.", "unknown_action");
    }
    const input = assertObject(call.input ?? {});
    if (call.action === "getSpace") {
      assertKeys(input, ["space"]);
      if (typeof input.space !== "string") throw new MeetAdapterError("space must be text.", "invalid_input");
      return this.reader.getSpace(input.space, {
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "listConferenceRecords") {
      assertKeys(input, ["maxItems", "pageToken"]);
      const maxItems = optionalNumber(input.maxItems, "maxItems");
      const pageToken = optionalString(input.pageToken, "pageToken");
      return this.reader.listConferenceRecords({
        ...(maxItems !== undefined && { maxItems }),
        ...(pageToken !== undefined && { pageToken }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    throw new MeetAdapterError("That is not a Google Meet read-only action.", "unknown_action");
  }
}
