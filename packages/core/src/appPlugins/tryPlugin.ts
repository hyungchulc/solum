import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { findGaps } from "./enforcement.js";
import { readPlugin } from "./folder.js";
import { checkExport, checkFound, checkImport, checkRead, fetchPage, isAt, type FetchPage } from "./points.js";
import { PluginProcess, PluginRefused } from "./process.js";
import { PLUGIN_LIMITS, type PluginExportRecord } from "./sdk.js";

/** Made up, with what a file has trouble with. */
const RECORDS: PluginExportRecord[] = [
  { id: "sample-1", type: "task", title: 'Say "hi", twice', body: "One line\nand another", tags: ["home", "a,b"], status: "todo", priority: "medium", dueAt: "2026-12-31", createdAt: "2026-12-01T08:00:00.000Z", updatedAt: "2026-12-02T08:00:00.000Z" },
  { id: "sample-2", type: "note", title: "=1+1", body: "", tags: [], status: "inbox", priority: "low", createdAt: "2026-12-01T08:00:00.000Z", updatedAt: "2026-12-01T08:00:00.000Z" },
];

export type PluginTry = { import: string; file: string } | { export: string } | { search: string; query: string };

/**
 * For the author of a plugin: whether Solum takes its folder, whether the code has all that the manifest names, and what one importer,
 * exporter or connector gives. It runs as in Solum, apart from it, and gets nothing of any workspace. The answer is for a person to read.
 */
export async function tryPlugin(dir: string, what?: PluginTry, fetch: FetchPage = fetchPage): Promise<{ problems: string[]; said: string[] }> {
  const copy = await readPlugin(dir), { id, name, contributes } = copy.manifest, over = new AbortController(), storage = new Map<string, unknown>();
  await findGaps();
  let hosts: string[] = [];
  const run = new PluginProcess(copy, async (method, params) => {
    const { key, value, url, accept = "*/*" } = params as Record<string, unknown>;
    switch (method) {
      case "storage.get": return storage.get(key as string) ?? null;
      case "storage.set": return void storage.set(key as string, value);
      case "storage.delete": return void storage.delete(key as string);
      case "storage.keys": return [...storage.keys()].sort();
      case "records.search": return [];
      case "fetch":
        if (!isAt(url, hosts)) throw new PluginRefused("not_allowed", `Solum fetches only with https from: ${hosts.join(", ") || "nowhere"}.`);
        if (++run.fetched > PLUGIN_LIMITS.fetches) throw new PluginRefused("too_much", `A connector can fetch at most ${PLUGIN_LIMITS.fetches} times for one question.`);
        return fetch(url, accept as string, over.signal).catch((error: Error) => { throw new PluginRefused("unreachable", error.message); });
      default: throw new PluginRefused("not_allowed", "There is no workspace here.");
    }
  }, () => over.abort());
  const one = <T extends { id: string }>(all: T[], wanted: string) => {
    const found = all.find((item) => item.id === wanted);
    if (!found) throw new TypeError(`The manifest has no "${wanted}" of this kind. It has: ${all.map((item) => item.id).join(", ") || "none"}.`);
    return found;
  };
  try {
    const missing = await run.call("code.missing", { id, contributes }) as string[], problems = missing.map((part) => `The manifest names ${part}, and the code has nothing for it.`), said: string[] = [];
    if (what && "import" in what) {
      const { files } = one(contributes.importers, what.import);
      if (!files.some((ending) => what.file.toLowerCase().endsWith(ending))) throw new TypeError(`This importer reads only files that end in ${files.join(", ")}.`);
      const { records, leftOut } = checkImport(await run.call("file.import", { id: what.import, file: { name: basename(what.file), base64: await readFile(what.file, "base64") } }, PLUGIN_LIMITS.fileMessageBytes));
      said.push(`Records: ${records.length}. Left out: ${leftOut.length}.`, ...records.map((record) => JSON.stringify(record)), ...leftOut.map(({ title, reason }) => `Left out: ${title}. ${reason}`));
    } else if (what && "export" in what) {
      const { file: ending } = one(contributes.exporters, what.export);
      const { name: file, bytes } = checkExport(await run.call("records.export", { id: what.export, records: RECORDS }, PLUGIN_LIMITS.fileMessageBytes), ending);
      said.push(`${file}, ${bytes.byteLength} bytes, from ${RECORDS.length} made-up records:`, bytes.toString("utf8"));
    } else if (what) {
      const connector = one(contributes.connectors, what.search);
      ({ hosts } = connector);
      const { items, more } = checkFound(await run.call("connector.search", { id: what.search, question: { query: what.query, limit: PLUGIN_LIMITS.found } }), connector);
      said.push(`Found: ${items.length}${more ? ", and there are more" : ""}.`, ...items.map((item) => JSON.stringify(item)));
      if (items[0]) {
        const read = checkRead(await run.call("connector.read", { id: what.search, item: items[0].id }));
        said.push(`The first one has ${read.text.length} characters${read.more ? ", and there is more" : ""}: ${read.text.slice(0, 500)}`);
      }
    }
    return { problems, said: [`${name} (${id})`, ...said] };
  } finally {
    run.stop();
    await run.gone;
  }
}
