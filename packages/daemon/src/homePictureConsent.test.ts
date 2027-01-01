import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSettings, updateSettings, type AttachmentMeta } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

let dir: string, ctx: SolumContext, server: http.Server;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-picture-consent-"));
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  for (const { run, timer } of ctx.toolRuns.values()) { clearTimeout(timer); run.close(); }
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  ctx.db.close();
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }) => {
  const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/${path}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() as Record<string, any> };
};

const region = { x: 0.7, y: 0.05, width: 0.25, height: 0.4 };
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40), Buffer.from("PICTURE-OF-THE-MARKED-PART")]);
const capture = (body: string) => ctx.db.createRecord({ type: "capture", title: "Invented page", body, properties: { appName: "Browser" }, provenance: "user_direct", startAt: "2026-12-30T05:00:00.000Z" });
async function moment() {
  const { id } = capture("Words on the screen");
  const { data } = await call("POST", "home/moment", { id, region, picture: jpeg.toString("base64") });
  return { attachment: data.attachment as AttachmentMeta, picture: data.picture as AttachmentMeta, ids: [data.attachment.id, data.picture.id] as string[] };
}

/** Sends the marked part's message to the model as a Home conversation does: draft first, then ask. */
async function ask(modelId: string, attachmentIds: string[], message = "Explain the part that I marked.", onDevice = false) {
  const { data: state } = await call("GET", "home/conversation");
  const saved = await call("PATCH", "home/draft", { value: message, modelId, onDevice, attachmentIds, expectedRevision: state.draft.revision });
  expect(saved.status, JSON.stringify(saved.data)).toBe(200);
  return call("POST", "home/ask", { message, modelId, onDevice, attachmentIds, expectedRevision: saved.data.draft.revision });
}
const answer = (id: string, choice: string) => call("POST", `home/calls/${id}`, { approved: true, pictureChoice: choice });

interface Tag { name: string; model: string; remote_host?: string; remote_model?: string }
/** A stand-in for Ollama on this computer that says what it was asked and answers as the tag list says. */
async function ollamaStub({ vision = true, tags }: { vision?: boolean; tags: () => Tag[] }) {
  const asked: { path: string; body: any }[] = [];
  const stub = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
    asked.push({ path: req.url!, body });
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/tags") return res.end(JSON.stringify({ models: tags() }));
    if (req.url === "/api/show") return res.end(JSON.stringify({ capabilities: vision ? ["completion", "vision"] : ["completion"] }));
    if (req.url === "/api/chat") return res.end(JSON.stringify({ message: { role: "assistant", content: JSON.stringify({ answer: "Invented answer" }) }, prompt_eval_count: 1, eval_count: 1, done: true }));
    res.statusCode = 404; res.end(JSON.stringify({ error: "not found" }));
  });
  await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
  const use = (host = "127.0.0.1") => {
    vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir);
    vi.stubEnv("OLLAMA_HOST", `${host}:${(stub.address() as AddressInfo).port}`);
    runnable(join(dir, "ollama"), `#!${process.execPath}\nprocess.exit(0)\n`);
  };
  const chats = () => asked.filter(({ path }) => path === "/api/chat").map(({ body }) => body as { messages?: { role: string; content: string; images?: string[] }[] });
  const pictures = () => chats().filter((body) => body.messages?.some(({ images }) => images?.length));
  const text = () => chats().map((body) => body.messages?.map(({ content }) => content).join("\n") ?? "").join("\n");
  const close = () => new Promise<void>((resolve) => stub.close(() => resolve()));
  return { asked, use, chats, pictures, text, close };
}
const CLOUD: Tag[] = [{ name: "seer:1b", model: "seer:1b", remote_host: "https://ollama.com", remote_model: "seer" }];
const LOCAL: Tag[] = [{ name: "seer:1b", model: "seer:1b" }];

it("asks the first time with the picture, the model and the company that gets it, and 'this time only' sends it once", async () => {
  const stub = await ollamaStub({ tags: () => CLOUD });
  try {
    stub.use();
    const { picture, ids } = await moment();
    const asked = await ask("ollama/seer:1b", ids);
    expect(asked.status, JSON.stringify(asked.data)).toBe(200);
    // Nothing has gone to the model while the question waits.
    expect(stub.chats()).toHaveLength(0);
    expect(asked.data.waiting).toMatchObject({
      server: { name: "Solum" }, tool: "picture_consent", readOnly: true, input: {},
      picture: { model: "ollama/seer:1b", to: { kind: "company", name: "Ollama" }, attachmentId: picture.id, attachmentName: picture.name },
    });
    expect((await call("GET", "home/conversation")).data.active).toMatchObject({ phase: "waiting", waiting: { id: asked.data.waiting.id } });
    const done = await answer(asked.data.waiting.id, "this_time");
    expect(done.status, JSON.stringify(done.data)).toBe(200);
    expect(done.data.reply).toContain("Invented answer");
    // The picture went, in this one message only: the choice is not remembered.
    expect(stub.pictures()).toHaveLength(1);
    expect(stub.pictures()[0]!.messages![1]!.images).toEqual([jpeg.toString("base64")]);
    expect(getSettings(ctx.db).privacy.pictureOutside).toBe("");
    // The next message asks again.
    const again = await ask("ollama/seer:1b", ids);
    expect(again.data.waiting).toMatchObject({ tool: "picture_consent" });
    await call("DELETE", `home/calls/${again.data.waiting.id}`);
  } finally { await stub.close(); }
});

it("remembers 'always': the next message goes without asking", async () => {
  const stub = await ollamaStub({ tags: () => CLOUD });
  try {
    stub.use();
    const { ids } = await moment();
    const asked = await ask("ollama/seer:1b", ids);
    const done = await answer(asked.data.waiting.id, "always");
    expect(done.status, JSON.stringify(done.data)).toBe(200);
    expect(done.data.reply).toContain("Invented answer");
    expect(stub.pictures()).toHaveLength(1);
    expect(getSettings(ctx.db).privacy.pictureOutside).toBe("always");
    const next = await ask("ollama/seer:1b", ids);
    expect(next.data.waiting, JSON.stringify(next.data)).toBeUndefined();
    expect(next.data.reply).toContain("Invented answer");
    expect(stub.pictures()).toHaveLength(2);
  } finally { await stub.close(); }
});

it("keeps the picture back for 'only the text on the screen (OCR)' and for 'not allowed', and says so to the model", async () => {
  for (const [choice, note] of [["text_only", "The user chose that a model outside this computer gets only the text of the screen."], ["never", "The user chose that no model gets a picture of the screen."]] as const) {
    updateSettings(ctx.db, { privacy: { pictureOutside: "" } });
    const stub = await ollamaStub({ tags: () => CLOUD });
    try {
      stub.use();
      const { ids } = await moment();
      const asked = await ask("ollama/seer:1b", ids);
      const done = await answer(asked.data.waiting.id, choice);
      expect(done.status, JSON.stringify(done.data)).toBe(200);
      expect(done.data.reply).toContain("Invented answer");
      expect(stub.pictures()).toHaveLength(0);
      expect(stub.text()).toContain(note);
      expect(stub.text()).toContain("Not included: the picture of that part.");
      expect(getSettings(ctx.db).privacy.pictureOutside).toBe(choice);
      // Remembered: the next message does not ask and still sends no picture.
      const next = await ask("ollama/seer:1b", ids);
      expect(next.data.waiting, choice).toBeUndefined();
      expect(next.data.reply).toContain("Invented answer");
      expect(stub.pictures()).toHaveLength(0);
      // "Not allowed" holds back the picture for a model on this computer too; text only does not.
      if (choice === "never") {
        const local = await ollamaStub({ tags: () => LOCAL });
        try {
          local.use();
          const here = await ask("ollama/seer:1b", ids);
          expect(here.data.waiting, JSON.stringify(here.data)).toBeUndefined();
          expect(local.pictures()).toHaveLength(0);
          expect(local.text()).toContain(note);
        } finally { await local.close(); }
      }
    } finally { await stub.close(); }
  }
});

it("sends nothing at all to a model elsewhere for 'only an AI on this computer', and remembers it", async () => {
  const stub = await ollamaStub({ tags: () => CLOUD });
  try {
    stub.use();
    const { ids } = await moment();
    const asked = await ask("ollama/seer:1b", ids);
    const done = await answer(asked.data.waiting.id, "local_only");
    // Neither the picture nor its text goes to that model: the turn fails with that reason and nothing reached it.
    expect(done.status).toBe(502);
    expect(done.data.error).toContain("You chose that screen pictures go only to an AI on this computer, so nothing was sent to ollama/seer:1b.");
    expect(stub.chats()).toHaveLength(0);
    expect(getSettings(ctx.db).privacy.pictureOutside).toBe("local_only");
    // The next message to a model elsewhere is refused the same way without asking again.
    const next = await ask("ollama/seer:1b", ids);
    expect(next.status).toBe(502);
    expect(next.data.error).toContain("only to an AI on this computer");
    expect(stub.chats()).toHaveLength(0);
  } finally { await stub.close(); }
});

it("sends nothing at all for 'only an AI on this computer' also to a model without vision, in private mode, to a program and with Auto", async () => {
  const refused = "You chose that screen pictures go only to an AI on this computer, so nothing was sent to ";
  // A model outside this computer that cannot see pictures: the text of the screen went there before.
  const stub = await ollamaStub({ vision: false, tags: () => CLOUD });
  try {
    stub.use();
    updateSettings(ctx.db, { privacy: { pictureOutside: "local_only" } });
    const { ids } = await moment();
    const noVision = await ask("ollama/seer:1b", ids);
    expect(noVision.status, JSON.stringify(noVision.data)).toBe(502);
    expect(noVision.data.error).toContain(refused + "ollama/seer:1b");
    expect(stub.chats()).toHaveLength(0);
    // Private mode makes no difference: neither the text nor the picture goes to that model.
    updateSettings(ctx.db, { privacy: { pictureOutside: "local_only", privateMode: true } });
    const dark = await ask("ollama/seer:1b", ids);
    expect(dark.status, JSON.stringify(dark.data)).toBe(502);
    expect(dark.data.error).toContain(refused + "ollama/seer:1b");
    expect(stub.chats()).toHaveLength(0);
  } finally { await stub.close(); }
  // A program is not run at all.
  vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  const ran = join(dir, "ran");
  writeFileSync(join(dir, "claude"), `#!${process.execPath}\nrequire("node:fs").appendFileSync(${JSON.stringify(ran)}, "ran");\nconsole.log(JSON.stringify({type:"result",is_error:false,result:JSON.stringify({answer:"Invented answer"})}));\n`);
  runnable(join(dir, "claude"));
  updateSettings(ctx.db, { privacy: { pictureOutside: "local_only", privateMode: false } });
  const { ids } = await moment();
  const program = await ask("claude", ids);
  expect(program.status, JSON.stringify(program.data)).toBe(502);
  expect(program.data.error).toContain(refused + "claude");
  expect(existsSync(ran)).toBe(false);
  // Auto asks no model elsewhere either.
  const auto = await ask("auto", ids);
  expect(auto.status, JSON.stringify(auto.data)).toBe(502);
  expect(auto.data.error).toContain("only to an AI on this computer");
  expect(existsSync(ran)).toBe(false);
});

it("gives the window only the picture of the open question, and nothing once it is closed", async () => {
  const stub = await ollamaStub({ tags: () => CLOUD });
  try {
    stub.use();
    const { picture, ids } = await moment();
    // No open question under that id: nothing is given, and the text attachment is never served as a picture.
    expect((await call("GET", `home/calls/${ids[0]}/picture`)).status).toBe(404);
    expect((await call("GET", "home/calls/12345678-1234-4234-8234-123456789abc/picture")).status).toBe(404);
    const asked = await ask("ollama/seer:1b", ids);
    expect(asked.data.waiting).toMatchObject({ tool: "picture_consent" });
    const shown = await call("GET", `home/calls/${asked.data.waiting.id}/picture`);
    expect(shown.status, JSON.stringify(shown.data)).toBe(200);
    expect(shown.data.dataUrl).toBe(`data:image/jpeg;base64,${jpeg.toString("base64")}`);
    expect(picture.id).toBe(asked.data.waiting.picture.attachmentId);
    // Closed: nothing more is given.
    await call("DELETE", `home/calls/${asked.data.waiting.id}`);
    expect((await call("GET", `home/calls/${asked.data.waiting.id}/picture`)).status).toBe(404);
  } finally { await stub.close(); }
});

it("sends nothing when the question is closed, and asks again the next time", async () => {
  const stub = await ollamaStub({ tags: () => CLOUD });
  try {
    stub.use();
    const { ids } = await moment();
    const asked = await ask("ollama/seer:1b", ids);
    expect(asked.data.waiting).toMatchObject({ tool: "picture_consent" });
    // Closing the question (Stop) sends nothing and keeps no choice.
    const dropped = await call("DELETE", `home/calls/${asked.data.waiting.id}`);
    expect(dropped.status).toBe(200);
    expect(stub.chats()).toHaveLength(0);
    expect(getSettings(ctx.db).privacy.pictureOutside).toBe("");
    expect((await call("GET", "home/conversation")).data.active?.phase).not.toBe("waiting");
    // Asking again asks again.
    const again = await ask("ollama/seer:1b", ids);
    expect(again.data.waiting).toMatchObject({ tool: "picture_consent" });
    expect(again.data.waiting.id).not.toBe(asked.data.waiting.id);
    expect(stub.chats()).toHaveLength(0);
    await call("DELETE", `home/calls/${again.data.waiting.id}`);
  } finally { await stub.close(); }
});

it("looks again at the settings and private mode as they are when the answer comes, not as they were when it asked", async () => {
  const stub = await ollamaStub({ tags: () => CLOUD });
  try {
    stub.use();
    // The choice changed in Settings while the question waited: "not allowed" wins over the answer "this time only".
    const first = await moment();
    const asked = await ask("ollama/seer:1b", first.ids);
    expect(asked.data.waiting).toMatchObject({ tool: "picture_consent" });
    expect((await call("PATCH", "settings", { privacy: { pictureOutside: "never" } })).status).toBe(200);
    const done = await answer(asked.data.waiting.id, "this_time");
    expect(done.status, JSON.stringify(done.data)).toBe(200);
    expect(done.data.reply).toContain("Invented answer");
    expect(stub.pictures()).toHaveLength(0);
    expect(stub.text()).toContain("The user chose that no model gets a picture of the screen.");
    expect(getSettings(ctx.db).privacy.pictureOutside).toBe("never");

    // Private mode switched on while the question waited: only the text goes.
    updateSettings(ctx.db, { privacy: { pictureOutside: "" } });
    const second = await moment();
    const waiting = await ask("ollama/seer:1b", second.ids);
    expect(waiting.data.waiting).toMatchObject({ tool: "picture_consent" });
    expect((await call("PATCH", "settings", { privacy: { privateMode: true } })).status).toBe(200);
    const after = await answer(waiting.data.waiting.id, "this_time");
    expect(after.status, JSON.stringify(after.data)).toBe(200);
    expect(after.data.reply).toContain("Invented answer");
    expect(stub.pictures()).toHaveLength(0);
    expect(stub.text()).toContain("Private mode is on, so only the text goes to a model outside this computer.");
  } finally { await stub.close(); }
});

it("keeps private mode stronger than 'always', in the settings and for this chat, with no question asked", async () => {
  const stub = await ollamaStub({ tags: () => CLOUD });
  try {
    stub.use();
    updateSettings(ctx.db, { privacy: { pictureOutside: "always", privateMode: true } });
    const first = await moment();
    const done = await ask("ollama/seer:1b", first.ids);
    expect(done.data.waiting, JSON.stringify(done.data)).toBeUndefined();
    expect(done.data.reply).toContain("Invented answer");
    expect(stub.pictures()).toHaveLength(0);
    expect(stub.text()).toContain("Private mode is on, so only the text goes to a model outside this computer.");

    // Private mode for this chat alone, with the question not answered yet: no question, only the text.
    updateSettings(ctx.db, { privacy: { pictureOutside: "", privateMode: false } });
    expect((await call("PUT", "home/private-mode", { on: true })).status).toBe(200);
    const second = await moment();
    const chat = await ask("ollama/seer:1b", second.ids);
    expect(chat.data.waiting, JSON.stringify(chat.data)).toBeUndefined();
    expect(chat.data.reply).toContain("Invented answer");
    expect(stub.pictures()).toHaveLength(0);
    expect(stub.text()).toContain("Private mode is on, so only the text goes to a model outside this computer.");
  } finally { await stub.close(); }
});

it("counts Ollama on another computer as outside: asks, names that computer, and sends only by the answer", async () => {
  const seen: { host: string; path: string; body: any }[] = [];
  const real = globalThis.fetch;
  const remoteTags: Tag[] = [{ name: "seer:1b", model: "seer:1b" }];
  vi.stubGlobal("fetch", (input: any, init?: any) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.hostname !== "ollama.elsewhere.test") return real(input, init);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    seen.push({ host: url.hostname, path: url.pathname, body });
    const reply = url.pathname === "/api/tags" ? { models: remoteTags } : url.pathname === "/api/show" ? { capabilities: ["completion", "vision"] }
      : url.pathname === "/api/chat" ? { message: { role: "assistant", content: JSON.stringify({ answer: "Invented answer" }) }, prompt_eval_count: 1, eval_count: 1, done: true } : { error: "not found" };
    return Promise.resolve(new Response(JSON.stringify(reply), { status: url.pathname === "/api/tags" || url.pathname === "/api/show" || url.pathname === "/api/chat" ? 200 : 404, headers: { "Content-Type": "application/json" } }));
  });
  vi.stubEnv("HOME", dir); vi.stubEnv("USERPROFILE", dir); vi.stubEnv("PATH", dir); vi.stubEnv("OLLAMA_HOST", "ollama.elsewhere.test:11434");
  runnable(join(dir, "ollama"), `#!${process.execPath}\nprocess.exit(0)\n`);
  const { picture, ids } = await moment();
  const asked = await ask("ollama/seer:1b", ids);
  expect(asked.status, JSON.stringify(asked.data)).toBe(200);
  expect(asked.data.waiting).toMatchObject({ tool: "picture_consent", picture: { model: "ollama/seer:1b", to: { kind: "computer", name: "ollama.elsewhere.test" }, attachmentId: picture.id } });
  expect(seen.filter(({ path }) => path === "/api/chat")).toHaveLength(0);
  const done = await answer(asked.data.waiting.id, "this_time");
  expect(done.status, JSON.stringify(done.data)).toBe(200);
  expect(done.data.reply).toContain("Invented answer");
  const pictures = seen.filter(({ path, body }) => path === "/api/chat" && body?.messages?.some(({ images }: { images?: string[] }) => images?.length));
  expect(pictures).toHaveLength(1);
  expect(pictures[0]!.body.messages[1].images).toEqual([jpeg.toString("base64")]);
  // And nothing of any of it went to Ollama on this computer.
  expect(seen.every(({ host }) => host === "ollama.elsewhere.test")).toBe(true);
});

it("looks again at the tag at the address that gets the body: a tag that was local and is a cloud one at the call is refused", async () => {
  // One of this computer while the message is built and the model is chosen; after the first /api/tags that follows the
  // model's first answer (the tool choice), Ollama lists the same tag as its cloud model: the call's own probe sees that.
  let stub: Awaited<ReturnType<typeof ollamaStub>>;
  let tagsAfterChat = 0;
  stub = await ollamaStub({ tags: () => {
    if (stub.chats().length === 0) return LOCAL;
    tagsAfterChat += 1;
    return tagsAfterChat <= 1 ? LOCAL : CLOUD;
  } });
  try {
    stub.use();
    const { ids } = await moment();
    const asked = await ask("ollama/seer:1b", ids);
    expect(stub.asked.some(({ path }) => path === "/api/chat"), JSON.stringify(asked.data)).toBe(true);
    // The turn had decided on the picture while the tag was local; at the call the tag was a cloud one, so nothing carried it.
    expect(asked.status, JSON.stringify(asked.data)).toBe(502);
    expect(asked.data.error).toContain("The picture of the marked part cannot be used.");
    expect(stub.pictures()).toHaveLength(0);
    expect(getSettings(ctx.db).privacy.pictureOutside).toBe("");
  } finally { await stub.close(); }
});
