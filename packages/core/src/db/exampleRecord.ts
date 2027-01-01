import type { OneDbRecord } from "../types.js";
import { madeBy } from "./recordViews.js";

// No Node modules here: the desktop app imports this too.

/** A note in the settings table of Solum about its own question, not a setting of the user. */
export const EXAMPLE_SETTING = "examples.prompt";

/** The dashboard that comes with the examples of a new workspace. A fixed id marks it as Solum's own example. */
export const EXAMPLE_DASHBOARD_ID = "solum-example-this-week";
export const SAMPLE_DASHBOARD = {
  title: "This week",
  description: "Open work, progress and what is coming up.",
  prompt: "Show my open tasks, active projects and upcoming events.",
} as const;

/** SQL for a record that Solum put in as an example and that nobody has changed since. Uses the columns of `records`. */
export const EXAMPLE_SQL = "(provenance = 'tool_output' AND json_extract(properties, '$.demo') IS 1 AND json_extract(properties, '$.plugin') IS NULL AND created_at = updated_at)";

/** The same question without the column of provenance, for callers that only ask whether an example was made one's own. */
export const UNTOUCHED_EXAMPLE_SQL = "(json_extract(properties, '$.demo') IS 1 AND created_at = updated_at)";

/** Whether a record is one of the examples that nobody has changed yet. A changed one belongs to the person. */
export function isUntouchedExample(record: { properties?: Record<string, unknown>; createdAt?: string; updatedAt?: string }): boolean {
  return record.properties?.demo === true && (!record.createdAt || !record.updatedAt || record.createdAt === record.updatedAt);
}

/** Whether a record is one of Solum's examples that nobody has changed yet, as every view marks it. */
export function isExampleRecord(record: Pick<OneDbRecord, "id" | "provenance" | "properties"> & { createdAt?: string; updatedAt?: string }): boolean {
  return madeBy(record).source === "example" && (!record.createdAt || !record.updatedAt || record.createdAt === record.updatedAt);
}
