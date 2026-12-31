import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import type { MacEvent, MacTask } from "./macRows.js";

export interface FakeMacWorld {
  zone: string;
  calendars: { id: string; name: string; source?: string; sourceType?: number; type?: number; subscribed?: boolean; writable?: boolean; tasks?: boolean }[];
  /** By the id of the calendar. An event that repeats is there as each of its times. */
  events: Record<string, MacEvent[]>;
  tasks: Record<string, MacTask[]>;
  /** What it says instead, for one kind of question or for all of them: a number of `MAC_CODES`, or any text. */
  codes?: Record<string, number>; says?: Record<string, string>;
  hangs?: boolean; floods?: number;
}

/**
 * A made-up program of the Mac app. It takes the arguments and the questions of the real one (`apple_calendar.m`), holds its answers to the same rules, and keeps
 * what it was asked. It says how Solum behaves with such answers, and nothing about EventKit.
 */
export function fakeMacProgram(dir: string, world: FakeMacWorld) {
  const data = join(dir, "mac-world.json"), log = join(dir, "mac-asked.log");
  writeFileSync(log, "");
  const set = (next: FakeMacWorld) => writeFileSync(data, JSON.stringify(next)), get = () => JSON.parse(readFileSync(data, "utf8")) as FakeMacWorld;
  set(world);
  const program = runnable(join(dir, "solum-app"), `#!${process.execPath}
const fs = require("node:fs"), data = ${JSON.stringify(data)}
if (process.argv.length !== 3 || process.argv[2] !== "--apple-calendar") process.exit(64)
const world = JSON.parse(fs.readFileSync(data, "utf8")), wanted = JSON.parse(fs.readFileSync(0, "utf8")), { what } = wanted
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ ...wanted, env: Object.keys(process.env).sort() }) + "\\n")
const say = value => process.stdout.write(typeof value === "string" ? value : JSON.stringify(value)), code = number => say({ code: number })
const said = world.says && (world.says[what] ?? world.says["*"]), no = world.codes && (world.codes[what] ?? world.codes["*"])
function run() {
  if (world.hangs) return setInterval(() => {}, 1000)
  if (world.floods) return say("x".repeat(world.floods))
  if (said !== undefined) return say(said)
  if (no) return code(no)
  if (what === "calendars") return say({ answer: { calendars: world.calendars } })
  const calendar = world.calendars.find(one => one.id === wanted.calendar)
  if (!calendar) return code(4)
  const events = world.events[calendar.id] || [], tasks = world.tasks[calendar.id] || [], all = calendar.tasks ? tasks : events
  const uid = one => (one.external || one.id).replace(/\\/RID=.*$/, ""), find = name => all.find(one => uid(one) === name) || null
  if (what === "events") return say({ answer: { zone: world.zone, events: events.filter(one => one.end >= wanted.from && one.start < wanted.far && (one.start < wanted.to || !(one.repeats || one.detached))) } })
  if (what === "tasks") return say({ answer: { tasks } })
  if (what === "items") return say({ answer: { zone: world.zone, items: wanted.uids.map(find) } })
  if (what === "there") return say({ answer: { there: wanted.uids.filter(find) } })
  const item = find(wanted.uid)
  if (!item) return code(4)
  if (!calendar.writable || item.repeats || item.detached || (item.guests || []).length || (item.rules || []).length) return code(6)
  if ((item.modified ?? null) !== wanted.modified) return code(5)
  if (what === "delete") all.splice(all.indexOf(item), 1)
  else if (what === "save") {
    const { when, ...change } = wanted.change
    Object.assign(item, change, when, { modified: (item.modified || 0) + 1000 })
    if (change.completed !== undefined) item.done = change.completed ? Date.now() : null
  } else return code(7)
  fs.writeFileSync(data, JSON.stringify(world))
  say({ answer: what === "save" ? { item } : {} })
}
run()
`);
  const asked = () => readFileSync(log, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { what: string; env: string[] } & Record<string, unknown>);
  return { program, set, get, asked, change: (work: (world: FakeMacWorld) => void) => { const next = get(); work(next); set(next); } };
}
