import type { PluginJob } from "./sdk.js";

// Without anything else of Solum, because the app shows the same times.

/** What a job of a plugin is called in the scheduler. Neither id can have a colon. */
export const pluginJobId = (plugin: string, job: string) => `app-plugin:${plugin}:${job}`;

/** As the scheduler writes it. */
export function jobSchedule({ every, at = "" }: Pick<PluginJob, "every" | "at">): string {
  const [hour, minute] = at.split(":").map(Number);
  return every === "hour" ? "0 * * * *" : `${minute} ${hour} * * *`;
}
