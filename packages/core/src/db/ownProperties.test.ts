import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OneDbRecord } from "../types.js";
import { noteText } from "../transfer/exportNotes.js";
import { OneDb, type CreateRecordInput } from "./oneDb.js";
import { isOwnPropertyName, isOwnPropertyOf, keepOwnProperties, originOf, ownPropertiesOf, PERSON_FIELD_PROPERTIES, OWN_PROPERTIES, withoutOwnProperties } from "./ownProperties.js";

const ROOT = join(import.meta.dirname, "../../../..");

/**
 * Files whose `properties:` is not a record's properties: the JSON schemas of the tools of the MCP server and the inbox, and the
 * shape that a Google Sheets answer has.
 */
const NOT_RECORD_PROPERTIES = new Set([
  "packages/daemon/src/mcp.ts",
  "packages/daemon/src/inboxServer.ts",
  "packages/core/src/connectors/sheets.ts",
]);

/** The words that are members of arrays and objects rather than properties of a record. */
const NOT_PROPERTIES = new Set(["filter", "map", "length", "some", "every", "push", "set", "delete", "infer", "flatMap", "find", "slice", "includes", "concat", "join", "sort", "reduce", "forEach", "get", "has", "keys", "values", "entries", "toString", "constructor"]);

function sourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name), stat = statSync(path);
    if (stat.isDirectory()) {
      if (name !== "node_modules" && name !== "locales") files.push(...sourceFiles(path));
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\./.test(name) && !/testProgram|testServer/.test(name)) files.push(path);
  }
  return files;
}

/** Every key that Solum reads or writes in the properties of a record, with a file where it does it. */
function propertyKeysInSource(): Map<string, string> {
  const keys = new Map<string, string>();
  const note = (key: string, file: string) => { if (!NOT_PROPERTIES.has(key) && !keys.has(key)) keys.set(key, relative(ROOT, file).replaceAll("\\", "/")); };
  for (const root of ["packages/core/src", "packages/daemon/src", "apps/desktop/src"]) {
    for (const file of sourceFiles(join(ROOT, root))) {
      if (NOT_RECORD_PROPERTIES.has(relative(ROOT, file).replaceAll("\\", "/"))) continue;
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/properties\??\.([A-Za-z_][A-Za-z0-9_]*)/g)) note(match[1]!, file);
      for (const match of source.matchAll(/properties\s*,\s*['"]\$\.([A-Za-z_][A-Za-z0-9_]*)/g)) note(match[1]!, file);
      for (const match of source.matchAll(/properties\s*:\s*\{([^{}]*)\}/gs)) {
        for (const key of match[1]!.matchAll(/(?:^|[,{]\s*)(?:\.\.\.[^,}]*,\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*:/g)) note(key[1]!, file);
      }
    }
  }
  return keys;
}

describe("Solum's own keys", () => {
  it("names every key that Solum reads or writes in a record's properties, and fails when a new one is not in the list", () => {
    const allowed = new Set<string>([...OWN_PROPERTIES, ...PERSON_FIELD_PROPERTIES]);
    const found = propertyKeysInSource();
    // A new own key is written or read somewhere in Solum's own code, so it stands here until it is in OWN_PROPERTIES.
    expect([...found].filter(([key]) => !allowed.has(key)).map(([key, file]) => `${key} (${file})`)).toEqual([]);
    expect(new Set(OWN_PROPERTIES).size).toBe(OWN_PROPERTIES.length);
    for (const field of PERSON_FIELD_PROPERTIES) expect(isOwnPropertyName(field)).toBe(false);
  });

  it("gives each source its own keys, and none to a record that the person made", () => {
    const own = (record: Partial<OneDbRecord> & { properties: Record<string, unknown> }): string[] => {
      const found = ownPropertiesOf({ id: "r", type: "task", provenance: "user_direct", ...record } as OneDbRecord).slice().sort();
      return found;
    };
    expect(own({ type: "note", properties: { agent: "mine", calendarEvent: "x", device: "y", meetingTodo: "z", pluginKey: "k", job: "j" } })).toEqual([]);
    expect(own({ provenance: "web", type: "event", properties: { calendar: "Work", calendarEvent: "uid 2030-01-10", location: "Room 1", alarms: "15" } }))
      .toEqual(["answer", "calendar", "calendarEvent", "calendarTask", "link", "timeZone"]);
    expect(own({ provenance: "web", properties: { calendar: "Errands", calendarTask: "uid" } })).toEqual(["answer", "calendar", "calendarEvent", "calendarTask", "link", "taskExecutionTarget", "timeZone"]);
    expect(own({ provenance: "meet", properties: { meetingTodo: "abc", meetingAt: "12:40" } })).toEqual(["kind", "meetingAt", "meetingTodo", "taskExecutionTarget"]);
    expect(own({ provenance: "user_direct" as const, type: "event", properties: { kind: "meeting" } })).toEqual(["kind", "meetingAt", "meetingTodo"]);
    // A meeting that Reprise brought is Solum's too, and what was said that it brought is a capture of Solum's.
    expect(own({ provenance: "ocr", type: "event", properties: { kind: "meeting", source: "reprise" } })).toContain("meetingTodo");
    expect(own({ provenance: "ocr", type: "capture", properties: { kind: "transcript", source: "reprise" } })).toContain("kind");
    // The words `meeting` and `transcript` on a note or a task of the person's own are the person's own properties.
    expect(own({ type: "note", properties: { kind: "meeting", meetingAt: "Room 1", meetingTodo: "mine" } })).toEqual([]);
    expect(own({ type: "task", properties: { kind: "meeting", meetingAt: "Room 1" } })).toEqual(["taskExecutionTarget"]);
    expect(own({ type: "note", properties: { kind: "transcript" } })).toEqual([]);
    expect(own({ type: "task", properties: { kind: "transcript" } })).toEqual(["taskExecutionTarget"]);
    expect(own({ provenance: "tool_output", type: "note", properties: { plugin: "weather", pluginKey: "a", pluginFile: "b" } })).toEqual(["plugin", "pluginFile", "pluginKey"]);
    expect(own({ provenance: "agent_service", type: "artifact", properties: { agent: "Claude Code" } })).toEqual(["agent"]);
    expect(own({ id: "device-1", type: "note", properties: { device: "iPhone" } })).toEqual(["device"]);
    expect(own({ provenance: "tool_output", type: "note", properties: { job: "Monday report" } })).toEqual(["job"]);
    expect(own({ properties: { taskAdmissionId: "run" } })).toEqual(["taskAdmissionId", "taskExecutionTarget", "taskMissing"]);
    expect(own({ provenance: "tool_output", type: "note", properties: { demo: true } })).toEqual(["demo"]);
    expect(own({ type: "capture", provenance: "ocr", properties: { source: "solum-native-screen", appName: "Notes", bundleId: "com.apple.Notes", capturedAt: "2030-01-01T00:00:00Z", url: "https://example.com", secretsRemoved: 2 } }))
      .toContain("appName");
    expect(own({ type: "note", provenance: "file", properties: { apple_notes_id: "x", apple_notes_folder: "Notes", Status: "Someday" } })).toEqual(["apple_notes_created", "apple_notes_folder", "apple_notes_id", "apple_notes_modified", "attachments_not_copied"]);
  });

  it("leaves a property of the person's own alone, also when its name is one of Solum's", () => {
    const mine: OneDbRecord = { id: "mine", type: "note", title: "Mine", body: "", status: "inbox", priority: "medium", tags: [], provenance: "user_direct", attachments: [], createdAt: "2030-01-01T00:00:00Z", updatedAt: "2030-01-01T00:00:00Z", properties: { agent: "camera", pluginKey: "k", calendarEvent: "x", device: "my phone" } };
    for (const name of Object.keys(mine.properties)) expect(isOwnPropertyOf(mine, name), name).toBe(false);
    // On a calendar's event the keys of the calendar are Solum's, and a property of another name stays the person's.
    const event: OneDbRecord = { ...mine, id: "e", type: "event", provenance: "web", properties: { calendar: "Work", calendarEvent: "uid 2030-01-10", device: "at home" } };
    expect(isOwnPropertyOf(event, "calendarEvent")).toBe(true);
    expect(isOwnPropertyOf(event, "device")).toBe(false);
    // A note of the person's own that happens to say `kind: meeting` keeps its word, and the property `meetingAt` that looks like Solum's.
    const note: OneDbRecord = { ...mine, properties: { kind: "meeting", meetingAt: "Room 1", meetingTodo: "mine" } };
    for (const name of Object.keys(note.properties)) expect(isOwnPropertyOf(note, name), name).toBe(false);
  });

  it("says where a record came from, in words", () => {
    const base = { type: "task" as const, title: "t", body: "", status: "todo" as const, priority: "medium" as const, tags: [], attachments: [], createdAt: "", updatedAt: "" };
    const meeting: OneDbRecord = { ...base, id: "m", type: "event", title: "Planning", startAt: "2030-01-07T12:40:00", provenance: "user_direct", properties: { kind: "meeting" } };
    const origin = (record: Partial<OneDbRecord>, records: OneDbRecord[] = []): unknown => originOf({ ...base, id: "r", provenance: "user_direct", properties: {}, ...record } as OneDbRecord, records);
    expect(origin({ provenance: "web", type: "event", properties: { calendar: "Work", calendarEvent: "uid 2030-01-10" } })).toEqual({ source: "calendar", name: "Work" });
    expect(origin({ provenance: "meet", partOf: ["m"], properties: { meetingTodo: "k" } }, [meeting])).toEqual({ source: "meeting", recordId: "m", name: "Planning", at: "2030-01-07T12:40:00" });
    expect(origin({ provenance: "meet", properties: { meetingTodo: "k" } })).toEqual({ source: "meeting" });
    expect(origin(meeting)).toEqual({ source: "meeting", recordId: "m", name: "Planning", at: "2030-01-07T12:40:00" });
    expect(origin({ provenance: "tool_output", properties: { job: "Monday report" } })).toEqual({ source: "job", name: "Monday report" });
    expect(origin({ provenance: "agent_service", properties: { agent: "Claude Code" } })).toEqual({ source: "agent", name: "Claude Code" });
    expect(origin({ provenance: "tool_output", properties: { plugin: "weather" } })).toEqual({ source: "plugin", name: "weather" });
    expect(origin({ id: "device-1", properties: { device: "iPhone" } })).toEqual({ source: "device", name: "iPhone" });
    expect(origin({ properties: { taskAdmissionId: "run" } })).toEqual({ source: "task" });
    expect(origin({ provenance: "tool_output", properties: { demo: true } })).toEqual({ source: "example" });
    expect(origin({})).toBeUndefined();
    expect(origin({ properties: { agent: "mine" } })).toBeUndefined();
  });
});

describe("a save keeps Solum's own keys", () => {
  let dir: string, db: OneDb;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-own-")); db = new OneDb({ workspaceDir: dir }); });
  afterEach(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  const make = (input: Partial<CreateRecordInput> & { title: string }): OneDbRecord => db.createRecord({ type: "task", provenance: "user_direct", ...input });

  it("does not let a save leave out, change or add an own key, and lets the upkeep of Solum change it", () => {
    const task = make({ title: "From the meeting", provenance: "meet", properties: { meetingTodo: "todo-1", meetingAt: "12:40", who: "Mina" } });
    // As a form that does not know the key writes it: without the keys of Solum.
    db.updateRecord(task.id, { title: "Edited", properties: { who: "Mina" } }, "desktop_ui");
    expect(db.getRecord(task.id)!.properties).toEqual({ who: "Mina", meetingTodo: "todo-1", meetingAt: "12:40" });
    // As one that tries to change them, or to add one that the task itself is known by.
    db.updateRecord(task.id, { properties: { meetingTodo: "other", meetingAt: "13:00", taskExecutionTarget: "made up" } }, "desktop_ui");
    expect(db.getRecord(task.id)!.properties).toEqual({ meetingTodo: "todo-1", meetingAt: "12:40" });
    // Solum's own upkeep can change what it keeps.
    db.updateOwnRecord(task.id, { properties: { ...db.getRecord(task.id)!.properties, meetingTodo: "todo-2" } });
    expect(db.getRecord(task.id)!.properties.meetingTodo).toBe("todo-2");
  });

  it("keeps them when a form is open while they change, and compares only what the person has seen", () => {
    const event = make({ title: "Standup", type: "event", provenance: "web", startAt: "2030-01-07T09:00:00.000Z", properties: { calendar: "Work", calendarEvent: "uid 2030-01-07", location: "Room 1" } });
    const seen = { title: "Standup", properties: { calendar: "Work", calendarEvent: "uid 2030-01-07", location: "Room 1" } };
    // The calendar moved the event meanwhile: what Solum keeps for itself is not what the person has seen.
    db.updateOwnRecord(event.id, { properties: { calendar: "Work", calendarEvent: "uid 2030-01-07", location: "Room 1", timeZone: "Europe/Stockholm" } });
    const saved = db.updateRecordIf(event.id, seen, { title: "Standup 2", properties: { location: "Room 2" } }, "desktop_ui");
    expect(saved!.title).toBe("Standup 2");
    expect(saved!.properties).toEqual({ location: "Room 2", calendar: "Work", calendarEvent: "uid 2030-01-07", timeZone: "Europe/Stockholm" });
    // A change of the person's own property that the person has not seen is still refused.
    expect(() => db.updateRecordIf(event.id, { properties: { location: "Room 3" } }, { properties: { location: "Room 4" } }, "desktop_ui")).toThrow(/was changed elsewhere/);
  });

  it("keeps what is missing on a task that Home made out of reach of a save", () => {
    const home = make({ title: "Compare reports", properties: { taskAdmissionId: "run-1", taskMissing: "Part b (fake/b): failed", who: "Mina" } });
    expect(isOwnPropertyOf(home, "taskMissing")).toBe(true);
    db.updateRecord(home.id, { properties: { who: "Mina", taskMissing: "nothing is missing" } }, "desktop_ui");
    expect(db.getRecord(home.id)!.properties).toEqual({ who: "Mina", taskAdmissionId: "run-1", taskMissing: "Part b (fake/b): failed" });
    db.updateRecord(home.id, { properties: { who: "Mina" } }, "desktop_ui");
    expect(db.getRecord(home.id)!.properties.taskMissing).toBe("Part b (fake/b): failed");
    // On a task of the person's own the name is theirs, as any other property is.
    const mine = make({ title: "Mine", properties: { taskMissing: "my note" } });
    expect(isOwnPropertyOf(mine, "taskMissing")).toBe(false);
    db.updateRecord(mine.id, { properties: { taskMissing: "changed" } }, "desktop_ui");
    expect(db.getRecord(mine.id)!.properties).toEqual({ taskMissing: "changed" });
  });

  it("keeps the key that a plugin finds its record by, so it makes no second record", () => {
    const note = make({ title: "Weather", type: "note", provenance: "tool_output", properties: { plugin: "weather", pluginKey: "city:seoul" } });
    db.updateRecord(note.id, { title: "Weather today", properties: {} }, "desktop_ui");
    expect(db.getRecord(note.id)!.properties).toEqual({ plugin: "weather", pluginKey: "city:seoul" });
    expect(isOwnPropertyOf(db.getRecord(note.id)!, "pluginKey")).toBe(true);
    // The person's own property of that name can still be changed and removed.
    expect(keepOwnProperties(note, { city: "Stockholm" })).toEqual({ city: "Stockholm", plugin: "weather", pluginKey: "city:seoul" });
    expect(withoutOwnProperties(note, note.properties)).toEqual({});
  });

  it("keeps a property of the person's own that has a name like one of Solum's", () => {
    const mine = make({ title: "Mine", type: "note", properties: { agent: "camera", pluginKey: "mine" } });
    db.updateRecord(mine.id, { properties: { agent: "lens", pluginKey: "still mine" } }, "desktop_ui");
    expect(db.getRecord(mine.id)!.properties).toEqual({ agent: "lens", pluginKey: "still mine" });
    db.updateRecord(mine.id, { properties: {} }, "desktop_ui");
    expect(db.getRecord(mine.id)!.properties).toEqual({});
  });

  it("keeps them in what is stored, and in what an export holds", () => {
    const event = make({ title: "Standup", type: "event", provenance: "web", startAt: "2030-01-07T09:00:00.000Z", properties: { calendar: "Work", calendarEvent: "uid 2030-01-07", location: "Room 1" } });
    db.updateRecord(event.id, { title: "Standup 2", properties: { location: "Room 2" } }, "desktop_ui");
    const stored = db.getRecord(event.id)!;
    expect(stored.properties).toEqual({ location: "Room 2", calendar: "Work", calendarEvent: "uid 2030-01-07" });
    expect(noteText(stored, new Map([[stored.id, "standup"]]), [])).toContain("calendarEvent");
  });

  it("keeps what the person has on a note of their own that says kind meeting, and the key at the meeting", () => {
    const note = make({ title: "My talk", type: "note", properties: { kind: "meeting", meetingAt: "Room 1", who: "Mina" } });
    db.updateRecord(note.id, { properties: { kind: "notes", who: "Mina" } }, "desktop_ui");
    expect(db.getRecord(note.id)!.properties).toEqual({ kind: "notes", who: "Mina" });
    // The meeting that Solum made keeps them as before.
    const meeting = make({ title: "Planning", type: "event", provenance: "user_direct", properties: { kind: "meeting" } });
    db.updateRecord(meeting.id, { properties: { who: "Mina" } }, "desktop_ui");
    expect(db.getRecord(meeting.id)!.properties).toEqual({ who: "Mina", kind: "meeting" });
  });

  it("keeps what the person has on a task that repeats, and what Solum keeps for itself", () => {
    const first = make({ title: "Rent", dueAt: "2030-01-05", repeat: { rule: "FREQ=MONTHLY", at: "2030-01-05" }, properties: { url: "https://example.com", link: "https://example.com/pay", source: "letter", app: "bank", kind: "bill", agent: "me", calendar: "home", Amount: 900 } });
    db.updateRecord(first.id, { status: "done" }, "desktop_ui");
    const next = db.listRecords().find((record) => record.id !== first.id && record.repeat?.series === first.id)!;
    expect(next.properties).toEqual({ url: "https://example.com", link: "https://example.com/pay", source: "letter", app: "bank", kind: "bill", agent: "me", calendar: "home", Amount: 900 });
  });

  it("leaves what Solum keeps in a record that repeats only in that one time", () => {
    const first = make({ title: "Bins", dueAt: "2030-01-05", repeat: { rule: "FREQ=WEEKLY", at: "2030-01-05" }, provenance: "web", properties: { calendar: "Errands", calendarTask: "uid 1", link: "https://example.com/1", alarms: "15", Amount: 900 } });
    db.updateRecord(first.id, { status: "done" }, "desktop_ui");
    const next = db.listRecords().find((record) => record.id !== first.id && record.repeat?.series === first.id)!;
    expect(next.properties).toEqual({ alarms: "15", Amount: 900 });
  });
});
