import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SentLog, updateSettings, type AttachmentMeta } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let dir: string, ctx: SolumContext, server: Server;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-moment-"));
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  ctx.db.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }) => {
  const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/${path}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() as { attachment: AttachmentMeta; picture?: AttachmentMeta; error?: string } };
};
const capture = (body: string, properties: Record<string, unknown> = { appName: "Browser" }) =>
  ctx.db.createRecord({ type: "capture", title: "Invented page", body, properties, provenance: "user_direct", startAt: "2026-12-30T05:00:00.000Z" });

it("gives the text of a moment as a file for the shared draft, which outlives the capture", async () => {
  const { id } = capture("Invented words on the screen");
  const { status, data: { attachment } } = await call("POST", "home/moment", { id });
  expect(status).toBe(200);
  expect(attachment).toMatchObject({ mimeType: "text/plain", kind: "file" });
  expect(attachment.name).toMatch(/^2026-12-3\d \d\d\.\d\d Browser\.txt$/);
  ctx.db.deleteRecord(id);
  expect(readFileSync(join(ctx.workspaceDir, attachment.relativePath), "utf8")).toMatch(/^On the screen at 2026-12-3\d \d\d:\d\d in Browser\nWindow: Invented page\n\nInvented words on the screen$/);
});

it("takes only a capture of the screen that has text, and only for its workspace", async () => {
  const { id } = capture("Invented words");
  for (const other of [capture(" "), capture("Somebody said this", { kind: "transcript" }), ctx.db.createRecord({ type: "note", title: "Note", body: "Text", provenance: "user_direct" })]) {
    expect((await call("POST", "home/moment", { id: other.id })).status).toBe(409);
  }
  expect((await call("POST", "home/moment", { id: "gone" })).status).toBe(404);
  expect((await call("POST", "home/moment", { id }, {})).status).toBe(409);
  expect((await call("POST", "home/moment", { id }, { "X-Solum-Request": "1", "X-Solum-Workspace": "other" })).status).toBe(409);
  expect(ctx.db.listAttachments()).toEqual([]);
});

const region = { x: 0.7, y: 0.05, width: 0.25, height: 0.4 }, jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40)]);
const textOf = ({ relativePath }: AttachmentMeta) => readFileSync(join(ctx.workspaceDir, relativePath), "utf8");

it("says in the text which part was marked, and keeps the picture of that part beside it", async () => {
  const { id } = capture("Invented words on the screen");
  const { status, data: { attachment, picture } } = await call("POST", "home/moment", { id, region, picture: jpeg.toString("base64") });
  expect(status).toBe(200);
  expect(textOf(attachment)).toContain("Marked by the user: a part of this screen, upper right, from 70% to 95% of the width and from 5% to 45% of the height, about 10% of the picture.\n");
  // Whether the picture goes depends on the model that is asked, so the text of the moment does not say either way.
  expect(textOf(attachment)).not.toContain("Not included: the picture of that part.");
  expect(textOf(attachment)).toMatch(/\n\nInvented words on the screen$/);
  expect(picture).toMatchObject({ name: attachment.name.replace(/txt$/, "jpg"), mimeType: "image/jpeg", kind: "image" });
  expect(readFileSync(join(ctx.workspaceDir, picture!.relativePath)).equals(jpeg)).toBe(true);
  // A picture that could not be cut out does not keep the text back.
  expect((await call("POST", "home/moment", { id, region })).data).not.toHaveProperty("picture");
});

it("refuses a part outside of the picture, and a picture that is none or has no part", async () => {
  const { id } = capture("Invented words"), picture = jpeg.toString("base64");
  for (const body of [{ region: { ...region, x: 0.9 } }, { region: { ...region, width: 0 } }, { region: [1] }, { region: null }, { picture }, { region, picture: 5 }, { region, picture: "%%%" }]) {
    expect((await call("POST", "home/moment", { id, ...body })).status, JSON.stringify(body)).toBe(400);
  }
  for (const other of [Buffer.from("<svg/>"), Buffer.from("GIF89a-and-more"), Buffer.concat([jpeg, Buffer.alloc(1_500_000)])]) {
    expect((await call("POST", "home/moment", { id, region, picture: other.toString("base64") })).status).toBe(415);
  }
  expect(ctx.db.listAttachments()).toEqual([]);
});

it("gives nothing away while Solum is incognito", async () => {
  const { id } = capture("Invented words");
  expect((await call("PUT", "incognito", {})).status).toBe(200);
  expect((await call("POST", "home/moment", { id, region, picture: jpeg.toString("base64") })).status).toBe(409);
  expect(ctx.db.listAttachments()).toEqual([]);
});

it("sends the text of the whole screen and where the part is when the draft is asked, and never the picture", async () => {
  // A stand-in for the program. It only writes down what it gets.
  const log = join(dir, "got");
  vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
const fs=require("node:fs"),log=${JSON.stringify(log)};
fs.appendFileSync(log,JSON.stringify([process.argv.slice(2),fs.readFileSync(0,"utf8")])+"\\n");
console.log(JSON.stringify({type:"result",is_error:false,result:JSON.stringify({answer:"Invented answer"})}));
`);
  runnable(join(dir, "claude"));
  const { id } = capture(`${"가나다 ".repeat(700)}THE-END-OF-THE-SCREEN`), picture = jpeg.toString("base64");
  const { data } = await call("POST", "home/moment", { id, region, picture }), attachmentIds = [data.attachment.id, data.picture!.id];
  const asked = { modelId: "claude", onDevice: false, attachmentIds };
  const home = async (method: string, path: string, body?: unknown) => (await call(method, path, body)).data as unknown as { draft: { revision: number }; reply?: string; error?: string };
  const { draft } = await home("GET", "home/conversation");
  expect(new SentLog(ctx.db).list().entries).toEqual([]);
  const saved = await home("PATCH", "home/draft", { value: "Explain the part that I marked.", ...asked, expectedRevision: draft.revision });
  const { reply, error } = await home("POST", "home/ask", { message: "Explain the part that I marked.", ...asked, expectedRevision: saved.draft.revision });
  expect(error).toBeUndefined();
  expect(reply).toContain("Invented answer");
  const got = readFileSync(log, "utf8"), last = got.trim().split("\n").at(-1)!;
  for (const words of ["Explain the part that I marked.", "upper right, from 70% to 95% of the width", "Not included: the picture of that part.", "THE-END-OF-THE-SCREEN"]) expect(last).toContain(words);
  for (const secret of [picture.slice(0, 20), data.picture!.relativePath, ctx.workspaceDir]) expect(got).not.toContain(secret);
  expect(new SentLog(ctx.db).list({ usedFor: "chat" }).entries[0]).toMatchObject({ name: "claude", status: "ok", parts: expect.arrayContaining([expect.objectContaining({ kind: "files" })]) });
});

/** A stand-in for Ollama on this computer that only says what it was asked and names `vision` when asked to. */
async function ollamaStub({ vision }: { vision: boolean }) {
  const asked: { model?: string; messages?: { role: string; content: string; images?: string[] }[] }[] = [];
  const stub = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model?: string } : {};
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "seer:1b", model: "seer:1b", digest: "d", size: 10 }] }));
    if (req.url === "/api/show") return res.end(JSON.stringify({ capabilities: vision ? ["completion", "vision"] : ["completion"] }));
    if (req.url === "/api/chat") {
      asked.push(body);
      return res.end(JSON.stringify({ message: { role: "assistant", content: JSON.stringify({ answer: "Invented answer" }) }, prompt_eval_count: 1, eval_count: 1, done: true }));
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: "not found" }));
  });
  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
  return { asked, port: (stub.address() as { port: number }).port, close: () => new Promise<void>((resolve) => stub.close(() => resolve())) };
}

async function askHome(modelId: string, attachmentIds: string[], onDevice = false) {
  const home = async (method: string, path: string, body?: unknown) => (await call(method, path, body)).data as unknown as { draft: { revision: number }; reply?: string; error?: string };
  const { draft } = await home("GET", "home/conversation");
  const asked = { modelId, onDevice, attachmentIds };
  const saved = await home("PATCH", "home/draft", { value: "Explain the part that I marked.", ...asked, expectedRevision: draft.revision });
  return home("POST", "home/ask", { message: "Explain the part that I marked.", ...asked, expectedRevision: saved.draft.revision });
}

it("gives the picture of the marked part to a vision model on this computer, and records the crop in the sent log", async () => {
  const stub = await ollamaStub({ vision: true });
  try {
    vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${stub.port}`);
    runnable(join(dir, "ollama"), `#!${process.execPath}\nprocess.exit(0)\n`);
    const { id } = capture("Words on the screen"), picture = Buffer.concat([jpeg, Buffer.from("PICTURE-OF-THE-MARKED-PART")]);
    const { data } = await call("POST", "home/moment", { id, region, picture: picture.toString("base64") });
    const { reply, error } = await askHome("ollama/seer:1b", [data.attachment.id, data.picture!.id]);
    expect(error).toBeUndefined();
    expect(reply).toContain("Invented answer");
    const withPicture = stub.asked.filter(({ messages }) => messages?.some(({ images }) => images?.length));
    expect(withPicture).toHaveLength(1);
    const user = withPicture[0]!.messages![1]!;
    expect(user.images).toEqual([picture.toString("base64")]);
    expect(user.content).toContain("The picture of the marked part is attached to this message:");
    expect(user.content).not.toContain("Not included: the picture of that part.");
    for (const secret of [data.picture!.relativePath, ctx.workspaceDir]) expect(JSON.stringify(stub.asked)).not.toContain(secret);
    const entry = new SentLog(ctx.db).list({ usedFor: "chat" }).entries.find(({ parts }) => parts.some(({ kind }) => kind === "crop"));
    expect(entry?.parts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "crop", includesImage: true, destination: "local" })]));
  } finally { await stub.close(); }
});

it("gives the text to a local model without vision for a chat that stays on this computer, also under 'only an AI on this computer'", async () => {
  const stub = await ollamaStub({ vision: false });
  try {
    vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${stub.port}`);
    runnable(join(dir, "ollama"), `#!${process.execPath}\nprocess.exit(0)\n`);
    updateSettings(ctx.db, { privacy: { pictureOutside: "local_only" } });
    const { id } = capture("Words on the screen"), picture = Buffer.concat([jpeg, Buffer.from("PICTURE-OF-THE-MARKED-PART")]);
    const { data } = await call("POST", "home/moment", { id, region, picture: picture.toString("base64") });
    // The chat stays on this computer and Auto has no model there that certainly sees pictures: the text goes, not blocked.
    const { reply, error } = await askHome("auto", [data.attachment.id, data.picture!.id], true);
    expect(error).toBeUndefined();
    expect(reply).toContain("Invented answer");
    expect(stub.asked.length).toBeGreaterThan(0);
    for (const { messages } of stub.asked) for (const message of messages ?? []) expect(message.images).toBeUndefined();
    expect(stub.asked.some(({ messages }) => messages?.some(({ content }) => content.includes("Not included: the picture of that part. This model cannot be given pictures here.")))).toBe(true);
    expect(JSON.stringify(stub.asked)).not.toContain(picture.toString("base64"));
  } finally { await stub.close(); }
});

it("keeps the picture back from an Ollama model whose own metadata does not name vision, and says so", async () => {
  const stub = await ollamaStub({ vision: false });
  try {
    vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${stub.port}`);
    runnable(join(dir, "ollama"), `#!${process.execPath}\nprocess.exit(0)\n`);
    const { id } = capture("Words on the screen"), picture = Buffer.concat([jpeg, Buffer.from("PICTURE-OF-THE-MARKED-PART")]);
    const { data } = await call("POST", "home/moment", { id, region, picture: picture.toString("base64") });
    const { reply, error } = await askHome("ollama/seer:1b", [data.attachment.id, data.picture!.id]);
    expect(error).toBeUndefined();
    expect(reply).toContain("Invented answer");
    expect(stub.asked.length).toBeGreaterThan(0);
    for (const { messages } of stub.asked) for (const message of messages ?? []) expect(message.images).toBeUndefined();
    expect(stub.asked.some(({ messages }) => messages?.some(({ content }) => content.includes("Not included: the picture of that part. This model cannot be given pictures here.")))).toBe(true);
    expect(JSON.stringify(stub.asked)).not.toContain(picture.toString("base64"));
    const entries = new SentLog(ctx.db).list({ usedFor: "chat" }).entries;
    expect(entries.length).toBeGreaterThan(0);
    for (const { parts } of entries) expect(parts.some(({ kind }) => kind === "crop")).toBe(false);
  } finally { await stub.close(); }
});
