import type { OneDb } from "../db/oneDb.js";

/**
 * A one-time permission to ask a model whose terms say that what is sent to it may learn from it, given with "Use once".
 * It is kept in memory only, is used up by the one request that goes to that model, and is gone when Solum ends. Nothing of it
 * is written to the settings or the workspace, so the next time the model would be used without a yes, Solum asks again.
 */
const grants = new WeakMap<OneDb, Set<string>>();

/** Lets the next request to this model through once, without a yes to its terms. */
export function allowLearnOnce(db: OneDb, modelId: string): void {
  const set = grants.get(db) ?? new Set<string>();
  grants.set(db, set);
  set.add(modelId);
}

/** Whether such a one-time permission is waiting. Asking does not use it up. */
export function hasLearnOnce(db: OneDb, modelId: string): boolean {
  return grants.get(db)?.has(modelId) === true;
}

/** Whether any model has one that waits. Then nothing but the message of the user may go out before it. */
export const hasLearnOnceLeft = (db: OneDb): boolean => !!grants.get(db)?.size;

/** Uses it up when it is there. Only a call that is about to send to the model takes it. */
export function takeLearnOnce(db: OneDb, modelId: string): boolean {
  return grants.get(db)?.delete(modelId) === true;
}
