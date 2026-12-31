import { existsSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Conversations } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, ctx: SolumContext, server: Server, url: string;
async function start() {
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true });
  server = createSolumServer(ctx);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/`;
}
async function stop() {
  ctx.closing?.abort(); server.closeAllConnections();
  await new Promise<void>((done) => server.close(() => done()));
  ctx.db.close();
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-tidy-"));
  vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1"); vi.stubEnv("SOLUM_CREDENTIALS", "file");
  await start();
});
afterEach(async () => { await stop(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

const call = async (method: string, path: string, body?: unknown) => {
  const answer = await fetch(url + path, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: answer.status, data: await answer.json() as any };
};
const upload = async (name: string, text: string, more = {}) => (await call("POST", "upload", { name, contentBase64: Buffer.from(text).toString("base64"), ...more })).data.attachment as { id: string; name: string };
const dropFolder = async () => {
  const file = await upload("a.txt", "in the folder");
  return upload("trip", JSON.stringify([{ path: "a.txt", id: file.id }]), { kind: "folder", mimeType: "application/json" });
};
const chat = (message: string, files: { id: string; name: string }[] = []) => new Conversations(ctx.db).add(undefined, { message, reply: "Yes", modelUsed: "claude", onDevice: false, context: [], files })!;
const uploads = () => readdirSync(join(ctx.workspaceDir, "uploads")).map((name) => name.slice(37)).sort();

it("takes a folder away with its chat", async () => {
  await call("GET", "home/conversation");
  const { id } = chat("Look at my trip", [await dropFolder()]);
  expect(uploads()).toEqual(["a.txt", "trip"]);
  expect((await call("DELETE", `conversations/${id}`)).status).toBe(200);
  expect(uploads()).toEqual([]);
});

it("counts all that goes when every chat is cleared, and nothing of that stays", async () => {
  const conversations = new Conversations(ctx.db), at = new Date().toISOString();
  conversations.bring("11111111-1111-4111-8111-111111111111", { from: "chatgpt", id: "theirs", title: "From before", createdAt: at, updatedAt: at, turns: [{ message: "Old", reply: "Yes", modelUsed: "gpt", context: [], files: ["photo.png"], createdAt: at }] });
  chat("One"); chat("Two", [await dropFolder()]);
  const { record } = (await call("POST", "records", { type: "note", title: "Keep" })).data;
  await upload("of-the-note.txt", "keep", { recordId: record.id });
  await call("GET", "home/conversation");
  const before = (await call("POST", "home/reset", {})).data;
  expect(before).toMatchObject({ conversations: 3, imported: 1, turns: 3, queued: 0, files: 2 });
  // Another window has put something into the field since, so the numbers do not hold any more.
  await upload("later.txt", "new");
  expect((await call("POST", "home/reset", { confirmToken: before.token })).status).toBe(409);
  expect(uploads()).toHaveLength(4);
  const { token, files } = (await call("POST", "home/reset", {})).data;
  expect(files).toBe(3);
  expect((await call("POST", "home/reset", { confirmToken: token })).status).toBe(200);
  expect(conversations.list()).toEqual([]);
  expect(uploads()).toEqual(["of-the-note.txt"]);
});

it("removes at the next start what was never sent a month ago, and what a stop has left half written", async () => {
  await upload("never-sent.txt", "x"); await upload("new.txt", "x");
  const draft = await upload("in-the-field.txt", "x"), state = (await call("GET", "home/conversation")).data;
  expect((await call("PATCH", "home/draft", { value: "", onDevice: false, attachmentIds: [draft.id], expectedRevision: state.draft.revision })).status).toBe(200);
  const long = new Date(Date.now() - 40 * 86_400_000);
  ctx.db.sqlite.prepare("UPDATE attachments SET uploaded_at = ? WHERE name <> 'new.txt'").run(long.toISOString());
  const half = join(ctx.workspaceDir, "model-updates.json.0b1f1a2a-696c-4230-b113-083ac437031f.tmp");
  writeFileSync(half, "{"); utimesSync(half, long, long);
  await stop(); await start();
  expect(uploads()).toEqual(["in-the-field.txt", "new.txt"]);
  expect(existsSync(half)).toBe(false);
});
