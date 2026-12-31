import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { LANES } from "../memory/forestCopy.js";
import type { ReadAgentRecord } from "./records.js";

type Known = Pick<ReadAgentRecord, "at" | "role" | "text" | "recordId">;

/** The forest masks numbers and shortens the path of the home folder, so only how a text begins is compared, by its letters. */
const beginning = (text: string) => (text.slice(0, 200).match(/\p{L}/gu) ?? []).slice(0, 12).join("").toLowerCase();
const moment = ({ at, role, text }: Pick<Known, "at" | "role" | "text">) => `${at} ${role} ${beginning(text)}`;

/** The ID as it was handed over. The forest puts the session before it and escapes both. */
function givenId(id: string): string | undefined {
  try { return decodeURIComponent(id.slice(id.indexOf(":") + 1)); } catch { return undefined; }
}

/**
 * Whether a lane of the forest has a message already. The agent that it was said to can be an agent of this forest itself and have
 * brought it there, so all lanes are looked at: only for the time, for who said it and for how it begins. Nothing of that is kept or shown.
 * A lane that cannot be read counts as one without it. The forest itself still takes nothing twice into the lane of Solum.
 */
export async function inLanes(root: string, since: string, until: string): Promise<(record: Known) => boolean> {
  // The files go by the days of the forest, which can lie a day beside those of UTC.
  const day = (at: string, by: number) => new Date(Date.parse(at) + by * 86_400_000).toISOString().slice(0, 10), first = day(since, -1), last = day(until, 1);
  const ids = new Set<string>(), moments = new Set<string>(), lanes = join(root, LANES);
  for (const lane of await readdir(lanes, { withFileTypes: true }).catch(() => [])) {
    if (!lane.isDirectory()) continue;
    for (const file of await readdir(join(lanes, lane.name), { withFileTypes: true }).catch(() => [])) {
      const on = /^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(file.name)?.[1];
      if (!on || !file.isFile() || on < first || on > last) continue;
      try {
        for await (const line of createInterface({ input: createReadStream(join(lanes, lane.name, file.name)), crlfDelay: Infinity })) {
          let turn: { at?: unknown; role?: unknown; text?: unknown; id?: unknown };
          try { turn = JSON.parse(line) as typeof turn; } catch { continue; }
          const time = typeof turn?.at === "string" ? Date.parse(turn.at) : NaN;
          if (!Number.isFinite(time) || turn.role !== "owner" && turn.role !== "agent") continue;
          moments.add(moment({ at: new Date(time).toISOString(), role: turn.role, text: String(turn.text ?? "") }));
          const id = typeof turn.id === "string" ? givenId(turn.id) : undefined;
          if (id) ids.add(id);
        }
      } catch { /* See above. */ }
    }
  }
  return (record) => ids.has(record.recordId) || moments.has(moment(record));
}
