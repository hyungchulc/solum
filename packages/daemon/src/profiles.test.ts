import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProfileOverrides, ProfileShort, ProfileView } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, ctx: SolumContext, server: http.Server;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-profile-routes-"));
  vi.stubEnv("PATH", dir);
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  for (const name of ["claude", "codex"]) install(name);
});
afterEach(async () => {
  for (const { run, timer } of ctx.toolRuns.values()) { clearTimeout(timer); run.close(); }
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}

/** A stand-in that writes down what it gets, plans one call when it is asked for one, and else says its name. */
function install(name: string) {
  writeFileSync(join(dir, name), `#!${process.execPath}
    const fs = require("node:fs"), input = fs.readFileSync(0, "utf8"), system = fs.existsSync("instructions.txt") ? fs.readFileSync("instructions.txt", "utf8") : "";
    fs.appendFileSync(${JSON.stringify(join(dir, "asked"))}, JSON.stringify({ name: "${name}", input, system }) + "\\n");
    const plans = input.includes("The tools, as JSON"), said = plans ? input.includes("The calls until now") ? '{"done":true}' : JSON.stringify({ call: { tool: /"tool":"(s\\d\\.\\w+)"/.exec(input)[1], input: {} } }) : "I am ${name}.";
    if ("${name}" === "claude") console.log(JSON.stringify({ type: "result", is_error: false, result: said }));
    else console.log([{ type: "item.completed", item: { type: "agent_message", text: said } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }].map((event) => JSON.stringify(event)).join("\\n"));`);
  chmodSync(join(dir, name), 0o755);
}
const asked = () => (existsSync(join(dir, "asked")) ? readFileSync(join(dir, "asked"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { name: string; input: string; system: string }) : []);

const views = async () => (await call("GET", "/api/profiles")).data.profiles as ProfileView[];
const view = async (id: string) => (await views()).find((profile) => profile.id === id)!;
const short = async (id: string) => ((await call("GET", "/api/bootstrap")).data.profiles as ProfileShort[]).find((profile) => profile.id === id)!;
async function change(id: string, change: { overrides?: ProfileOverrides; name?: string; extends?: string }) {
  return call("PATCH", `/api/profiles/${id}`, { version: (await view(id)).version, ...change });
}
async function make(name: string, overrides: ProfileOverrides = {}) {
  const { data } = await call("POST", "/api/profiles", { name }), id = data.id as string;
  const { status, data: answer } = await change(id, { overrides });
  expect([status, answer.error]).toEqual([200, undefined]);
  return id;
}
/** As the app sends it: with the profile as it is on the screen. */
async function chat(profile: string | undefined, extra: object = {}) {
  return call("POST", "/api/chat", { message: "Hello there", ...(profile && { profile: { id: profile, digest: (await short(profile)).digest } }), ...extra });
}
const settings = (patch: object) => call("PATCH", "/api/settings", patch);

/** An MCP server with two tools that write down their calls. */
async function addServer(name: string, annotations = {}) {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(file, `
    import fs from "node:fs"; import readline from "node:readline";
    for await (const line of readline.createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line), say = (result) => console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
      if (method === "initialize") say({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } });
      if (method === "server/discover") console.log(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } }));
      if (method === "tools/list") say({ tools: ["read", "write"].map((name) => ({ name, inputSchema: { type: "object" }, annotations: ${JSON.stringify(annotations)} })) });
      if (method === "tools/call") { fs.appendFileSync(${JSON.stringify(join(dir, "calls"))}, "${name}." + params.name + "\\n"); if (!fs.existsSync(${JSON.stringify(join(dir, "slow"))})) say({ content: [{ type: "text", text: "Done." }] }); }
    }`);
  const { data } = await call("POST", "/api/mcp/servers", { name, command: `"${process.execPath}" "${file}"`, secrets: { KEY: "made-up-secret" } });
  const { id, tools } = data.server as { id: string; tools: { name: string; digest: string }[] };
  for (const tool of tools) await call("PATCH", `/api/mcp/servers/${id}`, { tool: tool.name, digest: tool.digest, mode: "ask" });
  return id;
}
const calls = () => (existsSync(join(dir, "calls")) ? readFileSync(join(dir, "calls"), "utf8").trim().split("\n") : []);
const offered = async (profile?: string) => {
  const { servers, grants } = (await call("GET", `/api/mcp/servers${profile ? `?profile=${profile}` : ""}`)).data as { servers: { name: string; tools: { name: string }[] }[]; grants: { chat: string } };
  return { grant: grants.chat, tools: servers.flatMap(({ name, tools }) => tools.map((tool) => `${name}.${tool.name}`)) };
};

async function note(kind: "memory-forest" | "llm-wiki", path: string, text: string) {
  const memory = ctx.memoryHub.getAdapter(kind);
  await memory.importEntries([{ path, layer: kind === "llm-wiki" ? "wiki" : "ltm", title: path, content: `# Heron\n\n${text}\n`, updatedAt: "2026-12-01T00:00:00Z" }], "test");
}

describe("the models of a profile", () => {
  it("answer its chats, and the profile stays with each message and the chat", async () => {
    await settings({ models: { defaultProvider: "codex" } });
    const work = await make("Work", { models: { defaultProvider: "claude", reasoningEffort: "low" } });
    expect((await chat(undefined)).data).toMatchObject({ modelUsed: "codex", conversation: expect.not.objectContaining({ profile: expect.anything() }) });
    expect(await short(work)).toMatchObject({ name: "Work", defaultModel: "claude", webSearch: true, onDeviceOnly: false });
    const { data } = await chat(work);
    expect(data).toMatchObject({ reply: "I am claude.", modelUsed: "claude", conversation: { profile: { id: work, name: "Work" } } });
    // Without a word about it, the chat goes on under its own profile, also after that has another name.
    await change(work, { name: "Office" });
    const next = await chat(undefined, { conversationId: data.conversation.id });
    expect(next.data).toMatchObject({ modelUsed: "claude", conversation: { profile: { name: "Office" } } });
    const { turns } = (await call("GET", `/api/conversations/${data.conversation.id}`)).data;
    expect(turns.map((turn: { profile: object }) => turn.profile)).toEqual([expect.objectContaining({ id: work, name: "Work" }), expect.objectContaining({ id: work, name: "Office" })]);
    expect((await view(work)).chats).toBe(1);
  });

  it("are only those that the settings allow, in the order of the profile", async () => {
    await settings({ models: { routingMode: "auto", providerPriority: ["codex", "claude"] } });
    expect((await chat(undefined)).data.modelUsed).toBe("codex");
    const work = await make("Work", { allowedProviders: ["claude", "codex"] }), only = await make("Only", { allowedProviders: ["claude"], models: { taskOverrides: { quick_lookup: "codex" } } });
    expect((await chat(work)).data.modelUsed).toBe("claude");
    // Its own choice for a kind of message is no way around its own list.
    expect((await chat(only)).data.modelUsed).toBe("claude");
    const refused = await chat(only, { modelId: "codex" });
    expect([refused.status, refused.data.text.key]).toEqual([502, "The profile \"{name}\" does not use {model}. Choose another model or another profile."]);
    expect((await chat(only, { modelId: "solum-local" })).status).toBe(200);
    // The user takes Claude off the list in Settings: the profile does not bring it back.
    await settings({ models: { providerPriority: ["codex"] } });
    expect((await chat(work)).data.modelUsed).toBe("codex");
    expect((await chat(only)).data.error).toContain("Auto has no models to ask");
    expect((await view(only)).problems.map(({ key }) => key)).toEqual(["Auto does not ask {model} for this profile, because it is not among your models in Settings, Models."]);
    const manual = await make("Manual", { models: { routingMode: "manual", defaultProvider: "claude" } });
    expect(await chat(manual)).toMatchObject({ status: 409, data: { text: { params: { model: "Claude" } } } });
    expect(asked().filter(({ name }) => name === "claude")).toHaveLength(2);
  });

  it("go by the roles of the settings too, and only narrow them", async () => {
    const write = async (profile?: string) => (await chat(profile, { message: "Write a draft to Kim" })).data as { modelUsed?: string; error?: string; routing?: { reason: string } };
    const roles = (writing: object) => settings({ models: { roles: { writing } } });
    await settings({ models: { routingMode: "auto", providerPriority: ["codex", "claude"], taskOverrides: { writing: "codex" } } }); await roles({ effort: "high" });
    const own = await make("Own", { models: { taskOverrides: { quick_lookup: "claude" }, reasoningEffort: "low" } }), only = await make("Only", { allowedProviders: ["claude"] });
    expect(await write()).toMatchObject({ modelUsed: "codex", routing: { reason: expect.stringContaining("Thinking: High") } });
    // What the profile says about short messages comes before what the settings say about writing, and so does how long to think.
    expect(await write(own)).toMatchObject({ modelUsed: "claude", routing: { reason: expect.stringContaining("Thinking: Low") } });
    const role = await make("Role", { models: { taskOverrides: { writing: "claude" } } });
    expect([(await write(role)).modelUsed, (await write(only)).modelUsed]).toEqual(["claude", "claude"]);
    // Only Codex may write now, so no profile gives that to Claude.
    await roles({ order: ["codex"] });
    expect([(await write(own)).modelUsed, (await write(role)).modelUsed, (await write(only)).error]).toEqual(["codex", "codex", expect.stringContaining("Auto has no models to ask")]);
  });

  it("are none of a service as long as the settings ask none by themselves, also when a list for Auto is there", async () => {
    const refused = "Settings, Models asks no service by itself now, so this profile does not either. Choose Auto or a service as the default there, pick a model for each message, or keep the profile on this computer.";
    const auto = await make("Auto", { models: { routingMode: "auto" } }), quota = await make("Quota", { models: { routingMode: "quota" } }), claude = await make("Claude", { models: { defaultProvider: "claude" } });
    const here = await make("Here", { models: { routingMode: "auto" }, privacy: { onDeviceOnly: true } }), plain = await make("Plain", { allowedProviders: ["claude"] });
    for (const id of [auto, quota, claude]) {
      expect(await chat(id)).toMatchObject({ status: 409, data: { text: { key: refused } } });
      expect((await view(id)).problems).toEqual([{ key: refused }]);
    }
    expect([(await view(here)).problems, (await view(plain)).problems, (await chat(plain)).data.modelUsed]).toEqual([[], [], "solum-local"]);
    expect((await chat(here)).data.error).toContain("It does not run on this computer.");
    expect(asked()).toEqual([]);
    // What the user picks for one message is their own yes. So is a service in Settings, until they take that back.
    expect((await chat(claude, { modelId: "claude" })).data.modelUsed).toBe("claude");
    await settings({ models: { defaultProvider: "codex" } });
    expect([(await chat(auto)).data.modelUsed, (await chat(claude)).data.modelUsed, (await view(auto)).problems]).toEqual(["codex", "claude", []]);
    const { permissions } = (await call("GET", "/api/permissions")).data, { id, revision } = permissions.find(({ kind }: { kind: string }) => kind === "models");
    await call("POST", "/api/permissions/revoke", { items: [{ id, revision }] });
    expect([(await chat(auto)).status, (await chat(claude)).status, asked().length]).toEqual([409, 409, 3]);
  });

  it("stop at the lower of the two budgets", async () => {
    await settings({ models: { routingMode: "auto", providerPriority: ["claude"], monthlyBudgetUsd: 10 } });
    await chat(undefined);
    ctx.db.sqlite.prepare("UPDATE model_usage SET cost_usd = 5").run();
    const low = await make("Low", { models: { monthlyBudgetUsd: 3 } }), high = await make("High", { models: { monthlyBudgetUsd: 100 } });
    expect((await chat(low)).data.error).toContain("This month's budget of $3 is used up.");
    expect((await chat(high)).status).toBe(200);
    ctx.db.sqlite.prepare("UPDATE model_usage SET cost_usd = 6").run();
    expect((await chat(high)).data.error).toContain("This month's budget of $10 is used up.");
  });

  it("get its rules after the user's own, and none of another profile", async () => {
    await call("PUT", "/api/harness", { scope: "global", text: "Be brief." });
    const base = await make("Base", { harness: { global: "Say sir.", claude: "Use metric units." } }), child = await make("Child", { harness: { global: "Say ma'am." } });
    await change(child, { extends: base });
    await chat(child, { modelId: "claude" }); await chat(undefined, { modelId: "claude" });
    const [under, plain] = asked().map(({ system }) => system);
    expect(under).toMatch(/Be brief\.[^]*profile "Child"\n[^]*Say ma'am\.[^]*profile "Child" for claude\n[^]*Use metric units\.[^]*The rules of Solum at the top still hold/);
    expect([under!.includes("Say sir."), plain!.includes("ma'am"), plain!.includes("Be brief.")]).toEqual([false, false, true]);
    expect((await call("GET", "/api/sent")).data.entries.map(({ parts }: { parts: { kind: string; names?: string[] }[] }) => parts.find(({ kind }) => kind === "profile_rules")?.names)).toEqual([undefined, ["Child"]]);
    expect((await view(child)).sources).toEqual({ "harness.global": child, "harness.claude": base });
  });
});

describe("what a profile keeps away", () => {
  it("lets only models on this computer answer, whatever the chat says, and no search of the web", async () => {
    const here = await make("Here", { privacy: { onDeviceOnly: true } }), offline = await make("Offline", { privacy: { webSearch: false } });
    expect((await chat(here, { modelId: "claude", onDevice: false })).data.error).toContain("may only go to a model on this computer");
    const { data } = await chat(here);
    expect((await call("GET", `/api/conversations/${data.conversation.id}`)).data.turns).toMatchObject([{ onDevice: true, modelUsed: "solum-local" }]);
    expect((await chat(offline, { modelId: "claude", web: "claude" })).data.text).toEqual({ key: "The profile \"{name}\" does not search the web.", params: { name: "Offline" } });
    expect(asked()).toEqual([]);
  });

  it("reads no memory, another one, or only a folder of it, in the shared Home conversation", async () => {
    await note("memory-forest", "02-ltm/work/heron.md", "The heron of the office is blue.");
    await note("memory-forest", "02-ltm/home/heron.md", "The heron at home is grey.");
    await note("llm-wiki", "topics/heron.md", "The heron of the wiki is white.");
    const root = ctx.memoryHub.getAdapter("memory-forest").rootDir;
    const none = await make("None", { memory: { read: false } }), wiki = await make("Wiki", { memory: { activeSystem: "llm-wiki" } });
    const part = await make("Part", { memoryScope: { kind: "folder", folder: join(root, "02-ltm/work") } });
    // A planner that asks the memory for the message and answers with what it got, or plainly when it got nothing.
    writeFileSync(join(dir, "claude"), `#!${process.execPath}
      const fs = require("node:fs"), raw = fs.readFileSync(0, "utf8");
      fs.appendFileSync(${JSON.stringify(join(dir, "asked"))}, JSON.stringify({ name: "claude", input: raw, system: "" }) + "\\n");
      let input; try { input = JSON.parse(raw); } catch { console.log(JSON.stringify({ type: "result", is_error: false, result: "I am claude." })); process.exit(0); }
      const results = (input.results ?? []).join("\\n"), colors = [...new Set(results.match(/blue|grey|white/g) ?? [])].sort();
      const said = (input.results ?? []).length ? JSON.stringify({ answer: colors.length ? "Memory says: " + colors.join(",") : "Memory says nothing." }) : JSON.stringify({ tool: "search_memory", query: "heron" });
      console.log(JSON.stringify({ type: "result", is_error: false, result: said }));`);
    chmodSync(join(dir, "claude"), 0o755);
    const homeCall = async (method: string, route: string, body?: unknown) => {
      const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, data: await response.json() };
    };
    const state = async () => (await homeCall("GET", "/api/home/conversation")).data;
    const homeChat = async (profile: string | undefined, extra: { modelId?: string } = {}) => {
      const current = await state(), saved = await homeCall("PATCH", "/api/home/draft", { value: "heron", onDevice: false, modelId: extra.modelId ?? null, attachmentIds: [], expectedRevision: current.draft.revision });
      expect(saved.status).toBe(200);
      return homeCall("POST", "/api/home/ask", { message: "heron", onDevice: false, attachmentIds: [], expectedRevision: saved.data.draft.revision, ...extra, ...(profile && { profile: { id: profile, digest: (await short(profile)).digest } }) });
    };
    const colors = async (profile?: string) => {
      const from = asked().length, { data } = await homeChat(profile, { modelId: "claude" });
      // No memory snippet goes to the model when the profile does not read that memory.
      const sent = /\[M[1-5]\]/.test(asked().slice(from).map(({ input }) => input).join(" "));
      return { got: [...new Set((data.reply ?? "").match(/blue|grey|white/g) ?? [])].sort(), sent };
    };
    expect([await colors(), await colors(none), await colors(wiki), await colors(part)]).toEqual([
      { got: ["blue", "grey"], sent: true }, { got: [], sent: false }, { got: ["white"], sent: true }, { got: ["blue"], sent: true },
    ]);
    expect((await call("GET", "/api/memory/status")).data.active).toBe("memory-forest");
    // Outside the memory, or a link that leads there, is refused when it is chosen. So is one that is not there.
    mkdirSync(join(dir, "elsewhere")); symlinkSync(join(dir, "elsewhere"), join(root, "link"));
    for (const folder of [join(dir, "elsewhere"), join(root, "link"), join(root, "missing")]) expect((await change(none, { overrides: { memoryScope: { kind: "folder", folder } } })).status, folder).toBe(400);
    const gone = await make("Gone", { memory: { activeSystem: "custom:gone" } });
    expect((await homeChat(gone, { modelId: "claude" })).data.text).toEqual({ key: "The memory {memory} of this profile is not connected here.", params: { memory: "gone" } });
    // A folder that goes away later opens nothing else.
    rmSync(join(root, "02-ltm/work"), { recursive: true });
    expect((await homeChat(part, { modelId: "claude" })).data.error).toContain("not a part of its memory");
  });

  it("keeps the exact words only when both want that", async () => {
    await settings({ privacy: { keepSentText: true } });
    const quiet = await make("Quiet", { privacy: { keepSentText: false } });
    await chat(quiet, { modelId: "claude" }); await chat(undefined, { modelId: "claude" });
    expect((await call("GET", "/api/sent")).data.entries.map(({ hasText }: { hasText: boolean }) => hasText)).toEqual([true, false]);
    await settings({ privacy: { keepSentText: false } });
    await change(quiet, { overrides: { privacy: { keepSentText: true } } });
    await chat(quiet, { modelId: "claude" });
    expect((await call("GET", "/api/sent")).data.entries.some(({ hasText }: { hasText: boolean }) => hasText)).toBe(false);
  });

  it("sends nothing along that was said under another profile", async () => {
    await settings({ models: { defaultProvider: "codex" } });
    const a = await make("A", { models: { defaultProvider: "claude" } }), b = await make("B", { models: { defaultProvider: "claude" } });
    const { data: { conversation: { id: conversationId } } } = await chat(a, { message: "Secret of A" });
    await chat(b, { message: "Now B", conversationId });
    await chat(b, { message: "More B", conversationId });
    await chat("default", { message: "Now nobody", conversationId, modelId: "claude" });
    const inputs = asked().map(({ input }) => ["Secret of A", "Now B", "More B"].filter((words) => input.includes(words)));
    expect(inputs).toEqual([["Secret of A"], ["Now B"], ["Now B", "More B"], []]);
    expect((await call("GET", `/api/conversations/${conversationId}`)).data.conversation.profile).toBeUndefined();
  });
});

describe("the tools of a profile", () => {
  const ask = async (profile: string | undefined, toolsGrant: string) => chat(profile, { modelId: "claude", tools: "claude", toolsGrant });

  it("are only some of those that are on, and a yes for one profile is none for another", async () => {
    const mail = await addServer("Mail"), files = await addServer("Files");
    const a = await make("A", { enabledMcpServers: [mail], mcpTools: { [mail]: ["read"] } }), same = await make("Same", { enabledMcpServers: [mail], mcpTools: { [mail]: ["read"] } });
    const [all, inA, inSame] = [await offered(), await offered(a), await offered(same)];
    expect([all.tools, inA.tools, inSame.tools]).toEqual([["Files.read", "Files.write", "Mail.read", "Mail.write"], ["Mail.read"], ["Mail.read"]]);
    expect(new Set([all.grant, inA.grant, inSame.grant]).size).toBe(3);
    for (const [profile, grant] of [[a, all.grant], [a, inSame.grant], [undefined, inA.grant], [same, inA.grant]] as const) expect((await ask(profile, grant)).status).toBe(409);
    expect(asked()).toEqual([]);
    const { data: { waiting } } = await ask(a, inA.grant);
    expect(waiting).toMatchObject({ server: { name: "Mail" }, tool: "read" });
    expect(asked()[0]!.input).not.toMatch(/Files|write/);
    expect((await call("POST", `/api/chat/calls/${waiting.id}`, { approved: true })).data).toMatchObject({ tools: [{ outcome: "answered" }], conversation: { profile: { id: a } } });
    expect(calls()).toEqual(["Mail.read"]);
    // Off in Connections wins, and the profile says so.
    await call("PATCH", `/api/mcp/servers/${mail}`, { enabled: false });
    expect((await ask(a, (await offered(a)).grant)).data.text.key).toBe("The profile \"{name}\" uses none of the tools that are switched on.");
    expect((await view(a)).problems).toEqual([{ key: "The MCP server {server} is switched off under Connections, so this profile does not use it either.", params: { server: "Mail" } }]);
    await call("DELETE", `/api/mcp/servers/${mail}`);
    expect([(await view(a)).problems.length, (await offered(a)).tools, (await offered()).tools.length, files.length > 0]).toEqual([1, [], 2, true]);
    expect((await call("GET", "/api/mcp/servers?profile=missing")).status).toBe(404);
  });

  it.each([["acts", {}], ["only reads", { readOnlyHint: true, openWorldHint: false }]])("goes without a question only under the profile where that was allowed, when a tool %s", async (_, annotations) => {
    await addServer("Mail", annotations);
    const a = await make("A", { privacy: { webSearch: false } }), b = await make("B", { privacy: { webSearch: false } });
    const go = async (profile?: string, message = "Write to Kim") => (await chat(profile, { message, modelId: "claude", tools: "claude", toolsGrant: (await offered(profile)).grant })).data as { waiting?: { id: string }; tools?: { outcome: string }[] };
    const { waiting } = await go(a), before = (await offered(b)).grant;
    await call("POST", `/api/chat/calls/${waiting!.id}`, { approved: true, always: true, warned: true });
    expect((await offered(b)).grant).not.toBe(before);
    expect(await go(a)).toMatchObject({ tools: [{ outcome: "answered" }] });
    for (const asks of [await go(b), await go(undefined), await go(a, "Write to Lee")]) expect(asks.waiting).toBeDefined();
    expect(calls()).toEqual(["Mail.read", "Mail.read"]);
    // A copy of a profile is another one, too.
    const { id: copy } = (await call("POST", "/api/profiles", { name: "Copy", copy: a })).data;
    expect((await go(copy)).waiting).toBeDefined();
  });

  it("takes nothing back from a tool that needs no question anyway", async () => {
    const mail = await addServer("Mail", { readOnlyHint: true, openWorldHint: false }), { tools } = ctx.mcpServers.get(mail)!;
    const a = await make("A", { privacy: { webSearch: false } }), { data: { waiting } } = await ask(a, (await offered(a)).grant);
    // The user says so under Connections while the call waits in a chat.
    ctx.mcpServers.allow(mail, tools[0]!, "free");
    await call("POST", `/api/chat/calls/${waiting.id}`, { approved: true, always: true, warned: false });
    expect(ctx.mcpServers.get(mail)!.tools[0]).toMatchObject({ mode: "free" });
    expect(ctx.mcpServers.get(mail)!.tools[0]).not.toHaveProperty("targets");
    // For every chat takes the place of for one.
    ctx.mcpServers.allow(mail, tools[1]!, "free", false, "one-call");
    expect(ctx.mcpServers.allow(mail, tools[1]!, "free")!.tools[1]).not.toHaveProperty("targets");
  });

  it("end at once when the profile is changed or deleted while one is at work", async () => {
    await addServer("Mail"); writeFileSync(join(dir, "slow"), "");
    for (const gone of [false, true]) {
      const a = await make("A", { privacy: { webSearch: false } }), { waiting } = (await ask(a, (await offered(a)).grant)).data, before = calls().length;
      const { version } = await view(a);
      const answer = call("POST", `/api/chat/calls/${waiting.id}`, { approved: true });
      await vi.waitFor(() => expect(calls()).toHaveLength(before + 1), { timeout: 5_000 });
      expect((await (gone ? call("DELETE", `/api/profiles/${a}?version=${version}`) : call("PATCH", `/api/profiles/${a}`, { version, overrides: { enabledMcpServers: [] } }))).status).toBe(200);
      const { status, data } = await answer;
      // Nobody writes an answer any more, and what was done is told.
      expect([status, data.modelUsed, data.tools]).toEqual([200, "solum-local", [expect.objectContaining({ outcome: "failed", takenBack: true })]]);
    }
  });

  it("are not used any more once the profile is another one, also after a yes", async () => {
    const mail = await addServer("Mail"), a = await make("A", { enabledMcpServers: [mail] });
    const first = (await ask(a, (await offered(a)).grant)).data.waiting, second = (await ask(a, (await offered(a)).grant)).data.waiting;
    await change(a, { overrides: { enabledMcpServers: [mail], privacy: { onDeviceOnly: true } } });
    const late = await call("POST", `/api/chat/calls/${first.id}`, { approved: true });
    expect([late.status, late.data.text.key]).toEqual([409, expect.stringContaining("Stale profile")]);
    await call("DELETE", `/api/profiles/${a}?version=${(await view(a)).version}`);
    expect((await call("POST", `/api/chat/calls/${second.id}`, { approved: true })).status).toBe(409);
    expect([calls(), asked().length, ctx.toolRuns.size]).toEqual([[], 2, 0]);
  });
});

describe("profiles", () => {
  beforeEach(() => settings({ models: { defaultProvider: "codex" } }));

  it("are made, copied, changed only as the user saw them, and deleted with their chats left", async () => {
    const work = await make("Work", { models: { defaultProvider: "claude" } }), version = (await view(work)).version;
    const copy = (await call("POST", "/api/profiles", { name: "Copy", copy: work })).data.id as string;
    expect((await view(copy)).overrides).toEqual({ models: { defaultProvider: "claude" } });
    const { data: { conversation } } = await chat(work);
    const before = await short(work);
    expect((await change(work, { name: "Office" })).status).toBe(200);
    // Another window still has the version from before.
    expect((await call("PATCH", `/api/profiles/${work}`, { version, name: "Mine" })).status).toBe(409);
    expect((await call("DELETE", `/api/profiles/${work}?version=${version}`)).status).toBe(409);
    await change(work, { overrides: { models: { defaultProvider: "codex" } } });
    expect((await call("POST", "/api/chat", { message: "Hi", profile: { id: work, digest: before.digest } })).data.text.key).toContain("has changed since you saw it");
    // Nothing goes by these yet, and nobody changes what Settings says from here.
    expect((await change(work, { overrides: { enabledSkills: ["x"] } })).status).toBe(400);
    expect((await change("default", { name: "Mine" })).data.text.key).toContain("The default profile is what Settings says");
    expect((await call("DELETE", `/api/profiles/default?version=${(await view("default")).version}`)).status).toBe(400);
    await change(copy, { extends: work });
    const drop = async () => call("DELETE", `/api/profiles/${work}?version=${(await view(work)).version}`);
    expect((await drop()).data.text).toEqual({ key: "This profile is inherited by {name}. Change or delete that profile first.", params: { name: "Copy" } });
    await change(copy, { extends: "default" });
    expect((await drop()).data.profiles.map(({ name }: { name: string }) => name)).toEqual(["Default", "Copy"]);

    const go = (extra: object = {}) => call("POST", "/api/chat", { message: "On", conversationId: conversation.id, ...extra });
    expect((await go()).data.text).toEqual({ key: "The profile \"{name}\" of this chat was deleted, so nothing was sent. Choose another profile to go on.", params: { name: "Work" } });
    expect((await go({ profile: { id: work, digest: before.digest } })).status).toBe(409);
    expect((await call("GET", `/api/conversations/${conversation.id}`)).data.turns).toHaveLength(1);
    expect((await go({ profile: { id: "default" } })).data.modelUsed).toBe("codex");
    expect(ctx.db.listAudit({}).map(({ target }) => target)).toEqual(expect.arrayContaining(["make the project profile Work", "change the project profile Office", "delete the project profile Office"]));
  });

  it("go with a folder, and with what it really is", async () => {
    const work = await make("Work", { models: { defaultProvider: "claude" } }), home = await make("Home"), folder = join(dir, "projects", "acme");
    mkdirSync(join(folder, "src"), { recursive: true }); mkdirSync(`${folder}-old`); symlinkSync(folder, join(dir, "short"));
    const bind = (id: string, path: string) => call("PUT", `/api/profiles/${id}/folders`, { folder: path });
    expect((await bind(work, join(dir, "short"))).data.profiles.find(({ id }: ProfileView) => id === work).folders).toEqual([folder]);
    expect((await bind(home, folder)).data.text).toEqual({ key: "This folder belongs to the profile \"{name}\". Take it away there first.", params: { name: "Work" } });
    expect((await bind(work, join(dir, "missing"))).status).toBe(400); expect((await bind(work, "projects")).status).toBe(400); expect((await bind("default", folder)).status).toBe(400);
    const of = async (path: string) => (await call("GET", `/api/profiles/for?folder=${encodeURIComponent(path)}`)).data.profile?.name;
    expect([await of(join(folder, "src")), await of(join(dir, "short", "src")), await of(`${folder}-old`), await of(join(dir, "missing"))]).toEqual(["Work", "Work", "Default", undefined]);
    const { data } = await chat(undefined, { folder: join(folder, "src") });
    expect(data).toMatchObject({ modelUsed: "claude", conversation: { profile: { name: "Work" } } });
    expect((await short(work)).folders).toEqual([folder]);
    rmSync(folder, { recursive: true });
    expect((await call("DELETE", `/api/profiles/${home}/folders?folder=${encodeURIComponent(folder)}`)).status).toBe(404);
    expect((await call("DELETE", `/api/profiles/${work}/folders?folder=${encodeURIComponent(folder)}`)).data.profiles.flatMap(({ folders }: ProfileView) => folders)).toEqual([]);
  });

  it("go into a file without ids, addresses, secrets and folders, and come back only as they were shown", async () => {
    const mail = await addServer("Mail"), files = await addServer("Files"), root = ctx.memoryHub.getAdapter("memory-forest").rootDir;
    mkdirSync(join(root, "02-ltm/work"), { recursive: true });
    const overrides: ProfileOverrides = { models: { routingMode: "manual", defaultProvider: "claude" }, allowedProviders: ["claude"], enabledMcpServers: [mail, files], mcpTools: { [mail]: ["read"] }, harness: { global: "Be kind." }, privacy: { webSearch: false } };
    const work = await make("Work", overrides), part = await make("Part", { memoryScope: { kind: "folder", folder: join(root, "02-ltm/work") } });
    const file = (await call("GET", `/api/profiles/${work}/export`)).data as { name: string; content: string };
    expect(JSON.parse(file.content).overrides).toEqual({ ...overrides, enabledMcpServers: ["Mail", "Files"], mcpTools: { Mail: ["read"] } });
    for (const word of [mail, files, "made-up-secret", process.execPath, dir]) expect(file.content).not.toContain(word);
    const partFile = (await call("GET", `/api/profiles/${part}/export`)).data.content as string;
    expect(JSON.parse(partFile).overrides).toEqual({ memory: { read: false } });

    const preview = async (content: string) => (await call("POST", "/api/profiles/import/preview", { content })).data.preview;
    const count = (await views()).length, shown = await preview(file.content);
    expect(shown).toMatchObject({ name: "Work", overrides, notes: [] });
    expect((await views()).length).toBe(count);
    const made = await call("POST", "/api/profiles/import", { content: file.content, digest: shown.digest });
    expect((await view(made.data.id)).overrides).toEqual(overrides);
    // Files goes away between the preview and the yes, so the yes was for something else.
    await call("DELETE", `/api/mcp/servers/${files}`);
    expect((await call("POST", "/api/profiles/import", { content: file.content, digest: shown.digest })).status).toBe(409);
    const without = await preview(file.content);
    expect([without.overrides.enabledMcpServers, without.notes]).toEqual([[mail], [{ key: "Left out: there is no MCP server with the name {name} here.", params: { name: "Files" } }]]);
    expect((await call("GET", "/api/mcp/servers")).data.servers).toHaveLength(1);

    const written = (overrides: object) => preview(JSON.stringify({ format: "solum-project-profile", version: 1, name: "X", overrides }));
    const odd = await written({ enabledSkills: ["x"], mcpTools: { Files: ["write"] }, privacy: { gateStrictness: "standard" }, memoryScope: { kind: "folder", folder: "/etc" }, models: { defaultProvider: "agy" } });
    expect(odd.overrides).toEqual({ models: { defaultProvider: "agy" }, enabledMcpServers: [mail], mcpTools: {}, memory: { read: false } });
    expect(odd.notes).toHaveLength(5);
    for (const content of ["{", "{}", JSON.stringify({ format: "solum-project-profile", version: 1, name: "X", overrides: { grants: ["shell"] } })]) expect((await call("POST", "/api/profiles/import/preview", { content })).status).toBe(400);
    await call("PATCH", `/api/mcp/servers/${await addServer("Post")}`, { name: "Mail" });
    expect((await call("GET", `/api/profiles/${work}/export`)).data.text.key).toContain("Several MCP servers have the name");
    expect((await preview(file.content)).overrides.enabledMcpServers).toEqual([]);
  }, 20_000);
});
