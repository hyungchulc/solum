import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { LANES, type Snapshot } from "./forestCopy.js";
import type { ForestPass } from "./forestTools.js";

const DAILY = "05 daily/", DAY = /^(\d{4}-\d{2}-\d{2})\.(jsonl|md)$/;

/** What a pass works from. The upkeep looks at everything each time. */
export const workOf = (pass: ForestPass): string[] | undefined => (pass === "daily" ? [`${LANES}/`, DAILY] : pass === "filing" ? [DAILY] : undefined);

/**
 * The days that a pass can work on, with what stands for all that they are made of: the raw turns of every agent for the daily
 * record, and its page for the filing. Undefined when the forest does not go by days there, or for the upkeep.
 */
export function daysOf(pass: ForestPass, all: Snapshot): Record<string, string> | undefined {
  const from = pass === "daily" ? `${LANES}/` : pass === "filing" ? DAILY : undefined;
  if (!from) return undefined;
  const files = new Map<string, string[]>();
  for (const [path, hash] of [...all].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const day = path.startsWith(from) ? DAY.exec(basename(path))?.[1] : undefined;
    if (day) files.set(day, [...files.get(day) ?? [], path, hash]);
  }
  return files.size ? Object.fromEntries([...files].map(([day, parts]) => [day, createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 16)])) : undefined;
}

/** The oldest first. `settled` are those of earlier nights, by what they were made of then. */
export async function openDays(copy: string, pass: ForestPass, days: Record<string, string>, settled: Record<string, string>): Promise<string[]> {
  const open: string[] = [];
  for (const [day, now] of Object.entries(days).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (settled[day] === now) continue;
    if (pass === "daily" && await isCovered(copy, day)) continue;
    open.push(day);
  }
  return open;
}

/** Whether the blocks on the page of a day name every line of its raw turns, as the guide of the forest has them written: `path`, lines 1–3. */
async function isCovered(copy: string, day: string): Promise<boolean> {
  const page = await readFile(join(copy, DAILY, `${day}.md`), "utf8").catch(() => "");
  if (!page) return false;
  const named = new Map<string, [number, number][]>();
  for (const [, path, ranges] of page.matchAll(/`([^`\n]+\.jsonl)`,? lines? ([\d–—, -]+)/g)) {
    named.set(path!, [...named.get(path!) ?? [], ...ranges!.split(",").flatMap((range): [number, number][] => { const [from, to = from] = range.split(/[–—-]/).map((part) => parseInt(part, 10)); return from ? [[from, to || from]] : []; })]);
  }
  const raw = (await readdir(join(copy, LANES), { recursive: true })).filter((name) => basename(name) === `${day}.jsonl`);
  for (const name of raw) {
    const count = (await readFile(join(copy, LANES, name), "utf8")).split("\n").filter((line) => line.trim()).length;
    let next = 1;
    for (const [from, to] of (named.get(`${LANES}/${name}`) ?? []).sort(([a], [b]) => a - b)) if (from <= next) next = Math.max(next, to + 1);
    if (next <= count) return false;
  }
  return true;
}

export const dayList = (pass: ForestPass, days: readonly string[]) => days.map((day) => (pass === "daily" ? day : `${day} (${DAILY}${day}.md)`)).join(", ");
