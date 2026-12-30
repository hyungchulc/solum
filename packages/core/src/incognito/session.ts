import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { told } from "../texts.js";

/**
 * Whether Solum is incognito. It is a row in One DB, so that solumd, the stdio program and every window agree, that a write can look at
 * it in its own transaction, and that a session is still on after a crash or a restart. It is no setting: a change of settings, a reset
 * of them and an agent cannot reach it.
 */
export const INCOGNITO_KEY = "incognito.session";

export interface IncognitoSession {
  id: string;
  since: string;
  /** Answers may use what is in memory and in One DB already. */
  reads: boolean;
}

/** Something that Solum does not do or keep while it is incognito. */
export class IncognitoError extends Error {}

/** Asked again right before each write. A row that cannot be read counts as on. */
export const isIncognito = ({ sqlite }: Pick<OneDb, "sqlite">): boolean => !!sqlite.prepare("SELECT 1 FROM settings WHERE key = ?").get(INCOGNITO_KEY);

export function incognitoSession(db: OneDb): IncognitoSession | null {
  if (!isIncognito(db)) return null;
  const { id, since, reads } = (db.getSetting<Partial<IncognitoSession>>(INCOGNITO_KEY) ?? {});
  return { id: id ?? "", since: since ?? new Date(0).toISOString(), reads: reads === true };
}

/** The same session goes on when it is on already, with the new choice. */
export function beginIncognito(db: OneDb, reads: boolean, now = new Date()): IncognitoSession {
  return db.transaction(() => {
    const session = { id: randomUUID(), since: now.toISOString(), ...incognitoSession(db), reads };
    db.setSetting(INCOGNITO_KEY, session);
    return session;
  });
}

export function endIncognito({ sqlite }: OneDb): void {
  sqlite.prepare("DELETE FROM settings WHERE key = ?").run(INCOGNITO_KEY);
}

/** For what Solum would take in or keep by itself. */
export function assertNotIncognito(db: OneDb): void {
  if (isIncognito(db)) throw told(IncognitoError, "Solum is incognito, so this waits until you leave that. Nothing was saved.");
}
