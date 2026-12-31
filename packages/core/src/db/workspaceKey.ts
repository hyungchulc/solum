import { createHash, randomUUID } from "node:crypto";
import type { OneDb } from "./oneDb.js";

/** Another one after each restore. A restart alone changes nothing that an app shows, so it stays the same. */
export const GENERATION_KEY = "workspace.generation";

/** Stands for this workspace in this state of its history. What an app sends with it goes nowhere else. */
export function workspaceKey(db: OneDb): string {
  let generation = db.getSetting<string>(GENERATION_KEY);
  if (!generation) {
    // Two programs may open a new workspace at the same time. Both take what is there in the end.
    db.sqlite.prepare("INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)").run(GENERATION_KEY, JSON.stringify(randomUUID()), new Date().toISOString());
    generation = db.getSetting<string>(GENERATION_KEY)!;
  }
  return keyOf(db, generation);
}

/** With the generation that was read already, together with something else. A copy in another folder has another key. */
export const keyOf = ({ workspaceDir }: { workspaceDir: string }, generation: string) => createHash("sha256").update(JSON.stringify([workspaceDir, generation])).digest("hex").slice(0, 32);
