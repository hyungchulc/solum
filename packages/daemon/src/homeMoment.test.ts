import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { API_BILLING_TERMS, ApiKeys, getSettings, SentLog, updateSettings, type AttachmentMeta } from "@solum/core";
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
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }) => {
  const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/${path}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() as { attachment: AttachmentMeta; picture?: AttachmentMeta; whole?: AttachmentMeta; error?: string } };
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
    // The chat stays on this computer and Quota has no model there that certainly sees pictures: the text goes, not blocked.
    const { reply, error } = await askHome("quota", [data.attachment.id, data.picture!.id], true);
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

/** A stand-in for the Anthropic API that only says what it was asked, and names image input when asked to. */
async function anthropicStub({ seesPictures }: { seesPictures: boolean }) {
  const asked: { messages?: { role: string; content: string | { type: string; source?: { data?: string }; text?: string }[] }[] }[] = [];
  const stub = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) as (typeof asked)[number] : undefined;
    if (req.method === "GET" && req.url?.startsWith("/v1/models")) {
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ data: [{ type: "model", id: "claude-opus-5-6", display_name: "Claude Opus 5.6", max_tokens: 128000,
        capabilities: { effort: { low: { supported: true }, medium: { supported: true }, high: { supported: true } }, ...(seesPictures && { image_input: { supported: true } }) } }], has_more: false, last_id: "claude-opus-5-6" }));
    }
    if (req.method === "POST" && req.url === "/v1/messages") {
      asked.push(body!);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      const events = [
        { type: "message_start", message: { usage: { input_tokens: 8, cache_read_input_tokens: 0, output_tokens: 1 } } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: JSON.stringify({ answer: "Invented answer" }) } },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
        { type: "message_stop" },
      ];
      for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`);
      return res.end();
    }
    res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "not found" } }));
  });
  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
  const address = `http://127.0.0.1:${(stub.address() as { port: number }).port}`, real = globalThis.fetch;
  vi.stubGlobal("fetch", ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.hostname === "api.anthropic.com" ? real(`${address}${url.pathname}${url.search}`, init) : real(input, init);
  }) as typeof fetch);
  return { asked, close: () => new Promise<void>((resolve) => stub.close(() => resolve())) };
}

/** The user's own key for Anthropic API, checked and chosen, with the model list the stub gives. */
async function anthropicKey() {
  const keys = new ApiKeys(ctx.db);
  await keys.save("anthropic-api", "sk-ant-api03-Anthropic0Test1Key2", API_BILLING_TERMS);
  await keys.check("anthropic-api");
  keys.choose("anthropic-api", ["claude-opus-5-6"]);
  return "anthropic-api/claude-opus-5-6";
}

it("asks first for a company's API model whose list says it takes images, sends the picture by the answer, and records a cloud crop", async () => {
  const stub = await anthropicStub({ seesPictures: true });
  try {
    vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
    const modelId = await anthropicKey();
    const { id } = capture("Words on the screen"), picture = Buffer.concat([jpeg, Buffer.from("PICTURE-OF-THE-MARKED-PART")]);
    const { data } = await call("POST", "home/moment", { id, region, picture: picture.toString("base64") });
    const asked = await askHome(modelId, [data.attachment.id, data.picture!.id]) as unknown as { waiting?: { id: string; tool: string; picture?: { model: string; to: { kind: string; name?: string }; attachmentId: string } }; reply?: string; error?: string };
    // Nothing has gone to the company before the user's choice; the question names the company and the model.
    expect(stub.asked).toHaveLength(0);
    expect(asked.waiting).toMatchObject({ tool: "picture_consent", picture: { model: modelId, to: { kind: "company", name: "Anthropic API" }, attachmentId: data.picture!.id } });
    const answered = await call("POST", `home/calls/${asked.waiting!.id}`, { approved: true, pictureChoice: "this_time" });
    expect(answered.status, JSON.stringify(answered.data)).toBe(200);
    const { reply, error } = answered.data as unknown as { reply?: string; error?: string };
    expect(error).toBeUndefined();
    expect(reply).toContain("Invented answer");
    expect(getSettings(ctx.db).privacy.pictureOutside).toBe("");
    const withPicture = stub.asked.filter(({ messages }) => Array.isArray(messages?.[0]?.content));
    expect(withPicture).toHaveLength(1);
    expect(withPicture[0]!.messages![0]!.content).toEqual([
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: picture.toString("base64") } },
      { type: "text", text: expect.stringContaining("The picture of the marked part is attached to this message:") },
    ]);
    const text = (withPicture[0]!.messages![0]!.content as { text?: string }[])[1]!.text!;
    expect(text).not.toContain("Not included: the picture of that part.");
    expect(text).toContain("upper right, from 70% to 95% of the width");
    for (const secret of [data.picture!.relativePath, ctx.workspaceDir]) expect(JSON.stringify(withPicture)).not.toContain(secret);
    const entry = new SentLog(ctx.db).list({ usedFor: "chat" }).entries.find(({ parts }) => parts.some(({ kind }) => kind === "crop"));
    expect(entry?.parts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "crop", includesImage: true, destination: "cloud" })]));
  } finally { await stub.close(); }
});

/** Asks about a marked part with the Anthropic stand-in; returns the turn's data as the window gets it. */
async function askAnthropic(modelId: string, ids: string[]) {
  return await askHome(modelId, ids) as unknown as { waiting?: { id: string; tool: string; picture?: { model: string; to: { kind: string; name?: string } } }; reply?: string; error?: string };
}
const sentPictures = (stub: { asked: { messages?: { role: string; content: string | { type: string }[] }[] }[] }) => stub.asked.filter(({ messages }) => Array.isArray(messages?.[0]?.content)).length;

it("carries out each remembered answer for a company's model: always, text only, only on this computer, not allowed", async () => {
  for (const [choice, note] of [["always", "The picture of the marked part is attached to this message:"], ["text_only", "The user chose that a model outside this computer gets only the text of the screen."], ["never", "The user chose that no model gets a picture of the screen."], ["local_only", "only to an AI on this computer"]] as const) {
    updateSettings(ctx.db, { privacy: { pictureOutside: "" } });
    const stub = await anthropicStub({ seesPictures: true });
    try {
      vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
      const modelId = await anthropicKey();
      const { id } = capture("Words on the screen"), picture = Buffer.concat([jpeg, Buffer.from("PICTURE-OF-THE-MARKED-PART")]);
      const { data } = await call("POST", "home/moment", { id, region, picture: picture.toString("base64") });
      const ids = [data.attachment.id, data.picture!.id];
      const asked = await askAnthropic(modelId, ids);
      expect(asked.waiting, choice).toMatchObject({ tool: "picture_consent", picture: { to: { kind: "company", name: "Anthropic API" } } });
      expect(stub.asked).toHaveLength(0);
      const answered = await call("POST", `home/calls/${asked.waiting!.id}`, { approved: true, pictureChoice: choice });
      expect(getSettings(ctx.db).privacy.pictureOutside, choice).toBe(choice);
      if (choice === "local_only") {
        // Neither the picture nor its text goes to a model elsewhere: the turn stops and the company is never called.
        expect(answered.status, choice).toBe(502);
        expect(String((answered.data as { error?: string }).error)).toContain("You chose that screen pictures go only to an AI on this computer, so nothing was sent to " + modelId);
        expect(stub.asked).toHaveLength(0);
        continue;
      }
      expect(answered.status, `${choice} ${JSON.stringify(answered.data)}`).toBe(200);
      expect((answered.data as { reply?: string }).reply).toContain("Invented answer");
      if (choice === "always") {
        expect(sentPictures(stub)).toBe(1);
      } else {
        expect(sentPictures(stub)).toBe(0);
        expect(JSON.stringify(stub.asked)).toContain(note);
      }
      // Remembered: the next message is not asked again and behaves the same way.
      const before = stub.asked.length, picturesBefore = sentPictures(stub);
      const next = await askAnthropic(modelId, ids);
      expect(next.waiting, choice).toBeUndefined();
      expect(next.reply, choice).toContain("Invented answer");
      expect(stub.asked.length).toBeGreaterThan(before);
      expect(sentPictures(stub) - picturesBefore, choice).toBe(choice === "always" ? 1 : 0);
    } finally { await stub.close(); }
  }
});

it("keeps private mode stronger than always for a company's model, in the settings and for this chat, with no question asked", async () => {
  const stub = await anthropicStub({ seesPictures: true });
  try {
    vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
    const modelId = await anthropicKey();
    const { id } = capture("Words on the screen"), picture = Buffer.concat([jpeg, Buffer.from("PICTURE-OF-THE-MARKED-PART")]);
    const { data } = await call("POST", "home/moment", { id, region, picture: picture.toString("base64") });
    const ids = [data.attachment.id, data.picture!.id];
    // Private mode in the settings, with Always chosen: no question, only the text goes.
    updateSettings(ctx.db, { privacy: { pictureOutside: "always", privateMode: true } });
    const dark = await askAnthropic(modelId, ids);
    expect(dark.waiting).toBeUndefined();
    expect(dark.reply).toContain("Invented answer");
    expect(sentPictures(stub)).toBe(0);
    expect(JSON.stringify(stub.asked)).toContain("Private mode is on, so only the text goes to a model outside this computer.");
    // Private mode for this chat alone, with nothing chosen yet: no question, only the text goes.
    updateSettings(ctx.db, { privacy: { pictureOutside: "", privateMode: false } });
    expect((await call("PUT", "home/private-mode", { on: true })).status).toBe(200);
    const before = stub.asked.length;
    const darkChat = await askAnthropic(modelId, ids);
    expect(darkChat.waiting).toBeUndefined();
    expect(darkChat.reply).toContain("Invented answer");
    expect(sentPictures(stub)).toBe(0);
    expect(JSON.stringify(stub.asked.slice(before))).toContain("Private mode is on, so only the text goes to a model outside this computer.");
  } finally { await stub.close(); }
});

it("keeps the picture back from an official API model whose company's list does not say it takes images, and says so", async () => {
  const stub = await anthropicStub({ seesPictures: false });
  try {
    vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
    const modelId = await anthropicKey();
    const { id } = capture("Words on the screen"), picture = Buffer.concat([jpeg, Buffer.from("PICTURE-OF-THE-MARKED-PART")]);
    const { data } = await call("POST", "home/moment", { id, region, picture: picture.toString("base64") });
    const { reply, error } = await askHome(modelId, [data.attachment.id, data.picture!.id]);
    expect(error).toBeUndefined();
    expect(reply).toContain("Invented answer");
    const answered = stub.asked.filter(({ messages }) => typeof messages?.[0]?.content === "string");
    expect(answered.length).toBeGreaterThan(0);
    const said = answered.map(({ messages }) => messages![0]!.content as string);
    expect(said.some((text) => text.includes("Not included: the picture of that part. This model cannot be given pictures here."))).toBe(true);
    expect(said.every((text) => !text.includes("The picture of the marked part is attached to this message:"))).toBe(true);
    expect(JSON.stringify(stub.asked)).not.toContain(picture.toString("base64"));
    const entries = new SentLog(ctx.db).list({ usedFor: "chat" }).entries;
    expect(entries.length).toBeGreaterThan(0);
    for (const { parts } of entries) expect(parts.some(({ kind }) => kind === "crop")).toBe(false);
  } finally { await stub.close(); }
});

it("sends nothing at all to a company's model without image input for 'only an AI on this computer'", async () => {
  const stub = await anthropicStub({ seesPictures: false });
  try {
    vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
    const modelId = await anthropicKey();
    updateSettings(ctx.db, { privacy: { pictureOutside: "local_only" } });
    const { id } = capture("Words on the screen"), picture = Buffer.concat([jpeg, Buffer.from("PICTURE-OF-THE-MARKED-PART")]);
    const { data } = await call("POST", "home/moment", { id, region, picture: picture.toString("base64") });
    const answered = await askHome(modelId, [data.attachment.id, data.picture!.id]) as unknown as { error?: string; reply?: string };
    // Neither the picture nor the text of the screen goes to that company: the turn stops and it is never called.
    expect(answered.error).toContain("You chose that screen pictures go only to an AI on this computer, so nothing was sent to " + modelId);
    expect(stub.asked).toHaveLength(0);
  } finally { await stub.close(); }
});

it("gives the text to a local model without vision when the chat stays on this computer and 'Always' is chosen", async () => {
  const stub = await ollamaStub({ vision: false });
  try {
    vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${stub.port}`);
    runnable(join(dir, "ollama"), `#!${process.execPath}\nprocess.exit(0)\n`);
    updateSettings(ctx.db, { privacy: { pictureOutside: "always" } });
    const { id } = capture("Words on the screen"), picture = Buffer.concat([jpeg, Buffer.from("PICTURE-OF-THE-MARKED-PART")]);
    const { data } = await call("POST", "home/moment", { id, region, picture: picture.toString("base64") });
    // The chat stays on this computer and Quota picks there: a local model without vision gets the text, not a picture it would refuse.
    const { reply, error } = await askHome("quota", [data.attachment.id, data.picture!.id], true);
    expect(error).toBeUndefined();
    expect(reply).toContain("Invented answer");
    expect(stub.asked.length).toBeGreaterThan(0);
    for (const { messages } of stub.asked) for (const message of messages ?? []) expect(message.images).toBeUndefined();
    expect(stub.asked.some(({ messages }) => messages?.some(({ content }) => content.includes("Not included: the picture of that part. This model cannot be given pictures here.")))).toBe(true);
    expect(JSON.stringify(stub.asked)).not.toContain(picture.toString("base64"));
    const entries = new SentLog(ctx.db).list({ usedFor: "chat" }).entries;
    for (const { parts } of entries) expect(parts.some(({ kind }) => kind === "crop")).toBe(false);
  } finally { await stub.close(); }
});

const wholeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(24), Buffer.from("PICTURE-OF-THE-WHOLE-SCREEN")]);

it("keeps the whole screen beside the marked part under its own name, and refuses one that is none, too large, or without the marked part (#954)", async () => {
  const { id } = capture("Invented words on the screen");
  const { status, data } = await call("POST", "home/moment", { id, region, picture: jpeg.toString("base64"), whole: wholeJpeg.toString("base64") }) as { status: number; data: { attachment: AttachmentMeta; picture?: AttachmentMeta; whole?: AttachmentMeta } };
  expect(status).toBe(200);
  expect(data.whole).toMatchObject({ name: data.attachment.name.replace(/\.txt$/, " (whole screen).jpg"), mimeType: "image/jpeg", kind: "image" });
  expect(readFileSync(join(ctx.workspaceDir, data.whole!.relativePath)).equals(wholeJpeg)).toBe(true);
  // The whole screen is not taken for the crop of the mark: the crop keeps its own name and bytes.
  expect(data.picture).toMatchObject({ name: data.attachment.name.replace(/txt$/, "jpg"), mimeType: "image/jpeg" });
  expect(readFileSync(join(ctx.workspaceDir, data.picture!.relativePath)).equals(jpeg)).toBe(true);
  // An attachment of its own is kept for it, not only the text and the crop.
  expect(ctx.db.listAttachments().filter(({ id: kept }) => [data.attachment.id, data.picture!.id, data.whole!.id].includes(kept))).toHaveLength(3);
  const kept = ctx.db.listAttachments().length;
  // A whole screen comes only with the marked part beside it, and only as a JPEG within the bound.
  const picture = jpeg.toString("base64"), whole = wholeJpeg.toString("base64");
  for (const body of [{ whole }, { region, whole }, { id, region, picture, whole: 5 }]) {
    expect((await call("POST", "home/moment", { id, ...body })).status, JSON.stringify(body)).toBe(400);
  }
  for (const other of [Buffer.from("<svg/>"), Buffer.from("GIF89a-and-more"), Buffer.concat([wholeJpeg, Buffer.alloc(1_500_000)])]) {
    expect((await call("POST", "home/moment", { id, region, picture, whole: other.toString("base64") })).status).toBe(415);
  }
  // Nothing of the refused ones was kept.
  expect(ctx.db.listAttachments()).toHaveLength(kept);
});

it("gives the marked part and the whole screen together to a vision model on this computer, in that order, and says which is which (#954)", async () => {
  const stub = await ollamaStub({ vision: true });
  try {
    vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${stub.port}`);
    runnable(join(dir, "ollama"), `#!${process.execPath}\nprocess.exit(0)\n`);
    const { id } = capture("Words on the screen"), picture = Buffer.concat([jpeg, Buffer.from("PICTURE-OF-THE-MARKED-PART")]);
    const { data } = await call("POST", "home/moment", { id, region, picture: picture.toString("base64"), whole: wholeJpeg.toString("base64") }) as { data: { attachment: AttachmentMeta; picture: AttachmentMeta; whole: AttachmentMeta } };
    const { reply, error } = await askHome("ollama/seer:1b", [data.attachment.id, data.picture.id, data.whole.id]);
    expect(error).toBeUndefined();
    expect(reply).toContain("Invented answer");
    const withPicture = stub.asked.filter(({ messages }) => messages?.some(({ images }) => images?.length));
    expect(withPicture).toHaveLength(1);
    const user = withPicture[0]!.messages![1]!;
    expect(user.images).toEqual([picture.toString("base64"), wholeJpeg.toString("base64")]);
    expect(user.content).toContain("The pictures of the marked part and of the whole screen are attached to this message: the marked part is first and the whole screen second, with the lines that the user drew on it.");
    expect(user.content).toContain(`Attached image: ${data.whole.name}`);
    expect(user.content).toContain(`Attached image: ${data.picture.name}`);
    expect(user.content).not.toContain("Not included: the pictures of the marked part and of the whole screen.");
    expect(user.content).not.toContain("Solum cannot read what is in this file");
    for (const secret of [data.picture.relativePath, data.whole.relativePath, ctx.workspaceDir]) expect(JSON.stringify(stub.asked)).not.toContain(secret);
  } finally { await stub.close(); }
});

it("holds back both the marked part and the whole screen from a model without vision, and says that neither is included (#954)", async () => {
  const stub = await ollamaStub({ vision: false });
  try {
    vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${stub.port}`);
    runnable(join(dir, "ollama"), `#!${process.execPath}\nprocess.exit(0)\n`);
    const { id } = capture("Words on the screen"), picture = Buffer.concat([jpeg, Buffer.from("PICTURE-OF-THE-MARKED-PART")]);
    const { data } = await call("POST", "home/moment", { id, region, picture: picture.toString("base64"), whole: wholeJpeg.toString("base64") }) as { data: { attachment: AttachmentMeta; picture: AttachmentMeta; whole: AttachmentMeta } };
    const { reply, error } = await askHome("ollama/seer:1b", [data.attachment.id, data.picture.id, data.whole.id]);
    expect(error).toBeUndefined();
    expect(reply).toContain("Invented answer");
    for (const { messages } of stub.asked) for (const message of messages ?? []) expect(message.images).toBeUndefined();
    const said = stub.asked.map(({ messages }) => messages?.map(({ content }) => content).join("\n") ?? "").join("\n");
    expect(said).toContain("Not included: the pictures of the marked part and of the whole screen. This model cannot be given pictures here.");
    expect(said).toContain(`The picture ${data.whole.name} is not attached to this message.`);
    expect(JSON.stringify(stub.asked)).not.toContain(picture.toString("base64"));
    expect(JSON.stringify(stub.asked)).not.toContain(wholeJpeg.toString("base64"));
  } finally { await stub.close(); }
});

it("gives nothing away of a whole screen while Solum is incognito (#954)", async () => {
  const { id } = capture("Invented words");
  expect((await call("PUT", "incognito", {})).status).toBe(200);
  expect((await call("POST", "home/moment", { id, region, picture: jpeg.toString("base64"), whole: wholeJpeg.toString("base64") })).status).toBe(409);
  expect(ctx.db.listAttachments()).toEqual([]);
});
