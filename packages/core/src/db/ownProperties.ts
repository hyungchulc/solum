import type { OneDbRecord } from "../types.js";
import { madeBy } from "./recordViews.js";

/**
 * What Solum keeps for itself among the properties of a record: the keys by which it finds the record again and knows where the
 * record came from. They are kept beside what people read, never in it. So they are not shown as properties, nor counted, filtered
 * or sorted by, and a save that does not come from Solum's own upkeep cannot change or remove them.
 *
 * A record of the person's own can carry a property of any name, also one that looks like these: only the keys that belong to the
 * source of that very record are Solum's own there (see `ownPropertiesOf`).
 */
export const OWN_PROPERTIES = [
  "agent", "answer", "app", "appName", "apple_notes_created", "apple_notes_folder", "apple_notes_id", "apple_notes_modified", "attachments_not_copied",
  "bundleId", "calendar", "calendarEvent", "calendarTask", "capturedAt", "demo", "device", "job", "kind", "link", "meetingAt", "meetingTodo",
  "memoryIndexed", "missingRecordingMs", "nativeMemoryIndexes", "plugin", "pluginFile", "pluginKey", "repriseFile", "repriseFrame", "repriseMovie",
  "repriseSeen", "repriseSourceHash", "secretsRemoved", "soundRemovedAt", "source", "sourceId", "starCleared", "taskAdmissionId", "taskExecutionTarget", "taskMissing", "timeZone", "url",
] as const;
export type OwnProperty = (typeof OWN_PROPERTIES)[number];

const OWN: ReadonlySet<string> = new Set(OWN_PROPERTIES);

/** Whether the name is one that Solum writes for itself on some record. */
export const isOwnPropertyName = (name: string): name is OwnProperty => OWN.has(name);

/**
 * Properties that hold a field of the person's own although Solum writes them: where an event is, and when it rings. A person can
 * have a property of that name too, so they are not Solum's own and stay as they are.
 */
export const PERSON_FIELD_PROPERTIES = ["alarms", "location"] as const;

/** A record, as far as Solum's own keys are concerned. */
export type OwnRecord = Pick<OneDbRecord, "id" | "type" | "provenance" | "properties">;

const CALENDAR: readonly OwnProperty[] = ["calendar", "calendarEvent", "calendarTask", "link", "timeZone", "answer"];
const MEETING: readonly OwnProperty[] = ["meetingTodo", "meetingAt"];
const PLUGIN: readonly OwnProperty[] = ["plugin", "pluginFile", "pluginKey"];
const CAPTURE: readonly OwnProperty[] = [
  "app", "appName", "bundleId", "capturedAt", "kind", "memoryIndexed", "missingRecordingMs", "nativeMemoryIndexes", "repriseFile", "repriseFrame",
  "repriseMovie", "repriseSeen", "repriseSourceHash", "secretsRemoved", "soundRemovedAt", "source", "sourceId", "starCleared", "url",
];
const IMPORTED: readonly OwnProperty[] = ["apple_notes_created", "apple_notes_folder", "apple_notes_id", "apple_notes_modified", "attachments_not_copied"];

/**
 * The keys that Solum keeps for itself on this record. A key that a person has put on a record of their own is none of them, also
 * when its name is one of Solum's.
 */
export function ownPropertiesOf(record: OwnRecord): readonly OwnProperty[] {
  const { properties, type, provenance } = record, keys = new Set<OwnProperty>();
  const add = (names: readonly OwnProperty[]) => names.forEach((name) => keys.add(name));
  const source = madeBy(record).source;
  if (source === "calendar") add(CALENDAR);
  // A meeting of Solum's: one recorded here or brought from Reprise. The word `meeting` on a note or a task of the person's own is theirs.
  const meeting = type === "event" && properties.kind === "meeting" && (provenance === "user_direct" || provenance === "ocr");
  if (provenance === "meet" || meeting) { add(MEETING); keys.add("kind"); }
  if (source === "plugin") add(PLUGIN);
  if (source === "agent") keys.add("agent");
  if (source === "device") keys.add("device");
  if (provenance === "tool_output" && properties.job !== undefined) keys.add("job");
  // What Home wrote on the Task it made out of a chat request: the run it belongs to, and which part of it did not come back.
  if (source === "chat") { keys.add("taskAdmissionId"); keys.add("taskMissing"); }
  if (type === "task") keys.add("taskExecutionTarget");
  if (source === "example") keys.add("demo");
  // What was read off the screen, or brought from Reprise: the program knows its captures by these.
  if (provenance === "ocr") add(CAPTURE);
  if (provenance === "file") add(IMPORTED);
  // What was said, brought from Reprise as a capture. The word `transcript` on a note or a task of the person's own is theirs.
  if (type === "capture" && provenance === "ocr" && properties.kind === "transcript") keys.add("kind");
  return [...keys];
}

/** Whether Solum keeps this property of this record for itself: it is not a property of the person, to show, filter or sort by. */
export function isOwnPropertyOf(record: OwnRecord, name: string): boolean {
  return OWN.has(name) && (ownPropertiesOf(record) as readonly string[]).includes(name);
}

/**
 * The properties as a save from outside Solum's own upkeep leaves them: every own key of the stored record keeps the value that
 * was stored, and comes back when the save left it out. So a form, a phone or an older app can neither change them nor remove them.
 */
export function keepOwnProperties(stored: OwnRecord, incoming: Record<string, unknown>): Record<string, unknown> {
  const own = ownPropertiesOf(stored);
  if (!own.length) return incoming;
  const next = { ...incoming };
  for (const key of own) {
    delete next[key];
    if (Object.hasOwn(stored.properties, key)) next[key] = stored.properties[key];
  }
  return next;
}

/** The properties as the person sees them: without Solum's own keys of this record. */
export function withoutOwnProperties(stored: OwnRecord, properties: Record<string, unknown>): Record<string, unknown> {
  const own = ownPropertiesOf(stored);
  if (!own.length) return properties;
  return Object.fromEntries(Object.entries(properties).filter(([name]) => !(own as readonly string[]).includes(name)));
}

/** Where a record came from, in the words a sentence about it needs. */
export type RecordOrigin =
  | { source: "calendar"; name?: string; link?: string }
  | { source: "meeting"; name?: string; at?: string; recordId?: string }
  | { source: "plugin"; name?: string }
  | { source: "agent"; name?: string }
  | { source: "device"; name?: string }
  | { source: "job"; name?: string }
  | { source: "task" }
  | { source: "screen"; name?: string }
  | { source: "import"; name?: string }
  | { source: "example" };

export type OriginRecord = Pick<OneDbRecord, "id" | "type" | "provenance" | "properties" | "partOf"> & { title?: string; startAt?: string };

/** The meeting that a task of a meeting was made in, when it is still there. */
function meetingOf(record: OriginRecord, records: readonly OneDbRecord[]): OneDbRecord | undefined {
  for (const id of record.partOf ?? []) {
    const other = records.find((one) => one.id === id);
    if (other?.type === "event" && other.properties.kind === "meeting") return other;
  }
  return undefined;
}

/**
 * Where a record came from, in words: its calendar, the meeting it was made in, the plugin or the agent that wrote it, the device
 * that sent it, the job that made it. Undefined for one that the person wrote here themselves, which has no other place to lead to.
 */
export function originOf(record: OriginRecord, records: readonly OneDbRecord[] = []): RecordOrigin | undefined {
  const { properties, provenance, type } = record, made = madeBy(record as OneDbRecord);
  if (provenance === "tool_output" && typeof properties.job === "string") {
    const name = properties.job.trim();
    return { source: "job", ...(name && { name }) };
  }
  if (type === "event" && properties.kind === "meeting") {
    const self = records.find((one) => one.id === record.id) ?? record as OneDbRecord, name = self.title?.trim();
    return { source: "meeting", recordId: record.id, ...(name && { name }), ...(self.startAt && { at: self.startAt }) };
  }
  if (provenance === "meet") {
    const meeting = meetingOf(record, records), name = meeting?.title.trim();
    return { source: "meeting", ...(meeting && { recordId: meeting.id }), ...(name && { name }), ...(meeting?.startAt && { at: meeting.startAt }) };
  }
  switch (made.source) {
    case "calendar": return {
      source: "calendar", ...(made.name && { name: made.name }),
      ...(typeof properties.link === "string" && /^https?:\/\//i.test(properties.link) && { link: properties.link }),
    };
    case "plugin": return { source: "plugin", ...(made.name && { name: made.name }) };
    case "agent": return { source: "agent", ...(made.name && { name: made.name }) };
    case "device": return { source: "device", ...(made.name && { name: made.name }) };
    case "screen": return { source: "screen", ...(made.name && { name: made.name }) };
    case "import": return { source: "import", ...(made.name && { name: made.name }) };
    case "example": return { source: "example" };
    case "chat": return { source: "task" };
    default: return undefined;
  }
}
