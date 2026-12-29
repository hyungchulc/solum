import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { textOf, told } from "../texts.js";
import type { CliId, CliPlace } from "./clis.js";
import { checkedPaths, digestOf, isLeftover, SKILL_FILE, SKILL_LIMITS, type SkillFile } from "./skill.js";

/**
 * The folders that Solum writes to. Nearly every CLI reads the first one. Claude Code does not, and it is the only one that has to have its own.
 */
export const SKILL_FOLDERS = ["agents", "claude"] as const;
export type SkillFolderId = (typeof SKILL_FOLDERS)[number];

const agents = ({ home }: CliPlace) => join(home, ".agents", "skills");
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

export const folderPath = (id: SkillFolderId, place: CliPlace) => (id === "agents" ? agents(place) : READS.claude.folders(place)[0]!);
export const readsFolder = (cli: CliId, path: string, place: CliPlace) => READS[cli].folders(place).includes(path);
/** Every folder in which one of these looks. */
export const foldersOf = (clis: readonly CliId[], place: CliPlace) => [...new Set(clis.flatMap((cli) => READS[cli].folders(place)))];
export const takesOne = (cli: CliId) => !!READS[cli].takesOne;

const realOf = (path: string) => { try { return realpathSync(path); } catch { return path; } };
/** Whether two of the folders are one, because one is a link to the other. */
export const isSameFolder = (one: string, other: string) => realOf(one) === realOf(other);

/** The fewest folders that reach all of these CLIs. */
export function foldersFor(clis: readonly CliId[], place: CliPlace): SkillFolderId[] {
  const claude = folderPath("claude", place), needs = clis.includes("claude") ? clis.filter((cli) => !readsFolder(cli, claude, place)) : clis;
  if (clis.includes("claude") && isSameFolder(claude, agents(place))) return ["agents"];
  return SKILL_FOLDERS.filter((id) => (id === "claude" ? clis.includes("claude") : needs.length));
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;
export const failed = (path: string, error: unknown): Error => (code(error) ? told(TypeError, "Solum could not write {file}: {reason}", { file: path, reason: code(error)! }) : (error as Error));

/** All files in a folder, or why it is none that Solum takes. It follows no link in it. `without` stands for what is not part of a skill, such as `.git`. */
export function readSkill(folder: string, without: readonly string[] = []): SkillFile[] {
  const found: { path: string; size: number; full: string }[] = [];
  let seen = 0;
  const walk = (path: string, at: string, depth: number) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (isLeftover(entry.name) || (!depth && without.includes(entry.name))) continue;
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
      const file = openSync(full, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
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
    if (!info) return undefined;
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

// Hidden, so that no CLI takes one of them for a skill.
const newOf = (path: string) => join(dirname(path), `.solum-new-${basename(path)}`);
const oldOf = (path: string) => join(dirname(path), `.solum-old-${basename(path)}`);

/** Puts right what a stop in the middle of `putSkill` has left. The folder from before comes back when the new one did not get to its place. */
export function recoverSkill(path: string, leaving = false): void {
  rmSync(newOf(path), { recursive: true, force: true });
  const old = oldOf(path);
  if (!lstatSync(old, { throwIfNoEntry: false })) return;
  if (leaving || lstatSync(path, { throwIfNoEntry: false })) rmSync(old, { recursive: true, force: true });
  else renameSync(old, path);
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
 * The new folder is written beside it and gets its name in one step. Nothing here waits, so nothing else of Solum can come in between.
 */
export function putSkill(path: string, files: SkillFile[] | undefined, expected: string | undefined): void {
  const fresh = newOf(path), old = oldOf(path);
  const isExpected = (at: string) => { const standing = lookAt(at); return !standing?.problem && standing?.digest === expected; };
  const changed = () => told(TypeError, "{file} was changed by something else at this moment, so Solum has not touched it. Look at it again.", { file: path });
  try {
    if (files) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    recoverSkill(path);
    if (!isExpected(path)) throw changed();
    if (files) {
      writeTree(fresh, files);
      if (digestOf(readSkill(fresh)) !== digestOf(files)) throw told(TypeError, "The disk with {folder} does not keep these files as they are, so Solum has put nothing there.", { folder: dirname(path) });
    }
    if (expected !== undefined) {
      renameSync(path, old);
      // It could still be written to until now.
      if (!isExpected(old)) { renameSync(old, path); throw changed(); }
    } else if (existsSync(path)) throw changed();
    if (files) {
      try { renameSync(fresh, path); } catch (error) { if (expected !== undefined) renameSync(old, path); throw error; }
    }
    rmSync(old, { recursive: true, force: true });
  } catch (error) {
    throw failed(path, error);
  } finally {
    rmSync(fresh, { recursive: true, force: true });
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
  for (const older of readdirSync(folder).filter((one) => own.test(one)).sort().slice(0, -KEPT)) rmSync(join(folder, older), { recursive: true, force: true });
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
    try { return statSync(join(path, SKILL_FILE)).isFile() ? [{ path, real: realOf(path), name }] : []; } catch { return []; }
  });
}
