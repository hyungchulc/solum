import type { OneDb } from "../db/oneDb.js";
import { GENERATION_KEY, keyOf, workspaceKey } from "../db/workspaceKey.js";
import { told } from "../texts.js";
import { ModelError } from "./providers.js";

export const HOME_LOCAL = "privacy.homeLocalOnly", HOME_WEB = "privacy.homeWebSearch", HOME_CHANGES = "chat.homePolicyChanges";

/** Each actual setting change invalidates any in-flight/queued permission, even off→on in one clock tick. */
export function installHomePolicy(db: OneDb): void {
  db.sqlite.exec(Object.entries({ insert: "NEW.key", delete: "OLD.key", update: "OLD.value <> NEW.value AND NEW.key" }).map(([write, key]) => `
    CREATE TRIGGER IF NOT EXISTS home_policy_${write} AFTER ${write} ON settings WHEN ${key} IN ('${HOME_LOCAL}', '${HOME_WEB}')
    BEGIN
      INSERT INTO settings (key, value, updated_at) VALUES ('${HOME_CHANGES}', '1', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT (key) DO UPDATE SET value = CAST(value AS INTEGER) + 1, updated_at = excluded.updated_at;
    END;`).join(""));
}
export interface HomePolicy { localOnly:boolean; web:boolean; version:string }
export function homePolicy(db:OneDb):HomePolicy {
  workspaceKey(db);
  const of = (key:string) => `(SELECT value FROM settings WHERE key = '${key}')`;
  const { local, web, changes, generation } = db.sqlite.prepare(`SELECT ${of(HOME_LOCAL)} AS local, ${of(HOME_WEB)} AS web, ${of(HOME_CHANGES)} AS changes, ${of(GENERATION_KEY)} AS generation`).get()!;
  // Malformed persisted restrictions fail closed. Unset values keep documented defaults.
  return { localOnly:local!==null && local!=="false", web:web===null || web==="true", version:`${changes??0} ${keyOf(db,JSON.parse(generation as string) as string)}` };
}
export function requireHomePolicy(db:OneDb, expected:HomePolicy):void {
  const current = homePolicy(db);
  if (current.version!==expected.version || current.localOnly!==expected.localOnly || current.web!==expected.web)
    throw told(ModelError,"Home chat privacy settings changed. Nothing more was sent. Check Settings and try again.",undefined,"stopped");
}
