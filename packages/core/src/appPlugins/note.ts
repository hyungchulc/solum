import type { DatabaseSync } from "node:sqlite";
import { inEnglish, textOf, told, type SolumText } from "../texts.js";

// Without anything else of Solum, because a restore needs it before the database is open.

/** What the user has looked at is not what is there now. */
export class StaleAppPluginError extends Error {}

/** What a connector has read has words that the user excludes. */
export class PluginTextKept extends TypeError {}

export interface AppPluginNote { at: string; error: string; text?: SolumText }

/** Why a plugin is off or was stopped, as it is stored. */
export const toNote = (why: Error): AppPluginNote => {
  const text = textOf(why);
  return { at: new Date().toISOString(), error: text ? inEnglish(text) : why.message, ...(text && { text }) };
};

/** After a backup was restored, no plugin starts until the user has looked at it again. A backup can be somebody else's. */
export function switchOffRestoredPlugins(sqlite: DatabaseSync): void {
  if (!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'app_plugins'").get()) return;
  // The scheduler forgets their jobs. The next yes shows them again, and puts them back.
  sqlite.exec("DELETE FROM scheduler_jobs WHERE type = 'app_plugin'");
  const why = told(StaleAppPluginError, "A backup was restored, so this plugin is off. Look at it again before you switch it on.");
  sqlite.prepare("UPDATE app_plugins SET enabled = 0, digest = NULL, note = ?").run(JSON.stringify(toNote(why)));
}
