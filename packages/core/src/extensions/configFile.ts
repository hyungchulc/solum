import { randomBytes } from "node:crypto";
import { accessSync, chmodSync, closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { textOf, told } from "../texts.js";
import { replaceFileSync } from "../replaceFile.js";
import { addToJson, memberOf, readJson, takeFromJson } from "./json.js";
import { addToToml, readToml, takeFromToml } from "./toml.js";
import { canonical, isTable, Unreadable, type Edited, type Plain, type Table } from "./values.js";

/** Settings of another program that could not be read or changed. The message is for the user. */
export class ConfigError extends Error {}

const LARGEST = 64 * 1024 * 1024;
const COPIES = 10;
const LEFT_MS = 10 * 60_000;
const FOLDER = "config-copies";
const BOM = "\uFEFF";

/** A settings file as it was at one moment. */
export interface ConfigFile {
  path: string;
  /** Where its content is, or will be, when `path` or a folder above it is a link. */
  real: string;
  /** Missing when there is no such file. */
  bytes?: Buffer;
  bom: boolean;
  text: string;
  mode: number;
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

export function readConfig(path: string): ConfigFile {
  let real: string;
  try {
    real = realpathSync(path);
  } catch (error) {
    if (code(error) !== "ENOENT") throw told(ConfigError, "Solum cannot read {file}.", { file: path });
    if (lstatSync(path, { throwIfNoEntry: false })) throw told(ConfigError, "{file} is a link that leads nowhere.", { file: path });
    return { path, real: realOf(path), bom: false, text: "", mode: 0o600 };
  }
  const info = statSync(real);
  // A second name of the same file, or another owner, would be lost when it is replaced.
  if (!info.isFile() || info.nlink > 1 || (process.getuid && info.uid !== process.getuid())) throw told(ConfigError, "{file} is not a plain file of yours, so Solum does not change it.", { file: path });
  if (info.size > LARGEST) throw told(ConfigError, "{file} is too large.", { file: path });
  try {
    const bytes = readFileSync(real), all = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), bom = all.startsWith(BOM);
    return { path, real, bytes, bom, text: bom ? all.slice(1) : all, mode: info.mode & 0o777 };
  } catch {
    throw told(ConfigError, "Solum cannot read {file}.", { file: path });
  }
}

/** Of a file that is not there yet. */
function realOf(path: string): string {
  const folder = dirname(path);
  if (folder === path) return path;
  try { return join(realpathSync(folder), basename(path)); } catch { return join(realOf(folder), basename(path)); }
}

export type ConfigFormat = "json" | "toml";

export function parseConfig({ path, text }: ConfigFile, format: ConfigFormat): Table {
  try {
    return format === "json" ? readJson(text) : readToml(text);
  } catch (error) {
    if (error instanceof Unreadable) throw told(ConfigError, "Solum does not understand line {line} of {file}, so it changes nothing there.", { line: error.line, file: path });
    throw error;
  }
}

/** The file with another content at one place. Everything around it stays as it is, and that is checked by reading it again. */
export function editConfig(file: ConfigFile, format: ConfigFormat, path: readonly string[], name: string, value: Table | undefined): { text: string; edits: Edited[] } {
  const before = parseConfig(file, format), edits: Edited[] = [];
  let text = file.text;
  const refuse = () => told(ConfigError, "Solum cannot change this entry in {file} without touching something else. Change it there by hand.", { file: file.path });
  try {
    if (entryAt(before, path, name) !== undefined) edits.push(format === "json" ? takeFromJson(text, path, name) : takeFromToml(text, path, name));
    text = edits[0]?.text ?? text;
    if (value) {
      edits.push(format === "json" ? addToJson(text, path, name, value) : addToToml(text, path, name, value));
      text = edits.at(-1)!.text;
    }
    const after = parseConfig({ ...file, text }, format);
    if (canonical(entryAt(after, path, name)) !== canonical(value) || canonical(besides(after, path, name)) !== canonical(besides(before, path, name))) throw refuse();
  } catch (error) {
    throw error instanceof Unreadable || error instanceof ConfigError ? refuse() : error;
  }
  return { text, edits };
}

export function entryAt(table: Table, path: readonly string[], name: string): Plain | undefined {
  return memberOf(table, [...path, name]);
}

/** Without the entry, and without the tables around it when they hold nothing else. */
function besides(table: Table, [key, ...rest]: readonly string[], name: string): Table {
  const next = key === undefined ? undefined : Object.hasOwn(table, key) ? table[key] : undefined;
  const kept = Object.entries(table).filter(([other]) => other !== (key ?? name));
  const inner = isTable(next) ? besides(next, rest, name) : next;
  return Object.fromEntries(inner === undefined || (isTable(inner) && !Object.keys(inner).length) ? kept : [...kept, [key!, inner]]) as Table;
}

const isSame = (one: ConfigFile, other: ConfigFile) => one.real === other.real && (one.bytes === undefined ? other.bytes === undefined : other.bytes !== undefined && one.bytes.equals(other.bytes));

/** A copy for the user, of how the file was. It can hold what others may not read, so it goes only where nobody else can. */
export function keepCopy(file: ConfigFile, workspaceDir: string, owner: string, now = new Date()): string | undefined {
  if (!file.bytes) return undefined;
  const folder = join(workspaceDir, FOLDER), start = `${owner}-`;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (!lstatSync(folder).isDirectory()) throw told(ConfigError, "This has to be a folder, not a link: {folder}", { folder });
  const copy = join(folder, `${start}${now.toISOString().replace(/[-:]/g, "").replace(/\..*/, "")}-${randomBytes(3).toString("hex")}-${basename(file.real)}`);
  try {
    writePrivately(copy, file.bytes);
  } catch (error) {
    rmSync(copy, { force: true });
    throw error;
  }
  // The clock can go back, so this one is never taken for the oldest.
  for (const old of readdirSync(folder).filter((name) => name.startsWith(start) && name !== basename(copy)).sort().slice(0, 1 - COPIES)) rmSync(join(folder, old), { force: true });
  return copy;
}

function writePrivately(path: string, content: Buffer | string, mode = 0o600): void {
  const file = openSync(path, "wx", 0o600);
  try {
    // Some drives accept a mode without effect. What counts is the one that the file has then.
    if (process.platform !== "win32" && !(mode & 0o077) && statSync(path).mode & 0o077) throw told(ConfigError, "Solum changes nothing, because the drive with {folder} lets other accounts read what is written there.", { folder: dirname(path) });
    writeFileSync(file, content);
    chmodSync(path, mode);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

/** What stands on the disk with this text in it. */
export const contentOf = ({ bom }: ConfigFile, text: string) => (bom ? BOM : "") + text;

/** Puts `text` in the place of the file, if that is still what the user has seen. */
export function replaceConfig(file: ConfigFile, text: string): void {
  const folder = dirname(file.real), left = `.${basename(file.real)}.solum-`, temporary = join(folder, left + randomBytes(6).toString("hex"));
  const assertSame = () => {
    if (!isSame(readConfig(file.path), file)) throw told(ConfigError, "{file} was changed by something else at this moment, so Solum has not touched it. Look at it again.", { file: file.path });
  };
  if (!file.bytes) mkdirSync(folder, { recursive: true, mode: 0o700 });
  try {
    if (file.bytes) accessSync(file.real, constants.W_OK);
    // What a stop in the middle of this has left behind. A new one can be of another Solum that writes right now.
    for (const name of readdirSync(folder)) if (name.startsWith(left) && (lstatSync(join(folder, name), { throwIfNoEntry: false })?.mtimeMs ?? Infinity) < Date.now() - LEFT_MS) rmSync(join(folder, name), { force: true });
    assertSame();
    writePrivately(temporary, contentOf(file, text), file.mode);
    assertSame();
    replaceFileSync(temporary, file.real);
  } catch (error) {
    const own = textOf(error);
    throw error instanceof ConfigError ? error : own ? told(ConfigError, own.key, own.params) : told(ConfigError, "Solum could not write {file}: {reason}", { file: file.path, reason: code(error) ?? "?" });
  } finally {
    rmSync(temporary, { force: true });
  }
}
