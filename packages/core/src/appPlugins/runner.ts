/**
 * Runs inside the process of a plugin, before and around its code. It turns the messages of solumd into calls of the plugin, and the
 * calls of the plugin into messages. It is a text for `node --eval`, so that the process needs to read no file of Solum. The plugin could
 * change what stands here, so solumd checks whatever comes out. Only the first lines protect Solum, and they count because they run
 * before the plugin: the permission model has no rule for signals, so the functions that send them are taken away for good. Another
 * way to them, `process.binding`, is one that the model refuses. `enforcement.ts` tries all of it before any plugin runs.
 */
export const RUNNER = String.raw`
import { createInterface } from "node:readline";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import v8 from "node:v8";
const refuse = () => { throw Object.assign(new Error("Solum does not let a plugin do this."), { code: "ERR_ACCESS_DENIED" }); };
// Signals and priorities reach other programs of the user, and SIGUSR1 opens the inspector of solumd. The flags of V8 lift its own limits.
for (const [owner, names] of [[process, ["kill", "_kill", "_debugProcess", "_debugEnd"]], [os, ["setPriority"]], [v8, ["setFlagsFromString"]]])
  for (const name of names) if (name in owner) Object.defineProperty(owner, name, { value: refuse, enumerable: true, writable: false, configurable: false });
// For those who import them by name.
syncBuiltinESMExports();
const [entry, dataDir, version] = process.argv.slice(-3);
const write = process.stdout.write.bind(process.stdout);
// What the plugin prints is for its author, and no message.
process.stdout.write = process.stderr.write.bind(process.stderr);
const say = (message) => write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
const asked = new Map();
let count = 0;
const ask = (method, params = {}) => new Promise((resolve, reject) => {
  const id = "p" + ++count;
  asked.set(id, { resolve, reject });
  say({ id, method, params });
});
const solum = Object.freeze({
  apiVersion: Number(version), dataDir,
  records: Object.freeze({
    search: (query, options = {}) => ask("records.search", { ...options, query }),
    create: (record) => ask("records.create", record),
  }),
  storage: Object.freeze({
    get: (key) => ask("storage.get", { key }),
    set: async (key, value) => { await ask("storage.set", { key, value }); },
    delete: async (key) => { await ask("storage.delete", { key }); },
    keys: () => ask("storage.keys"),
  }),
  fetch: (url, options = {}) => ask("fetch", { ...options, url: String(url) }),
});
const fileOf = ({ name, base64 }) => { const bytes = new Uint8Array(Buffer.from(base64, "base64")); return Object.freeze({ name, bytes, text: () => new TextDecoder().decode(bytes) }); };
const own = (all, key) => (all && Object.hasOwn(all, key) ? all[key] : undefined);
const plugin = (await import(entry)).default;
const work = {
  "command.run": ({ id }) => [own(plugin?.commands, id), (run) => run(solum)],
  "panel.open": ({ id }) => [own(plugin?.panels, id)?.open, (open) => open.call(own(plugin.panels, id), solum)],
  "job.run": ({ id }) => [own(plugin?.jobs, id), (run) => run(solum)],
  "file.import": ({ id, file }) => [own(plugin?.importers, id), (read) => read(solum, fileOf(file))],
  "records.export": ({ id, records }) => [own(plugin?.exporters, id), (make) => make(solum, records)],
  "connector.search": ({ id, question }) => [own(plugin?.connectors, id)?.search, (search) => search.call(own(plugin.connectors, id), solum, question)],
  "connector.read": ({ id, item }) => [own(plugin?.connectors, id)?.read, (read) => read.call(own(plugin.connectors, id), solum, item)],
  // For the tool that checks a plugin: what the manifest names and the code does not have.
  "code.missing": ({ id, contributes }) => [() => Object.entries(contributes).flatMap(([kind, all]) => all.filter(({ id }) => {
    const code = own(plugin?.[kind], id);
    return (kind === "panels" ? [code?.open] : kind === "connectors" ? [code?.search, code?.read] : [code]).some((one) => typeof one !== "function");
  }).map(({ id }) => kind + "." + id)), (find) => find()],
  "panel.action": ({ id, action }) => [own(plugin?.panels, id)?.action, (act) => act.call(own(plugin.panels, id), solum, action)],
};
const lines = createInterface({ input: process.stdin });
lines.on("close", () => process.exit(0));
lines.on("line", async (line) => {
  const { id, method, params, result, error } = JSON.parse(line);
  if (method === undefined) {
    const waiting = asked.get(id);
    asked.delete(id);
    if (error) waiting?.reject(Object.assign(new Error(error.message), { code: error.data }));
    else waiting?.resolve(result);
    return;
  }
  try {
    const [code, call] = work[method](params);
    if (typeof code !== "function") throw new Error("The plugin has no code for " + params.id + ".");
    say({ id, result: (await call(code)) ?? null });
  } catch (problem) {
    say({ id, error: { code: -32000, message: String(problem?.message ?? problem).slice(0, 500) } });
  }
});
`;
