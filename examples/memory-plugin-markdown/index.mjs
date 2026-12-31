// A memory plugin that keeps every page as a Markdown file in a folder you already have
// (Obsidian, Logseq, a git notes repo, ...). Copy this folder somewhere and edit config.json:
// set "folder" to the absolute path of your notes folder. Leave it empty to keep pages in
// Solum's own workspace data folder (<dataDir>/notes). The one that comes with Solum needs no copy: Solum asks for the folder.
import { isUtf8 } from "node:buffer";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, realpath, rename, rm, stat, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));

/** Turns "there is no such file" into `value`. Everything else that goes wrong stays an error. */
const ifMissing = (value) => (error) => {
  if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return value;
  throw error;
};

async function configuredFolder(chosen) {
  if (chosen !== undefined) return chosen;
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

/** Puts a file in the place of another. Windows refuses that while a program has the other one open, such as one that searches the notes. */
async function replace(from, to) {
  for (const until = Date.now() + 5000; ;) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(error?.code) || Date.now() > until) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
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

function isPage(path) {
  try {
    return !!checkPath(path);
  } catch {
    return false;
  }
}

/**
 * The access rules of a file beyond its mode (an ACL), as `ls` shows them, or "" when it has none. Windows is left out: there
 * a replaced note has the rules of its folder.
 */
async function rulesOf(file) {
  if (process.platform === "win32") return "";
  const mac = process.platform === "darwin";
  const { stdout } = await promisify(execFile)(mac ? "/bin/ls" : "ls", [mac ? "-lde" : "-ld", file], { env: { ...process.env, LC_ALL: "C" } });
  // The Mac lists the rules below the file, one a line. Elsewhere there is only a "+" behind the mode, so two of those are not
  // known to be the same.
  if (mac) return stdout.split("\n").filter((line) => /^ *\d+: /.test(line)).join("\n");
  return stdout[10] === "+" ? `+ ${file}` : "";
}

/** Whether `next` can be read and written by exactly those who can read and write `note`. */
async function sameAccess(note, next) {
  const [a, b] = await Promise.all([stat(note), stat(next)]);
  if (a.uid !== b.uid || a.gid !== b.gid || (a.mode & 0o777) !== (b.mode & 0o777)) return false;
  const [rules, others] = await Promise.all([rulesOf(note), rulesOf(next)]);
  return rules === others;
}

async function keepsAccess(note, next, path) {
  if (!(await sameAccess(note, next))) throw new Error(`Who may open this note cannot be kept, so it is not changed: ${path}`);
}

/** So that a new name lasts through a power cut too. Not every system can do that for a folder. */
async function syncFolder(dir) {
  const handle = await open(dir, "r").catch(() => undefined);
  await handle?.sync().catch(() => {});
  await handle?.close();
}

async function checkFolder(folder) {
  const info = await stat(folder).catch(ifMissing(undefined));
  if (!info?.isDirectory()) throw new Error(`The notes folder is not there: ${folder}`);
}

/** @type {import("@solum/core").CreateMemoryStore} */
export default async function createStore({ dataDir, folder: chosen }) {
  const configured = await configuredFolder(chosen);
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
      else if (entry.isFile() && isPage(rel)) pages.push(rel); // no name that the other calls refuse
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
          // While it is still empty: nobody else may read the new text, not even for a moment.
          if (old) {
            // Only an administrator can give a file to someone else, and only to a group of their own can others.
            const made = await file.stat();
            if (made.uid !== old.uid || made.gid !== old.gid) await file.chown(old.uid, old.gid).catch(() => {});
            await file.chmod(old.mode & 0o777);
            await keepsAccess(target, temporary, path);
          }
          await file.writeFile(content, "utf8");
          await file.sync();
        } finally {
          await file.close();
        }
        // Once more, because the rules of either can have changed meanwhile.
        if (old) await keepsAccess(target, temporary, path);
        await replace(temporary, target);
        await syncFolder(dirname(target));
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
