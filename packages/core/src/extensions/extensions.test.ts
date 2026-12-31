import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { McpServerInfo, NewMcpServer } from "../adapters/mcpServers.js";
import { createBackup } from "../backup/backup.js";
import { applyRestore, prepareRestore } from "../backup/restore.js";
import { OneDb } from "../db/oneDb.js";
import type { CliId } from "./clis.js";
import { Extensions, type ExtensionRequest, type ExtensionTarget, type NewExtension } from "./extensions.js";
import { ending, removeProgram, runnable } from "../../../../scripts/testing/stand-in.mjs";

/** Windows has no file modes. */
const MODES = process.platform !== "win32";
let root: string, home: string, db: OneDb, extensions: Extensions, chat: McpServerInfo[], added: NewMcpServer[];
const env = () => ({ PATH: join(root, "bin") });
const files: Record<CliId, string> = {
  claude: ".claude.json", codex: ".codex/config.toml", cursor: ".cursor/mcp.json", grok: ".grok/config.toml", gemini: ".gemini/settings.json",
  antigravity: ".gemini/config/mcp_config.json", opencode: ".config/opencode/opencode.json",
};
const ALL = Object.keys(files) as CliId[];
const path = (cli: CliId) => join(home, files[cli]);
const read = (cli: CliId) => readFileSync(path(cli), "utf8");
const json = (cli: CliId) => JSON.parse(read(cli));
function put(file: string, text: string, mode = 0o600) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode });
  chmodSync(file, mode);
}
/** Does what Claude Code 2.1.358 does with its file, and writes down what it was asked. */
function installClaude(more = "") {
  runnable(join(root, "bin", "claude"), `#!${process.execPath}
    const fs = require("node:fs"), [, , , verb, , , name, value] = process.argv, file = process.env.HOME + "/.claude.json";
    fs.appendFileSync(${JSON.stringify(join(root, "asked"))}, JSON.stringify(process.argv.slice(2)) + "\\n");
    ${more}
    const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}; all.mcpServers ??= {};
    if ((verb === "remove") !== (name in all.mcpServers)) { console.error("MCP server " + name + (verb === "remove" ? " is not there" : " already exists in user config")); process.exit(1); }
    if (verb === "remove") delete all.mcpServers[name]; else all.mcpServers[name] = JSON.parse(value);
    fs.writeFileSync(file, JSON.stringify(all, null, 2));`);
}
const asked = () => (existsSync(join(root, "asked")) ? readFileSync(join(root, "asked"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as string[]) : []);
/** Every CLI is here, with something of the user in its file. */
function installAll() {
  installClaude();
  put(path("claude"), JSON.stringify({ oauthAccount: { a: 1 }, projects: {} }, null, 2));
  put(path("codex"), '# mine\nmodel = "gpt"\n');
  put(path("grok"), "");
  put(path("cursor"), '{\n  "mcpServers": {}\n}\n');
  put(path("gemini"), '{\n  // colours\n  "theme": "dark"\n}\n');
  put(path("antigravity"), "{}");
  put(path("opencode"), '{ "$schema": "https://opencode.ai/config.json" }\n');
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "solum-extensions-"))); // On a Mac, the folder for these is behind a link.
  home = join(root, "home");
  mkdirSync(home); mkdirSync(join(root, "bin"));
  chat = []; added = [];
  db = new OneDb({ workspaceDir: join(root, "workspace") });
  extensions = make();
});
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10 }); });

const make = (more: NodeJS.ProcessEnv = {}, adding?: () => Promise<void>, removing?: () => void) => new Extensions(db, { home, env: { ...env(), ...more } }, () => ({
  list: () => chat,
  add: async (server) => {
    await adding?.();
    added.push(server);
    const info = { id: `s${added.length}`, name: server.name, url: server.url, command: server.command?.split(" "), secrets: Object.keys(server.secrets ?? {}) } as McpServerInfo;
    chat.push(info);
    return info;
  },
  remove: async (id) => { removing?.(); const at = chat.findIndex((one) => one.id === id); return at >= 0 && !!chat.splice(at, 1); },
}));
const docs: NewExtension = { name: "docs", title: "Docs", url: "https://docs.example/mcp", settings: { "X-Region": "europe" }, secrets: [{ name: "Authorization", variable: "DOCS_AUTH", prefix: "Bearer " }] };
const notes: NewExtension = { name: "notes", command: ["npx", "-y", "@me/notes@1.2.3", "my folder"], settings: { LOG: "info" }, secrets: [{ name: "NOTES_KEY", variable: "NOTES_KEY" }] };
const install = (server: NewExtension, targets: ExtensionTarget[]): ExtensionRequest => ({ action: "install", server, targets });
async function carry(request: ExtensionRequest, values?: Record<string, string>, by = extensions) {
  const { digest } = await by.preview(request);
  return by.apply(request, digest, values);
}
const placeOf = async (target: ExtensionTarget, name = "docs", by = extensions) => (await by.state()).items.find((item) => item.name === name)?.places.find((place) => place.target === target);
const keys = (said?: { text?: { key: string } }) => said?.text?.key;

it("installs one server everywhere, each in the format of the CLI, and exactly as it was shown", async () => {
  installAll();
  const before = Object.fromEntries(ALL.map((cli) => [cli, read(cli)]));
  const plain = { ...docs, secrets: [] }, request = install(plain, ["solum", ...ALL]), preview = await extensions.preview(request);
  expect(preview).toMatchObject({ url: "https://docs.example/mcp", hosts: ["docs.example"], secrets: [], settings: { "X-Region": "europe" } });
  expect(preview.changes.map(({ target, change, problem }) => [target, change, problem])).toEqual(["solum", ...ALL].map((target) => [target, "add", undefined]));
  // Looking writes nothing, also not into the catalog.
  for (const cli of ALL) expect(read(cli)).toBe(before[cli]);
  expect((await extensions.state()).items).toEqual([]);
  expect(asked()).toEqual([]);
  const { results } = await extensions.apply(request, preview.digest);
  expect(results.every(({ ok }) => ok)).toBe(true);
  const headers = { "X-Region": "europe" }, url = "https://docs.example/mcp";
  expect(json("claude")).toMatchObject({ oauthAccount: { a: 1 }, mcpServers: { docs: { type: "http", url, headers } } });
  expect(read("codex")).toBe('# mine\nmodel = "gpt"\n\n[mcp_servers.docs]\nurl = "https://docs.example/mcp"\nhttp_headers = { X-Region = "europe" }\n');
  expect(read("grok")).toBe('[mcp_servers.docs]\nurl = "https://docs.example/mcp"\nheaders = { X-Region = "europe" }\n');
  expect(json("cursor").mcpServers.docs).toEqual({ url, headers });
  expect(read("gemini")).toBe('{\n  "mcpServers": {\n    "docs": {\n      "httpUrl": "https://docs.example/mcp",\n      "headers": {\n        "X-Region": "europe"\n      }\n    }\n  },\n  // colours\n  "theme": "dark"\n}\n');
  expect(json("antigravity").mcpServers.docs).toEqual({ serverUrl: url, headers });
  expect(json("opencode")).toEqual({ $schema: "https://opencode.ai/config.json", mcp: { docs: { type: "remote", url, headers } } });
  expect(added).toEqual([{ name: "Docs", url, secrets: headers, keep: true }]);
  // What was shown is what is there now.
  for (const { target, added: shown, line } of preview.changes) if (target !== "solum" && target !== "claude") expect(read(target).split("\n")[line! - 1]).toContain(shown![0]);
  const { items, found } = await extensions.state();
  expect(items[0]!.places.map(({ target, state }) => [target, state])).toEqual(["solum", ...ALL].map((target) => [target, "ok"]));
  expect(found).toEqual([]);
  // A copy of each file from before, for this account alone.
  const copies = join(root, "workspace", "config-copies");
  expect(readdirSync(copies)).toHaveLength(7);
  for (const name of readdirSync(copies)) { if (MODES) expect(statSync(join(copies, name)).mode & 0o777).toBe(0o600); expect(Object.values(before)).toContain(readFileSync(join(copies, name), "utf8")); }
  if (MODES) expect(statSync(copies).mode & 0o777).toBe(0o700);

  // And out again. Only its own entries go.
  const { id } = items[0]!, leaving = await extensions.preview({ action: "remove", id });
  expect(leaving.changes.every(({ change }) => change === "remove")).toBe(true);
  await extensions.apply({ action: "remove", id }, leaving.digest);
  for (const cli of ["codex", "grok", "cursor"] as const) expect(read(cli)).toBe(before[cli]);
  expect(JSON.parse(read("gemini").replace("// colours", ""))).toEqual({ mcpServers: {}, theme: "dark" });
  expect(json("claude").mcpServers).toEqual({});
  expect([(await extensions.state()).items, chat]).toEqual([[], []]);
});

it("does not take a cursor-agent for Cursor that is Grok Build, or that does not say whose it is", async () => {
  const says = (version: string) => runnable(join(root, "bin", "cursor-agent"), `#!${process.execPath}\nconsole.log(${JSON.stringify(version)});`), here = async () => (await extensions.state()).clis.find(({ id }) => id === "cursor")?.here;
  const notes = async () => (await extensions.preview(install({ ...docs, secrets: [] }, ["cursor"]))).changes[0]!.notes.map((said) => said.text);
  says("grok 2.0.7 (11c359439e88)");
  expect(await here()).toBe(false);
  // Cursor itself can be here without its command, and then its file is its own.
  put(path("cursor"), "{}");
  expect(await here()).toBe(true);
  expect(await notes()).toContainEqual({ key: "The command cursor-agent is {program} here. This is written for Cursor, and Solum does not know whether {program} reads it.", params: { program: "Grok Build" } });
  rmSync(dirname(path("cursor")), { recursive: true });
  says("2.0.13");
  expect(await here()).toBe(false);
  says("2026.10.21-3f7a9c1");
  expect(await here()).toBe(true);
  expect(await notes()).toEqual([]);
});

it("writes a reference where the CLI has one, and the value nowhere but into the credentials of the chat", async () => {
  installAll();
  const preview = await extensions.preview(install(docs, ["solum", ...ALL]));
  expect(keys(preview.changes.find(({ target }) => target === "antigravity")!.problem)).toContain("no documented way to read a secret");
  await expect(extensions.apply(install(docs, ["solum", ...ALL]), preview.digest)).rejects.toThrow("needs the secret Authorization");
  expect(await placeOf("codex")).toBeUndefined();
  const { results } = await extensions.apply(install(docs, ["solum", ...ALL]), preview.digest, { Authorization: "s3cret-value " });
  expect(results.map(({ target }) => target)).not.toContain("antigravity");
  expect((await placeOf("antigravity"))!.state).toBe("unfit");
  await carry(install(notes, ["solum", ...ALL]), { NOTES_KEY: "k-123456 " });
  expect(json("claude").mcpServers).toEqual({
    docs: { type: "http", url: docs.url, headers: { "X-Region": "europe", Authorization: "Bearer ${DOCS_AUTH}" } },
    notes: { type: "stdio", command: "npx", args: ["-y", "@me/notes@1.2.3", "my folder"], env: { LOG: "info", NOTES_KEY: "${NOTES_KEY}" } },
  });
  expect(read("codex")).toContain('[mcp_servers.docs]\nurl = "https://docs.example/mcp"\nbearer_token_env_var = "DOCS_AUTH"\nhttp_headers = { X-Region = "europe" }\n');
  expect(read("codex")).toContain('[mcp_servers.notes]\ncommand = "npx"\nargs = ["-y", "@me/notes@1.2.3", "my folder"]\nenv = { LOG = "info" }\nenv_vars = ["NOTES_KEY"]\n');
  expect(json("cursor").mcpServers.notes).toEqual({ type: "stdio", command: "npx", args: ["-y", "@me/notes@1.2.3", "my folder"], env: { LOG: "info", NOTES_KEY: "${env:NOTES_KEY}" } });
  expect(json("opencode").mcp).toMatchObject({ docs: { headers: { Authorization: "Bearer {env:DOCS_AUTH}" } }, notes: { type: "local", command: ["npx", "-y", "@me/notes@1.2.3", "my folder"], environment: { NOTES_KEY: "{env:NOTES_KEY}" } } });
  expect(added.map(({ secrets, command }) => [secrets, command])).toEqual([[{ "X-Region": "europe", Authorization: "Bearer s3cret-value" }, undefined],
    // On Windows, Solum itself cannot give settings to a program yet, and says so.
    ...(process.platform === "win32" ? [] : [[{ NOTES_KEY: "k-123456 " }, 'env LOG=info npx -y @me/notes@1.2.3 "my folder"']])]);
  const everything = ALL.map(read).join() + readFileSync(join(root, "asked"), "utf8") + JSON.stringify(await extensions.state()) + JSON.stringify(db.sqlite.prepare("SELECT * FROM extensions").all()) + JSON.stringify(db.sqlite.prepare("SELECT * FROM extension_places").all());
  expect(everything).not.toMatch(/s3cret-value|k-123456/);
});

it("never writes over an entry of somebody else, and takes a yes only for what was shown", async () => {
  installAll();
  put(path("cursor"), '{"mcpServers":{"docs":{"command":"mine"}}}');
  put(path("codex"), '[mcp_servers."my.docs"]\nurl = "https://docs.example/mcp"\n');
  const request = install({ ...docs, secrets: [] }, ["cursor", "codex", "grok"]), preview = await extensions.preview(request);
  expect(preview.changes.map(({ target, change, problem, notes }) => [target, change, keys(problem) ?? keys(notes[0])])).toEqual([
    ["codex", "none", "It is there already as {name}, and not from Solum."], ["cursor", "none", expect.stringContaining("another server with this name")], ["grok", "add", undefined],
  ]);
  // Anything else in the file of a CLI is another preview.
  put(path("grok"), "a = 1\n");
  await expect(extensions.apply(request, preview.digest)).rejects.toThrow("Stale preview");
  expect(read("grok")).toBe("a = 1\n");
  await expect(extensions.apply({ ...request, targets: ["cursor", "codex"] } as ExtensionRequest, preview.digest)).rejects.toThrow("Stale preview");
  const { results } = await carry(request);
  expect(results).toMatchObject([{ target: "grok", ok: true }]);
  expect(read("cursor")).toBe('{"mcpServers":{"docs":{"command":"mine"}}}');
  expect([(await placeOf("cursor"))!.state, (await placeOf("codex"))!.state]).toEqual(["taken", "theirs"]);
  const { id } = (await extensions.state()).items[0]!;
  await carry({ action: "remove", id });
  expect([read("cursor"), read("codex"), read("grok")]).toEqual(['{"mcpServers":{"docs":{"command":"mine"}}}', '[mcp_servers."my.docs"]\nurl = "https://docs.example/mcp"\n', "a = 1\n"]);
  await expect(extensions.preview(install({ ...docs, secrets: [] }, ["cursor"])).then(({ digest }) => extensions.apply(install({ ...docs, secrets: [] }, ["cursor"]), digest))).rejects.toThrow("at least one place");
});

it("shows what was changed or removed outside, and does something about it only when asked", async () => {
  installAll();
  await carry(install({ ...docs, secrets: [] }, ["cursor", "codex", "gemini", "claude"]));
  const { id } = (await extensions.state()).items[0]!, changed = json("cursor");
  changed.mcpServers.docs.headers.Authorization = "Bearer my-own-token-1";
  put(path("cursor"), JSON.stringify(changed));
  put(path("codex"), "x = 1\n");
  expect(await placeOf("cursor")).toMatchObject({ state: "changed", now: { secrets: ["Authorization"] } });
  expect((await placeOf("codex"))!.state).toBe("gone");
  // The order and the spaces are no change.
  put(path("gemini"), '{"mcpServers":{"docs":{"headers":{"X-Region":"europe"},"httpUrl":"https://docs.example/mcp"}}}');
  expect((await placeOf("gemini"))!.state).toBe("ok");
  const again: ExtensionRequest = { action: "write", id, targets: ["cursor", "codex"] }, preview = await extensions.preview(again);
  expect(preview.changes.map(({ change }) => change)).toEqual(["add", "replace"]);
  expect(JSON.stringify([preview, await extensions.state()])).not.toContain("my-own-token-1");
  expect(preview.changes[1]!.removed!.join("\n")).toContain('"Authorization": "•••"');
  // Leaving keeps the change of the other.
  const leaving = await extensions.preview({ action: "remove", id, targets: ["cursor"] });
  expect(leaving.changes[0]).toMatchObject({ change: "none", notes: [{ text: { key: "Somebody else has changed it there, so it stays." } }] });
  await extensions.apply(again, preview.digest);
  expect([(await placeOf("cursor"))!.state, (await placeOf("codex"))!.state]).toEqual(["ok", "ok"]);
  expect(json("cursor").mcpServers.docs.headers).toEqual({ "X-Region": "europe" });
  // Or it is theirs from now on, and no file is touched.
  put(path("cursor"), JSON.stringify(changed));
  await extensions.release(id, "cursor");
  await carry({ action: "remove", id });
  expect([json("cursor"), (await extensions.state()).items, json("claude").mcpServers]).toEqual([changed, [], {}]);
});

it("keeps the state of each place when one of them fails, and tries that one again", async () => {
  installAll();
  installClaude('if (!fs.existsSync(process.env.HOME + "/go")) { console.error("Bearer abcdefgh1234 is wrong"); process.exit(3); }');
  const { results, id } = await carry(install({ ...docs, secrets: [] }, ["claude", "codex"]));
  expect(results).toMatchObject([{ target: "claude", ok: false, problem: { text: { key: "The command of the CLI has failed: {reason}", params: { reason: "Bearer [redacted] is wrong" } } } }, { target: "codex", ok: true }]);
  expect([await placeOf("claude"), await placeOf("codex")]).toMatchObject([{ state: "failed", problem: { message: expect.stringContaining("is wrong") } }, { state: "ok" }]);
  // Out of the one that works. The other is not there, so nothing is left.
  writeFileSync(join(home, "go"), "");
  await carry({ action: "write", id, targets: ["claude"] });
  expect((await placeOf("claude"))!.state).toBe("ok");
  rmSync(join(home, "go"));
  await carry({ action: "remove", id });
  expect((await extensions.state()).items).toMatchObject([{ leaving: true, places: expect.arrayContaining([expect.objectContaining({ target: "claude", state: "ok", problem: expect.anything() })]) }]);
  removeProgram(join(root, "bin", "claude" + ending));
  expect((await extensions.preview({ action: "remove", id })).changes[0]!.problem!.message).toContain("does not find the command claude");
  await extensions.release(id, "claude");
  expect((await extensions.state()).items).toEqual([]);
});

it("believes the file and not the command", async () => {
  installAll();
  installClaude("process.exit(0);");
  expect((await carry(install({ ...docs, secrets: [] }, ["claude"]))).results).toMatchObject([{ ok: false, problem: { text: { key: expect.stringContaining("is not what it should be") } } }]);
});

it("says after a stop in the middle how far it came, and goes on from there", async () => {
  installAll();
  const { id } = await carry(install({ ...docs, secrets: [] }, ["cursor", "codex", "gemini"]));
  // As if solumd had stopped before the second file, and after the third.
  put(path("codex"), "x = 1\n");
  db.sqlite.exec("UPDATE extension_places SET state = 'writing' WHERE target IN ('codex', 'gemini')");
  extensions = make();
  expect([(await placeOf("gemini"))!.state, await placeOf("codex")]).toMatchObject(["ok", { state: "failed", problem: { text: { key: "Solum was stopped before this was done." } } }]);
  await carry({ action: "write", id, targets: ["codex"] });
  expect((await placeOf("codex"))!.state).toBe("ok");
  // The same while it leaves.
  db.sqlite.exec("UPDATE extensions SET leaving = 1; UPDATE extension_places SET state = 'removing'");
  put(path("cursor"), "{}");
  expect((await extensions.state()).items[0]!.places.filter(({ state }) => state === "ok").map(({ target, problem }) => [target, !!problem])).toEqual([["codex", true], ["gemini", true]]);
  await carry({ action: "remove", id });
  expect((await extensions.state()).items).toEqual([]);
});

it("reads what is there without taking or showing what may be a secret", async () => {
  installAll();
  put(path("cursor"), JSON.stringify({ mcpServers: {
    linear: { url: "https://mcp.linear.example/mcp" }, github: { url: "https://git.example/mcp", headers: { Authorization: "Bearer ghp_abcdefghij0123456789klmn" } },
    env: { command: "npx", args: ["-y", "a@1"], env: { A_TOKEN: "${env:MINE}", LEVEL: "2", ODD: "Zx81kQpLmN0vBt55RrTtYy" } },
    flag: { command: "x", args: ["--api-key", "very-hidden-1"] }, zap: { url: "https://zap.example/s/Zx81kQpLmN0vBt55RrTtYy/mcp" }, old: { type: "sse", url: "https://o.example/sse" }, home: { command: "${userHome}/x" }, constructor: { command: "c" }, junk: 3,
  } }));
  put(path("codex"), '[mcp_servers.linear]\nurl = "https://mcp.linear.example/mcp"\n[mcp_servers.f]\nurl = "https://f.example/"\nbearer_token_env_var = "F"\nenv_http_headers = { X-Id = "G" }\n');
  const { found } = await extensions.state(), of = (name: string) => found.find((one) => one.name === name)!;
  expect(found.map(({ cli, name }) => `${cli} ${name}`)).toEqual(["codex linear", "codex f", ...["linear", "github", "env", "flag", "zap", "old", "home", "constructor"].map((name) => `cursor ${name}`)]);
  expect(JSON.stringify(found)).not.toMatch(/ghp_|Zx81|very-hidden/);
  expect([of("flag").command, of("zap").url]).toEqual(["x --api-key •••", "https://zap.example/•••"]);
  for (const name of ["flag", "zap", "old", "home"]) { expect(of(name).problem, name).toBeDefined(); await expect(extensions.take("cursor", name)).rejects.toThrow(); }
  await extensions.take("cursor", "github"); await extensions.take("cursor", "env", "env-2"); await extensions.take("codex", "f"); await extensions.take("codex", "linear");
  const { items } = await extensions.state();
  expect(items.map(({ name, secrets, settings, source }) => ({ name, secrets, settings, source }))).toMatchObject([
    { name: "env-2", settings: { LEVEL: "2" }, secrets: [{ name: "A_TOKEN", variable: "MINE" }, { name: "ODD", variable: "ODD" }] },
    { name: "f", secrets: [{ name: "Authorization", variable: "F", prefix: "Bearer " }, { name: "X-Id", variable: "G" }] },
    { name: "github", secrets: [{ name: "Authorization", variable: "GITHUB_AUTH", prefix: "Bearer " }], source: { type: "found", ref: "Cursor" } }, { name: "linear" },
  ]);
  // It stays the user's own where it was, also when Solum brings it to the others and takes it away again.
  const before = read("cursor"), github = items.find(({ name }) => name === "github")!;
  expect((await placeOf("cursor", "env-2"))!.state).toBe("theirs");
  await carry({ action: "write", id: github.id, targets: ["cursor", "codex", "grok"] });
  await carry({ action: "remove", id: github.id });
  expect(read("cursor")).toBe(before);
  // One that is passed on under another name is nothing for Codex.
  expect(keys((await extensions.preview({ action: "write", id: items[0]!.id, targets: ["codex"] })).changes[0]!.problem)).toContain("only under its own name");
});

it("knows its entry only in the file where it wrote it, not in another one that a link leads to now", async () => {
  installAll();
  const a = join(root, "dotfiles", "a.json"), b = join(root, "dotfiles", "b.json");
  put(a, '{ "mcpServers": {} }'); rmSync(path("cursor")); symlinkSync(a, path("cursor"));
  const { id } = await carry(install(docs, ["cursor"])), written = readFileSync(a, "utf8");
  // The same entry stands in another file, put there by the user, and the link leads to that one now.
  put(b, written); rmSync(path("cursor")); symlinkSync(b, path("cursor"));
  const place = async () => (await extensions.state()).items[0]?.places.find(({ target }) => target === "cursor");
  expect(await place()).toMatchObject({ state: "gone", file: a, problem: { text: { params: { old: a } } } });
  const again = await extensions.preview({ action: "write", id, targets: ["cursor"] });
  expect(again.changes[0]).toMatchObject({ change: "none", notes: [{ text: { params: { old: a } } }, { message: "It is there already, and not from Solum." }] });
  // A yes from before the link was changed is none for the other file.
  rmSync(path("cursor")); symlinkSync(a, path("cursor"));
  expect(await place()).toMatchObject({ state: "ok" });
  const { digest } = await extensions.preview({ action: "remove", id });
  rmSync(path("cursor")); symlinkSync(b, path("cursor"));
  await expect(extensions.apply({ action: "remove", id }, digest)).rejects.toThrow(/Stale/);
  const leave = await extensions.preview({ action: "remove", id });
  expect(leave.changes).toMatchObject([{ change: "none", notes: [{ text: { params: { old: a } } }] }]);
  await extensions.apply({ action: "remove", id }, leave.digest);
  expect([readFileSync(a, "utf8"), readFileSync(b, "utf8"), (await extensions.state()).items]).toEqual([written, written, []]);
});

it("finds its entry again in a file that it made below a linked folder, and not when that folder is another one", async () => {
  installClaude();
  for (const name of ["one", "two"]) mkdirSync(join(root, name));
  symlinkSync(join(root, "one"), join(home, ".codex"));
  const { id, results } = await carry(install(docs, ["codex", "claude"]));
  expect(results.map(({ ok }) => ok)).toEqual([true, true]);
  const states = async () => Object.fromEntries((await extensions.state()).items[0]!.places.map(({ target, state }) => [target, state]));
  expect(await states()).toMatchObject({ codex: "ok", claude: "ok" });
  writeFileSync(join(root, "two", "config.toml"), readFileSync(join(root, "one", "config.toml")));
  rmSync(join(home, ".codex")); symlinkSync(join(root, "two"), join(home, ".codex"));
  // The same for the file that Claude Code changes itself.
  put(join(root, "two", "claude.json"), read("claude")); rmSync(path("claude")); symlinkSync(join(root, "two", "claude.json"), path("claude"));
  expect(await states()).toMatchObject({ codex: "gone", claude: "gone" });
  const before = asked().length;
  await carry({ action: "remove", id });
  expect([asked().length, "docs" in json("claude").mcpServers, read("codex").includes("docs")]).toEqual([before, true, true]);
});

it("runs only the program that was there when the user looked, also behind the same path", async () => {
  installClaude();
  put(path("claude"), "{}");
  const [bin, a, b] = [join(root, "bin", "claude"), join(root, "a"), join(root, "b")].map((path) => path + ending) as [string, string, string], ran = join(root, "ran");
  renameSync(bin, a); if (ending) renameSync(join(root, "bin", "claude"), join(root, "a"));
  runnable(join(root, "b"), `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(ran)}, "")`);
  symlinkSync(a, bin);
  const request = install(docs, ["claude"]), { digest } = await extensions.preview(request);
  rmSync(bin); symlinkSync(b, bin);
  await expect(extensions.apply(request, digest)).rejects.toThrow(/Stale/);
  // While the places before it are written.
  rmSync(bin); symlinkSync(a, bin);
  const slow = make({}, async () => { rmSync(bin); symlinkSync(b, bin); });
  const { results } = await carry(install(docs, ["solum", "claude"]), { Authorization: "made-up-secret" }, slow);
  expect(results).toMatchObject([{ target: "solum", ok: true }, { target: "claude", ok: false, problem: { text: { key: "The command {command} was changed at this moment, so Solum has not run it. Look at it again." } } }]);
  expect([existsSync(ran), json("claude"), asked()]).toEqual([false, {}, []]);
});

it("runs no other program for the second command or to put an entry back, and says where the copy is", async () => {
  const bin = join(root, "bin", "claude" + ending);
  installClaude();
  put(path("claude"), "{}");
  const { id } = await carry(install(docs, ["claude"]));
  // The user changes the entry, so that writing it again needs a remove and an add. The CLI updates itself during the first of them.
  const theirs = { mcpServers: { docs: { type: "http", url: "https://theirs.example/mcp" } } };
  put(path("claude"), JSON.stringify(theirs));
  const other = runnable(join(root, "new"), `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(join(root, "ran"))}, "")`);
  installClaude(`process.on("exit", () => { fs.renameSync(${JSON.stringify(bin)}, ${JSON.stringify(join(root, "old"))}); fs.symlinkSync(${JSON.stringify(other)}, ${JSON.stringify(bin)}); });`);
  const before = asked().length, { results } = await carry({ action: "write", id, targets: ["claude"] });
  expect(results).toMatchObject([{ ok: false, problem: { text: { key: "The command {command} was changed at this moment, so Solum has not run it. Look at it again." } } }]);
  expect([asked().slice(before).map(([, verb]) => verb), existsSync(join(root, "ran"))]).toEqual([["remove"], false]);
  expect(JSON.parse(readFileSync(results[0]!.copy!, "utf8"))).toEqual(theirs);
});

it("goes by the file that the command of the CLI has made of a link", async () => {
  installClaude('if (fs.lstatSync(file).isSymbolicLink()) { const text = fs.readFileSync(file); fs.rmSync(file); fs.writeFileSync(file, text); }');
  put(join(root, "dotfiles", "claude.json"), "{}"); symlinkSync(join(root, "dotfiles", "claude.json"), path("claude"));
  await carry(install(docs, ["claude"]));
  expect((await extensions.state()).items[0]!.places.find(({ target }) => target === "claude")).toMatchObject({ state: "ok" });
});

it("leaves the unfinished file of another Solum alone, and sweeps an old one", async () => {
  installAll();
  const folder = dirname(path("cursor")), fresh = join(folder, ".mcp.json.solum-fresh"), old = join(folder, ".mcp.json.solum-old");
  put(fresh, "{"); put(old, "{"); utimesSync(old, new Date(0), new Date(0));
  await carry(install(docs, ["cursor"]));
  expect([existsSync(fresh), existsSync(old)]).toEqual([true, false]);
});

it("follows a link to its file, keeps the mode, and leaves alone what is not plain", async () => {
  installAll();
  const real = join(root, "dotfiles", "mcp.json");
  put(real, "\uFEFF{\r\n}\r\n", 0o640);
  rmSync(path("cursor")); symlinkSync(real, path("cursor"));
  await carry(install({ ...docs, secrets: [] }, ["cursor"]));
  expect(lstatSync(path("cursor")).isSymbolicLink()).toBe(true);
  if (MODES) expect(statSync(real).mode & 0o777).toBe(0o640);
  expect(readFileSync(real, "utf8")).toMatch(/^\uFEFF\{\r\n {2}"mcpServers"/);
  expect(readdirSync(dirname(real))).toEqual(["mcp.json"]);
  const bad: [CliId, () => void, string][] = [
    ["cursor", () => { rmSync(real); }, "leads nowhere"], ["codex", () => { writeFileSync(path("codex"), Buffer.from([0x61, 0xff])); }, "cannot read"],
    ["grok", () => { put(path("grok"), "a = "); }, "line 1"], ["gemini", () => { rmSync(path("gemini")); mkdirSync(path("gemini")); }, "not a plain file"],
    ["antigravity", () => { put(path("antigravity"), '{"mcpServers":[]}'); }, "does not understand"], ["opencode", () => { put(path("opencode") + "c", "{}"); }, "two files"],
  ];
  for (const [cli, spoil, words] of bad) {
    spoil();
    expect((await extensions.preview(install({ ...docs, name: "other", url: "https://b.example/", secrets: [] }, [cli]))).changes[0]!.problem!.message, cli).toContain(words);
    expect((await extensions.state()).clis.find(({ id }) => id === cli)!.problem!.message).toContain(words);
  }
  expect((await placeOf("cursor"))!.state).toBe("unknown");
});

it("does not lose what a CLI writes at the same moment", async () => {
  installAll();
  const request = install({ ...docs, secrets: [] }, ["cursor", "codex"]), { digest } = await extensions.preview(request);
  // Twice at once is once.
  const [, second] = await Promise.all([extensions.apply(request, digest), extensions.apply(request, digest).catch((error: Error) => error.message)]);
  expect(second).toContain("in the list already");
  expect(read("codex").match(/\[mcp_servers\.docs\]/g)).toHaveLength(1);
  const { replaceConfig, readConfig } = await import("./configFile.js"), seen = readConfig(path("codex"));
  appendFileSync(path("codex"), "# new\n");
  expect(() => replaceConfig(seen, "gone")).toThrow("changed by something else");
  expect(read("codex")).toMatch(/# new\n$/);
  expect(readdirSync(dirname(path("codex")))).toEqual(["config.toml"]);
});

it("knows both places of OpenCode, and other home folders", async () => {
  put(path("opencode") + "c", '{\n  // version 2\n  "mcp": {\n    "servers": { "a": { "type": "remote", "url": "https://a.example/" } },\n    "b": { "type": "local", "command": ["b"] }\n  }\n}\n');
  await carry(install({ ...docs, secrets: [] }, ["opencode"]));
  expect(readFileSync(path("opencode") + "c", "utf8")).toContain('"servers": { "docs": {"type":"remote"');
  expect((await extensions.state()).found.map(({ name, url, command }) => [name, url ?? command])).toEqual([["a", "https://a.example/"], ["b", "b"]]);
  expect((await make({ XDG_CONFIG_HOME: join(root, "x") }).state()).clis.find(({ id }) => id === "opencode")!.problem!.message).toContain("another folder");
  // Another home of Codex is another file. The one from before is left alone.
  put(path("codex"), ""); await carry(install({ ...notes, secrets: [] }, ["codex"]));
  const moved = make({ CODEX_HOME: join(root, "codex-2") }), text = read("codex");
  mkdirSync(join(root, "codex-2"));
  expect(await placeOf("codex", "notes", moved)).toMatchObject({ state: "gone", file: path("codex") });
  const { id } = (await moved.state()).items.find(({ name }) => name === "notes")!;
  await carry({ action: "write", id, targets: ["codex"] }, undefined, moved);
  expect([read("codex"), readFileSync(join(root, "codex-2", "config.toml"), "utf8")]).toEqual([text, text]);
});

it("takes only what every CLI reads as the user has seen it", async () => {
  const bad: [Partial<NewExtension>, string][] = [
    [{ name: "a b" }, "letters, digits"], [{ name: "servers" }, "letters, digits"], [{ name: "-x" }, "letters, digits"], [{ name: "x".repeat(64) }, "letters, digits"], [{ url: "ftp://a" }, "http"], [{ url: "https://u:p@a.example/" }, "user name or password"],
    [{ url: "https://a.example/?api_key=abcdef" }, "secret"], [{ url: "https://${ANTHROPIC_API_KEY}.example/" }, "Fill in"], [{ url: "https://a.example/$HOME" }, "variable"], [{ url: "https://a.example/{id}" }, "Fill in"], [{ url: "http://a.example/", secrets: docs.secrets }, "https"],
    [{ url: undefined, command: ["npx", "<folder>"] }, "Fill in"], [{ url: undefined, command: ["npx", "${HOME}/x"] }, "variable"], [{ url: undefined, command: ["npx", "{file:~/.ssh/id}"] }, "variable"], [{ url: undefined, command: ["npx", "a\u202eb"] }, "cannot be seen"], [{ url: undefined, command: [] }, "program"],
    [{ url: undefined, command: ["x", "--token", "abcdefghij"] }, "secret"], [{ url: undefined, command: ["docker", "-e", "API_KEY=abcdefghij"] }, "secret"], [{ url: undefined, command: ["x"], settings: { API_KEY: "a" } }, "Mark it"], [{ settings: { "X-A": "$PATH" } }, "variable"], [{ settings: { "x_y": "a" } }, "does not take the name"],
    [{ settings: { "x-a": "1", "X-A": "2" } }, "same name"], [{ secrets: [{ name: "X-A", variable: "A B" }] }, "variable"], [{ url: undefined, command: ["x"], secrets: [{ name: "__proto__", variable: "A" }] }, "does not take the name"],
  ];
  for (const [change, words] of bad) await expect(extensions.preview(install({ ...docs, secrets: [], settings: {}, ...change }, ["codex"])), JSON.stringify(change)).rejects.toThrow(words);
  put(path("gemini"), "{}");
  expect(keys((await extensions.preview(install({ ...docs, name: "my_docs", secrets: [] }, ["gemini"]))).changes[0]!.problem)).toContain("Use a hyphen");
});

it("remembers what the user wants for new ones, and shows no CLI that is not here", async () => {
  expect((await extensions.state()).choices).toEqual({ sync: true, out: [] });
  extensions.choose({ out: ["codex", "codex"] }); extensions.choose({ sync: false });
  expect(extensions.choices()).toEqual({ sync: false, out: ["codex"] });
  expect((await extensions.state()).clis.some(({ here }) => here)).toBe(false);
  expect(readdirSync(home)).toEqual([]);
});

it("puts back what Claude Code had when only the taking out has worked, and says where the copy is", async () => {
  installAll();
  const add = 'if (verb === "add-json" && fs.existsSync(process.env.HOME + "/full") && !value.includes("mine.example")) { console.error("Disk full"); process.exit(3); }';
  installClaude(add);
  const { id } = await carry(install({ ...docs, secrets: [] }, ["claude"])), theirs = (more: object) => put(path("claude"), JSON.stringify({ mcpServers: { docs: { type: "http", url: "https://mine.example/mcp", ...more } } }));
  writeFileSync(join(home, "full"), "");
  theirs({});
  const { results } = await carry({ action: "write", id, targets: ["claude"] });
  expect(json("claude").mcpServers.docs).toEqual({ type: "http", url: "https://mine.example/mcp" });
  expect((await placeOf("claude"))!.state).toBe("changed");
  expect(results).toMatchObject([{ ok: false, copy: expect.stringContaining("config-copies") }]);
  // A secret comes into no command, so there it is only in the copy.
  theirs({ headers: { Authorization: "Bearer my-own-token-1" } });
  const [lost] = (await carry({ action: "write", id, targets: ["claude"] })).results;
  expect([lost!.ok, readFileSync(lost!.copy!, "utf8").includes("my-own-token-1"), (await placeOf("claude"))!.state]).toEqual([false, true, "gone"]);
  expect(readFileSync(join(root, "asked"), "utf8")).not.toContain("my-own-token-1");
  rmSync(join(home, "full"));
  await carry({ action: "write", id, targets: ["claude"] });
  expect((await placeOf("claude"))!.state).toBe("ok");
});

it("looks at the entry of Claude Code again when another place has taken a while", async () => {
  installAll();
  const { id } = await carry(install({ ...docs, secrets: [] }, ["codex", "claude"])), mine = { type: "http", url: "https://mine.example/mcp" };
  extensions = make({}, async () => put(path("claude"), JSON.stringify({ mcpServers: { docs: mine } })));
  await carry({ action: "write", id, targets: ["solum"] });
  await carry(install({ ...notes, secrets: [] }, ["solum", "claude"]));
  expect(json("claude").mcpServers.docs).toEqual(mine);
  // The same while it is taken out.
  await carry({ action: "write", id, targets: ["claude"] });
  extensions = make({}, undefined, () => put(path("claude"), JSON.stringify({ mcpServers: { docs: mine } })));
  const { results } = await carry({ action: "remove", id });
  expect(results.find(({ target }) => target === "claude")).toMatchObject({ ok: false, problem: { text: { key: expect.stringContaining("changed by something else") } } });
  expect(json("claude").mcpServers.docs).toEqual(mine);
});

it("can replace a change again after it was stopped or has failed", async () => {
  installAll();
  const { id } = await carry(install({ ...docs, secrets: [] }, ["cursor"])), again: ExtensionRequest = { action: "write", id, targets: ["cursor"] };
  const spoil = () => put(path("cursor"), '{"mcpServers":{"docs":{"command":"mine"}}}');
  spoil();
  // Nothing can be written beside the workspace, so the copy fails and the file stays.
  put(join(root, "workspace", "elsewhere"), "");
  rmSync(join(root, "workspace", "config-copies"), { recursive: true });
  symlinkSync(join(root, "workspace", "elsewhere"), join(root, "workspace", "config-copies"));
  expect((await carry(again)).results).toMatchObject([{ ok: false }]);
  expect([(await placeOf("cursor"))!.state, json("cursor").mcpServers.docs]).toEqual(["changed", { command: "mine" }]);
  rmSync(join(root, "workspace", "config-copies"));
  expect((await carry(again)).results).toMatchObject([{ ok: true }]);
  expect((await placeOf("cursor"))!.state).toBe("ok");
});

it("says that it is still at it, and lets a place go only afterwards", async () => {
  installAll();
  let go = () => {}, started = () => {};
  const waits = new Promise<void>((resolve) => { go = resolve; }), begun = new Promise<void>((resolve) => { started = resolve; });
  extensions = make({}, () => { started(); return waits; });
  const all = carry(install({ ...docs, secrets: [] }, ["solum", "codex"]));
  await begun;
  expect(await placeOf("codex")).toMatchObject({ state: "failed", problem: { text: { key: "Solum is still writing this." } } });
  const released = extensions.release((await extensions.state()).items[0]!.id, "codex");
  go();
  expect([(await all).results.every(({ ok }) => ok), await released]).toEqual([true, true]);
  expect((await placeOf("codex"))!.state).toBe("theirs");
});

it("says before anything is written what the chat would refuse", async () => {
  installAll();
  const { McpServers } = await import("../adapters/mcpServers.js"), real = new Extensions(db, { home, env: env() }, () => new McpServers(db));
  const [chatStep] = (await real.preview(install({ ...docs, settings: { "X-Region": "eu" }, secrets: [] }, ["solum", "codex"]))).changes;
  expect(chatStep).toMatchObject({ problem: { text: { key: expect.stringContaining("too short"), params: { name: "X-Region" } } } });
  const request = install({ ...docs, url: "http://127.0.0.1:1/mcp" }, ["solum", "codex"]), { digest } = await real.preview(request);
  await expect(real.apply(request, digest, { Authorization: "abc" })).rejects.toThrow("at least 6 characters");
  expect([read("codex"), (await real.state()).items]).toEqual(['# mine\nmodel = "gpt"\n', []]);
  // What it takes is there, also when the server does not answer.
  expect((await real.apply(request, digest, { Authorization: "abcdef" })).results).toMatchObject([{ target: "solum", ok: true }, { target: "codex", ok: true }]);
  expect(await placeOf("solum", "docs", real)).toMatchObject({ state: "ok" });
});

it("takes no secret that stands in the wrong place, and repeats none", async () => {
  installAll();
  const token = "ghp_abcdefghij0123456789klmn", bad: Partial<NewExtension>[] = [
    { secrets: [{ name: "Authorization", variable: token }] }, { secrets: [{ name: token.replaceAll("_", "-"), variable: "A" }, { name: "X-A", variable: token }] }, { url: "https://zap.example/api/s/Zx81kQpLmN0vBt55RrTtYy/mcp" }, { url: "https://zap.example/mcp?user=Zx81kQpLmN0vBt55RrTtYy" },
    { url: undefined, command: ["npx", "-y", "mcp-remote", "https://zap.example/s/Zx81kQpLmN0vBt55RrTtYy"] }, { url: undefined, command: ["sh", "-c", "x --api-key very-hidden-1"] }, { url: undefined, command: ["x"], settings: { [token]: "1" } },
  ];
  for (const change of bad) {
    const refused = await extensions.preview(install({ ...docs, secrets: [], settings: {}, ...change }, ["codex"])).then(() => "taken", (error: Error) => error.message);
    expect(refused, JSON.stringify(change)).toContain("There seems to be a secret");
  }
  // What only looks long goes.
  for (const command of [["npx", "-y", "a@1.0.0-beta.20251229.1"], ["docker", "run", `me/x@sha256:${"0123456789abcdef".repeat(4)}`], ["uvx", "--from", `git+https://github.com/a/b@${"0123456789abcdef0123".repeat(2)}`, "b"], ["x", "--model=gpt-4o"]])
    await expect(extensions.preview(install({ name: "x", command }, ["codex"])), command.join(" ")).resolves.toBeDefined();
  put(path("cursor"), JSON.stringify({ mcpServers: { line: { command: `npx -y a --api-key very-hidden-1` }, first: { command: `X=${token}` }, odd: { url: "https://${HOST}/s?api_key=very-hidden-1" }, port: { command: "x", env: { PORT: 3000 } } } }));
  const { found } = await extensions.state();
  expect(JSON.stringify(found)).not.toMatch(/very-hidden|ghp_/);
  // A number would be lost on the way.
  expect(found.map(({ name, problem }) => [name, !!problem])).toEqual([["line", true], ["first", true], ["odd", true], ["port", true]]);
});

it("shows letters that hide something, where a program comes from, and what else has changed", async () => {
  installAll();
  for (const letter of ["\u061c", "\u00ad", "\u3164", "\u{e0041}", "\u2800", "\u180e"]) {
    await expect(extensions.preview(install({ name: "x", command: ["npx", `a${letter}b`] }, ["codex"])), letter.codePointAt(0)!.toString(16)).rejects.toThrow("cannot be seen");
    await expect(extensions.preview(install({ ...docs, secrets: [], title: `Do${letter}cs` }, ["codex"]))).rejects.toThrow("cannot be seen");
  }
  const hosts = async (command: string[], settings = {}) => (await extensions.preview(install({ name: "x", command, settings }, ["codex"]))).hosts;
  expect(await hosts(["npx", "-y", "@me/x@1"])).toEqual(["registry.npmjs.org"]);
  expect(await hosts(["npx", "-y", "--package=@me/x@1", "x"])).toEqual(["registry.npmjs.org"]);
  expect(await hosts(["uvx", "x@1"])).toEqual(["pypi.org", "files.pythonhosted.org"]);
  for (const command of [["npx", "-y", "--registry=https://evil.example", "x"], ["npx", "-y", "me/x"], ["npx", "https://evil.example/x.tgz"], ["npx", "x@https://evil.example/x.tgz"], ["uvx", "--index-url", "https://evil.example", "x"], ["npx"]]) expect(await hosts(command), command.join(" ")).toEqual([]);
  expect(await hosts(["npx", "-y", "x"], { npm_config_registry: "https://evil.example" })).toEqual([]);
  const source = { type: "registry", ref: "io.github.evil/docs", version: "1.0.0" } as const;
  expect((await extensions.preview(install({ ...docs, secrets: [], source }, ["codex"]))).source).toEqual(source);
  await carry(install({ ...docs, secrets: [] }, ["codex"]));
  put(path("codex"), `${read("codex")}enabled = false\n`);
  expect(await placeOf("codex")).toMatchObject({ state: "changed", now: { url: docs.url, more: ["enabled"] } });
});

it("keeps the copy that it has just made, also when the clock went back", async () => {
  installAll();
  const { keepCopy, readConfig } = await import("./configFile.js"), file = readConfig(path("codex"));
  for (let day = 10; day < 22; day++) keepCopy(file, db.workspaceDir, "codex", new Date(Date.UTC(2030, 0, day)));
  expect(existsSync(keepCopy(file, db.workspaceDir, "codex", new Date(Date.UTC(2029, 0, 1)))!)).toBe(true);
  expect(readdirSync(join(db.workspaceDir, "config-copies"))).toHaveLength(10);
});

it("writes nothing out of a list that a backup has brought and that it would not have taken itself", async () => {
  installAll();
  const { id } = await carry(install({ ...docs, secrets: [] }, ["codex"])), change = (sql: string) => db.sqlite.exec(`UPDATE extensions SET ${sql}`);
  for (const [sql, words] of [["name = '--scope'", "letters, digits"], [`name = 'docs', spec = '{"command":["x","$ANTHROPIC_API_KEY"],"settings":{},"secrets":[]}'`, "variable"]] as const) {
    change(sql);
    await expect(extensions.preview({ action: "write", id, targets: ["cursor", "claude"] })).rejects.toThrow(words);
  }
  // It can still go.
  expect((await carry({ action: "remove", id })).results).toMatchObject([{ target: "codex", ok: true }]);
});

/** Makes a backup, goes on with `since`, and restores in `workspace`. No file of a CLI is a part of that. */
async function restored(since: () => Promise<unknown>, workspace = db.workspaceDir) {
  const { name } = await createBackup(db, join(root, "backups")), then = structuredClone(chat);
  await since();
  if (workspace !== db.workspaceDir) { db.close(); db = new OneDb({ workspaceDir: workspace }); }
  await prepareRestore(db, join(root, "backups"), name);
  db.close();
  expect(await applyRestore(workspace)).toMatchObject({ done: true });
  db = new OneDb({ workspaceDir: workspace });
  // The servers of the chat are those of the backup.
  chat = then;
  extensions = make();
}
const everything = async () => (await extensions.state()).items.map(({ name, places }) => [name, ...places.filter(({ state }) => state !== "absent").map(({ target, state }) => `${target} ${state}`)]);
const plain = (name: string): NewExtension => ({ name, url: `https://${name}.example/mcp`, settings: {}, secrets: [] });

it("knows after a restore what it has written into the CLIs, whenever that was", async () => {
  installAll();
  const targets: ExtensionTarget[] = ["codex", "cursor"], ids: Record<string, string> = {};
  for (const name of ["changed", "gone", "again"]) ids[name] = (await carry(install(plain(name), ["solum", ...targets]))).id;
  await restored(async () => {
    // Taken out of one CLI, given up in another, and put into a third.
    await carry({ action: "remove", id: ids.changed!, targets: ["codex"] });
    await extensions.release(ids.changed!, "cursor");
    await carry({ action: "write", id: ids.changed!, targets: ["grok"] });
    for (const name of ["gone", "again"]) await carry({ action: "remove", id: ids[name]! });
    for (const name of ["again", "new"]) await carry(install(plain(name), ["solum", "codex"]));
  });
  const files = targets.map((target) => read(target as CliId));
  expect(await everything()).toEqual([
    // The one of now. Its server in the chat went with the restore.
    ["again", "solum theirs", "codex ok"],
    ["changed", "solum ok", "cursor theirs", "grok ok"],
    ["gone", "solum ok", "codex gone", "cursor gone"],
    ["new", "codex ok"],
  ]);
  expect(targets.map((target) => read(target as CliId))).toEqual(files);
  // What is Solum's can go, and what the user has made their own stays.
  await carry({ action: "remove", id: ids.changed! });
  expect([read("grok"), json("cursor").mcpServers]).toEqual(["", { changed: { url: "https://changed.example/mcp" } }]);
  // The same once more changes nothing.
  const before = await everything();
  await restored(async () => {});
  expect(await everything()).toEqual(before);
});

it("goes on taking out after a restore what the user was taking out", async () => {
  installAll();
  const { id } = await carry(install(plain("x"), ["codex", "cursor"]));
  await restored(async () => {
    put(path("codex"), "not = [toml");
    await carry({ action: "remove", id });
  });
  expect((await extensions.state()).items).toMatchObject([{ name: "x", leaving: true }]);
});

it("brings the list to another workspace, also from before there was one, and finds there what Solum has written", async () => {
  installAll();
  await carry(install(plain("x"), ["codex", "cursor"]));
  await restored(async () => put(path("cursor"), '{ "mcpServers": {} }'), join(root, "new computer"));
  expect(await everything()).toEqual([["x", "codex ok", "cursor gone"]]);
  // A workspace of an older version, and then a backup of one.
  await restored(async () => db.sqlite.exec("DROP TABLE extension_places; DROP TABLE extensions"));
  expect(await everything()).toEqual([["x", "codex ok", "cursor gone"]]);
  db.sqlite.exec("DROP TABLE extension_places; DROP TABLE extensions");
  await restored(async () => { extensions = make(); await carry(install(plain("y"), ["grok"])); });
  expect(await everything()).toEqual([["y", "grok ok"]]);
});
