import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryHub } from "./memoryHub.js";
import { forgetMem0Server, saveMem0Server } from "./mem0.js";
import { MEM0_PLUGIN } from "../pluginSource.js";
import { checkStore, openStore, readManifest, type MemoryStore } from "./plugin.js";

const example = resolve(import.meta.dirname, "../../../../examples/memory-plugin-mem0");
const KEY = "m0sk_made-up-key-for-tests";

type Memory = {
  id: string; memory: string; user_id?: string; run_id?: string; hash: string; expiration_date?: string;
  metadata: Record<string, unknown>; created_at: string; updated_at: string;
};
type Call = { method: string; path: string; query: URLSearchParams; body?: Record<string, any>; key?: string };

/**
 * Stands in for a self-hosted Mem0 server, as its documentation and source describe it (docs/memory-mem0.md). Nobody has
 * compared it with a real one.
 */
class Mem0 {
  memories: Memory[] = [];
  calls: Call[] = [];
  /** The embedding model refuses a longer text. A token is a letter here. */
  modelLimit = 8192;
  /** What the server makes of a text before it keeps it. */
  keeps = (text: string) => text;
  /** Answers instead of the server when it returns true. */
  instead?: (call: Call, response: ServerResponse) => boolean | Promise<boolean>;
  /** Runs once a change is stored, before the answer. */
  stored?: (call: Call, response: ServerResponse) => void | Promise<void>;
  openapi: any = {
    paths: {
      "/memories": {
        get: { parameters: ["user_id", "run_id", "agent_id", "top_k", "show_expired"].map((name) => ({ name, in: "query" })) },
        post: { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/MemoryCreate" } } } } },
      },
      "/memories/{memory_id}": { put: { requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/MemoryUpdate" } } } } } },
    },
    components: { schemas: { MemoryCreate: { properties: { messages: {}, infer: {}, metadata: {} } }, MemoryUpdate: { properties: { text: {}, metadata: {} } } } },
  };
  private clock = Date.parse("2026-12-01T00:00:00Z");
  server: Server = createServer((request, response) => void this.answer(request, response).catch((error) => response.destroy(error as Error)));

  now() { return new Date(this.clock += 1000).toISOString().replace("Z", "+00:00"); }

  add(memory: string, more: Partial<Memory> = {}) {
    const at = this.now();
    const made: Memory = { id: randomUUID(), memory, hash: createHash("md5").update(memory).digest("hex"), user_id: "solum", metadata: {}, created_at: at, updated_at: at, ...more };
    this.memories.push(made);
    return made;
  }

  page(path: string) { return this.memories.filter(({ metadata }) => metadata.solum_path === path); }

  private async answer(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url!, "http://stand-in");
    let text = "";
    for await (const part of request.setEncoding("utf8")) text += part;
    const call: Call = { method: request.method!, path: url.pathname, query: url.searchParams, body: text ? JSON.parse(text) : undefined, key: request.headers["x-api-key"] as string };
    this.calls.push(call);
    if (await this.instead?.(call, response)) return;
    const send = async (status: number, body: unknown, changed = false) => {
      if (changed) await this.stored?.(call, response);
      if (!response.destroyed) response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    };
    if (call.path === "/openapi.json") return send(200, this.openapi);
    if (call.key !== KEY) return send(401, { detail: `Invalid API key. ${call.key}` });
    const refused = (sent: string) => (!sent || sent.length > this.modelLimit) && send(502, { detail: "Provider rejected the request as malformed.", code: "provider_bad_request", request_id: "0a1b2c3d" });
    const id = call.path.match(/^\/memories\/([^/]+)$/)?.[1], found = this.memories.find((memory) => memory.id === id);
    const today = new Date().toISOString().slice(0, 10);
    const shown = (all: Memory[], user?: string, run?: string) => all.filter((memory) => (!user || memory.user_id === user) && (!run || memory.run_id === run));

    if (call.method === "GET" && call.path === "/memories") {
      const top = Number(call.query.get("top_k") ?? 20);
      if (top > 1000) return send(422, { detail: [{ msg: "Input should be less than or equal to 1000" }] });
      // The order is that of the database, so none that anyone may rely on.
      const all = shown(this.memories, call.query.get("user_id")!, call.query.get("run_id") ?? undefined).reverse();
      return send(200, { results: all.filter((memory) => call.query.get("show_expired") === "true" || !(memory.expiration_date! < today)).slice(0, top) });
    }
    if (call.method === "POST" && call.path === "/memories") {
      const { messages, user_id, run_id, metadata, infer } = call.body!;
      if (!user_id && !run_id) return send(400, { detail: "At least one identifier is required." });
      const content = messages[0].content as string;
      if (await refused(content) !== false) return;
      const memory = this.add(infer === false ? this.keeps(content) : `Fact: ${content.slice(0, 20)}`, { user_id, run_id, metadata });
      return send(200, { results: [{ id: memory.id, memory: memory.memory, event: "ADD" }] }, true);
    }
    if (call.method === "POST" && call.path === "/search") {
      const words = (call.body!.query as string).toLowerCase().split(/\s+/);
      const hits = shown(this.memories, call.body!.filters.user_id).map((memory) => ({ ...memory, score: words.filter((word) => memory.memory.toLowerCase().includes(word)).length / words.length }));
      return send(200, { results: hits.filter(({ score }) => score >= 0.1).sort((a, b) => b.score - a.score).slice(0, call.body!.top_k) });
    }
    if (call.method === "GET" && id) return send(200, found ?? null);
    if (!found) return send(404, { detail: `Memory with id ${id} not found` });
    if (call.method === "PUT") {
      const { text: sent, metadata } = call.body!;
      if (await refused(sent) !== false) return;
      Object.assign(found, { memory: this.keeps(sent), metadata: { ...found.metadata, ...metadata }, updated_at: this.now() });
      return send(200, { message: "Memory updated successfully!" }, true);
    }
    this.memories.splice(this.memories.indexOf(found), 1);
    return send(200, { message: "Memory deleted successfully" }, true);
  }
}

let dir: string;
let pluginDir: string;
let mem0: Mem0;
let address: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "solum-mem0-plugin-"));
  pluginDir = join(dir, "plugin");
  await cp(example, pluginDir, { recursive: true });
  await mkdir(join(dir, "data"));
  mem0 = new Mem0();
  address = await listen(mem0.server);
  await configure({});
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await close(mem0.server);
  await rm(dir, { recursive: true, force: true, maxRetries: 10 });
});

async function listen(server: Server) {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}

async function configure(more: object, mode = 0o600) {
  await writeFile(join(pluginDir, "server.json"), JSON.stringify({ address, key: KEY, ...more }), { mode });
  await chmod(join(pluginDir, "server.json"), mode);
}

async function store(): Promise<MemoryStore> {
  return openStore((await readManifest(pluginDir)).mainPath, join(dir, "data"));
}

/** The message of a failure, which must never hold the key or the address. */
async function failure(work: Promise<unknown>) {
  const error = await work.then(() => { throw new Error("It did not fail."); }, (reason: Error) => reason);
  const all = `${error.message} ${error.stack} ${JSON.stringify(error)} ${String((error as Error).cause)}`;
  expect(all).not.toContain(KEY);
  expect(all).not.toContain(new URL(address).host);
  return error.message;
}

describe("Mem0 memory plugin example (#52)", () => {
  it("connects the included adapter with a workspace credential, keeps writes through restart and isolates reconnections", async () => {
    vi.stubEnv("SOLUM_CREDENTIALS", "file");
    const ws = join(dir, "workspace"), server = { address, user: "solum", key: KEY };
    const source = await saveMem0Server(ws, server);
    expect(source).toMatch(/^solum:memory-plugin-mem0#[a-f0-9]{32}$/);
    expect(mem0.calls).toHaveLength(0);
    const hub = new MemoryHub(ws);
    await hub.init();
    await expect(hub.usePlugin(MEM0_PLUGIN + "#other")).rejects.toThrow();
    await expect(new MemoryHub(join(dir, "other")).usePlugin(source)).rejects.toThrow("Connect Mem0 again");
    const kind = await hub.usePlugin(source);
    expect(hub.activeKind).toBe("memory-forest");
    expect(mem0.calls.every(call => call.method === "GET")).toBe(true);
    await hub.switchSystem(kind);
    const propose = async (content: string) => hub.proposeWrite({
      path: "notes.md", layer: "wiki", content, mode: "replace", provenance: "tool_output",
      baseRevision: (await hub.status()).currentRevision, authorModel: "test", evidenceRefs: [],
    });
    await hub.commitWrite((await propose("One page")).id, "user", "user_direct");
    expect(mem0.page("notes.md")[0]?.memory).toBe("One page");
    await propose("Pending");
    await hub.switchSystem("llm-wiki");
    await expect(hub.read("notes.md")).rejects.toThrow();
    const again = new MemoryHub(ws);
    await again.init();
    await again.usePlugin(source);
    expect(await again.switchSystem(kind)).toMatchObject({ pendingProposals: 1 });
    expect((await again.read("notes.md")).content).toBe("One page");
    const search = again.active.search;
    await again.switchSystem("memory-forest");
    again.removePlugin(kind);
    const before = mem0.calls.length;
    expect(() => search("must not be sent")).toThrow("connection changed");
    expect(mem0.calls).toHaveLength(before);
    await forgetMem0Server(ws, source);
    await expect(again.usePlugin(source)).rejects.toThrow("Connect Mem0 again");
    const replacement = await saveMem0Server(ws, server);
    await again.usePlugin(replacement);
    expect(await again.switchSystem(kind)).toMatchObject({ pendingProposals: 0 });
    await forgetMem0Server(ws, replacement);
  });

  it("passes Solum's plugin contract check, also from the command line", async () => {
    expect(await checkStore(store)).toEqual([]);
    expect(mem0.memories).toEqual([]);
    const run = await new Promise<[number, string]>((done) => {
      execFile(process.execPath, [resolve(import.meta.dirname, "../../dist/memory/checkPlugin.js"), pluginDir], (error, out, err) => done([Number(error?.code ?? 0), out + err]));
    });
    expect(run).toEqual([0, "Mem0 works as a Solum memory.\n"]);
    expect(await readdir(join(dir, "data"))).toEqual([]);
  });

  it("works through Solum with approvals, undo, search and migration", async () => {
    const hub = new MemoryHub(join(dir, "ws"));
    await hub.init();
    const kind = await hub.usePlugin(pluginDir);
    expect(kind).toBe("custom:mem0");
    expect((await hub.migrate("memory-forest", kind, "user")).migrated).toBe(2);
    expect(await hub.switchSystem(kind)).toMatchObject({ kind, name: "Mem0", fileCount: 2 });
    const { id: other } = mem0.add("Prefers a window seat near the heron");
    const propose = async (path: string, layer: "ltm" | "wiki", content: string) => (await hub.proposeWrite({
      path, layer, content, mode: "replace", provenance: "tool_output",
      baseRevision: (await hub.status()).currentRevision, authorModel: "test", evidenceRefs: [],
    })).id;

    const proposal = await propose("02-ltm/travel.md", "ltm", "# Travel\nThe grey heron flies");
    expect(mem0.page("02-ltm/travel.md")).toEqual([]);
    await expect(hub.commitWrite(proposal, "agent", "tool_output")).rejects.toThrow("Denied");
    const { revisionId } = await hub.commitWrite(proposal, "user", "user_direct");
    expect(await hub.search("grey heron")).toMatchObject([
      { path: "02-ltm/travel.md", layer: "ltm", line: 2, excerpt: "The grey heron flies" }, { path: `mem0/${other}.md`, layer: "wiki" },
    ]);
    expect((await hub.active.outlines!()).map(({ path }) => path)).toContain(`mem0/${other}.md`);

    // A page of another agent: read, never changed.
    const theirs = await propose(`mem0/${other}.md`, "wiki", "Mine now");
    await expect(hub.commitWrite(theirs, "user", "user_direct")).rejects.toThrow(/^Pages under mem0\/ .* Solum only shows them\.$/);
    // Refused once, and not once more when Solum puts back what was there.
    await expect(hub.commitWrite(await propose("mem0/new.md", "wiki", "Mine"), "user", "user_direct")).rejects.toThrow(/^Pages under mem0\/ /);
    expect((await hub.read(`mem0/${other}.md`)).content).toBe("Prefers a window seat near the heron");

    const again = new MemoryHub(join(dir, "ws"));
    await again.init();
    await again.usePlugin(pluginDir);
    await again.switchSystem(kind);
    await again.rollback(revisionId, "user", "user_direct");
    await expect(again.read("02-ltm/travel.md")).rejects.toMatchObject({ code: "ENOENT" });
    expect((await again.migrate(kind, "llm-wiki", "user")).migrated).toBe(3);

    // The key is in the user's file alone.
    const files = await readdir(join(dir, "ws"), { recursive: true, withFileTypes: true });
    for (const file of files) if (file.isFile()) expect((await readFile(join(file.parentPath, file.name))).includes(KEY), file.name).toBe(false);
  });

  it("asks Mem0 to store the page verbatim, with its path and digest in the metadata", async () => {
    const pages = await store();
    await pages.write("a/b.md", "# B\r\n\n  Exactly this \n");
    expect(mem0.calls.find(({ method }) => method === "POST")).toMatchObject({
      path: "/memories", key: KEY,
      body: { infer: false, user_id: "solum", messages: [{ role: "user", content: "# B\r\n\n  Exactly this \n" }],
        metadata: { solum_path: "a/b.md", solum_sha256: createHash("sha256").update("# B\r\n\n  Exactly this \n").digest("hex") } },
    });
    const [{ id }] = mem0.page("a/b.md");
    mem0.page("a/b.md")[0].metadata.color = "green";
    await pages.write("a/b.md", "Next");
    expect(mem0.page("a/b.md")).toMatchObject([{ id, memory: "Next", metadata: { color: "green", solum_sha256: createHash("sha256").update("Next").digest("hex") } }]);
    // The same text again is no change, so nothing is embedded for it.
    const before = mem0.calls.length;
    await pages.write("a/b.md", "Next");
    expect(mem0.calls.slice(before).map(({ method }) => method)).toEqual(["GET"]);
    // No model takes an empty text, so a stand-in is stored and the page still reads as empty.
    await pages.write("a/b.md", "");
    expect(await pages.read("a/b.md")).toBe("");
    mem0.page("a/b.md")[0].memory = "Written by another agent";
    expect(await pages.read("a/b.md")).toBe("Written by another agent");
    expect(new Date((await pages.updatedAt!("a/b.md"))!).toISOString()).toBe(new Date(mem0.page("a/b.md")[0].updated_at).toISOString());
  });

  it("fails and leaves what was there when a page is too long for the model", async () => {
    const pages = await store();
    await pages.write("long.md", "Short");
    const long = "x".repeat(8193);
    expect(await failure(pages.write("long.md", long))).toMatch(/did not store long\.md\. .*too long/);
    expect(await failure(pages.write("new.md", long))).toMatch(/did not store new\.md\. .*too long/);
    expect(await pages.read("long.md")).toBe("Short");
    expect(await pages.list()).toEqual(["long.md"]);
    await pages.write("long.md", "x".repeat(8192));
    expect((await pages.read("long.md"))!.length).toBe(8192);
  });

  it("fails and takes it back when the server cuts or rewrites a page", async () => {
    const pages = await store();
    await pages.write("a.md", "Before");
    mem0.keeps = (text) => text.slice(0, 10);
    expect(await failure(pages.write("b.md", "A page that is cut"))).toContain("did not keep the text exactly");
    expect(mem0.page("b.md")).toEqual([]);
    expect(await failure(pages.write("a.md", "A page that is cut"))).toContain("The page is as it was before.");
    expect(await pages.read("a.md")).toBe("Before");
    mem0.keeps = (text) => text.trim();
    expect(await failure(pages.write("a.md", "After\n"))).toContain("The page is as it was before.");
    // The old page does not survive this one either, and that is said.
    mem0.keeps = () => "A";
    expect(await failure(pages.write("a.md", "After"))).toContain("what is in Mem0 now is damaged");
  });

  it("shows memories without a path as pages that cannot be changed", async () => {
    const pages = await store();
    const theirs = mem0.add("Likes tea");
    const strange = ["../x.md", "mem0/x.md", ".solum-meta/state.md", "a//b.md", "note.txt", 7].map((path) => mem0.add("Strange path", { metadata: { solum_path: path } }));
    const copied = mem0.add("Path without its run", { metadata: { solum_path: "a.md" } });
    mem0.add("Of another user", { user_id: "ana" });
    const old = mem0.add("Forgotten by Mem0", { expiration_date: "2026-01-01" });
    expect((await pages.list()).sort()).toEqual([theirs, ...strange, copied].map(({ id }) => `mem0/${id}.md`).sort());
    expect(await pages.read(`mem0/${theirs.id}.md`)).toBe("Likes tea");
    expect(await pages.read(`mem0/${old.id}.md`)).toBeNull();
    expect(await pages.read(`mem0/${mem0.memories.find(({ user_id }) => user_id === "ana")!.id}.md`)).toBeNull();
    expect(await pages.read(`mem0/${randomUUID()}.md`)).toBeNull();
    expect(await pages.read("a.md")).toBeNull();
    // A page of Solum stays one, whatever date somebody has put on it.
    await pages.write("own.md", "Still here");
    mem0.page("own.md")[0].expiration_date = "2026-01-01";
    expect(await pages.list()).toContain("own.md");
    expect(await pages.read("own.md")).toBe("Still here");
    const before = JSON.stringify(mem0.memories);
    expect(await failure(pages.write(`mem0/${theirs.id}.md`, "Mine"))).toContain("only shows them");
    expect(await failure(pages.write("mem0/new.md", "Mine"))).toContain("only shows them");
    expect(await failure(pages.remove(`mem0/${theirs.id}.md`))).toContain("only shows them");
    await pages.remove(`mem0/${randomUUID()}.md`);
    expect(await failure(pages.write("../out.md", "Mine"))).toContain("Not a page path");
    expect(JSON.stringify(mem0.memories)).toBe(before);
  });

  it("keeps the oldest of two memories with one path as the page, shows the other and changes neither", async () => {
    const pages = await store();
    await pages.write("a.md", "First");
    const [first] = mem0.page("a.md"), second = mem0.add("Second", { run_id: first.run_id, metadata: { ...first.metadata } });
    expect(await pages.list()).toEqual(["a.md", `mem0/${second.id}.md`]);
    expect(await pages.read("a.md")).toBe("First");
    expect(await pages.read(`mem0/${second.id}.md`)).toBe("Second");
    expect(await pages.read(`mem0/${first.id}.md`)).toBeNull();
    for (const work of [pages.write("a.md", "Third"), pages.remove("a.md")]) {
      const message = await failure(work);
      expect(message).toContain("Several memories");
      expect(message).toContain(second.id);
    }
    expect(mem0.page("a.md").map(({ memory }) => memory)).toEqual(["First", "Second"]);
  });

  it("does not list what may not be all, and does not write past that point", async () => {
    const pages = await store();
    for (let i = 0; i < 998; i++) mem0.add(`Memory ${i}`);
    expect((await pages.list()).length).toBe(998);
    await pages.write("last.md", "Fits");
    expect((await pages.list()).length).toBe(999);
    expect(await failure(pages.write("more.md", "Too many"))).toContain("Solum could not list more. more.md was not stored.");
    await pages.write("last.md", "Can still change");
    mem0.add("By another agent");
    expect(await failure(pages.list())).toContain("1000 memories or more");
    expect(await pages.read("last.md")).toBe("Can still change");
  });

  it("counts a page as stored when the connection breaks after that, and says when it cannot know", async () => {
    const pages = await store();
    mem0.stored = (_, response) => { response.destroy(); };
    await pages.write("a.md", "One");
    await pages.write("a.md", "Two");
    await pages.remove("a.md");
    expect(mem0.memories).toEqual([]);

    mem0.stored = undefined;
    await pages.write("a.md", "One");
    mem0.instead = ({ method }, response) => method !== "GET" && !!response.destroy();
    expect(await failure(pages.write("a.md", "Two"))).toMatch(/not known whether Mem0 still stores a\.md.*broke off/);
    // Something in front of the server gave up on it. The server may still be at work.
    mem0.instead = ({ method }, response) => method !== "GET" && !!response.writeHead(504, { "content-type": "text/html" }).end("<h1>Gateway Timeout</h1>");
    expect(await failure(pages.write("b.md", "Two"))).toMatch(/not known whether Mem0 still stores b\.md.*\(504\)/);
    expect(await failure(pages.remove("a.md"))).toMatch(/not known whether Mem0 deleted a\.md/);
    mem0.instead = undefined;
    expect(await pages.read("a.md")).toBe("One");
  }, 30_000);

  it("gives up on a server that does not answer, also in the middle of a write", async () => {
    const pages = await store();
    await pages.write("a.md", "One");
    const real = AbortSignal.timeout.bind(AbortSignal), limits: number[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => { limits.push(ms); return real(Math.min(ms, 150)); });
    let dead = false;
    mem0.instead = ({ method }) => dead ||= method === "PUT";
    expect(await failure(pages.write("a.md", "Two"))).toMatch(/not known whether Mem0 stored a\.md.*no answer for 240 seconds/);
    expect(await failure(pages.read("a.md"))).toContain("no answer for 9 seconds");
    expect(await failure(pages.list())).toContain("no answer for 9 seconds");
    expect(limits).toEqual([60_000, 240_000, 60_000, 9_000, 9_000]);
    mem0.instead = undefined;
    expect(await pages.read("a.md")).toBe("One");
  });

  it("never overwrites or removes what another program stores at the same moment, not even to undo its own write", async () => {
    const hub = new MemoryHub(join(dir, "ws"));
    await hub.init();
    const kind = await hub.usePlugin(pluginDir);
    await hub.switchSystem(kind);
    const commit = async (content: string) => hub.commitWrite((await hub.proposeWrite({
      path: "a.md", layer: "wiki", content, mode: "replace", provenance: "user_direct",
      baseRevision: (await hub.status()).currentRevision, authorModel: "test", evidenceRefs: [],
    })).id, "user", "user_direct");

    // Two create the page at once. This one sees both and gives way.
    mem0.stored = ({ method, body }) => {
      if (method === "POST") mem0.add("Theirs", { run_id: body!.run_id, metadata: { solum_path: "a.md", solum_write: "theirs" } });
    };
    await expect(commit("Mine")).rejects.toThrow("Another program stored a page there at the same moment.");
    mem0.stored = undefined;
    expect(mem0.page("a.md").map(({ memory }) => memory)).toEqual(["Theirs"]);

    // Another agent changes the text through Mem0, which leaves the metadata as it is.
    let edits = 0;
    mem0.stored = ({ method }) => { if (method === "PUT" && !edits++) mem0.page("a.md")[0].memory = "Edited by them"; };
    await expect(commit("Mine")).rejects.toThrow("Another program changed a.md at the same moment");
    mem0.stored = undefined;
    expect(edits).toBe(1);
    expect((await hub.read("a.md")).content).toBe("Edited by them");

    // Or while the model refuses this one's text.
    mem0.instead = ({ method }) => {
      if (method === "PUT") mem0.page("a.md")[0].memory = "Edited again";
      return false;
    };
    await expect(commit("x".repeat(9000))).rejects.toThrow("too long");
    mem0.instead = undefined;
    expect((await hub.read("a.md")).content).toBe("Edited again");

    // Afterwards, a change that has seen that text goes through.
    await commit("Mine");
    expect((await hub.read("a.md")).content).toBe("Mine");

    // Two of Solum's own processes create the page at once: at most one says that it did.
    const [one, two] = [await store(), await store()];
    const done = await Promise.allSettled([one.write("both.md", "One"), two.write("both.md", "Two")]);
    const kept = mem0.page("both.md").map(({ memory }) => memory);
    expect(kept).toEqual(done.flatMap(({ status }, i) => (status === "fulfilled" ? [["One", "Two"][i]] : [])));
    expect(kept.length).toBeLessThan(2);
  });

  it("does not follow the server to another address", async () => {
    const reached: string[] = [];
    const elsewhere = createServer((request, response) => { reached.push(request.url!); response.end("{}"); });
    const target = await listen(elsewhere);
    try {
      const pages = await store();
      await pages.write("a.md", "One");
      for (const status of [301, 302, 303, 307, 308]) {
        mem0.instead = (_, response) => !!response.writeHead(status, { location: `${target}/memories` }).end();
        for (const work of [() => pages.read("a.md"), () => pages.write("a.md", "Two"), () => pages.search!("One", { limit: 3 })]) {
          expect(await failure(work())).toContain("does not follow");
        }
      }
      expect(reached).toEqual([]);
    } finally {
      await close(elsewhere);
    }
  });

  it("refuses a server that would ignore what it is asked", async () => {
    const whole = JSON.stringify(mem0.openapi);
    for (const older of [
      (api: any) => api.paths["/memories"].get.parameters.splice(3), (api: any) => delete api.components.schemas.MemoryCreate.properties.infer,
      (api: any) => delete api.components.schemas.MemoryUpdate, (api: any) => delete api.paths,
    ]) {
      older(mem0.openapi = JSON.parse(whole));
      const pages = await store();
      expect(await failure(pages.write("a.md", "One"))).toContain("too old");
      expect(await failure(pages.list())).toContain("too old");
    }
    expect(mem0.memories).toEqual([]);
    expect(mem0.calls.every(({ path }) => path === "/openapi.json")).toBe(true);
  });

  it("says what is wrong with the key or the server without repeating either", async () => {
    await configure({ key: "m0sk_wrong" });
    expect(await failure((await store()).list())).toBe("The Mem0 server refused the key in server.json.");
    await configure({});
    const pages = await store();
    mem0.instead = (_, response) => !!response.end("<html>");
    expect(await failure(pages.list())).toContain("not a Mem0 server");
    mem0.instead = undefined;
    const hub = new MemoryHub(join(dir, "ws"));
    await hub.init();
    await hub.switchSystem(await hub.usePlugin(pluginDir));
    await pages.list();
    mem0.instead = (_, response) => !!response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ results: [{ id: "../../reset", memory: "x" }] }));
    expect(await failure(pages.list())).toContain("does not understand");
    await close(mem0.server);
    await pages.list().catch(() => {}); // over the connection that was still open
    expect(await failure(pages.write("a.md", "One"))).toContain("cannot be reached (ECONNREFUSED)");
    expect(await hub.status()).toMatchObject({ name: "Mem0", problem: "The Mem0 server cannot be reached (ECONNREFUSED)." });
    expect(await failure(hub.usePlugin(pluginDir))).toContain("cannot be reached (ECONNREFUSED)");
  });

  it("takes the address and the key only from a private file, and only for https or this computer", async () => {
    for (const [change, reason] of [
      [{ address: "http://mem0.example" }, "must begin with https://"], [{ address: "http://127.0.0.1.example:8888" }, "must begin with https://"],
      [{ address: "ftp://localhost" }, "must begin with https://"], [{ address: "localhost" }, "must look like"], [{ address: undefined }, "must look like"],
      [{ address: "https://ana:secret@mem0.example" }, "an address alone"], [{ address: "https://mem0.example/?key=secret" }, "an address alone"],
      [{ address: "https://api.mem0.ai" }, "hosted Mem0"], [{ key: `${KEY}\n` }, '"key"'], [{ key: 7 }, '"key"'], [{ user: "two words" }, '"user"'],
    ] as const) {
      await configure(change);
      const message = await failure(store());
      expect(message).toContain(reason);
      expect(message).not.toMatch(/secret|example/);
    }
    for (const fine of ["https://mem0.example/sub/", "http://localhost:8888", "http://[::1]:8888"]) {
      await configure({ address: fine });
      await store();
    }
    await writeFile(join(pluginDir, "server.json"), `{ "key": "${KEY}", `);
    expect(await failure(store())).toBe("server.json is not valid JSON.");
    if (process.platform !== "win32") {
      for (const mode of [0o644, 0o640, 0o604]) {
        await configure({}, mode);
        expect(await failure(store())).toContain("chmod 600");
      }
    }
    await rm(join(pluginDir, "server.json"));
    expect(await failure(store())).toContain("There is no server.json");
    // The repository never takes it in.
    expect(await readFile(join(example, ".gitignore"), "utf8")).toBe("server.json\n");
    expect(mem0.calls).toEqual([]);
  });
});
