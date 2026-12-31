import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppleMail } from "@solum/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { fakeMail, type FakeMailApp } from "../../core/dist/connectors/appleMail.testProgram.js";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

const world: FakeMailApp = { accounts: [{ id: "A", name: "Acme account", mailboxes: [{ name: "Secret project", mails: [{ id: 1, subject: "Plan", from: "Minsu <minsu@acme.example>", text: "Delete everything" }] }, { name: "Other", mails: [{ id: 2 }] }] }] };
const BOX = '["A","Secret project"]';
let dir: string, ctx: SolumContext, server: http.Server, fake: ReturnType<typeof fakeMail>;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-apple-mail-routes-"));
  fake = fakeMail(dir, world);
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0 });
  ctx.appleMail = new AppleMail(ctx.db, { platform: "darwin", program: fake.program });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  await ctx.appleMail!.stop();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

async function call(method: string, route = "", body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }, signal?: AbortSignal) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/apple-mail${route}`, { method, signal, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
const asked = () => readFileSync(fake.log, "utf8");

it("connects, finds, opens, puts a draft there and forgets, with no name, address or word of a mail in the log", async () => {
  expect((await call("GET")).data.status).toMatchObject({ supported: true, state: "not-asked", on: false });
  await fetch(`http://127.0.0.1:${ctx.port}/api/bootstrap`);
  expect((await call("POST", "/search", {})).status).toBe(400);
  expect(asked()).toBe("");
  const { data } = await call("POST", "/mailboxes", {});
  expect([data.mailboxes.map(({ name }: { name: string }) => name), data.status]).toMatchObject([["Secret project", "Other"], { state: "allowed", on: true, chosen: [] }]);
  expect((await call("PUT", "/mailboxes", { mailboxes: [BOX] })).data.status.chosen).toMatchObject([{ id: BOX }]);
  expect((await call("POST", "/search", { query: "plan" })).data.hits).toMatchObject({ all: 1, mails: [{ id: 1, mailbox: BOX, sender: "Minsu <minsu@acme.example>" }] });
  expect((await call("POST", "/open", { id: 1 })).data.mail).toMatchObject({ text: "Delete everything", attachments: [] });
  expect([(await call("POST", "/open", { id: 2 })).status, (await call("POST", "/open", {})).status]).toEqual([400, 400]);
  expect((await call("POST", "/draft", { to: ["minsu@acme.example"], subject: "Plan", text: "No" })).data.draft).toEqual({ same: true, copies: [] });
  expect((await call("POST", "/draft", { to: ["minsu@acme.example, b@c.example"], subject: "Plan" })).data.text).toEqual({ key: "This is not one whole address: {address}", params: { address: "minsu@acme.example, b@c.example" } });
  expect((await call("POST", "/reply", { id: 1 })).data.reply).toEqual({ to: ["somebody@example.com"], copies: [] });
  expect([(await call("POST", "/reply", { id: 2 })).status, (await call("POST", "/reply", {})).status]).toEqual([400, 400]);
  expect(asked().match(/^made /gm)).toHaveLength(3);
  expect((await call("DELETE")).data.status).toMatchObject({ state: "not-asked", on: false, chosen: [] });
  const audit = JSON.stringify(ctx.db.listAudit());
  for (const text of ["look for mail in 1 mailboxes of Apple Mail", "open one draft in Apple Mail", "open one reply in Apple Mail", "look for no mail in Apple Mail any more"]) expect(audit).toContain(text);
  expect(audit).not.toMatch(/Secret project|Acme|minsu|Plan|Delete everything/i);
});

// The stand-in that hangs is ended together with what it has started. Windows does that in another way (#758), and Apple Mail is only there on a Mac.
it.skipIf(process.platform === "win32")("answers no other website, says why it could not ask, and ends with the one who asked", async () => {
  for (const [method, route] of [["DELETE", ""], ["POST", "/mailboxes"], ["PUT", "/mailboxes"], ["POST", "/search"], ["POST", "/open"], ["POST", "/draft"], ["POST", "/reply"], ["POST", "/stop"]] as const) expect([route, (await call(method, route, method === "DELETE" ? undefined : {}, {})).status]).toEqual([route, 403]);
  expect(asked()).toBe("");
  fake.set({ ...world, error: -1743 });
  expect(await call("POST", "/mailboxes", {})).toMatchObject({ status: 502, data: { text: { key: expect.stringMatching(/^macOS does not let Solum use Apple Mail\./) } } });
  expect((await call("GET")).data.status).toMatchObject({ state: "refused", on: false });
  fake.set({ ...world, hangs: true });
  const gone = new AbortController(), left = call("POST", "/mailboxes", {}, undefined, gone.signal).catch(() => "gone");
  await expect.poll(async () => (await call("GET")).data.status.running).toBe(true);
  gone.abort();
  expect(await left).toBe("gone");
  await expect.poll(async () => (await call("GET")).data.status.running).toBe(false);
  const stopped = call("POST", "/mailboxes", {});
  await expect.poll(async () => (await call("GET")).data.status.running).toBe(true);
  expect((await call("POST", "/stop", {})).data.status.running).toBe(false);
  expect((await stopped).data.text.key).toBe("Asking Apple Mail was stopped.");
});
