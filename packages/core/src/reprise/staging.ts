import { randomUUID } from "node:crypto";
import { lstatSync, renameSync } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { OneDb } from "../db/oneDb.js";
import { told } from "../texts.js";

/**
 * Where an import keeps what is not a part of the workspace yet: the copy of the library without encryption, and the picture or
 * recording that is coming. An empty file with an id and MARK is there first, and says that Solum made the others with that id. The
 * database cannot say so, because an older one can take its place before the next start.
 */
const FOLDER = ".reprise-import";
const MARK = ".solum-copy", MARKED = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?=\.solum-copy$)/;
const PARTS = [".sqlite", ".part"] as const;
const UPLOADS = "uploads", UPLOADED = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.[a-z0-9]{1,4}$/;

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

/**
 * Only in the same folder as before, only with its mark, and only files. The mark goes last, so that what cannot be removed now is
 * tried again. The folder goes when nothing else is in it.
 */
async function clear({ path, key }: Folder, id: string, db: OneDb): Promise<void> {
  const note = join(path, id + MARK);
  const same = async () => { if ((await folderAt(path))?.key !== key) throw new Error(`${path} is another folder now.`); };
  await same();
  if ((await kindOf(note)) !== "file") throw new Error(`${note} is missing.`);
  // It had come over, but not its place in the database.
  const name = await readFile(note, "utf8");
  if (UPLOADED.test(name) && !db.sqlite.prepare("SELECT 1 FROM attachments WHERE relative_path = ?").get(`${UPLOADS}/${name}`)) {
    const uploads = await folderAt(join(db.workspaceDir, UPLOADS)), file = uploads && join(uploads.path, name);
    if (file && (await kindOf(file)) === "file") await rm(file);
  }
  for (const part of PARTS) {
    const copy = join(path, id + part), kind = await kindOf(copy);
    if (kind === "other") throw new Error(`${copy} is not a file any more.`);
    await same();
    if (kind) await rm(copy);
  }
  await rm(note);
  await rmdir(path).catch(() => undefined);
}

export interface Staging {
  /** Neither is there yet. */
  readonly library: string;
  readonly part: string;
  /** Brings the finished `part` into the uploads, inside the caller's transaction and as its last step. `name` is its new name there. */
  settle(name: string): void;
  /** To be called before the transaction. */
  announce(name: string): Promise<void>;
  /** Removes what is left. */
  end(): Promise<void>;
}

/** The mark is on the disk before anything else is made, also when the power goes. */
export async function openStaging(db: OneDb): Promise<Staging> {
  const dir = join(db.workspaceDir, FOLDER), id = randomUUID(), note = join(dir, id + MARK), part = `${join(dir, id)}.part`;
  await mkdir(dir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
  const folder = await folderAt(dir).catch(() => undefined);
  if (!folder || folder.mode & 0o077) throw told(Error, "Solum needs {path} for the import, but something else is there. Move it away and try again.", { path: dir });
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
  let into: Folder | undefined;
  return {
    library: `${join(dir, id)}.sqlite`,
    part,
    async announce(name) {
      if (!into) {
        await mkdir(uploads, { recursive: true });
        into = await folderAt(uploads);
      }
      await writeFile(note, name);
    },
    settle(name) {
      const now = lstatSync(uploads, { bigint: true });
      if (!now.isDirectory() || `${now.dev} ${now.ino}` !== into?.key) throw new Error(`${uploads} is another folder now.`);
      renameSync(part, join(uploads, name));
    },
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
