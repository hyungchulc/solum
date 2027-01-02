import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tokensOf } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

const WINDOW = 4096;
let dir: string, ctx: SolumContext, server: Server, ollama: Server;
type Sent = { by: string; system: string; prompt: string };
const log = () => join(dir, "log");
const sent = (): Sent[] => existsSync(log()) ? readFileSync(log(), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
const listen = (peer: Server) => new Promise<void>((resolve) => { peer.listen(0, "127.0.0.1", resolve); });
const stop = async (peer: Server) => { peer.closeAllConnections(); await new Promise<void>((resolve) => { peer.close(() => resolve()); }); };

/**
 * What all stand-ins do. As a summary they keep every FACT that they were given, in its order, like a model that does its work, and
 * as an answer they say which FACTs they had. So what one of them does not say, it was not told.
 */
const REPLY = `(system,prompt)=>{const facts=[...new Set(prompt.match(/FACT-[A-Z0-9-]+/g)??[])].join(" ");
return system.includes("Roll the previous synopsis")?"Synopsis "+facts:JSON.stringify({answer:"Known: "+facts});}`;

function commands() {
  writeFileSync(join(dir, "models_cache.json"), JSON.stringify({ models: [{ slug: "wide", visibility: "list", supported_reasoning_levels: [], context_window: 272_000 }] }));
  for (const name of ["claude", "codex", "ollama"]) {
    writeFileSync(join(dir, name), `#!${process.execPath}
const fs=require("node:fs");
if(${JSON.stringify(name)}==="ollama"||process.argv.includes("--help")||process.argv.includes("--version")){console.log("fixture");process.exit(0)}
const prompt=fs.readFileSync(0,"utf8"),system=fs.existsSync("instructions.txt")?fs.readFileSync("instructions.txt","utf8"):process.argv.join("\\n");
fs.appendFileSync(${JSON.stringify(log())},JSON.stringify({by:${JSON.stringify(name)},system,prompt})+"\\n");
const text=(${REPLY})(system,prompt);
if(prompt.includes("BREAK-OFF")&&!fs.existsSync(${JSON.stringify(join(dir, "mended"))})){console.log(JSON.stringify({type:"assistant",message:{content:[{type:"text",text:"Half of an ans"}]}}));process.exit(1)}
${name === "claude" ? 'console.log(JSON.stringify({type:"result",is_error:false,result:text}))' : 'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text}}));console.log(JSON.stringify({type:"turn.completed"}))'};
`);
    runnable(join(dir, name));
  }
}
async function open() {
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true });
  server = createSolumServer(ctx);
  await listen(server);
}
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-long-"));
  const reply = new Function(`return ${REPLY}`)() as (system: string, prompt: string) => string;
  ollama = http.createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "small:latest", model: "small:latest" }] }));
    if (req.url === "/api/ps") return res.end(JSON.stringify({ models: [{ name: "small:latest", context_length: WINDOW }] }));
    if (req.url !== "/api/chat") { res.statusCode = 404; return res.end("{}"); }
    const [{ content: system }, { content: prompt }] = JSON.parse(body).messages;
    appendFileSync(log(), JSON.stringify({ by: "ollama", system, prompt }) + "\n");
    return res.end(JSON.stringify({ message: { content: reply(system, prompt) } }));
  });
  await listen(ollama);
  for (const [key, value] of [["HOME", dir], ["USERPROFILE", dir], ["PATH", dir], ["CODEX_HOME", dir], ["OLLAMA_HOST", `127.0.0.1:${(ollama.address() as AddressInfo).port}`], ["SOLUM_CREDENTIALS", "file"]] as const) vi.stubEnv(key, value);
  commands();
  await open();
});
afterEach(async () => { await stop(server); await stop(ollama); ctx.db.close(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true, maxRetries: 10 }); });

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() };
}
const home = async () => (await call("GET", "/api/home/conversation")).data;
async function draft(message: string, modelId: string, onDevice = false) {
  const { data, status } = await call("PATCH", "/api/home/draft", { value: message, modelId, onDevice, attachmentIds: [], expectedRevision: (await home()).draft.revision });
  expect(status, data.error).toBe(200);
  return data.draft.revision as number;
}
const post = (message: string, modelId: string, onDevice: boolean, expectedRevision: number) => call("POST", "/api/home/ask", { message, modelId, onDevice, attachmentIds: [], expectedRevision });
async function ask(message: string, modelId: string, onDevice = false) {
  const before = sent().length, { status, data } = await post(message, modelId, onDevice, await draft(message, modelId, onDevice));
  expect(status, data.error).toBe(200);
  return { reply: data.reply as string, model: data.modelUsed as string, sent: sent().slice(before) };
}
const text = "말을 조금 길게 이어 가는 문장입니다. ".repeat(90);

it("keeps what was agreed through several windows, four models and a restart, and nothing private leaves", async () => {
  await ask("The launch is on FACT-TUESDAY.", "claude");
  await ask("No, correction: it is on FACT-THURSDAY.", "claude");
  await ask("Only for here: PRIVATE-WORD and FACT-SECRET-7", "ollama/small:latest", true);
  // About five times what goes along at once.
  for (let index = 0; index < 60; index++) await ask(`Turn ${index}: ${text}`, "claude");
  const said = (await home()).turns.map((turn: { message: string; reply: string }) => turn.message + turn.reply).join("").length;
  expect(said).toBeGreaterThan(5 * 24_000);

  // A: the model that nobody tells the window of gets the usual amount.
  const first = await ask("When is it? A", "claude");
  expect(first.reply).toMatch(/FACT-TUESDAY FACT-THURSDAY/);
  expect(first.sent.at(-1)!.prompt.length).toBeLessThan(40_000);
  // B: another provider, with a large window. It gets much more of it, word for word.
  const wide = await ask("When is it? B", "codex/wide");
  expect([wide.model, wide.sent.at(-1)!.by]).toEqual(["codex/wide", "codex"]);
  expect(wide.reply).toMatch(/FACT-TUESDAY FACT-THURSDAY/);
  expect(wide.sent.at(-1)!.prompt.length).toBeGreaterThan(first.sent.at(-1)!.prompt.length * 1.3);
  // Quota: whoever answers knows it.
  const quota = await ask("When is it? Quota", "quota");
  expect(quota.reply).toMatch(/FACT-TUESDAY FACT-THURSDAY/);

  const restarted = (await home()).turns.length;
  await stop(server); ctx.db.close(); await open();
  expect((await home()).turns).toHaveLength(restarted);

  // Local: everything that it gets fits, with room for an answer, and it may know what stayed here.
  const local = await ask("When is it, and what is the word? Local", "ollama/small:latest", true);
  for (const { system, prompt } of local.sent) expect(tokensOf(system + prompt)).toBeLessThanOrEqual(WINDOW * 0.75);
  expect(local.reply).toMatch(/FACT-TUESDAY FACT-THURSDAY FACT-SECRET-7/);
  // And back to A, which did not lose anything meanwhile, nor learn of what was said here.
  const back = await ask("When is it? A again", "claude");
  expect(back.reply).toMatch(/FACT-TUESDAY FACT-THURSDAY/);

  const left = sent().filter(({ by }) => by !== "ollama");
  expect(left.length).toBeGreaterThan(60);
  expect(JSON.stringify(left)).not.toMatch(/PRIVATE-WORD|FACT-SECRET-7|Local"/);
  // Everything in one conversation, each turn once, with who really answered.
  const { turns } = await home();
  expect(turns).toHaveLength(68);
  expect(new Set(turns.map(({ message }: { message: string }) => message)).size).toBe(68);
  expect(turns.slice(-5).map(({ modelUsed }: { modelUsed: string }) => modelUsed.split("/")[0])).toEqual(["claude", "codex", quota.model.split("/")[0], "ollama", "claude"]);
  expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM conversations").get()?.n).toBe(1);
}, 120_000);

it("keeps the message and not the half of an answer when one breaks off, and sends it again as one turn", async () => {
  await ask("Remember FACT-ONE", "claude");
  const revision = await draft("Go on BREAK-OFF", "claude"), broken = await post("Go on BREAK-OFF", "claude", false, revision);
  expect(broken.status).toBeGreaterThanOrEqual(400);
  let now = await home();
  expect([now.turns.length, now.draft.value, now.active.phase]).toEqual([1, "Go on BREAK-OFF", "interrupted"]);
  // The same request once more is an old one by now.
  expect((await post("Go on BREAK-OFF", "claude", false, revision)).status).toBe(409);
  // Another model takes it over with the context, twice at the same time and once in the conversation.
  writeFileSync(join(dir, "mended"), "");
  const next = await draft("Go on BREAK-OFF", "codex/wide"), tries = await Promise.all([post("Go on BREAK-OFF", "codex/wide", false, next), post("Go on BREAK-OFF", "codex/wide", false, next)]);
  expect(tries.map(({ status }) => status).sort()).toEqual([200, 409]);
  now = await home();
  expect(now.turns.map(({ message, reply }: { message: string; reply: string }) => [message, reply])).toEqual([["Remember FACT-ONE", "Known: FACT-ONE"], ["Go on BREAK-OFF", "Known: FACT-ONE"]]);
  expect(JSON.stringify(sent())).not.toContain("Half of an ans");
}, 30_000);

it("takes a changed or deleted turn out of what goes along, also out of the synopsis", async () => {
  await ask("Call it FACT-WRONG", "claude");
  for (let index = 0; index < 22; index++) await ask(`Turn ${index}: ${text}`, "claude");
  expect((await ask("What is it called?", "claude")).reply).toContain("FACT-WRONG");
  ctx.db.sqlite.prepare("DELETE FROM conversation_turns WHERE message LIKE '%FACT-WRONG%' OR reply LIKE '%FACT-WRONG%'").run();
  const { reply, sent: after } = await ask("And now?", "claude");
  expect(reply).not.toContain("FACT-WRONG");
  expect(JSON.stringify(after)).not.toContain("FACT-WRONG");
}, 60_000);

it("leaves the Home work list out rather than drop the chat of a small local model", async () => {
  await ask("Remember FACT-TUESDAY", "claude");
  await ask(`Turn 1: ${text}`, "claude");
  await ask(`Turn 2: ${text}`, "claude");
  // A model the user picked that runs on this computer, not "only here": its 4096 window is full of the rules already,
  // so the work list would push out the history and the fact with it.
  const local = await ask("What is the fact? Local", "ollama/small:latest");
  const last = local.sent.at(-1)!;
  expect(last.by).toBe("ollama");
  expect(tokensOf(last.system + last.prompt)).toBeLessThanOrEqual(WINDOW * 0.75);
  expect(last.system).not.toContain("Home work");
  expect(local.reply).toMatch(/FACT-TUESDAY/);
}, 60_000);
