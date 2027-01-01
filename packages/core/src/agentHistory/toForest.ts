import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import type { OneDb } from "../db/oneDb.js";
import { AgentForestAdapter, ForestError, runForest, type ForestRunner } from "../memory/agentForest.js";
import { ForestAgent } from "../memory/forestAgent.js";
import { LANES } from "../memory/forestCopy.js";
import { gone, handToForest, takesNone } from "../memory/forestIntake.js";
import type { MemoryHub } from "../memory/memoryHub.js";
import { PermissionStore } from "../security/permissions.js";
import { getSettings } from "../settings/settings.js";
import { told } from "../texts.js";
import { plainWords, forestIntake, importAgentHistory, leftOut, type AgentHistoryForest } from "./bootstrap.js";
import { AgentHistoryError } from "./errors.js";
import { AgentHistoryStore } from "./store.js";

/**
 * Earlier conversations into a connected Agent Memory Forest (#622). Solum writes no page there. The messages go as they are into its
 * raw lane, by the command of the forest, and whoever keeps the forest files them like all others, by its own rules for what is newer.
 * There is no look at each page afterwards as in a memory of Solum, so the user can read every message before the yes.
 */

export interface HistoryForest {
  dir: string;
  /** Solum, by the name that it has there. */
  name: string;
  /** The folder in the forest that they go into, a file for each day. */
  folder: string;
}
/** With a run. `key` is of Solum as an agent there: one that was set up anew takes another yes. */
export interface HistoryForestRun extends HistoryForest {
  key: string;
  /** A step has begun and nobody knows how it ended, so some of its messages can be there. */
  unsure?: boolean;
}

/** For a command that works through lanes of years. */
const COMMAND_MS = 10 * 60_000;
export const forestCommand: ForestRunner = (args, signal) => runForest(args, signal, COMMAND_MS);

/** Where they would go, when the memory in use is such a forest. Says why when they cannot. */
export function connectedForest(db: OneDb, hub: MemoryHub): { request: AgentHistoryForest & { key: string }; run: HistoryForestRun } | undefined {
  if (!(hub.active instanceof AgentForestAdapter)) return undefined;
  const agent = new ForestAgent(db), info = agent.info(), dir = hub.rootDir;
  if (!existsSync(dir)) throw gone(dir);
  if (!info || resolve(info.dir) !== dir) throw told(AgentHistoryError, "This is an Agent Memory Forest, and Solum is not an agent of it yet. Set Solum up in it first, in Memory under Agent Memory Forest.");
  const { id, name, key, conversations } = agent.need();
  if (conversations === "none") throw takesNone();
  return { request: { dir, agent: id, key }, run: { dir, name, folder: `${LANES}/${id}`, key } };
}

/** Asks the forest whether it would take a message like these. It writes nothing for that. */
export async function forestWouldTake(db: OneDb, { dir, agent }: AgentHistoryForest, run: ForestRunner = forestCommand): Promise<void> {
  const lines = JSON.stringify({ at: new Date().toISOString(), session: "solum-asks", role: "owner", text: "Would this forest take a message?", id: "solum-asks" }) + "\n";
  const { note } = await handToForest(db.workspaceDir, run, { root: dir, agent, name: `${agent}-asks`, lines, dryRun: true });
  if (note) throw leftOut(note);
}

export interface HistoryForestKeeper {
  /** Who makes pages from what is in the lanes, with the model that it runs on. Missing when nobody does, or when another agent was only answered at setup. */
  name?: string;
  self: boolean;
  /** Set when somebody other than Solum keeps it, also when only the answer "Another agent" says so. */
  other?: true;
}
export function keeperOf(db: OneDb): HistoryForestKeeper {
  return new ForestAgent(db).keeperState() ?? { self: false };
}

/** A word that the user keeps out by now stays out, also when the yes was before that. */
function keepOut(db: OneDb, receipt: string, before = ""): string {
  const words = getSettings(db).privacy.excludeNotificationKeywords.map((word) => plainWords(word.trim())).filter(Boolean), now = JSON.stringify(words);
  if (words.length && now !== before) {
    const store = new AgentHistoryStore(db);
    store.leaveOut(receipt, (text) => words.some((word) => plainWords(text).includes(word)));
    // Without a message of the user, the forest would wait for one for ever.
    if (!store.said(receipt).length) store.leaveOut(receipt, () => true);
  }
  return now;
}

/**
 * Hands over what is left, a step at a time. `check` throws when it has to end, and `save` writes `forest` down.
 * A step that has begun comes to its end first, so that it is known what the forest has.
 */
export async function bringToForest(db: OneDb, receipt: string, forest: HistoryForestRun, { check, save, run = forestCommand }: { check: () => void; save: () => void; run?: ForestRunner }): Promise<void> {
  const unsure = (is = false) => { if (!!forest.unsure !== is) { forest.unsure = is; save(); } };
  const handOver = forestIntake(db, async (args, signal) => {
    // Of an earlier try some can be there already.
    const before = forest.unsure;
    unsure(true);
    try {
      const answer = await run(args, signal), { lock, files } = answer as { lock?: string; files?: { read_to_end?: boolean; note?: string }[] };
      if (lock === "busy" || files?.[0]?.read_to_end && files[0].note) unsure(before);
      return answer;
    } catch (error) {
      // A refusal comes before anything is written.
      if (error instanceof ForestError && error.code && error.code !== "unreadable") unsure(before);
      throw error;
    }
  }), store = new AgentHistoryStore(db);
  const feature = new PermissionStore(db);
  let words = "", went = false;
  try {
    while (store.get(receipt)?.state === "open") {
      check();
      words = keepOut(db, receipt, words);
      // Of the frozen batch, so the choice behind it is not needed again.
      const { handed } = await importAgentHistory(db, undefined, receipt, { batches: 1, handOver });
      unsure();
      if (!handed) continue;
      went = true;
      feature.noteFeature("used", { id: "forest", name: "Memory Forest" }, "solum");
    }
  } finally {
    // So that they are found. The next command that needs the index makes it, too.
    const root = went && new ForestAgent(db).info()?.real;
    if (root) await run(["index", "build", "--json", `--root=${root}`]).catch(() => {});
  }
  // What the forest has does not have to lie here as well.
  store.dropWords(receipt);
}
