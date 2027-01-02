import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { DEVICE_FILE_LIMITS, DEVICE_LIMITS, Devices, OneDb, type PermissionList, type PermissionLogEntry } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { INBOX_SERVER_LIMITS } from "./inboxServer.js";

const NAME = "my-mac.tail1234.ts.net", ADDRESS = `https://${NAME}:9443`;
/** All that a device can ask for. */
const KNOWS = ["note", "today", "done", "ahead", "files", "chat", "records", "change"];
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
  await start();
  // After Solum has its own, or it can be the same one.
  port = await freePort();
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
      let raw = ""; res.setEncoding("utf8").on("data", (chunk) => { raw += chunk; }).on("end", () => resolve({ status: res.statusCode!, headers: res.headers, data: raw ? JSON.parse(raw) : undefined }));
    });
    req.on("error", reject);
    req.end(body === undefined ? undefined : typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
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
const check = (token: string, id: string, done = true, key: string = crypto.randomUUID()) => device("POST", "/v1/done", { token, body: { id, done, key } });
const wish = (token: string, may: unknown) => device("POST", "/v1/rights", { token, body: { may } });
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
    expect((await device("GET", "/v1/device", { token })).data).toEqual({ state: "allowed", name: "John's phone", may: ["note", "today"], knows: KNOWS });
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
    expect(await ok("GET", "devices")).toEqual({ door: { enabled: false, port: 47824, address: "", questions: 50, awake: false, open: false, refused: 0, asked: 0 }, waiting: [], wishes: [], devices: [] });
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
    expect(await list()).toMatchObject([{ kind: "devices", level: "on", place: ADDRESS, lastUsed: expect.any(String) }, { id: `device:${id}`, kind: "device", name: "Phone", level: "on", may: ["note"], maySince: { note: expect.any(String) }, lastUsed: expect.any(String) }]);
    // What was given or taken after it was shown is not taken back unseen.
    const shown = (await list()).find((item) => item.id === `device:${id}`)!;
    await wish(token, ["done"]); await ok("POST", `devices/wishes/${(await ok("GET", "devices")).wishes[0].id}`);
    expect(await ok("POST", "permissions/revoke", { items: [{ id: shown.id, revision: shown.revision }] })).toMatchObject({ failed: [{ id: shown.id }] });
    expect((await list())[1]).toMatchObject({ may: ["note", "done"] });
    expect(await revoke("devices")).toMatchObject({ failed: [] });
    expect((await list()).map(({ kind, level }) => [kind, level])).toEqual([["device", "off"]]);
    await open(); expect(await revoke(`device:${id}`)).toMatchObject({ failed: [] });
    expect((await device("GET", "/v1/device", { token })).status).toBe(401);
    const { entries } = await ok("GET", "permissions/log") as { entries: PermissionLogEntry[] };
    expect(entries.reverse().map(({ event, name, level, by }) => [event, name, level, by].filter(Boolean).join(" "))).toEqual(
      ["granted on user", "granted Phone on user", "used Phone device", "granted Phone user", "revoked Phone off user", "revoked off user", "granted on user", "granted Phone on user", "revoked Phone off user"]);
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

  it("has exactly the rights that the switches left on at the pairing, and can ask for the others later", async () => {
    await open();
    const { data: { id, token } } = await ask(await newCode(), { may: ["note", "today", "done"] });
    // Never more than was shown, and never nothing.
    for (const may of [[], ["settings"], "note"]) expect((await app("POST", `devices/waiting/${id}`, { may })).status).toBe(400);
    const other = (await ask(await newCode(), { may: ["today"] })).data;
    expect((await app("POST", `devices/waiting/${other.id}`, { may: ["note"] })).status).toBe(400);
    expect((await ok("GET", "devices")).devices).toEqual([]);
    const { devices: [phone] } = await ok("POST", `devices/waiting/${id}`, { may: ["today", "note"] });
    expect(phone).toMatchObject({ may: ["note", "today"], mayNot: ["done"], since: { note: phone.pairedAt, today: phone.pairedAt } });
    expect((await check(token, "x")).status).toBe(403);
    expect((await wish(token, ["done"])).data).toMatchObject({ may: ["note", "today"], asks: ["done"] });
    const { wishes: [asked] } = await ok("GET", "devices");
    await ok("POST", `devices/wishes/${asked.id}`);
    expect((await device("GET", "/v1/device", { token })).data).toEqual({ state: "allowed", name: "Phone", may: ["note", "today", "done"], knows: KNOWS });
  });

  it("gets one more right with a yes in the app only, keeps its token and id, and gets nothing by a no or by waiting", async () => {
    await open();
    const { id, token } = await pair({ may: ["note"] }), first = await note(token, "Call Sam", "k1");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const pass = (ms: number) => vi.setSystemTime(Date.now() + ms), wishes = async () => (await ok("GET", "devices")).wishes;
    expect((await check(token, "x")).status).toBe(403);
    const asked = await wish(token, ["note", "done"]), [one] = await wishes();
    expect([asked.status, asked.data.asks, one]).toMatchObject([200, ["done"], { device: id, name: "Phone", may: ["note"], more: ["done"], until: asked.data.until }]);
    // The device cannot say yes itself, and neither can a stranger or the id of the device.
    for (const [method, route] of [["POST", `/api/devices/wishes/${one.id}`], ["POST", `/v1/rights/${one.id}`], ["PATCH", `/api/devices/${id}`]] as const) expect((await device(method, route, { token, body: { may: ["done"], right: "done", allowed: true } })).status).toBe(404);
    expect((await app("POST", `devices/wishes/${id}`)).status).toBe(409);
    expect((await app("POST", `devices/wishes/${one.id}`, { may: ["today"] })).status).toBe(400);
    // A no.
    await ok("DELETE", `devices/wishes/${one.id}`);
    expect([(await app("POST", `devices/wishes/${one.id}`)).status, (await check(token, "x")).status]).toEqual([409, 403]);
    const again = await wish(token, ["done"]);
    expect([again.status, Number(again.headers["retry-after"]), await wishes()]).toEqual([429, DEVICE_LIMITS.restMs / 1000, []]);
    // Another right is another question.
    expect((await wish(token, ["done", "today"])).data.asks).toEqual(["today"]);
    // Five minutes.
    pass(DEVICE_LIMITS.waitMs - 1_000); const [late] = await wishes(); expect(late.more).toEqual(["today"]);
    pass(1_000); expect(await wishes()).toEqual([]);
    expect([(await app("POST", `devices/wishes/${late.id}`)).status, (await device("GET", "/v1/today", { token })).status, (await wish(token, ["today"])).status]).toEqual([409, 403, 429]);
    expect((await device("GET", "/v1/device", { token })).data).toEqual({ state: "allowed", name: "Phone", may: ["note"], knows: KNOWS });
    pass(DEVICE_LIMITS.restMs);
    await wish(token, ["done"]); const [yes] = await wishes();
    expect(await ok("POST", `devices/wishes/${yes.id}`)).toMatchObject({ wishes: [], devices: [{ id, may: ["note", "done"], mayNot: ["today"], since: { done: new Date().toISOString() } }] });
    expect((await check(token, "x")).status).toBe(200);
    // The queue of the phone still has the note from before.
    expect((await note(token, "Call Sam", "k1")).data).toEqual(first.data); expect(notes()).toHaveLength(1);
  });

  it("shows one question for a hundred requests, and none for a stranger, one that waits, or after an end", async () => {
    await open();
    const { id, token } = await pair({ may: ["note"] }), waits = (await ask(await newCode())).data, before = (await ok("GET", "permissions/log")).entries.length;
    const answers = []; for (let i = 0; i < 100; i++) answers.push(await wish(token, i % 2 ? ["done"] : ["today", "done"]));
    expect(new Set(answers.map(({ status, data }) => JSON.stringify([status, data.asks, data.until]))).size).toBe(1);
    const { wishes } = await ok("GET", "devices");
    expect(wishes).toHaveLength(1); expect(wishes[0].more).toEqual(["today", "done"]);
    expect((await ok("GET", "permissions/log")).entries).toHaveLength(before);
    expect([(await wish(waits.token, ["done"])).status, (await wish("solum_device_" + "x".repeat(43), ["done"])).status]).toEqual([403, 401]);
    for (const may of [[], ["settings"], ["done", "*"], "done"]) expect((await wish(token, may)).status).toBe(400);
    expect((await wish(token, ["calendar"])).data.knows).toEqual(KNOWS);
    expect((await ask(await newCode(), { may: ["note", "calendar"] })).data.knows).toEqual(KNOWS);
    await ok("DELETE", `devices/${id}`);
    expect((await ok("GET", "devices")).wishes).toEqual([]);
    expect((await app("POST", `devices/wishes/${wishes[0].id}`)).status).toBe(409);
    // Closing the door ends a question too, and a restart as well, because it is nowhere but in memory.
    const next = await pair({ may: ["note"] }); await wish(next.token, ["done"]);
    await ok("PATCH", "devices", { enabled: false }); await open(); expect((await ok("GET", "devices")).wishes).toEqual([]);
    await wish(next.token, ["done"]); await stop(); await start(); expect((await ok("GET", "devices")).wishes).toEqual([]);
  });

  it("loses one right at once, also for a request on its way, and keeps the others", async () => {
    await open();
    const { id, token } = await pair({ may: ["note", "today"] }), other = await pair({ name: "Tablet" });
    const slow = (given: string) => {
      const body = JSON.stringify({ text: "On its way", key: "slow" }), heard = { text: "" };
      const socket = net.connect(port, "127.0.0.1").on("data", (chunk) => { heard.text += chunk; }).on("error", () => {});
      socket.write(`POST /v1/note HTTP/1.1\r\nHost: ${NAME}\r\nAuthorization: Bearer ${given}\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 10)}`);
      return { heard, finish: () => socket.write(body.slice(10)) };
    };
    const mine = slow(token), theirs = slow(other.token);
    await vi.waitFor(() => expect((ctx.deviceServer as any).connections.size).toBe(2));
    expect((await ok("PATCH", `devices/${id}`, { right: "note", allowed: false })).devices[0]).toMatchObject({ may: ["today"], mayNot: ["note"] });
    mine.finish(); theirs.finish();
    await vi.waitFor(() => expect([mine.heard.text.slice(9, 12), theirs.heard.text.slice(9, 12)]).toEqual(["403", "200"]));
    expect(notes()).toHaveLength(1);
    expect((await device("GET", "/v1/today", { token })).status).toBe(200);
    // It cannot make the question come up at once again. The user can switch it on again, and nothing that it never asked for.
    expect((await wish(token, ["note"])).status).toBe(429);
    expect((await app("PATCH", `devices/${id}`, { right: "done", allowed: true })).status).toBe(400);
    for (const body of [{ right: "note" }, { right: "settings", allowed: true }, { allowed: true }]) expect((await app("PATCH", `devices/${id}`, body)).status).toBe(400);
    await ok("PATCH", `devices/${id}`, { right: "note", allowed: true });
    expect((await note(token, "Again")).status).toBe(200);
    // Without any right it is still the same device.
    for (const right of ["note", "today"]) await ok("PATCH", `devices/${id}`, { right, allowed: false });
    expect((await device("GET", "/v1/device", { token })).data).toMatchObject({ state: "allowed", may: [] });
    const { entries } = await ok("GET", "permissions/log") as { entries: PermissionLogEntry[] };
    expect(entries.filter(({ capability }) => capability).reverse().map(({ event, name, target, by }) => [event, name, target, by])).toEqual(
      [["revoked", "Phone", "note", "user"], ["granted", "Phone", "note", "user"], ["revoked", "Phone", "note", "user"], ["revoked", "Phone", "today", "user"]]);
  });

  it("answers the question that was shown and no other, also when a switch has answered a part of it", async () => {
    await open();
    const { id, token } = await pair({ may: ["note"] });
    await wish(token, ["today", "done"]); const [shown] = (await ok("GET", "devices")).wishes;
    const { wishes: [left] } = await ok("PATCH", `devices/${id}`, { right: "today", allowed: true });
    expect([left.id === shown.id, left.more]).toEqual([false, ["done"]]);
    expect((await app("POST", `devices/wishes/${shown.id}`)).status).toBe(409);
    expect((await device("GET", "/v1/device", { token })).data.may).toEqual(["note", "today"]);
  });

  it("checks a task of today off once and takes it back, as a click does, with its name and Undo in the history", async () => {
    await open();
    const { token } = await pair({ may: ["today", "done"] });
    const task = ctx.db.createRecord({ type: "task", title: "Pay rent", dueAt: "2020-01-02", status: "in_progress", provenance: "user_direct" }), history = async () => (await ok("GET", `records/${task.id}/history`)).changes;
    expect((await device("GET", "/v1/today", { token })).data.items.map(({ id }: any) => id)).toContain(task.id);
    const answers = await Promise.all([check(token, task.id, true, "k1"), check(token, task.id, true, "k1")]);
    for (const { status, data } of answers) expect([status, data]).toEqual([200, { id: task.id, state: "done" }]);
    expect(ctx.db.getRecord(task.id)).toMatchObject({ title: "Pay rent", status: "done", dueAt: "2020-01-02", provenance: "user_direct" });
    expect(await history()).toMatchObject([{ action: "edit", actor: "device", before: { status: "in_progress" }, receipt: { from: { by: "device", name: "Phone" }, state: "current" } }]);
    // Undo in the app. What the phone sends once more does not win over it.
    const [{ receipt }] = await history(), undone = await fetch(`http://127.0.0.1:${ctx.port}/api/records/${task.id}/changes/${receipt.id}/undo`, { method: "POST", headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, body: "{}" });
    expect(undone.status).toBe(200);
    expect((await check(token, task.id, true, "k1")).data.state).toBe("open");
    expect(ctx.db.getRecord(task.id)!.status).toBe("in_progress");
    // Checked off anew, and taken back from the phone: it is what it was before.
    expect((await check(token, task.id, true, "k2")).data.state).toBe("done");
    expect((await check(token, task.id, false, "k3")).data.state).toBe("open");
    expect(ctx.db.getRecord(task.id)!.status).toBe("in_progress");
    expect((await check(token, task.id, true, "k2")).data.state).toBe("open");
    expect((await history())).toHaveLength(4);
    // One that was done in the meantime anyway. The user opens it again before the phone has heard the answer.
    await ok("PATCH", `records/${task.id}`, { status: "done" });
    expect((await check(token, task.id, true, "k4")).data.state).toBe("done");
    await ok("PATCH", `records/${task.id}`, { status: "todo" });
    expect((await check(token, task.id, true, "k4")).data.state).toBe("open");
  });

  it("says what is true of a task that it cannot check off, and changes nothing else", async () => {
    await open();
    const { token } = await pair({ may: ["done"] }), add = (type: "task" | "note" | "event", more: object = {}) => ctx.db.createRecord({ type, title: "Private title", dueAt: "2020-01-02", provenance: "user_direct", ...more }).id;
    const deleted = add("task"), gone = add("note"), later = add("task", { dueAt: "2999-01-01" }), never = add("task", { dueAt: undefined }), put = add("task", { status: "archived" }), text = add("note"), event = add("event");
    await ok("DELETE", `records/${deleted}`); await ok("DELETE", `records/${gone}`);
    const answers = []; for (const id of [deleted, later, never, put, text, event, gone, "no-such-id"]) answers.push(await check(token, id));
    expect(answers.map(({ status, data }) => [status, data.state])).toEqual([[200, "trash"], [200, "open"], [200, "open"], [200, "archived"], [200, "missing"], [200, "missing"], [200, "missing"], [200, "missing"]]);
    expect(JSON.stringify(answers.map(({ data }) => data))).not.toContain("Private");
    expect([later, never, put, text, event].map((id) => ctx.db.getRecord(id)!.status)).toEqual([ctx.db.getRecord(later)!.status, ctx.db.getRecord(never)!.status, "archived", ctx.db.getRecord(text)!.status, ctx.db.getRecord(event)!.status]);
    for (const id of [later, never, put, text, event]) expect((await ok("GET", `records/${id}/history`)).changes).toEqual([]);
    for (const body of [{ id: later, key: "k" }, { id: later, done: "yes", key: "k" }, { id: later, done: true }, { done: true, key: "k" }, { id: later, done: true, key: " " }, { id: "x".repeat(201), done: true, key: "k" }]) expect((await device("POST", "/v1/done", { token, body })).status, JSON.stringify(body).slice(0, 80)).toBe(400);
    // More in the request changes nothing more.
    const task = add("task"); await device("POST", "/v1/done", { token, body: { id: task, done: true, key: "k", title: "Changed", status: "archived" } });
    expect(ctx.db.getRecord(task)).toMatchObject({ title: "Private title", status: "done" });
  });

  it("shows the next two weeks with titles and times only, says up to when, and sends nothing again when nothing has changed", async () => {
    await open();
    const { token } = await pair({ may: ["ahead"] }), look = (headers: http.OutgoingHttpHeaders = {}) => device("GET", "/v1/ahead", { token, headers });
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(2030, 0, 2, 12) });
    const at = (day: number, hour: number) => new Date(2030, 0, day, hour).toISOString(), secret = "private words";
    const add = (type: "task" | "event" | "capture" | "note", title: string, more: object) => ctx.db.createRecord({ type, title, body: secret, provenance: "web", tags: ["private"], ...more }).id;
    const flight = add("event", "Flight", { startAt: at(5, 9), endAt: at(5, 11), properties: { timeZone: "Asia/Seoul", location: secret, calendar: secret, link: `https://${secret}` } });
    add("event", "Trip", { startAt: "2030-01-01", endAt: "2030-01-03", properties: { timeZone: secret } }); add("task", "This morning", { dueAt: at(2, 8) }); add("task", "Done", { dueAt: "2030-01-04", status: "done" }); add("task", "Last day", { dueAt: "2030-01-15" });
    for (const [title, more] of [["Yesterday", { dueAt: "2030-01-01" }], ["Too late", { dueAt: "2030-01-16" }], ["Archived", { dueAt: "2030-01-04", status: "archived" }], ["No day", {}], ["No date", { dueAt: "soon" }]] as const) add("task", title, more);
    add("note", "A note", { dueAt: "2030-01-04" }); add("capture", "A screen", { startAt: at(4, 9) });
    const first = await look(), { data } = first;
    expect(data).toMatchObject({ day: "2030-01-02", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, until: new Date(2030, 0, 16).toISOString(), more: false });
    expect(data.items.map(({ id: _, ...item }: any) => item)).toEqual([
      { type: "event", title: "Trip", allDay: true, startAt: "2030-01-01", endAt: "2030-01-03", done: false }, { type: "task", title: "This morning", allDay: false, dueAt: at(2, 8), done: false },
      { type: "task", title: "Done", allDay: true, dueAt: "2030-01-04", done: true }, { type: "event", title: "Flight", allDay: false, startAt: at(5, 9), endAt: at(5, 11), timeZone: "Asia/Seoul", done: false, tell: new Date(2030, 0, 5, 8, 50).toISOString() },
      { type: "task", title: "Last day", allDay: true, dueAt: "2030-01-15", done: false, tell: "2030-01-15T09:00" }]);
    expect(data.items[3].id).toBe(flight); expect(JSON.stringify(data)).not.toContain("private");
    // The same again has no body. A change, and the next day, bring all of it.
    const mark = first.headers.etag!, raw = await look({ "If-None-Match": `W/${mark}, "x"` });
    expect([raw.status, raw.data, raw.headers.etag]).toEqual([304, undefined, mark]);
    ctx.db.updateRecord(flight, { title: "Flight home" });
    expect([(await look({ "If-None-Match": mark })).status, (await look()).data.items[3].title]).toEqual([200, "Flight home"]);
    vi.setSystemTime(new Date(2030, 0, 3, 0, 1));
    expect((await look()).data).toMatchObject({ day: "2030-01-03", until: new Date(2030, 0, 17).toISOString() });
    // The list of today is another right.
    expect([(await device("GET", "/v1/today", { token })).status, (await device("POST", "/v1/ahead", { token, body: {} })).status]).toEqual([403, 405]);
  });

  it("reads today and ahead in the time zone the phone names, and as before without one", async () => {
    await open();
    const { token } = await pair({ may: ["today", "ahead"] });
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2030-01-02T12:00:00.000Z") });
    // In Kiritimati (UTC+14) it is already 3 January, while the computer is on the 2nd.
    const add = (type: "task" | "event", title: string, more: object) => ctx.db.createRecord({ type, title, provenance: "user_direct", ...more }).id;
    const late = add("task", "Late on phone", { dueAt: "2030-01-02" }), today = add("task", "Today on phone", { dueAt: "2030-01-03" }), dinner = add("event", "Dinner on phone", { startAt: "2030-01-03T05:00:00.000Z" });
    const phone = await device("GET", "/v1/today?timeZone=Pacific%2FKiritimati", { token });
    expect([phone.status, phone.data.day, phone.data.timeZone]).toEqual([200, "2030-01-03", "Pacific/Kiritimati"]);
    expect(phone.data.items.map(({ id, title, overdue }: any) => [id, title, overdue])).toEqual(expect.arrayContaining([[late, "Late on phone", true], [today, "Today on phone", false], [dinner, "Dinner on phone", false]]));
    // The same request without a zone is the computer's day, as before.
    const computer = await device("GET", "/v1/today", { token }), zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect([computer.data.day, computer.data.timeZone]).toEqual(["2030-01-02", zone]);
    expect(computer.data.items.find(({ id }: any) => id === late)?.overdue).toBe(false);
    expect(computer.data.items.map(({ id }: any) => id)).not.toContain(today);
    // The next two weeks also begin on the phone's day and say up to when they are whole.
    const ahead = await device("GET", "/v1/ahead?timeZone=Pacific%2FKiritimati", { token });
    expect([ahead.status, ahead.data.day, ahead.data.timeZone, ahead.data.until]).toEqual([200, "2030-01-03", "Pacific/Kiritimati", "2030-01-16T10:00:00.000Z"]);
    const shown = ahead.data.items.map(({ id }: any) => id);
    expect(shown).toEqual(expect.arrayContaining([today, dinner]));
    expect(shown).not.toContain(late);
    // A zone that Solum does not know is refused, and the list is not made on another clock.
    for (const bad of ["Mars%2FOlympus", "%2B09%3A00", ""]) expect([(await device("GET", `/v1/today?timeZone=${bad}`, { token })).status, (await device("GET", `/v1/ahead?timeZone=${bad}`, { token })).status]).toEqual([400, 400]);
    // Another zone is another answer, also for the ETag.
    const mark = ahead.headers.etag!, same = await device("GET", "/v1/ahead?timeZone=Pacific%2FKiritimati", { token, headers: { "If-None-Match": mark } });
    const other = await device("GET", "/v1/ahead?timeZone=UTC", { token, headers: { "If-None-Match": mark } });
    expect([same.status, other.status]).toEqual([304, 200]);
  });

  it("says that a list is cut, and up to when it is whole then", async () => {
    const db = new OneDb({ workspaceDir: path.join(workspaceDir, "../many") }), devices = new Devices(db, () => new Date(2030, 0, 2, 12).getTime());
    const at = (minute: number) => new Date(2030, 0, 3, 0, minute).toISOString(), add = (minute: number) => db.createRecord({ type: "task", title: `T${minute}`, dueAt: at(minute), provenance: "user_direct" });
    db.transaction(() => { for (let i = 0; i < DEVICE_LIMITS.ahead - 1; i++) add(i); for (let i = 0; i < 3; i++) add(DEVICE_LIMITS.ahead); });
    const list = devices.ahead({ id: "d", name: "Phone" });
    expect([list.items.length, list.more, list.until]).toEqual([DEVICE_LIMITS.ahead - 1, true, at(DEVICE_LIMITS.ahead)]);
    db.close();
  });

  it("has room for a few devices only, and says so before a code is made", async () => {
    const db = new OneDb({ workspaceDir: path.join(workspaceDir, "../full") }), devices = new Devices(db);
    devices.setDoor({ enabled: true, address: ADDRESS });
    const secret = () => new URL(devices.newCode().text).searchParams.get("secret")!;
    for (let i = 0; i < DEVICE_LIMITS.devices; i++) devices.allow(devices.ask(secret(), { name: `D${i}`, may: ["note"] })!.id);
    expect(secret).toThrow("These are 10 devices already");
    db.close();
  });

  it("knows a device that an older Solum has paired, with all that it had since then", async () => {
    const dir = path.join(workspaceDir, "../old"), db = new OneDb({ workspaceDir: dir }), at = Date.UTC(2026, 5, 1);
    db.sqlite.exec("CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL, may TEXT NOT NULL, paired_at INTEGER NOT NULL, last_seen_at INTEGER)");
    db.sqlite.prepare("INSERT INTO devices VALUES ('d1', 'Phone', ?, '[\"note\",\"today\"]', ?, NULL)").run("0".repeat(64), at);
    const devices = new Devices(db), since = new Date(at).toISOString();
    expect(devices.list()).toEqual([{ id: "d1", name: "Phone", may: ["note", "today"], reads: { kinds: [], tags: null }, since: { note: since, today: since }, mayNot: [], pairedAt: since }]);
    devices.wish("d1", ["done"]);
    expect(devices.allowMore(devices.wishes()[0]!.id)).toMatchObject({ may: ["note", "today", "done"], since: { note: since } });
    expect(devices.setRight("d1", "today", false)).toMatchObject({ may: ["note", "done"], mayNot: ["today"], since: { note: since } });
    expect(new Devices(db).list()).toEqual(devices.list());
    // Of the requests that it knows again, the newest stay.
    const task = db.createRecord({ type: "task", title: "Daily", dueAt: "2020-01-01", provenance: "user_direct" }), phone = devices.get("d1")!, kept = () => db.sqlite.prepare("SELECT count(*) AS n FROM device_requests").get()!.n;
    for (let i = 0; i < DEVICE_LIMITS.requests + 5; i++) devices.checkOff(phone, { id: "none", done: true, key: `k${i}` });
    expect([kept(), devices.checkOff(phone, { id: task.id, done: true, key: "k" }).state, kept()]).toEqual([DEVICE_LIMITS.requests, "done", DEVICE_LIMITS.requests]);
    devices.end("d1"); expect(kept()).toBe(0);
    db.close();
  });
});

/** 8 by 8 points on their side, with a made-up place in Exif, XMP and a comment. */
const PHOTO = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/4QB4RXhpZgAATU0AKgAAAAgAAwEOAAIAAAAHAAAAMgESAAMAAAABAAYAAIglAAQAAAABAAAAOgAAAABTRUNSRVQAAAACAAEAAgAAAAJOAAAAAAIABQAAAAMAAABYAAAAAAAAADsAAAABAAAAEwAAAAEAAAAtAAAAAf/hAHpodHRwOi8vbnMuYWRvYmUuY29tL3hhcC8xLjAvADx4OnhtcG1ldGEgeG1sbnM6eD0iYWRvYmU6bnM6bWV0YS8iPjxleGlmOkdQU0xhdGl0dWRlPlNFQ1JFVDwvZXhpZjpHUFNMYXRpdHVkZT48L3g6eG1wbWV0YT7//gAIU0VDUkVU/9sAQwAQCwwODAoQDg0OEhEQExgoGhgWFhgxIyUdKDozPTw5Mzg3QEhcTkBEV0U3OFBtUVdfYmdoZz5NcXlwZHhcZWdj/9sAQwEREhIYFRgvGhovY0I4QmNjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2NjY2Nj/8AAEQgACAAIAwEiAAIRAQMRAf/EABUAAQEAAAAAAAAAAAAAAAAAAAAE/8QAGBABAAMBAAAAAAAAAAAAAAAAAAQFIjH/xAAVAQEBAAAAAAAAAAAAAAAAAAACBP/EABsRAAIBBQAAAAAAAAAAAAAAAAMEAAESEyEx/9oADAMBAAIRAxEAPwCSBScyAnKwS7saLRcNNz//2Q==", "base64");
/** The same with `size` bytes: what a phone puts into a photo goes on after the tables. */
function photoOf(size: number): Buffer {
  const at = PHOTO.indexOf(Buffer.from([0xff, 0xda])) + 14, more = Buffer.alloc(size - PHOTO.length);
  // No 0xff in it, which would be a marker.
  for (let i = 0; i < more.length; i++) more[i] = (i * 31 + (i >> 8)) % 255;
  return Buffer.concat([PHOTO.subarray(0, at), more, PHOTO.subarray(at)]);
}

describe("photos and files from a device", () => {
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex"), incoming = () => readdir(path.join(workspaceDir, "incoming")).catch(() => [] as string[]);
  const begin = (token: string, bytes: Buffer | number, more: object = {}) => device("POST", "/v1/files", { token, body: { key: crypto.randomUUID(), name: "IMG_1.jpg", size: typeof bytes === "number" ? bytes : bytes.length, ...more } });
  const part = (token: string, id: string, at: number, bytes: Buffer) => device("PUT", `/v1/files/${id}?at=${at}`, { token, body: bytes });
  const end = (token: string, id: string, bytes: Buffer) => device("POST", `/v1/files/${id}/done`, { token, body: { size: bytes.length, sha256: sha(bytes) } });
  const look = (token: string, id: string) => device("GET", `/v1/files/${id}`, { token });
  async function send(token: string, bytes: Buffer, more: object = {}) {
    const { data, status } = await begin(token, bytes, more);
    if (status !== 200 || data.state === "saved") return { status, data };
    const sent = await part(token, data.id, data.at, bytes);
    return sent.status === 200 ? end(token, data.id, bytes) : sent;
  }
  const kept = async (note: string) => Promise.all(ctx.db.getRecord(note)!.attachments.map(async ({ name, mimeType, kind, sizeBytes, relativePath }) => ({ name, mimeType, kind, sizeBytes, relativePath, bytes: await readFile(path.join(workspaceDir, relativePath)) })));
  /** A part of which only `until` bytes are sent, and then the connection is gone. */
  async function breaks(token: string, id: string, at: number, bytes: Buffer, until: number) {
    const socket = net.connect(port, "127.0.0.1").on("error", () => {});
    socket.write(`PUT /v1/files/${id}?at=${at} HTTP/1.1\r\nHost: ${NAME}\r\nAuthorization: Bearer ${token}\r\nContent-Length: ${bytes.length - at}\r\n\r\n`);
    socket.write(bytes.subarray(at, until));
    await vi.waitFor(async () => expect((await stat(path.join(workspaceDir, "incoming", `${id}.part`))).size).toBe(until));
    return socket;
  }

  it("has a photo of 10 MB once and whole after three broken connections, without its place, in the note that was written with it", async () => {
    await open();
    const { token } = await pair({ may: ["files"] }), bytes = photoOf(10_000_000), said = { key: "k1", text: "The harbor #trip\nat noon" };
    const { data: { id, at, until } } = await begin(token, bytes, said);
    expect([at, Date.parse(until) - Date.now() > 23 * 3_600_000]).toEqual([0, true]);
    let from = 0;
    for (const to of [3_000_001, 3_000_002, 7_500_000]) {
      const socket = await breaks(token, id, from, bytes, to);
      // Once the phone comes again before solumd has noticed anything.
      if (to !== 7_500_000) socket.destroy();
      from = (await look(token, id)).data.at;
      expect(from).toBe(to);
    }
    // The answer to the start says the same, and a part for another place is not taken.
    expect((await begin(token, bytes, said)).data).toMatchObject({ id, state: "open", at: from });
    expect(await part(token, id, 5, Buffer.from("x"))).toMatchObject({ status: 409, data: { why: "offset", at: from } });
    expect((await end(token, id, bytes)).data).toMatchObject({ why: "offset", at: from });
    expect((await part(token, id, from, bytes.subarray(from))).data).toMatchObject({ state: "open", at: bytes.length });
    // Its end, twice at once, and all of it once more from a queue that has heard nothing.
    const [first, twice] = await Promise.all([end(token, id, bytes), end(token, id, bytes)]), again = [await end(token, id, bytes), await begin(token, bytes, said), await part(token, id, 0, bytes)];
    expect(first).toMatchObject({ status: 200, data: { id, state: "saved", at: bytes.length } });
    for (const answer of [twice, ...again]) expect(answer.data).toEqual(first.data);
    const [note, ...others] = notes(); expect(others).toEqual([]);
    expect(note).toMatchObject({ id: first.data.saved, title: "The harbor", body: "at noon", tags: ["trip"], status: "inbox", provenance: "user_direct", properties: { device: "Phone" } });
    const [file, ...more] = await kept(note!.id); expect(more).toEqual([]);
    expect(file).toMatchObject({ name: "IMG_1.jpg", mimeType: "image/jpeg", kind: "image", sizeBytes: file!.bytes.length, relativePath: expect.stringMatching(/^uploads\/[\w-]{36}-from-device\.jpg$/) });
    // The picture is every byte of it, and the place is in none.
    const scan = (b: Buffer) => b.subarray(b.indexOf(Buffer.from([0xff, 0xda])));
    expect(scan(file!.bytes).equals(scan(bytes))).toBe(true);
    // The last one is where the GPS part begins in Exif.
    for (const place of ["SECRET", "GPS", "xmpmeta", "\x88\x25\0\x04"]) expect([place, bytes.includes(place, 0, "latin1"), file!.bytes.includes(place, 0, "latin1")]).toEqual([place, true, false]);
    expect(await incoming()).toEqual([]);
    // The app shows it as every picture.
    const shown = JSON.stringify(await ok("GET", `attachments/${ctx.db.getRecord(note!.id)!.attachments[0]!.id}/image`));
    expect([shown.includes("image/jpeg"), shown.includes(file!.bytes.toString("base64"))]).toEqual([true, true]);
    // The text of the note is not kept a second time.
    expect(ctx.db.sqlite.prepare("SELECT name, note, text FROM device_uploads").all().map((row) => ({ ...row }))).toEqual([{ name: "", note: "", text: "" }]);
  });

  it("takes a file once more from the beginning when it is not the one that was sent", async () => {
    await open();
    const { token } = await pair({ may: ["files"] }), { data: { id } } = await begin(token, PHOTO), wrong = Buffer.from(PHOTO); wrong[300]! ^= 1;
    await part(token, id, 0, wrong);
    expect(await end(token, id, PHOTO)).toMatchObject({ status: 409, data: { why: "damaged", at: 0 } });
    expect(notes()).toEqual([]);
    await part(token, id, 0, PHOTO);
    expect((await end(token, id, PHOTO)).data.state).toBe("saved");
    expect(notes()).toMatchObject([{ title: "IMG_1.jpg", body: "" }]);
  });

  it("puts several files into one note, also one that was sent before, and loses none when that note was deleted", async () => {
    await open();
    const { token } = await pair({ may: ["note", "files"] }), said = { text: "Receipts", note: "n1" }, written = (await note(token, "Receipts", "n1")).data.saved;
    const all = [await send(token, PHOTO, { ...said, key: "a" }), await send(token, Buffer.from("%PDF-1.7 a bill"), { ...said, key: "b", name: "bill.pdf" })];
    expect(all.map(({ data }) => data.saved)).toEqual([written, written]);
    expect((await kept(written)).map(({ name, mimeType, kind }) => [name, mimeType, kind])).toEqual([["IMG_1.jpg", "image/jpeg", "image"], ["bill.pdf", "application/pdf", "file"]]);
    await ok("DELETE", `records/${written}`);
    const late = (await send(token, PHOTO, { ...said, key: "c" })).data.saved;
    expect([late === written, notes().map(({ id, title }) => [id, title]), (await kept(late)).length]).toEqual([false, [[late, "Receipts"]], 1]);
    // And one that is sent again after its note is gone does not come back.
    await ok("DELETE", `records/${late}`);
    expect((await send(token, PHOTO, { ...said, key: "c" })).data).toMatchObject({ state: "saved", saved: late });
    expect(notes()).toEqual([]);
  });

  it("says why it does not take a file, and leaves nothing of it", async () => {
    await open();
    const { token } = await pair({ may: ["files"] }), { files } = ctx.devices, disk = { ...files.disk };
    expect(await begin(token, DEVICE_FILE_LIMITS.file + 1)).toMatchObject({ status: 413, data: { why: "too_large" } });
    for (const body of [{ size: 0 }, { size: 1.5 }, { size: "9" }, { name: " " }, { name: "x".repeat(201) }, { key: "" }, { note: " " }, { text: "x".repeat(DEVICE_LIMITS.note + 1) }, { keepPlace: "yes" }]) expect((await begin(token, PHOTO, body)).status, JSON.stringify(body).slice(0, 60)).toBe(400);
    // A disk that is full at the start, one that gets full in the middle, and one that is full when the photo is written without its place.
    files.disk.free = () => DEVICE_FILE_LIMITS.room + 2 * PHOTO.length - 1;
    expect(await begin(token, PHOTO)).toMatchObject({ status: 507, data: { why: "no_room" } });
    files.disk.free = disk.free;
    const large = photoOf(3_000_000), { data: { id } } = await begin(token, large);
    files.disk.write = async (file, bytes, at) => { if (at > 1_000_000) throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" }); return disk.write(file, bytes.subarray(0, 10_000), at); };
    expect(await part(token, id, 0, large)).toMatchObject({ status: 507, data: { why: "no_room", error: "There is not enough free space on the computer." } });
    files.disk.write = disk.write;
    expect([await incoming(), (await look(token, id)).status]).toEqual([[], 404]);
    const second = (await begin(token, large)).data.id; await part(token, second, 0, large);
    files.disk.free = () => 0;
    expect([(await end(token, second, large)).data.why, await incoming(), await readdir(path.join(workspaceDir, "uploads")).catch(() => [])]).toEqual(["no_room", [], []]);
    files.disk.free = disk.free;
    // More than was said, and more at once than a device can have.
    const third = (await begin(token, 10)).data.id;
    expect((await part(token, third, 0, large)).data.why).toBe("too_large");
    await device("DELETE", `/v1/files/${third}`, { token }); expect((await look(token, third)).status).toBe(404);
    for (let i = 0; i < DEVICE_FILE_LIMITS.open; i++) expect((await begin(token, 10)).status).toBe(200);
    expect(await begin(token, 10)).toMatchObject({ status: 429, data: { why: "too_many" } });
    expect(notes()).toEqual([]);
    expect(said.join()).not.toContain("space");
  });

  it("takes only so much from one device in a day, and says when there is more", async () => {
    await open();
    const { id, token } = await pair({ may: ["files"] }), other = await pair({ name: "Tablet", may: ["files"] }), hour = 3_600_000, now = Date.now();
    const add = ctx.db.sqlite.prepare("INSERT INTO device_uploads (id, device_id, size, started_at, name, note, text, keep_place, saved) VALUES (?, ?, ?, ?, '', '', '', 0, 'n')");
    add.run("a".repeat(32), id, 600_000_000, now - 20 * hour); add.run("b".repeat(32), id, 390_000_000, now - 10 * hour); add.run("c".repeat(32), id, 900_000_000, now - 25 * hour);
    expect((await begin(token, 10_000_000)).status).toBe(200);
    const full = await begin(token, 1);
    expect(full).toMatchObject({ status: 429, data: { why: "day_full" } }); expect(Math.abs(Number(full.headers["retry-after"]) - 4 * 3_600)).toBeLessThan(60);
    expect((await begin(other.token, 1)).status).toBe(200);
  });

  it("keeps the place only when the person wants that, and refuses a film rather than keeping it unasked", async () => {
    await open();
    const { token } = await pair({ may: ["files"] }), film = Buffer.concat([Buffer.from("\0\0\0\x18ftypqt  \0\0\0\0"), Buffer.alloc(200_000, "SECRET")]);
    const bytes = async ({ data }: { data: any }) => (await kept(data.saved))[0]!;
    expect((await bytes(await send(token, PHOTO, { keepPlace: true }))).bytes.equals(PHOTO)).toBe(true);
    const { data: { id } } = await begin(token, film, { name: "film.mov" });
    expect(await part(token, id, 0, film)).toMatchObject({ status: 415, data: { why: "place" } });
    // Also when its beginning comes byte by byte, and a photo that nobody can read.
    const slow = (await begin(token, film, { name: "film.mov" })).data.id; await part(token, slow, 0, film.subarray(0, 3)); await part(token, slow, 3, film.subarray(3));
    expect((await end(token, slow, film)).data.why).toBe("place");
    expect((await send(token, Buffer.concat([PHOTO.subarray(0, 100), Buffer.from("SECRET")]))).data.why).toBe("place");
    expect([await incoming(), notes().length]).toEqual([[], 1]);
    expect(await bytes(await send(token, film, { name: "film.mov", keepPlace: true }))).toMatchObject({ mimeType: "video/quicktime", kind: "file", sizeBytes: film.length });
  });

  it("knows a file by its content, cleans its name, and starts nothing", async () => {
    await open();
    const { token } = await pair({ may: ["files"] }), page = "<script>alert(1)</script>";
    const names = []; for (const [name, bytes] of [["../../.ssh/authorized_keys", Buffer.from("ssh words")], ["C:\\Windows\\run.exe", PHOTO], ["page.html", Buffer.from(page)], ["photo\u202egnp.exe", Buffer.from("MZ\0\x01")], ["a.jpg", Buffer.from("#!/bin/sh\nrm -rf ~")], ["...", PHOTO], [`${"long ".repeat(39)}.jpg`, PHOTO]] as const) {
      const { data } = await send(token, bytes, { name, text: "x" }), [file] = await kept(data.saved);
      names.push([file!.name, file!.mimeType, file!.kind]);
      expect(file!.relativePath).toMatch(/^uploads\/[\w-]{36}-from-device(\.jpg)?$/);
      if (process.platform !== "win32") expect((await stat(path.join(workspaceDir, file!.relativePath))).mode & 0o777).toBe(0o600);
    }
    expect(names).toEqual([["authorized_keys", "text/plain", "file"], ["run.exe.jpg", "image/jpeg", "image"], ["page.html", "text/plain", "file"], ["photo gnp.exe", "application/octet-stream", "file"], ["a.jpg", "text/plain", "file"], ["file.jpg", "image/jpeg", "image"], [`${"long ".repeat(20).trim()}.jpg`, "image/jpeg", "image"]]);
  });

  it("is a right of its own, and a file is only of the device that sends it", async () => {
    await open();
    const { token } = await pair({ may: ["files"] }), other = await pair({ name: "Tablet", may: ["files"] }), without = await pair({ name: "Watch", may: ["note", "today", "done", "ahead"] });
    const { data: { id } } = await begin(token, PHOTO);
    expect([(await note(token, "A note alone")).status, (await begin(without.token, PHOTO)).status, (await part(without.token, id, 0, PHOTO)).status, (await look(without.token, id)).status]).toEqual([403, 403, 403, 403]);
    const strange = [await look(other.token, id), await part(other.token, id, 0, PHOTO), await end(other.token, id, PHOTO), await device("DELETE", `/v1/files/${id}`, { token: other.token })];
    for (const { status, data } of strange) expect([status, data]).toEqual([404, (await look(other.token, "0".repeat(32))).data]);
    expect((await part("solum_device_" + "x".repeat(43), id, 0, PHOTO)).status).toBe(401);
    for (const route of [`/v1/files/${id}/`, "/v1/files/../note", `/v1/files/${id.slice(1)}`, "/v1/files/..%2f..%2fsolum.db"]) expect((await device("PUT", route, { token, body: PHOTO })).status, route).toBe(route.includes("..") && !route.includes("%") ? 405 : 404);
    for (const at of ["", "?at=-1", "?at=x", "?at=1e3"]) expect((await device("PUT", `/v1/files/${id}${at}`, { token, body: PHOTO })).status).toBe(400);
    for (const body of [{}, { size: PHOTO.length }, { size: PHOTO.length, sha256: "abc" }]) expect((await device("POST", `/v1/files/${id}/done`, { token, body })).status).toBe(400);
    expect((await device("POST", `/v1/files/${id}`, { token, body: {} })).headers.allow).toBe("GET, PUT, DELETE");
    expect((await look(token, id)).data.at).toBe(0);
  });

  it("stops and is gone at once when the right is taken away or the device is ended, and leaves the others alone", async () => {
    await open();
    const { id: phone, token } = await pair({ may: ["files", "today"] }), other = await pair({ name: "Tablet", may: ["files"] }), bytes = photoOf(100_000);
    const mine = (await begin(token, bytes)).data.id, waits = (await begin(token, bytes)).data.id, theirs = (await begin(other.token, bytes)).data.id;
    const socket = await breaks(token, mine, 0, bytes, 40_000), heard = new Promise<string>((resolve) => { let all = ""; socket.on("data", (chunk) => { all += chunk; }).on("close", () => resolve(all)); });
    await part(token, waits, 0, bytes.subarray(0, 50)); await part(other.token, theirs, 0, bytes.subarray(0, 60));
    await ok("PATCH", `devices/${phone}`, { right: "files", allowed: false });
    socket.write(bytes.subarray(40_000));
    expect(await heard).toMatch(/^HTTP\/1\.1 404 /);
    expect([await incoming(), (await device("GET", "/v1/today", { token })).status, (await look(token, waits)).status]).toEqual([[`${theirs}.part`], 200, 403]);
    // Given back, it begins anew.
    await ok("PATCH", `devices/${phone}`, { right: "files", allowed: true });
    expect([(await look(token, waits)).status, (await send(token, PHOTO)).data.state]).toEqual([404, "saved"]);
    // An end cuts off the connection, and what was saved stays with its note.
    const last = (await begin(token, bytes)).data.id, cut = await breaks(token, last, 0, bytes, 40_000), closed = new Promise((resolve) => cut.on("close", resolve));
    await ok("DELETE", `devices/${phone}`); await closed;
    await vi.waitFor(async () => expect(await incoming()).toEqual([`${theirs}.part`]));
    expect([(await part(other.token, theirs, 60, bytes.subarray(60))).data.at, notes().length, (await kept(notes()[0]!.id)).length]).toEqual([bytes.length, 1, 1]);
  });

  it("goes on after a restart, and is gone after a day or a restore", async () => {
    const folder = path.join(workspaceDir, "../backups"); await mkdir(folder);
    await open();
    const { token } = await pair({ may: ["files"] }), bytes = photoOf(1_000), sent = (await send(token, PHOTO)).data.saved, half = async () => { const { data: { id } } = await begin(token, bytes); await part(token, id, 0, bytes.subarray(0, 500)); return id as string; };
    const id = await half();
    await writeFile(path.join(workspaceDir, "incoming", `${"0".repeat(32)}.part`), "left by a crash"); await writeFile(path.join(workspaceDir, "incoming", "theirs.txt"), "somebody else's");
    await stop(); await start();
    expect([(await look(token, id)).data.at, (await incoming()).sort()]).toEqual([500, [`${id}.part`, "theirs.txt"].sort()]);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + DEVICE_FILE_LIMITS.openMs - 60_000 });
    ctx.devices.files.sweep(); expect((await look(token, id)).data.at).toBe(500);
    vi.setSystemTime(Date.now() + 60_000);
    ctx.devices.files.sweep(); expect([(await look(token, id)).status, await incoming()]).toEqual([404, ["theirs.txt"]]);
    vi.useRealTimers();
    // A backup has the photo of the note, and not what is on its way.
    await half(); await ok("PATCH", "settings", { advanced: { backupDir: folder } });
    const { backup } = await ok("POST", "backups");
    expect((await readdir(path.join(folder, backup.name), { recursive: true })).filter((name) => /incoming|\.part$/.test(name))).toEqual([]);
    await ok("POST", "backups/restore", { workspace: ctx.workspaceDir, folder, name: backup.name, digest: backup.digest, confirm: true });
    await stop(); await start(true);
    expect([await incoming(), ctx.db.sqlite.prepare("SELECT count(*) AS n FROM device_uploads").get()!.n, (await kept(sent)).length]).toEqual([["theirs.txt"], 0, 1]);
  });

  it("may take long for a part of a file, but not stand still, and everything else is as short as before", async () => {
    await open();
    const { token } = await pair({ may: ["files", "note"] }), bytes = photoOf(50_000), { data: { id } } = await begin(token, bytes);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const closed = (socket: net.Socket) => { const state = { over: false, text: "" }; socket.on("data", (chunk) => { state.text += chunk; }).on("close", () => { state.over = true; }); return state; }, real = () => new Promise((resolve) => setImmediate(resolve));
    const until = async (fine: () => boolean) => { for (let i = 0; i < 5_000 && !fine(); i++) await real(); expect(fine()).toBe(true); };
    const seen = async () => (await stat(path.join(workspaceDir, "incoming", `${id}.part`)).catch(() => ({ size: 0 }))).size;
    const file = net.connect(port, "127.0.0.1").on("error", () => {}), slow = net.connect(port, "127.0.0.1").on("error", () => {}), one = closed(file), two = closed(slow);
    file.write(`PUT /v1/files/${id}?at=0 HTTP/1.1\r\nHost: ${NAME}\r\nAuthorization: Bearer ${token}\r\nContent-Length: ${bytes.length}\r\n\r\n`); file.write(bytes.subarray(0, 10_000));
    slow.write(`POST /v1/note HTTP/1.1\r\nHost: ${NAME}\r\nAuthorization: Bearer ${token}\r\nContent-Length: 50\r\n\r\n{`);
    for (let i = 0; i < 5_000 && await seen() < 10_000; i++) await real();
    await until(() => [...(ctx.deviceServer as any).connections.values()].filter(Boolean).length === 2);
    await vi.advanceTimersByTimeAsync(INBOX_SERVER_LIMITS.requestMs);
    await until(() => two.over);
    await vi.advanceTimersByTimeAsync(INBOX_SERVER_LIMITS.connectionMs * 2);
    await real(); expect([two.text, one.over]).toEqual([expect.stringContaining("408"), false]);
    file.write(bytes.subarray(10_000)); await until(() => one.over);
    vi.useRealTimers();
    expect([one.text.slice(9, 12), (await look(token, id)).data.at]).toEqual(["200", bytes.length]);
    // Nothing for a while.
    ctx.deviceServer.partMs = { whole: 60_000, still: 200 };
    const next = (await begin(token, bytes)).data.id, still = await breaks(token, next, 0, bytes, 1_000);
    await new Promise((resolve) => still.on("close", resolve));
    expect((await look(token, next)).data.at).toBe(1_000);
  });
});
