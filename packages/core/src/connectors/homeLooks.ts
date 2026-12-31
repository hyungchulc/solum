import type { OneDb } from "../db/oneDb.js";

/**
 * Where Home may look beyond the workspace (#489, #490, #491, #521, #194): one yes of the user for each connected source, all off from the
 * start. To connect one is not that yes, because then only the user looks there, and here what is found can go to the model that answers.
 * It is a yes for this computer and this connection: no export, sync or restore takes it along, and it ends when the source is disconnected.
 * A connector of an app plugin is one of these sources. Its yes ends with the plugin, and when new files of it want more than before.
 */
export const HOME_LOOKS_KEY = "homeLooks.allowed";
export const GOOGLE_HOME_SERVICES = ["gmail", "calendar", "drive"] as const;
export type GoogleHomeService = typeof GOOGLE_HOME_SERVICES[number];
export const APPLE_HOME_LOOKS = ["apple-mail", "apple-notes", "apple-contacts"] as const;
export type AppleHomeLook = typeof APPLE_HOME_LOOKS[number];
export type HomeLook = AppleHomeLook | `google/${string}/${GoogleHomeService}` | `plugin/${string}/${string}`;

type Settings = Pick<OneDb, "getSetting" | "setSetting">;
const ID = /^(?:apple-(?:mail|notes|contacts)|google\/(?:legacy|acct_[a-f0-9]{32})\/(?:gmail|calendar|drive)|plugin(?:\/[a-z0-9][a-z0-9-]{0,39}){2})$/;
export const isHomeLook = (value: unknown): value is HomeLook => typeof value === "string" && ID.test(value);
export const googleHomeLook = (accountId: string, service: GoogleHomeService): HomeLook => `google/${accountId}/${service}`;

export const pluginHomeLook = (plugin: string, connector: string): HomeLook => `plugin/${plugin}/${connector}`;

/** Read each time it matters, so that a yes which was taken back counts at once. Anything that is not a list of these allows nothing. */
export function homeLooks(db: Settings): ReadonlySet<HomeLook> {
  let stored: unknown;
  try { stored = db.getSetting<unknown>(HOME_LOOKS_KEY); } catch { /* Not readable is not a yes. */ }
  return new Set(Array.isArray(stored) ? stored.filter(isHomeLook) : []);
}
export function setHomeLook(db: Settings, look: HomeLook, on: boolean): void {
  if (!isHomeLook(look)) throw new TypeError("There is no such source for Home.");
  const looks = new Set(homeLooks(db));
  if (looks.has(look) === on) return;
  if (on) looks.add(look);
  else looks.delete(look);
  db.setSetting(HOME_LOOKS_KEY, [...looks].sort());
}
/** With the connection, its yes ends too: who connects the source again decides again. */
export function forgetHomeLooks(db: Settings, prefix: string): void {
  for (const look of homeLooks(db)) if (look === prefix || look.startsWith(`${prefix}/`)) setHomeLook(db, look, false);
}
