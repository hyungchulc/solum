import { createHash } from "node:crypto";
import {
  closeSync, constants, existsSync, fchmodSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync, writeSync,
} from "node:fs";
import { chmod, copyFile, lstat, mkdir, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { told } from "../texts.js";
import { ForestError } from "./agentForest.js";

/** The folders with pages. The raw turns next to them are only read, by everyone but the intake of the forest. */
export const LAYERS = ["01 xltm", "02 ltm", "03 mtm", "04 stm", "05 daily"] as const;
export const LANES = "06 istm";
const STATE = ".forest";
/** What the commands of the forest write beside pages. Each line that is there stays, so a run can only add to them. */
const GROWING = [`${STATE}/moves.jsonl`, `${STATE}/repeats-judged.jsonl`, `${STATE}/archive/manifest.jsonl`];
const REGISTRY = `${STATE}/registry.json`, ARCHIVE = `${STATE}/archive/`, SETTINGS = "forest.toml";
/** Only what a pass and the checks need. So not the hand-over files with words that nobody has masked, a token, or a proof phrase. */
const COPIED = [...LAYERS, LANES, SETTINGS, REGISTRY, `${STATE}/moves.jsonl`, `${STATE}/repeats-judged.jsonl`, `${STATE}/archive`, `${STATE}/credentials`, `${STATE}/agents`, `${STATE}/setup`];
/** In COPIED, and nobody but the forest itself changes them. Somebody else can at any time, which is no reason to stop. */
const ONLY_READ = [LANES, `${STATE}/agents`, `${STATE}/setup`, `${STATE}/credentials`];
/** Written anew all the time, or only for this moment. */
const PASSING = [`${STATE}/index`, `${STATE}/locks`, `${STATE}/journal`, `${STATE}/intake`, `${STATE}/mcp`, `${STATE}/baselines`, `${STATE}/phrases`];

/** Every file by its path in the forest, with the hash of its bytes. */
export type Snapshot = Map<string, string>;
export interface FileChange { path: string; before: string | null; after: string | null }

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const under = (path: string, folder: string) => path === folder || path.startsWith(folder + "/");
const isJunk = (path: string) => path.endsWith("/.DS_Store") || path.endsWith(".phrase");
export const isPage = (path: string) => LAYERS.some((layer) => path.startsWith(layer + "/")) && path.endsWith(".md");

/** `folder` hears of each folder before what is in it. */
async function* filesIn(root: string, path: string, folder: (path: string) => unknown = () => {}): AsyncGenerator<string> {
  const info = await lstat(join(root, path)).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; });
  if (!info || isJunk("/" + path)) return;
  // What it leads to can be outside of the forest.
  if (info.isSymbolicLink()) throw told(ForestError, "There is a link in the forest, and Solum does not follow links there: {path}", { path });
  if (info.isFile()) yield path;
  else if (info.isDirectory()) {
    await folder(path);
    for (const name of (await readdir(join(root, path))).sort()) yield* filesIn(root, `${path}/${name}`, folder);
  }
}

/** Copies what a pass works with. The caller holds the lock of the forest, so no command of it is in the middle of something. */
export async function copyForest(from: string, to: string, check: () => void): Promise<void> {
  for (const part of COPIED) {
    // Also the empty ones, because the forest looks at them.
    const folder = (path: string) => mkdir(join(to, path), { recursive: true, mode: 0o700 });
    await folder(dirname(part));
    for await (const path of filesIn(from, part, folder)) {
      check();
      // On a drive that can, this takes no time and no space.
      await copyFile(join(from, path), join(to, path), constants.COPYFILE_FICLONE);
      await chmod(join(to, path), 0o600);
    }
  }
}

/** With `all`, also what is only read. */
export async function snapshot(root: string, { all = false } = {}): Promise<Snapshot> {
  const found: Snapshot = new Map();
  for (const part of COPIED) {
    if (!all && ONLY_READ.includes(part)) continue;
    for await (const path of filesIn(root, part)) found.set(path, sha256(await readFile(join(root, path))));
  }
  return found;
}

export function changesBetween(before: Snapshot, after: Snapshot): FileChange[] {
  return [...new Set([...before.keys(), ...after.keys()])].sort().map((path) => ({ path, before: before.get(path) ?? null, after: after.get(path) ?? null }))
    .filter((change) => change.before !== change.after);
}

/** Of a folder with everything that is in the copy, the files that no command should have made. */
async function strangers(root: string): Promise<string | undefined> {
  const known = (path: string) => COPIED.some((part) => under(path, part)) || PASSING.some((part) => path.startsWith(part));
  for (const name of await readdir(root)) for await (const path of filesIn(root, name)) if (!known(path)) return path;
  return undefined;
}

export const booksOf = (root: string): Promise<Buffer[]> => Promise.all(GROWING.map((path) => readFile(join(root, path)).catch(() => Buffer.alloc(0))));

/**
 * Throws when a pass did more than it may. `was` and `books` are of the copy before the model began. Only pages and the books of
 * the forest about them may change, what these books hold stays, and a page is gone only when they say where it went.
 */
export async function checkChanges(copy: string, was: Snapshot, books: Buffer[], now: Snapshot, mayWrite: (path: string) => boolean): Promise<void> {
  const refuse = (path: string) => told(ForestError, "The pass has changed something that is not its to change, so nothing was put into the forest: {path}", { path });
  const stranger = await strangers(copy);
  if (stranger) throw refuse(stranger);
  const booked = (await booksOf(copy)).map((next, index) => {
    const old = books[index]!;
    if (!next.subarray(0, old.length).equals(old)) throw refuse(GROWING[index]!);
    return next.subarray(old.length).toString();
  }).join("\n");
  for (const { path, before, after } of changesBetween(was, now)) {
    if (path === REGISTRY || GROWING.includes(path)) continue;
    if (path.startsWith(ARCHIVE)) { if (before === null) continue; throw refuse(path); }
    if (!isPage(path) || !mayWrite(path)) throw refuse(path);
    if (after === null && !booked.includes(JSON.stringify(path))) throw refuse(path);
  }
}

interface Journal {
  version: 1;
  id: string;
  /** The forest, without links, and the number that its drive knows it by. */
  real: string;
  ino: number;
  /** Of the step in the run, whose state says otherwise when all of it is taken back. */
  run?: { runId: string; position: number };
  files: (FileChange & { mode: number })[];
  /** Folders that were not there before. */
  made: string[];
  /** Folders that go with the last page in them, as in the copy. The forest finds fault with an empty one. */
  gone: string[];
}

const ASIDE = "solum-aside-";
const hashOf = (path: string) => {
  try {
    if (!lstatSync(path).isFile()) return "not a file";
    return sha256(readFileSync(path));
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code!)) return null;
    throw error;
  }
};
const inodeOf = (root: string) => statSync(join(root, STATE)).ino;

function sync(path: string) {
  // Windows cannot do that with a folder. Forests are not kept there.
  const file = openSync(path, "r");
  try { fsyncSync(file); } finally { closeSync(file); }
}

/** Only where nothing is. So whatever somebody has put there meanwhile stays. */
function place(path: string, bytes: Buffer, mode: number) {
  const file = openSync(path, "wx", mode);
  try {
    fchmodSync(file, mode);
    for (let at = 0; at < bytes.length;) at += writeSync(file, bytes, at);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

const meddled = (path: string) => told(ForestError, "Somebody else has changed the forest while the pass was at work, so nothing of it was put there: {path}", { path });

/**
 * Puts what a pass has brought into the forest, all of it or nothing, also when Solum ends in the middle. What was there and what
 * comes is written down first, in the workspace. No file is written over: the old one is moved aside and looked at there, and the
 * new one goes only where nothing is. So an edit that somebody saves at that moment is seen, and never lost.
 */
export class ForestUndo {
  private readonly dir: string;

  constructor(workspaceDir: string) {
    this.dir = join(workspaceDir, "forest", "undo");
  }

  private get file() { return join(this.dir, "journal.json"); }

  /** Whether something was cut off in the middle and still has to go back. */
  standing(): { real: string } | undefined {
    return existsSync(this.file) ? this.read() : undefined;
  }

  private read(file = this.file): Journal { return JSON.parse(readFileSync(file, "utf8")) as Journal; }

  /** The caller holds the lock of the forest. `done` is called when all of it is in place, and can still throw. */
  put(real: string, copy: string, changes: FileChange[], run: Journal["run"], done: () => void): void {
    if (this.standing()) throw told(ForestError, "An earlier pass was cut off, and its pages have to go back first.");
    this.tidy();
    for (const side of ["before", "after"]) mkdirSync(join(this.dir, side), { recursive: true, mode: 0o700 });
    const made: string[] = [], gone: string[] = [];
    const files = changes.map((change, index) => {
      const { path, before, after } = change;
      if (hashOf(join(real, path)) !== before) throw meddled(path);
      for (const [side, root, hash] of [["before", real, before], ["after", copy, after]] as const) {
        if (hash === null) continue;
        const bytes = readFileSync(join(root, path));
        if (sha256(bytes) !== hash) throw meddled(path);
        writeFileSync(join(this.dir, side, String(index)), bytes, { mode: 0o600, flush: true });
      }
      if (after !== null) for (let folder = dirname(path); folder !== "." && !existsSync(join(real, folder)) && !made.includes(folder); folder = dirname(folder)) made.push(folder);
      else for (let folder = dirname(path); folder !== "." && !existsSync(join(copy, folder)) && !gone.includes(folder); folder = dirname(folder)) gone.push(folder);
      return { ...change, mode: before === null ? 0o600 : statSync(join(real, path)).mode & 0o777 };
    });
    const journal: Journal = { version: 1, id: Date.now().toString(36) + process.pid, real, ino: inodeOf(real), ...(run && { run }), files, made: made.sort(), gone: gone.sort() };
    writeFileSync(this.file + ".new", JSON.stringify(journal), { mode: 0o600, flush: true });
    renameSync(this.file + ".new", this.file);
    sync(this.dir);
    try {
      const aside = join(real, STATE, ASIDE + journal.id);
      mkdirSync(aside, { mode: 0o700 });
      for (const folder of journal.made) mkdirSync(join(real, folder), { recursive: true, mode: 0o700 });
      for (const [index, { path, before, after, mode }] of files.entries()) {
        const target = join(real, path), old = join(aside, String(index));
        if (before !== null) {
          moveAside(target, old, path);
          if (hashOf(old) !== before) { if (!giveBack(old, target)) throw this.keepTheirs(old, path); throw meddled(path); }
        }
        if (after !== null) try { place(target, readFileSync(join(this.dir, "after", String(index))), mode); } catch (error) { throw (error as NodeJS.ErrnoException).code === "EEXIST" ? meddled(path) : error; }
      }
      // Something that had the old file open can have written into it since.
      for (const [index, { path, before, after }] of files.entries()) {
        if (before !== null && hashOf(join(aside, String(index))) !== before) throw this.keepTheirs(join(aside, String(index)), path);
        if (hashOf(join(real, path)) !== after) throw meddled(path);
      }
      for (const folder of [...journal.gone].reverse()) removeEmpty(join(real, folder));
      for (const folder of new Set(files.map(({ path }) => dirname(path)))) if (existsSync(join(real, folder))) sync(join(real, folder));
      done();
    } catch (error) {
      this.takeBack();
      throw error;
    }
    this.end();
  }

  private get over() { return join(this.dir, "over.json"); }

  /** From here on nothing goes back any more. */
  private end() {
    renameSync(this.file, this.over);
    sync(this.dir);
    this.tidy();
  }

  /** Removes the old files that were moved aside, also when the end was cut off right there. */
  tidy(): void {
    if (this.standing()) return;
    if (existsSync(this.over)) {
      const { real, id } = this.read(this.over);
      rmSync(join(real, STATE, ASIDE + id), { recursive: true, force: true });
    }
    rmSync(this.dir, { recursive: true, force: true });
  }

  /** What somebody wrote into a page in the very moment in which it was changed. It is in no other place, so it is kept in the workspace. */
  private keepTheirs(from: string, path: string) {
    const folder = join(dirname(this.dir), "edits"), file = join(folder, `${Date.now()} ${path.replaceAll("/", " - ").slice(-60)}`);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(file, readFileSync(from), { mode: 0o600 });
    return told(ForestError, "Somebody else wrote into {path} at the very moment when the pass was put there, so nothing of it was. What they wrote is in {file}.", { path, file });
  }

  /**
   * Puts everything back as it was before a pass, but for what somebody else has changed since. It can stop anywhere and begin
   * again. The caller holds the lock of the forest. Undefined when nothing stands. `left` are the pages that stay as somebody else has made them.
   */
  takeBack(): { run?: Journal["run"]; left: string[] } | undefined {
    if (!this.standing()) return undefined;
    const { id, real, ino, files, made, gone, run } = this.read();
    if (!this.isHere({ real, ino })) throw told(ForestError, "A pass was cut off in the middle, and the forest is not there to put its pages back: {folder}", { folder: real });
    const aside = join(real, STATE, ASIDE + id), left: string[] = [];
    for (const folder of [aside, ...gone.map((path) => join(real, path))]) mkdirSync(folder, { recursive: true, mode: 0o700 });
    for (const [index, { path, before, after, mode }] of [...files.entries()].reverse()) {
      const target = join(real, path), saved = (side: string) => readFileSync(join(this.dir, side, String(index)));
      const now = hashOf(target);
      if (now === before) continue;
      if (now !== null) {
        // The end of Solum can have cut it off while it was written.
        if (now !== after && !(after !== null && now !== "not a file" && isBeginning(target, saved("after")))) { left.push(path); continue; }
        const ours = join(aside, `back-${index}`);
        rmSync(ours, { force: true });
        moveAside(target, ours, path);
        if (hashOf(ours) !== now) { if (!giveBack(ours, target)) this.keepTheirs(ours, path); left.push(path); continue; }
      }
      if (before === null) continue;
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      try { place(target, saved("before"), mode); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (hashOf(target) !== before) left.push(path);
      }
    }
    for (const folder of [...made].reverse()) removeEmpty(join(real, folder));
    this.end();
    return { ...(run && { run }), left };
  }

  private isHere({ real, ino }: Pick<Journal, "real" | "ino">) {
    try { return realpathSync(real) === real && inodeOf(real) === ino; } catch { return false; }
  }

  /** Gives up on a forest that is not there any more, and keeps what would have gone back in a folder. Returns that folder. */
  setAside(): string | undefined {
    if (!this.standing() || this.isHere(this.read())) return undefined;
    const folder = join(dirname(this.dir), `not-put-back-${Date.now()}`);
    renameSync(this.dir, folder);
    renameSync(join(folder, "journal.json"), join(folder, "files.json"));
    return folder;
  }
}

function removeEmpty(folder: string) {
  try { rmdirSync(folder); } catch { /* Somebody has put something there, or it was not made yet. */ }
}

function moveAside(from: string, to: string, path: string) {
  try { renameSync(from, to); } catch (error) { throw (error as NodeJS.ErrnoException).code === "ENOENT" ? meddled(path) : error; }
}

/** False when something else is there by now. */
function giveBack(from: string, to: string): boolean {
  try {
    linkSync(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    // Not every drive has links.
    writeFileSync(to, readFileSync(from), { flag: "wx" });
  }
  return true;
}

function isBeginning(path: string, bytes: Buffer) {
  const there = readFileSync(path);
  return bytes.subarray(0, there.length).equals(there);
}

/** Copies that a stop has left behind. */
export function sweepCopies(workspaceDir: string): void {
  const folder = join(workspaceDir, "forest");
  if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return;
  for (const entry of readdirSync(folder, { withFileTypes: true })) if (entry.isDirectory() && entry.name.startsWith("pass-")) rmSync(join(folder, entry.name), { recursive: true, force: true });
}
