import { randomUUID } from "node:crypto";
import { constants, lstatSync } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { attachmentPaths, DATABASE } from "../backup/backup.js";
import type { OneDb } from "../db/oneDb.js";
import { told } from "../texts.js";
import { replaceFileSync } from "../replaceFile.js";
import { openPlain } from "../openPlain.js";

/**
 * Where an import keeps what is not a part of the workspace yet: the copy of the library or of a movie without encryption, and the
 * picture or recording that is coming. A file with an id and MARK is there first, and says that Solum made the others with that id. The
 * database cannot say so, because an older one can take its place before the next start.
 */
const FOLDER = ".reprise-import";
const MOVIE = ".mp4";
const MARK = ".solum-copy", MARKED = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?=\.solum-copy$)/;
const UPLOADS = "uploads", SET_ASIDE = /^before-restore-[\d_-]+$/;
/** What the mark says while a file is between two places: its new name, its device and its inode. */
const ANNOUNCED = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.[a-z0-9]{1,4}) (\d+ \d+)$/;

/** With what tells it from another folder that takes its place. */
interface Folder {
  path: string;
  key: string;
}

/** Nothing when it is not there. A link is not a folder. */
async function folderAt(path: string): Promise<(Folder & { mode: number }) | undefined> {
  const found = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; });
  if (!found) return undefined;
  if (!found.isDirectory()) throw new Error(`${path} is not a folder.`);
  return { path, key: `${found.dev} ${found.ino}`, mode: Number(found.mode) };
}

async function kindOf(path: string): Promise<"file" | "other" | undefined> {
  try {
    return (await lstat(path)).isFile() ? "file" : "other";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function requireSame({ path, key }: Folder): Promise<void> {
  if ((await folderAt(path))?.key !== key) throw new Error(`${path} is another folder now.`);
}

/** Exactly this file, also after it was moved: a name alone could be a file of somebody else. */
const isAt = async (path: string, key: string) => {
  const found = await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; });
  return !!found?.isFile() && `${found.dev} ${found.ino}` === key;
};

/** Also for a record in the trash, which keeps its files. */
const isListed = (sqlite: DatabaseSync, name: string) => attachmentPaths(sqlite).includes(`${UPLOADS}/${name}`);

/** The workspace, and what a restore has set aside since. Each has uploads and a database that belong together. */
async function* homes(db: OneDb): AsyncGenerator<{ dir: string; listed(name: string): boolean }> {
  yield { dir: db.workspaceDir, listed: (name) => isListed(db.sqlite, name) };
  for (const entry of await readdir(db.workspaceDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !SET_ASIDE.test(entry.name)) continue;
    const dir = join(db.workspaceDir, entry.name);
    yield {
      dir,
      listed(name) {
        const sqlite = new DatabaseSync(join(dir, DATABASE), { readOnly: true });
        try {
          return isListed(sqlite, name);
        } finally {
          sqlite.close();
        }
      },
    };
  }
}

/** Removes a file that was on its way: from the folder of the import, or from the uploads when no record got it. */
async function removeFile(folder: Folder, id: string, db: OneDb): Promise<void> {
  const note = join(folder.path, id + MARK), part = join(folder.path, `${id}.part`);
  await requireSame(folder);
  if ((await kindOf(note)) !== "file") throw new Error(`${note} is missing.`);
  const text = await readFile(note, "utf8"), [, name, key] = ANNOUNCED.exec(text) ?? [];
  const kind = await kindOf(part);
  if (kind === "other") throw new Error(`${part} is not a file any more.`);
  if (kind) {
    await requireSame(folder);
    await rm(part);
  } else if (name && key) {
    let found = false;
    for await (const { dir, listed } of homes(db)) {
      const uploads = await folderAt(join(dir, UPLOADS)).catch(() => undefined), file = uploads && join(uploads.path, name);
      if (!uploads || !file || !(await isAt(file, key))) continue;
      found = true;
      if (listed(name)) break;
      await requireSame(uploads);
      if (await isAt(file, key)) await rm(file);
      break;
    }
    // It has no record and is somewhere else now, so the mark stays.
    if (!found) throw new Error(`${name} is not where the import has put it.`);
  }
  await writeNote(folder, id, "");
}

/** Of the library or of a movie, without encryption. */
async function removeCopy(folder: Folder, name: string): Promise<void> {
  const copy = join(folder.path, name), kind = await kindOf(copy);
  if (kind === "other") throw new Error(`${copy} is not a file any more.`);
  await requireSame(folder);
  if (kind) await rm(copy);
}

async function writeNote(folder: Folder, id: string, text: string, { sync = true } = {}): Promise<void> {
  await requireSame(folder);
  const file = await openPlain(join(folder.path, id + MARK), constants.O_WRONLY);
  try {
    await file.truncate();
    await file.write(text, 0);
    if (sync) await file.sync();
  } finally {
    await file.close();
  }
}

/**
 * Only in the same folder as before, only with its mark, and only files. The mark goes last, so that what cannot be removed now is
 * tried again. The folder goes when nothing else is in it.
 */
async function clear(folder: Folder, id: string, db: OneDb): Promise<void> {
  await removeFile(folder, id, db);
  for (const name of [`${id}.sqlite`, id + MOVIE]) await removeCopy(folder, name);
  await rm(join(folder.path, id + MARK));
  await rmdir(folder.path).catch(() => undefined);
}

export interface Staging {
  /** None is there yet. */
  readonly library: string;
  readonly part: string;
  readonly movie: string;
  /** Notes which file will get which name in the uploads. To be called with the finished `part`, before the transaction that lists it. */
  announce(name: string): Promise<void>;
  /** Moves it there, as the last step of that transaction. */
  settle(name: string): void;
  /** After that transaction: it belongs to its record now. */
  arrived(): Promise<void>;
  /** Instead of that: removes the file, wherever it has come to. */
  discard(): Promise<void>;
  /** Removes the movie, to make room for the next one. */
  dropMovie(): Promise<void>;
  /** Removes what is left. */
  end(): Promise<void>;
}

/** The mark is on the disk before anything else is made, also when the power goes. */
export async function openStaging(db: OneDb): Promise<Staging> {
  const dir = join(db.workspaceDir, FOLDER), id = randomUUID(), note = join(dir, id + MARK), part = `${join(dir, id)}.part`;
  await mkdir(dir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
  const folder = await folderAt(dir).catch(() => undefined);
  // Windows has no such modes.
  if (!folder || (process.platform !== "win32" && folder.mode & 0o077)) throw told(Error, "Solum needs {path} for the import, but something else is there. Move it away and try again.", { path: dir });
  const file = await open(note, "wx", 0o600);
  try {
    await file.sync();
  } finally {
    await file.close();
  }
  // Not every system can do this with a folder.
  const handle = await open(dir, "r").catch(() => undefined);
  await handle?.sync().catch(() => undefined);
  await handle?.close();

  const uploads = join(db.workspaceDir, UPLOADS);
  let into: Folder | undefined, announced: string | undefined;
  return {
    library: `${join(dir, id)}.sqlite`,
    part,
    movie: join(dir, id + MOVIE),
    async announce(name) {
      if (!into) {
        await mkdir(uploads, { recursive: true });
        into = await folderAt(uploads);
      }
      const { dev, ino } = await lstat(part, { bigint: true });
      announced = `${dev} ${ino}`;
      await writeNote(folder, id, `${name} ${announced}`);
    },
    settle(name) {
      for (const [path, key] of [[dir, folder.key], [uploads, into?.key]] as const) {
        const now = lstatSync(path, { bigint: true });
        if (!now.isDirectory() || `${now.dev} ${now.ino}` !== key) throw new Error(`${path} is another folder now.`);
      }
      const file = lstatSync(part, { bigint: true }), target = join(uploads, name);
      if (!file.isFile() || `${file.dev} ${file.ino}` !== announced) throw new Error(`${part} is another file now.`);
      if (lstatSync(target, { throwIfNoEntry: false })) throw new Error(`${target} is there already.`);
      replaceFileSync(part, target);
    },
    // When this is lost with the power, the next start finds that a record has the file.
    arrived: () => writeNote(folder, id, "", { sync: false }),
    discard: () => removeFile(folder, id, db),
    dropMovie: () => removeCopy(folder, id + MOVIE),
    end: () => clear(folder, id, db).catch((cause: unknown) => {
      const error = told(Error, "Solum could not remove the copy without encryption that it made in {path} for this import. It tries again when it starts the next time.", { path: dir });
      throw Object.assign(error, { cause });
    }),
  };
}

/** For the start: what is still there when Solum was stopped in the middle. Nothing may be importing. Returns how many are left. */
export async function clearStaging(db: OneDb): Promise<number> {
  const dir = join(db.workspaceDir, FOLDER);
  let left = 0;
  try {
    const folder = await folderAt(dir);
    if (!folder) return 0;
    for (const name of await readdir(dir)) {
      const [id] = MARKED.exec(name) ?? [];
      if (!id || (await kindOf(join(dir, name))) !== "file") continue;
      await clear(folder, id, db).catch((error: Error) => {
        left++;
        console.error(`What an import from Reprise had left without encryption could not be removed yet: ${error.message}`);
      });
    }
  } catch (error) {
    left++;
    console.error(`${dir} could not be checked for what an import has left: ${(error as Error).message}`);
  }
  return left;
}
