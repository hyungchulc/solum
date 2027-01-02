import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RecordTrash, updateSettings } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { projectIn } from "./homeProjects.js";
import { managedHttpVerifier, MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER } from "./managedLaunch.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

/** The stand-in model decides by the first word of the message. What it does with a list is what a real one is told to do. */
const MODEL = (dir: string) => `#!${process.execPath}
if(process.argv.includes("--help")){console.log("--model <model>  Model alias 'sonnet'");process.exit(0);}
const fs=require("node:fs"),text=fs.readFileSync(0,"utf8");
let data;try{data=JSON.parse(text)}catch{data={plain:text}}
fs.appendFileSync(${JSON.stringify(join(dir, "prompts.jsonl"))},JSON.stringify(data)+"\\n");
const say=(result)=>console.log(JSON.stringify({type:"result",is_error:false,result:typeof result==="string"?result:JSON.stringify(result),usage:{input_tokens:10,output_tokens:3},total_cost_usd:0.000002}));
const q=data.question??"",worker=(id,recipient)=>({id,recipient,role:"fixture",instruction:"Synthetic "+id,dependsOn:[],deadlineMs:10000,budget:{maxTokens:100,maxCostMicros:1000}});
const plan={tool:"plan_task",title:"Synthetic work",maxConcurrent:1,workers:[worker("a","claude")]};
const [word,...more]=q.split(": "),name=more.join(": ");
if(data.offer?.tool==="plan_task"){
  const one=data.projects.find(p=>p.title===name);
  const project=word==="NEW"||word==="WORK"?{title:name,goal:"Goal of "+name}:word==="ON"||word==="ONWORK"?one&&{id:one.id}:word==="FORGED"?{id:name}:word==="ODD"?{title:name,goal:"x",allow:"everything"}:undefined;
  if(word==="SLOW"){fs.writeFileSync(${JSON.stringify(join(dir, "waiting"))},"");const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(join(dir, "release"))})){clearInterval(timer);say({tool:"keep_project",project:one?{id:one.id}:{title:name,goal:"g"}})}},20);}
  else if(word==="WORK"||word==="ONWORK")say({...plan,...(project&&{project})});
  else say(project?{tool:"keep_project",project}:{done:true});
}else if(data.capabilities?.considerTask&&/^(NEW|WORK|ON|ONWORK|FORGED|ODD|SLOW|UNSURE)$/.test(word))say({tool:"consider_task"});
else if(data.question)say({answer:"Fixture answer"});
else say(text.includes("Synthetic a")?"Worker result fixture":"Fixture answer");
`;

let dir: string, ctx: SolumContext, server: http.Server, port: number, token: string;
const asked = () => existsSync(join(dir, "prompts.jsonl")) ? readFileSync(join(dir, "prompts.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
const decided = () => asked().filter(({ offer }) => offer?.tool === "plan_task");
const projects = () => ctx.db.listRecords({ type: "project" });
async function start() {
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0 });
  const challenge = randomBytes(32).toString("hex");
  token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  server = createSolumServer(ctx, http.createServer(), managedHttpVerifier(Buffer.from(challenge)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as import("node:net").AddressInfo).port;
}
async function stop() {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await ctx.taskLifecycle?.close();
  await ctx.mcpServers.close();
  ctx.db.close();
}
async function call(method: string, path: string, body?: unknown, workspace = ctx.workspaceKey): Promise<{ status?: number; data: any }> {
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
    return await request(method, path, { [MANAGED_HTTP_HEADER]: token, "X-Solum-Request": "1", "X-Solum-Workspace": workspace, ...(text && { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(text)) }) }, text);
  } finally { agent.destroy(); }
}
async function send(message: string, onDevice = false, modelId = "claude") {
  const home = await call("GET", "/api/home/conversation");
  const saved = await call("PATCH", "/api/home/draft", { value: message, onDevice, modelId, attachmentIds: [], expectedRevision: home.data.draft.revision });
  return call("POST", "/api/home/ask", { message, modelId, onDevice, attachmentIds: [], expectedRevision: saved.data.draft.revision });
}
const kept = (answer: { data: any }) => answer.data.tools?.find((step: { tool: string }) => step.tool === "keep_project")?.project;
const place = (receipt: { receiptId: string }, projectId: string | null) => call("PUT", `/api/project-receipts/${receipt.receiptId}`, { projectId });
const view = async (id: string) => (await call("GET", `/api/projects/${id}`)).data;
/** What the chat has stored, which is what every window shows. */
const stored = async () => (await call("GET", "/api/home/conversation")).data.turns.flatMap((turn: { tools?: { project?: unknown }[] }) => turn.tools?.flatMap(({ project }) => project ?? []) ?? []);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-home-projects-"));
  mkdirSync(join(dir, "bin"));
  mkdirSync(join(dir, "codex-home"));
  writeFileSync(join(dir, "bin", "claude"), MODEL(dir));
  runnable(join(dir, "bin", "claude"));
  vi.stubEnv("PATH", join(dir, "bin"));
  vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1");
  vi.stubEnv("CODEX_HOME", join(dir, "codex-home"));
  await start();
  for (const { id } of projects()) ctx.db.deleteRecord(id);
  updateSettings(ctx.db, { models: { providerPriority: ["claude"], monthlyBudgetUsd: 1 } });
});
afterEach(async () => {
  await stop();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

it("makes a project for lasting work, answers the message, uses the project again by its id, and keeps other talk out of it", async () => {
  const first = await send("NEW: Garden app");
  expect(first.status).toBe(200);
  expect(first.data.reply).toBe("Fixture answer");
  const made = kept(first), [project] = projects();
  expect(made).toEqual({ receiptId: expect.any(String), id: project!.id, title: "Garden app", made: true });
  expect(project).toMatchObject({ title: "Garden app", body: "Goal of Garden app", status: "todo", provenance: "tool_output" });
  // Nothing was started, and no Task was made of it.
  expect(ctx.db.sqlite.prepare("SELECT count(*) AS n FROM task_admissions").get()!.n).toBe(0);

  const talk = await send("How is the weather?");
  expect(kept(talk)).toBeUndefined();
  expect(talk.data.conversation.id).toBe(first.data.conversation.id);
  expect(projects()).toHaveLength(1);

  const again = await send("ON: Garden app");
  expect(kept(again)).toEqual({ receiptId: expect.any(String), id: project!.id, title: "Garden app" });
  expect(kept(await send("NEW: Job applications"))).toMatchObject({ made: true });
  expect(projects()).toHaveLength(2);
  expect((await view(project!.id)).messages.map(({ message }: { message: string }) => message)).toEqual(["ON: Garden app", "NEW: Garden app"]);
  // The names of the projects are in the list of what left this computer.
  const parts = ctx.db.sqlite.prepare("SELECT parts FROM sent_requests").all().map(({ parts }) => String(parts)).join("\n");
  expect(parts).toContain('"names":["Garden app"]');
});

it("puts the Task of a message in the project with it, and has its result there when the Task has ended", async () => {
  const answer = await send("WORK: Garden app"), task = answer.data.taskProposal, made = kept(answer);
  expect(task).toBeTruthy();
  expect(ctx.db.getRecord(task.recordId)!.partOf).toEqual([made.id]);
  expect((await view(made.id)).runs).toEqual([{ runId: task.runId, recordId: task.recordId, workers: 1, state: "waiting", at: expect.any(String) }]);
  // The place changes nothing about the approval: it is still the exact one.
  const run = (await call("GET", "/api/task-runs/" + task.runId)).data;
  expect(run.start).toBe("not_started");
  expect((await call("POST", `/api/task-runs/${task.runId}/start`, { payloadDigests: [], acceptsSoftBudget: true })).status).not.toBe(200);
  const done = await call("POST", `/api/task-runs/${task.runId}/start`, { payloadDigests: run.payloads.map(({ digest }: { digest: string }) => digest), acceptsSoftBudget: true });
  expect(done.data.dispatch.workers[0].result).toBe("Worker result fixture");
  const after = await view(made.id);
  expect(after.runs[0]).toMatchObject({ runId: task.runId, state: "finished" });
  expect(after.lastActivityAt >= after.runs[0].at).toBe(true);
  // A second Task of the same project.
  const next = await send("ONWORK: Garden app");
  expect(kept(next).id).toBe(made.id);
  expect((await view(made.id)).parts.map(({ id }: { id: string }) => id).sort()).toEqual([task.recordId, next.data.taskProposal.recordId].sort());
});

it("never takes a project with a similar or the same name for the one that was meant", async () => {
  const one = kept(await send("NEW: Garden app")), two = kept(await send("NEW: Garden app launch"));
  expect(two.id).not.toBe(one.id);
  expect(kept(await send("ON: Garden app launch")).id).toBe(two.id);
  // Not in the list by exactly that: no project, and the answer is there all the same.
  for (const message of ["ON: Garden", "FORGED: made-up-id", "ODD: Another", "UNSURE: Garden app"]) {
    const answer = await send(message);
    expect(answer.data.reply).toBe("Fixture answer");
    expect(kept(answer)).toBeUndefined();
  }
  const same = kept(await send("NEW:  GARDEN app"));
  expect(same).toEqual({ receiptId: expect.any(String), title: "GARDEN app", same: true });
  expect(projects()).toHaveLength(2);
  // The user says which one it is.
  expect((await place(same, one.id)).data.project).toEqual({ receiptId: same.receiptId, id: one.id, title: "Garden app" });
  expect((await view(one.id)).messages).toHaveLength(2);
});

it("takes it back: the project that nobody touched goes to the trash, and one with other things in it stays", async () => {
  const answer = await send("WORK: Garden app"), made = kept(answer);
  const back = await place(made, null);
  expect(back.data).toEqual({ project: { receiptId: made.receiptId, title: "Garden app" }, removed: true });
  expect(projects()).toEqual([]);
  expect(new RecordTrash(ctx.db).list().items.map(({ record }) => record.title)).toEqual(expect.arrayContaining(["Garden app"]));
  // The Task is what the user asked for, so it stays, and can still be approved.
  expect(ctx.db.getRecord(answer.data.taskProposal.recordId)).not.toHaveProperty("partOf");
  expect((await call("GET", "/api/task-runs/" + answer.data.taskProposal.runId)).data.run.state).toBe("admitted");
  expect(await stored()).toEqual([{ receiptId: made.receiptId, title: "Garden app" }]);
  // Twice is once.
  expect((await place(made, null)).data).toMatchObject({ removed: false });

  const other = kept(await send("NEW: Job applications"));
  await send("ON: Job applications");
  expect((await place(other, null)).data.removed).toBe(false);
  expect(projects().map(({ title }) => title)).toEqual(["Job applications"]);
  const changed = kept(await send("NEW: Book"));
  ctx.db.updateRecord(changed.id, { body: "What the user wrote" }, "desktop_ui");
  expect((await place(changed, null)).data.removed).toBe(false);
  expect(ctx.db.getRecord(changed.id)!.body).toBe("What the user wrote");
});

it("moves a message and its Task to another project", async () => {
  const garden = kept(await send("NEW: Garden app")), answer = await send("WORK: Job applications"), task = answer.data.taskProposal.recordId;
  expect((await place(kept(answer), garden.id)).data).toEqual({ project: { receiptId: kept(answer).receiptId, id: garden.id, title: "Garden app" }, removed: true });
  expect(ctx.db.getRecord(task)!.partOf).toEqual([garden.id]);
  expect((await view(garden.id)).messages).toHaveLength(2);
  const note = ctx.db.createRecord({ type: "note", title: "Not a project", provenance: "user_direct" });
  expect((await place(kept(answer), note.id)).status).toBe(409);
  expect((await call("PUT", "/api/project-receipts/none", { projectId: garden.id })).status).toBe(404);
  expect((await call("PUT", `/api/project-receipts/${garden.receiptId}`, {})).status).toBe(400);
  expect((await call("PUT", `/api/project-receipts/${garden.receiptId}`, { projectId: null }, "another")).status).toBe(409);
  expect(ctx.db.getRecord(task)!.partOf).toEqual([garden.id]);
});

it("offers no project that is deleted, done or archived, and puts nothing in one that goes while the model decides", async () => {
  const made = kept(await send("WORK: Garden app")), task = ctx.db.listRecords({ type: "task" }).find(({ title }) => title === "Synthetic work")!;
  const pending = send("SLOW: Garden app");
  await vi.waitFor(() => expect(existsSync(join(dir, "waiting"))).toBe(true), { timeout: 5000 });
  expect((await call("DELETE", "/api/records/" + made.id)).status).toBe(200);
  writeFileSync(join(dir, "release"), "");
  const late = await pending;
  expect(late.data.reply).toBe("Fixture answer");
  expect(kept(late)).toBeUndefined();
  expect((await call("GET", "/api/projects/" + made.id)).status).toBe(404);
  await send("ON: Garden app");
  expect(decided().at(-1).projects).toEqual([]);
  expect(projects()).toEqual([]);
  // Taken out while the project is in the trash: it does not come back into it.
  expect((await place(made, null)).data).toMatchObject({ removed: false });
  new RecordTrash(ctx.db).restore(new RecordTrash(ctx.db).list().items.find(({ recordId }) => recordId === made.id)!.id, "desktop_ui");
  expect(ctx.db.getRecord(task.id)).not.toHaveProperty("partOf");
  for (const status of ["done", "archived"] as const) {
    ctx.db.updateRecord(made.id, { status }, "desktop_ui");
    expect(kept(await send("ON: Garden app"))).toBeUndefined();
    expect(decided().at(-1).projects).toEqual([]);
  }
});

it("makes none and tells nobody the names while Solum is private, incognito, or told not to propose", async () => {
  ctx.db.createRecord({ type: "project", title: "Garden app", provenance: "user_direct" });
  const before = asked().length;
  // The message itself stays here.
  expect(kept(await send("NEW: Secret", true, "solum-local"))).toBeUndefined();
  updateSettings(ctx.db, { privacy: { homeLocalOnly: true } });
  expect(kept(await send("NEW: Secret", true, "solum-local"))).toBeUndefined();
  expect(asked()).toHaveLength(before);
  updateSettings(ctx.db, { privacy: { homeLocalOnly: false }, models: { autoTaskProposals: false } });
  expect(kept(await send("NEW: Secret"))).toBeUndefined();
  updateSettings(ctx.db, { models: { autoTaskProposals: true } });
  expect((await call("PUT", "/api/incognito", {})).status).toBe(200);
  expect((await call("POST", "/api/home/ask", { message: "NEW: Secret", modelId: "claude", attachmentIds: [], expectedRevision: 9 })).status).toBe(409);
  expect(kept(await call("POST", "/api/chat", { message: "NEW: Secret", modelId: "claude" }))).toBeUndefined();
  expect(JSON.stringify(asked().slice(before))).not.toContain("Garden app");
  expect(projects().map(({ title }) => title)).toEqual(["Garden app"]);
});

it("does not use a yes from before when the setting goes off and on while the model decides", async () => {
  const pending = send("SLOW: Garden app");
  await vi.waitFor(() => expect(existsSync(join(dir, "waiting"))).toBe(true), { timeout: 5000 });
  updateSettings(ctx.db, { models: { autoTaskProposals: false } });
  writeFileSync(join(dir, "release"), "");
  expect(kept(await pending)).toBeUndefined();
  expect(projects()).toEqual([]);
});

it("writes nothing of a message when Solum goes incognito while the model decides", async () => {
  const pending = send("SLOW: Garden app");
  await vi.waitFor(() => expect(existsSync(join(dir, "waiting"))).toBe(true), { timeout: 5000 });
  expect((await call("PUT", "/api/incognito", {})).status).toBe(200);
  writeFileSync(join(dir, "release"), "");
  expect((await pending).status).not.toBe(200);
  expect(projects()).toEqual([]);
});

it("knows the project, its messages and its Task after a restart, and shows nothing as running", async () => {
  const answer = await send("WORK: Garden app"), made = kept(answer), before = await view(made.id);
  await stop();
  await start();
  expect(await view(made.id)).toEqual(before);
  expect(kept(await send("ON: Garden app")).id).toBe(made.id);
  expect((await place(made, null)).data).toMatchObject({ removed: false });
  // A run whose program is gone.
  ctx.db.sqlite.prepare("INSERT INTO task_api_starts(run_id,workspace,state,reserved_cost,started_at) VALUES(?,?,'running',1,?)").run(answer.data.taskProposal.runId, ctx.workspaceKey, new Date().toISOString());
  expect(ctx.taskLifecycle!.stateOf(answer.data.taskProposal.recordId)!.state).toBe("interrupted");
});

it("shows what the answers of a project were given, once each", async () => {
  const made = kept(await send("NEW: Garden app"));
  const at = new Date().toISOString(), record = { recordId: "r1", type: "note", title: "Seeds", at, updatedAt: at, cited: true };
  await send("ON: Garden app");
  ctx.db.sqlite.prepare("UPDATE conversation_turns SET record_context = ?, web = ?").run(JSON.stringify({ sources: [record] }), JSON.stringify({ searched: [], pages: [{ number: 1, cited: true, title: "Soil", url: "https://example.org/soil" }] }));
  expect((await view(made.id)).sources).toEqual({ records: [{ id: "r1", title: "Seeds", type: "note" }], memory: [], web: [{ url: "https://example.org/soil", title: "Soil" }] });
});

it("offers a short list with what the message names first, and says that there are more", async () => {
  for (let n = 0; n < 14; n++) ctx.db.createRecord({ type: "project", title: `Project ${String.fromCharCode(97 + n)}`, body: `Line one ${n}\nprivate second line`, provenance: "user_direct" });
  await send("UNSURE: project A");
  const { projects: offered, more } = decided().at(-1);
  expect(offered).toHaveLength(12);
  expect(more).toBe(true);
  expect(offered[0]).toMatchObject({ title: "Project a", goal: "Line one 0" });
  expect(JSON.stringify(offered)).not.toContain("private second line");
});

it("reads only the exact forms of a decision", () => {
  const list = { projects: [{ id: "p1", title: "One", goal: "" }], more: false }, read = (project: unknown, tool = "keep_project") => projectIn({ tool, project }, list).project;
  expect(read({ id: "p1" })).toEqual({ id: "p1" });
  expect(read({ title: " A\n b ", goal: "g" })).toEqual({ title: "A b", goal: "g" });
  for (const wrong of [{ id: "p2" }, { id: "p1", title: "One" }, { title: "", goal: "g" }, { title: "x".repeat(121), goal: "" }, { title: "a", goal: "b", permission: true }, "p1", null, ["p1"]]) expect(read(wrong)).toBeUndefined();
  expect(read({ id: "p1" }, "search_records")).toBeUndefined();
  expect(projectIn({ tool: "plan_task", title: "t", project: { id: "gone" } }, list)).toEqual({ rest: { tool: "plan_task", title: "t" } });
});
