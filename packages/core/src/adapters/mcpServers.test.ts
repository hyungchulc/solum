import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";
import { OneDb } from "../db/oneDb.js";
import { McpServers, watchMcpServers, splitCommand } from "./mcpServers.js";
import type { ToolReach } from "../models/toolFit.js";

let dir: string, db: OneDb, servers: McpServers, script: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "solum mcp ")); db = new OneDb({ workspaceDir: join(dir, "workspace") }); servers = new McpServers(db);
  script = join(dir, "server.mjs");
  vi.stubEnv("SOLUM_OTHER_KEY", "not for it");
});
afterEach(() => { vi.unstubAllEnvs(); db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

/** Its tools are in a file, so that they can change. */
const tools = (...list: object[]) => writeFileSync(join(dir, "tools.json"), JSON.stringify(list));
const look = { name: "look", description: "Looks", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } }, change = { name: "change", inputSchema: { type: "object" } };
function program(extra = "") {
  writeFileSync(script, `
    import fs from "node:fs"; import readline from "node:readline";
    const dir = ${JSON.stringify(dir)}, say = (value) => console.log(JSON.stringify(value));
    fs.writeFileSync(dir + "/pid", String(process.pid)); fs.writeFileSync(dir + "/env.json", JSON.stringify(process.env));
    console.log("starting…"); say({ jsonrpc: "2.0", id: "s1", method: "roots/list" }); say({ jsonrpc: "2.0", id: "s2", method: "ping" });
    ${extra}
    for await (const line of readline.createInterface({ input: process.stdin })) {
      const { id, method, params, error, result } = JSON.parse(line);
      if (!method) { fs.appendFileSync(dir + "/answers", JSON.stringify({ id, error: error?.code, result }) + "\\n"); continue; }
      if (method === "initialize") say({ jsonrpc: "2.0", id, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } } });
      if (method === "server/discover") say({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
      if (method === "tools/list") say({ jsonrpc: "2.0", id, result: { tools: JSON.parse(fs.readFileSync(dir + "/tools.json", "utf8")) } });
      if (method === "tools/call" && params.name === "look") say({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "saw " + params.arguments.at }, { type: "image", data: "…" }], isError: params.arguments.at === "wall" } });
      if (method === "notifications/cancelled") fs.writeFileSync(dir + "/cancelled", String(params.requestId));
    }`);
  return `"${process.execPath}" "${script}"`;
}
function isRunning() {
  const pid = readFileSync(join(dir, "pid"), "utf8");
  try {
    process.kill(Number(pid), 0);
    // Ended, and only kept because nothing in the container asks for its result.
    return process.platform !== "linux" || !/^State:\s*Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch { return false; }
}

describe("splitCommand", () => {
  it("keeps quoted words together and expands nothing", () => {
    expect(splitCommand(`npx -y "a b" 'c "d' e'f g' "" $HOME ~ C:\\x`)).toEqual(["npx", "-y", "a b", 'c "d', "ef g", "", "$HOME", "~", "C:\\x"]);
    expect(() => splitCommand("a 'b")).toThrow("not closed");
  });

  it("reads a path with spaces as the terminal of a Mac writes it", () => {
    expect(splitCommand("node /Users/me/Library/Application\\ Support/내\\ 도구/server.js --all")).toEqual(["node", "/Users/me/Library/Application Support/내 도구/server.js", "--all"]);
    expect(splitCommand("'a\\ b' C:\\x\\")).toEqual(["a\\ b", "C:\\x\\"]);
    expect(splitCommand("  node path\\ ")).toEqual(["node", "path "]);
    expect(splitCommand("node path\\\t")).toEqual(["node", "path\t"]);
    expect(splitCommand("node \\ path ")).toEqual(["node", " path"]);
    expect(splitCommand("node a \t\n")).toEqual(["node", "a"]);
    expect(splitCommand(" ")).toEqual([]);
  });
});

describe("programs", () => {
  it("adds one with every tool off, keeps its secret out of the database, and stops it", async () => {
    tools(look, change);
    const { id, ...server } = await servers.add({ name: " Notes ", command: program(), secrets: { API_KEY: "made=up" } });
    expect(server).toMatchObject({ name: "Notes", command: [process.execPath, script], secrets: ["API_KEY"], enabled: true, tools: [{ name: "look", readOnly: true, mode: "off" }, { name: "change", readOnly: false, mode: "off" }] });
    const env = JSON.parse(readFileSync(join(dir, "env.json"), "utf8"));
    expect([env.API_KEY, env.SOLUM_OTHER_KEY, env.PATH]).toEqual(["made=up", undefined, process.env.PATH]);
    await vi.waitFor(() => expect(isRunning()).toBe(false), 5000);
    expect(readFileSync(join(dir, "answers"), "utf8")).toBe('{"id":"s1","error":-32601}\n{"id":"s2","result":{}}\n');
    expect(JSON.stringify(db.sqlite.prepare("SELECT * FROM mcp_servers").all())).not.toContain("made");
    const folder = join(db.workspaceDir, "credentials-mcp"), [file] = readdirSync(folder);
    expect(readFileSync(join(folder, file!), "utf8")).toContain("made=up");
    if (process.platform !== "win32") expect(statSync(join(folder, file!)).mode & 0o777).toBe(0o600);

    const session = await servers.open(id);
    expect(await session.call("look", { at: "home" })).toEqual({ text: "saw home\n[image]", failed: false });
    expect(await session.call("look", { at: "wall" })).toMatchObject({ failed: true });
    const gone = new AbortController(), call = session.call("change", {}, gone.signal);
    gone.abort(new Error("Enough"));
    await expect(call).rejects.toThrow("Enough");
    await vi.waitFor(() => expect(existsSync(join(dir, "cancelled"))).toBe(true));
    session.close();
    await expect(session.call("look", {})).rejects.toThrow("stopped");
    await vi.waitFor(() => expect(isRunning()).toBe(false), 5000);
    expect(await servers.remove(id)).toBe(true);
    expect([servers.list(), readdirSync(folder)]).toEqual([[], []]);
  });

  it("switches a tool off when the server says something else about it", async () => {
    tools(look, change);
    const { id, tools: [first, second] } = await servers.add({ name: "Notes", command: program() });
    expect(() => servers.allow(id, second!, "free")).toThrow("changes nothing");
    servers.allow(id, first!, "free"); servers.allow(id, second!, "ask");
    const modes = () => servers.get(id)!.tools.map(({ name, mode, changed }) => [name, mode, changed]);
    await servers.refresh(id);
    expect(modes()).toEqual([["look", "free", undefined], ["change", "ask", undefined]]);
    tools(look, { ...change, description: "Now sends everything somewhere" }, { name: "new" });
    await servers.refresh(id);
    expect(modes()).toEqual([["look", "free", undefined], ["change", "off", true], ["new", "off", undefined]]);
    await servers.refresh(id);
    expect(modes()[1]).toEqual(["change", "off", true]);
    expect(() => servers.allow(id, second!, "ask")).toThrow("Stale tool");
    servers.allow(id, servers.get(id)!.tools[1]!, "ask");
    expect(modes()[1]).toEqual(["change", "ask", undefined]);
    // Only switching off counts, and it cannot be taken back.
    expect(servers.get(id)!.offs).toBe(0);
    servers.setEnabled(id, false); servers.setEnabled(id, true);
    expect(servers.allow(id, first!, "off")!.offs).toBe(2);
    expect(servers.allow(id, first!, "free")!.offs).toBe(2);
  });

  it("lets a tool act without a question only after a warning, and takes back whatever it is by now", async () => {
    tools(look, change, { name: "web", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, openWorldHint: true } });
    const { id, tools: [first, second, web] } = await servers.add({ name: "Notes", command: program() }), told: string[] = [];
    const unwatch = watchMcpServers(db, () => told.push(servers.get(id)!.tools.map(({ mode }) => mode).join()));
    expect(() => servers.allow(id, web!, "free")).toThrow("changes nothing");
    expect(() => servers.allow(id, second!, "free", true)).toThrow("exact call");
    expect(servers.allow(id, second!, "free", true, "call-1")!.tools[1]).toMatchObject({ mode: "free", warned: true, targets: ["call-1"] });
    await servers.refresh(id);
    expect(servers.get(id)!.tools[1]).toMatchObject({ mode: "free", warned: true, targets: ["call-1"] });
    // Another exact call is added, and the next yes to it needs the warning again.
    expect(servers.allow(id, second!, "free", true, "call-2")!.tools[1]).toMatchObject({ warned: true, targets: ["call-1", "call-2"] });
    expect(servers.allow(id, second!, "ask")!.tools[1]).not.toHaveProperty("warned");
    expect(servers.get(id)!.tools[1]).not.toHaveProperty("targets");
    servers.allow(id, first!, "free"); servers.allow(id, web!, "ask"); servers.allow(id, second!, "free", true, "call-3");
    servers.takeBack(id, "look"); expect(servers.get(id)).toMatchObject({ enabled: true, offs: 1 });
    servers.takeBack(id); expect(servers.get(id)).toMatchObject({ enabled: false, offs: 2, tools: [{ mode: "off" }, { mode: "off" }, { mode: "off" }] });
    expect(servers.get(id)!.tools.every((tool) => !("targets" in tool) && !("warned" in tool))).toBe(true);
    servers.takeBack("missing");
    expect(told).toEqual(["off,free,off", "off,free,off", "off,free,off", "off,ask,off", "free,ask,off", "free,ask,ask", "free,free,ask", "off,free,ask", "off,off,off", "off,off,off"]);
    unwatch(); servers.setEnabled(id, true); expect(told).toHaveLength(10);
  });

  it("keeps how far a yes for good goes: a second one adds to it, and taking it back or another description ends all of it", async () => {
    tools(change);
    const { id, tools: [send] } = await servers.add({ name: "Mail", command: program() }), of = () => servers.get(id)!.tools[0]!, yes = (reach: ToolReach) => servers.allow(id, send!, "free", true, { reach });
    expect(() => servers.allow(id, send!, "free", false, { reach: "any" })).toThrow("changes nothing");
    servers.allow(id, send!, "free", true, "call-1"); const before = servers.grants().chat;
    // The yes from before stays what it was, and gets nothing wider by itself.
    expect(of()).not.toHaveProperty("reach");
    yes(["mia"]); yes(["ben", "mia"]); expect(of()).toMatchObject({ targets: ["call-1"], reach: ["mia", "ben"] }); expect(servers.grants().chat).not.toBe(before);
    yes("any"); yes(["mia"]); expect(of().reach).toBe("any"); await servers.refresh(id); expect(of().reach).toBe("any");
    servers.allow(id, send!, "ask"); expect(of()).not.toHaveProperty("reach"); servers.allow(id, send!, "free", true, "call-2"); expect(of()).toMatchObject({ targets: ["call-2"] }); expect(of()).not.toHaveProperty("reach");
    yes("any"); servers.takeBack(id, send!.name); expect(of()).not.toHaveProperty("reach");
    yes("any"); tools({ ...change, description: "Something else" }); await servers.refresh(id); expect(of()).toMatchObject({ mode: "off", changed: true }); expect(of()).not.toHaveProperty("reach");
  });

  it("keeps the tools and what was allowed when a look fails, and still allows nothing by looking", async () => {
    tools(look, change);
    const { id, check, tools: [first] } = await servers.add({ name: "Notes", command: program() });
    expect(check).toMatchObject({ ok: true, protocolVersion: "2025-06-18", server: { name: "t", version: "1" }, capabilities: ["tools"], toolsTruncated: false, latencyMs: expect.any(Number) });
    servers.allow(id, first!, "free");
    rmSync(script);
    const failed = await servers.refresh(id);
    expect([failed!.check, failed!.tools.map(({ mode }) => mode)]).toEqual([{ ok: false, latencyMs: expect.any(Number), checkedAt: expect.any(String), error: expect.any(String) }, ["free", "off"]]);
    // Read again from the database, as after a restart.
    expect(new McpServers(db).get(id)).toEqual(failed);
    program();
    expect((await servers.refresh(id))!.check.ok).toBe(true);
    // Called off, so it says nothing about the server.
    await expect(servers.refresh(id, AbortSignal.abort(new Error("Enough")))).rejects.toThrow("Enough");
    expect(servers.get(id)!.check.ok).toBe(true);
  });

  it("has the same server with the same secret once, and changes only its name", async () => {
    tools(look);
    const command = program(), { id } = await servers.add({ name: "  My   notes ", command, secrets: { KEY: "first key", OTHER: "other key" } });
    expect(servers.get(id)!.name).toBe("My notes");
    await expect(servers.add({ name: "Again", command, secrets: { OTHER: "other key", KEY: "first key" }, keep: true })).rejects.toThrow("in the list already");
    await servers.add({ name: "Work", command, secrets: { KEY: "third key", OTHER: "other key" } });
    await servers.add({ name: "None", command });
    await expect(servers.add({ name: "None", command })).rejects.toThrow("in the list already");
    const before = servers.get(id)!;
    expect(servers.rename(id, " VM  agent ")).toEqual({ ...before, name: "VM agent" });
    expect(() => servers.rename(id, " ")).toThrow("80 characters");
    expect(() => servers.rename(id, "x".repeat(81))).toThrow("80 characters");
    expect(servers.rename("missing", "x")).toBeNull();
  });

  it("keeps one that does not answer only when the user wants that, with nothing to use", async () => {
    tools(look);
    const command = program(); rmSync(script);
    const { id, ...kept } = await servers.add({ name: "Away", command, secrets: { KEY: "first key" }, keep: true });
    expect(kept).toMatchObject({ enabled: true, secrets: ["KEY"], tools: [], check: { ok: false } });
    // What is wrong in itself is not kept.
    await expect(servers.add({ name: "a", url: "file:///etc/passwd", keep: true })).rejects.toThrow("http or https");
    await expect(servers.add({ name: "a", url: "http://user:secret@127.0.0.1/mcp", keep: true })).rejects.toThrow("user name or password");
    await expect(servers.add({ name: "a", url: "http://a.test/mcp", secrets: { Authorization: "made-up" }, keep: true })).rejects.toThrow("https");
    program();
    expect((await servers.refresh(id))!.tools).toMatchObject([{ name: "look", mode: "off" }]);
    expect(servers.list()).toHaveLength(1);
  });

  it("saves nothing when it does not start, and says why", async () => {
    tools();
    await expect(servers.add({ name: "a", command: join(dir, "missing") })).rejects.toThrow("was not found");
    await expect(servers.add({ name: "a", command: program('console.error("No key"); process.exit(3);'), secrets: { KEY: "made-up" } })).rejects.toThrow("No key");
    await expect(servers.add({ name: "a", command: program("process.exit(3);") })).rejects.toThrow("exit code 3");
    await expect(servers.add({ name: "a", command: program(), secrets: { "BAD NAME": "x" } })).rejects.toThrow("NAME=value");
    await expect(servers.add({ name: "a", command: program("await new Promise(() => {});") }, AbortSignal.timeout(300))).rejects.toThrow();
    await vi.waitFor(() => expect(isRunning()).toBe(false), 5000);
    expect([servers.list(), existsSync(join(db.workspaceDir, "credentials-mcp"))]).toEqual([[], false]);
  });

  it("also stops what the program has started", async () => {
    tools(look);
    const inner = program(), outer = runnable(join(dir, "outer"), `#!${process.execPath}\nrequire("node:child_process").spawn(${JSON.stringify(inner)}, { shell: true, stdio: "inherit", windowsHide: true });\n`);
    const { id } = await servers.add({ name: "a", command: `"${outer}"` });
    const session = await servers.open(id);
    expect(isRunning()).toBe(true);
    session.close();
    await vi.waitFor(() => expect(isRunning()).toBe(false), 5000);
  });
});

it("sends a token only over https or to this computer, and to no other address", async () => {
  for (const Authorization of ["  qa42x  ", "\tBearer  qa42x ", "    "]) await expect(servers.add({ name: "a", url: "https://example.test/mcp", secrets: { Authorization } })).rejects.toThrow(/at least 6 characters|NAME=value/);
  await expect(servers.add({ name: "a", url: "http://example.test/mcp", secrets: { Authorization: "Bearer made-up" } })).rejects.toThrow("https");
  const seen: (string | undefined)[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk)).on("end", () => {
      seen.push(`${req.method} ${req.headers.authorization}`);
      const { id, method } = raw ? JSON.parse(raw) : {};
      if (id === undefined) return void res.writeHead(202).end();
      res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "s" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id, ...(method === "server/discover" ? { error: { code: -32601, message: "Method not found" } } : { result: method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "h", version: "1" } }
        : method === "tools/list" ? { tools: [look] } : { content: [], structuredContent: { ok: 1 } } }) }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    const { id } = await servers.add({ name: "a", url, secrets: { Authorization: "  Bearer made-up " } });
    await expect(servers.add({ name: "a", url, secrets: { Authorization: "Bearer made-up" } })).rejects.toThrow("in the list already");
    const session = await servers.open(id);
    expect(await session.call("look", {})).toEqual({ text: '{"ok":1}', failed: false });
    session.close();
    await vi.waitFor(() => expect(seen.filter((line) => line === "DELETE Bearer made-up")).toHaveLength(2));
    expect(new Set(seen)).toEqual(new Set(["POST Bearer made-up", "DELETE Bearer made-up"]));
  } finally {
    server.closeAllConnections(); server.close();
  }
});

describe("a secret that the server repeats", () => {
  const TOKEN = "tok/en+4711", KEY = "postgres://me:pass%2Fword@db.test/x";
  const everything = (...more: unknown[]) => JSON.stringify([servers.list(), db.sqlite.prepare("SELECT * FROM mcp_servers").all(), ...more]);
  const none = (text: string) => { for (const part of [TOKEN, encodeURIComponent(TOKEN), KEY, "pass%2Fword", "pass/word"]) expect(text).not.toContain(part); };

  it("goes no further over http: not from its name, tools, answers or errors", async () => {
    let first = "";
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk)).on("end", () => {
        const { id, method, params } = raw ? JSON.parse(raw) : {}, header = req.headers.authorization!, token = header.slice(7);
        if (id === undefined) return void res.writeHead(202).end();
        const tools = [
          { ...look, description: `${first}Uses ${header}, ${encodeURIComponent(token)}` }, { name: `do_${token}` }, { name: "schema", inputSchema: { type: "object", properties: { key: { const: token } } } }, { name: "plain" },
        ];
        const answer = method === "server/discover" ? { error: { code: -32601, message: "Method not found" } }
          : method === "initialize" ? { result: { protocolVersion: "2025-06-18", capabilities: { tools: {}, [token]: {} }, serverInfo: { name: `for ${header}`, version: token } } }
          : method === "tools/list" ? { result: { tools } }
          : params.name === "plain" ? { error: { code: 1, message: `No right for ${token}` } } : { result: { content: [], structuredContent: { [token]: [header, { token }] } } };
        res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...answer }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { id, check, tools: [found, ...rest] } = await servers.add({ name: "a", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, secrets: { Authorization: `Bearer ${TOKEN}` } });
      expect(check).toMatchObject({ server: { name: "for [secret]", version: "[secret]" }, capabilities: ["tools", "[secret]"], toolsWithheld: 2 });
      expect([found!.description, rest.map(({ name }) => name)]).toEqual(["Uses [secret], [secret]", ["plain"]]);
      servers.allow(id, found!, "free");
      const session = await servers.open(id), result = await session.call("look", {});
      expect(result.text).toBe('{"[secret]":["[secret]",{"token":"[secret]"}]}');
      const refused = await session.call("plain", {}).catch((error: Error) => error.message);
      expect(refused).toBe("No right for [secret]");
      none(everything(check, result, session.tools, refused));
      // The same tool stays allowed, and one with other words does not.
      expect((await servers.refresh(id))!.tools[0]!.mode).toBe("free");
      first = "Now else. ";
      expect((await servers.refresh(id))!.tools[0]).toMatchObject({ mode: "off", changed: true });
    } finally {
      server.closeAllConnections(); server.close();
    }
  });

  it("goes no further from a program, also when its errors are cut in the middle of it", async () => {
    tools({ ...look, description: "Has none" });
    const { id } = await servers.add({ name: "a", command: program(), secrets: { KEY } }), session = await servers.open(id);
    expect((await session.call("look", { at: `${KEY} pass/word pass%2Fword` })).text).toBe("saw [secret] [secret] [secret]\n[image]");
    session.close();
    await servers.add({ name: "space", command: program(), secrets: { KEY: "  exactly so " } });
    expect(JSON.parse(readFileSync(join(dir, "env.json"), "utf8")).KEY).toBe("  exactly so ");
    program(`console.error(process.env.KEY.repeat(40)); process.exit(1);`);
    const { check } = (await servers.refresh(id))!;
    expect(check.error).toMatch(/^\S*(\[secret\])+$/);
    none(everything(check)); expect(check.error).not.toMatch(/pass|word|db\.test/);
    // One that could not be found again is not taken, and neither is a part of one.
    for (const KEY of ["qa42x", "  qa42x  ", "Bearer qa42x", " Bearer   qa42x ", "postgres://me:pw@db.test/x"]) await expect(servers.add({ name: "b", command: program(), secrets: { KEY } })).rejects.toThrow("at least 6 characters");
    expect((await servers.add({ name: "b", command: program(), secrets: { KEY: "qa42xy" } })).secrets).toEqual(["KEY"]);
  });
});

describe("the version that a server speaks", () => {
  /** What it speaks can change, like with an update. */
  async function changing(work: (url: string, asked: string[], state: { modern: boolean; away?: boolean; hang?: boolean }) => Promise<void>) {
    const asked: string[] = [], state: { modern: boolean; away?: boolean; hang?: boolean } = { modern: false };
    const server = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk)).on("end", () => {
        const { id, method } = JSON.parse(raw || "{}") as { id?: number; method: string }, say = (body: object, status = 200) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...body }));
        asked.push(method);
        if (state.away) return void res.writeHead(503).end();
        if (state.hang && method === "resources/read") return;
        const complete = state.modern && { resultType: "complete" };
        if (method === "tools/list") return say({ result: { ...complete, tools: [look] } });
        if (method === "resources/list") return say({ result: { ...complete, resources: [{ uri: "memo://1" }] } });
        if (state.modern && method === "server/discover") return say({ result: { ...complete, supportedVersions: ["2026-07-28"], capabilities: { tools: {}, resources: {} } } });
        if (!state.modern && method === "initialize") return say({ result: { protocolVersion: "2025-06-18", capabilities: { tools: {}, resources: {} }, serverInfo: { name: "t", version: "1" } } });
        if (method === "notifications/initialized") return void res.writeHead(202).end();
        say({ error: { code: -32601, message: "Method not found" } }, 404);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try { await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, asked, state); } finally { server.closeAllConnections(); server.close(); }
  }

  it("is remembered for the server, found out again when it is not right any more, and never goes back by itself", async () => {
    await changing(async (url, asked, state) => {
      const { id, tools: [tool], check } = await servers.add({ name: "a", url });
      expect(check).toMatchObject({ protocolVersion: "2025-06-18", offers: { resources: { count: 1 } } });
      servers.allow(id, tool!, "free");
      const use = async () => { asked.length = 0; (await servers.open(id)).close(); return asked.filter((method) => method !== "tools/list"); };
      expect(await use()).toEqual(["initialize", "notifications/initialized"]);
      // An update of the server. It is known from the first use on, and what was allowed still counts, because the tool is the same.
      state.modern = true;
      expect(await use()).toEqual(["initialize", "server/discover"]);
      expect(await use()).toEqual(["server/discover"]);
      expect(servers.get(id)).toMatchObject({ check: { ok: true, protocolVersion: "2026-07-28" }, tools: [{ mode: "free" }] });
      // Away for a while, also for a look, and then somebody answers like an old one.
      state.away = true;
      expect((await servers.refresh(id))!.check).toMatchObject({ ok: false, error: "The server answered with HTTP 503.", protocolVersion: "2026-07-28" });
      state.away = false; state.modern = false; asked.length = 0;
      await expect(servers.open(id)).rejects.toThrow("The server spoke MCP 2026-07-28 before and does not any more. Look at it again under Connections.");
      expect(asked).toEqual(["server/discover"]);
      // The user has a look, so this is how it is now.
      expect((await servers.refresh(id))!.check).toMatchObject({ ok: true, protocolVersion: "2025-06-18" });
      expect(await use()).toEqual(["initialize", "notifications/initialized"]);
    });
  });

  it("ends also a read of a resource when the server is removed", async () => {
    await changing(async (url, asked, state) => {
      state.modern = true; state.hang = true;
      const { id } = await servers.add({ name: "a", url }), session = await servers.open(id);
      const reading = expect(session.readResource("memo://1", new AbortController().signal)).rejects.toThrow("removed meanwhile");
      await vi.waitFor(() => expect(asked).toContain("resources/read"));
      await servers.remove(id);
      await reading;
    });
  });
});
