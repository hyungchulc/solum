import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppleContacts } from "@solum/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { fakeContacts, type FakeContacts } from "../../core/dist/connectors/appleContacts.testProgram.js";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

const world: FakeContacts = { people: [{ id: "p1", name: "김 민수", organization: "Acme", emails: [{ label: "_$!<Work>!$_", value: "minsu@acme.example" }] }, { id: "p2", name: "김 민수" }] };
let dir: string, ctx: SolumContext, server: http.Server, fake: ReturnType<typeof fakeContacts>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-apple-contacts-routes-"));
  fake = fakeContacts(dir, world);
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0 });
  ctx.appleContacts = new AppleContacts(ctx.db, { platform: "darwin", program: fake.program });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  await ctx.appleContacts!.stop();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: string, route = "", body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }, signal?: AbortSignal) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/apple-contacts${route}`, { method, signal, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
const asked = () => readFileSync(fake.log, "utf8");

it("connects, finds, and forgets, and neither the words nor a person is in the log", async () => {
  expect((await call("GET")).data.status).toMatchObject({ supported: true, state: "not-asked", on: false });
  await fetch(`http://127.0.0.1:${ctx.port}/api/bootstrap`);
  expect((await call("POST", "/search", { query: "민수" })).status).toBe(400);
  expect(asked()).toBe("");
  expect((await call("POST", "/connect", {})).data).toMatchObject({ all: 2, status: { state: "allowed", on: true } });
  expect((await call("POST", "/search", { query: "김" })).data.text).toEqual({ key: "Write at least {count} characters of the name.", params: { count: 2 } });
  expect((await call("POST", "/search", { query: "민수" })).data.hits).toMatchObject({ all: 2, more: false, people: [{ id: "p2", emails: [] }, { id: "p1", organization: "Acme", emails: [{ label: "Work", value: "minsu@acme.example" }] }] });
  expect((await call("DELETE")).data.status).toMatchObject({ state: "not-asked", on: false });
  expect((await call("POST", "/search", { query: "민수" })).status).toBe(400);
  const audit = JSON.stringify(ctx.db.listAudit());
  expect(audit).toContain("look up people in Apple Contacts on this Mac");
  expect(audit).toContain("look up nobody in Apple Contacts any more");
  expect(audit).not.toMatch(/민수|minsu|Acme/);
});

it("answers no other website, says why it could not look, and ends with the one who asked", async () => {
  for (const [method, route] of [["DELETE", ""], ["POST", "/connect"], ["POST", "/search"], ["POST", "/stop"]] as const) expect([route, (await call(method, route, method === "DELETE" ? undefined : {}, {})).status]).toEqual([route, 403]);
  expect(asked()).toBe("");
  fake.set({ ...world, error: -1743 });
  expect(await call("POST", "/connect", {})).toMatchObject({ status: 502, data: { text: { key: expect.stringMatching(/^macOS does not let Solum use Apple Contacts\./) } } });
  expect((await call("GET")).data.status).toMatchObject({ state: "refused", on: false });
  fake.set({ ...world, hangs: true });
  const gone = new AbortController(), left = call("POST", "/connect", {}, undefined, gone.signal).catch(() => "gone");
  await expect.poll(async () => (await call("GET")).data.status.running).toBe(true);
  gone.abort();
  expect(await left).toBe("gone");
  await expect.poll(async () => (await call("GET")).data.status.running).toBe(false);
  const stopped = call("POST", "/connect", {});
  await expect.poll(async () => (await call("GET")).data.status.running).toBe(true);
  expect((await call("POST", "/stop", {})).data.status.running).toBe(false);
  expect((await stopped).data.text.key).toBe("Looking in Apple Contacts was stopped.");
});
