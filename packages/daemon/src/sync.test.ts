import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Conversations, RecordTrash, SyncFolder, type SyncLook, type SyncStatus } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER, managedHttpVerifier } from "./managedLaunch.js";
import { DEVICE_SYNC } from "./sync.js";

const PASSPHRASE = "correct horse battery staple", ASKED = { "X-Solum-Request": "1" };
interface Daemon { ctx: SolumContext; server: http.Server }
let root: string, dir: string, a: Daemon, b: Daemon;

async function daemon(name: string): Promise<Daemon> {
  const ctx = await createSolumContext({ workspaceDir: path.join(root, name), port: 0 }), server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { ctx, server };
}
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "solum-sync-daemon-"));
  dir = path.join(root, "cloud");
  await mkdir(dir);
  [a, b] = [await daemon("laptop"), await daemon("desktop")];
});
afterEach(async () => {
  for (const { ctx, server } of [a, b]) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await ctx.sync.close();
    ctx.db.close();
  }
  await rm(root, { recursive: true, force: true, maxRetries: 10 });
});

async function call<T = { sync: SyncStatus; error: string }>({ ctx }: Daemon, method: string, route: string, body?: unknown, headers: Record<string, string> = ASKED) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() as T };
}
it("keeps the grouped sync API disabled even when a generic app header and exact workspace are forged", async () => {
  const before = readdirSync(dir);
  for (const [method, route, body] of [
    ["POST", "sync/look", {dir}],
    ["POST", "sync", {dir,passphrase:PASSPHRASE,name:"Laptop",expects:"new"}],
    ["POST", "sync/now", {}],
    ["DELETE", "sync", {remove:true}],
    ["DELETE", "sync/devices/x", {}],
    ["POST", "sync/conflicts/1", {keep:"theirs",seen:"x"}],
  ] as const) {
    expect((await call(a, method, route, body, {...ASKED,"X-Solum-Workspace":a.ctx.workspaceKey})).status).toBe(403);
    expect((await call(a, method, route, body, {})).status).toBe(403);
  }
  expect((await call(a,"GET","sync")).data.sync).toMatchObject({unavailable:true,on:false,running:false,conflicts:[],devices:[]});
  expect(readdirSync(dir)).toEqual(before);
  expect(JSON.stringify((await call(a,"GET","sync")).data)).not.toContain(PASSPHRASE);
});

/** The packaged app with its solumd: one managed proof, then one request on the same socket, as the launcher does. */
class Managed {
  ctx!: SolumContext;
  private server!: http.Server;
  private readonly challenge = randomBytes(32).toString("hex");
  constructor(readonly name: string, private readonly options: { deviceSync?: boolean } = {}) {}
  async open() {
    this.ctx = await createSolumContext({ workspaceDir: path.join(root, this.name), port: 0, seedDemo: false, finishRestore: true, ...this.options });
    this.server = createSolumServer(this.ctx, http.createServer(), managedHttpVerifier(Buffer.from(this.challenge)));
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    return this;
  }
  async close() {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
    await this.ctx.sync.close();
    this.ctx.db.close();
  }
  async ask(method: string, route: string, body?: unknown, headers: Record<string, string | undefined> = {}): Promise<{ status: number; data: any }> {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 }), token = createHash("sha256").update("solum-managed-http-v1\0").update(this.challenge).digest("hex");
    const send = (method: string, route: string, fields: Record<string, string>, text?: string) => new Promise<{ status: number; data: any }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: this.ctx.port, method, path: route, agent, headers: { ...fields, ...(text !== undefined && { "Content-Length": String(Buffer.byteLength(text)) }) } }, (res) => {
        let answer = ""; res.on("data", (chunk) => answer += chunk); res.on("end", () => resolve({ status: res.statusCode!, data: answer ? JSON.parse(answer) : undefined }));
      });
      req.on("error", reject); req.end(text);
    });
    try {
      expect((await send("GET", "/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") })).status).toBe(204);
      const fields = Object.fromEntries(Object.entries({ "Content-Type": "application/json", [MANAGED_HTTP_HEADER]: token, "X-Solum-Request": "1", "X-Solum-Workspace": this.ctx.workspaceKey, ...headers })
        .filter(([, value]) => value !== undefined)) as Record<string, string>;
      return await send(method, "/api/" + route, fields, body === undefined ? undefined : JSON.stringify(body));
    } finally { agent.destroy(); }
  }
  async ok(method: string, route: string, body?: unknown) {
    const { status, data } = await this.ask(method, route, body);
    expect([method, route, status, data?.error]).toEqual([method, route, expect.toSatisfy((code: number) => code < 300), undefined]);
    return data;
  }
  async look(kinds: string[], place: string | undefined = dir): Promise<SyncLook> { return (await this.ok("POST", "sync/look", { kinds, ...(place && { dir: place }) })).look; }
  async join(kinds = ["record", "chat"]) {
    const { dir: at, seen } = await this.look(kinds);
    await this.ok("POST", "sync", { dir: at, passphrase: PASSPHRASE, name: this.name, kinds, seen });
    return this.sync();
  }
  async sync(): Promise<SyncStatus> { const { sync } = await this.ok("POST", "sync/now", {}); expect(sync.problem).toBeUndefined(); return sync; }
  async status(): Promise<SyncStatus> { return (await this.ok("GET", "sync")).sync; }
  async note(title: string, body: string): Promise<string> { return (await this.ok("POST", "records", { type: "note", title, body })).record.id; }
  get chats() { return new Conversations(this.ctx.db); }
  say(chat: string | undefined, message: string, onDevice = false, more = {}) { return this.chats.add(chat, { message, reply: `Reply to ${message}`, modelUsed: onDevice ? "solum-local" : "claude", onDevice, context: [], files: [], ...more })!.id; }
  body(id: string) { return this.ctx.db.getRecord(id)?.body; }
}
const filesIn = (at: string) => readdirSync(at, { recursive: true, withFileTypes: true }).filter((item) => item.isFile()).map((item) => path.join(item.parentPath, item.name)).sort();
/** Everything in the folder as it is on the disk, and as somebody with the passphrase reads it. */
async function inFolder() {
  const files = filesIn(dir), folder = new SyncFolder(dir), key = await folder.open(PASSPHRASE), read: string[] = [];
  for (const id of (await folder.devices()).ids) for (const number of (await folder.list(id)).numbers) read.push(JSON.stringify(await folder.read(key, id, number)));
  return { raw: files.join("\n") + Buffer.concat(files.map((file) => readFileSync(file))).toString("latin1"), said: read.join("\n"), files };
}

it("requires the authenticated managed app of the exact current workspace for sync changes, and keeps sync staged off", async () => {
  const managed = await new Managed("managed").open(), before = readdirSync(dir), start = { dir, passphrase: PASSPHRASE, name: "Laptop", kinds: ["record"], seen: "x" };
  try {
    // A plain loopback call, even with the app header and the exact workspace, has no managed launch credential.
    const plain = await fetch(`http://127.0.0.1:${managed.ctx.port}/api/sync`, { method: "POST", headers: { "Content-Type": "application/json", ...ASKED, "X-Solum-Workspace": managed.ctx.workspaceKey }, body: JSON.stringify(start) });
    expect(plain.status).toBe(401);
    // The launch credential alone is not the app's own request for the workspace that is open now.
    expect(await managed.ask("POST", "sync", start, { "X-Solum-Request": undefined })).toMatchObject({ status: 403, data: { error: "Authenticated workspace sync request required." } });
    expect(await managed.ask("POST", "sync", start, { "X-Solum-Workspace": undefined })).toMatchObject({ status: 403, data: { error: "Authenticated workspace sync request required." } });
    expect((await managed.ask("POST", "sync", start, { "X-Solum-Workspace": "another-workspace" })).status).toBe(409);
    // With all three the request passes that authority, and meets the product gate: sync is still off in this build.
    expect(DEVICE_SYNC).toBe(false);
    for (const [method, route, body] of [["POST", "sync", start], ["POST", "sync/look", { dir, kinds: ["record"] }], ["PATCH", "sync", { kinds: ["record"] }], ["POST", "sync/now", {}], ["DELETE", "sync", { remove: true }], ["DELETE", "sync/devices/x", {}], ["POST", "sync/conflicts/1", { keep: "theirs", seen: "x" }]] as const) {
      const answer = await managed.ask(method, route, body);
      expect([method, route, answer.status, answer.data.error]).toEqual([method, route, 403, "Device sync is not available in this build."]);
    }
    // Nothing started: the folder was not touched and the status still says unavailable.
    expect(readdirSync(dir)).toEqual(before);
    expect((await managed.ask("GET", "sync")).data.sync).toMatchObject({ unavailable: true, on: false, running: false, devices: [], conflicts: [], kinds: [] });
  } finally { await managed.close(); }
});

describe("a build that offers sync", () => {
  let a: Managed, b: Managed;
  beforeEach(async () => { vi.stubEnv("PATH", root); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1"); [a, b] = await Promise.all(["one", "two"].map((name) => new Managed(name, { deviceSync: true }).open())) as [Managed, Managed]; });
  afterEach(async () => { await a.close(); await b.close(); vi.unstubAllEnvs(); });

  it("does nothing without a yes to exactly what was shown", async () => {
    await a.note("Plan", "text");
    for (const [method, route, body] of [["POST", "sync/now", {}], ["PATCH", "sync", { kinds: ["record"] }], ["DELETE", "sync/devices/x", undefined]] as const)
      expect(await a.ask(method, route, body)).toMatchObject({ status: 403, data: { error: expect.stringContaining("Device sync is off") } });
    // The app of this workspace, and nobody else, also when the build offers it.
    expect((await a.ask("POST", "sync/look", { dir, kinds: ["record"] }, { "X-Solum-Workspace": undefined })).status).toBe(403);
    const shown = await a.look(["record"]), start = { dir, passphrase: PASSPHRASE, name: "one" };
    expect(shown).toMatchObject({ there: "new", goes: { records: { note: 1 }, chats: 0 } });
    expect((await a.ask("POST", "sync", { ...start, kinds: ["record", "chat"], seen: shown.seen })).status).toBe(409);
    expect((await b.ask("POST", "sync", { ...start, kinds: ["record"], seen: shown.seen })).status).toBe(409);
    expect((await a.ask("POST", "sync", { ...start, kinds: ["record"] })).status).toBe(400);
    expect((await a.ask("POST", "sync/look", { dir, kinds: ["memory"] })).status).toBe(400);
    const other = path.join(root, "other"); await mkdir(other);
    expect((await a.ask("POST", "sync", { ...start, dir: other, kinds: ["record"], seen: shown.seen })).status).toBe(409);
    expect([filesIn(dir), filesIn(other), (await a.status()).on]).toEqual([[], [], false]);
    await a.ok("POST", "sync", { ...start, kinds: ["record"], seen: shown.seen });
    expect(await a.sync()).toMatchObject({ on: true, kinds: ["record"], toSend: 0, dir });
    expect(JSON.stringify(await a.status())).not.toMatch(/correct horse|AGE-SECRET/);
    expect((await a.ask("PATCH", "sync", { kinds: ["record", "chat"] })).status).toBe(409);
    // It is among what leaves this computer, and among what is allowed, where it can be taken back too.
    const leaves = async () => ((await a.ok("GET", "privacy-overview")).summary.items as { id: string }[]).some(({ id }) => id === "can-leave.sync");
    const allowed = async () => ((await a.ok("GET", "permissions")).permissions as { id: string; kind: string; revision: string }[]).find(({ kind }) => kind === "sync");
    expect(await leaves()).toBe(true);
    const { id, revision } = (await allowed())!;
    await a.ok("POST", "permissions/revoke", { items: [{ id, revision }] });
    expect([(await a.status()).on, await leaves(), await allowed(), (await a.ask("POST", "sync/now", {})).status]).toEqual([false, false, undefined, 403]);
  });

  it("brings only what was chosen and is eligible, and puts nothing else into the folder, not even its name", async () => {
    const ok = await a.note("Plan", "PUBLIC BODY"), chat = a.say(undefined, "SHARED CHAT", false, { context: ["CONTEXT-OF-A-CAPTURE"], tools: [{ server: "mail", tool: "search", input: { q: "TOOL-INPUT" }, outcome: "answered", text: "TOOL-TEXT-FROM-MAIL" }] });
    a.say(chat, "PRIVATE-TURN", true); a.say(undefined, "PRIVATE-CHAT", true);
    const home = a.say(undefined, "HOME-MESSAGE");
    a.ctx.db.sqlite.prepare("UPDATE home_conversation SET conversation_id = ?, initialized = 1, draft = 'HOME-DRAFT'").run(home);
    a.ctx.db.createRecord({ type: "capture", title: "CAPTURE-TITLE", body: "CAPTURE-BODY", provenance: "tool_output" });
    a.ctx.db.createRecord({ type: "note", title: "BANK-TITLE", body: "x", properties: { appName: "1Password" }, provenance: "web" });
    const secret = await a.note("SECRET-TITLE", "aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY");
    const withFile = await a.note("With a file", "see the file");
    a.ctx.db.addAttachment({ name: "FILE-NAME.txt", bytes: Buffer.from("FILE-BYTES"), recordId: withFile });
    a.ctx.db.setSetting("memory.connectedDirs", { "memory-forest": "/SETTING-PATH" });
    expect(await a.look(["record", "chat"])).toMatchObject({ goes: { records: { note: 2 }, chats: 1, messages: 1 }, stays: { home: 1, privateMessages: 2, captures: 1, files: 1, drafts: 1, excluded: 1, secret: 1 } });
    expect(await a.join()).toMatchObject({ held: { excluded: 1, secret: 1 } });
    await b.join();
    expect([b.body(ok), b.body(withFile), b.body(secret), b.chats.turns(chat).map(({ message, context }) => [message, context])]).toEqual(["PUBLIC BODY", "see the file", undefined, [["SHARED CHAT", []]]]);
    expect(b.chats.list().map(({ id }) => id)).toEqual([chat]);
    const { raw, said } = await inFolder();
    // The key opens it: what may go is there, so its silence about the rest says something.
    expect(said).toContain("PUBLIC BODY"); expect(said).toContain("SHARED CHAT");
    for (const word of ["PUBLIC BODY", "SHARED CHAT", "Plan", ok, chat, "one", "two"].filter((word) => word.length > 3)) expect(raw).not.toContain(word);
    for (const word of ["PRIVATE", "HOME-", "CAPTURE", "BANK-TITLE", "SECRET-TITLE", "wJalr", "FILE-", "TOOL-", "SETTING-PATH", home, secret, a.ctx.db.workspaceDir, PASSPHRASE]) { expect(said).not.toContain(word); expect(raw).not.toContain(word); }
  }, 30_000);

  it("shows a conflict with both versions, takes a deletion along, and keeps the id, the history and the Undo of a record", async () => {
    const plan = await a.note("Plan", "first"), gone = await a.note("Old", "x"), home = a.say(undefined, "Home"), receipt = "receipt-1";
    // A note that Home saved, with its Undo.
    const milk = await a.note("Milk", "buy milk");
    a.ctx.db.sqlite.prepare("UPDATE home_conversation SET conversation_id = ?, initialized = 1").run(home);
    a.say(home, "Make a note: buy milk", false, { tools: [{ server: "Solum", tool: "save_note", input: {}, outcome: "answered", text: "", savedNote: { recordId: milk, title: "Milk", receiptId: receipt } }] });
    a.ctx.db.transaction(() => new RecordTrash(a.ctx.db).registerSavedNote(milk, receipt, home));
    await a.join(); await b.join();
    await a.ok("PATCH", `records/${plan}`, { body: "by one" }); await b.ok("PATCH", `records/${plan}`, { body: "by two" });
    await b.ok("DELETE", `records/${gone}`);
    await b.sync(); const { conflicts, conflictCount } = await a.sync();
    expect([conflictCount, conflicts[0], a.body(plan), a.body(gone), a.body(milk)]).toMatchObject([1, { title: "Plan", device: "two", differences: [{ field: "body", mine: "by one", theirs: "by two" }] }, "by one", undefined, "buy milk"]);
    expect((await a.ask("POST", `sync/conflicts/${conflicts[0]!.id}`, { keep: "theirs", seen: "not that" })).status).toBe(409);
    await a.ok("POST", `sync/conflicts/${conflicts[0]!.id}`, { keep: "theirs", seen: conflicts[0]!.seen });
    await a.sync(); expect(await b.sync()).toMatchObject({ conflictCount: 0 });
    expect([a.body(plan), b.body(plan)]).toEqual(["by two", "by two"]);
    expect(new RecordTrash(a.ctx.db).history(plan).map(({ before }) => before.body)).toEqual(["by one", "first"]);
    const undo = new RecordTrash(a.ctx.db);
    expect(undo.untouched(milk, receipt)).toEqual({ state: "new", title: "Milk" });
    await a.ok("POST", `records/${milk}/saved-note/undo`, { receipt });
    await a.sync(); await b.sync();
    expect([undo.untouched(milk, receipt).state, b.body(milk)]).toEqual(["trash", undefined]);
  }, 30_000);

  it("goes on after the folder was away, and a file that comes twice changes nothing", async () => {
    const plan = await a.note("Plan", "first");
    await a.join(); await b.join();
    const away = dir + "-away";
    await rename(dir, away);
    await a.ok("PATCH", `records/${plan}`, { body: "offline" });
    const later = await a.note("Later", "offline too");
    const { sync } = await a.ok("POST", "sync/now", {});
    expect([sync.on, sync.toSend, sync.problem.error]).toEqual([true, 2, expect.stringContaining("cannot be reached")]);
    await rename(away, dir);
    await a.sync(); await b.sync();
    const [other] = (await b.status()).devices, files = filesIn(dir);
    expect([b.body(plan), b.body(later), other?.name]).toEqual(["offline", "offline too", "one"]);
    // Read from the start once more, as after a stop that lost how far it was.
    b.ctx.db.sqlite.exec("UPDATE sync_devices SET done = 0");
    await b.sync(); await a.sync();
    expect([b.ctx.db.listRecords().length, (await b.status()).conflictCount, filesIn(dir)]).toEqual([2, 0, files]);
  }, 30_000);

  it("can be taken back in the middle: nothing more is written, what is here stays, and nothing is removed unasked", async () => {
    const plan = await a.note("Plan", "first");
    await a.join(); await b.join();
    const late = await a.note("LATE-NOTE", "NOT ANY MORE"), before = filesIn(dir), write = SyncFolder.prototype.write;
    let stopped: Promise<{ sync: SyncStatus }> | undefined;
    const spy = vi.spyOn(SyncFolder.prototype, "write").mockImplementationOnce(async function (this: SyncFolder, device, number, file, may) {
      // The press arrives while the file is on its way to the disk.
      stopped = a.ok("DELETE", "sync", { remove: false });
      while (a.ctx.db.getSetting<{ on: boolean }>("sync.folder")!.on) await new Promise((resolve) => setTimeout(resolve, 2));
      return write.call(this, device, number, file, may);
    });
    const run = a.ask("POST", "sync/now", {});
    await run; spy.mockRestore();
    const { sync } = await stopped!;
    expect([sync, filesIn(dir)]).toEqual([expect.objectContaining({ on: false, kinds: [], filesThere: true, files: 1 }), before]);
    expect([a.body(plan), a.body(late)]).toEqual(["first", "NOT ANY MORE"]);
    expect((await a.ask("POST", "sync/now", {})).status).toBe(403);
    await b.sync();
    expect([b.body(late), (await inFolder()).said]).toEqual([undefined, expect.not.stringContaining("LATE-NOTE")]);
    await a.close(); await a.open();
    expect([(await a.status()).on, filesIn(dir)]).toEqual([false, before]);
    // Only when asked.
    await a.ok("DELETE", "sync", { remove: true });
    expect([filesIn(dir).length < before.length, (await a.status()).filesThere, b.body(plan)]).toEqual([true, false, "first"]);
  }, 30_000);

  it("needs a new yes after a backup was restored, and then takes over what is newer", async () => {
    const backups = path.join(root, "backups"); await mkdir(backups);
    await a.ok("PATCH", "settings", { advanced: { backupDir: backups } });
    const plan = await a.note("Plan", "before the backup");
    await a.join(["record"]); await b.join();
    await a.ok("POST", "backups", { encryption: "" });
    await a.ok("PATCH", `records/${plan}`, { body: "after the backup" }); await a.sync(); await b.sync();
    const list = await a.ok("GET", "backups"), { name } = list.backups[0], { backup } = await a.ok("POST", "backups/verify", { name });
    await a.ok("POST", "backups/restore", { name, confirm: true, workspace: list.workspace, folder: list.folder, digest: backup.digest });
    const before = filesIn(dir), key = a.ctx.workspaceKey;
    await a.close(); await a.open();
    expect(a.ctx.workspaceKey).not.toBe(key);
    expect([a.body(plan), await a.status()]).toEqual(["before the backup", expect.objectContaining({ on: false, stopped: "restored", kinds: [] })]);
    await a.ctx.sync.run();
    expect([(await a.ask("POST", "sync/now", {})).status, filesIn(dir)]).toEqual([403, before]);
    await a.join(["record"]); await b.sync(); await a.sync();
    expect([a.body(plan), b.body(plan), (await a.status()).conflictCount]).toEqual(["after the backup", "after the backup", 0]);
  }, 30_000);
});
