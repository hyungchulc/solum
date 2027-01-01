import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { AddedEntry, AddedList, ExtensionTarget, TakenEntry } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { ending, removeProgram, runnable } from "../../../scripts/testing/stand-in.mjs";

let dir: string, home: string, ctx: SolumContext, server: http.Server;
const at = { claude: ".claude.json", codex: ".codex/config.toml", cursor: ".cursor/mcp.json", grok: ".grok/config.toml", gemini: ".gemini/settings.json", opencode: ".config/opencode/opencode.json" };
type Cli = keyof typeof at;
const file = (cli: Cli) => join(home, at[cli]), read = (cli: Cli) => readFileSync(file(cli), "utf8");
const put = (path: string, text: string, mode = 0o600) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); chmodSync(path, mode); };
/** What the user has there, with comments and an order of their own. */
const MINE: Record<Cli, string> = {
  claude: JSON.stringify({ oauthAccount: { a: 1 }, mcpServers: { own: { type: "http", url: "https://own.example/" } }, projects: {} }, null, 2),
  codex: '# mine\nmodel = "gpt" # the big one\n\n[mcp_servers.own]\nurl = "https://own.example/"\n\n[tui]\ntheme = "x"\n',
  cursor: '{\n  // my servers\n  "mcpServers": {\n    "own": { "url": "https://own.example/" } // keep\n  }\n}\n',
  grok: "", gemini: '{\r\n  // colours\r\n  "theme": "dark"\r\n}\r\n', opencode: '{ "$schema": "https://opencode.ai/config.json" }\n',
};
/** A stand-in that does with its file what Claude Code does. `more` runs first, with the verb and the name. */
const claude = (more = "") => runnable(join(dir, "bin", "claude"), `#!${process.execPath}
  const fs = require("node:fs"), [, , , verb, , , name, value] = process.argv, file = process.env.HOME + "/.claude.json"; ${more}
  const all = JSON.parse(fs.readFileSync(file, "utf8")); all.mcpServers ??= {};
  if (verb === "remove") delete all.mcpServers[name]; else all.mcpServers[name] = JSON.parse(value);
  fs.writeFileSync(file, JSON.stringify(all, null, 2));`);

async function open() {
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, cliPlace: { home, env: { PATH: join(dir, "bin") } } });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
}
async function close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); ctx.db.close(); }
beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "solum-added-"))); home = join(dir, "home");
  for (const cli of Object.keys(at) as Cli[]) put(file(cli), MINE[cli]);
  mkdirSync(join(dir, "bin")); claude();
  put(join(dir, "mine", "notes", "SKILL.md"), "---\nname: notes\ndescription: Makes notes.\n---\nDo it.\n");
  await open();
});
afterEach(async () => { await close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
async function install(name: string, targets: ExtensionTarget[], more: object = { url: `https://${name}.example/mcp`, secrets: [{ name: "Authorization", variable: "A_TOKEN", prefix: "Bearer " }] }) {
  const request = { action: "install", server: { name, ...more }, targets }, { data: { preview } } = await call("POST", "extensions/preview", { request });
  const { status, data } = await call("POST", "extensions/apply", { request, digest: preview.digest, values: { Authorization: "tell-nobody-1" } });
  expect([status, data.results.map(({ ok }: { ok: boolean }) => ok)]).toEqual([200, targets.map(() => true)]);
  return data.state.items.find((item: { name: string }) => item.name === name).id as string;
}
async function installSkill(folders = ["agents", "claude"]) {
  const { data: { found } } = await call("POST", "skills/find", { text: join(dir, "mine") }), { data: { skill } } = await call("POST", "skills/look", { source: { ...found.source, path: found.paths[0] } });
  const request = { action: "install", skill, folders };
  await call("POST", "skills/apply", { request, digest: (await call("POST", "skills/preview", { request })).data.preview.digest });
}
const list = async () => (await call("GET", "removal")).data.added as AddedList;
const takeOut = (digest: string, workspace = join(dir, "workspace")) => call("POST", "removal/added", { workspace, digest });
const short = (entries: AddedEntry[]) => entries.map(({ name, programs, file, goes }) => [name, programs.join(), file.slice(home.length + 1).replaceAll("\\", "/"), goes]);
const why = (entries: { notes: { message: string }[] }[]) => entries.map(({ notes }) => notes.map(({ message }) => message).join(" "));
const done = (taken: TakenEntry[]) => taken.map(({ name, programs, ok, problem }) => [name, programs.join(), ok || problem!.message]);
const CHANGED = (path: string) => `${path} was changed by something else at this moment, so Solum has not touched it. Look at it again.`;

it("takes out everything that Solum has added, as it was shown, and leaves each file as it was before", async () => {
  await install("docs", ["claude", "codex", "cursor", "grok", "gemini", "opencode"]);
  await install("notes", ["claude", "codex", "cursor"], { command: "npx -y @me/notes@1.2.3" });
  await installSkill();
  const { entries, digest } = await list();
  expect(short(entries)).toEqual([
    ["docs", "Claude Code", at.claude, true], ["notes", "Claude Code", at.claude, true], ["docs", "Codex", at.codex, true], ["notes", "Codex", at.codex, true], ["docs", "Cursor", at.cursor, true], ["notes", "Cursor", at.cursor, true],
    ["docs", "Grok CLI", at.grok, true], ["docs", "Gemini CLI", at.gemini, true], ["docs", "OpenCode", at.opencode, true],
    ["notes", "Codex,Cursor,Grok CLI,Gemini CLI,OpenCode", ".agents/skills/notes", true], ["notes", "Claude Code,Cursor,Grok CLI,OpenCode", ".claude/skills/notes", true],
  ]);
  expect(entries[0]!.commands).toEqual(["claude mcp remove --scope user docs"]);
  // Only a look so far.
  expect(read("codex")).toContain("[mcp_servers.docs]");
  const { status, data } = await takeOut(digest);
  expect([status, done(data.taken).filter(([, , ok]) => ok !== true)]).toEqual([200, []]);
  for (const cli of ["codex", "grok", "cursor"] as const) expect(read(cli), cli).toBe(MINE[cli]);
  // Where Solum had to make the list first, an empty one stays, because it could be the user's by now. The rest is as it was.
  expect(read("gemini")).toBe(MINE.gemini.replace("{", '{\r\n  "mcpServers": {},'));
  expect(JSON.parse(read("opencode"))).toEqual({ ...JSON.parse(MINE.opencode), mcp: {} });
  expect(JSON.parse(read("claude"))).toEqual(JSON.parse(MINE.claude));
  expect([existsSync(join(home, ".agents/skills/notes")), existsSync(join(home, ".claude/skills/notes"))]).toEqual([false, false]);
  expect((await list()).entries).toEqual([]);
  // Solum's own list stays, so the entries can go back in from there.
  expect((await call("GET", "extensions")).data.state.items.map(({ name }: { name: string }) => name)).toEqual(["docs", "notes"]);
  const audit = JSON.stringify((await call("GET", "security")).data.audit);
  expect(audit).toContain(`take out what Solum has added to other programs: server docs (${JSON.stringify(file("claude")).slice(1, -1)})`);
  expect(JSON.stringify([data, entries]) + audit).not.toContain("tell-nobody-1");
}, 20_000);

it("keeps one copy of each file, of how it was before the first entry left", async () => {
  // More than the copies that are kept of one program.
  for (let n = 0; n < 12; n++) await install(`s${n}`, ["codex"], { url: `https://s${n}.example/` });
  const before = read("codex"), { taken } = (await takeOut((await list()).digest)).data as { taken: TakenEntry[] }, copies = taken.flatMap(({ copy }) => copy ?? []);
  expect([taken.length, taken.every(({ ok }) => ok), copies.length, readFileSync(copies[0]!, "utf8"), read("codex")]).toEqual([12, true, 1, before, MINE.codex]);
}, 20_000);

it("takes nothing out of a list that is not the one of now, and nothing without a list, the workspace or the app", async () => {
  await install("docs", ["codex", "cursor"]);
  const { digest } = await list(), stale = { status: 409, data: { text: { key: expect.stringContaining("Stale list: what Solum has added") } } };
  expect((await call("POST", "removal/added", { workspace: join(dir, "workspace"), digest }, {})).status).toBe(403);
  expect((await takeOut(digest, "/elsewhere")).status).toBe(409);
  expect((await call("POST", "removal/added", { workspace: join(dir, "workspace") })).status).toBe(400);
  // Another window adds something.
  await install("more", ["gemini"]);
  expect(await takeOut(digest)).toMatchObject(stale);
  // The user writes into one of the files.
  const next = await list();
  put(file("codex"), read("codex") + "# later\n");
  expect(await takeOut(next.digest)).toMatchObject(stale);
  expect([read("codex"), read("cursor"), read("gemini")].map((text) => text.includes("example/mcp"))).toEqual([true, true, true]);
  expect(((await takeOut((await list()).digest)).data.taken as TakenEntry[]).every(({ ok }) => ok)).toBe(true);
  expect(read("codex")).toBe(MINE.codex + "\n# later\n");
  expect(await takeOut((await list()).digest)).toMatchObject({ status: 400 });
});

it("does it once when two windows press at the same moment", async () => {
  await install("docs", ["claude", "codex"]);
  await installSkill(["agents"]);
  const { digest } = await list(), both = await Promise.all([takeOut(digest), takeOut(digest)]);
  expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
  expect(done(both.find(({ status }) => status === 200)!.data.taken).map(([, , ok]) => ok)).toEqual([true, true, true]);
});

it("leaves what somebody else has changed or put there, and says so", async () => {
  await install("docs", ["codex", "cursor", "grok", "claude"]);
  await installSkill();
  put(file("codex"), read("codex").replace("docs.example", "other.example"));
  put(file("cursor"), MINE.cursor);
  // The same name in the settings of Gemini, by the user.
  put(file("gemini"), '{ "mcpServers": { "docs": { "httpUrl": "https://docs.example/mcp" } } }');
  put(join(home, ".claude/skills/notes/SKILL.md"), "mine now");
  const { entries, digest } = await list(), left = entries.filter(({ goes }) => !goes);
  expect(short(left)).toEqual([["docs", "Codex", at.codex, false], ["docs", "Cursor", at.cursor, false], ["notes", "Claude Code,Cursor,Grok CLI,OpenCode", ".claude/skills/notes", false]]);
  expect(why(left)).toEqual(["Somebody else has changed it there, so it stays.", "It is not there any more.", "Somebody else has changed it there, so it stays."]);
  // What stands there now can have a secret in it, so nothing of it is sent.
  expect(JSON.stringify(entries)).not.toContain("other.example");
  const { taken } = (await takeOut(digest)).data;
  expect(done(taken)).toEqual([["docs", "Claude Code", true], ["docs", "Grok CLI", true], ["notes", "Codex,Cursor,Grok CLI,Gemini CLI,OpenCode", true]]);
  expect([read("codex").includes("other.example"), read("gemini").includes("docs"), readFileSync(join(home, ".claude/skills/notes/SKILL.md"), "utf8"), read("grok")]).toEqual([true, true, "mine now", ""]);
  // They are still named.
  expect(short((await list()).entries)).toEqual(short(left));
});

it("names each file that it cannot use, destroys none, and does the others", async () => {
  await install("docs", ["claude", "codex", "cursor", "grok", "gemini", "opencode"]);
  const elsewhere = join(dir, "dotfiles", "config.toml");
  put(file("codex"), read("codex") + "[broken\n"); put(file("cursor"), "{ nope");
  rmSync(file("gemini")); rmSync(join(home, ".gemini"), { recursive: true });
  // The user has moved one behind a link since, and another one leads nowhere.
  put(elsewhere, read("grok")); rmSync(file("grok")); symlinkSync(elsewhere, file("grok"));
  rmSync(file("opencode")); symlinkSync(join(dir, "nowhere"), file("opencode"));
  // Claude Code is not installed any more, and only its own command changes its file.
  removeProgram(join(dir, "bin", "claude" + ending));
  const before = { codex: read("codex"), cursor: read("cursor"), grok: read("grok"), claude: read("claude") };
  const { entries, digest } = await list(), of = (name: string) => why(entries.filter(({ programs }) => programs[0] === name))[0];
  expect(entries.map(({ goes }) => goes)).toEqual(entries.map(() => false));
  expect(of("Codex")).toMatch(/does not understand line \d+ of .*config\.toml, so it changes nothing there/);
  expect(of("Cursor")).toMatch(/does not understand line 1 of .*mcp\.json/);
  expect(of("Gemini CLI")).toBe("It is not there any more.");
  expect(of("Grok CLI")).toMatch(/That file is not the one that Grok CLI uses now, so it stays as it is/);
  expect(of("OpenCode")).toMatch(/is a link that leads nowhere/);
  expect(of("Claude Code")).toBe("Solum does not find the command claude, which has to make this change.");
  expect((await takeOut(digest)).status).toBe(400);
  expect({ codex: read("codex"), cursor: read("cursor"), grok: read("grok"), claude: read("claude") }).toEqual(before);
  // One is put right, and only that one goes.
  put(file("cursor"), MINE.cursor); put(file("codex"), before.codex.replace("[broken\n", ""));
  expect(done((await takeOut((await list()).digest)).data.taken)).toEqual([["docs", "Codex", true]]);
  expect(read("codex")).toBe(MINE.codex);
});

it("goes on behind a link that was there when Solum wrote", async () => {
  const real = join(dir, "dotfiles", "config.toml");
  put(real, MINE.codex, 0o640); rmSync(file("codex")); symlinkSync(real, file("codex"));
  await install("docs", ["codex"]);
  expect(done((await takeOut((await list()).digest)).data.taken)).toEqual([["docs", "Codex", true]]);
  expect([readFileSync(real, "utf8"), realpathSync(file("codex"))]).toEqual([MINE.codex, real]);
  // Windows has no file modes.
  if (process.platform !== "win32") expect(statSync(real).mode & 0o777).toBe(0o640);
});

it("says for each one what has failed in the middle, and goes on with the rest at the next press", async () => {
  await install("docs", ["claude", "codex", "grok"]);
  await install("notes", ["claude", "codex"], { command: "npx -y @me/notes@1.2.3" });
  await installSkill(["agents"]);
  // It refuses one entry, and while it runs for the other one somebody else writes into the file of Codex.
  claude(`if (name === "docs") { console.error("busy"); process.exit(1); } fs.appendFileSync(process.env.HOME + "/.codex/config.toml", "# theirs\\n");`);
  const { taken } = (await takeOut((await list()).digest)).data;
  expect(done(taken)).toEqual([
    ["docs", "Claude Code", "The command of the CLI has failed: busy"], ["notes", "Claude Code", true], ["docs", "Codex", CHANGED(file("codex"))], ["notes", "Codex", CHANGED(file("codex"))],
    ["docs", "Grok CLI", true], ["notes", "Codex,Cursor,Grok CLI,Gemini CLI,OpenCode", true],
  ]);
  expect(read("codex")).toContain("# theirs");
  claude();
  const { entries, digest } = await list();
  expect(short(entries)).toEqual([["docs", "Claude Code", at.claude, true], ["docs", "Codex", at.codex, true], ["notes", "Codex", at.codex, true]]);
  expect(done((await takeOut(digest)).data.taken).map(([, , ok]) => ok)).toEqual([true, true, true]);
  expect([read("codex"), JSON.parse(read("claude"))]).toEqual([MINE.codex + "\n# theirs\n", JSON.parse(MINE.claude)]);
});

it.skipIf(process.getuid?.() === 0)("leaves a file and a folder that are read-only", async () => {
  await install("docs", ["codex", "grok"]);
  chmodSync(file("codex"), 0o400);
  const { taken } = (await takeOut((await list()).digest)).data;
  expect(done(taken)).toEqual([["docs", "Codex", `Solum could not write ${file("codex")}: ${process.platform === "win32" ? "EPERM" : "EACCES"}`], ["docs", "Grok CLI", true]]);
  expect(read("codex")).toContain("[mcp_servers.docs]");
});

it("picks up what a stop in the middle has left", async () => {
  await install("docs", ["codex", "grok"]);
  // Written down, and one of the files was done.
  ctx.db.sqlite.exec("UPDATE extension_places SET state = 'removing'");
  put(file("grok"), MINE.grok);
  await close(); await open();
  const { entries, digest } = await list();
  expect(short(entries)).toEqual([["docs", "Codex", at.codex, true]]);
  expect(done((await takeOut(digest)).data.taken)).toEqual([["docs", "Codex", true]]);
  expect([read("codex"), readdirSync(dirname(file("codex")))]).toEqual([MINE.codex, ["config.toml"]]);
});
