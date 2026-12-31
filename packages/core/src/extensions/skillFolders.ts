import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { textOf, told } from "../texts.js";
import { replaceFileSync } from "../replaceFile.js";
import { openPlainSync } from "../openPlain.js";
import type { CliId, CliPlace } from "./clis.js";
import { checkedPaths, digestOf, isLeftover, SKILL_FILE, SKILL_LIMITS, type SkillFile } from "./skill.js";

/**
 * The folders that Solum writes to. Nearly every CLI reads the first one. Claude Code does not, and it is the only one that has to have its own.
 */
export const SKILL_FOLDERS = ["agents", "claude", "gemini"] as const;
export type SkillFolderId = (typeof SKILL_FOLDERS)[number];

const agents = ({ home }: CliPlace) => join(home, ".agents", "skills");
/** Gemini CLI on its own home reads skills beside its settings there, not in the shared home folder. */
const geminiAgents = ({ home, env }: CliPlace) => join(env.GEMINI_CLI_HOME || home, ".agents", "skills");
/** Others read this one also when Claude Code itself uses another. */
const claudeOfAll = ({ home }: CliPlace) => join(home, ".claude", "skills");
const isOff = (value: string | undefined) => /^(false|0|off|no)$/i.test(value ?? "");

/**
 * The folders of a user in which each CLI looks for skills. From its own documentation, read on 2026-12-29:
 * claude       https://code.claude.com/docs/en/skills
 * codex        https://learn.chatgpt.com/docs/build-skills. Its source still reads the older one: github.com/openai/codex, codex-rs/ext/skills/src/host_roots.rs
 * cursor       https://docs.grok.com/build/agents-window/skills
 * grok         https://docs.grok.com/build/features/skills-plugins-marketplaces and github.com/xai-org/grok-build, docs/user-guide/08-skills.md
 * gemini       https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/skills.md
 * antigravity  https://antigravity.google/docs/skills
 * opencode     https://opencode.ai/docs/skills
 */
const READS: Record<CliId, {
  folders(place: CliPlace): string[];
  /** With the same name in two folders it takes one of them, by its documentation. */
  takesOne?: true;
}> = {
  claude: { folders: ({ home, env }) => [join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "skills")] },
  codex: { folders: (place) => [agents(place), join(place.env.CODEX_HOME || join(place.home, ".codex"), "skills")] },
  cursor: { folders: (place) => [join(place.home, ".cursor", "skills"), agents(place), claudeOfAll(place), join(place.home, ".codex", "skills")] },
  grok: {
    takesOne: true,
    folders: (place) => [join(place.env.GROK_HOME || join(place.home, ".grok"), "skills"), agents(place), ...(isOff(place.env.GROK_CLAUDE_SKILLS_ENABLED) ? [] : [claudeOfAll(place)]), ...(isOff(place.env.GROK_CURSOR_SKILLS_ENABLED) ? [] : [join(place.home, ".cursor", "skills")])],
  },
  gemini: { takesOne: true, folders: ({ home, env }) => [join(env.GEMINI_CLI_HOME || home, ".gemini", "skills"), join(env.GEMINI_CLI_HOME || home, ".agents", "skills")] },
  antigravity: { takesOne: true, folders: (place) => [agents(place), ...["config", "", "antigravity-cli", "antigravity"].map((part) => join(place.home, ".gemini", part, "skills"))] },
  opencode: { takesOne: true, folders: (place) => [join(place.home, ".config", "opencode", "skills"), agents(place), claudeOfAll(place)] },
};

export const folderPath = (id: SkillFolderId, place: CliPlace) => (id === "agents" ? agents(place) : id === "gemini" ? geminiAgents(place) : READS.claude.folders(place)[0]!);
/** Every folder in which one of these looks. */
export const foldersOf = (clis: readonly CliId[], place: CliPlace) => [...new Set(clis.flatMap((cli) => READS[cli].folders(place)))];
export const takesOne = (cli: CliId) => !!READS[cli].takesOne;

/** Where a path leads, also when the end of it is not there yet. */
export function realOf(path: string, links = 40): string {
  try { return realpathSync(path); } catch { /* Something of it is missing. */ }
  const parent = dirname(path);
  try { if (links) return realOf(resolve(parent, readlinkSync(path)), links - 1); } catch { /* It is no link. */ }
  return parent === path ? path : join(realOf(parent, links), basename(path));
}
/**
 * Where a skill really is: its path with all links followed, and which folder it is in. Another folder can come to stand there with
 * the very same skill in it, and that one is not Solum's.
 */
export function spotOf(path: string): string | undefined {
  try { return `${statSync(dirname(path), { bigint: true }).ino} ${realOf(path)}`; } catch { return undefined; }
}
/** Whether two of the folders are one, because one is a link to the other. */
export const isSameFolder = (one: string, other: string) => realOf(one) === realOf(other);

/** True when GEMINI_CLI_HOME points at a Gemini home whose skills folder is not the shared one. */
export const hasOwnGeminiHome = (place: CliPlace) => !!place.env.GEMINI_CLI_HOME && !isSameFolder(geminiAgents(place), agents(place));

/** The fewest folders that reach all of these CLIs. */
export function foldersFor(clis: readonly CliId[], place: CliPlace): SkillFolderId[] {
  if (!clis.length) return [];
  const claude = folderPath("claude", place);
  const reads = (cli: CliId, path: string) => foldersOf([cli], place).some((one) => one === path || isSameFolder(one, path));
  const needs = clis.includes("claude") ? clis.filter((cli) => !reads(cli, claude)) : clis;
  const claudeSame = isSameFolder(claude, agents(place));
  const chosen: SkillFolderId[] = [];
  if (needs.some((cli) => reads(cli, agents(place))) || (clis.includes("claude") && claudeSame)) chosen.push("agents");
  if (clis.includes("claude") && !claudeSame) chosen.push("claude");
  if (hasOwnGeminiHome(place) && needs.some((cli) => reads(cli, geminiAgents(place)))) chosen.push("gemini");
  return chosen;
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;
export const failed = (path: string, error: unknown): Error => {
  const own = textOf(error);
  if (own) return code(error) ? told(TypeError, own.key, own.params) : (error as Error);
  return code(error) ? told(TypeError, "Solum could not write {file}: {reason}", { file: path, reason: code(error)! }) : (error as Error);
};

/** All files in a folder, or why it is none that Solum takes. It follows no link in it. What git keeps is no part of a skill, so a source is read without it. */
export function readSkill(folder: string, isSource = false): SkillFile[] {
  const found: { path: string; size: number; full: string }[] = [];
  let seen = 0;
  const walk = (path: string, at: string, depth: number) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (isLeftover(entry.name) || (isSource && /^\.git$/i.test(entry.name))) continue;
      const full = join(path, entry.name), inside = at + entry.name;
      if (entry.isSymbolicLink()) throw told(TypeError, "There is a link in this folder, and Solum follows none there: {file}", { file: inside });
      if (++seen > SKILL_LIMITS.files * 4) throw told(TypeError, "This skill has more than {count} files, so Solum does not take it.", { count: SKILL_LIMITS.files });
      if (entry.isDirectory()) { if (depth < SKILL_LIMITS.depth) walk(full, `${inside}/`, depth + 1); else throw told(TypeError, "This skill has folders that are more than {count} deep, so Solum does not take it.", { count: SKILL_LIMITS.depth }); }
      else if (entry.isFile()) found.push({ path: inside, size: lstatSync(full).size, full });
      else throw told(TypeError, "There is something in this folder that is no file: {file}", { file: inside });
    }
  };
  try {
    walk(folder, "", 0);
    const paths = checkedPaths(found);
    return found.map(({ size, full }, index) => {
      const file = openPlainSync(full);
      try {
        const info = fstatSync(file), content = readFileSync(file);
        if (content.length !== size) throw told(TypeError, "Something is being changed in {folder} just now. Try it again.", { folder });
        return { path: paths[index]!, executable: (info.mode & 0o111) !== 0, content };
      } finally { closeSync(file); }
    });
  } catch (error) {
    throw code(error) ? told(TypeError, "Solum cannot read {file}.", { file: folder }) : error;
  }
}

/** What is at the place of a skill. With a `problem` it is something that Solum neither replaces nor removes. */
export type Standing = { files?: SkillFile[]; digest?: string; problem?: Error } | undefined;

export function lookAt(path: string): Standing {
  try {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info) {
      // Where a file stands in the place of a folder above, Windows says no more than that this one is not there. The other systems fail.
      if (process.platform === "win32") for (let above = dirname(path); above !== dirname(above); above = dirname(above)) {
        const folder = lstatSync(above, { throwIfNoEntry: false });
        if (folder?.isFile()) throw Object.assign(new Error("A file is in the way."), { code: "ENOTDIR" });
        if (folder) break;
      }
      return undefined;
    }
    if (info.isSymbolicLink()) {
      const problem = told(TypeError, "{file} is a link to {target}. Solum leaves it alone.", { file: path, target: realOf(path) });
      try { return { problem, digest: digestOf(readSkill(realpathSync(path))) }; } catch { return { problem }; }
    }
    if (!info.isDirectory()) return { problem: told(TypeError, "{file} is no folder.", { file: path }) };
    // What stands there is all of it, also what is not taken from a source.
    const files = readSkill(path);
    return { files, digest: digestOf(files) };
  } catch (error) {
    return { problem: code(error) ? told(TypeError, "Solum cannot read {file}.", { file: path }) : (error as Error) };
  }
}

/** For what Solum compares. */
export const standingKey = (standing: Standing) => (standing ? [standing.digest ?? null, standing.problem ? textOf(standing.problem) ?? standing.problem.message : null] : null);

// Hidden, so that no CLI takes one of them for a skill. A second solumd with another workspace makes a new one of its own.
const newOf = (path: string, pid: number | string = process.pid) => join(dirname(path), `.solum-new-${basename(path)}.${pid}`);
const oldOf = (path: string) => join(dirname(path), `.solum-old-${basename(path)}`);

/** Deletes a folder, also with others in it that are read-only. */
function discard(folder: string): void {
  try { return rmSync(folder, { recursive: true, force: true }); } catch { /* It needs more. */ }
  const open = (path: string) => { chmodSync(path, 0o700); for (const entry of readdirSync(path, { withFileTypes: true })) if (entry.isDirectory()) open(join(path, entry.name)); };
  open(folder);
  rmSync(folder, { recursive: true, force: true });
}

const isRunning = (pid: number) => { try { return process.kill(pid, 0); } catch (error) { return code(error) === "EPERM"; } };
/** What this program has left there, and any that does not run any more. */
function discardNew(path: string): void {
  const start = basename(newOf(path, ""));
  for (const name of existsSync(dirname(path)) ? readdirSync(dirname(path)) : []) {
    const pid = name.startsWith(start) ? Number(name.slice(start.length)) : NaN;
    if (pid === process.pid || (pid > 0 && !isRunning(pid))) discard(join(dirname(path), name));
  }
}

/** How to tell what Solum has written, and to keep a copy of anything else. */
export interface Owner { written: readonly string[]; keep(files: SkillFile[]): string }

/**
 * Puts right what a stop in the middle of `putSkill` has left. The folder from before comes back when nothing has got its place. It is
 * deleted only as long as it is what Solum has written, because somebody can have saved something in it at the last moment.
 */
export function recoverSkill(path: string, { written, keep }: Owner, leaving = false): void {
  discardNew(path);
  const old = oldOf(path), standing = lookAt(old);
  if (!standing) return;
  const isMine = !standing.problem && written.includes(standing.digest!);
  if (!lstatSync(path, { throwIfNoEntry: false }) && !(leaving && isMine)) return replaceFileSync(old, path);
  if (standing.problem) throw standing.problem;
  if (!isMine) keep(standing.files!);
  dropOld(path);
}

/** Under the name of a new one, so that the half of it is never taken for the folder from before. */
function dropOld(path: string): void {
  replaceFileSync(oldOf(path), newOf(path));
  discard(newOf(path));
}

function writeTree(folder: string, files: SkillFile[]): void {
  mkdirSync(folder, { mode: 0o700 });
  // Its main file comes last. No CLI takes the folder for a skill before that.
  for (const { path, executable, content } of [...files].sort((one, other) => Number(one.path === SKILL_FILE) - Number(other.path === SKILL_FILE))) {
    const full = join(folder, ...path.split("/"));
    mkdirSync(dirname(full), { recursive: true, mode: 0o700 });
    const file = openSync(full, "wx", 0o600);
    try {
      writeFileSync(file, content);
      if (executable) chmodSync(full, 0o700);
      fsyncSync(file);
    } finally { closeSync(file); }
  }
}

/**
 * Puts a skill in the place of what stands there, or takes it away without `files`. `expected` is the digest of what the user has seen there.
 * `ready` is called when the folder around it is there, before anything else changes. The new folder is written beside it and gets its name in one step. Nothing here waits, so nothing else of Solum can come in between.
 */
export function putSkill(path: string, files: SkillFile[] | undefined, expected: string | undefined, owner: Owner, ready = () => {}): void {
  const fresh = newOf(path), old = oldOf(path);
  const isExpected = (at: string) => { const standing = lookAt(at); return !standing?.problem && standing?.digest === expected; };
  const changed = () => told(TypeError, "{file} was changed by something else at this moment, so Solum has not touched it. Look at it again.", { file: path });
  try {
    if (files) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    ready();
    recoverSkill(path, owner);
    if (!isExpected(path)) throw changed();
    if (files) {
      writeTree(fresh, files);
      if (digestOf(readSkill(fresh)) !== digestOf(files)) throw told(TypeError, "The disk with {folder} does not keep these files as they are, so Solum has put nothing there.", { folder: dirname(path) });
    }
    if (expected !== undefined) {
      replaceFileSync(path, old);
      // It could still be written to until now.
      if (!isExpected(old)) { replaceFileSync(old, path); throw changed(); }
    } else if (existsSync(path)) throw changed();
    if (files) {
      try { replaceFileSync(fresh, path); } catch (error) { if (expected !== undefined) replaceFileSync(old, path); throw error; }
    }
    if (expected !== undefined) dropOld(path);
  } catch (error) {
    throw failed(path, error);
  } finally {
    discard(fresh);
  }
}

const COPIES = "skill-copies", KEPT = 10;

/** A copy of what others have made, before Solum takes it away. */
export function keepSkill(files: SkillFile[], name: string, workspaceDir: string, now: Date): string {
  const folder = join(workspaceDir, COPIES), copy = join(folder, `${name}-${now.toISOString().replace(/[-:]/g, "").replace(/\..*/, "")}-${randomBytes(3).toString("hex")}`);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!lstatSync(folder).isDirectory()) throw told(TypeError, "This has to be a folder, not a link: {folder}", { folder });
  try { writeTree(copy, files); } catch (error) { rmSync(copy, { recursive: true, force: true }); throw failed(copy, error); }
  const own = new RegExp(`^${name}-\\d{8}T\\d{6}-[0-9a-f]{6}$`);
  for (const older of readdirSync(folder).filter((one) => own.test(one) && one !== basename(copy)).sort().slice(0, 1 - KEPT)) rmSync(join(folder, older), { recursive: true, force: true });
  return copy;
}

export interface SeenSkill { path: string; /** Where it is, when `path` is a link. */ real: string; name: string }

/** The folders with a SKILL.md that stand directly in this one. */
export function skillsIn(folder: string): SeenSkill[] {
  let names: string[];
  try { names = readdirSync(folder).sort().slice(0, 1000); } catch { return []; }
  // Claude Code keeps what comes from an account in "synced".
  return names.filter((name) => !name.startsWith(".") && name !== "synced").flatMap((name) => {
    const path = join(folder, name);
    try {
      // Check the names the folder itself has: on a disk that ignores capitals
      // stat("SKILL.md") also finds "skill.md", which aboutSkill refuses to take.
      if (!readdirSync(path).includes(SKILL_FILE)) return [];
      return statSync(join(path, SKILL_FILE)).isFile() ? [{ path, real: realOf(path), name }] : [];
    } catch { return []; }
  });
}
