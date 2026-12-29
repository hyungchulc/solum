import { readdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

/**
 * Where installers and version managers put programs in the home folder of a user, by their documentation. A terminal gets these
 * from the start-up files of its shell. An app that is opened from the Dock does not, and Solum runs no such file to find out.
 */
const FOLDERS = [
  // fnm keeps the version that counts everywhere behind this link. The place has changed over time.
  "Library/Application Support/fnm/aliases/default/bin", ".local/share/fnm/aliases/default/bin", ".fnm/aliases/default/bin",
  ".asdf/shims", ".asdf/bin", ".local/share/mise/shims", ".nodenv/shims", ".pyenv/shims", ".volta/bin",
  ".npm-global/bin", "Library/pnpm", "Library/pnpm/bin", ".bun/bin", ".deno/bin", ".claude/local", ".opencode/bin",
];
const NVM = [".nvm", ".config/nvm"];
const VERSION = /^v(\d+)\.(\d+)\.(\d+)$/;

const isFolder = (path: string) => { try { return statSync(path).isDirectory(); } catch { return false; } };
const wordIn = (path: string) => { try { return readFileSync(path, "utf8").trim(); } catch { return undefined; } };
const inOrder = (one: string, other: string) => {
  const [a, b] = [one, other].map((version) => VERSION.exec(version)!.slice(1).map(Number)) as [number[], number[]];
  return a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!;
};

/** The version of Node that a new terminal gets from nvm: the one its default names, or the newest when that says nothing. */
function nvmFolder(root: string): string | undefined {
  let versions: string[];
  try { versions = readdirSync(join(root, "versions", "node")).filter((name) => VERSION.test(name)).sort(inOrder); } catch { return undefined; }
  let wanted = "default";
  // A default can name another alias, such as "lts/*", and that one the next. One that names itself has no end.
  for (let steps = 0; steps < 5 && /^[\w*-][\w.*-]*(\/[\w*-][\w.*-]*)?$/.test(wanted); steps++) {
    const next = wordIn(join(root, "alias", wanted));
    if (!next) break;
    wanted = next;
  }
  // "22" stands for each 22.x.y, and never for 2 or 220.
  const start = `v${wanted.replace(/^v/, "")}`, version = versions.findLast((name) => name === start || name.startsWith(start + ".")) ?? versions.at(-1);
  return version && join(root, "versions", "node", version, "bin");
}

/** `path` with those of these folders that are there. They come last, so what was found before is still the one that is found. */
export function withProgramFolders(path: string | undefined, home: string): string {
  const known = (path ?? "").split(delimiter).filter(Boolean);
  const more = [...NVM.map((root) => nvmFolder(join(home, root))), ...FOLDERS.map((folder) => join(home, folder))]
    .filter((folder): folder is string => folder !== undefined && !folder.includes(delimiter) && !known.includes(folder) && isFolder(folder));
  return [...known, ...more].join(delimiter);
}
