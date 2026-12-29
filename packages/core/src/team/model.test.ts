import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { Team, type Access, type EntryId, type Who } from "./team.js";

let base: string, db: OneDb, hub: MemoryHub;
beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), "solum-team-"));
  db = new OneDb({ workspaceDir: base });
  hub = new MemoryHub(base);
  await hub.init();
});
afterEach(() => { db.close(); rmSync(base, { recursive: true, force: true }); });

/** The same numbers in every run, so that what fails once fails again. */
function dice(seed: number) {
  const next = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { chance: (p: number) => next() < p, pick: <T>(from: readonly T[]) => from[Math.floor(next() * from.length)]! };
}

interface Rule { source?: string; access?: Access[]; from?: EntryId[] }

it("agrees with a plain model of the rules over random people, groups, lists, systems and memories", async () => {
  const { chance, pick } = dice(159);
  const says = new Map<string, boolean>();
  let clock = Date.UTC(2030, 0, 1);
  const team = Team.setUp(db, hub, { now: () => ++clock, check: async ({ id }, source) => says.get(`${id} ${source.id}`)! });
  const people = ["a", "b", "c"].map((name) => { const id = team.addPerson(name); team.link(id, { channel: "teams", id: name }); return { name, id }; });
  const groups = ["g", "h"].map((name) => team.addGroup(name));
  const sources = [0, 1, 2, 3].map((n) => ({ id: team.addSource(`s${n}`, [], n % 2 ? { system: "drive", place: `${n}` } : undefined), system: n % 2 === 1 }));
  const records = Array.from({ length: 8 }, (_, n): EntryId => { db.createRecord({ id: `r${n}`, type: "note", title: `heron ${n}`, provenance: "user_direct" }); return `record:r${n}`; });

  const active = new Map<string, boolean>(), member = new Map<string, boolean>(), lists = new Map<string, Access[]>(), rules = new Map<EntryId, Rule>();
  const anybody: Who[] = ["everyone", ...people.map(({ id }) => `person:${id}` as const), ...groups.map((id) => `group:${id}` as const)];
  const list = (): Access[] => [...new Set(anybody.filter(() => chance(0.3)))].map((who) => ({ who, write: chance(0.5) }));

  /** The rules in their simplest form, one thing at a time. */
  const has = (access: Access[], person: string, write: boolean) => access.some((one) => (one.write || !write) &&
    (one.who === "everyone" || one.who === `person:${person}` || groups.some((group) => one.who === `group:${group}` && member.get(`${group} ${person}`))));
  const passes = (id: EntryId, person: string, write: boolean): boolean => {
    const { source, access, from } = rules.get(id) ?? {};
    if (!source && !access && !from?.length) return false;
    if (source && !(has(lists.get(source)!, person, write) && (!sources.find((one) => one.id === source)!.system || says.get(`${person} ${source}`)))) return false;
    return (!access || has(access, person, write)) && (from ?? []).every((one) => passes(one, person, write));
  };

  let open = 0, closed = 0;
  for (let round = 0; round < 24; round++) {
    for (const { id } of people) {
      active.set(id, chance(0.9)); team.setActive(id, active.get(id)!);
      for (const group of groups) { member.set(`${group} ${id}`, chance(0.5)); team.setMember(group, id, member.get(`${group} ${id}`)!); }
      for (const source of sources) says.set(`${id} ${source.id}`, chance(0.7));
    }
    for (const { id } of sources) { lists.set(id, list()); team.setSourceAccess(id, lists.get(id)!); }
    for (const id of [...records, ...[...rules.keys()].filter((id) => id.startsWith("page:") && chance(0.2))]) {
      if (round && chance(0.3)) continue;
      const rule = { ...(chance(0.6) && { source: pick(sources).id }), ...(chance(0.5) && { access: list() }) };
      rules.set(id, { ...rule, from: rules.get(id)?.from });
      team.file(id, rule);
    }
    const entries = [...rules.keys()];
    for (const { name, id } of people) {
      const asking = await team.ask({ channel: "teams", id: name });
      const may = (write: boolean) => entries.filter((entry) => active.get(id) && passes(entry, id, write)).sort();
      const read = [], write = [];
      for (const entry of entries) { if (await asking.read(entry)) read.push(entry); if (await asking.mayWrite(entry)) write.push(entry); }
      expect([read.sort(), write.sort()], `round ${round}, ${name}`).toEqual([may(false), may(true)]);
      expect((await asking.search("heron", { limit: 100 })).map((hit) => hit.id).sort(), `round ${round}, ${name}`).toEqual(may(false));
      expect(await asking.count()).toBe(may(false).filter((entry) => entry.startsWith("record:")).length);
      open += read.length; closed += entries.length - read.length;
    }
    // Every few rounds there is one more memory out of what somebody got, also out of earlier memories.
    const { name, id } = pick(people), asking = await team.ask({ channel: "teams", id: name });
    if (round % 4 || !active.get(id)) continue;
    const from: EntryId[] = [];
    for (const entry of [pick(entries), pick(entries), pick(entries.slice(-3))]) if (await asking.read(entry) && !from.includes(entry)) from.push(entry);
    const made = (await asking.remember({ title: "Made", text: "heron" }))!;
    await hub.commitWrite(made.proposalId, "admin", "user_direct", { approvalId: "a", approvedTarget: made.proposalId, approvedAction: "memory_commit_upper" });
    rules.set(made.id, from.length ? { from } : { access: [{ who: `person:${id}` }] });
  }
  // Both happened often, so the two did not agree on nothing.
  expect(Math.min(open, closed)).toBeGreaterThan(150);
  expect([...rules.values()].some(({ from }) => from?.some((id) => id.startsWith("page:")))).toBe(true);
}, 60_000);
