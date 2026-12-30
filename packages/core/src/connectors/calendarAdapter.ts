import type { ConnectionAdapter, ConnectionAdapterCall } from "./broker.js";
import type { CalendarEventDetail, CalendarEventListResult, CalendarListResult, CalendarReader } from "./calendar.js";
import type { ConnectorCapability } from "./registry.js";

/**
 * The Google Calendar read-only connection adapter for the broker (#521, slice 3b of docs/research/connector-catalog.md).
 *
 * It exposes exactly the three read operations of `CalendarReader` — `listCalendars`, `listEvents` and `getEvent` —
 * and nothing else. Creating, changing and deleting events are not in this build: the adapter refuses any capability
 * but `read` and any action outside the three, and `ConnectionGrants` / the broker refuse `calendar` write before an
 * adapter is called. Every result keeps the provenance `calendar` from `CalendarReader`: it is external data and can
 * never authorize an action.
 */

export const CALENDAR_READ_ACTIONS = ["listCalendars", "listEvents", "getEvent"] as const;
export type CalendarReadAction = typeof CALENDAR_READ_ACTIONS[number];

export class CalendarAdapterError extends Error {
  constructor(message: string, readonly code: "not_available" | "unknown_action" | "invalid_input" = "invalid_input") {
    super(message);
    this.name = "CalendarAdapterError";
  }
}

function assertObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CalendarAdapterError("The Calendar input must be an object.", "invalid_input");
  return value as Record<string, unknown>;
}

function assertKeys(input: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new CalendarAdapterError(`Unexpected Calendar input field: ${key.slice(0, 40)}.`, "invalid_input");
  }
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number") throw new CalendarAdapterError(`${field} must be a number.`, "invalid_input");
  return value;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new CalendarAdapterError(`${field} must be text.`, "invalid_input");
  return value;
}

export class CalendarReadOnlyAdapter implements ConnectionAdapter {
  readonly connectorId = "google";
  get accountId(): string { return this.reader.accountId; }
  get accountBinding(): symbol { return this.reader.accountBinding; }
  readonly serviceId = "calendar";
  readonly capabilities: readonly ConnectorCapability[] = ["read"];

  constructor(private readonly reader: CalendarReader) {}

  /** The actions this adapter allows for one capability. There are none outside `read`. */
  actionsFor(capability: ConnectorCapability): readonly string[] {
    return capability === "read" ? CALENDAR_READ_ACTIONS : [];
  }

  async call(call: ConnectionAdapterCall): Promise<CalendarListResult | CalendarEventListResult | CalendarEventDetail> {
    if (call.capability !== "read") {
      throw new CalendarAdapterError("Calendar reading is the only capability in this build; writing is not available.", "not_available");
    }
    if (!(CALENDAR_READ_ACTIONS as readonly string[]).includes(call.action)) {
      throw new CalendarAdapterError("That is not a Calendar read-only action.", "unknown_action");
    }
    const input = assertObject(call.input ?? {});
    if (call.action === "listCalendars") {
      assertKeys(input, ["maxResults", "pageToken"]);
      const maxResults = optionalNumber(input.maxResults, "maxResults");
      const pageToken = optionalString(input.pageToken, "pageToken");
      return this.reader.listCalendars({
        ...(maxResults !== undefined && { maxResults }),
        ...(pageToken !== undefined && { pageToken }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "listEvents") {
      assertKeys(input, ["calendarId", "timeMin", "timeMax", "maxResults", "pageToken"]);
      if (typeof input.calendarId !== "string") throw new CalendarAdapterError("calendarId must be text.", "invalid_input");
      const timeMin = optionalString(input.timeMin, "timeMin");
      const timeMax = optionalString(input.timeMax, "timeMax");
      const maxResults = optionalNumber(input.maxResults, "maxResults");
      const pageToken = optionalString(input.pageToken, "pageToken");
      return this.reader.listEvents(input.calendarId, {
        ...(timeMin !== undefined && { timeMin }),
        ...(timeMax !== undefined && { timeMax }),
        ...(maxResults !== undefined && { maxResults }),
        ...(pageToken !== undefined && { pageToken }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    if (call.action === "getEvent") {
      assertKeys(input, ["calendarId", "eventId", "maxDescriptionChars", "maxAttendees"]);
      if (typeof input.calendarId !== "string") throw new CalendarAdapterError("calendarId must be text.", "invalid_input");
      if (typeof input.eventId !== "string") throw new CalendarAdapterError("eventId must be text.", "invalid_input");
      const maxDescriptionChars = optionalNumber(input.maxDescriptionChars, "maxDescriptionChars");
      const maxAttendees = optionalNumber(input.maxAttendees, "maxAttendees");
      return this.reader.getEvent(input.calendarId, input.eventId, {
        ...(maxDescriptionChars !== undefined && { maxDescriptionChars }),
        ...(maxAttendees !== undefined && { maxAttendees }),
        ...(call.signal !== undefined && { signal: call.signal }),
      });
    }
    throw new CalendarAdapterError("That is not a Calendar read-only action.", "unknown_action");
  }
}
