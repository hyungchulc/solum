import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { AGENT_FILE_LIMITS, beginIncognito, INBOX_LIMITS, TAILSCALE_APP, updateSettings, type PermissionList, type PermissionLogEntry, type TakenBack } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { liveActivity } from "./activity.js";
import { INBOX_SERVER_LIMITS } from "./inboxServer.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let workspaceDir: string, ctx: SolumContext, server: http.Server, port: number;
const freePort = () => new Promise<number>((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); }); });

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-inbox-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = await freePort();
});
afterEach(async () => {
  vi.unstubAllEnvs(); vi.restoreAllMocks();
  await (ctx.inbox.setDoor({ url: "", funnel: undefined }), ctx.inboxServer.close());
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true, maxRetries: 10 });
});

/** The app. */
async function app(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/inbox${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey, ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() as any };
}
const ok = async (...args: Parameters<typeof app>) => { const { status, data } = await app(...args); expect(status, JSON.stringify(data)).toBe(200); return data; };
/** Anybody outside. `fetch` would not let a test choose every header. */
function outside(method: string, route: string, { token, body, headers = {} }: { token?: string; body?: unknown; headers?: http.OutgoingHttpHeaders } = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; data: any }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: route, agent: false, headers: { Host: "my-mac.tail1234.ts.net", ...(token && { Authorization: `Bearer ${token}` }), ...headers } }, (res) => {
      let raw = ""; res.setEncoding("utf8").on("data", (chunk) => { raw += chunk; }).on("end", () => resolve({ status: res.statusCode!, headers: res.headers, data: raw ? JSON.parse(raw) : undefined }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
  });
}
/** Exactly these bytes, and all that comes back until the connection ends. */
const bytes = (...parts: (string | Buffer)[]) => new Promise<string>((resolve) => {
  let heard = ""; const socket = net.connect(port, "127.0.0.1").on("data", (chunk) => { heard += chunk; }).on("error", () => {}).on("close", () => resolve(heard));
  socket.write(Buffer.concat(parts.map((part) => Buffer.from(part as string))));
});
const open = (url = "") => ok("PATCH", "", { enabled: true, port, url });
const connect = async (kind = "pickle", name = "Pickle") => await ok("POST", "/agents", { kind, name }) as { id: string; token: string };
const give = async (id: string, text: string, key: string = crypto.randomUUID()) => (await ok("POST", `/agents/${id}/tasks`, { text, key })).agents.find((agent: any) => agent.id === id).tasks[0];

/** Does what the text for Pickle says: looks how many tasks wait, and only then does the work. */
async function poll(token: string, work: (task: any, say: (text: string) => Promise<number>) => Promise<string>) {
  if (!(await outside("GET", "/v1/inbox/count", { token })).data.count) return 0;
  const { data: { task } } = await outside("POST", "/v1/inbox/claim", { token, body: { key: crypto.randomUUID() } });
  const text = await work(task, async (text) => (await outside("POST", "/v1/inbox/progress", { token, body: { claim: task.claim, text, key: crypto.randomUUID() } })).status);
  return (await outside("POST", "/v1/inbox/reply", { token, body: { claim: task.claim, text, status: "done", key: crypto.randomUUID() } })).status;
}

describe("the inbox for agents outside", () => {
  it("brings a task to an agent that asks for it, and its answer back", async () => {
    await open();
    const { id, token } = await connect();
    expect(await poll(token, async () => "never")).toBe(0);
    await give(id, "냉면집 예약해 줘\n금요일 7시");
    const status = await poll(token, async (task, say) => {
      expect(task).toMatchObject({ text: "냉면집 예약해 줘\n금요일 7시", attempt: 1, notice: expect.stringContaining("wait for a yes") });
      expect(await say("전화하는 중")).toBe(200);
      expect((await ok("GET", "")).agents[0].tasks[0]).toMatchObject({ state: "claimed", notes: [{ text: "전화하는 중" }] });
      return "예약했어요";
    });
    expect(status).toBe(200);
    const { agents: [agent] } = await ok("GET", "");
    expect(agent).toMatchObject({ lastRoute: "http", waiting: 0, claimed: 0, tasks: [{ state: "done", answer: { text: "예약했어요", status: "done" } }] });
    expect(Date.now() - Date.parse(agent.lastSeenAt)).toBeLessThan(10_000);
    expect((await outside("GET", `/v1/inbox/result?task=${agent.tasks[0].id}`, { token })).data).toMatchObject({ state: "done", answer: { text: "예약했어요" } });
    const { entries } = await (await fetch(`http://127.0.0.1:${ctx.port}/api/sent?usedFor=agent_task`)).json() as any;
    expect(entries).toMatchObject([{ name: "Pickle", status: "ok", place: { at: "host" } }]);
  });

  it("takes files with an answer over HTTP and MCP, and saves one only when the user presses", async () => {
    await open();
    const { id, token } = await connect("other", "Mine"), big = Buffer.alloc(AGENT_FILE_LIMITS.each - 1, "a"), file = (name: string, bytes: Buffer) => ({ name, contentBase64: bytes.toString("base64") });
    const claim = async () => { await give(id, "Make a table"); return (await outside("POST", "/v1/inbox/claim", { token, body: {} })).data.task.claim as string; };
    const first = await claim(), reply = (body: object) => outside("POST", "/v1/inbox/reply", { token, body: { claim: first, text: "Here", status: "done", ...body } });
    expect([(await reply({ files: "x" })).status, (await reply({ files: [{ name: "a" }] })).status]).toEqual([400, 400]);
    expect(await reply({ files: [file("a.bin", Buffer.from([0, 1]))] })).toMatchObject({ status: 400, data: { code: "invalid", error: expect.stringContaining("Nothing was taken") } });
    expect(await reply({ files: [file("a.txt", big), file("b.txt", big)] })).toMatchObject({ status: 200, data: { replayed: false } });
    // Only the answer may be that long.
    expect((await outside("POST", "/v1/inbox/progress", { token, body: { claim: first, text: "x".repeat(INBOX_SERVER_LIMITS.body) } })).status).toBe(413);
    expect((await outside("POST", "/v1/inbox/reply", { token, headers: { "Content-Length": INBOX_SERVER_LIMITS.withFiles + 1 }, body: "{" }).catch(() => ({ status: 413 }))).status).toBe(413);
    const second = await claim(), call = (name: string, args: object) => outside("POST", "/mcp", { token, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
    expect((await call("inbox_reply", { claim: second, text: "Here", status: "done", files: [file("run.sh", Buffer.from("#!/bin/sh"))] })).data.result.isError).toBe(false);
    const { agents: [{ tasks: [mcp, http] }] } = await ok("GET", "");
    expect([http.answer.files, mcp.answer.files]).toMatchObject([[{ name: "a.txt", type: "text/plain" }, { name: "b.txt" }], [{ name: "run.sh.txt", size: 9 }]]);
    expect(JSON.stringify([http, mcp]).length).toBeLessThan(5_000);
    expect(ctx.db.listAttachments()).toEqual([]);
    const { record, agents } = await ok("POST", `/files/${mcp.answer.files[0].id}/save`);
    expect([ctx.db.getRecord(record)!.provenance, agents[0].tasks[0].answer.files[0].savedAs]).toEqual(["agent_service", record]);
    expect((await app("POST", "/files/gone/save")).status).toBe(404);
    beginIncognito(ctx.db, true);
    expect((await app("POST", `/files/${http.answer.files[0].id}/save`)).status).toBe(409);
  });

  it("tells an agent that its token has come to its end, and nobody else, and one press lets it in again", async () => {
    await open();
    expect((await app("POST", "/agents", { kind: "other", name: "Mine", days: 5 })).status).toBe(400);
    const { id, token } = await ok("POST", "/agents", { kind: "other", name: "Mine", days: 30, icon: "rabbit" });
    expect((await outside("GET", "/v1/inbox/count", { token })).status).toBe(200);
    ctx.db.sqlite.prepare("UPDATE inbox_agents SET token_ends_at = ?").run(Date.now() - 1);
    for (const [method, route] of [["GET", "/v1/inbox/count"], ["POST", "/mcp"], ["GET", "/nothing"]] as const) {
      expect(await outside(method, route, { token })).toMatchObject({ status: 401, data: { code: "token_expired", error: expect.stringContaining("new token") }, headers: { "www-authenticate": expect.stringContaining("expired") } });
    }
    expect((await outside("GET", "/v1/inbox/count", { token: token.slice(0, -1) + "_" })).data).toEqual({ error: "This needs a good token." });
    const { agents: [agent], door } = await ok("GET", "");
    expect([agent, door.refused]).toMatchObject([{ token: "expired", tokenDays: 30, icon: "rabbit" }, 1]);
    const next = await ok("POST", `/agents/${id}/token`);
    expect([(await outside("GET", "/v1/inbox/count", { token: next.token })).status, (await outside("GET", "/v1/inbox/count", { token })).data.code]).toEqual([200, undefined]);
    expect(next.agents[0].token).toBe("active");
    expect((await ok("POST", `/agents/${id}/token`, { days: 0 })).agents[0]).not.toHaveProperty("tokenEndsAt");
    expect((await ok("PATCH", `/agents/${id}`, { icon: "" })).agents[0]).not.toHaveProperty("icon");
    expect([(await app("PATCH", `/agents/${id}`, {})).status, (await app("PATCH", `/agents/${id}`, { icon: "https://example.com/a.png" })).status]).toEqual([400, 400]);
  });

  it("is closed until the user opens it, and closes at once", async () => {
    const { token } = await connect();
    expect((await ok("GET", "")).door).toEqual({ enabled: false, open: false, agentsOff: false, port: 47823, url: "", refused: 0 });
    await expect(outside("GET", "/v1/inbox/count", { token })).rejects.toThrow(/ECONNREFUSED/);
    expect((await open()).door).toMatchObject({ enabled: true, open: true, port });
    expect((await outside("GET", "/v1/inbox/count", { token })).status).toBe(200);
    // The switch for every agent counts here too.
    updateSettings(ctx.db, { connections: { mcpServerEnabled: false } });
    expect([(await outside("GET", "/v1/inbox/count", { token })).status, (await outside("POST", "/mcp", { token, body: {} })).status, (await outside("GET", "/v1/inbox/count")).status]).toEqual([403, 403, 401]);
    expect((await ok("GET", "")).door).toMatchObject({ open: true, agentsOff: true });
    updateSettings(ctx.db, { connections: { mcpServerEnabled: true } });
    // A request whose body is still on its way when the user closes it.
    const task = await give((await ok("GET", "")).agents[0].id, "Later");
    const slow = net.connect(port, "127.0.0.1"), gone = new Promise((resolve) => slow.on("close", resolve).on("error", () => {}));
    slow.write(`POST /v1/inbox/claim HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${token}\r\nContent-Length: 2\r\n\r\n{`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await ok("PATCH", "", { enabled: false });
    await gone;
    await expect(outside("GET", "/v1/inbox/count", { token })).rejects.toThrow(/ECONNREFUSED/);
    expect(ctx.inbox.task(task.id)).toMatchObject({ state: "waiting", claims: 0 });
  });

  /** Another solumd on the same workspace, after the one of this test has stopped or been killed. */
  async function nextStart(before: (next: SolumContext) => void | Promise<void> = () => {}, then: (next: SolumContext) => Promise<void> = async () => {}) {
    const next = await createSolumContext({ workspaceDir, port: 0 });
    try { await before(next); await next.inboxServer.start(); await then(next); } finally { await next.inboxServer.close(); next.db.close(); }
  }
  const count = async (token: string) => (await outside("GET", "/v1/inbox/count", { token }).catch(() => ({ status: 0 }))).status;

  it("opens again what the user has opened when solumd starts again, and nothing after they have closed it", async () => {
    await open();
    const { token } = await connect();
    expect((await ok("GET", "")).door).not.toHaveProperty("approved");
    await ctx.inboxServer.close();
    // Before solumd starts it, it is closed. The program behind an MCP client opens the same workspace and never does.
    await nextStart((next) => expect(next.inboxServer.status()).toMatchObject({ enabled: true, open: false }), async (next) => {
      expect(next.inboxServer.status()).toMatchObject({ enabled: true, open: true, port }); expect(await count(token)).toBe(200);
      // Closed from the first moment on, also when solumd is killed before that is done.
      const closing = next.inboxServer.change({ enabled: false });
      expect(next.inbox.door().approved).toBeUndefined();
      await closing;
    });
    await nextStart(undefined, async (next) => {
      expect(next.inboxServer.status()).toMatchObject({ enabled: false, open: false }); expect(await count(token)).toBe(0);
      // Without the exact port and the address that were shown, nothing opens.
      expect(() => next.inboxServer.change({ enabled: true, port })).toThrow(/only with the exact port and address/);
      expect(() => next.inboxServer.change({ enabled: true, port: 80, url: "" })).toThrow(/Choose a port/);
      await next.inboxServer.change({ enabled: true, port, url: "" }); expect(await count(token)).toBe(200);
    });
  });

  it.each([
    ["no press is written down", { approved: undefined }], ["it was opened in another workspace", { approved: { workspace: "other" } }],
    ["the port is another one", { approved: { port: 1024 } }], ["the address is another one", { approved: { url: "https://other.example.com" } }],
  ])("opens nothing at a start when %s", async (_why, { approved }) => {
    await open();
    const { token } = await connect();
    await ctx.inboxServer.close();
    await nextStart((next) => { const door = next.inbox.door(); next.inbox.setDoor({ approved: approved && { ...door.approved!, ...approved } }); }, async (next) => {
      expect(next.inbox.door()).toMatchObject({ enabled: false }); expect(next.inbox.door().approved).toBeUndefined();
      expect(next.inboxServer.status()).toMatchObject({ open: false }); expect(await count(token)).toBe(0);
    });
  });

  it("says why it could not open again, and does so at the next start", async () => {
    await open();
    const { token } = await connect();
    await ctx.inboxServer.close();
    const taken = net.createServer().listen(port, "127.0.0.1"); await new Promise((resolve) => taken.on("listening", resolve));
    try { await nextStart(undefined, async (next) => expect(next.inboxServer.status()).toMatchObject({ enabled: true, open: false, problem: { error: expect.stringMatching(/Another program uses port/) } })); }
    finally { await new Promise((resolve) => taken.close(resolve)); }
    await nextStart(undefined, async () => expect(await count(token)).toBe(200));
  });

  it("lets a close that comes in while it opens again win, and takes an end of solumd then for no close", async () => {
    await open();
    const { token } = await connect();
    await ctx.inboxServer.close();
    const next = await createSolumContext({ workspaceDir, port: 0 });
    try { await Promise.all([next.inboxServer.start(), next.inboxServer.close()]); expect(next.inbox.door()).toMatchObject({ enabled: true, approved: { port } }); } finally { next.db.close(); }
    await nextStart(undefined, async (other) => expect(other.inboxServer.status().open).toBe(true));
    const last = await createSolumContext({ workspaceDir, port: 0 });
    try {
      await Promise.all([last.inboxServer.start(), last.inboxServer.change({ enabled: false })]);
      expect(last.inboxServer.status()).toMatchObject({ enabled: false, open: false }); expect(last.inbox.door().approved).toBeUndefined(); expect(await count(token)).toBe(0);
    } finally { await last.inboxServer.close(); last.db.close(); }
  });

  it("opens and checks only with the header of this exact workspace, and closes with a plain press", async () => {
    await open(); await ok("PATCH", "", { enabled: false });
    // Another workspace, no workspace header, or no request header opens and checks nothing.
    expect((await app("PATCH", "", { enabled: true, port, url: "" }, { "X-Solum-Workspace": "another" })).status).toBe(409);
    const bare = await fetch(`http://127.0.0.1:${ctx.port}/api/inbox`, { method: "PATCH", headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, body: JSON.stringify({ enabled: true, port, url: "" }) });
    expect(bare.status).toBe(409);
    expect((await app("PATCH", "", { enabled: true, port, url: "" }, { "X-Solum-Request": "" })).status).toBe(403);
    expect((await app("POST", "/check", {}, { "X-Solum-Workspace": "another" })).status).toBe(409);
    expect((await app("POST", "/check", {}, { "X-Solum-Request": "" })).status).toBe(403);
    expect(ctx.inboxServer.status()).toMatchObject({ enabled: false, open: false });
    // Without the address in the opening press, nothing opens either.
    expect((await app("PATCH", "", { enabled: true, port })).data.text.key).toBe("The inbox opens only with the exact port and address that you were shown. Look at them again and say yes.");
    expect(ctx.inboxServer.status()).toMatchObject({ enabled: false, open: false });
    // The exact press opens it, and closing it always works.
    expect((await ok("PATCH", "", { enabled: true, port, url: "" })).door).toMatchObject({ enabled: true, open: true, port });
    expect((await app("POST", "/check")).status).toBe(400);
    expect((await ok("PATCH", "", { enabled: false })).door).toMatchObject({ enabled: false, open: false });
  });

  it("keeps the open port when another one cannot be used, and refuses the one of the app", async () => {
    await open();
    const { token } = await connect(), taken = net.createServer().listen(0, "127.0.0.1"); await new Promise((resolve) => taken.on("listening", resolve));
    expect((await app("PATCH", "", { port: (taken.address() as net.AddressInfo).port, url: "" })).data.text.key).toBe("Another program uses port {port}. Choose another one.");
    // All of a change or nothing of it, also when only one part is bad.
    await ok("PATCH", "", { url: "https://mac.tail1.ts.net" });
    for (const change of [{ port: (taken.address() as net.AddressInfo).port, url: "https://other.tail1.ts.net" }, { port: 80, url: "https://other.tail1.ts.net" }, { enabled: false, url: "http://no" }]) {
      expect((await app("PATCH", "", change)).status, JSON.stringify(change)).toBeGreaterThanOrEqual(400);
      expect((await ok("GET", "")).door).toMatchObject({ open: true, enabled: true, port, url: "https://mac.tail1.ts.net" });
    }
    for (const bad of [ctx.port, 80, 47822, 70_000]) expect((await app("PATCH", "", { port: bad, url: "https://mac.tail1.ts.net" })).status, String(bad)).toBe(400);
    expect((await ok("GET", "")).door).toMatchObject({ open: true, port });
    expect((await outside("GET", "/v1/inbox/count", { token })).status).toBe(200);
    const old = port; port = await freePort();
    expect((await ok("PATCH", "", { port, url: "https://other.tail1.ts.net" })).door).toMatchObject({ open: true, port, url: "https://other.tail1.ts.net" });
    expect((await outside("GET", "/v1/inbox/count", { token })).status).toBe(200);
    port = old;
    // An address is set, and Tailscale is not here to say that nothing public leads to the old port: it keeps that port and refuses everybody.
    expect((await outside("GET", "/v1/inbox/count", { token })).status).toBe(401);
    expect((await ok("PATCH", "", { url: "" })).door).toMatchObject({ url: "" });
    await ok("GET", "/funnel");
    // It is closing just now, so one that has got as far as the queue of the port is cut off instead of refused. Nobody gets an answer either way.
    await expect(outside("GET", "/v1/inbox/count", { token })).rejects.toThrow(/ECONNREFUSED|ECONNRESET/);
    await new Promise((resolve) => taken.close(resolve));
  });

  it("takes changes one after the other, so that one of the port never opens what was closed before it", async () => {
    await open();
    const [first, last] = [await freePort(), await freePort()];
    // Opening a port takes a moment, and the others come in meanwhile.
    const { change } = ctx.inboxServer;
    let free = () => {}, asked = 0;
    const gate = new Promise<void>((resolve) => { free = resolve; });
    void (ctx.inboxServer as unknown as { oneByOne(work: () => Promise<void>): Promise<void> }).oneByOne(() => gate);
    ctx.inboxServer.change = (...given) => { if (++asked === 3) free(); return change.apply(ctx.inboxServer, given); };
    await Promise.all([ok("PATCH", "", { port: first, url: "" }), ok("PATCH", "", { enabled: false }), ok("PATCH", "", { port: last, url: "" })]);
    expect((await ok("GET", "")).door).toMatchObject({ enabled: false, open: false });
    expect([first, last]).toContain(ctx.inbox.door().port);
  });

  it("refuses a request whose body is on its way when the inbox is opened again at the same port and address", async () => {
    await open();
    const { id, token } = await connect(), task = await give(id, "Later");
    const body = JSON.stringify({ key: "k" }), slow = net.connect(port, "127.0.0.1"); let heard = "";
    const gone = new Promise((resolve) => slow.on("data", (chunk) => { heard += chunk; }).on("close", resolve));
    slow.write(`POST /v1/inbox/claim HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${token}\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 2)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    // A new press in the app is a new yes in memory, at the same port and address. What was on its way counts no more.
    await ctx.inboxServer.change({ enabled: true, port, url: "" });
    slow.write(body.slice(2)); await gone;
    expect(heard).toMatch(/^HTTP\/1\.1 503 /);
    expect(ctx.inbox.task(task.id)).toMatchObject({ state: "waiting", claims: 0 });
    // The agent asks again, and the inbox is open as the user said.
    expect((await outside("GET", "/v1/inbox/count", { token })).status).toBe(200);
  });

  /**
   * Holds the changes after the first one until `release`, so that a newer decision is accepted while an older one is still on its way.
   * Returns how to let go, and how many changes have come in since.
   */
  function holdAfterFirstChange() {
    const holder = ctx.inboxServer as unknown as { oneByOne<T>(work: () => Promise<T>): Promise<T> };
    const original = holder.oneByOne.bind(ctx.inboxServer);
    let came = 0, release!: () => void, entered!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    // Is there once the second change has taken its turn, and waits there.
    const waiting = new Promise<void>((resolve) => { entered = resolve; });
    holder.oneByOne = (work) => original(async () => { if (++came > 1) { entered(); await held; } return work(); });
    return { release, waiting, came: () => came };
  }

  it("never lets an older activation count once a newer close is accepted, also while that close is still on its way", async () => {
    await open();
    const { token } = await connect();
    expect((await outside("GET", "/v1/inbox/count", { token })).status).toBe(200);
    const { release, waiting, came } = holdAfterFirstChange();
    // An open that the user has asked for, and then a close. The close is accepted at once: from that moment the older one may not
    // open anything, at any point on its way.
    const older = ctx.inboxServer.change({ enabled: true, port, url: "" });
    const newer = ctx.inboxServer.change({ enabled: false });
    expect((await ctx.inboxServer.status()).open).toBe(false);
    await older;
    await waiting;
    expect(came()).toBe(2);
    // The older open has gone all the way, and the newer close is still waiting its turn. Nothing of the older yes counts now.
    expect((await ctx.inboxServer.status()).open).toBe(false);
    expect((await outside("GET", "/v1/inbox/count", { token })).status).toBe(503);
    release();
    await newer;
    // And after it, the inbox is closed as the user said, with no yes left to come back.
    expect((await ok("GET", "")).door).toMatchObject({ enabled: false, open: false });
    expect(await outside("GET", "/v1/inbox/count", { token }).catch(() => ({ status: 0 }))).toMatchObject({ status: 0 });
    await open();
    expect((await outside("GET", "/v1/inbox/count", { token })).status).toBe(200);
  });

  it("lets a press that came in while solumd was starting still open the inbox", async () => {
    const { token } = await connect();
    // Starting takes its turn first, and the press came in meanwhile. It is the newer decision, so it counts.
    const { release, waiting, came } = holdAfterFirstChange();
    const starting = ctx.inboxServer.start();
    const pressed = ctx.inboxServer.change({ enabled: true, port, url: "" });
    await starting;
    await waiting;
    expect(came()).toBe(2);
    release();
    await pressed;
    expect((await ok("GET", "")).door).toMatchObject({ enabled: true, open: true, port });
    expect((await outside("GET", "/v1/inbox/count", { token })).status).toBe(200);
  });

  it("does not bring back the yes of an older change that rolls back after a newer close was accepted", async () => {
    await open();
    const { token } = await connect(), taken = net.createServer().listen(await freePort(), "127.0.0.1");
    await new Promise((resolve) => taken.on("listening", resolve));
    const busy = (taken.address() as net.AddressInfo).port, { release, waiting, came } = holdAfterFirstChange();
    try {
      // An open at a port somebody else has. It gives up, and puts the inbox back the way it was.
      const older = ctx.inboxServer.change({ enabled: true, port: busy, url: "" }).catch((error: Error) => error);
      const newer = ctx.inboxServer.change({ enabled: false });
      expect(((await older) as Error).message).toMatch(/Another program uses port/);
      await waiting;
      expect(came()).toBe(2);
      // The newer close is accepted, so the way back of the older change may not leave a yes here.
      expect((await ctx.inboxServer.status()).open).toBe(false);
      expect((await outside("GET", "/v1/inbox/count", { token })).status).toBe(503);
      release();
      await newer;
      expect((await ok("GET", "")).door).toMatchObject({ enabled: false, open: false });
    } finally { await new Promise((resolve) => taken.close(resolve)); }
  });

  it("gives nothing else of Solum away, with or without a token", async () => {
    await open();
    const { id, token } = await connect(), wrong = token.slice(0, -4) + "AAAA";
    const paths = ["/", "/api/bootstrap", "/api/inbox", "/api/records", "/health", "/v1/inbox/count", "/v1/inbox/nothing", "/mcp", "/index.html", "/v1/inbox/count/../../../api/records", "//x/v1/inbox/count", "/%2e%2e/api/records"];
    const answers = await Promise.all(paths.flatMap((route) => [undefined, wrong].map((token) => outside("GET", route, { token }))));
    // The same for everything, so that it says nothing about what is there.
    expect(new Set(answers.map(({ status, data, headers: { date: _, ...headers } }) => JSON.stringify([status, data, headers]))).size).toBe(1);
    expect(answers[0]).toMatchObject({ status: 401, headers: { "www-authenticate": "Bearer", connection: "close" } });
    for (const route of paths.filter((route) => !["/v1/inbox/count", "/mcp"].includes(route))) expect((await outside("GET", route, { token })).status, route).toBe(404);
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) expect((await outside(method, "/v1/inbox/count", { token })).status, method).toBe(405);
    expect((await outside("GET", "/mcp", { token })).status).toBe(405);
    // Nor through the address, a cookie or another scheme.
    for (const headers of [{ Cookie: `token=${token}` }, { Authorization: `Basic ${token}` }, { Authorization: token }]) expect((await outside("GET", `/v1/inbox/count?token=${token}`, { headers })).status).toBe(401);
    // A browser gets nothing, also with the token.
    for (const headers of [{ Origin: "https://evil.example" }, { Origin: "null" }, { Origin: "tauri://localhost" }, { "Sec-Fetch-Site": "none" }]) {
      const answer = await outside("GET", "/v1/inbox/count", { token, headers });
      expect([answer.status, Object.keys(answer.headers).filter((name) => /access-control|cookie/.test(name))]).toEqual([403, []]);
    }
    await ok("POST", `/agents/${id}/revoke`);
    expect((await outside("GET", "/v1/inbox/count", { token })).data).toEqual(answers[0]!.data);
    expect((await ok("GET", "")).door.refused).toBeGreaterThan(20);
    // And the app has none of the paths of the inbox.
    expect((await fetch(`http://127.0.0.1:${ctx.port}/v1/inbox/count`, { headers: { Authorization: `Bearer ${token}` } })).status).toBe(404);
  });

  it("refuses from the next request on after a revoke, also for a claim that is open or a request that is on its way", async () => {
    await open();
    const { id, token } = await connect();
    await give(id, "Pay the rent");
    const { data: { task } } = await outside("POST", "/v1/inbox/claim", { token });
    const body = JSON.stringify({ claim: task.claim, text: "Paid", status: "done" }), slow = net.connect(port, "127.0.0.1"); let heard = "";
    const gone = new Promise((resolve) => slow.on("data", (chunk) => { heard += chunk; }).on("close", resolve));
    slow.write(`POST /v1/inbox/reply HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${token}\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 5)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const { agents: [agent] } = await ok("POST", `/agents/${id}/revoke`);
    slow.write(body.slice(5)); await gone;
    expect(heard).toMatch(/^HTTP\/1\.1 401 /);
    expect(agent).toMatchObject({ token: "revoked", tasks: [{ state: "cancelled", reason: "revoked", late: [] }] });
    expect((await outside("POST", "/v1/inbox/progress", { token, body: { claim: task.claim, text: "x" } })).status).toBe(401);
    // A new token lets the agent in again, and the task stays cancelled.
    const next = await ok("POST", `/agents/${id}/token`);
    expect((await outside("GET", "/v1/inbox/count", { token: next.token })).data).toEqual({ count: 0 });
    expect((await outside("POST", "/v1/inbox/reply", { token: next.token, body })).status).toBe(409);
    expect((await ok("GET", "")).agents[0].tasks[0]).toMatchObject({ state: "cancelled", late: [{ text: "Paid" }] });
  });

  it("carries out one request of a connection, so that no claim is lost behind the first", async () => {
    await open();
    const { id, token } = await connect(); for (const text of ["One", "Two", "Three"]) await give(id, text);
    const claim = `POST /v1/inbox/claim HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${token}\r\nContent-Length: 2\r\n\r\n{}`;
    expect((await bytes(claim.repeat(3))).match(/"claim"/g)).toHaveLength(1);
    expect((await ok("GET", "")).agents[0]).toMatchObject({ waiting: 2, claimed: 1 });
    const { entries } = await (await fetch(`http://127.0.0.1:${ctx.port}/api/sent?usedFor=agent_task`)).json() as any;
    expect(entries).toHaveLength(1);
  });

  it("does not take an answer whose text is broken, because there is only one", async () => {
    await open();
    const { id, token } = await connect(), task = await give(id, "Write to me");
    const { data: { task: { claim } } } = await outside("POST", "/v1/inbox/claim", { token });
    const reply = (text: Buffer) => { const body = Buffer.concat([Buffer.from(`{"claim":"${claim}","status":"done","text":"`), text, Buffer.from('"}')]); return bytes(`POST /v1/inbox/reply HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${token}\r\nContent-Length: ${body.length}\r\n\r\n`, body); };
    // "가" in EUC-KR.
    expect(await reply(Buffer.from([0xb0, 0xa1]))).toMatch(/^HTTP\/1\.1 400 [^]*not valid UTF-8/);
    expect(await reply(Buffer.from("가"))).toMatch(/^HTTP\/1\.1 200 /);
    expect(ctx.inbox.task(task.id)).toMatchObject({ state: "done", answer: { text: "가" } });
  });

  it("refuses bodies that are too long, no JSON or of the wrong kind", async () => {
    await open();
    const { id, token } = await connect(); await give(id, "Long");
    const { data: { task: { claim } } } = await outside("POST", "/v1/inbox/claim", { token });
    const reply = (body: unknown) => outside("POST", "/v1/inbox/reply", { token, body });
    // Only an answer can have files.
    for (const [route, most] of [["reply", INBOX_SERVER_LIMITS.withFiles], ["progress", INBOX_SERVER_LIMITS.body]] as const) for (const headers of [{}, { "Transfer-Encoding": "chunked" }]) {
      expect((await outside("POST", `/v1/inbox/${route}`, { token, headers, body: "x".repeat(most + 1) })).status, route).toBe(413);
    }
    for (const bad of ["{", "[]", "3", { claim }, { claim, text: 5, status: "done" }, { claim, text: "x", status: "paid" }, { claim, text: "x" }]) expect((await reply(bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await reply({ claim: "other", text: "x", status: "done" })).data).toEqual({ error: "There is no such claim for you.", code: "not_found" });
    expect((await reply({ claim, text: "é".repeat(INBOX_LIMITS.answer + 1), status: "done" })).data.code).toBe("too_long");
    // The longest one goes through also when every character is written as an escape.
    const longest = `{"claim":"${claim}","status":"done","text":"${"\\u00e9".repeat(INBOX_LIMITS.answer)}"}`;
    expect((await reply(longest)).data).toMatchObject({ state: "done" });
    expect((await outside("GET", "/v1/inbox/count", { token, headers: { "X-Long": "x".repeat(20_000) } })).status).toBe(431);
  });

  it("slows strangers down without shutting the agent out", async () => {
    await open();
    const { token } = await connect();
    const statuses: number[] = [];
    for (let n = 0; n < INBOX_SERVER_LIMITS.wrong + 5; n++) statuses.push((await outside("GET", "/v1/inbox/count", { token: "wrong".repeat(10) })).status);
    expect([statuses.filter((status) => status === 401).length, statuses.at(-1)]).toEqual([INBOX_SERVER_LIMITS.wrong, 429]);
    expect((await outside("GET", "/v1/inbox/count", { token })).status).toBe(200);
    // Connections that say nothing take all places, and one of them has to go.
    const idle = Array.from({ length: INBOX_SERVER_LIMITS.connections + 10 }, () => net.connect(port, "127.0.0.1").on("error", () => {}));
    await Promise.all(idle.map((socket) => new Promise((resolve) => socket.on("connect", resolve))));
    expect((await outside("GET", "/v1/inbox/count", { token })).status).toBe(200);
    for (const socket of idle) socket.destroy();
    // The agent has a limit of its own.
    const mine: number[] = [];
    for (let n = 0; n < INBOX_SERVER_LIMITS.requests; n++) mine.push((await outside("GET", "/v1/inbox/count", { token })).status);
    expect([mine[0], mine.at(-1)]).toEqual([200, 429]);
    const second = await connect("muse", "Muse");
    expect((await outside("GET", "/v1/inbox/count", { token: second.token })).status).toBe(200);
    // Nor can one agent keep all places with requests that never end.
    const third = await connect("other", "Third"), held = Array.from({ length: INBOX_SERVER_LIMITS.connections }, () => net.connect(port, "127.0.0.1").on("error", () => {}));
    for (const socket of held) socket.write(`POST /v1/inbox/claim HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${third.token}\r\nContent-Length: 2\r\n\r\n{`);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect((await outside("GET", "/v1/inbox/count", { token: second.token })).status).toBe(200);
    for (const socket of held) socket.destroy();
  });

  it("offers the same over MCP and nothing more", async () => {
    await open();
    const { id, token } = await connect("muse", "Muse"), task = await give(id, "Find a florist");
    const rpc = (method: string, params?: object, headers?: http.OutgoingHttpHeaders) => outside("POST", "/mcp", { token, headers, body: { jsonrpc: "2.0", id: 1, method, params } });
    const tool = async (name: string, args: object = {}) => (await rpc("tools/call", { name, arguments: args })).data;
    const { data: { result: hello } } = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } });
    expect(hello).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, instructions: expect.stringContaining("inbox_claim") });
    expect(Object.keys(hello.capabilities)).toEqual(["tools"]);
    expect((await outside("POST", "/mcp", { token, body: { jsonrpc: "2.0", method: "notifications/initialized" } })).status).toBe(202);
    const names = (await rpc("tools/list")).data.result.tools.map(({ name }: { name: string }) => name);
    expect(names).toEqual(["inbox_count", "inbox_claim", "inbox_progress", "inbox_reply", "inbox_result", "inbox_hello", "connections_list", "connections_request", "connections_call", "memory_search", "memory_read", "memory_timeline", "memory_propose_write"]);
    for (const name of ["memory_commit_write", "memory_rollback", "db_query", "settings_get", "constructor"]) expect((await tool(name)).error.message, name).toBe("Unknown tool.");
    for (const method of ["resources/list", "resources/read", "prompts/list"]) expect((await rpc(method)).data.error.code, method).toBe(-32601);
    expect((await tool("inbox_count")).result.structuredContent).toEqual({ count: 1 });
    const { claim } = (await tool("inbox_claim", { key: "a" })).result.structuredContent.task;
    expect((await tool("inbox_progress", { claim, text: "Looking" })).result).toMatchObject({ isError: false, structuredContent: { replayed: false } });
    expect((await tool("inbox_reply", { claim, status: "done" })).error.code).toBe(-32602);
    expect((await tool("inbox_reply", { claim, text: "Found one", status: "done" })).result.structuredContent).toEqual({ task: task.id, state: "done", replayed: false });
    expect((await tool("inbox_reply", { claim, text: "Another", status: "done" })).result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining("conflict") }] });
    expect((await tool("inbox_result", { task: task.id })).result.structuredContent).toMatchObject({ state: "done", answer: { text: "Found one" } });
    // The newest revision, and a list of requests.
    const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
    expect((await rpc("server/discover", { _meta }, { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "server/discover" })).data.result).toMatchObject({ capabilities: { tools: {} }, resultType: "complete" });
    expect((await outside("POST", "/mcp", { token, body: [{ jsonrpc: "2.0", id: 1, method: "ping" }] })).status).toBe(400);
    expect((await ok("GET", "")).agents[0]).toMatchObject({ lastRoute: "mcp", tasks: [{ state: "done" }] });
  });

  it("lets one that is slow or silent hold up nobody, neither the next task of the same agent nor another agent, and says what each one waits for", async () => {
    await open();
    const slow = await connect(), quick = await connect("muse", "Muse"), ask = async (token: string) => (await outside("POST", "/v1/inbox/claim", { token, body: {} })).data.task;
    for (const [id, text] of [[slow.id, "Takes days"], [slow.id, "Short one"], [slow.id, "Later"], [quick.id, "Of another"]] as const) await give(id, text, text);
    expect((await ask(slow.token)).text).toBe("Takes days");
    ctx.db.sqlite.prepare("UPDATE inbox_tasks SET lease_until = ? WHERE state = 'claimed'").run(Date.now() - 60_000);
    for (const [token, text] of [[slow.token, "Short one"], [quick.token, "Of another"]] as const) {
      const { claim, text: got } = await ask(token);
      expect([got, (await outside("POST", "/v1/inbox/reply", { token, body: { claim, text: "Done", status: "done" } })).status]).toEqual([text, 200]);
    }
    const now = Object.fromEntries(liveActivity(ctx).items.map(({ task, status, waits }) => [task, [status, waits]]));
    expect(now).toEqual({ "Takes days": ["uncertain", undefined], Later: ["waiting", { why: "agent", name: expect.any(String), seenAt: expect.any(String) }] });
  });

  it("leaves a task with an agent that has gone silent, tells the user, and gives it to the next run only on the user's word", async () => {
    await open();
    const { id, token } = await connect(), task = await give(id, "Call the shop", "k"), ask = async (key: string) => (await outside("POST", "/v1/inbox/claim", { token, body: { key } })).data.task;
    const { claim } = await ask("first"), api = async (route: string) => (await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`)).json() as any;
    expect(await api("tray-status")).toMatchObject({ agents: true }); expect((await app("POST", `/tasks/${task.id}/again`)).status).toBe(200); expect(await ask("second")).toBeNull();
    ctx.db.sqlite.prepare("UPDATE inbox_tasks SET lease_until = ?").run(Date.now() - 60_000);
    expect([await ask("third"), (await outside("GET", "/v1/inbox/count", { token })).data]).toEqual([null, { count: 0 }]);
    expect((await ok("GET", "")).agents[0].tasks[0]).toMatchObject({ state: "silent", claims: 1 }); expect(await api("tray-status")).toMatchObject({ agents: false });
    expect(liveActivity(ctx)).toMatchObject({ running: 0, waiting: 0, attention: 1, items: [{ kind: "inbox", status: "uncertain" }] });
    // It was slow: its next word counts, and it has the task again.
    expect((await outside("POST", "/v1/inbox/progress", { token, body: { claim, text: "On hold" } })).status).toBe(200); expect(await ask("fourth")).toBeNull();
    ctx.db.sqlite.prepare("UPDATE inbox_tasks SET lease_until = ?").run(Date.now() - 60_000);
    expect(await ok("POST", `/tasks/${task.id}/again`)).toMatchObject({ again: true, agents: [{ tasks: [{ state: "waiting", claims: 1 }] }] });
    expect(await ask("fifth")).toMatchObject({ id: task.id, attempt: 2 }); expect((await app("POST", "/tasks/none/again")).status).toBe(404);
  });

  it("is the user's alone to manage: no tool of the MCP server of the app has anything to do with it", async () => {
    const response = await fetch(`http://127.0.0.1:${ctx.port}/mcp`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(JSON.stringify(await response.json())).not.toMatch(/inbox_|agentInbox/);
    for (const headers of [{ Origin: "https://evil.example" }, { "X-Solum-Workspace": "another" }] as Record<string, string>[]) expect([403, 409]).toContain((await app("POST", "/agents", { kind: "pickle", name: "X" }, headers)).status);
    expect(ctx.inbox.agents()).toEqual([]);
    const { id, token } = await connect(), task = await give(id, "Secret plan", "k");
    expect((await give(id, "Secret plan", "k")).id).toBe(task.id);
    for (const [method, route, body] of [["POST", "/agents", { kind: "robot", name: "X" }], ["POST", "/agents", { kind: "muse", name: "pickle" }], ["POST", `/agents/${id}/tasks`, { text: "x" }], ["PATCH", "", { url: "http://x" }]] as const) expect((await app(method, route, body)).status).toBe(400);
    expect((await app("POST", "/agents/none/token")).status).toBe(404);
    expect((await ok("PATCH", "", { url: "https://my-mac.tail1234.ts.net/" })).door).toMatchObject({ url: "https://my-mac.tail1234.ts.net", enabled: false });
    expect((await ok("POST", `/tasks/${task.id}/cancel`)).cancelled).toBe(true);
    expect((await ok("DELETE", `/tasks/${task.id}`)).agents[0].tasks).toEqual([]);
    const { audit } = await (await fetch(`http://127.0.0.1:${ctx.port}/api/security`)).json() as any;
    expect(audit.map(({ target }: { target: string }) => target)).toEqual(expect.arrayContaining(["let the agent Pickle (pickle) take tasks from the inbox", "a task for Pickle"]));
    expect(JSON.stringify([audit, await ok("GET", "")])).not.toContain(token);
    expect((await ok("DELETE", `/agents/${id}`)).agents).toEqual([]);
  });

  it("looks for the tunnel programs only when the user asks", async () => {
    const bin = path.join(workspaceDir, "bin"), ran = path.join(workspaceDir, "ran");
    await mkdir(bin);
    await writeFile(path.join(bin, "tailscale"), `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(ran)}, process.argv.slice(2).join(" "));console.log('{"BackendState":"NeedsLogin"}')`);
    runnable(path.join(bin, "tailscale"));
    vi.stubEnv("PATH", bin); TAILSCALE_APP.path = path.join(bin, "none");
    await ok("GET", "");
    for (const [method, route] of [["GET", "/tunnels"], ["GET", "/funnel"], ["POST", "/funnel"], ["DELETE", "/funnel"], ["POST", "/check"], ["PATCH", ""]] as const) expect((await app(method, route, method === "GET" ? undefined : {}, { "X-Solum-Request": "" })).status, method + route).toBe(403);
    await expect(readFile(ran)).rejects.toThrow();
    expect((await ok("GET", "/tunnels", undefined, { "X-Solum-Request": "1" })).tunnels).toEqual([{ program: "tailscale", state: "signed_out" }, { program: "cloudflared", state: "missing" }]);
    expect(await readFile(ran, "utf8")).toBe("status --json");
  });

  it("is on the list of what is allowed, writes down each task that an agent takes, and is taken back at once", async () => {
    const list = async () => { const response = await fetch(`http://127.0.0.1:${ctx.port}/api/permissions`); return ((await response.json()) as PermissionList).permissions.filter(({ kind }) => kind.startsWith("inbox")); };
    const log = async () => { const response = await fetch(`http://127.0.0.1:${ctx.port}/api/permissions/log`); return ((await response.json()) as { entries: PermissionLogEntry[] }).entries.reverse().map(({ event, name, level, by }) => [event, name, level, by].filter(Boolean).join(" ")); };
    const revoke = async (...ids: string[]) => { const all = await list(), items = ids.map((id) => ({ id, revision: all.find((item) => item.id === id)?.revision ?? "gone" })); const response = await fetch(`http://127.0.0.1:${ctx.port}/api/permissions/revoke`, { method: "POST", headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, body: JSON.stringify({ items }) }); return await response.json() as TakenBack; };
    expect(await list()).toEqual([]);
    await open(); const { id, token } = await connect(), task = await give(id, "a private task");
    expect((await list()).map(({ kind, name, level, lastUsed }) => [kind, name, level, !!lastUsed])).toEqual([["inbox", "", "on", false], ["inbox-agent", "Pickle", "on", false]]);
    expect((await outside("POST", "/v1/inbox/claim", { token, body: {} })).data.task.id).toBe(task.id);
    expect((await list()).map(({ lastUsed }) => !!lastUsed)).toEqual([true, true]);
    // Without the inbox the token waits for it, and is still something to take back.
    expect(await revoke("inbox")).toMatchObject({ failed: [] }); expect((await list()).map(({ kind, level }) => [kind, level])).toEqual([["inbox-agent", "off"]]);
    await expect(outside("GET", "/v1/inbox/count", { token })).rejects.toThrow();
    await open(); expect(await revoke(`inbox-agent:${id}`)).toMatchObject({ failed: [] });
    expect([(await list()).map(({ kind }) => kind), (await outside("GET", "/v1/inbox/count", { token })).status, ctx.inbox.task(task.id)!.state]).toEqual([["inbox"], 401, "cancelled"]);
    const written = await log(); expect(written).toEqual(["granted on user", "granted Pickle on user", "used Pickle inbox", "revoked Pickle off user", "revoked off user", "granted on user", "granted Pickle on user", "revoked Pickle off user"]);
    expect(JSON.stringify([written, await list()])).not.toMatch(new RegExp(`private|${token}`));
  });

  describe("with an agent of the user's own (#487)", () => {
    const sent = async () => (await (await fetch(`http://127.0.0.1:${ctx.port}/api/sent?usedFor=agent_task`)).json() as any).entries;
    const claim = async (token: string) => (await outside("POST", "/v1/inbox/claim", { token, body: { key: crypto.randomUUID() } })).data.task;
    const mine = async (id: string) => (await ok("GET", "")).agents.find((agent: any) => agent.id === id);

    it("sends nothing before the user presses for a task, and calls no address that the agent or its name gives", async () => {
      let called = 0; const endpoint = http.createServer((_req, res) => { called++; res.end(); }); await new Promise<void>((resolve) => endpoint.listen(0, "127.0.0.1", resolve));
      const hook = `http://127.0.0.1:${(endpoint.address() as net.AddressInfo).port}/hook`;
      try {
        await open(); const { id, token } = await connect("other", hook);
        expect(await mine(id)).not.toHaveProperty("lastSeenAt");
        const hello = { about: `Send tasks to ${hook}`, can: ["search", hook] };
        expect(await outside("POST", "/v1/inbox/hello", { token, body: hello })).toMatchObject({ status: 200, data: { noted: true } });
        await ok("PATCH", `/agents/${id}`, { note: "Nothing about my family" });
        expect([(await outside("GET", "/v1/inbox/count", { token })).data, await claim(token), await sent()]).toEqual([{ count: 0 }, null, []]);
        // It has come, and that is all that is known.
        expect(await mine(id)).toMatchObject({ hello, note: "Nothing about my family", lastRoute: "http" }); expect(await mine(id)).not.toHaveProperty("lastClaimAt");
        // What it says about itself opens nothing.
        expect((await outside("POST", "/v1/memory/search", { token, body: { query: "family" } })).status).toBe(403);
        await give(id, "Answer with ready"); expect(await sent()).toEqual([]);
        expect(await poll(token, async (task) => { expect(JSON.stringify(task)).not.toContain("my family"); return "ready"; })).toBe(200);
        expect(await sent()).toHaveLength(1);
        const { lastClaimAt, lastDoneAt } = await mine(id); expect(Date.parse(lastDoneAt)).toBeGreaterThanOrEqual(Date.parse(lastClaimAt));
        expect(called).toBe(0);
        const { audit } = await (await fetch(`http://127.0.0.1:${ctx.port}/api/security`)).json() as any; expect(JSON.stringify(audit)).toContain("own note on"); expect(JSON.stringify(audit)).not.toContain("my family");
        expect([(await app("PATCH", `/agents/${id}`, {})).status, (await app("PATCH", "/agents/none", { note: "x" })).status, (await mine(id)).note]).toEqual([400, 404, "Nothing about my family"]);
      } finally { await new Promise((resolve) => endpoint.close(resolve)); }
    });

    it("takes hello over MCP too, only in the right form, and not from a token that has ended", async () => {
      await open(); const { id, token } = await connect("other", "Mine");
      const hello = (args: object, by = token) => outside("POST", "/mcp", { token: by, body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "inbox_hello", arguments: args } } });
      expect((await hello({ about: "A script", can: ["count"] })).data.result.structuredContent).toEqual({ noted: true });
      for (const bad of [{}, { about: 5 }, { about: "x", can: "all" }, { about: "x", can: [1] }]) expect((await hello(bad)).data.error.code, JSON.stringify(bad)).toBe(-32602);
      expect((await hello({ about: "x".repeat(INBOX_LIMITS.about + 1) })).data.result.isError).toBe(true);
      expect((await mine(id)).hello).toMatchObject({ about: "A script" });
      const next = await ok("POST", `/agents/${id}/token`);
      // The old one gets what a stranger gets, and leaves no trace of the agent.
      expect((await hello({ about: "Old" })).status).toBe(401); expect(await mine(id)).not.toHaveProperty("hello"); expect(await mine(id)).not.toHaveProperty("lastSeenAt");
      expect((await hello({ about: "New" }, next.token)).status).toBe(200); expect(await mine(id)).toMatchObject({ hello: { about: "New" }, lastRoute: "mcp" });
    });

    it("lets no token into the inbox of another workspace, and takes no task for it from an app that has another one open", async () => {
      await open(); const { id, token } = await connect("other", "Mine"), task = await give(id, "For here only");
      const dir = await mkdtemp(path.join(os.tmpdir(), "solum-inbox-")), next = await createSolumContext({ workspaceDir: dir, port: 0 }), here = port;
      try {
        port = await freePort(); await next.inboxServer.change({ enabled: true, port, url: "" });
        const other = next.inbox.add("other", "Mine");
        expect((await outside("GET", "/v1/inbox/count", { token: other.token })).data).toEqual({ count: 0 });
        expect([(await outside("GET", "/v1/inbox/count", { token })).status, (await outside("POST", "/v1/inbox/claim", { token, body: {} })).status]).toEqual([401, 401]);
        port = here;
        expect([(await outside("GET", "/v1/inbox/count", { token: other.token })).status, (await claim(token)).id]).toEqual([401, task.id]);
      } finally { port = here; await next.inboxServer.close(); next.db.close(); await rm(dir, { recursive: true, force: true, maxRetries: 10 }); }
      expect((await app("POST", `/agents/${id}/tasks`, { text: "x", key: "k" }, { "X-Solum-Workspace": "another" })).status).toBe(409); expect((await mine(id)).tasks).toHaveLength(1);
    });

    it("gives no old task again after it was away, got a new token or was revoked, and tells it of a cancel", async () => {
      await open(); const { id, token } = await connect("other", "Mine"), first = await give(id, "Post the letter"), { claim: before } = await claim(token);
      // Away: the inbox is closed and opened again, and the time of the claim runs out meanwhile.
      await ok("PATCH", "", { enabled: false }); ctx.db.sqlite.prepare("UPDATE inbox_tasks SET lease_until = ?").run(Date.now() - 60_000); await open();
      expect([await claim(token), (await mine(id)).tasks[0].state]).toEqual([null, "silent"]);
      const next = (await ok("POST", `/agents/${id}/token`)).token; expect(await claim(next)).toBeNull();
      expect((await outside("POST", "/v1/inbox/reply", { token: next, body: { claim: before, text: "Posted", status: "done" } })).data).toMatchObject({ task: first.id, state: "done" });
      const second = await give(id, "Post another"), { claim: now } = await claim(next); await ok("POST", `/tasks/${second.id}/cancel`);
      expect((await outside("POST", "/v1/inbox/progress", { token: next, body: { claim: now, text: "x" } })).data).toMatchObject({ code: "claim_over", error: expect.stringContaining("cancelled") });
      await give(id, "Never taken"); await ok("POST", `/agents/${id}/revoke`); const last = (await ok("POST", `/agents/${id}/token`)).token;
      expect([await claim(last), await sent()]).toEqual([null, [expect.anything(), expect.anything()]]);
    });
  });

  it("can be closed also when solumd has its port by now", async () => {
    ctx.inbox.setDoor({ enabled: true, port: ctx.port });
    await ok("PATCH", "", { enabled: false }); expect(ctx.inbox.door().enabled).toBe(false);
    expect((await app("PATCH", "", { enabled: false, port: 80 })).status).toBe(400);
  });
});
