import type { WidgetSpec } from "../types.js";
import { checkedWidget } from "./description.js";

/** Widgets to start from. Each is an ordinary description, and can be changed like any other. */
export const READY_WIDGETS = ["due_this_week", "done_lately", "countdown", "tagged_notes"] as const;
export type ReadyWidget = typeof READY_WIDGETS[number];

/** `title` is in the language of the user. A countdown needs a date and the notes need a tag, and without them this throws. */
export function readyWidget(which: ReadyWidget, { title, to, tag }: { title: string; to?: string; tag?: string }): WidgetSpec {
  const make = (size: WidgetSpec["size"], ...parts: object[]) => checkedWidget({ version: 1, title, size, parts });
  switch (which) {
    case "due_this_week": return make("medium", { kind: "check_list", query: { types: ["task"], when: { by: "due", in: "this_week" }, limit: 8 } });
    case "done_lately": return make("medium", { kind: "chart", style: "bar", tone: "success", query: { types: ["task"], statuses: ["done"], when: { by: "done", in: "last_days", days: 7 }, limit: 8 } },
      { kind: "record_list", query: { types: ["task"], statuses: ["done"], when: { by: "done", in: "last_days", days: 7 }, limit: 5 } });
    case "countdown": return make("small", { kind: "countdown", to });
    case "tagged_notes": return make("medium", { kind: "record_list", query: { types: ["note"], tags: [tag], sort: "changed", limit: 5 } });
  }
}
