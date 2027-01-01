import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyRestore, createBackup, LocalAgents, OneDb, prepareRestore, type AgentEntryPreview, type AgentEntryResult, type AgentProgramState, type LocalAgentsState, type OwnCli } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER, managedHttpVerifier, type ManagedHttpVerifier } from "./managedLaunch.js";
import { handleMcpRequest } from "./mcp.js";

let dir: string, home: string, ctx: SolumContext, server: http.Server, programs: ChildProcess[];
const ASKED = { "X-Solum-Request": "1" }, files: Record<OwnCli, string> = { claude: ".claude.json", codex: ".codex/config.toml", grok: ".grok/config.toml", grokBuild: ".cursor/mcp.json", antigravity: ".gemini/config/mcp_config.json", opencode: ".config/opencode/opencode.json" };
const ALL: OwnCli[] = ["claude", "codex", "grok", "grokBuild", "antigravity", "opencode"];
const file = (cli: OwnCli) => join(home, files[cli]), read = (cli: OwnCli) => readFileSync(file(cli), "utf8"), workspace = () => join(dir, "workspace"), launcher = () => join(workspace(), "agents", "solum-mcp");
const put = (path: string, text: string, mode = 0o600) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); chmodSync(path, mode); };
/** What each stand-in was asked. A list of processes would show the same. */
const asked = () => (existsSync(join(dir, "asked")) ? readFileSync(join(dir, "asked"), "utf8").trim().split("\n") : []);

/** Stand-ins that do with their files what the documentation of each program says: docs/research/local-agents.md. */
function programsHere(more = "") {
  const start = `#!${process.execPath}
    const fs = require("node:fs"), args = process.argv.slice(2);
    fs.appendFileSync(${JSON.stringify(join(dir, "asked"))}, args.join(" ") + "\\n"); ${more}
    const at = args.indexOf("--"), command = args.slice(at + 1), verb = args[1];`;
  put(join(dir, "bin", "claude"), `${start}
    const file = process.env.HOME + "/.claude.json", all = JSON.parse(fs.readFileSync(file, "utf8")), name = args[4]; all.mcpServers ??= {};
    if (args[2] !== "--scope" || args[3] !== "user" || (verb === "remove") !== (name in all.mcpServers)) { console.error("MCP server " + name + " cannot be changed"); process.exit(1); }
    if (verb === "remove") delete all.mcpServers[name]; else all.mcpServers[name] = { type: "stdio", command: command[0], args: command.slice(1), env: {} };
    fs.writeFileSync(file, JSON.stringify(all, null, 2));`, 0o755);
  put(join(dir, "bin", "codex"), `${start}
    const file = process.env.HOME + "/.codex/config.toml", name = args[2], text = fs.readFileSync(file, "utf8"), without = text.split(/\\n(?=\\[)/).filter((part) => !part.startsWith("[mcp_servers." + name + "]")).join("\\n");
    fs.writeFileSync(file, verb === "remove" ? without : without + "\\n[mcp_servers." + name + "]\\ncommand = " + JSON.stringify(command[0]) + "\\nargs = " + JSON.stringify(command.slice(1)) + "\\n");`, 0o755);
}

async function open(managed?: ManagedHttpVerifier) {
  ctx = await createSolumContext({ workspaceDir: workspace(), port: 0, finishRestore: true, seedDemo: false, cliPlace: { home, env: { PATH: join(dir, "bin"), HOME: home } } });
  server = createSolumServer(ctx, undefined, managed);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
}
async function close() { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); ctx.db.close(); }

beforeEach(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "solum-local-agents-"))); home = join(dir, "home"); programs = [];
  put(file("claude"), JSON.stringify({ oauthAccount: { a: 1 }, mcpServers: { own: { type: "http", url: "https://own.example/" } } }, null, 2));
  put(file("codex"), 'model = "gpt" # mine\n');
  programsHere();
  await open();
});

/** Stand-ins for the other four programs too: their command says whose it is, and their settings file has other lines of the user. */
function sixPrograms() {
  const say = (name: string, line: string) => put(join(dir, "bin", name), `#!${process.execPath}\nconsole.log(${JSON.stringify(line)});`, 0o755);
  say("grok", "grok 1.0.122 (abc) [stable]"); say("cursor-agent", "grok 2.0.31 (abc, public 1.0.122) [unified]"); say("agy", "1.5.29"); say("opencode", "opencode v2.2.6");
  put(file("grok"), 'model = "grok-4" # mine\n');
  put(file("grokBuild"), JSON.stringify({ theme: "dark", mcpServers: { own: { command: "mine" } } }, null, 2));
  put(file("antigravity"), JSON.stringify({ theme: "dark" }, null, 2));
  put(file("opencode"), JSON.stringify({ $schema: "https://opencode.ai/config.json", theme: "dark" }, null, 2));
}
afterEach(async () => {
  for (const program of programs) program.kill("SIGKILL");
  await close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = ASKED) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
const state = async () => (await call("GET", "local-agents")).data as LocalAgentsState;
const at = (all: LocalAgentsState, cli: OwnCli) => all.programs.find((one) => one.cli === cli) as AgentProgramState;
const preview = async (action: "add" | "remove", cli: OwnCli) => (await call("POST", "local-agents/entries/preview", { action, cli })).data.preview as AgentEntryPreview;
const apply = async ({ action, cli, id, digest }: AgentEntryPreview) => {
  const { status, data } = await call("POST", "local-agents/entries/apply", { action, cli, id, digest });
  return { status, ...(data as { result: AgentEntryResult; state: LocalAgentsState; error?: string }) };
};
const add = async (cli: OwnCli) => { const seen = await preview("add", cli), done = await apply(seen); expect(done.result, JSON.stringify(done)).toMatchObject({ ok: true }); return seen.id; };

/** Starts exactly what stands in the settings of a program, as that program would, and says a name of its own. */
function start(command: string[], name = "claude-code") {
  const program = spawn(command[0]!, command.slice(1), { cwd: home, stdio: ["pipe", "pipe", "pipe"], env: { PATH: "", HOME: home } });
  programs.push(program);
  const waiting = new Map<number, (answer: { result?: any; error?: { code: number; message: string } }) => void>();
  createInterface({ input: program.stdout! }).on("line", (line) => { const answer = JSON.parse(line); waiting.get(answer.id)?.(answer); });
  let id = 0, said = "";
  program.stderr!.on("data", (part) => { said += part; });
  const ask = (method: string, params: object = {}) => new Promise<{ result?: any; error?: { code: number; message: string } }>((resolve) => {
    waiting.set(++id, resolve);
    program.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  return { ask, said: () => said, hello: () => ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name, version: "1" } }), tool: (tool: string, args: object = {}) => ask("tools/call", { name: tool, arguments: args }) };
}
const commandIn = (cli: OwnCli): string[] => {
  if (cli === "claude") { const { command, args } = JSON.parse(read("claude")).mcpServers.solum; return [command, ...args]; }
  return [JSON.parse(/command = (.*)/.exec(read("codex"))![1]!), ...JSON.parse(/args = (.*)/.exec(read("codex"))![1]!)];
};
async function page(path: string, content: string) {
  const { id } = await ctx.memoryHub.proposeWrite({ path, layer: path.startsWith("02") ? "ltm" : "mtm", content, mode: "replace", baseRevision: (await ctx.memoryHub.status()).currentRevision, authorModel: "x", provenance: "user_direct", evidenceRefs: [] });
  await ctx.memoryHub.commitWrite(id, "test", "user_direct");
}
const grant = (id: string, scope: object, more: object = {}) => call("PUT", `forest-grants/${id}`, { scope, ...more });
const textOf = ({ result, error }: { result?: any; error?: { message: string } }) => error?.message ?? JSON.stringify(result.structuredContent ?? result);

/** Solum cannot add itself to an agent on Windows yet, and says so there. */
const elsewhere = process.platform !== "win32";

describe.runIf(elsewhere)("agents on this computer", () => {
  it("adds Solum to Claude Code by the command that was shown, and the agent reads only the folder that it may read", async () => {
    await page("02-ltm/garden.md", "# Garden\n\nThe ferns are in the shade.\n");
    await page("03-mtm/money.md", "# Money\n\nThe ferns cost nine euros.\n");
    expect(at(await state(), "claude")).toMatchObject({ name: "Claude Code", here: true, entry: "none", file: file("claude") });

    const seen = await preview("add", "claude");
    expect(seen.commands).toEqual([`claude mcp add --scope user solum -- ${launcher()} ${seen.id}`]);
    // A look starts nothing, writes nothing and lets nobody in.
    expect([asked(), existsSync(launcher()), (await state()).programs.some(({ agent }) => agent)]).toEqual([[], false, false]);
    expect((await apply(seen)).result).toMatchObject({ ok: true, copy: expect.stringContaining("config-copies") });
    expect(asked()).toEqual([seen.commands[0]!.slice("claude ".length)]);
    expect(JSON.parse(read("claude"))).toMatchObject({ oauthAccount: { a: 1 }, mcpServers: { own: { url: "https://own.example/" }, solum: { command: launcher(), args: [seen.id] } } });
    const added = at(await state(), "claude");
    expect(added).toMatchObject({ entry: "ok", agent: { id: seen.id, name: "Claude Code" } });
    expect(added.agent!.lastSeenAt).toBeUndefined();

    const claude = start(commandIn("claude"));
    expect((await claude.hello()).result).toMatchObject({ serverInfo: { name: "solum" } });
    expect(at(await state(), "claude").agent!.lastSeenAt).toBeDefined();
    // The first time it asks, the user is asked once, by the name that the user knows and not by what the program says.
    expect(textOf(await claude.tool("memory_search", { query: "ferns" }))).toBe("Agent Claude Code has no Memory Forest read permission. The user has been asked in Solum to allow it.");
    const { data: before } = await call("GET", "forest-grants");
    expect(before.prompts).toMatchObject([{ agentId: seen.id, agentName: "Claude Code", state: "asked", onThisComputer: true }]);
    expect((await grant(seen.id, { kind: "folders", folders: ["02-ltm"] })).status).toBe(200);
    expect(textOf(await claude.tool("memory_search", { query: "ferns" }))).toMatch(/garden.*shade/);
    expect(textOf(await claude.tool("memory_search", { query: "ferns" }))).not.toMatch(/money|nine euros/);
    expect(textOf(await claude.tool("memory_read", { path: "02-ltm/garden.md" }))).toContain("in the shade");
    expect(textOf(await claude.tool("memory_read", { path: "03-mtm/money.md" }))).toMatch(/outside the granted folders/);

    // Another one has a key, a question and a permission of its own.
    const codexId = await add("codex"), codex = start(commandIn("codex"), "claude-code");
    await codex.hello();
    expect(textOf(await codex.tool("memory_read", { path: "02-ltm/garden.md" }))).toMatch(/Agent Codex has no Memory Forest read permission/);
    // Giving the name or the id of the first one brings nothing.
    expect(textOf(await codex.tool("memory_read", { path: "02-ltm/garden.md", agent: seen.id }))).toMatch(/Agent Codex has no/);
    expect(codexId).not.toBe(seen.id);

    // Taken back: refused at the very next request of the program that still runs, and nothing of it is left in the settings.
    const gone = await preview("remove", "claude");
    expect(gone.commands).toEqual(["claude mcp remove --scope user solum"]);
    expect((await apply(gone)).result.ok).toBe(true);
    for (const answer of [await claude.tool("memory_read", { path: "02-ltm/garden.md" }), await claude.tool("db_query"), await claude.ask("tools/list"), await claude.hello()]) expect(answer.error).toMatchObject({ code: -32001, message: expect.stringMatching(/taken this agent back/) });
    expect(Object.keys(JSON.parse(read("claude")).mcpServers)).toEqual(["own"]);
    expect((await call("GET", "forest-grants")).data.grants).toMatchObject([{ agentId: seen.id, revokedAt: expect.any(String) }]);
    expect((await codex.ask("tools/list")).result.tools.length).toBeGreaterThan(5);
  }, 60_000);

  it("finds and adds all six programs with their own settings, sees each, and takes each away without touching its other lines", async () => {
    // Only the two installed in the first place are shown.
    expect((await state()).programs.map(({ cli, name }) => [cli, name])).toEqual([["claude", "Claude Code"], ["codex", "Codex"]]);
    sixPrograms();
    const names = { claude: "Claude Code", codex: "Codex", grok: "Grok CLI", grokBuild: "Grok Build", antigravity: "Antigravity CLI", opencode: "OpenCode" } as const;
    const all = await state();
    expect(all.programs.map(({ cli, name, here, entry }) => [cli, name, here, entry])).toEqual(ALL.map((cli) => [cli, names[cli], true, "none"]));
    const before = Object.fromEntries(ALL.map((cli) => [cli, read(cli)]));
    expect(file("grok")).not.toBe(file("grokBuild"));
    const ids: Partial<Record<OwnCli, string>> = {};
    for (const cli of ALL) {
      const seen = await preview("add", cli);
      expect(seen.name).toBe(names[cli]); expect(seen.file).toBe(file(cli));
      if (cli === "claude" || cli === "codex") { expect(seen.commands).toHaveLength(1); expect(seen.added).toBeUndefined(); }
      else { expect(seen.commands).toEqual([]); expect(seen.added?.join("\n")).toContain(launcher()); expect(seen.removed).toBeUndefined(); }
      // A look changes nothing.
      expect(read(cli)).toBe(before[cli]);
      const done = await apply(seen); expect(done.result, JSON.stringify(done)).toMatchObject({ ok: true });
      ids[cli] = seen.id;
      expect(at(await state(), cli)).toMatchObject({ entry: "ok", agent: { id: seen.id, name: names[cli] } });
    }
    // Each program has its own settings file and its own agent. Two Grok versions are two rows and two entries.
    expect(ids.grok).not.toBe(ids.grokBuild);
    expect(read("grok")).toContain('model = "grok-4" # mine'); expect(read("grok")).toContain(`[mcp_servers.solum]`); expect(read("grok")).toContain(ids.grok!); expect(read("grok")).not.toContain(ids.grokBuild!);
    const build = JSON.parse(read("grokBuild")); expect(build).toMatchObject({ theme: "dark", mcpServers: { own: { command: "mine" } } }); expect(build.mcpServers.solum).toMatchObject({ command: launcher(), args: [ids.grokBuild!] }); expect(build.mcpServers.solum.args).not.toContain(ids.grok!);
    expect(JSON.parse(read("antigravity"))).toMatchObject({ theme: "dark", mcpServers: { solum: { command: launcher(), args: [ids.antigravity!] } } });
    const open = JSON.parse(read("opencode")); expect(open).toMatchObject({ $schema: "https://opencode.ai/config.json", theme: "dark" }); expect(open.mcp.solum.command).toEqual([launcher(), ids.opencode!]);
    // Each is seen as soon as it asks once, and says at which time.
    for (const cli of ALL) {
      const agent = start([launcher(), ids[cli]!]); expect((await agent.hello()).result).toMatchObject({ serverInfo: { name: "solum" } });
      expect(at(await state(), cli).agent!.lastSeenAt).toBeDefined();
    }
    // And out again, one at a time, with every other line of its settings as it was.
    for (const cli of [...ALL].reverse()) {
      const gone = await preview("remove", cli);
      if (cli === "claude" || cli === "codex") expect(gone.commands).toHaveLength(1);
      else { expect(gone.commands).toEqual([]); expect(gone.removed?.join("\n")).toContain(launcher()); }
      expect((await apply(gone)).result, JSON.stringify(gone)).toMatchObject({ ok: true });
      expect(at(await state(), cli)).toMatchObject({ entry: "none" }); expect(at(await state(), cli).agent).toBeUndefined();
      if (cli === "grok" || cli === "grokBuild" || cli === "claude" || cli === "codex") expect(read(cli)).toBe(before[cli]);
      else { expect(JSON.parse(read(cli))).toMatchObject({ theme: "dark" }); expect(read(cli)).not.toContain(launcher()); }
    }
  }, 120_000);

  it("keeps the key out of commands, settings, answers, the database, its backups and its logs", async () => {
    const id = await add("claude"), folder = join(workspace(), "agents"), key = readFileSync(join(folder, `${id}.key`), "utf8").trim();
    expect(key).toMatch(/^[\w-]{43}$/);
    if (process.platform !== "win32") expect([statSync(folder).mode & 0o777, statSync(join(folder, `${id}.key`)).mode & 0o777, statSync(launcher()).mode & 0o777]).toEqual([0o700, 0o600, 0o700]);
    const others = await call("POST", "local-agents", { name: "My script" });
    expect(others.data.state.others).toMatchObject([{ name: "My script", command: `${launcher()} ${others.data.id}`, config: expect.stringContaining(others.data.id) }]);
    const agent = start([launcher(), id]);
    await agent.hello(); await agent.tool("db_query");
    const shown = JSON.stringify([await state(), others.data, (await call("GET", "bootstrap")).data, (await call("GET", "permissions")).data, (await call("GET", "removal")).data, asked()]);
    expect(shown).not.toContain(key);
    expect(read("claude") + readFileSync(launcher(), "utf8") + agent.said()).not.toContain(key);
    ctx.db.sqlite.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    expect(readFileSync(join(workspace(), "solum.db")).includes(key)).toBe(false);
    const { name } = await createBackup(ctx.db, join(dir, "backups")), path = join(dir, "backups", name);
    const inBackup = readdirSync(path, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
    expect(inBackup.length).toBeGreaterThan(0);
    for (const one of inBackup) expect(readFileSync(one).includes(key), one).toBe(false);
    expect(inBackup.some((one) => one.includes("solum-mcp"))).toBe(false);
  }, 60_000);

  it("changes nothing when it is not as it was shown, but takes an agent back all the same", async () => {
    const seen = await preview("add", "claude");
    put(join(dir, "bin", "claude"), readFileSync(join(dir, "bin", "claude"), "utf8") + "\n// another version", 0o755);
    expect(await apply(seen)).toMatchObject({ status: 409, error: expect.stringMatching(/^Stale/) });
    expect([asked(), (await state()).programs.some(({ agent }) => agent)]).toEqual([[], false]);

    const id = await add("claude"), agent = start(commandIn("claude"));
    await agent.hello();
    const old = await preview("remove", "claude");
    put(join(dir, "bin", "claude"), readFileSync(join(dir, "bin", "claude"), "utf8") + "\n// and another", 0o755);
    expect((await apply(old)).status).toBe(409);
    expect((await agent.ask("tools/list")).error!.message).toMatch(/taken this agent back/);
    // Its entry is still there and lets nobody in. The page offers both ways on.
    expect(at(await state(), "claude")).toMatchObject({ entry: "old" });
    expect(at(await state(), "claude").agent).toBeUndefined();
    const again = await preview("add", "claude");
    expect(again.commands).toEqual(["claude mcp remove --scope user solum", `claude mcp add --scope user solum -- ${launcher()} ${again.id}`]);
    expect(again.id).not.toBe(id);
    expect((await apply(again)).result.ok).toBe(true);
    expect(at(await state(), "claude")).toMatchObject({ entry: "ok", agent: { id: again.id } });
  }, 60_000);

  it("lets nobody in when the program does not do what it should, and says so", async () => {
    programsHere('if (args[1] === "add") { console.error("Disk full"); process.exit(3); }');
    const { result } = await apply(await preview("add", "claude"));
    expect(result).toMatchObject({ ok: false, problem: { message: "The command of the CLI has failed: Disk full" } });
    expect(at(await state(), "claude").agent).toBeUndefined();
    expect(readdirSync(join(workspace(), "agents"))).toEqual(["solum-mcp"]);
    // It says that it has worked, and has not.
    programsHere("process.exit(0);");
    expect((await apply(await preview("add", "codex"))).result).toMatchObject({ ok: false, problem: { message: expect.stringMatching(/is not what it should be/) } });
    expect(at(await state(), "codex").agent).toBeUndefined();
    rmSync(join(dir, "bin", "codex"));
    expect(await preview("add", "codex")).toMatchObject({ commands: [], problem: { message: expect.stringMatching(/does not find the command codex/) } });
  });

  it("does not write over another server that is called solum", async () => {
    put(file("claude"), JSON.stringify({ mcpServers: { solum: { type: "stdio", command: "node", args: ["mine.js"] } } }));
    const seen = await preview("add", "claude");
    expect(seen.commands).toEqual([`claude mcp add --scope user solum-2 -- ${launcher()} ${seen.id}`]);
    expect((await apply(seen)).result.ok).toBe(true);
    expect(JSON.parse(read("claude")).mcpServers).toMatchObject({ solum: { args: ["mine.js"] }, "solum-2": { args: [seen.id] } });
    expect((await preview("remove", "claude")).commands).toEqual(["claude mcp remove --scope user solum-2"]);
    // It is no server that the user could take over for other programs, because they would come in as this one.
    const { data } = await call("GET", "extensions");
    expect(data.state.found.map(({ name }: { name: string }) => name)).toEqual(["solum"]);
    expect((await call("POST", "extensions/take", { cli: "claude", name: "solum-2" })).status).toBe(400);
  });

  it("names what it has added to other programs, and takes it out with the rest", async () => {
    await add("claude"); const id = await add("codex"), agent = start(commandIn("codex"));
    await agent.hello();
    const { data } = await call("GET", "removal");
    expect(data.added.entries).toMatchObject([
      { kind: "server", name: "solum", programs: ["Claude Code"], file: file("claude"), goes: true, commands: ["claude mcp remove --scope user solum"] },
      { kind: "server", name: "solum", programs: ["Codex"], file: file("codex"), goes: true, commands: ["codex mcp remove solum"] },
    ]);
    const taken = await call("POST", "removal/added", { workspace: workspace(), digest: data.added.digest });
    expect(taken.data.taken.map(({ ok }: { ok: boolean }) => ok)).toEqual([true, true]);
    expect([read("codex"), Object.keys(JSON.parse(read("claude")).mcpServers), (await state()).programs.some(({ agent }) => agent)]).toEqual(['model = "gpt" # mine\n', ["own"], false]);
    expect((await agent.ask("tools/list")).error!.message).toMatch(/taken this agent back/);
    expect(existsSync(join(workspace(), "agents", `${id}.key`))).toBe(false);
  }, 60_000);

  it("is on the list of what is allowed, and is taken back there too", async () => {
    const id = await add("claude"), { data } = await call("GET", "permissions"), item = data.permissions.find(({ kind }: { kind: string }) => kind === "local-agent");
    expect(item).toMatchObject({ id: `local-agent:${id}`, name: "Claude Code", level: "on" });
    const { data: after } = await call("POST", "permissions/revoke", { items: [{ id: item.id, revision: item.revision }] });
    expect([after.failed, after.permissions.some(({ kind }: { kind: string }) => kind === "local-agent"), ctx.localAgents.list()]).toEqual([[], false, []]);
    expect(at(await state(), "claude")).toMatchObject({ entry: "old" });
  });

  it("asks for a change in the name of the agent, and forgets the question when the agent is taken back", async () => {
    const id = await add("claude");
    const mine = Object.assign(Object.create(Object.getPrototypeOf(ctx)), ctx, { localAgent: () => ctx.localAgents.get(id)! }) as SolumContext;
    const asking = (who: SolumContext, name: string) => handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "db_create_record", arguments: { type: "note", title: "Fern", agent: name } } }, who, "http") as Promise<{ result: { structuredContent: { status: string } } }>;
    expect((await asking(mine, "Somebody")).result.structuredContent.status).toBe("waiting");
    // The same words of a program that only gives this name are a question of their own.
    expect((await asking(ctx, "Claude Code")).result.structuredContent.status).toBe("waiting");
    const { data } = await call("GET", "agent-asks");
    expect(data.asks.map(({ agent, known }: { agent: string; known?: true }) => [agent, known])).toEqual([["Claude Code", true], ["Claude Code", undefined]]);
    ctx.localAgents.remove(id);
    expect((await call("GET", "agent-asks")).data.asks).toMatchObject([{ agent: "Claude Code" }]);
  });

  it("lets nobody back in with a backup", async () => {
    const id = await add("claude"), backups = join(dir, "backups"), { name } = await createBackup(ctx.db, backups);
    await grant(id, { kind: "all" });
    await apply(await preview("remove", "claude"));
    await prepareRestore(ctx.db, backups, name);
    await close();
    await applyRestore(workspace());
    await open();
    expect(ctx.localAgents.list()).toEqual([]);
    expect(at(await state(), "claude")).toMatchObject({ entry: "none" });
    expect((await call("GET", "forest-grants")).data.grants).toEqual([]);
  }, 60_000);

  it("gives /mcp of the packaged app to nobody, and lets an agent in there only from the app itself", async () => {
    await close();
    const challenge = randomBytes(32), token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
    await open(managedHttpVerifier(challenge));
    /** As the app sends it: first the proof, then the request on the same connection. */
    const send = async (method: string, path: string, headers: Record<string, string>, body?: object) => {
      const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
      const one = (method: string, path: string, given: Record<string, string>, text = "") => new Promise<number>((resolve, reject) => {
        const request = http.request({ host: "127.0.0.1", port: ctx.port, path, method, agent, headers: { ...given, ...(text && { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) }) } }, (response) => { response.resume(); response.on("end", () => resolve(response.statusCode!)); });
        request.on("error", reject); request.end(text);
      });
      try {
        if (headers[MANAGED_HTTP_HEADER]) await one("GET", "/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") });
        return await one(method, path, headers, body && JSON.stringify(body));
      } finally { agent.destroy(); }
    };
    expect(await send("POST", "/mcp", {}, { jsonrpc: "2.0", id: 1, method: "tools/list" })).toBe(401);
    expect(await send("POST", "/api/local-agents", ASKED, { name: "X" })).toBe(401);
    // With the secret of the app, but not for the workspace that the user looks at.
    expect(await send("POST", "/api/local-agents", { ...ASKED, [MANAGED_HTTP_HEADER]: token }, { name: "X" })).toBe(403);
    expect(ctx.localAgents.list()).toEqual([]);
    expect(await send("POST", "/api/local-agents", { ...ASKED, [MANAGED_HTTP_HEADER]: token, "X-Solum-Workspace": ctx.workspaceKey }, { name: "X" })).toBe(200);
    // A name is no key, also when it is the id of one that is let in.
    const answer = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "memory_search", arguments: { query: "x", agent: ctx.localAgents.list()[0]!.id } } }, ctx, "http");
    expect(answer).toMatchObject({ error: { code: -32001, message: expect.stringMatching(/knows by its key/) } });
  });
});

describe.runIf(elsewhere)("the launcher", () => {
  it("works while Solum is closed, is written again at each start, and says what to do when the app is gone", async () => {
    const id = await add("claude"), text = readFileSync(launcher(), "utf8");
    // As after an update that has put the app somewhere else.
    writeFileSync(launcher(), text.replace(/^node=.*$/m, "node='/Applications/Old Solum.app/node'"), { mode: 0o700 });
    const lost = spawnSync(launcher(), [id], { encoding: "utf8", input: "" });
    expect([lost.status, lost.stderr]).toEqual([1, "Solum is not where it was when it was last opened. Open Solum once, then start this agent again.\n"]);
    await close();
    await open();
    expect(readFileSync(launcher(), "utf8")).toBe(text);
    await close();
    const agent = start([launcher(), id]);
    expect((await agent.hello()).result.serverInfo.name).toBe("solum");
    expect(textOf(await agent.tool("db_create_record", { type: "note", title: "Fern" }))).toMatch(/Solum is not open/);
    await open();
  }, 60_000);

  it("is not there without an agent, and a key without one goes at the next start", async () => {
    expect(existsSync(join(workspace(), "agents"))).toBe(false);
    const id = await add("claude");
    ctx.db.sqlite.exec("DELETE FROM local_agents");
    await close(); await open();
    expect(readdirSync(join(workspace(), "agents"))).toEqual(["solum-mcp"]);
    const other = new OneDb({ workspaceDir: join(dir, "other") });
    expect(new LocalAgents(other).admit(id, "x")).toBeUndefined();
    other.close();
  });
});
