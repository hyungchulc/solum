// The desktop app imports this file too, so nothing here may need Node at run time.

/** What a report about a problem can hold beside the words of the user, in its order. The user picks from these. */
export const REPORT_PARTS = ["system", "setup", "counts", "settings", "jobs", "stops"] as const;
export type ReportPart = typeof REPORT_PARTS[number];
