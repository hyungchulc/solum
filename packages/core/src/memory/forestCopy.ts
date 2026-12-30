import { createHash } from "node:crypto";
import {
  closeSync, constants, existsSync, fchmodSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync, writeSync,
} from "node:fs";
import { chmod, copyFile, lstat, mkdir, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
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
  if (info.isSymbolicLink()) throw linked(path);
  if (info.isFile()) yield path;
  else if (info.isDirectory()) {
    await folder(path);
    for (const name of (await readdir(join(root, path))).sort()) yield* filesIn(root, `${path}/${name}`, folder);
  }
}

const linked = (path: string) => told(ForestError, "There is a link in the forest, and Solum does not follow links there: {path}", { path });

/** Whether a folder on the way to it is a link by now, so that it would be somewhere else. */
function throughLink(root: string, path: string): boolean {
  const parts = path.split("/");
  for (let depth = 1; depth < parts.length; depth++) {
    const info = lstatSync(join(root, ...parts.slice(0, depth)), { throwIfNoEntry: false });
    if (!info?.isDirectory()) return !!info?.isSymbolicLink();
  }
  return false;
}

/** Copies what a pass works with. The caller holds the lock of the forest, so no command of it is in the middle of something. */
export async function copyForest(from: string, to: string, check: () => void): Promise<void> {
  if (throughLink(from, REGISTRY)) throw linked(STATE);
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
  if (throughLink(root, REGISTRY)) throw linked(STATE);
  for (const part of COPIED) {
    if (!all && ONLY_READ.includes(part)) continue;
    for await (const path of filesIn(root, part)) found.set(path, sha256(await readFile(join(root, path))));
  }
  return found;
}

/** The same without what is only read. */
export const writable = (all: Snapshot): Snapshot => new Map([...all].filter(([path]) => !ONLY_READ.some((part) => under(path, part))));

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

const isBook = (path: string) => GROWING.includes(path);
export const isRegistry = (path: string) => path === REGISTRY;
/** Whether a change is of one page by itself: nothing was taken out, moved or put into the archive with it. */
export const isPlain = ({ path, after }: FileChange) => !isBook(path) && !path.startsWith(ARCHIVE) && after !== null;

/** Puts one file somewhere, or takes it away with the folders that are empty then. The forest finds fault with an empty one. */
async function setFile(root: string, path: string, bytes: Buffer | null) {
  const target = join(root, path);
  if (bytes) {
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    return writeFile(target, bytes, { mode: 0o600 });
  }
  await rm(target, { force: true });
  for (let folder = dirname(path); folder.includes("/"); folder = dirname(folder)) try { await rmdir(join(root, folder)); } catch { break; }
}

/** The copy that a pass works on. It can go back to what was whole, and takes in what others have changed in the forest meanwhile. */
export class PassCopy {
  /** The copy with everything as it was before the model began, and what the forest itself was when that was copied. */
  private constructor(readonly root: string, private readonly origin: string, public start: Snapshot, public books: Buffer[], public base: Snapshot) {}
  private whole?: Map<string, Buffer | null>;

  /** `base` is of the forest. The commands that Solum has run in the copy since can have changed some of it already. */
  static async of(root: string, origin: string, base: Snapshot): Promise<PassCopy> {
    const start = await snapshot(root, { all: true });
    for (const path of writable(start).keys()) {
      await mkdir(dirname(join(origin, path)), { recursive: true, mode: 0o700 });
      await copyFile(join(root, path), join(origin, path), constants.COPYFILE_FICLONE);
    }
    return new PassCopy(root, origin, start, await booksOf(root), base);
  }

  /** What was changed in the copy since the model began. */
  async changes(): Promise<FileChange[]> { return changesBetween(writable(this.start), await snapshot(this.root)); }

  private read(root: string, path: string) { return readFile(join(root, path)).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; }); }

  /** Everything up to now is whole. */
  async keep(): Promise<void> {
    this.whole = new Map(await Promise.all((await this.changes()).map(async ({ path }) => [path, await this.read(this.root, path)] as const)));
  }

  /** Takes away what came after that. False when nothing was ever whole. */
  async backToWhole(): Promise<boolean> {
    for (const { path } of await this.changes()) if (!this.whole?.has(path)) await this.drop([path]);
    for (const [path, bytes] of this.whole ?? []) await setFile(this.root, path, bytes);
    return this.whole !== undefined;
  }

  async drop(paths: string[]): Promise<void> {
    for (const path of paths) await setFile(this.root, path, await this.read(this.origin, path));
  }

  /**
   * Takes in what others have changed in the forest, which is `now`. The caller holds its lock. Where both have changed a page, theirs
   * stands. The books of the forest only grow, so both have their lines in them. Gives the paths that both have changed.
   */
  async takeIn(real: string, now: Snapshot, ours: FileChange[]): Promise<{ theirs: string[]; both: string[] }> {
    const both: string[] = [], theirs = changesBetween(this.base, now);
    for (const { path } of theirs) {
      const bytes = await this.read(real, path), mine = ours.some((change) => change.path === path);
      if (mine && isBook(path) && bytes) {
        const added = (await this.read(this.root, path))!.subarray((await this.read(this.origin, path))?.length ?? 0);
        await setFile(this.root, path, Buffer.concat([bytes, added]));
      } else {
        if (mine) both.push(path);
        await setFile(this.root, path, bytes);
      }
      await setFile(this.origin, path, bytes);
      if (bytes) this.start.set(path, sha256(bytes)); else this.start.delete(path);
    }
    this.books = await booksOf(this.origin);
    this.base = now;
    return { theirs: theirs.map(({ path }) => path), both };
  }
}

/** The step in its run. `before` is what the earlier parts of the same pass have brought, which stays when this one goes back. */
export interface PassRun { runId: string; position: number; before?: { summary: string; metrics: object; log?: string; pages?: object[] } }

interface Journal {
  version: 1;
  id: string;
  /** The forest, without links, and the number that its drive knows it by. */
  real: string;
  ino: number;
  /** Of the step in the run, whose state says otherwise when all of it is taken back. */
  run?: PassRun;
  files: (FileChange & { mode: number })[];
  /** Folders that were not there before. */
  made: string[];
  /** Folders that go with the last page in them, as in the copy. The forest finds fault with an empty one. */
  gone: string[];
}

/** What had to go somewhere: `theirs` is what somebody else wrote, and otherwise it is the page from before the pass. */
export interface KeptAside { path: string; file: string; theirs: boolean }
export interface TakenBack {
  run?: Journal["run"];
  /** Pages that somebody else has changed since, and that stay like that. */
  left: string[];
  kept: KeptAside[];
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
      if (throughLink(real, path)) throw linked(path);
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
          if (hashOf(old) !== before) { giveBack(old, target); throw meddled(path); }
        }
        if (after !== null) try { place(target, readFileSync(join(this.dir, "after", String(index))), mode); } catch (error) { throw (error as NodeJS.ErrnoException).code === "EEXIST" ? meddled(path) : error; }
      }
      // Something that had the old file open can have written into it since.
      for (const [index, { path, before, after }] of files.entries()) {
        if (before !== null && hashOf(join(aside, String(index))) !== before) throw meddled(path);
        if (hashOf(join(real, path)) !== after) throw meddled(path);
      }
      for (const folder of [...journal.gone].reverse()) removeEmpty(join(real, folder));
      for (const folder of new Set(files.map(({ path }) => dirname(path)))) if (existsSync(join(real, folder))) sync(join(real, folder));
      done();
    } catch (error) {
      const theirs = this.takeBack()!.kept.find((one) => one.theirs);
      throw theirs ? told(ForestError, "Somebody else wrote into {path} at the very moment when the pass was put there, so nothing of it was. What they wrote is in {file}.", { path: theirs.path, file: theirs.file }) : error;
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

  /** Where everything stays that had to go somewhere. Nobody but the user empties it. */
  private get kept() { return join(dirname(this.dir), "kept"); }

  keptIn(): string | undefined { return existsSync(this.kept) ? this.kept : undefined; }

  /**
   * Puts everything back as it was before a pass, but for what somebody else has changed since. It can stop anywhere and begin
   * again. The caller holds the lock of the forest. Undefined when nothing stands. Whatever would be in no other place after that
   * is kept in the workspace.
   */
  takeBack(): TakenBack | undefined {
    if (!this.standing()) return undefined;
    const { id, real, ino, files, made, gone, run } = this.read();
    if (!this.isHere({ real, ino })) throw told(ForestError, "A pass was cut off in the middle, and the forest is not there to put its pages back: {folder}", { folder: real });
    const aside = join(real, STATE, ASIDE + id), left: string[] = [], kept: KeptAside[] = [];
    const keep = (path: string, index: number, bytes: Buffer, theirs: boolean) => {
      const file = join(this.kept, `${id}-${index}-${theirs ? "theirs" : "before"} ${path.replaceAll("/", " - ").slice(-60)}`);
      mkdirSync(this.kept, { recursive: true, mode: 0o700 });
      writeFileSync(file, bytes, { mode: 0o600, flush: true });
      kept.push({ path, file, theirs });
    };
    mkdirSync(aside, { recursive: true, mode: 0o700 });
    for (const [index, { path, before, after, mode }] of [...files.entries()].reverse()) {
      const target = join(real, path), old = join(aside, String(index)), ours = join(aside, `back-${index}`), saved = (side: string) => readFileSync(join(this.dir, side, String(index)));
      // The end of Solum can have cut it off while it was written.
      const isOurs = (file: string, now: string) => now === after || (after !== null && now !== "not a file" && isBeginning(file, saved("after")));
      const lost = (file: string, isKnown: (now: string) => boolean) => {
        const now = hashOf(file);
        if (now !== null && now !== "not a file" && !isKnown(now) && now !== hashOf(target)) keep(path, index, readFileSync(file), true);
      };
      const leave = () => {
        left.push(path);
        // The pass had taken it away, so nobody else has it.
        if (before !== null && hashOf(old) === before) keep(path, index, saved("before"), false);
      };
      // Something that had a file open can have written into it after it was moved aside.
      lost(old, (now) => now === before);
      lost(ours, (now) => isOurs(ours, now));
      if (throughLink(real, path)) { leave(); continue; }
      const now = hashOf(target);
      if (now === before) continue;
      if (now !== null) {
        if (!isOurs(target, now)) { leave(); continue; }
        rmSync(ours, { force: true });
        moveAside(target, ours, path);
        if (hashOf(ours) !== now) { giveBack(ours, target); lost(ours, (then) => isOurs(ours, then)); leave(); continue; }
      }
      if (before === null) continue;
      try {
        mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
        place(target, saved("before"), mode);
      } catch (error) {
        if (!["EEXIST", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code!)) throw error;
        if (hashOf(target) !== before) leave();
      }
    }
    for (const folder of [...made].reverse()) if (!throughLink(real, folder)) removeEmpty(join(real, folder));
    this.end();
    return { ...(run && { run }), left, kept };
  }

  private isHere({ real, ino }: Pick<Journal, "real" | "ino">) {
    try { return realpathSync(real) === real && inodeOf(real) === ino; } catch { return false; }
  }

  /** Gives up on a forest that is not there any more, and keeps what would have gone back in a folder. Returns that folder. */
  setAside(): string | undefined {
    if (!this.standing() || this.isHere(this.read())) return undefined;
    const folder = join(this.kept, `not-put-back-${Date.now()}`);
    mkdirSync(this.kept, { recursive: true, mode: 0o700 });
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
