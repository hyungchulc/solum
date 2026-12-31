import { type Stats, closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readdirSync, readSync, realpathSync, statSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, parse, relative, sep } from "node:path";

/** Known installer/version-manager locations, without running login shell startup files. */
const FOLDERS = [
  "Library/Application Support/fnm/aliases/default/bin", ".local/share/fnm/aliases/default/bin", ".fnm/aliases/default/bin",
  ".asdf/shims", ".asdf/bin", ".local/share/mise/shims", ".nodenv/shims", ".pyenv/shims", ".volta/bin",
  ".npm-global/bin", "Library/pnpm", "Library/pnpm/bin", ".local/share/pnpm", ".local/share/pnpm/bin", ".bun/bin", ".deno/bin", ".claude/local", ".opencode/bin",
];
/** The other places where the app looks, and the ones of every system. */
const HOME_FOLDERS = [".local/bin", ".grok/bin", ".cargo/bin", "bin"];
const SYSTEM_FOLDERS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin", "/snap/bin"];
const NVM = [".nvm", ".config/nvm"];
/** Where `pip install --user` puts programs on a Mac: one folder for each Python. */
const PYTHON = "Library/Python", PYTHON_VERSION = /^3\.\d{1,2}$/;
const VERSION = /^v(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;
const PREFIX = /^v?\d{1,6}(?:\.\d{1,6}){0,2}$/;
const ALIAS = /^[\w*-][\w.*-]*(?:\/[\w*-][\w.*-]*)?$/;
const MAX_ALIAS_BYTES = 4096, MAX_VERSIONS = 2048, MAX_ALIASES = 5;

/** A canonical directory inside the given root, not an arbitrary mounted/linked directory. */
function within(root: string, path: string): boolean {
  const part = relative(root, path);
  return !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep);
}
function directory(root: string, path: string): string | undefined {
  if (!isAbsolute(path) || path.includes(delimiter)) return undefined;
  try {
    const real = realpathSync(path);
    return within(root, real) && !real.includes(delimiter) && statSync(real).isDirectory() ? real : undefined;
  } catch { return undefined; }
}

type AliasRead = { kind: "value"; text: string } | { kind: "absent" } | { kind: "unsafe" };
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.nlink === b.nlink &&
  a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;

/** Read only a tiny ordinary alias file. A missing default is different from an unsafe or unresolved default.
 * No symlink file, FIFO, device or unbounded read; O_NONBLOCK closes the stat/open FIFO race.
 * This is local install discovery; same-user concurrent parent-directory replacement is not a security boundary.
 */
function readAlias(root: string, name: string): AliasRead {
  if (!ALIAS.test(name)) return { kind: "unsafe" };
  const requested = join(root, "alias", name);
  let fd: number | undefined, sawFile = false;
  try {
    let parent: string;
    try { parent = realpathSync(dirname(requested)); } catch (error) {
      if (!absent(error)) return { kind: "unsafe" };
      // A broken directory symlink is not an absent default.
      try { lstatSync(dirname(requested)); return { kind: "unsafe" }; }
      catch (missing) { return { kind: absent(missing) ? "absent" : "unsafe" }; }
    }
    if (parent !== dirname(requested) || !within(root, parent) || !statSync(parent).isDirectory()) return { kind: "unsafe" };
    const path = join(parent, basename(requested));
    const before = lstatSync(path);
    sawFile = true;
    if (!before.isFile() || before.nlink !== 1 || before.size > MAX_ALIAS_BYTES ||
        typeof constants.O_NOFOLLOW !== "number" || typeof constants.O_NONBLOCK !== "number") return { kind: "unsafe" };
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.nlink !== 1 || opened.size > MAX_ALIAS_BYTES || !same(before, opened)) return { kind: "unsafe" };
    const bytes = Buffer.alloc(MAX_ALIAS_BYTES + 1);
    let count = 0;
    while (count < bytes.length) {
      const n = readSync(fd, bytes, count, bytes.length - count, null);
      if (!n) break;
      count += n;
    }
    if (count > MAX_ALIAS_BYTES || count !== opened.size || !same(opened, fstatSync(fd)) ||
        !same(opened, lstatSync(path)) || realpathSync(dirname(requested)) !== parent) return { kind: "unsafe" };
    return { kind: "value", text: bytes.subarray(0, count).toString("utf8").trim() };
  } catch (error) { return { kind: !sawFile && absent(error) ? "absent" : "unsafe" }; }
  finally { if (fd !== undefined) { try { closeSync(fd); } catch { /* Owned descriptor. */ } } }
}

const inOrder = (one: string, other: string) => {
  const [a, b] = [one, other].map((version) => VERSION.exec(version)!.slice(1).map(Number)) as [number[], number[]];
  return a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
};

function installed(root: string): { name: string; bin: string }[] | undefined {
  const folder = directory(root, join(root, "versions", "node"));
  if (!folder || folder === root) return undefined;
  try {
    const dir = opendirSync(folder);
    const candidates: { name: string; bin: string }[] = [];
    try {
      for (let count = 0; ; count++) {
        const entry = dir.readSync();
        if (!entry) break;
        if (count >= MAX_VERSIONS) return undefined;
        if (!VERSION.test(entry.name)) continue;
        const bin = join(folder, entry.name, "bin");
        const actual = directory(root, bin);
        if (actual && actual !== root) candidates.push({ name: entry.name, bin });
      }
    } finally { dir.closeSync(); }
    return candidates.sort((a, b) => inOrder(a.name, b.name));
  } catch { return undefined; }
}

/** Use the user's explicit default; only an absent/empty default or explicit node/stable means newest.
 * A system, unavailable, invalid, or cyclic explicit selection grants no nvm PATH entry.
 */
function nvmFolder(root: string): string | undefined {
  let wanted = "default";
  const seen = new Set<string>();
  for (let steps = 0; steps < MAX_ALIASES; steps++) {
    if (wanted === "system") return undefined;
    if (wanted === "node" || wanted === "stable" || PREFIX.test(wanted)) break;
    if (!ALIAS.test(wanted) || seen.has(wanted)) return undefined;
    seen.add(wanted);
    const next = readAlias(root, wanted);
    if (next.kind === "unsafe") return undefined;
    if (next.kind === "absent" || !next.text) {
      if (wanted !== "default") return undefined;
      wanted = "node";
      break;
    }
    wanted = next.text;
  }
  if (wanted !== "node" && wanted !== "stable" && !PREFIX.test(wanted)) return undefined;
  const versions = installed(root);
  if (!versions?.length) return undefined;
  if (wanted === "node" || wanted === "stable") return versions.at(-1)?.bin;
  const start = `v${wanted.replace(/^v/, "")}`;
  return versions.findLast((version) => version.name === start || version.name.startsWith(start + "."))?.bin;
}

/** The newest first. A folder with more in it than a Mac ever has is not gone through. */
function pythonFolders(home: string): string[] {
  try {
    const names = readdirSync(join(home, PYTHON));
    return names.length > MAX_VERSIONS ? [] : names.filter((name) => PYTHON_VERSION.test(name)).sort((a, b) => Number(b.slice(2)) - Number(a.slice(2))).map((name) => join(home, PYTHON, name, "bin"));
  } catch { return []; }
}

/** Preserve the native PATH order. Add existing absolute directories whose real target is inside home.
 * Version-manager links inside home (including fnm's default) remain supported; outside locations
 * require an explicit existing CLI install path rather than automatic discovery.
 */
export function withProgramFolders(path: string | undefined, home: string): string {
  const known = (path ?? "").split(delimiter).filter(Boolean);
  if (!isAbsolute(home) || home.includes(delimiter)) return known.join(delimiter);
  let realHome: string;
  try { realHome = realpathSync(home); } catch { return known.join(delimiter); }
  if (realHome === parse(realHome).root || realHome.includes(delimiter) || !directory(realHome, realHome)) return known.join(delimiter);
  const seen = new Set(known);
  const canonical = new Set(known.map((folder) => directory(realHome, folder)).filter((folder): folder is string => folder !== undefined));
  const more: string[] = [];
  // Use the first recognized nvm root; do not override an explicit default
  // from it by silently picking a second installation.
  const nvm = NVM.map((folder) => directory(realHome, join(realHome, folder))).find((folder) => folder && folder !== realHome);
  for (const folder of [nvm && nvmFolder(nvm), ...FOLDERS.map((folder) => join(realHome, folder)), ...pythonFolders(realHome)]) {
    if (!folder || seen.has(folder)) continue;
    const actual = directory(realHome, folder);
    if (!actual || actual === realHome || canonical.has(actual)) continue;
    seen.add(folder); canonical.add(actual); more.push(folder);
  }
  return [...known, ...more].join(delimiter);
}

/** The folder of a program for a text that others may read: one that every computer can have, and of any other nothing, because it can hold a name. */
export function folderWord(path: string, home: string): string {
  const folder = dirname(path);
  if (SYSTEM_FOLDERS.includes(folder)) return folder;
  let homes = [home];
  try { homes = [home, realpathSync(home)]; } catch { /* Only the one that is known. */ }
  const inside = homes.filter(isAbsolute).map((one) => relative(one, folder).split(sep).join("/"));
  const known = inside.find((one) => HOME_FOLDERS.includes(one) || FOLDERS.includes(one) || /^(\.nvm|\.config\/nvm)\/versions\/node\/v\d{1,6}\.\d{1,6}\.\d{1,6}\/bin$/.test(one) || /^Library\/Python\/3\.\d{1,2}\/bin$/.test(one));
  return known ? `~/${known}` : "another folder";
}
