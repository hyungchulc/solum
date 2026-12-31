import { chmodSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { textOf, told } from "../texts.js";
import { ForestError, type ForestRunner } from "./agentForest.js";

/** What the forest says of the one file that it was given. */
export interface IntakeReport {
  /** Messages that it did not have yet. */
  turns: number;
  /** Whether it has read all of it. Never so in a dry run. */
  whole: boolean;
  /** In the words of the forest, why it left the file out. Empty when it did not. */
  note: string;
}

type Answer = { lock?: string; files?: { read_to_end?: boolean; turns?: number; note?: string }[] };

/** The folder of the workspace for words on their way into a forest. */
export const HANDOVERS = "forest";
/** Another program can be bringing in something at the same time. That takes moments, so it is waited for before anybody hears of it. */
const WAITS = [300, 700, 1500, 3000];

const UNKNOWN = new Set(["unreadable", "invalid_arguments", "intake_arguments", "intake_adapter_unknown"]);
const UNWRITABLE = new Set(["filesystem_error", "access_denied", "root_not_owned", "settings_unwritable", "index_read_only", "log_read_only"]);

/** The refusals that the user can do something about, in plain words. Any other one stays in those of the forest. */
function plainly(error: unknown, folder: string): unknown {
  if (!(error instanceof ForestError) || textOf(error) || !error.code) return error;
  if (error.code === "recording_off") return takesNone();
  if (error.code.endsWith("_busy")) return busy();
  if (error.code === "root_not_found") return gone(folder);
  if (UNKNOWN.has(error.code)) return otherVersion();
  if (UNWRITABLE.has(error.code)) return told(ForestError, "The forest cannot write into its folder. It can be read-only, or its drive can be full: {folder}", { folder });
  return error;
}

export const takesNone = () => told(ForestError, "This forest takes no conversations from Solum, because you answered so when you set Solum up there. Change that answer first, in Memory under Agent Memory Forest.");
const busy = () => told(ForestError, "Something else is writing into the forest right now. Try again later.");
const otherVersion = () => told(ForestError, "The agent-memory-forest on this computer does not take in messages in the way that Solum knows. It can be an older or a newer version. Update it and Solum, then go on.");
export const gone = (folder: string) => told(ForestError, "The forest is not there right now. Connect its drive or put its folder back, then go on: {folder}", { folder });

/**
 * Has the forest read `lines` into the lane of one agent, by its own command. It knows each message by its ID, so what it has already
 * stays there once. The file with the words exists only for that moment. With `dryRun` the forest says what it would do and writes nothing.
 */
export async function handToForest(workspaceDir: string, run: ForestRunner, { root, agent, name, lines, dryRun = false, waits = WAITS }: {
  root: string; agent: string; name: string; lines: string; dryRun?: boolean; waits?: readonly number[];
}): Promise<IntakeReport> {
  const folder = join(workspaceDir, HANDOVERS), file = join(folder, `handover-${name}.jsonl`);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!lstatSync(folder).isDirectory()) throw told(ForestError, "This has to be a folder, not a link: {folder}", { folder });
  try {
    rmSync(file, { force: true });
    writeFileSync(file, lines, { mode: 0o600, flag: "wx" });
    chmodSync(file, 0o600);
    for (let again = 0; ; again++) {
      const answer = (await run(["intake", "--from=jsonl", `--as=${agent}`, `--transcript=${file}`, "--once", `--root=${root}`, "--json", ...(dryRun ? ["--dry-run"] : [])])) as Answer;
      if (answer?.lock === "busy") {
        if (again === waits.length) throw busy();
        await sleep(waits[again]!);
        continue;
      }
      if (!Array.isArray(answer?.files)) throw otherVersion();
      const [report] = answer.files;
      return { turns: report?.turns ?? 0, whole: answer.files.length === 1 && !!report!.read_to_end, note: report?.note ?? "" };
    }
  } catch (error) {
    throw plainly(error, root);
  } finally {
    rmSync(file, { force: true });
  }
}
