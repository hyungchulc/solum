import { win32 } from "node:path";

const SCRIPT = /\.(?:cmd|bat)$/i, PROGRAM = /\.(?:exe|com)$/i;
/** On Windows, npm puts a script there and no program. Node does not start such a one, for security, and Solum cannot yet either (#758). */
export const isWindowsScript = (path: string, platform: NodeJS.Platform = process.platform) => platform === "win32" && SCRIPT.test(path);

/**
 * What a command can be called in a folder. On Windows there are two rounds through all the folders: a program that can be started
 * comes before a script, wherever it is. So one from its maker is found although npm has put another one further in front.
 */
export function programNames(command: string, platform: NodeJS.Platform = process.platform, pathext = process.env.PATHEXT): string[][] {
  if (platform !== "win32") return [[command]];
  const names = (pathext || ".EXE;.CMD;.BAT").split(";").filter(Boolean).map((ending) => command + ending);
  return [names.filter((name) => PROGRAM.test(name)), names.filter((name) => !PROGRAM.test(name))];
}

/** The PATH of a program that is running, with the folders at its end that it does not have yet. None is taken away or moved. */
export function withNewFolders(path: string, more: readonly string[]): string {
  // Windows takes C:\Tools and c:\tools\ for the same one, and some stand in quotes.
  const plain = (folder: string) => folder.trim().replace(/^"(.*)"$/, "$1"), same = (folder: string) => win32.normalize(plain(folder)).replace(/\\$/, "").toLowerCase();
  const all = path.split(win32.delimiter).filter(Boolean), seen = new Set(all.map(same));
  for (const folder of more) {
    // Only on a drive. What is open in it stands for a name that Windows did not know, and another computer is not asked.
    if (!/^[a-z]:[\\/]/i.test(plain(folder)) || folder.includes("%") || seen.has(same(folder))) continue;
    seen.add(same(folder)); all.push(plain(folder));
  }
  return all.join(win32.delimiter);
}
