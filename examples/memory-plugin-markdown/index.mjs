// A memory plugin that keeps every page as a Markdown file in a folder you already have
// (Obsidian, Logseq, a git notes repo, ...). Copy this folder somewhere and edit config.json:
// set "folder" to the absolute path of your notes folder. Leave it empty to keep pages in
// Solum's own workspace data folder (<dataDir>/notes).
import { lstat, mkdir, readdir, readFile, realpath, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

async function configuredFolder() {
  const text = await readFile(join(here, "config.json"), "utf8").catch(() => "");
  if (!text.trim()) return "";
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TypeError("config.json is not valid JSON.");
  }
  const folder = parsed?.folder;
  if (folder === undefined || folder === null || folder === "") return "";
  if (typeof folder !== "string" || !isAbsolute(folder)) {
    throw new TypeError('config.json: "folder" must be an absolute path, or empty to use Solum\'s workspace data folder.');
  }
  return folder;
}

/** Only relative POSIX .md paths inside the folder are pages. */
function checkPath(path) {
  if (typeof path !== "string" || !path || path.includes("\0") || path.includes("\\") || path.startsWith("/") || !path.endsWith(".md")) {
    throw new TypeError(`Not a page path: ${String(path)}`);
  }
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) throw new TypeError(`Not a page path: ${path}`);
  return parts;
}

/** @type {import("@solum/core").CreateMemoryStore} */
export default async function createStore({ dataDir }) {
  const folder = (await configuredFolder()) || join(dataDir, "notes");
  await mkdir(folder, { recursive: true });
  // The physical folder, so a symbolic link at its top cannot lead outside later.
  const root = await realpath(folder);

  async function targetOf(path) {
    const parts = checkPath(path);
    const target = resolve(root, ...parts);
    const rel = relative(root, target);
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) throw new TypeError(`Page path leaves the notes folder: ${path}`);
    // Refuse a symbolic link on the way, so a page cannot point outside the folder.
    let current = root;
    for (const part of parts) {
      current = join(current, part);
      const info = await lstat(current).catch((error) => (error?.code === "ENOENT" ? null : Promise.reject(error)));
      if (!info) break;
      if (info.isSymbolicLink()) throw new TypeError(`Page path uses a symbolic link: ${path}`);
    }
    return target;
  }

  async function walk(dir, prefix) {
    const entries = await readdir(dir, { withFileTypes: true });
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
      return readFile(target, "utf8").catch((error) => {
        if (error?.code === "ENOENT") return null;
        throw error;
      });
    },
    async write(path, content) {
      const target = await targetOf(path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    },
    async remove(path) {
      const target = await targetOf(path);
      await unlink(target).catch((error) => {
        if (error?.code !== "ENOENT") throw error;
      });
    },
    updatedAt: async (path) => {
      const target = await targetOf(path);
      const info = await stat(target);
      return info.mtime.toISOString();
    },
  };
}
