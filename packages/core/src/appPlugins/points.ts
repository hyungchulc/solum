import { reach } from "../adapters/mcpReach.js";
import { freeFile } from "../transfer/names.js";
import { PLUGIN_LIMITS, type PluginConnector, type PluginFetched, type PluginFoundItem, type PluginImportRecord, type PluginRead } from "./sdk.js";
import { list, object, PluginShapeError, text } from "./view.js";

const TITLE = 300, BODY = 100_000, ID = 500, SHORT = 200, FACTS = 6, EXCERPT = 1000;
const DAY = /^\d{4}-\d\d-\d\d$/, MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?Z$/;
export const isTime = (value: unknown): value is string => typeof value === "string" && (DAY.test(value) || MOMENT.test(value)) && !Number.isNaN(Date.parse(value));

/** One line without what cannot be seen or turns the direction around, so that no title looks like something that Solum says. */
const line = (value: unknown, what: string, longest: number) => text(value, what, longest).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ").trim();

/** What a record of a plugin can have, whether it makes the record itself or an importer gives it. `wrong` makes the error. */
export function checkRecord({ type, title, body = "", tags = [], dueAt }: Record<string, unknown>, wrong: (message: string) => Error) {
  if (type !== "task" && type !== "note") throw wrong("type must be task or note.");
  if (typeof title !== "string" || !title.trim() || title.length > TITLE) throw wrong(`title must be a text with at most ${TITLE} characters.`);
  if (typeof body !== "string" || body.length > BODY) throw wrong(`body must be a text with at most ${BODY} characters.`);
  if (!Array.isArray(tags) || tags.length > 20 || !tags.every((tag) => typeof tag === "string" && tag.trim() && tag.length <= 60)) throw wrong("tags must be a list of at most 20 short texts.");
  if (dueAt !== undefined && !isTime(dueAt)) throw wrong("dueAt must be a day such as 2026-12-31, or a time in UTC such as 2026-12-31T09:00:00Z.");
  return { type, title: title.trim(), body, tags: tags as string[], ...(dueAt !== undefined && { dueAt }) } as const;
}

export type CheckedImport = { records: (Required<Pick<PluginImportRecord, "id" | "type" | "title" | "body" | "tags" | "done">> & Pick<PluginImportRecord, "dueAt">)[]; leftOut: { title: string; reason: string }[] };

export function checkImport(raw: unknown): CheckedImport {
  const { records, leftOut = [] } = object(raw, "What an importer returns"), known = new Set<string>();
  return {
    records: list(records, "The records of an importer", PLUGIN_LIMITS.imported).map((item, index) => {
      const given = object(item, `Record ${index + 1}`), { id, done = false } = given, wrong = (message: string) => new PluginShapeError(`Record ${index + 1}: ${message}`);
      if (typeof id !== "string" || !id.trim() || id.length > PLUGIN_LIMITS.recordKey) throw wrong(`id must be a text with at most ${PLUGIN_LIMITS.recordKey} characters.`);
      // Which of the two would be the one that a second import finds?
      if (known.has(id)) throw wrong(`there is another record with the id "${id.slice(0, 40)}".`);
      known.add(id);
      const record = checkRecord(given, wrong);
      if (typeof done !== "boolean" || (done && record.type !== "task")) throw wrong("done must be true or false, and only a task can be done.");
      return { id, ...record, done };
    }),
    leftOut: list(leftOut, "What an importer leaves out", PLUGIN_LIMITS.imported * 5).map((item) => {
      const { title, reason } = object(item, "Something that is left out");
      return { title: line(title, "The title of something that is left out", TITLE), reason: line(reason, "The reason why something is left out", TITLE) };
    }),
  };
}

/** The file has the ending that the user was told of, whatever the plugin calls it. */
export function checkExport(raw: unknown, ending: string): { name: string; bytes: Buffer } {
  const { name, text: written, base64 } = object(raw, "What an exporter returns");
  if ((written === undefined) === (base64 === undefined)) throw new PluginShapeError("An exporter returns either text or base64.");
  const content = text(written ?? base64, "The content of the file", PLUGIN_LIMITS.fileMessageBytes), bytes = Buffer.from(content, written === undefined ? "base64" : "utf8");
  if (bytes.byteLength > PLUGIN_LIMITS.fileBytes) throw new PluginShapeError(`The file must have at most ${PLUGIN_LIMITS.fileBytes} bytes.`);
  const stem = line(name, "The name of the file", SHORT), bare = stem.toLowerCase().endsWith(ending) ? stem.slice(0, -ending.length) : stem;
  return { name: freeFile((bare || "Untitled") + ending, new Set()), bytes };
}

export function checkFound(raw: unknown, { hosts }: PluginConnector): { items: (PluginFoundItem & { about: string[]; text: string })[]; more: boolean } {
  const { items, more } = object(raw, "What a search returns");
  return {
    items: list(items, "What was found", PLUGIN_LIMITS.found).map((item) => {
      const { id, title, about = [], at, link, text: excerpt = "" } = object(item, "Something that was found");
      if (!text(id, "The id of something that was found", ID)) throw new PluginShapeError("Something that was found has no id.");
      if (at !== undefined && !isTime(at)) throw new PluginShapeError("at must be a day such as 2026-12-31, or a time in UTC such as 2026-12-31T09:00:00Z.");
      if (link !== undefined && !isAt(link, hosts)) throw new PluginShapeError("A link must begin with https and lead to one of the hosts of the connector.");
      return {
        id: id as string, title: line(title, "The title of something that was found", TITLE), about: list(about, "about", FACTS).map((fact) => line(fact, "A fact", SHORT)),
        ...(at !== undefined && { at: at as string }), ...(link !== undefined && { link: new URL(link as string).href }), text: text(excerpt, "The text of something that was found", EXCERPT),
      };
    }),
    more: more === true,
  };
}

export function checkRead(raw: unknown): Required<PluginRead> {
  const { text: content, more } = object(raw, "What was read");
  return { text: text(content, "The text of what was read", PLUGIN_LIMITS.readLength), more: more === true };
}

/** At the usual port of https, and with no name or password in it. */
export function isAt(address: unknown, hosts: readonly string[]): address is string {
  if (typeof address !== "string" || address.length > 2000 || !URL.canParse(address)) return false;
  const { protocol, hostname, port, username, password } = new URL(address);
  return protocol === "https:" && !port && !username && !password && hosts.includes(hostname);
}

export type FetchPage = (address: string, accept: string, signal: AbortSignal) => Promise<PluginFetched>;
/** From solumd, so that a plugin needs no network of its own. A name that leads to this computer or into the network of the user is refused, and so is a redirect. */
export const fetchPage: FetchPage = async (address, accept, signal) => {
  const url = new URL(address);
  url.hash = "";
  const { status, text: content, headers } = await reach(url, { local: false, headers: { Accept: accept, "User-Agent": "solum" }, most: PLUGIN_LIMITS.fetchBytes, within: PLUGIN_LIMITS.answerMs, signal }), { location } = headers;
  return { status, type: String(headers["content-type"] ?? "").split(";")[0]!.trim(), text: content, ...(location && URL.canParse(location, address) && { location: new URL(location, address).href }) };
};
