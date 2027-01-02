import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { inPrivatePlace, updateSettings } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { homeConversation } from "./homeConversation.js";
import { managedHttpVerifier, MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER } from "./managedLaunch.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

const MAIL = "minsu.kim@example.com", PHONE = "010-1234-5678";
/** It plans work for a message that begins with WORK, in a project when the message names one with "in <title>:". Else it says what it was asked. */
const MODEL = (dir: string) => `#!${process.execPath}
if(process.argv.includes("--help")){console.log("--model <model>  Model alias 'sonnet'");process.exit(0);}
const fs=require("node:fs"),text=fs.readFileSync(0,"utf8");
let data;try{data=JSON.parse(text)}catch{data={plain:text}}
fs.appendFileSync(${JSON.stringify(join(dir, "prompts"))},text+"\\n"+process.argv.join(" ")+"\\n");
const say=(result)=>console.log(JSON.stringify({type:"result",is_error:false,result:typeof result==="string"?result:JSON.stringify(result),usage:{input_tokens:10,output_tokens:3},total_cost_usd:0.000002}));
const q=data.question??"",worker={id:"a",recipient:"claude",role:"fixture",instruction:"Synthetic a: "+q.slice(0,200),dependsOn:[],deadlineMs:10000,budget:{maxTokens:100,maxCostMicros:1000}};
if(data.offer?.tool==="plan_task"){
  const one=data.projects.find(p=>q.includes("in "+p.title));
  fs.writeFileSync(${JSON.stringify(join(dir, "projects"))},JSON.stringify(data.projects));
  if(q.startsWith("KEEP"))say(data.projects[0]?{tool:"keep_project",project:{id:data.projects[0].id}}:{done:true});
  else say({tool:"plan_task",title:"Synthetic work",maxConcurrent:1,workers:q.includes("both")?[worker,{...worker,id:"b"}]:[worker],...(one&&{project:{id:one.id}})});
}else if(data.capabilities?.considerTask&&/^(WORK|KEEP)/.test(q))say({tool:"consider_task"});
else if(q.startsWith("SLOW")){fs.writeFileSync(${JSON.stringify(join(dir, "waiting"))},"");const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(dir, "release"))})){clearInterval(timer);say({answer:"At last"})}},20);}
else if(data.question)say({answer:"You wrote: "+q});
else if(text.includes("The tools, as JSON"))say(text.includes("The calls until now")?{done:true}:{call:{tool:"s1.find",input:{q:"from:[EMAIL_1]"}}});
else say(text.includes("Synthetic a")?"Worker result for [EMAIL_1]":"Together");
`;

let dir: string, ctx: SolumContext, server: http.Server, port: number, token: string;
/** All that has reached a model since the last look. */
const sent = () => { const at = join(dir, "prompts"), text = existsSync(at) ? readFileSync(at, "utf8") : ""; rmSync(at, { force: true }); return text; };
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }): Promise<{ status?: number; data: any }> {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const request = (method: string, path: string, headers: Record<string, string>, text?: string) => new Promise<{ status?: number; data: any }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, headers, agent }, (res) => {
      let said = "";
      res.on("data", (chunk) => said += chunk);
      res.on("end", () => resolve({ status: res.statusCode, data: said ? JSON.parse(said) : undefined }));
    });
    req.on("error", reject);
    req.end(text);
  });
  try {
    expect((await request("GET", "/api/managed-proof", { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") })).status).toBe(204);
    const text = body === undefined ? undefined : JSON.stringify(body);
    return await request(method, path, { [MANAGED_HTTP_HEADER]: token, "X-Solum-Workspace": ctx.workspaceKey, ...headers, ...(text && { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) }) }, text);
  } finally { agent.destroy(); }
}
const home = async () => (await call("GET", "/api/home/conversation")).data;
const draft = async (value: string, privateMode?: boolean) => (await call("PATCH", "/api/home/draft", { value, onDevice: false, modelId: "claude", attachmentIds: [], expectedRevision: (await home()).draft.revision, ...(privateMode !== undefined && { privateMode }) })).data.draft;
async function send(message: string, privateMode?: boolean, more: object = {}) {
  const { revision } = await draft(message, privateMode);
  return call("POST", "/api/home/ask", { message, modelId: "claude", onDevice: false, attachmentIds: [], expectedRevision: revision, ...(privateMode && { privateMode }), ...more });
}
const project = (title: string) => ctx.db.createRecord({ type: "project", title, provenance: "user_direct" }).id;
const rules = (id: string, body: object) => call("PUT", `/api/projects/${id}/rules`, body);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-home-private-")); mkdirSync(join(dir, "bin")); mkdirSync(join(dir, "codex-home"));
  runnable(join(dir, "bin", "claude"), MODEL(dir));
  vi.stubEnv("PATH", join(dir, "bin")); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1"); vi.stubEnv("CODEX_HOME", join(dir, "codex-home"));
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0 });
  const challenge = randomBytes(32).toString("hex");
  token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  server = createSolumServer(ctx, http.createServer(), managedHttpVerifier(Buffer.from(challenge)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as import("node:net").AddressInfo).port;
  for (const { id } of ctx.db.listRecords()) ctx.db.deleteRecord(id);
  updateSettings(ctx.db, { models: { providerPriority: ["claude"], monthlyBudgetUsd: 1 } });
});
afterEach(async () => {
  server.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve()));
  await ctx.taskLifecycle?.close(); await ctx.mcpServers.close(); ctx.db.close(); vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true });
});

it("covers one message, and what it had in every later one, while the rest goes out as it is", async () => {
  const { data } = await send(`Write to ${MAIL}`, true);
  expect(data.reply).toBe(`You wrote: Write to ${MAIL}`);
  expect(sent()).not.toContain(MAIL);
  const now = await home();
  expect(now.turns.at(-1)).toMatchObject({ message: `Write to ${MAIL}`, privateMode: true }); expect(now.privateMode).toBeUndefined(); expect(now.draft.privateMode).toBeUndefined();
  // The earlier message goes along with this one, which is not private.
  await send(`Now call ${PHONE}`);
  const later = sent(); expect(later).toContain(PHONE); expect(later).toContain("[EMAIL_1]"); expect(later).not.toContain(MAIL);
  expect((await home()).turns.at(-1).privateMode).toBeUndefined();
});

it("keeps the mark of a draft that another window saves without a word of it, and sends by that", async () => {
  expect((await draft("Hello", true)).privateMode).toBe(true); expect((await draft(`Hello ${MAIL}`)).privateMode).toBe(true);
  const { revision } = (await home()).draft;
  await call("POST", "/api/home/ask", { message: `Hello ${MAIL}`, modelId: "claude", onDevice: false, attachmentIds: [], expectedRevision: revision });
  expect(sent()).not.toContain(MAIL);
  await draft("x", true); expect((await draft("x", false)).privateMode).toBeUndefined();
});

it("holds for the conversation until it is switched off there, and does not touch the settings", async () => {
  expect((await call("PUT", "/api/home/private-mode", { on: true }, {})).status).toBe(403);
  expect((await call("PUT", "/api/home/private-mode", {})).status).toBe(400);
  expect((await call("PUT", "/api/home/private-mode", { on: true })).data).toEqual({ privateMode: true }); expect((await home()).privateMode).toBe("conversation");
  await send(`Mail ${MAIL}`); expect(sent()).not.toContain(MAIL);
  await call("PUT", "/api/home/private-mode", { on: false }); await send(`Call ${PHONE}`);
  const later = sent(); expect(later).toContain(PHONE); expect(later).not.toContain(MAIL);
  updateSettings(ctx.db, { privacy: { privateMode: true } }); expect((await home()).privateMode).toBe("settings");
  await call("PUT", "/api/home/private-mode", { on: false }); await send("Mail other@example.com"); expect(sent()).not.toContain("other@example.com");
});

it("asks only models of this computer when the settings say so for private mode", async () => {
  updateSettings(ctx.db, { privacy: { privateLocalOnly: true } });
  expect((await send("Hello", true)).data.error).toContain("Private mode lets only models on this computer answer."); expect(sent()).toBe("");
  // The draft comes back as it was meant.
  expect((await home()).draft).toMatchObject({ value: "Hello", privateMode: true });
});

it("makes a message private that names a private project, and one that a model puts there", async () => {
  const id = project("Garden app");
  expect((await rules(id, { privateMode: true })).data).toEqual({ rules: { privateMode: true } }); expect((await call("GET", `/api/projects/${id}`)).data.rules).toEqual({ privateMode: true });
  await send(`For the garden  app write to ${MAIL}`); expect(sent()).not.toContain(MAIL);
  await send(`KEEP this: ${PHONE}`); expect(sent()).toContain(PHONE);
  expect((await home()).turns.at(-1).privateMode).toBe(true);
  await send("And then?"); expect(sent()).not.toContain("1234");
  // Of the project, a model learns the name alone.
  expect(JSON.parse(readFileSync(join(dir, "projects"), "utf8"))).toEqual([{ id, title: "Garden app", goal: "" }]);
  expect((await rules(id, { privateMode: true, programs: ["grok"] })).status).toBe(400); expect((await rules("none", { privateMode: true })).status).toBe(404);
  expect((await call("PUT", `/api/projects/${id}/rules`, { privateMode: false }, {})).status).toBe(403);
});

it("gives what a project may use as a file, reads one without saving it, and saves only over what the user has seen", async () => {
  const id = project("Garden app"), other = project("Shop"); await rules(id, { privateMode: true, programs: ["claude"] });
  const { data: { content } } = await call("GET", `/api/projects/${id}/rules/file`);
  expect((await call("POST", "/api/projects/rules/read", { content })).data).toEqual({ name: "Garden app", rules: { privateMode: true, programs: ["claude"] }, more: false });
  expect((await call("GET", `/api/projects/${other}`)).data.rules).toEqual({ privateMode: false });
  expect((await call("POST", "/api/projects/rules/read", { content: "{}" })).status).toBe(400); expect((await call("GET", "/api/projects/none/rules/file")).status).toBe(404);
  // Another window has set something in between.
  await rules(other, { privateMode: true });
  expect((await rules(other, { privateMode: false, programs: ["claude"], seen: { privateMode: false } })).status).toBe(409); expect((await call("GET", `/api/projects/${other}`)).data.rules).toEqual({ privateMode: true });
  expect((await rules(other, { privateMode: true, programs: ["claude"], seen: { privateMode: true } })).data).toEqual({ rules: { privateMode: true, programs: ["claude"] } });
});

it("covers what was said in a project before it was made private", async () => {
  const id = project("Garden app");
  await send(`KEEP this: ${PHONE}`); await send("Go on"); expect(sent()).toContain("1234");
  await rules(id, { privateMode: true }); await send("Go on"); expect(sent()).not.toContain("1234");
});

const proposal = (answer: { data: any }) => answer.data.tools.find((step: { taskProposal?: object }) => step.taskProposal).taskProposal.runId as string;
const inspect = async (id: string) => (await call("GET", `/api/task-runs/${id}`)).data;
const start = (id: string, task: any) => call("POST", `/api/task-runs/${id}/start`, { payloadDigests: [...task.payloads, ...(task.answer?.payload ? [task.answer.payload] : [])].map(({ digest }: { digest: string }) => digest), acceptsSoftBudget: true });

it("shows for a Task of a private message what its worker gets, sends exactly that, and gives the real result back", async () => {
  const id = proposal(await send(`WORK, both for ${MAIL}`, true)); expect(sent()).not.toContain(MAIL);
  const task = await inspect(id);
  expect(task.limits).toEqual({ privateMode: true, projects: [] }); expect(task.payloads[0].sent).toMatchObject({ hidden: { email: 1 } }); expect(task.payloads[0].sent.prompt).not.toContain(MAIL);
  expect((await start(id, task)).status).toBe(200);
  const out = sent(); expect(out).toContain(task.payloads[0].sent.prompt); expect(out).not.toContain(MAIL);
  expect((await inspect(id)).dispatch.workers[0]).toMatchObject({ state: "succeeded", result: `Worker result for ${MAIL}` });
  await vi.waitFor(async () => expect((await inspect(id)).answer.state).toBe("model"));
  // The results had the address in them again.
  const last = sent(); expect(last).toContain("Worker result for [EMAIL_1]"); expect(last).not.toContain(MAIL);
  expect((await home()).turns.at(-1).privateMode).toBe(true);
});

it("starts nothing on a yes to a text that would now go out in another way", async () => {
  const garden = project("Garden app"), id = proposal(await send(`WORK in Garden app for ${MAIL}`)); sent();
  const before = await inspect(id); expect(before.payloads[0].sent).toBeUndefined(); expect(before.limits).toEqual({ privateMode: false, projects: [] });
  await rules(garden, { privateMode: true });
  expect((await start(id, before)).status).toBe(409); expect(sent()).toBe("");
  const now = await inspect(id); expect(now.limits).toEqual({ privateMode: true, projects: ["Garden app"] }); expect(now.payloads[0].sent.prompt).not.toContain(MAIL);
  // And the other way round.
  await rules(garden, { privateMode: false }); ctx.db.sqlite.exec("UPDATE conversation_turns SET private_mode = 0");
  expect((await start(id, now)).status).toBe(409); expect(sent()).toBe("");
  expect((await start(id, await inspect(id))).status).toBe(200); expect(sent()).toContain(MAIL);
});

it("lets only the programs of the project work on its Tasks, and says so before the yes", async () => {
  const garden = project("Garden app"); await rules(garden, { privateMode: false, programs: ["codex"] });
  const id = proposal(await send("WORK in Garden app")); sent();
  expect(JSON.parse(readFileSync(join(dir, "projects"), "utf8"))[0]).toMatchObject({ onlyWorkers: ["codex"] });
  const task = await inspect(id); expect(task).toMatchObject({ startBlocker: "project_limits", limits: { projects: ["Garden app"], programs: ["codex"] } });
  expect((await start(id, task)).status).toBe(409); expect(sent()).toBe("");
  await rules(garden, { privateMode: false, programs: ["claude"] });
  const now = await inspect(id); expect(now.startBlocker).toBeUndefined(); expect((await start(id, now)).status).toBe(200);
});

it("covers a chat in incognito too while the conversation is private", async () => {
  await call("PUT", "/api/home/private-mode", { on: true }); await call("PUT", "/api/incognito", { reads: false });
  const answer = await call("POST", "/api/chat", { message: `Mail ${MAIL}`, modelId: "claude", attachmentIds: [] });
  expect(answer.data.reply).toBeTruthy(); const out = sent(); expect(out).toContain("[EMAIL_1]"); expect(out).not.toContain(MAIL);
});

it("asks before a free tool gets what is private, gives it the real value on a yes, and covers what comes back and what follows", async () => {
  const tool = { name: "find", mode: "free", readOnly: true, digest: "d", inputSchema: {}, description: "Finds mail" }, got: object[] = [];
  const mail = { id: "mail", name: "Mail", secrets: [], enabled: true, check: { ok: true, latencyMs: 1, checkedAt: "" }, offs: 0, tools: [tool] };
  vi.spyOn(ctx.mcpServers, "list").mockReturnValue([mail] as never); vi.spyOn(ctx.mcpServers, "get").mockReturnValue(mail as never);
  vi.spyOn(ctx.mcpServers, "open").mockResolvedValue({ tools: [tool], close() {}, call: async (_: string, input: object, __: unknown, check: () => void) => { check(); got.push(input); return { text: `Mail of ${MAIL}, ${PHONE}`, failed: false }; } } as never);
  const { data } = await send(`Look for ${MAIL}`, true, { tools: "claude", toolsGrant: ctx.mcpServers.grants().chat });
  expect(data.waiting).toMatchObject({ tool: "find", input: { q: `from:${MAIL}` }, personal: ["email"] }); expect(got).toEqual([]);
  const answer = await call("POST", `/api/home/calls/${data.waiting.id}`, { approved: true });
  expect(got).toEqual([{ q: `from:${MAIL}` }]); expect(answer.data.reply).toBeTruthy();
  const out = sent(); expect(out).toContain("Mail of [EMAIL_1], [PHONE_1]"); expect(out).not.toContain(MAIL); expect(out).not.toContain(PHONE);
});

it("covers later what was private in a message whose answer was cut off", async () => {
  const { revision } = await draft(`Call ${PHONE}`, true), { store } = homeConversation(ctx), { id } = store.claim(`Call ${PHONE}`, false, [], revision, "claude", "claude");
  ctx.db.sqlite.prepare("UPDATE home_conversation SET active_phase = 'interrupted', active_partial = 'I will', active_end = 'stopped' WHERE active_id = ?").run(id);
  await send("Something else"); expect((await home()).turns[0]).toMatchObject({ message: `Call ${PHONE}`, unfinished: "stopped", privateMode: true }); expect(sent()).not.toContain(PHONE);
});

it("holds for a message that waits, in every request about it, and not for the one that waits behind it", async () => {
  homeConversation(ctx).store.most = 1;
  const slow = send("SLOW one"); await vi.waitFor(() => expect(existsSync(join(dir, "waiting"))).toBe(true), 5000); sent();
  expect((await send(`Mail ${MAIL}`, true)).data).toMatchObject({ next: { id: expect.any(String) } }); await send(`Call ${PHONE}`);
  const { next } = await home(); expect(next.map(({ privateMode }: { privateMode?: true }) => privateMode)).toEqual([true, undefined]);
  // Whether it adds to the one before is asked of a model too.
  await vi.waitFor(() => expect(existsSync(join(dir, "prompts"))).toBe(true)); writeFileSync(join(dir, "release"), ""); await slow;
  await vi.waitFor(async () => expect((await home()).turns).toHaveLength(3), 10_000);
  const out = sent(); expect(out).toContain("[EMAIL_1]"); expect(out).not.toContain(MAIL); expect(out).toContain(PHONE);
  expect((await home()).turns.map(({ privateMode }: { privateMode?: true }) => privateMode)).toEqual([undefined, true, undefined]);
});

it("makes a waiting message private when its new words name a private project, or when the conversation becomes private", async () => {
  homeConversation(ctx).store.most = 1;
  await rules(project("Garden app"), { privateMode: true });
  const slow = send("SLOW one"); await vi.waitFor(() => expect(existsSync(join(dir, "waiting"))).toBe(true), 5000);
  const { next: { id } } = (await send("Mail somebody")).data; await send(`And ${PHONE}`);
  // Nothing was private yet when Solum asked what this one belongs to.
  await vi.waitFor(() => expect(sent()).toContain(PHONE), 5000);
  const { data } = await call("PUT", `/api/home/next/${id}`, { message: `Garden app: mail ${MAIL}`, expectedRevision: (await home()).next[0].revision }); expect(data.next.privateMode).toBe(true);
  await call("PUT", "/api/home/private-mode", { on: true }); sent(); writeFileSync(join(dir, "release"), ""); await slow;
  await vi.waitFor(async () => expect((await home()).turns).toHaveLength(3), 10_000);
  const out = sent(); expect(out).not.toContain(MAIL); expect(out).not.toContain(PHONE);
});

it("is a place for nobody else: a request beside it is not covered", async () => {
  await Promise.all([inPrivatePlace(() => true, () => new Promise((done) => setTimeout(done, 50))), send(`Mail ${MAIL}`)]); expect(sent()).toContain(MAIL);
});
