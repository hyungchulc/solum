import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { expect, it, vi } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { Skills, type SkillRequest } from "./skills.js";
import { SkillSources } from "./skillSources.js";

/** Counts every change on the disk. Before number `save` somebody saves a file, and from number `last` on nothing works, as after a kill. */
const disk = vi.hoisted(() => ({ steps: 0, save: 0, last: Infinity, dies: () => {}, saves: (_write: (file: string, text: string) => void) => {} }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const step = <A extends unknown[], R>(change: (...args: A) => R) => (...args: A) => {
    if (++disk.steps === disk.save) disk.saves(fs.writeFileSync);
    if (disk.steps === disk.last) disk.dies();
    if (disk.steps >= disk.last) throw new Error("killed");
    return change(...args);
  };
  // A folder is not deleted at once either.
  const rmSync: typeof fs.rmSync = (path, options) => {
    if (disk.steps + 1 === disk.last) for (const { parentPath, name } of fs.existsSync(path) ? fs.readdirSync(path, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).slice(0, 1) : []) fs.rmSync(`${parentPath}/${name}`);
    step(fs.rmSync)(path, options);
  };
  return { ...fs, rmSync, mkdirSync: step(fs.mkdirSync), renameSync: step(fs.renameSync), writeFileSync: step(fs.writeFileSync), chmodSync: step(fs.chmodSync) };
});

const md = (text: string) => `---\nname: notes\ndescription: Makes notes.\n---\n${text}`;
function put(file: string, text: string) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); }
function filesIn(folder: string): Record<string, string> {
  if (!existsSync(folder)) return {};
  return Object.fromEntries(readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => { const file = join(entry.parentPath, entry.name); return [relative(folder, file).replaceAll("\\", "/"), readFileSync(file, "utf8")]; }));
}

const CASES = ["add", "over", "update", "remove", "removeChanged"] as const;
async function run(root: string, kind: (typeof CASES)[number], save: number, last: number) {
  const home = join(root, "home"), skill = join(home, ".agents", "skills", "notes"), source = join(root, "mine"), open = () => {
    const db = new OneDb({ workspaceDir: join(root, "workspace") });
    return { db, skills: new Skills(db, { home, env: {} }, new SkillSources(home), () => ({ sync: true, out: [] })) };
  };
  put(join(home, ".codex", "x"), ""); put(join(source, "SKILL.md"), md("one")); put(join(source, "a", "b.sh"), "b");
  const { db, skills } = open(), look = () => skills.look({ type: "folder", ref: source, path: "" });
  const apply = async (request: SkillRequest) => { const { digest } = await skills.preview(request); return () => skills.apply(request, digest); };
  let request: SkillRequest = { action: "install", skill: await look(), folders: ["agents"], ...(kind === "over" && { over: ["agents"] }) };
  if (kind === "over") { put(join(skill, "SKILL.md"), md("own")); put(join(skill, "own.txt"), "own"); }
  if (kind === "update" || kind === "remove" || kind === "removeChanged") {
    const { id } = await (await apply(request))();
    if (kind === "removeChanged") put(join(skill, "own.txt"), "own");
    put(join(source, "SKILL.md"), md("two"));
    request = kind === "update" ? { action: "update", id, skill: (await skills.check(id))! } : { action: "remove", id, ...(kind === "removeChanged" && { over: ["agents"] }) };
  }
  const carryOut = await apply(request);
  let saved = false;
  mkdirSync(dirname(skill), { recursive: true });
  Object.assign(disk, { steps: 0, save, last, dies: () => db.close(), saves: (write: typeof writeFileSync) => { if (existsSync(skill)) { write(join(skill, "late.txt"), "late"); saved = true; } } });
  await carryOut().catch(() => {});
  const { steps } = disk;
  Object.assign(disk, { save: 0, last: Infinity });
  if (steps < last) db.close();
  // The next start puts it right, before anybody looks.
  open().db.close();
  return { steps, saved, there: filesIn(skill), hidden: readdirSync(dirname(skill)).filter((name) => name.startsWith(".")), copies: filesIn(join(root, "workspace", "skill-copies")) };
}

it("loses nothing of the user and leaves nothing half, wherever it is stopped and whenever somebody saves a file", async () => {
  const base = mkdtempSync(join(tmpdir(), "solum-skill-crash-"));
  let runs = 0, saves = 0;
  try {
    for (const kind of CASES) {
      const check = async (save: number, last: number) => {
        const label = `${kind}, saved before ${save}, stopped at ${last}`, { steps, saved, there, hidden, copies } = await run(join(base, `${runs++}`), kind, save, last);
        const { "late.txt": late, ...rest } = there, whole = [{}, { "SKILL.md": md("one"), "a/b.sh": "b" }, { "SKILL.md": md("two"), "a/b.sh": "b" }, { "SKILL.md": md("own"), "own.txt": "own" }, { "SKILL.md": md("one"), "a/b.sh": "b", "own.txt": "own" }];
        const isKept = (name: string) => name in there || Object.keys(copies).some((path) => path.endsWith(`/${name}`));
        expect(hidden, label).toEqual([]); expect(whole, label).toContainEqual(rest);
        if (kind === "over" || kind === "removeChanged") expect(isKept("own.txt"), label).toBe(true);
        if (saved) { saves++; expect(isKept("late.txt"), label).toBe(true); }
        return steps;
      };
      const steps = await check(0, Infinity);
      for (let at = 1; at <= steps; at++) { await check(0, at); await check(at, Infinity); for (const more of [1, 2, 3]) await check(at, at + more); }
    }
    expect(saves).toBeGreaterThan(20);
  } finally { rmSync(base, { recursive: true, force: true }); }
}, 120_000);
