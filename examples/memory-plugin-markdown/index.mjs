// A memory plugin that keeps every page as a Markdown file in a folder you already have
// (Obsidian, Logseq, a git notes repo, ...). Copy this folder somewhere and edit config.json:
// set "folder" to the absolute path of your notes folder. Leave it empty to keep pages in
// Solum's own workspace data folder (<dataDir>/notes).
import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

/** Turns "there is no such file" into `value`. Everything else that goes wrong stays an error. */
const ifMissing = (value) => (error) => {
  if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return value;
  throw error;
};

async function configuredFolder() {
  // A config.json that is there but cannot be read must not lead to another folder without a word.
  const text = await readFile(join(here, "config.json"), "utf8").catch(ifMissing(""));
  if (!text.trim()) return "";
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TypeError("config.json is not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError('config.json must look like { "folder": "/path/to/notes" }.');
  const { folder } = parsed;
  if (folder === undefined || folder === null || folder === "") return "";
  if (typeof folder !== "string" || !isAbsolute(folder)) {
    throw new TypeError('config.json: "folder" must be an absolute path, or empty to use Solum\'s workspace data folder.');
  }
  return folder;
}

/** Only relative POSIX .md paths inside the folder are pages, and nothing hidden, such as .git or .obsidian. */
function checkPath(path) {
  if (typeof path !== "string" || !path || path.includes("\0") || path.includes("\\") || path.startsWith("/") || !path.endsWith(".md")) {
    throw new TypeError(`Not a page path: ${String(path)}`);
  }
  const parts = path.split("/");
  // "." and ".." start with a dot too.
  if (parts.some((part) => !part || part.startsWith("."))) throw new TypeError(`Not a page path: ${path}`);
  return parts;
}

async function checkFolder(folder) {
  const info = await stat(folder).catch(ifMissing(undefined));
  if (!info?.isDirectory()) throw new Error(`The notes folder is not there: ${folder}`);
}

/** @type {import("@solum/core").CreateMemoryStore} */
export default async function createStore({ dataDir }) {
  const configured = await configuredFolder();
  const folder = configured || join(dataDir, "notes");
  if (!configured) await mkdir(folder, { recursive: true });
  // Never made when it is missing: a typing mistake or a disk that is not connected would look like an empty memory.
  await checkFolder(folder);
  // The physical folder, so a symbolic link at its top cannot lead outside later.
  const root = await realpath(folder);

  async function targetOf(path) {
    const parts = checkPath(path);
    await checkFolder(root);
    const target = resolve(root, ...parts);
    const rel = relative(root, target);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new TypeError(`Page path leaves the notes folder: ${path}`);
    // Refuse a symbolic link on the way, so a page cannot point outside the folder.
    let current = root;
    for (const part of parts) {
      current = join(current, part);
      const info = await lstat(current).catch(ifMissing(undefined));
      if (!info) break;
      if (info.isSymbolicLink()) throw new TypeError(`Page path uses a symbolic link: ${path}`);
    }
    return target;
  }

  async function walk(dir, prefix) {
    // A folder inside may go away while this runs. The notes folder itself may not.
    const entries = await readdir(dir, { withFileTypes: true }).catch(prefix ? ifMissing([]) : undefined);
    const pages = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue; // .git, .obsidian, hidden files
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) pages.push(...(await walk(join(dir, entry.name), rel)));
      else if (entry.isFile() && entry.name.endsWith(".md")) pages.push(rel);
    }
    return pages;
  }

  return {
    list: async () => (await walk(root, "")).sort(),
    read: async (path) => {
      const target = await targetOf(path);
      return readFile(target, "utf8").catch(ifMissing(null));
    },
    async write(path, content) {
      const target = await targetOf(path);
      const old = await stat(target).catch(ifMissing(undefined));
      if (old && !(old.mode & 0o222)) throw new Error(`This note is read-only: ${path}`);
      if (old && !isUtf8(await readFile(target))) throw new Error(`This note is not UTF-8 text, so writing it would damage it: ${path}`);
      await mkdir(dirname(target), { recursive: true });
      // Written beside the note and then put in its place, so a reader or a crash never meets half a note.
      // The name starts with a dot, so neither this plugin nor most note apps list it.
      const temporary = join(dirname(target), `.solum-${randomUUID()}.tmp`);
      try {
        const file = await open(temporary, "wx", 0o600);
        try {
          await file.writeFile(content, "utf8");
          // A new note is for its owner only. One that was there keeps who may read and write it.
          if (old) await file.chmod(old.mode & 0o777);
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(temporary, target);
      } finally {
        await rm(temporary, { force: true });
      }
    },
    async remove(path) {
      const target = await targetOf(path);
      await unlink(target).catch(ifMissing(undefined));
    },
    updatedAt: async (path) => {
      const target = await targetOf(path);
      const info = await stat(target);
      return info.mtime.toISOString();
    },
  };
}
