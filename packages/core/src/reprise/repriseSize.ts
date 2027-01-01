import { lstat, readdir, realpath, stat, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import type { OneDb } from "../db/oneDb.js";
import { told } from "../texts.js";
import type { RepriseSize } from "../types.js";
import { COPY_ROOM, placeOf, ROOM } from "./repriseFiles.js";
import { CAPTURE_TABLES, detectFormat } from "./repriseMigration.js";
import { repriseLibraryAt } from "./repriseVault.js";

type Found = { kind: "pictures" | "recordings" | "movies"; path: string };

const PICTURE = /\.(?:heic|heif|jpe?g|png|gif|webp)$/i, SOUND = /\.(?:m4a|mp4|wav|mp3|ogg|flac)$/i;
const AT_ONCE = 64;

const notThere = (error: unknown) => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/** What a library that is not encrypted says itself. It reads which files there are and how many texts, and none of the texts. */
async function readPlain(library: string, signal?: AbortSignal): Promise<{ screens: number; transcripts: number; files: Found[] }> {
  const source = new DatabaseSync(library, { readOnly: true });
  try {
    const found = { screens: 0, transcripts: 0, files: [] as Found[] };
    let rested = Date.now();
    for (const table of CAPTURE_TABLES) {
      const columns = new Set(source.prepare(`PRAGMA table_info("${table}")`).all().map(({ name }) => String(name).toLowerCase()));
      if (!columns.size) continue;
      if (table !== "moments") {
        found[table === "transcripts" ? "transcripts" : "screens"] += Number(source.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get()!.n);
        continue;
      }
      // Only Reprise itself has files, and names them in this table.
      const column = (name: string) => (columns.has(name) ? `trim("${name}")` : "NULL");
      const rows = source.prepare(`SELECT ${column("kind")} AS kind, ${column("image_path")} AS image, ${column("thumbnail_path")} AS small, ${column("video_path")} AS video FROM moments`);
      for (const { kind, image, small, video } of rows.iterate()) {
        // Years of screens take a while, and the user goes on working.
        if (Date.now() - rested > 30) { await setImmediate(); signal?.throwIfAborted(); rested = Date.now(); }
        const heard = kind === "meeting", path = heard ? video : image || (video && small);
        found[heard ? "transcripts" : "screens"] += 1;
        if (path && columns.has("id")) found.files.push({ kind: heard ? "recordings" : "pictures", path: String(path) });
      }
    }
    return found;
  } catch (error) {
    signal?.throwIfAborted();
    throw (error as NodeJS.ErrnoException).code === "ERR_SQLITE_ERROR" ? told(TypeError, "This library of Reprise is damaged, or it is not one.") : error;
  } finally {
    source.close();
  }
}

/**
 * How much an import would bring, and whether there is room for it. It opens no picture and no recording and needs no key. What it cannot
 * know without one it leaves out: an encrypted library does not say how many texts it has, and its files are told apart by their names.
 */
export async function measureRepriseLibrary({ source, db, signal }: { source: string; db: OneDb; signal?: AbortSignal }): Promise<RepriseSize> {
  const library = await repriseLibraryAt(source);
  const info = await stat(library).catch((error: unknown) => { if (notThere(error)) return null; throw error; });
  if (!info?.isFile()) throw told(TypeError, "No library of Reprise was found there.");
  const format = await detectFormat(library).catch((error: NodeJS.ErrnoException) => {
    throw ["EACCES", "EPERM"].includes(error.code ?? "") ? told(TypeError, "Solum may not read this library. Allow it in the settings of your computer, and try again.") : error;
  }), encrypted = format === "unreadable";
  // SQLCipher writes whole pages, so anything else is not a library.
  if (encrypted && (!info.size || info.size % 4096)) throw told(TypeError, "This library of Reprise is damaged, or it is not one.");
  const root = await realpath(dirname(library));
  const none = () => ({ count: 0, bytes: 0 });
  const size: RepriseSize = {
    encrypted, libraryBytes: info.size, pictures: none(), recordings: none(), movies: none(), here: 0, unread: false,
    needs: { text: 0, files: 0 }, freeBytes: null,
  };
  // An import does not bring these again, also when the user has removed them since.
  // Captures that an import has brought are moments, in their own store (#957); meetings are records. Both count as here.
  const here = new Set([
    ...db.sqlite.prepare("SELECT json_extract(properties, '$.repriseFile') AS path FROM records WHERE id >= 'reprise-' AND id < 'reprise.'").all(),
    ...db.sqlite.prepare("SELECT json_extract(properties, '$.repriseFile') AS path FROM moments WHERE id >= 'reprise-' AND id < 'reprise.'").all(),
  ].map(({ path }) => path));

  const add = async (files: Found[]) => {
    for (let at = 0; at < files.length; at += AT_ONCE) {
      signal?.throwIfAborted();
      await Promise.all(files.slice(at, at + AT_ONCE).map(async ({ kind, path }) => {
        if (here.has(path)) { size.here += 1; return; }
        // By the rules of the import itself, which leaves out what is elsewhere or behind a link.
        const place = kind === "movies" ? join(root, path) : await placeOf(root, kind === "pictures" ? "picture" : "sound", path).catch(() => null);
        const file = place && await lstat(place).catch(() => null);
        if (!file || !file.isFile()) return;
        size[kind].count += 1;
        size[kind].bytes += file.size;
      }));
    }
  };
  const walk = async (folder: string, kindOf: (name: string, all: ReadonlySet<string>) => Found["kind"] | undefined): Promise<void> => {
    signal?.throwIfAborted();
    const entries = await readdir(join(root, folder), { withFileTypes: true }).catch((error: unknown) => {
      // What cannot be looked at is said, and not taken for nothing.
      if (!notThere(error)) size.unread = true;
      return [];
    });
    const names = new Set(entries.map(({ name }) => name.replace(/\.[^.]+$/, "")));
    await add(entries.flatMap((entry) => {
      const kind = entry.isFile() && !entry.name.startsWith(".") && kindOf(entry.name, names);
      return kind ? [{ kind, path: `${folder}/${entry.name}` }] : [];
    }));
    for (const entry of entries) if (entry.isDirectory() && !entry.name.startsWith(".")) await walk(`${folder}/${entry.name}`, kindOf);
  };

  if (format === "sqlite") {
    const { screens, transcripts, files } = await readPlain(library, signal);
    Object.assign(size, { screens, transcripts });
    await add(files);
  } else if (encrypted) {
    // Beside a large picture, the one with this name is the small one of it, which does not come.
    const picture = (name: string, all: ReadonlySet<string>) => {
      const small = /^(.+)-thumb\.[^.]+$/.exec(name);
      return PICTURE.test(name) && !(small && all.has(small[1]!)) ? "pictures" : undefined;
    };
    await walk("captures", picture);
    await walk("imports", (name, all) => picture(name, all) ?? (SOUND.test(name) ? "recordings" : undefined));
    await walk("meetings", (name) => (SOUND.test(name) ? "recordings" : undefined));
  }
  if (format !== "jsonl") await walk("archive", () => "movies");

  // The texts take about as much again in One DB. An encrypted library is also read from a copy, which goes at the end.
  size.needs.text = Math.ceil(info.size * (encrypted ? 1 + COPY_ROOM : 1));
  size.needs.files = size.needs.text + size.pictures.bytes + size.recordings.bytes + ROOM;
  size.freeBytes = await statfs(db.workspaceDir).then(({ bavail, bsize }) => bavail * bsize, () => null);
  return size;
}
