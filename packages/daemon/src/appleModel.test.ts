import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { APPLE_MODEL, tokensOf, updateSettings } from "@solum/core";
import { AppleStandIn } from "../../core/dist/models/appleModel.testProgram.js";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

const WINDOW = 4096;
let dir: string, ctx: SolumContext, server: Server, apple: AppleStandIn;
/** Says which of the FACTs it was given, so what it does not say, it was not told. */
const KNOWS = `const facts = [...new Set(prompt.match(/FACT-[A-Z0-9-]+/g) ?? [])].join(" ");
const answer = system.includes("Roll the previous synopsis") ? "Synopsis " + facts : JSON.stringify({ answer: "Known: " + facts });
say({ window: ${WINDOW}, input: 900 }); say({ more: answer.slice(0, 15) }); say({ more: answer.slice(15) }); say({ done: true, output: 12 });`;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-apple-home-"));
  for (const [key, value] of [["PATH", dir], ["HOME", dir], ["USERPROFILE", dir], ["OLLAMA_HOST", "127.0.0.1:9"], ["SOLUM_CREDENTIALS", "file"]] as const) vi.stubEnv(key, value);
  apple = new AppleStandIn();
  apple.does(KNOWS);
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
});
afterEach(async () => {
  server.closeAllConnections(); await new Promise<void>((resolve) => { server.close(() => resolve()); });
  ctx.db.close(); apple.end(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() };
}
const home = async () => (await call("GET", "/api/home/conversation")).data;
async function ask(message: string, onDevice = false) {
  const draft = await call("PATCH", "/api/home/draft", { value: message, modelId: APPLE_MODEL, onDevice, attachmentIds: [], expectedRevision: (await home()).draft.revision });
  expect(draft.status, draft.data.error).toBe(200);
  return call("POST", "/api/home/ask", { message, modelId: APPLE_MODEL, onDevice, attachmentIds: [], expectedRevision: draft.data.draft.revision });
}

it("goes on in the same conversation when its context is full, and tells it only what fits", async () => {
  expect((await ask("The launch is on FACT-THURSDAY.")).status).toBe(200);
  const text = "말을 조금 길게 이어 가는 문장입니다. ".repeat(30);
  for (let index = 0; index < 14; index++) expect((await ask(`Turn ${index}: ${text}`)).status).toBe(200);
  const { status, data } = await ask("When is it?", true);
  expect(status, data.error).toBe(200);
  expect(data).toMatchObject({ modelUsed: APPLE_MODEL, reply: expect.stringContaining("FACT-THURSDAY") });
  // Everything it ever got leaves room for an answer in the window that macOS has named, and no other model was asked.
  for (const { system, prompt } of apple.asked()) expect(tokensOf(system + prompt)).toBeLessThanOrEqual(WINDOW);
  const { turns } = await home();
  expect(turns).toHaveLength(16);
  expect(new Set(turns.map(({ modelUsed }: { modelUsed: string }) => modelUsed))).toEqual(new Set([APPLE_MODEL]));
  expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM conversations").get()?.n).toBe(1);
}, 60_000);

it("goes by the smaller of two windows, as macOS says it", async () => {
  const sizes: number[] = [];
  for (const window of [4096, 16_384]) {
    apple.state({ state: "ready", window });
    if (!sizes.length) for (let index = 0; index < 6; index++) await ask(`Turn ${index}: ${"plain words of a sentence ".repeat(40)}`);
    expect((await ask("And now?")).status).toBe(200);
    sizes.push(apple.asked().at(-1)!.prompt.length);
  }
  expect(sizes[1]).toBeGreaterThan(sizes[0]! * 1.5);
}, 60_000);

it("keeps the message and names the reason when it does not answer, and nobody else gets it", async () => {
  apple.does(`say({ window: ${WINDOW}, input: 3900, failed: "tooLong" })`);
  const { status, data } = await ask("Hello?");
  expect(status).toBe(502);
  expect(data.error).toMatch(/3900 of the 4096 tokens/);
  expect(JSON.stringify(await home())).toContain("Hello?");
  expect(new Set(ctx.db.sqlite.prepare("SELECT name FROM sent_requests").all().map(({ name }) => name))).toEqual(new Set([APPLE_MODEL]));
});

it("is listed with its state, also for the windows of Home, and as something that stays here", async () => {
  const listed = async () => (await call("GET", "/api/bootstrap")).data.models.find(({ id }: { id: string }) => id === APPLE_MODEL);
  expect(await listed()).toMatchObject({ kind: "local", available: true, name: "Apple Intelligence" });
  expect((await call("GET", "/api/home/models")).data.models).toContainEqual(expect.objectContaining({ id: APPLE_MODEL, kind: "local", available: true }));
  const overview = async () => JSON.stringify((await call("GET", "/api/privacy-overview")).data);
  expect(await overview()).toContain("Apple Intelligence answers on this Mac. Requests to it stay here.");
  apple.state({ state: "switchedOff" });
  expect(await listed()).toMatchObject({ available: false, note: expect.stringMatching(/^Apple Intelligence is off/) });
  expect(await overview()).not.toContain("Apple Intelligence answers");
  apple.end();
  expect(await listed()).toBeUndefined();
});

it("answers where only this computer may, and gets nothing once its program is not the one of the app", async () => {
  updateSettings(ctx.db, { privacy: { homeLocalOnly: true } });
  expect((await ask("Hello there")).status).toBe(200);
  const before = apple.asked().length;
  apple.ours = false;
  expect((await ask("Hello again")).status).toBe(502);
  expect(apple.asked()).toHaveLength(before);
});
