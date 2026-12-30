import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { updateSettings } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-local-door-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

/** Without `fetch`, which adds a type to a text by itself and does not let a program set `Host`. */
function send(method: string, route: string, headers: http.OutgoingHttpHeaders = {}, body?: string, port = ctx.port) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; data: any }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: route, headers }, (res) => {
      let text = "";
      res.on("data", (chunk) => { text += chunk; }).on("end", () => resolve({ status: res.statusCode!, headers: res.headers, data: text ? JSON.parse(text) : undefined }));
    });
    req.on("error", reject).end(body);
  });
}
const JSON_TYPE = { "Content-Type": "application/json" }, ASKED = { ...JSON_TYPE, "X-Solum-Request": "1" };
const tool = async (name: string, args: object = {}) => (await send("POST", "/mcp", JSON_TYPE, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }))).data;

describe("a request that a browser sends for another website without asking first", () => {
  const records = () => ctx.db.countRecords({});
  const note = JSON.stringify({ type: "note", title: "Made up" });

  it("does nothing when it is a form or plain text, also from a browser that does not say where it comes from", async () => {
    const before = records(), settings = ctx.db.sqlite.prepare("SELECT key, value FROM settings ORDER BY key").all();
    const listing = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "db_query", arguments: {} } });
    for (const type of ["text/plain", "text/plain;charset=UTF-8", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", "text/plain, application/json", "application/jsonp", undefined]) {
      for (const [route, body] of [["/api/records", note], ["/api/settings/reset", "{}"], ["/api/backups", "{}"], ["/mcp", listing]] as const) {
        const { status, data } = await send("POST", route, type === undefined ? {} : { "Content-Type": type }, body);
        expect([status, data], `${route} ${type}`).toEqual([415, { error: "Send the request with Content-Type: application/json." }]);
      }
    }
    expect(records()).toBe(before);
    expect(ctx.db.sqlite.prepare("SELECT key, value FROM settings ORDER BY key").all()).toEqual(settings);
  });

  it("is let in as JSON, or with a header of the app, which no browser sends for another website without asking", async () => {
    const before = records();
    for (const headers of [JSON_TYPE, { "Content-Type": "application/json; charset=utf-8" }, { "Content-Type": "Application/JSON" }, { "X-Solum-Request": "1" }, { "X-Solum-Workspace": ctx.workspaceKey }]) {
      expect((await send("POST", "/api/records", headers, note)).status, JSON.stringify(headers)).toBe(200);
    }
    expect(records()).toBe(before + 5);
    // Asking is refused, so what would follow is never sent.
    for (const Origin of ["https://evil.example", "http://localhost:3000", "null"]) {
      const answer = await send("OPTIONS", "/api/records", { Origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" });
      expect([answer.status, answer.headers["access-control-allow-origin"]], Origin).toEqual([403, undefined]);
    }
  });

  it("gets no answer that a browser could take for something else than JSON", async () => {
    for (const [method, route, status] of [["GET", "/health", 200], ["GET", "/api/nothing", 404], ["PUT", "/health", 405]] as const) {
      const answer = await send(method, route);
      expect([answer.status, answer.headers["content-type"], answer.headers["x-content-type-options"]]).toEqual([status, "application/json; charset=utf-8", "nosniff"]);
    }
    expect((await send("GET", "/health", { Host: "evil.example" })).headers["x-content-type-options"]).toBe("nosniff");
  });
});

it("decides what an agent may do only with the header of the app, and does nothing without", async () => {
  await send("PUT", "/api/forest-grants/made-up", ASKED, JSON.stringify({ scope: { kind: "all" } }));
  const connection = await send("POST", "/api/connection-grants", ASKED, JSON.stringify({ agentId: "made-up", connectorId: "google", serviceId: "gmail", capabilities: ["read"] }));
  expect(connection.status).toBe(200);
  const id = connection.data.grant.id, state = async () => [(await send("GET", "/api/forest-grants")).data, (await send("GET", "/api/connection-grants")).data, ctx.db.listAudit({})];
  const before = await state();
  for (const [method, route, body] of [
    ["PUT", "/api/forest-grants/another", { scope: { kind: "all" }, mode: "propose" }],
    ...["disable", "enable", "revoke", "decline", "reopen"].map((what) => ["POST", `/api/forest-grants/made-up/${what}`, {}]), ["POST", "/api/forest-grants/revoke-all", {}],
    ["POST", "/api/forest-proposals/made-up/approve", { reviewedDigest: "0".repeat(64) }], ["POST", "/api/forest-proposals/made-up/reject", {}],
    ["POST", "/api/connection-grants", { agentId: "another", connectorId: "google", serviceId: "gmail", capabilities: ["read"] }],
    ...["disable", "enable", "revoke"].map((what) => ["POST", `/api/connection-grants/${id}/${what}`, {}]), ["POST", "/api/connection-grants/revoke-all", {}],
  ] as [string, string, object][]) {
    expect(await send(method, route, JSON_TYPE, JSON.stringify(body)), route).toMatchObject({ status: 403, data: { error: expect.stringContaining("X-Solum-Request: 1") } });
  }
  expect(await state()).toEqual(before);
});

it("tells an agent how many names, words and apps the user keeps from models, and never which", async () => {
  updateSettings(ctx.db, { privacy: { privateNames: ["Mirae Kestrel"], excludeNotificationKeywords: ["heronry"], excludeApps: ["Quiet Diary"], excludeNotificationApps: ["Loud Diary", "Third"] } });
  const all = (await tool("settings_get")).result, privacy = (await tool("settings_get", { section: "privacy" })).result;
  const keptBack = { "privacy.privateNames": 1, "privacy.excludeNotificationKeywords": 1, "privacy.excludeApps": 1, "privacy.excludeNotificationApps": 2 };
  expect(all.structuredContent).toMatchObject({ settings: { appearance: { theme: "system" }, privacy: { gateStrictness: "standard" } }, keptBack });
  expect(privacy.structuredContent).toMatchObject({ settings: { privacy: { privateMode: false } }, keptBack });
  expect((await tool("settings_get", { section: "appearance" })).result.structuredContent).not.toHaveProperty("keptBack");
  // It changes nothing, so it waits for no yes, and answers with what is there.
  const same = (await tool("settings_update", { patch: { appearance: { theme: "system" } } })).result;
  expect(same.structuredContent.settings).toEqual({ appearance: all.structuredContent.settings.appearance });
  for (const answer of [all, privacy, same]) expect(JSON.stringify(answer)).not.toMatch(/Mirae|heronry|Diary|Third/);
});

it("lets no token of one door into the other, nor in other letters or after its end", async () => {
  const port = () => new Promise<number>((resolve) => { const probe = http.createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)); }); });
  const [devicePort, inboxPort] = [await port(), await port()], host = "made-up.example.ts.net";
  try {
    await ctx.deviceServer.change({ enabled: true, port: devicePort, address: `https://${host}` });
    await ctx.inboxServer.change({ enabled: true, port: inboxPort, url: "" });
    const { agent, token } = ctx.inbox.add("pickle", "Made up"), secret = new URL(ctx.devices.newCode().text).searchParams.get("secret"), body = JSON.stringify({ secret, name: "Phone", may: ["today"] });
    // The same code twice at once lets one in.
    const pairs = await Promise.all([1, 2].map(() => send("POST", "/v1/pair", { Host: host }, body, devicePort)));
    expect(pairs.map(({ status }) => status).sort()).toEqual([200, 401]);
    const device = pairs.find(({ status }) => status === 200)!.data;
    ctx.devices.allow(device.id);
    const today = (given: string) => send("GET", "/v1/today", { Host: host, Authorization: `Bearer ${given}` }, undefined, devicePort).then(({ status }) => status);
    const count = (given: string) => send("GET", "/v1/inbox/count", { Authorization: `Bearer ${given}` }, undefined, inboxPort).then(({ status }) => status);
    const swapped = (text: string) => text.replace(/[a-z]/gi, (letter) => letter === letter.toLowerCase() ? letter.toUpperCase() : letter.toLowerCase());
    expect([await today(device.token), await count(token)]).toEqual([200, 200]);
    expect(await Promise.all([today(token), count(device.token), today(swapped(device.token)), count(swapped(token))])).toEqual([401, 401, 401, 401]);
    ctx.deviceServer.end(device.id);
    ctx.inbox.revoke(agent.id);
    expect([await today(device.token), await count(token)]).toEqual([401, 401]);
  } finally {
    await ctx.deviceServer.close();
    await ctx.inboxServer.close();
  }
});
