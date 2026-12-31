import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, opendir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { told } from "../texts.js";
import { PLUGIN_API_VERSION, PLUGIN_LIMITS, PLUGIN_PERMISSIONS, type PluginConnector, type PluginContribution, type PluginExporter, type PluginImporter, type PluginJob, type PluginManifest, type PluginPermission } from "./sdk.js";

export const PLUGIN_MANIFEST = "solum-plugin.json";

/** A plugin as it is in memory. What runs is written from here, so it is what the digest was made of, whatever happens to the folder. */
export interface PluginCopy {
  /** Without links. */
  dir: string;
  digest: string;
  manifest: CheckedManifest;
  /** By path, with "/" between folders. */
  files: Map<string, Buffer>;
}

export type CheckedManifest = Omit<Required<PluginManifest>, "contributes"> & { contributes: Required<NonNullable<PluginManifest["contributes"]>> };

const MB = 1024 * 1024;

/** Reads all of it, except names that begin with a dot. Those are not in the digest, and the plugin does not get them either. */
export async function readPlugin(folder: string): Promise<PluginCopy> {
  if (!isAbsolute(folder)) throw told(TypeError, "The plugin folder must be an absolute path.");
  const dir = await realpath(folder).catch(() => undefined);
  if (!dir || !(await stat(dir)).isDirectory()) throw told(TypeError, "There is no folder at {path}.", { path: folder });
  const files = new Map<string, Buffer>();
  let size = 0, seen = 0;
  const tooLarge = () => told(TypeError, "This is too large for a plugin. It can have {files} files and {size} MB.", { files: PLUGIN_LIMITS.files, size: PLUGIN_LIMITS.bytes / MB });
  const walk = async (inside: string) => {
    for await (const entry of await opendir(join(dir, inside))) {
      if (entry.name.startsWith(".")) continue;
      const path = inside ? `${inside}/${entry.name}` : entry.name;
      if (++seen > PLUGIN_LIMITS.files) throw tooLarge();
      if (entry.isDirectory()) await walk(path);
      else if (!entry.isFile()) throw told(TypeError, "A plugin can have only files and folders, and no links. This is something else: {path}", { path });
      else {
        const content = await readSmall(join(dir, path), PLUGIN_LIMITS.bytes - size, tooLarge);
        size += content.length;
        files.set(path, content);
      }
    }
  };
  await walk("");
  const text = files.get(PLUGIN_MANIFEST);
  if (!text) throw told(TypeError, "There is no {file} in {folder}.", { file: PLUGIN_MANIFEST, folder: dir });
  let manifest: unknown;
  try {
    manifest = JSON.parse(text.toString("utf8"));
  } catch {
    throw told(TypeError, "{file} is not valid JSON.", { file: PLUGIN_MANIFEST });
  }
  return { dir, digest: digestOf(files), manifest: checkManifest(manifest, files), files };
}

/** At most `limit` bytes of a file that is no link, also when it grows or is swapped meanwhile. */
async function readSmall(path: string, limit: number, tooLarge: () => Error): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > limit) throw tooLarge();
    const buffer = Buffer.alloc(info.size + 1);
    let length = 0;
    for (let read = 1; read && length < buffer.length; length += read) ({ bytesRead: read } = await file.read(buffer, length, buffer.length - length, length));
    if (length > info.size) throw tooLarge();
    return buffer.subarray(0, length);
  } finally {
    await file.close();
  }
}

function digestOf(files: Map<string, Buffer>): string {
  const lines = [...files].map(([path, content]) => [path, createHash("sha256").update(content).digest("hex")]).sort(([a], [b]) => (a! < b! ? -1 : 1));
  return createHash("sha256").update(JSON.stringify(lines)).digest("hex");
}

const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Also what turns the direction of the text around, because the user decides by what these say. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const ENDING = /^\.[a-z0-9]{1,10}$/;
/** A name with a dot and no number at its end, so no address and nothing in a local network that has only one word. */
const HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** What needs a version and a permission of its own. Neither goes without the other, so that the user is asked for exactly what is there. */
const POINTS = [["jobs", "jobs.run", 2], ["importers", "files.import", 4], ["exporters", "records.export", 4], ["connectors", "connectors.search", 4]] as const;
const KINDS = ["commands", "panels", "jobs", "importers", "exporters", "connectors"] as const;
const FIELDS = ["apiVersion", "id", "name", "version", "description", "entry", "permissions", "contributes"];

export function checkManifest(raw: unknown, files: ReadonlyMap<string, unknown>): CheckedManifest {
  const wrong = (reason: string) => told(TypeError, "Solum cannot use this plugin: {reason}", { reason: `${PLUGIN_MANIFEST}: ${reason}` });
  const object = (value: unknown, what: string, known: string[]) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw wrong(`${what} must be an object.`);
    const extra = Object.keys(value).find((key) => !known.includes(key));
    if (extra !== undefined) throw wrong(`${what} has "${extra.slice(0, 40)}", which this version of the SDK does not know.`);
    return value as Record<string, unknown>;
  };
  const line = (value: unknown, what: string, longest: number) => {
    if (typeof value !== "string" || !value.trim() || value.length > longest || UNSEEN.test(value)) throw wrong(`"${what}" must be one line of text with at most ${longest} characters.`);
    return value.trim();
  };
  // First of all: another version may have other fields.
  const version = (raw as { apiVersion?: unknown } | null)?.apiVersion;
  if (!Number.isSafeInteger(version) || (version as number) < 1) throw wrong(`"apiVersion" must be a whole number from 1 to ${PLUGIN_API_VERSION}.`);
  if ((version as number) > PLUGIN_API_VERSION) throw told(TypeError, "This plugin needs a newer Solum. It is made for version {version} of the plugin SDK, and this Solum knows the versions up to {own}.", { version: version as number, own: PLUGIN_API_VERSION });
  const manifest = object(raw, "it", FIELDS);
  const id = (value: unknown, what: string) => {
    if (typeof value !== "string" || !ID.test(value)) throw wrong(`${what} must be at most 40 lowercase letters, digits and hyphens.`);
    return value;
  };
  const list = (value: unknown, what: string, longest: number): unknown[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > longest) throw wrong(`"${what}" must be a list with at most ${longest} entries.`);
    return value;
  };
  const { entry } = manifest;
  if (typeof entry !== "string" || !/\.m?js$/.test(entry) || !files.has(entry)) throw wrong('"entry" must be a .mjs or .js file in the folder, such as "index.mjs".');
  const permissions = list(manifest.permissions, "permissions", PLUGIN_PERMISSIONS.length).map((name) => {
    if (!PLUGIN_PERMISSIONS.includes(name as PluginPermission)) throw wrong(`there is no permission "${typeof name === "string" ? name.slice(0, 40) : "?"}".`);
    return name as PluginPermission;
  });
  const contributes = object(manifest.contributes ?? {}, '"contributes"', [...KINDS]);
  const things = (kind: typeof KINDS[number], more: string[] = []) => {
    // One run after the other holds up the jobs of Solum itself, so there are fewer of these.
    const all = list(contributes[kind], kind, kind === "commands" || kind === "panels" ? 20 : 5).map((item) => {
      const given = object(item, `an entry of "${kind}"`, ["id", "title", ...more]);
      return { ...given, id: id(given.id, `an id in "${kind}"`), title: line(given.title, "title", 60) } as PluginContribution & Record<string, unknown>;
    });
    if (new Set(all.map((item) => item.id)).size !== all.length) throw wrong(`two entries of "${kind}" have the same id.`);
    return all;
  };
  const jobs = things("jobs", ["every", "at"]).map(({ every, at, ...job }): PluginJob => {
    if (every === "hour" && at === undefined) return { ...job, every };
    if (every === "day" && typeof at === "string" && TIME.test(at)) return { ...job, every, at };
    throw wrong('a job has "every": "hour", or "every": "day" with "at" and a time such as "07:30".');
  });
  const matching = (value: unknown, what: string, longest: number, fits: RegExp, like: string) => {
    const all = list(value, what, longest);
    if (!all.length || !all.every((one) => typeof one === "string" && fits.test(one))) throw wrong(`"${what}" must have from 1 to ${longest} such as "${like}".`);
    return [...new Set(all as string[])];
  };
  const contributed = {
    commands: things("commands"), panels: things("panels"), jobs,
    importers: things("importers", ["files"]).map(({ files, ...one }): PluginImporter => ({ ...one, files: matching(files, "files", 10, ENDING, ".csv") })),
    exporters: things("exporters", ["file"]).map(({ file, ...one }): PluginExporter => {
      if (typeof file !== "string" || !ENDING.test(file)) throw wrong('an exporter has "file" with the ending of its file, such as ".csv".');
      return { ...one, file };
    }),
    connectors: things("connectors", ["hosts"]).map(({ hosts, ...one }): PluginConnector => ({ ...one, hosts: matching(hosts, "hosts", 5, HOST, "api.example.org") })),
  };
  for (const [kind, permission, since] of POINTS) {
    // A Solum that knows only an earlier version would refuse them with less clear words.
    if ((version as number) < since && (contributed[kind].length || permissions.includes(permission))) throw wrong(`${kind} need "apiVersion": ${since}.`);
    if (!!contributed[kind].length !== permissions.includes(permission)) throw wrong(`"${kind}" and the permission "${permission}" go together.`);
  }
  return {
    apiVersion: version as number, id: id(manifest.id, '"id"'), name: line(manifest.name, "name", 60), version: line(manifest.version, "version", 40),
    description: manifest.description === undefined ? "" : line(manifest.description, "description", 300),
    entry, permissions: [...new Set(permissions)], contributes: contributed,
  };
}
