import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DEVICE_LIMITS, Devices, OneDb, type PermissionList, type PermissionLogEntry } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { INBOX_SERVER_LIMITS } from "./inboxServer.js";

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
  workspaceDir = path.join(await mkdtemp(path.join(os.tmpdir(), "solum-devices-")), "workspace");
  await mkdir(workspaceDir);
  port = await freePort();
  await start();
});
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks();
  await stop();
  await rm(path.dirname(workspaceDir), { recursive: true, force: true });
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
      let raw = ""; res.setEncoding("utf8").on("data", (chunk) => { raw += chunk; }).on("end", () => resolve({ status: res.statusCode!, headers: res.headers, data: JSON.parse(raw) }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
  });
}
const open = () => ok("PATCH", "devices", { enabled: true, port, address: `${ADDRESS}/` });
/** What a device reads from the code: where to go, and what to show there. */
const newCode = async () => { const url = new URL((await ok("POST", "devices/code")).code); expect(url.searchParams.get("address")).toBe(ADDRESS); return url.searchParams.get("secret")!; };
const ask = (secret: string, more: object = {}) => device("POST", "/v1/pair", { body: { secret, name: "Phone", may: ["note", "today"], ...more } });
async function pair(more: object = {}): Promise<{ id: string; token: string }> {
  const { data } = await ask(await newCode(), more);
  await ok("POST", `devices/waiting/${data.id}`);
  return data;
}
const note = (token: string, text: string, key: string = crypto.randomUUID()) => device("POST", "/v1/note", { token, body: { text, key } });
const notes = () => ctx.db.listRecords({ type: "note" }).filter(({ properties }) => properties.device);

describe("the user's own devices", () => {
  it("lets a phone in after a code and a yes, and then only write a note and see what is due", async () => {
    await open();
    const secret = await newCode(), asked = await ask(secret, { name: " John's\n phone\u202e " });
    expect(asked).toMatchObject({ status: 200, data: { state: "waiting", check: expect.stringMatching(/^\d{6}$/) } });
    const { id, token, check } = asked.data;
    // Until the yes it can only ask how it stands.
    expect((await device("GET", "/v1/device", { token })).data).toEqual({ state: "waiting" });
    expect([(await note(token, "too early")).status, (await device("GET", "/v1/today", { token })).status]).toEqual([403, 403]);
    const shown = await ok("GET", "devices");
    expect(shown).toMatchObject({ waiting: [{ id, name: "John's phone", check, may: ["note", "today"] }], devices: [] });
    expect(shown.codeUntil).toBeUndefined();
    expect((await ok("POST", `devices/waiting/${id}`))).toMatchObject({ waiting: [], devices: [{ id, name: "John's phone", may: ["note", "today"] }] });
    expect((await device("GET", "/v1/device", { token })).data).toEqual({ state: "allowed", name: "John's phone", may: ["note", "today"] });
    expect((await app("POST", `devices/waiting/${id}`)).status).toBe(409);

    expect((await note(token, "우유 사기 #home\n두 개")).status).toBe(200);
    expect(notes()).toMatchObject([{ title: "우유 사기", body: "두 개", tags: ["home"], status: "inbox", provenance: "user_direct", properties: { device: "John's phone" } }]);
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2030, 0, 2, 12) });
    const add = (type: "task" | "event" | "capture" | "note", title: string, more: object) => ctx.db.createRecord({ type, title, body: "private body", provenance: "user_direct", ...more });
    add("task", "Late", { dueAt: "2030-01-01" }); add("task", "Today", { dueAt: "2030-01-02" }); add("event", "Dinner", { startAt: new Date(2030, 0, 2, 19).toISOString() });
    add("task", "Done", { dueAt: "2030-01-02", status: "done" }); add("task", "Tomorrow", { dueAt: "2030-01-03" }); add("capture", "A screen", { startAt: new Date(2030, 0, 2, 13).toISOString() }); add("note", "Not asked", { dueAt: "2030-01-02" });
    const { data } = await device("GET", "/v1/today", { token });
    // A new workspace has overdue examples, which come first.
    expect([data.day, data.items.slice(-3).map(({ title, overdue }: any) => [title, overdue]), data.more]).toEqual(["2030-01-02", [["Late", true], ["Today", false], ["Dinner", false]], false]);
    expect(JSON.stringify(data)).not.toMatch(/private body|A screen|Not asked|Done|Tomorrow/);
    expect((await ok("GET", "devices")).devices[0].lastSeenAt).toBe(new Date().toISOString());
  });

  it("listens to nobody until the user turns it on, and is another port than the app and the inbox", async () => {
    await expect(device("GET", "/v1/device")).rejects.toThrow("ECONNREFUSED");
    expect(await ok("GET", "devices")).toEqual({ door: { enabled: false, port: 47824, address: "", open: false, refused: 0 }, waiting: [], devices: [] });
    expect((await app("POST", "devices/code")).data.error).toBe("First let devices in.");
    expect((await app("PATCH", "devices", { enabled: true, port: ctx.port })).status).toBe(400);
    for (const address of ["http://a.ts.net", "https://me:x@a.ts.net", "https://a.ts.net/x", "https://127.0.0.1:9443", "https://localhost"]) expect((await app("PATCH", "devices", { address })).status, address).toBe(400);
    await ok("PATCH", "devices", { enabled: true, port });
    expect((await app("POST", "devices/code")).data.error).toContain("First give the address");
    // Without an address of the user, nobody has the right one.
    expect((await device("GET", "/v1/device")).status).toBe(403);
    await open();
    const { token } = await pair(), app_ = (headers: http.OutgoingHttpHeaders) => new Promise<number>((resolve) => { http.get({ port: ctx.port, host: "127.0.0.1", path: "/api/bootstrap", headers }, (res) => { res.resume(); resolve(res.statusCode!); }); });
    expect(await app_({ Host: NAME, Authorization: `Bearer ${token}` })).toBe(403);
    await ok("PATCH", "devices", { enabled: false });
    await expect(device("GET", "/v1/device", { token })).rejects.toThrow("ECONNREFUSED");
    await open();
    expect((await device("GET", "/v1/device", { token })).data.state).toBe("allowed");
  });

  it("takes a code once and for a few minutes, and a new one ends the one before", async () => {
    await open();
    const first = await newCode(), second = await newCode();
    expect((await ask(first)).status).toBe(401);
    const both = await Promise.all([ask(second, { name: "One" }), ask(second, { name: "Two" })]);
    expect(both.map(({ status }) => status).sort()).toEqual([200, 401]);
    expect((await ok("GET", "devices")).waiting).toHaveLength(1);
    const late = await newCode(), start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start + DEVICE_LIMITS.codeMs + 1_000 });
    expect((await ask(late)).status).toBe(401);
    // The device that waited is out of time as well.
    expect(await ok("GET", "devices")).toMatchObject({ waiting: [] });
    const { data } = await ask(await newCode());
    vi.setSystemTime(Date.now() - 60_000);
    expect((await app("POST", `devices/waiting/${data.id}`)).status).toBe(409);
    expect((await device("GET", "/v1/device", { token: data.token })).status).toBe(401);
    // Closing ends a code and who waits, also when it is opened again at once.
    const code = await newCode(), waits = (await ask(await newCode())).data;
    await ok("PATCH", "devices", { enabled: false }); await open();
    expect([(await ask(code)).status, (await app("POST", `devices/waiting/${waits.id}`)).status]).toEqual([401, 409]);
  });

  it("slows down who guesses, without holding up a paired device or the right code", async () => {
    await open();
    const { token } = await pair(), secret = await newCode(), seen = new Set<number>();
    for (let i = 0; i < INBOX_SERVER_LIMITS.wrong + 5; i++) seen.add((i % 2 ? await ask(`solum_pair_${"x".repeat(43)}`) : await device("GET", "/v1/device", { token: `solum_device_${"x".repeat(43)}` })).status);
    expect([...seen]).toEqual([401, 429]);
    expect((await device("GET", "/v1/device", { token })).status).toBe(200);
    expect((await ask(secret)).status).toBe(200);
    expect((await ok("GET", "devices")).door.refused).toBe(INBOX_SERVER_LIMITS.wrong + 5);
    for (let i = 0; i < INBOX_SERVER_LIMITS.requests; i++) seen.add((await device("GET", "/v1/device", { token })).status);
    expect(seen).toContain(200); expect((await device("GET", "/v1/today", { token })).status).toBe(429);
  });

  it("keeps two devices at once apart, by their number and in what they may do", async () => {
    await open();
    const one = (await ask(await newCode(), { may: ["note"] })).data, two = (await ask(await newCode(), { may: ["today"] })).data;
    const { waiting } = await ok("GET", "devices");
    expect(waiting.map(({ id, check, may }: any) => [id, check, may])).toEqual([[one.id, one.check, ["note"]], [two.id, two.check, ["today"]]]);
    // A no to one is no yes to the other, and the refused one hears what a stranger hears.
    await ok("DELETE", `devices/waiting/${one.id}`);
    expect((await device("GET", "/v1/device", { token: one.token })).data).toEqual((await device("GET", "/v1/device")).data);
    expect((await app("POST", `devices/waiting/${one.id}`)).status).toBe(409);
    await ok("POST", `devices/waiting/${two.id}`);
    expect([(await device("GET", "/v1/today", { token: two.token })).status, (await note(two.token, "Not mine")).status]).toEqual([200, 403]);
    expect(notes()).toEqual([]);
  });

  it("gives no more than its few routes, whatever a device asks for", async () => {
    await open();
    const secret = await newCode();
    for (const may of [["note", "settings"], [], "note", ["*"]]) expect((await ask(secret, { may })).status).toBe(400);
    expect((await ask(secret, { name: " \u200b " })).status).toBe(400);
    // None of that has used up the code.
    const { data: { id, token } } = await ask(secret);
    await ok("POST", `devices/waiting/${id}`);
    for (const route of ["/api/settings", "/api/bootstrap", "/api/backups", "/api/devices", "/mcp", "/v1/inbox/count", "/v1/../api/records", "/constructor", "//x"]) {
      for (const method of ["GET", "POST"]) expect((await device(method, route, { token, ...(method === "POST" && { body: {} }) })).status, `${method} ${route}`).toBe(404);
    }
    expect((await device("DELETE", "/v1/note", { token })).status).toBe(405);
    for (const headers of [{ Origin: ADDRESS }, { "Sec-Fetch-Site": "none" }, { Host: "evil.example" }, { Host: `127.0.0.1:${port}` }]) {
      const answer = await device("GET", "/v1/device", { token, headers });
      expect([answer.status, Object.keys(answer.headers).filter((name) => /access-control|cookie/.test(name))]).toEqual([403, []]);
    }
    for (const body of ["{", "[]", {}, { text: " ", key: "k" }, { text: "x" }, { text: "x".repeat(DEVICE_LIMITS.note + 1), key: "k" }]) expect((await device("POST", "/v1/note", { token, body })).status).toBe(400);
    expect((await device("POST", "/v1/note", { token, body: "x".repeat(INBOX_SERVER_LIMITS.body + 1) })).status).toBe(413);
  });

  it("saves a note that is sent again only once, and never loses another one", async () => {
    await open();
    const { token } = await pair(), other = await pair({ name: "Tablet" });
    const [first, again] = await Promise.all([note(token, "Call Sam", "k1"), note(token, "Call Sam", "k1")]);
    expect(again).toMatchObject({ status: 200, data: first!.data });
    await note(token, "Call Sam", "k2"); await note(token, "Call Ann", "k1"); await note(other.token, "Call Sam", "k1");
    expect(notes().map(({ title }) => title).sort()).toEqual(["Call Ann", "Call Sam", "Call Sam", "Call Sam"]);
    // One that the user has deleted meanwhile does not come back from the queue of the phone.
    await ok("DELETE", `records/${first!.data.saved}`);
    expect((await note(token, "Call Sam", "k1")).status).toBe(200);
    expect(notes()).toHaveLength(3);
  });

  it("cuts a device off at once, also in the middle of a request, and leaves the others alone", async () => {
    await open();
    const { id, token } = await pair(), other = await pair({ name: "Tablet" });
    const slow = (key: string) => {
      const body = JSON.stringify({ text: `From ${key}`, key }), heard = { text: "", closed: false };
      const socket = net.connect(port, "127.0.0.1").on("data", (chunk) => { heard.text += chunk; }).on("error", () => {}).on("close", () => { heard.closed = true; });
      socket.write(`POST /v1/note HTTP/1.1\r\nHost: ${NAME}\r\nAuthorization: Bearer ${key === "ended" ? token : other.token}\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 10)}`);
      return { socket, heard, finish: () => socket.write(body.slice(10)) };
    };
    const ended = slow("ended"), stays = slow("stays");
    await vi.waitFor(() => expect([...(ctx.deviceServer as any).connections.values()].sort()).toEqual([id, other.id].sort()));
    await ok("DELETE", `devices/${id}`);
    await vi.waitFor(() => expect(ended.heard.closed).toBe(true));
    expect([ended.heard.text, stays.heard.closed]).toEqual(["", false]);
    stays.finish();
    await vi.waitFor(() => expect(stays.heard.text).toContain("200 OK"));
    expect(notes().map(({ title }) => title)).toEqual(["From stays"]);
    expect((await device("GET", "/v1/device", { token })).status).toBe(401);
    expect((await app("DELETE", `devices/${id}`)).status).toBe(404);
    // Closing the door cuts off everybody.
    const last = slow("last");
    await vi.waitFor(() => expect((ctx.deviceServer as any).connections.size).toBe(1));
    await ok("PATCH", "devices", { enabled: false });
    await vi.waitFor(() => expect(last.heard.closed).toBe(true));
  });

  it("keeps devices over a restart, but no code and nobody who waits, and says when its port is taken", async () => {
    await open();
    const { token } = await pair(), waits = (await ask(await newCode())).data, code = await newCode();
    await stop(); await start();
    expect((await device("GET", "/v1/device", { token })).data.state).toBe("allowed");
    expect([(await device("GET", "/v1/device", { token: waits.token })).status, (await ask(code)).status, (await app("POST", `devices/waiting/${waits.id}`)).status]).toEqual([401, 401, 409]);
    await ctx.deviceServer.close();
    const taken = net.createServer().listen(port, "127.0.0.1"); await new Promise((resolve) => taken.on("listening", resolve));
    await stop(); await start();
    expect((await ok("GET", "devices")).door).toMatchObject({ enabled: true, open: false, problem: { text: { key: "Another program uses port {port}. Choose another one." } } });
    await new Promise((resolve) => taken.close(resolve));
  });

  it("brings no device back with a backup, neither one of then nor the open door", async () => {
    const folder = path.join(workspaceDir, "../backups"); await mkdir(folder);
    await open();
    const { id, token } = await pair();
    await ok("PATCH", "settings", { advanced: { backupDir: folder } });
    const { backup } = await ok("POST", "backups");
    // Ended because it was lost, for example.
    await ok("DELETE", `devices/${id}`); const later = await pair({ name: "Later" });
    await ok("POST", "backups/restore", { workspace: ctx.workspaceDir, folder, name: backup.name, digest: backup.digest, confirm: true });
    await stop(); await start(true);
    expect(await ok("GET", "devices")).toMatchObject({ door: { enabled: false, open: false, address: "" }, waiting: [], devices: [] });
    await open();
    for (const one of [token, later.token]) expect((await device("GET", "/v1/device", { token: one })).status).toBe(401);
  });

  it("is on the list of what is allowed, and is taken back there at once", async () => {
    const list = async () => ((await ok("GET", "permissions")) as PermissionList).permissions.filter(({ kind }) => kind.startsWith("device"));
    const revoke = async (id: string) => ok("POST", "permissions/revoke", { items: (await list()).filter((item) => item.id === id).map(({ id, revision }) => ({ id, revision })) });
    expect(await list()).toEqual([]);
    await open(); const { id, token } = await pair({ may: ["note"] }); await note(token, "a private note");
    expect(await list()).toMatchObject([{ kind: "devices", level: "on", place: ADDRESS, lastUsed: expect.any(String) }, { id: `device:${id}`, kind: "device", name: "Phone", level: "on", may: ["note"], lastUsed: expect.any(String) }]);
    expect(await revoke("devices")).toMatchObject({ failed: [] });
    expect((await list()).map(({ kind, level }) => [kind, level])).toEqual([["device", "off"]]);
    await open(); expect(await revoke(`device:${id}`)).toMatchObject({ failed: [] });
    expect((await device("GET", "/v1/device", { token })).status).toBe(401);
    const { entries } = await ok("GET", "permissions/log") as { entries: PermissionLogEntry[] };
    expect(entries.reverse().map(({ event, name, level, by }) => [event, name, level, by].filter(Boolean).join(" "))).toEqual(
      ["granted on user", "granted Phone on user", "used Phone device", "revoked Phone off user", "revoked off user", "granted on user", "granted Phone on user", "revoked Phone off user"]);
    expect(JSON.stringify(entries)).not.toContain("private");
  });

  it("leaves no secret in the database, its files, the logs or another answer", async () => {
    await open();
    const secret = await newCode(), { data } = await ask(secret);
    const answers = [await ok("GET", "devices"), await ok("POST", `devices/waiting/${data.id}`), await ok("GET", "devices"), await ok("GET", "permissions"), await ok("GET", "bootstrap"), await ok("GET", "security")];
    await note(data.token, "Hello"); await ask("wrong"); await device("GET", "/v1/none", { token: data.token });
    const files = (await readdir(workspaceDir)).filter((name) => name.startsWith("solum.db"));
    const all = [JSON.stringify(answers), said.join("\n"), ...await Promise.all(files.map((name) => readFile(path.join(workspaceDir, name), "latin1")))];
    expect(files.length).toBeGreaterThan(0);
    for (const text of all) for (const one of [secret, data.token]) expect(text.includes(one)).toBe(false);
    // Nor does an agent have a tool for any of it.
    const tools = await fetch(`http://127.0.0.1:${ctx.port}/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(await tools.text()).not.toMatch(/device|pair/i);
  });

  it("has room for a few devices only, and says so before a code is made", async () => {
    const db = new OneDb({ workspaceDir: path.join(workspaceDir, "../full") }), devices = new Devices(db);
    devices.setDoor({ enabled: true, address: ADDRESS });
    const secret = () => new URL(devices.newCode().text).searchParams.get("secret")!;
    for (let i = 0; i < DEVICE_LIMITS.devices; i++) devices.allow(devices.ask(secret(), { name: `D${i}`, may: ["note"] })!.id);
    expect(secret).toThrow("These are 10 devices already");
    db.close();
  });
});
