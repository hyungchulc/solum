import { describe, expect, it } from "vitest";
import { DEFAULT_VIEW, parseView } from "../db/recordViews.js";
import { viewOf, type ViewColumn, type ViewTable } from "./notionViews.js";

const column = (name: string, type: string, options: string[] = []): ViewColumn => ({ id: name.toLowerCase() + ";", name, type, options });
const table = (...columns: ViewColumn[]): ViewTable => ({ id: "1".repeat(32), name: "Work", rows: 1, columns: [column("Name", "title"), ...columns] });
const see = (data: object, of: ViewTable) => {
  const { view, lost, ...more } = viewOf("a", { type: "table", name: "V", ...data }, of), { tags: _, ...rest } = parseView(view);
  const changed = Object.fromEntries(Object.entries(rest).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(DEFAULT_VIEW[key as keyof typeof DEFAULT_VIEW])));
  return { ...changed, ...(lost.length && { lost: lost.map(({ what, name }) => `${what} ${name}`) }), more };
};
const filtered = (filter: object, of: ViewTable) => {
  const { more: _, mode, ...seen }: Record<string, unknown> = see({ filter }, of);
  expect(mode).toBe("Table");
  return seen;
};
const WORK = table(column("Status", "status", ["Done", "Waiting"]), column("Priority", "select", ["P1", "P2"]), column("Tags", "multi_select"), column("Due", "date"), column("Date", "date"), column("Labels", "multi_select"), column("Cost", "number"), column("Site", "url"));

describe("a filter of Notion in One DB", () => {
  it.each([
    [{ property: "Status", status: { equals: "Done" } }, { status: "done" }],
    // Solum has no name for it, so it stays a property of the record.
    [{ property: "status%3B", status: { equals: "Waiting" } }, { properties: [{ name: "Status", value: "Waiting" }] }],
    [{ property: "Priority", select: { equals: "P1" } }, { properties: [{ name: "Priority", value: "P1" }] }],
    [{ property: "Due", date: { is_empty: true } }, { due: "none" }], [{ property: "Due", date: { next_week: {} } }, { due: "week" }],
    [{ property: "Cost", number: { equals: 3 } }, { properties: [{ name: "Cost", value: "3" }] }], [{ property: "Site", url: { is_not_empty: true } }, { properties: [{ name: "Site", value: "" }] }],
    [{ or: [{ property: "Cost", number: { equals: 3 } }] }, { properties: [{ name: "Cost", value: "3" }] }],
    // What would show other records is left out and named.
    [{ property: "Date", date: { is_empty: true } }, { lost: ["filter Date"] }], [{ property: "Due", date: { this_week: {} } }, { lost: ["filter Due"] }], [{ property: "Labels", multi_select: { contains: "a" } }, { lost: ["filter Labels"] }],
    [{ property: "Cost", number: { greater_than: 3 } }, { lost: ["filter Cost"] }], [{ property: "Status", status: { is_not_empty: true } }, { lost: ["filter Status"] }], [{ property: "gone", select: { equals: "x" } }, { lost: ["filter gone"] }],
    [{ timestamp: "created_time", created_time: { past_week: {} } }, { lost: ["filter created_time"] }], [{ property: "Status" }, { lost: ["filter Status"] }], [{}, {}],
    [{ and: [{ property: "Status", status: { equals: "Done" } }, { or: [{ property: "Status", status: { equals: "Waiting" } }, { and: [{ property: "Cost", number: { equals: 1 } }] }] }] }, { status: "done", lost: ["filter Status / Cost"] }],
    // Both at once is nothing, and One DB can ask only one.
    [{ and: [{ property: "Cost", number: { equals: 1 } }, { property: "Cost", number: { equals: 2 } }] }, { properties: [{ name: "Cost", value: "1" }], lost: ["filter Cost"] }],
  ])("%j", (filter, seen) => {
    expect(filtered(filter, WORK)).toEqual(seen);
  });

  it("asks for a tag, and not for a field that two columns can have", () => {
    expect(viewOf("a", { type: "table", filter: { property: "Tags", multi_select: { contains: "two words" } } }, WORK).view!.tags).toEqual(["Work", "two words"]);
    expect(filtered({ property: "Status", status: { equals: "Done" } }, table(column("Status", "status"), column("상태", "select")))).toEqual({ lost: ["filter Status"] });
  });
});

it("shows another way what One DB cannot show in the same", () => {
  expect(see({ type: "board", configuration: { group_by: { property_id: "Priority" }, sub_group_by: { property_id: "Status" } }, sorts: [{ property: "Cost", direction: "descending" }] }, WORK)).toMatchObject({ sort: { field: "property:Cost", direction: -1 }, lost: ["group Priority", "group Status"] });
  expect(see({ type: "calendar", configuration: { date_property_id: "date%3B" } }, WORK)).toMatchObject({ lost: ["date Date"] });
  expect(see({ type: "timeline", configuration: { date_property_id: "due;" } }, WORK)).toMatchObject({ mode: "Calendar", more: { kind: "timeline", name: "Work · V" } });
  expect(see({ type: "gallery", name: "x".repeat(300) }, { ...WORK, name: "y".repeat(300) }).more.name).toHaveLength(80);
  for (const type of ["chart", "toString", "", undefined]) expect(viewOf("a", { type }, WORK).view).toBeUndefined();
  // Whatever comes, nothing breaks.
  expect(() => parseView(viewOf("a", { type: "board", filter: { and: "x" }, sorts: {}, quick_filters: [], configuration: [], name: 3 }, WORK).view)).not.toThrow();
});
