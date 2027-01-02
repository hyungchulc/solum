import { mkdir, mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { beginIncognito, DEVICE_RECORD_LIMITS, endIncognito, RecordTrash, setPartOf, type CreateRecordInput } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

const NAME = "my-mac.tail1234.ts.net", ADDRESS = `https://${NAME}:9443`;
let workspaceDir: string, ctx: SolumContext, server: http.Server, port: number, said: string[];
const freePort = () => new Promise<number>((resolve) => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as net.AddressInfo; probe.close(() => resolve(port)); }); });

async function start(finishRestore = false) {
  ctx = await createSolumContext({ workspaceDir, port: 0, finishRestore });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  await ctx.deviceServer.start();
}
async function stop() {
  await ctx.deviceServer.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
}
beforeEach(async () => {
  said = [];
  for (const name of ["log", "warn", "error"] as const) vi.spyOn(console, name).mockImplementation((...all) => { said.push(all.join(" ")); });
  workspaceDir = path.join(await mkdtemp(path.join(os.tmpdir(), "solum-device-records-")), "workspace");
  await mkdir(workspaceDir);
  port = await freePort();
  await start();
});
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks();
  await stop();
  // The search still puts many new records into its index then, and has the database open for a moment more.
  await rm(path.dirname(workspaceDir), { recursive: true, force: true, maxRetries: 10 });
});

/** The app. */
async function app(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() as any };
}
const ok = async (...args: Parameters<typeof app>) => { const { status, data } = await app(...args); expect(status, JSON.stringify(data)).toBe(200); return data; };
/** Anybody at the port, through the user's private address. */
function device(method: string, route: string, { token, body, headers = {} }: { token?: string; body?: unknown; headers?: http.OutgoingHttpHeaders } = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; data: any }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: route, agent: false, headers: { Host: `${NAME}:9443`, ...(token && { Authorization: `Bearer ${token}` }), ...headers } }, (res) => {
      let raw = ""; res.setEncoding("utf8").on("data", (chunk) => { raw += chunk; }).on("end", () => resolve({ status: res.statusCode!, headers: res.headers, data: raw ? JSON.parse(raw) : undefined }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  });
}
const open = () => ok("PATCH", "devices", { enabled: true, port, address: `${ADDRESS}/` });
/** What a device reads from the code: where to go, and what to show there. */
const newCode = async () => { const url = new URL((await ok("POST", "devices/code")).code); expect(url.searchParams.get("address")).toBe(ADDRESS); return url.searchParams.get("secret")!; };
const ask = (secret: string, more: object = {}) => device("POST", "/v1/pair", { body: { secret, name: "Phone", may: ["records", "change"], ...more } });
async function pair(more: object = {}): Promise<{ id: string; token: string }> {
  const { data } = await ask(await newCode(), more);
  await ok("POST", `devices/waiting/${data.id}`);
  return data;
}

const reads = (id: string, kinds: string[], tags: string[] | null = null) => ok("PATCH", `devices/${id}`, { reads: { kinds, tags } });
const list = (token: string, query: Record<string, string> = {}) => device("GET", `/v1/records?${new URLSearchParams(query)}`, { token });
const one = (token: string, id: string) => device("GET", `/v1/records/${encodeURIComponent(id)}`, { token });
const change = (token: string, id: string, version: string, wanted: object, key: string = crypto.randomUUID()) => device("POST", `/v1/records/${encodeURIComponent(id)}`, { token, body: { version, change: wanted, key } });
const add = (type: CreateRecordInput["type"], title: string, more: Partial<CreateRecordInput> = {}) => ctx.db.createRecord({ type, title, provenance: "user_direct", ...more });
const link = (name: string, id: string) => `[${name}](solum://record/${encodeURIComponent(id)})`;
const titles = ({ data }: { data: any }) => data.items.map(({ title }: any) => title);
const history = async (id: string) => (await ok("GET", `records/${id}/history`)).changes;
/** A new workspace has examples. */
const empty = () => { ctx.db.sqlite.exec("DELETE FROM records"); };

describe("records on a paired device", () => {
  it("shows nothing until the user has chosen kinds, and then only these and these tags", async () => {
    await open(); empty();
    const { id, token } = await pair(), without = await pair({ name: "Watch", may: ["note", "today"] });
    add("task", "Pay rent", { tags: ["Home"] }); add("note", "Diary", { tags: ["private"] }); add("note", "Milk", { tags: ["home", "shop"] }); add("event", "Dinner");
    expect((await ok("GET", "devices")).devices.map(({ reads }: any) => reads)).toEqual([{ kinds: [], tags: null }, { kinds: [], tags: null }]);
    expect((await list(token)).data).toEqual({ kinds: [], tags: null, items: [], total: 0 });
    expect([(await list(without.token)).status, (await one(without.token, "x")).status, (await list("solum_device_" + "x".repeat(43))).status]).toEqual([403, 403, 401]);
    await reads(id, ["note", "task"]);
    expect([titles(await list(token)).sort(), (await list(token)).data.total]).toEqual([["Diary", "Milk", "Pay rent"], 3]);
    // Tags as the app compares them. One is enough.
    await reads(id, ["note", "task"], [" home "]);
    expect((await list(token)).data).toMatchObject({ kinds: ["task", "note"], tags: ["home"], total: 2 }); expect(titles(await list(token)).sort()).toEqual(["Milk", "Pay rent"]);
    expect([titles(await list(token, { kind: "task" })), titles(await list(token, { kind: "event" }))]).toEqual([["Pay rent"], []]);
    // The last tag that is taken away does not open everything.
    await reads(id, ["note", "task"], []);
    expect((await list(token)).data).toMatchObject({ items: [], total: 0 });
    expect((await app("PATCH", `devices/${id}`, { reads: { kinds: ["all"], tags: null } })).status).toBe(400);
    expect((await list(token, { kind: "all" })).status).toBe(400);
  });

  it("never shows captures, meetings and mail unless each of them was chosen", async () => {
    await open(); empty();
    const { id, token } = await pair();
    add("capture", "A screen", { provenance: "ocr" }); add("event", "Board meeting", { properties: { kind: "meeting" } }); add("event", "Old meeting", { provenance: "ocr", properties: { kind: "meeting" } }); add("note", "Copied from a mail", { provenance: "mail" });
    add("task", "Said in the meeting", { provenance: "meet" }); add("event", "Dentist"); add("note", "Mine"); add("task", "Call");
    const seen = async (...kinds: string[]) => { await reads(id, kinds); return titles(await list(token)).sort(); };
    expect(await seen("task", "event", "note", "project", "artifact")).toEqual(["Call", "Dentist", "Mine"]);
    expect(await seen("meeting")).toEqual(["Board meeting", "Old meeting"]);
    expect(await seen("meeting", "task")).toEqual(["Board meeting", "Call", "Old meeting", "Said in the meeting"]);
    // Where something came from opens no kind by itself.
    expect(await seen("mail")).toEqual([]); expect(await seen("mail", "note")).toEqual(["Copied from a mail", "Mine"]);
    expect(await seen("capture")).toEqual(["A screen"]);
    await reads(id, ["mail", "note", "meeting"]);
    for (const { id: which } of (await list(token)).data.items) { const record = (await one(token, which)).data; expect([record.title, record.canChange.length > 0]).toEqual([record.title, record.title === "Mine"]); }
  });

  it("treats a moment as a capture and never as a meeting, whatever its properties say (#957)", async () => {
    await open(); empty();
    const { id, token } = await pair();
    const moment = add("capture", "Said and seen", { properties: { kind: "meeting" } });
    expect(ctx.db.sqlite.prepare("SELECT 1 FROM moments WHERE id = ?").get(moment.id)).toBeDefined();
    await reads(id, ["meeting"]);
    expect(titles(await list(token))).toEqual([]);
    await reads(id, ["capture"]);
    const seen = await list(token);
    expect(titles(seen)).toEqual(["Said and seen"]);
    expect(seen.data.items[0].kind).toBe("capture");
  });

  it("gives the same answer for what it may not see as for what is not there: by id, by words, by a link and in a count", async () => {
    await open(); empty();
    const { id, token } = await pair(), secret = add("note", "Zanzibar surprise", { body: "Tell nobody about the elephant", tags: ["secret"] }), thrown = add("task", "Thrown away"), alone = add("task", "Alone"), nowhere = crypto.randomUUID();
    new RecordTrash(ctx.db).put(thrown.id, "desktop_ui");
    const text = (other: string) => `Before ${link("Zanzibar surprise", other)} and ![${link("Zanzibar [in] brackets", other)}](solum://record/${encodeURIComponent(other)} "Zanzibar") after\n<a href="solum://record/${other}">Zanzibar</a>\nLast ${link("Alone", alone.id)}`;
    const hidden = add("task", "Prepare", { body: text(secret.id) }), dead = add("task", "Prepare", { body: text(nowhere) });
    setPartOf(ctx.db, hidden.id, secret.id, true); setPartOf(ctx.db, secret.id, alone.id, true);
    await reads(id, ["task"]);
    const asked = [await one(token, secret.id), await change(token, secret.id, "v", { title: "x" }), await one(token, thrown.id), await one(token, nowhere), await change(token, nowhere, "v", { title: "x" }), await one(token, "%"), await device("GET", "/v1/records/%E0%A4%A", { token })];
    for (const { status, data } of asked) expect([status, data]).toEqual([404, { error: "There is no such record.", why: "gone" }]);
    expect(ctx.db.getRecord(secret.id)!.title).toBe("Zanzibar surprise");
    // The two texts are the same for the phone, whether the other record is there or not.
    const [a, b] = [(await one(token, hidden.id)).data, (await one(token, dead.id)).data];
    expect(a.body).toBe(`Before […] and […] after\n[…]\nLast ${link("Alone", alone.id)}`);
    expect({ ...a, id: 0, createdAt: 0, updatedAt: 0 }).toEqual({ ...b, id: 0, createdAt: 0, updatedAt: 0 });
    expect(a).toMatchObject({ whole: false, links: [{ id: alone.id, title: "Alone", how: "text" }] });
    expect((await one(token, alone.id)).data.links).toEqual([]);
    // No word of it is found, not even where it stands in a link.
    const nothing = (await list(token, { q: "xylophone" })).data;
    for (const q of ["Zanzibar", "elephant", "surprise zanzibar", secret.id]) expect((await list(token, { q })).data, q).toEqual(nothing);
    expect(titles(await list(token, { q: "before after" }))).toEqual(["Prepare", "Prepare"]);
    expect((await list(token)).data.total).toBe(3);
    // The title is not in any answer, and the user sees everything as before.
    expect(JSON.stringify([a, b, (await list(token)).data])).not.toMatch(/Zanzibar/); expect(ctx.db.getRecord(hidden.id)!.body).toBe(text(secret.id));
    // With the note as well, all of it is there.
    await reads(id, ["task", "note"]);
    const all = (await one(token, hidden.id)).data;
    expect([all.body, all.whole, all.links.map(({ title, how }: any) => [title, how])]).toEqual([text(secret.id), true, [["Zanzibar surprise", "part_of"], ["Alone", "text"]]]);
    expect(titles(await list(token, { q: "elephant" }))).toEqual(["Zanzibar surprise"]);
  });

  it("goes through ten thousand records in pages without a text, and finds one among them", { timeout: 60_000 }, async () => {
    await open(); empty();
    const { id, token } = await pair(), put = ctx.db.sqlite.prepare("INSERT INTO records (id, type, title, body, status, priority, tags, properties, provenance, created_at, updated_at) VALUES (?, ?, ?, ?, 'inbox', 'medium', '[]', '{}', 'user_direct', ?, ?)");
    // Many have the very same time, as after an import. Every third one is hidden.
    ctx.db.transaction(() => { for (let i = 0; i < 15_000; i++) { const at = new Date(Date.UTC(2030, 0, 1) + Math.floor(i / 700) * 1_000).toISOString(); put.run(`r${i}`, i % 3 ? "note" : "project", `Number ${i}`, "long body ".repeat(20), at, at); } });
    await reads(id, ["note"]);
    // A phone asks not more than 120 times in a minute.
    const pages = [], seen = new Set<string>(); let after: string | undefined;
    ((ctx.deviceServer as any).brakes as Map<string, unknown>).clear();
    do {
      const { status, data } = await list(token, { limit: "100", ...(after && { after }) }); expect(status).toBe(200);
      pages.push(data); after = data.next;
      expect(JSON.stringify(data).length).toBeLessThan(40_000);
      for (const item of data.items) { expect(item).not.toHaveProperty("body"); expect(seen.has(item.id)).toBe(false); seen.add(item.id); }
    } while (after);
    expect([pages.length, seen.size, pages[0]!.total, pages[1]!.total]).toEqual([100, 10_000, 10_000, undefined]);
    // One that is new or changed while somebody scrolls does not move the pages below.
    const first = (await list(token)).data; add("note", "New"); expect((await list(token, { after: first.next })).data.items[0].id).toBe(pages[0]!.items[50].id);
    expect(first.items).toHaveLength(DEVICE_RECORD_LIMITS.page);
    expect(titles(await list(token, { q: "number 14998" }))).toEqual(["Number 14998"]); expect(titles(await list(token, { q: "number 14997" }))).toEqual([]);
    const words = (await list(token, { q: "long" })).data; expect([words.items.length, words.total]).toEqual([50, undefined]); expect((await list(token, { q: "long", after: words.next })).data.items[0].id).not.toBe(words.items[0].id);
    for (const query of ["limit=0", "limit=101", "limit=x", "after=x", `q=${"x".repeat(201)}`]) expect((await device("GET", `/v1/records?${query}`, { token })).status, query).toBe(400);
  });

  it("cuts what is too long, and says so", async () => {
    await open(); empty();
    const { id, token } = await pair(), long = add("note", "T".repeat(5_000), { body: "b".repeat(DEVICE_RECORD_LIMITS.body + 1) });
    await reads(id, ["note"]);
    expect((await list(token)).data.items[0].title).toBe(`${"T".repeat(299)}…`);
    const { data } = await one(token, long.id);
    expect([data.body.length, data.whole, data.canChange]).toEqual([DEVICE_RECORD_LIMITS.body, false, ["title", "status", "priority", "dueAt", "tags"]]);
    // Of a text that is not all there, nothing can be lost.
    expect(await change(token, long.id, data.version, { body: "short" })).toMatchObject({ status: 409, data: { why: "not_whole" } });
    expect((await change(token, long.id, data.version, { status: "done" })).status).toBe(200);
    expect(ctx.db.getRecord(long.id)).toMatchObject({ status: "done", body: long.body });
  });

  it("changes a record once, as the app does, with the name of the device and Undo in the history", async () => {
    await open(); empty();
    const { id, token } = await pair(), task = add("task", "Pay rent", { body: "All of it", dueAt: "2030-01-02", status: "todo", tags: ["home"], properties: { secret: "of a program" } });
    await reads(id, ["task"]);
    const seen = (await one(token, task.id)).data, wanted = { title: " Pay the\nrent ", body: "Half of it", status: "in_progress", priority: "high", dueAt: null, tags: ["home", " money ", "money"] };
    expect(JSON.stringify(seen)).not.toContain("of a program"); expect(seen.canChange).toEqual(["title", "body", "status", "priority", "dueAt", "tags"]);
    const [first, again] = await Promise.all([change(token, task.id, seen.version, wanted, "k1"), change(token, task.id, seen.version, wanted, "k1")]);
    for (const { status, data } of [first, again]) { expect(status).toBe(200); expect(data).toMatchObject({ state: "changed", record: { title: "Pay the rent", body: "Half of it", status: "in_progress", priority: "high", tags: ["home", "money"] } }); expect(data.record).not.toHaveProperty("dueAt"); }
    expect(await history(task.id)).toMatchObject([{ action: "edit", actor: "device", before: { title: "Pay rent", dueAt: "2030-01-02" }, receipt: { from: { by: "device", name: "Phone" }, state: "current" } }]);
    // Undone in the app. The same request once more does not win over that.
    const [{ receipt }] = await history(task.id), undone = await fetch(`http://127.0.0.1:${ctx.port}/api/records/${task.id}/changes/${receipt.id}/undo`, { method: "POST", headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, body: "{}" });
    expect(undone.status).toBe(200);
    expect((await change(token, task.id, seen.version, wanted, "k1")).data.record.title).toBe("Pay rent");
    expect(ctx.db.getRecord(task.id)).toMatchObject({ title: "Pay rent", properties: { secret: "of a program" }, provenance: "user_direct" });
    for (const bad of [{}, { type: "note" }, { properties: {} }, { title: " " }, { title: null }, { title: "x".repeat(1_001) }, { status: "gone" }, { priority: "x" }, { dueAt: "soon" }, { tags: "home" }, { tags: null }, { startAt: "2030-01-01" }]) expect((await change(token, task.id, seen.version, bad)).status, JSON.stringify(bad)).toBe(400);
    for (const body of [{ version: seen.version, change: { title: "x" } }, { change: { title: "x" }, key: "k" }, { version: seen.version, key: "k" }, { version: seen.version, change: { title: "x" }, key: "k".repeat(201) }]) expect((await device("POST", `/v1/records/${task.id}`, { token, body })).status).toBe(400);
    expect((await device("DELETE", `/v1/records/${task.id}`, { token })).headers.allow).toBe("GET, POST");
    expect(await history(task.id)).toHaveLength(2);
  });

  it("writes nothing over a change that it has not seen, and gives back what is there, so that both can be shown", async () => {
    await open(); empty();
    const { id, token } = await pair(), note = add("note", "Trip", { body: "Pack a coat" });
    await reads(id, ["note"]);
    const { version } = (await one(token, note.id)).data;
    await ok("PATCH", `records/${note.id}`, { body: "Pack a coat and boots" });
    const answer = await change(token, note.id, version, { body: "Pack a hat" }, "k");
    expect(answer).toMatchObject({ status: 409, data: { why: "changed", record: { id: note.id, body: "Pack a coat and boots" } } });
    expect([ctx.db.getRecord(note.id)!.body, (await history(note.id)).length]).toEqual(["Pack a coat and boots", 1]);
    // The person has seen both and chosen. Another field that was changed counts as well.
    expect((await change(token, note.id, answer.data.record.version, { body: "Pack a coat, boots and a hat" }, "k")).status).toBe(200);
    await ok("PATCH", `records/${note.id}`, { priority: "high" });
    expect((await change(token, note.id, answer.data.record.version, { title: "Holiday" })).data.why).toBe("changed");
    expect(ctx.db.getRecord(note.id)).toMatchObject({ title: "Trip", body: "Pack a coat, boots and a hat", priority: "high" });
  });

  it("changes only what is written by hand, and no tag that decides what a device may see", async () => {
    await open(); empty();
    const { id, token } = await pair(), other = await pair({ name: "Tablet" }), note = add("note", "Milk", { tags: ["phone", "shop"] }), meeting = add("event", "Board", { properties: { kind: "meeting" }, tags: ["phone"] }), mine = async () => (await one(token, note.id)).data;
    await reads(id, ["note", "meeting"], ["phone"]); await reads(other.id, ["note"], ["Tablet"]);
    const board = (await one(token, meeting.id)).data; expect(board.canChange).toEqual([]);
    expect(await change(token, meeting.id, board.version, { title: "x" })).toMatchObject({ status: 409, data: { why: "read_only" } });
    for (const [tags, moved] of [[["shop"], ["phone"]], [[], ["phone"]], [["phone", "shop", "tablet"], ["tablet"]], [["Phone", "shop"], ["phone", "Phone"]]] as const) expect(await change(token, note.id, (await mine()).version, { tags }), String(tags)).toMatchObject({ status: 409, data: { why: "tag", tags: moved } });
    expect(ctx.db.getRecord(note.id)!.tags).toEqual(["phone", "shop"]);
    expect((await change(token, note.id, (await mine()).version, { tags: ["phone", "food"] })).data.record.tags).toEqual(["phone", "food"]);
    expect((await one(other.token, note.id)).status).toBe(404);
    // A link that it writes itself opens nothing.
    const hidden = add("task", "Hidden plan");
    expect((await change(token, note.id, (await mine()).version, { body: link("x", hidden.id) })).data.record).toMatchObject({ body: "[…]", links: [], canChange: expect.not.arrayContaining(["body"]) });
  });

  it("changes one of a series and leaves the ones after it", async () => {
    await open(); empty();
    const { id, token } = await pair();
    const { record } = await ok("POST", "records", { type: "task", title: "Water", dueAt: "2030-01-01", repeat: { rule: "FREQ=DAILY" } });
    await reads(id, ["task"]);
    await change(token, record.id, (await one(token, record.id)).data.version, { title: "Water twice", status: "done" });
    expect(titles(await list(token)).sort()).toEqual(["Water", "Water twice"]);
  });

  it("stops at once when the right is taken away, the choice is made smaller or the device is ended, also in the middle", async () => {
    await open(); empty();
    const { id, token } = await pair(), note = add("note", "Milk"), { version } = (await reads(id, ["note"]), (await one(token, note.id)).data);
    const slow = () => {
      const body = JSON.stringify({ version, change: { title: "Bread" }, key: "k" }), heard = { text: "", closed: false };
      const socket = net.connect(port, "127.0.0.1").on("data", (chunk) => { heard.text += chunk; }).on("error", () => {}).on("close", () => { heard.closed = true; });
      socket.write(`POST /v1/records/${note.id} HTTP/1.1\r\nHost: ${NAME}\r\nAuthorization: Bearer ${token}\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 10)}`);
      return { heard, finish: () => socket.write(body.slice(10)) };
    };
    const here = () => vi.waitFor(() => expect([...(ctx.deviceServer as any).connections.values()]).toContain(id));
    for (const [what, back, status] of [[{ right: "change", allowed: false }, { right: "change", allowed: true }, "403"], [{ right: "records", allowed: false }, { right: "records", allowed: true }, "403"], [{ reads: { kinds: ["task"], tags: null } }, { reads: { kinds: ["note"], tags: null } }, "404"]] as const) {
      const waits = slow(); await here();
      await ok("PATCH", `devices/${id}`, what); waits.finish();
      await vi.waitFor(() => expect(waits.heard.closed).toBe(true));
      expect(waits.heard.text.slice(9, 12), JSON.stringify(what)).toBe(status);
      await ok("PATCH", `devices/${id}`, back);
    }
    // In the middle of a search, too, while the index is made.
    const { RecordSearch } = await import("@solum/core"), whole = RecordSearch.prototype.catchUp;
    vi.spyOn(RecordSearch.prototype, "catchUp").mockImplementationOnce(async function (this: any) { await whole.call(this); await ok("PATCH", `devices/${id}`, { right: "records", allowed: false }); });
    expect((await list(token, { q: "milk" })).status).toBe(403);
    await ok("PATCH", `devices/${id}`, { right: "records", allowed: true });
    const last = slow(); await here();
    await ok("DELETE", `devices/${id}`);
    await vi.waitFor(() => expect(last.heard.closed).toBe(true));
    expect([last.heard.text, (await list(token)).status, (await one(token, note.id)).status, ctx.db.getRecord(note.id)!.title]).toEqual(["", 401, 401, "Milk"]);
  });

  it("answers only not now while Solum is incognito, and writes nothing", async () => {
    await open(); empty();
    const { id, token } = await pair(), note = add("note", "Milk"); await reads(id, ["note"]);
    const { version } = (await one(token, note.id)).data;
    beginIncognito(ctx.db, true);
    for (const { status, data } of [await list(token), await list(token, { q: "milk" }), await one(token, note.id), await one(token, "nowhere"), await change(token, note.id, version, { title: "x" })]) expect([status, data.why]).toEqual([409, "not_now"]);
    endIncognito(ctx.db);
    expect([ctx.db.getRecord(note.id)!.title, (await one(token, note.id)).status]).toEqual(["Milk", 200]);
  });
});
