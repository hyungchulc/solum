import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { includedIn, WITH_SOLUM } from "./pluginSource.js";
import { told } from "./texts.js";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/**
 * The plugins that come with Solum, by the names of their folders. `scripts/stage-daemon.mjs` puts them beside the code of an installed app,
 * and without that they are the examples of the repository. Only those that work with nothing else: the plugin for Mem0 needs a server of
 * the user and a file with its key, and the others are there to be copied by somebody who writes one.
 */
export const INCLUDED_PLUGINS = {
  /** Can be changed by a test. */
  root: existsSync(join(packageDir, "plugins")) ? join(packageDir, "plugins") : join(packageDir, "../../examples"),
  app: ["app-plugin-connector", "app-plugin-importer", "app-plugin-exporter"] as readonly string[],
  /** Each asks for the folder that it keeps the pages in. */
  memory: ["memory-plugin-markdown"] as readonly string[],
};

/** As the file system names it, so that it is the same as the path of a plugin that was read. */
function placeOf(name: string): string {
  const dir = join(INCLUDED_PLUGINS.root, name);
  try { return realpathSync(dir); } catch { return dir; }
}

/** Where the files of an app plugin are now. A name that this Solum does not have leads to no folder. */
export function appPluginDir(source: string): string {
  const included = includedIn(source);
  return included ? placeOf(INCLUDED_PLUGINS.app.includes(included.name) ? included.name : "gone") : source;
}
/** What is kept of an app plugin instead of its place, when it comes with Solum. */
export const appPluginSource = (dir: string): string => {
  const name = INCLUDED_PLUGINS.app.find((one) => placeOf(one) === dir);
  return name ? WITH_SOLUM + name : dir;
};
export const includedAppPlugins = () => INCLUDED_PLUGINS.app.map(placeOf).filter((dir) => existsSync(dir));

/** The code of a memory plugin, and the folder that the user chose for one that comes with Solum. */
export function memoryPluginParts(source: string): { dir: string; folder?: string } {
  const included = includedIn(source);
  if (!included) return { dir: source };
  if (!INCLUDED_PLUGINS.memory.includes(included.name)) throw told(TypeError, "This Solum does not come with this plugin.");
  if (!included.folder || !isAbsolute(included.folder)) throw told(TypeError, "Choose the folder with your notes first. It must be an absolute path.");
  return { dir: placeOf(included.name), folder: included.folder };
}
export const includedMemoryPlugins = () => INCLUDED_PLUGINS.memory.map((name) => ({ source: WITH_SOLUM + name, dir: placeOf(name) })).filter(({ dir }) => existsSync(dir));
