import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { AnswerEvalCases, installHomeConversationSchema, updateSettings, withModelUse, type ModelDownload } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { ModelDownloads } from "./modelDownloads.js";
import { runnable } from "../../../scripts/testing/stand-in.mjs";

const GB = 1e9;
let home: string, ctx: SolumContext, server: http.Server;
/** A made-up Ollama. It keeps what has come of a model, like the real one, and sends a piece for each call of `more`. */
let ollama: http.Server, models: any[], pulls: { model: string; host?: string; res: http.ServerResponse; open: boolean }[], done: Record<string, number>, size: Record<string, number>, deletes: string[], loaded: unknown[], part: string, asked: http.ServerResponse[];

const row = (value: unknown) => JSON.stringify(value) + "\n";
const tell = (index: number) => { const { model, res } = pulls[index]!; res.write(row({ status: "pulling a", digest: `${part}:${model}`, total: size[model], completed: done[model] })); };
const more = (index: number, bytes: number) => { done[pulls[index]!.model]! += bytes; tell(index); };
const finish = (index: number) => {
  const { model, res } = pulls[index]!;
  models.push({ name: model, size: size[model], digest: `d-${model}` });
  res.end(row({ status: "verifying sha256 digest" }) + row({ status: "success" }));
};

beforeEach(async () => {
  home = await realpath(await mkdtemp(path.join(os.tmpdir(), "solum-downloads-")));
  [models, pulls, done, size, deletes, loaded, part, asked] = [[], [], {}, {}, [], [], "sha256", []];
  ollama = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = text && JSON.parse(text);
    if (req.url === "/api/tags") return res.end(models ? JSON.stringify({ models }) : "{");
    if (req.url === "/api/version") return res.end('{"version":"0.12.0"}');
    if (req.url === "/api/ps") return res.end(JSON.stringify({ models: loaded }));
    if (req.url === "/api/delete") { deletes.push(body.model); models = models.filter(({ name }) => name !== body.model); return res.end(); }
    if (req.url === "/api/chat") { asked.push(res); return; }
    if (req.url !== "/api/pull") return res.writeHead(404).end();
    const pull = { model: body.model, res, open: true };
    res.on("close", () => { pull.open = false; });
    size[body.model] ??= 4 * GB;
    done[body.model] ??= 0;
    res.write(row({ status: "pulling manifest" }));
    pulls.push(pull);
    tell(pulls.length - 1);
  });
  await new Promise<void>((resolve) => ollama.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(ollama.address() as AddressInfo).port}`);
  vi.stubEnv("OLLAMA_MODELS", "");
  vi.stubEnv("HOME", home); vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("PATH", home);
  await mkdir(path.join(home, ".ollama/models"), { recursive: true });
  ctx = await createSolumContext({ workspaceDir: path.join(home, "workspace"), port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  await ctx.modelDownloads.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ollama.closeAllConnections();
  ollama.close();
  ctx.db.close();
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1","X-Solum-Workspace":ctx.workspaceKey }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}/api/local-models${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }) });
  return { status: response.status, data: await response.json() as any };
}
const list = async (): Promise<ModelDownload[]> => (await call("GET", "/downloads")).data.downloads;
const until = (check: (job: ModelDownload) => boolean) => vi.waitFor(async () => { const [job] = await list(); if (!job || !check(job)) throw new Error(JSON.stringify(job)); return job; }, { timeout: 3000, interval: 10 });
const preview=async()=>{const {data}=await call("GET","");return {endpoint:data.local.endpoint,generation:data.local.generation,allowInitialPull:true}};
const getCall=async(model:string,host?:string,offer?:Awaited<ReturnType<typeof preview>>)=>call("POST","/downloads",{model,host,...(offer??await preview())});
const get=async(model:string,host?:string)=>(await getCall(model,host)).data.download as ModelDownload;
const revision=(id:string)=>ctx.modelDownloads.list().find(job=>job.id===id)?.revision;
const goOn = (id: string, bytes?: number | null) => call("POST", `/downloads/${id}/go-on`, { bytes,revision:revision(id) });
const stop=(id:string)=>call("POST",`/downloads/${id}/stop`,{revision:revision(id)});
const forget=(id:string)=>call("DELETE",`/downloads/${id}`,{revision:revision(id)});

describe("downloads of models", () => {
  it("asks with the size before the rest is loaded, goes on after a yes to that size, and says when it is there", async () => {
    const { id } = await get("chat");
    const asks = await until(({ state }) => state === "asks");
    expect(asks).toMatchObject({ model: "chat:latest", host: "registry.ollama.ai", totalBytes: 4 * GB, doneBytes: 0, freeBytes: expect.any(Number) });
    await vi.waitFor(() => expect(pulls[0]!.open).toBe(false));
    expect((await goOn(id, 3 * GB)).status).toBe(409);
    expect((await goOn(id)).status).toBe(409);
    expect(pulls).toHaveLength(1);

    expect((await goOn(id, 4 * GB)).status).toBe(200);
    await vi.waitFor(() => expect(pulls).toHaveLength(2));
    more(1, GB);
    expect(await until(({ doneBytes }) => doneBytes === GB)).toMatchObject({ state: "running", step: "downloading" });
    finish(1);
    expect((await until(({ state }) => state === "done")).endedAt).toBeTruthy();
    const targets = ctx.db.listAudit({ limit: 10 }).map(({ target }) => target);
    expect(targets).toContain("let Ollama get the model chat:latest from registry.ollama.ai");
    expect(targets).toContain("let Ollama go on with the model chat:latest from registry.ollama.ai, 4000000000 bytes");
    expect((await forget(id)).data).toEqual({ downloads: [] });
  });

  it("asks again when it turns out to be larger than the yes, and not for the small files at the end", async () => {
    const { id } = await get("chat");
    await until(({ state }) => state === "asks");
    await goOn(id, 4 * GB);
    await vi.waitFor(() => expect(pulls).toHaveLength(2));
    pulls[1]!.res.write(row({ status: "pulling b", digest: "sha256:b", total: 9000 }));
    await until(({ totalBytes }) => totalBytes === 4 * GB + 9000);
    pulls[1]!.res.write(row({ status: "pulling c", digest: "sha256:c", total: GB }));
    expect(await until(({ state }) => state === "asks")).toMatchObject({ totalBytes: 5 * GB + 9000, agreed: 4 * GB });
  });

  it("stops, and goes on later without another question and from what is there", async () => {
    const { id } = await get("chat");
    await until(({ state }) => state === "asks");
    await goOn(id, 4 * GB);
    await vi.waitFor(() => expect(pulls).toHaveLength(2));
    more(1, GB);
    await until(({ doneBytes }) => doneBytes === GB);
    expect((await stop(id)).data.download).toMatchObject({ state: "stopped", doneBytes: GB });
    await vi.waitFor(() => expect(pulls[1]!.open).toBe(false));
    expect((await goOn(id)).status).toBe(200);
    expect(await until(({ state, step }) => state === "running" && step === "downloading")).toMatchObject({ doneBytes: GB });
  });

  it("gets a model once, whatever it is called and however many ask at the same moment, and a few at a time", async () => {
    const offered=await preview();
    const both = await Promise.all(["chat", "Chat:latest", "library/chat"].map(model=>getCall(model,undefined,offered)));
    expect(both.map(({ status }) => status).sort()).toEqual([200, 409, 409]);
    const { id } = await until(({ state }) => state === "asks");
    expect((await Promise.all([goOn(id, 4 * GB), goOn(id, 4 * GB)])).map(({ status }) => status).sort()).toEqual([200, 409]);
    await vi.waitFor(() => expect(pulls).toHaveLength(2));
    // Each initial pull may already pause for size while the next inventory
    // is refreshed. Hold three explicitly approved running jobs to test capacity.
    for(const model of ["b","c"]){
      const next=await get(model);await until(job=>job.id===next.id&&job.state==="asks");
      expect((await goOn(next.id,4*GB)).status).toBe(200);
      await until(job=>job.id===next.id&&job.state==="running");
    }
    const { status, data } = await getCall("d");
    expect([status, data.text.params]).toEqual([409, { count: 3 }]);
  });

  it("goes to another server only when that very server was allowed, and nowhere without the header", async () => {
    expect((await call("POST", "/downloads", { model: "chat" }, {})).status).toBe(403);
    expect((await call("POST", "/remove", { model: "chat" }, {})).status).toBe(403);
    for (const host of [undefined, "ollama.com"]) {
      const { status, data } = await getCall("hf.co/a/b",host);
      expect([status, data.text.params]).toEqual([400, { host: "hf.co" }]);
    }
    for (const model of ["127.0.0.1/a/b", "https://ollama.com/library/chat", "a b", ""]) expect((await getCall(model)).status).toBe(400);
    expect(pulls).toHaveLength(0);
    expect((await get("hf.co/a/b", "hf.co")).host).toBe("hf.co");
    await vi.waitFor(() => expect(pulls[0]!.model).toBe("hf.co/a/b:latest"));
  });

  it("does not begin when the rest is larger than what is free, and says when the size is not known", async () => {
    let free: number | null = 3 * GB;
    const downloads = new ModelDownloads(ctx.db, async () => free);
    const last = () => downloads.list()[0]!;
    await downloads.start({ name: "chat:latest", host: "registry.ollama.ai", otherHost: false, cloud: false });
    await vi.waitFor(() => expect(last().state).toBe("asks"));
    expect(last().freeBytes).toBe(3 * GB);
    await expect(downloads.goOn(last().id, 4 * GB)).rejects.toThrow("not enough free space");
    expect([last().state, pulls.length]).toEqual(["asks", 1]);
    done["chat:latest"] = 2 * GB;
    // Not known any more, such as when the folder was moved. Then Solum leaves it to Ollama.
    free = null;
    await downloads.goOn(last().id, 4 * GB);
    await vi.waitFor(() => expect(last().doneBytes).toBe(2 * GB));
    await downloads.close();
    expect(last()).toMatchObject({ state: "interrupted", freeBytes: null });

    size["odd:latest"] = -1;
    const others = new ModelDownloads(ctx.db, async () => free);
    const { id } = await others.start({ name: "odd:latest", host: "registry.ollama.ai", otherHost: false, cloud: false });
    await vi.waitFor(() => expect(others.list()[0]).toMatchObject({ state: "asks", totalBytes: null }));
    await others.goOn(id, null);
    await vi.waitFor(() => expect(others.list()[0]).toMatchObject({ state: "running", step: "downloading" }));
    await others.close();
  });

  it("says after a restart what was going on, and begins nothing by itself", async () => {
    const { id } = await get("chat");
    await until(({ state }) => state === "asks");
    await goOn(id, 4 * GB);
    await vi.waitFor(() => expect(pulls).toHaveLength(2));
    more(1, GB);
    await until(({ doneBytes }) => doneBytes === GB);
    // A crash: the last thing in the database is "running".
    const next = new ModelDownloads(ctx.db);
    next.recall();
    expect(next.list()[0]).toMatchObject({ id, state: "interrupted", agreed: 4 * GB });
    expect(pulls).toHaveLength(2);
  });

  it("says why it has failed, and does not call it done when the model is not there", async () => {
    await get("chat");
    const { id } = await until(({ state }) => state === "asks");
    await goOn(id, 4 * GB);
    await vi.waitFor(() => expect(pulls).toHaveLength(2));
    pulls[1]!.res.end(row({ error: "dial tcp: lookup registry.ollama.ai: no such host" }));
    expect(await until(({ state }) => state === "failed")).toMatchObject({ errorText: { params: { host: "registry.ollama.ai" } } });
    await goOn(id);
    await vi.waitFor(() => expect(pulls).toHaveLength(3));
    pulls[2]!.res.end(row({ status: "success" }));
    expect((await until(({ state }) => state === "failed")).error).toContain("not in its list");
  });
});

/** A second program that answers on this computer. Nothing should ever ask it here. */
async function another() {
  const asked: string[] = [];
  const other = http.createServer((req, res) => { asked.push(req.url!); res.end("{}"); });
  await new Promise<void>((resolve) => other.listen(0, "127.0.0.1", resolve));
  return { asked, host: `127.0.0.1:${(other.address() as AddressInfo).port}`, close: () => { other.closeAllConnections(); other.close(); } };
}

it("requires an explicit initial pull, exact current scope and job revision; running jobs survive history eviction",async()=>{
  const offered=await preview();
  const body={model:"chat",...offered};
  for(const request of [
    call("POST","/downloads",body,{"X-Solum-Request":"1"}),
    call("POST","/downloads",{...body,generation:"wrong"}),
    call("POST","/downloads",{...body,allowInitialPull:false}),
  ])expect((await request).status).toBeGreaterThanOrEqual(400);
  expect(pulls).toHaveLength(0);
  const here=process.env.OLLAMA_HOST!,other=await another();
  try{
    vi.stubEnv("OLLAMA_HOST",other.host);
    expect((await call("POST","/downloads",body)).status).toBe(409);
    expect(other.asked).toEqual([]);
  }finally{vi.stubEnv("OLLAMA_HOST",here);other.close()}
  const {id}=await get("chat");await until(job=>job.state==="asks");
  const seen=revision(id);
  await stop(id);
  expect((await call("POST",`/downloads/${id}/go-on`,{bytes:4*GB,revision:seen})).status).toBe(409);
  await goOn(id);await vi.waitFor(()=>expect(pulls).toHaveLength(2));
  // Stopped before consent: this re-pull asks again.
  await until(job=>job.state==="asks");await goOn(id,4*GB);await vi.waitFor(()=>expect(pulls).toHaveLength(3));
  for(let counter=0;counter<20;counter++){await get("other"+counter);await until(job=>job.state==="asks");}
  expect(ctx.modelDownloads.isGetting("chat:latest")).toBe(true);
  expect(ctx.modelDownloads.list().some(job=>job.id===id)).toBe(true);
  expect((await getCall("chat")).status).toBe(409);
  expect(pulls.filter(p=>p.model==="chat:latest")).toHaveLength(3);
},15000);

describe("a yes to a download", () => {
  const paused = async () => {
    const { id } = await get("chat");
    await until(({ state }) => state === "asks");
    await goOn(id, 4 * GB);
    await vi.waitFor(() => expect(pulls).toHaveLength(2));
    more(1, GB);
    await until(({ doneBytes }) => doneBytes === GB);
    await stop(id);
    return id;
  };

  it("holds only at the Ollama where it was given, also when another one answers on this computer, and nowhere else", async () => {
    const id = await paused(), here = process.env.OLLAMA_HOST!, other = await another();
    try {
      for (const [host, said] of [[other.host, "began at another Ollama"], ["192.0.2.4", "another computer"], ["http://user:word@" + here, "another computer"]]) {
        vi.stubEnv("OLLAMA_HOST", host);
        // As after a restart, when the list comes from the database.
        const next = new ModelDownloads(ctx.db);
        next.recall();
        await expect(next.goOn(id, undefined)).rejects.toThrow(said);
        expect((await goOn(id)).data.error).toContain(said);
      }
      expect([other.asked, pulls.length]).toEqual([[], 2]);
      vi.stubEnv("OLLAMA_HOST", here);
      expect((await goOn(id)).status).toBe(200);
      await vi.waitFor(() => expect(pulls).toHaveLength(3));
      // The address changes while it runs. The rest and the look at the list stay where it began.
      vi.stubEnv("OLLAMA_HOST", other.host);
      finish(2);
      await until(({ state }) => state === "done");
      expect(other.asked).toEqual([]);
    } finally {
      other.close();
    }
  });

  it("does not hold for another version under the same name", async () => {
    const id = await paused();
    part = "sha256:new";
    await goOn(id);
    expect(await until(({ state }) => state === "asks")).toMatchObject({ agreed: null, totalBytes: 4 * GB, firstPart: "sha256:new:chat:latest" });
  });

  it("is not called done when Ollama does not say afterwards what it has", async () => {
    const id = await paused();
    await goOn(id);
    await vi.waitFor(() => expect(pulls).toHaveLength(3));
    models = undefined as never;
    pulls[2]!.res.end(row({ status: "success" }));
    expect(await until(({ state }) => state !== "running")).toMatchObject({ state: "unclear" });
    models = [];
    await goOn(id);
    await vi.waitFor(() => expect(pulls).toHaveLength(4));
    finish(3);
    await until(({ state }) => state === "done");
  });
});

describe("removing a model", () => {
  const chat = { name: "chat:latest", size: 4 * GB, digest: "d" };
  const yes = { model: "chat:latest", sizeBytes: 4 * GB, digest: "d" };
  const allowSyntheticGuard=()=>{ctx.modelDeletionGuard={withExclusiveDelete:async(_model,perform)=>perform(()=>{})}};
  const remove=async(more:Record<string,unknown>={},offer?:Awaited<ReturnType<typeof preview>>)=>call("POST","/remove",{...yes,...(offer??await preview()),...more});


  it("removes it after the yes, and writes that down", async () => {
    models = [chat];
    expect((await call("GET", "")).data.local.deletionAvailable).toBe(true);
    const first = await remove();
    expect([first.status, first.data.local.models, deletes]).toEqual([200, [], ["chat:latest"]]);
    models = [chat]; deletes.length = 0;
    ctx.modelDeletionGuard={withExclusiveDelete:async()=>{throw Error("active canonical fixture")}};
    expect((await remove()).status).not.toBe(200);expect(deletes).toEqual([]);
    allowSyntheticGuard();
    const { status, data } = await remove();
    expect([status, data.local.models, deletes]).toEqual([200, [], ["chat:latest"]]);
    expect(ctx.db.listAudit({ limit: 1 })[0]).toMatchObject({ target: "the model chat:latest in Ollama, 4000000000 bytes" });
  });

  it("refuses one that the settings use, one that is being downloaded, and one that is not what was seen", async () => {
    models = [chat];
    allowSyntheticGuard();
    expect((await remove({digest:"e"})).status).toBe(409);
    expect((await remove({digest:null,sizeBytes:null})).status).toBe(409);
    expect((await remove({endpoint:"http://127.0.0.1:1"})).status).toBe(409);
    const offered=await preview();loaded=[chat];
    expect((await remove({},offered)).data.error).toContain("is loaded now");
    loaded = [];
    updateSettings(ctx.db, { memory: { embeddingModel: "chat" } });
    const embeddingBlocked = await remove();
    expect(embeddingBlocked.data.error).toContain("use this model");
    expect(embeddingBlocked.data.references).toMatchObject({ total: 1, complete: true, counts: { settings: 1 } });
    expect(embeddingBlocked.data.references.locations).toEqual([{ kind: "settings", location: "memory.embeddingModel", count: 1 }]);
    updateSettings(ctx.db, { memory: { embeddingModel: "" }, models: { defaultProvider: "ollama/chat:latest" } });
    expect((await remove()).status).toBe(409);
    updateSettings(ctx.db, { models: { defaultProvider: "solum-local" } });
    const job=await get("chat");await until(current=>current.id===job.id&&current.state==="asks");
    expect((await goOn(job.id,4*GB)).status).toBe(200);
    await until(current=>current.id===job.id&&current.state==="running");
    expect((await remove()).data.error).toContain("being downloaded");
    expect(deletes).toEqual([]);
  });

  it("shows what is there", async () => {
    models = [chat];
    expect((await call("GET", "", undefined, {})).data).toMatchObject({ local: { state: "ready", models: [{ name: "chat:latest" }], freeBytes: expect.any(Number) }, downloads: [] });
  });
});

describe("model deletion references", () => {
  const chat = { name: "chat:latest", size: 4 * GB, digest: "d" };
  const yes = { model: "chat:latest", sizeBytes: 4 * GB, digest: "d" };
  const remove = async (more: Record<string, unknown> = {}) => call("POST", "/remove", { ...yes, ...(await preview()), ...more });
  const referencesFor = async (id: string) => {
    const response = await fetch(`http://127.0.0.1:${ctx.port}/api/models/local/${encodeURIComponent(id)}/references`, {
      headers: { "X-Solum-Workspace": ctx.workspaceKey },
    });
    return { status: response.status, data: await response.json() as any };
  };

  it("answers safe counts for a model nothing uses, and refuses an invalid name", async () => {
    models = [chat];
    const refs = await referencesFor("chat:latest");
    expect([refs.status, refs.data.references]).toEqual([200, {
      model: "chat:latest", total: 0, complete: true, unread: [], locations: [],
      counts: { settings: 0, home_conversation: 0, conversations: 0, waiting_messages: 0, scheduled_jobs: 0, tasks: 0, answer_cases: 0, earlier_conversations: 0 },
    }]);
    expect((await referencesFor("https://ollama.com/library/chat")).status).toBe(400);
  });

  it("refuses a model selected in the shared Home draft or active turn, without returning its text", async () => {
    models = [chat];
    installHomeConversationSchema(ctx.db);
    ctx.db.sqlite.prepare("UPDATE home_conversation SET draft='PRIVATE DRAFT TEXT', draft_model=?, active_id='turn-1', active_phase='waiting', active_message='PRIVATE ACTIVE TEXT', active_model=? WHERE singleton=1")
      .run("ollama/chat:latest", "ollama/chat:latest");
    const refs = await referencesFor("chat:latest");
    expect(refs.data.references).toMatchObject({ total: 2, complete: true, counts: { home_conversation: 2 } });
    const blocked = await remove();
    expect(blocked.status).toBe(409);
    expect(blocked.data.error).toContain("use this model");
    expect(blocked.data.references.locations).toEqual([
      { kind: "home_conversation", location: "active_turn", count: 1 },
      { kind: "home_conversation", location: "draft", count: 1 },
    ]);
    expect(JSON.stringify(blocked.data)).not.toMatch(/PRIVATE (DRAFT|ACTIVE)/);
    expect(deletes).toEqual([]);
  });

  it("serializes a delete against model sends in the running daemon", async () => {
    const gate = ctx.modelDeletionGuard!;
    let release!: () => void;
    const deleting = gate.withExclusiveDelete("chat:latest", () => new Promise<void>((resolve) => { release = resolve; }));
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await expect(withModelUse(ctx.db, "ollama/chat:latest", async () => "sent")).rejects.toThrow("deleting this model");
    release();
    await deleting;

    let finish!: () => void;
    const inFlight = withModelUse(ctx.db, "ollama/chat:latest", () => new Promise<string>((resolve) => { finish = () => resolve("done"); }));
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    await expect(gate.withExclusiveDelete("chat:latest", async () => {})).rejects.toMatchObject({
      status: 409, references: { total: 1, complete: true, counts: { conversations: 1 } },
    });
    finish();
    expect(await inFlight).toBe("done");
  });

  it("deletes nothing while a model writes the summary of a meeting, and begins no summary while one is deleted", async () => {
    runnable(path.join(home, "ollama"), "");
    models = [chat];
    const meeting = ctx.db.createRecord({ type: "event", title: "PRIVATE MEETING", body: "## Transcript\n\n- [00:00:01] Solum: Ship on Friday.", provenance: "user_direct", properties: { meeting: true } });
    const summarize = async () => {
      const response = await fetch(`http://127.0.0.1:${ctx.port}/api/records/${meeting.id}/summary`, { method: "POST", headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, body: JSON.stringify({ seen: { title: meeting.title, body: meeting.body }, modelId: "ollama/chat:latest", onDevice: true }) });
      return { status: response.status, data: await response.json() as any };
    };
    const running = summarize();
    await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 5000 });
    const blocked = await remove();
    expect([blocked.status, blocked.data.references.locations]).toEqual([409, [{ kind: "conversations", location: "active_request", count: 1 }]]);
    expect(JSON.stringify(blocked.data)).not.toContain("PRIVATE");
    asked[0]!.end(JSON.stringify({ message: { content: '{"decisions":["Ship on Friday"],"todos":[],"points":[]}' } }));
    expect((await running).data.summary).toMatchObject({ decisions: ["Ship on Friday"], modelsUsed: ["ollama/chat:latest"] });

    let release!: () => void;
    const deleting = ctx.modelDeletionGuard!.withExclusiveDelete("chat:latest", () => new Promise<void>((resolve) => { release = resolve; }));
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const late = await summarize();
    expect(late.status).toBe(502);
    expect(late.data.error).toContain("deleting this model");
    expect(asked).toHaveLength(1);
    release();
    await deleting;
    expect(deletes).toEqual([]);
  });

  it("refuses a model that a saved case of Answer Eval asks, and says which kind of thing it is", async () => {
    models = [chat];
    void new AnswerEvalCases(ctx.db);
    ctx.db.sqlite.prepare("INSERT INTO answer_eval_cases (id, created_at, updated_at, question, cited, model, expectation, source, run_with, on_device) VALUES ('c', '', '', 'PRIVATE', '{}', 'claude', '{}', '{}', 'ollama/chat', 1)").run();
    const blocked = await remove();
    expect([blocked.status, blocked.data.references.counts.answer_cases]).toEqual([409, 1]);
    expect(blocked.data.error).toContain("1 saved case");
    expect(deletes).toEqual([]);
  });

  it("refuses a model named in an admitted Task plan and keeps its request text out of the answer", async () => {
    models = [chat];
    ctx.db.sqlite.exec("CREATE TABLE task_admissions(id TEXT PRIMARY KEY, state TEXT NOT NULL, plan TEXT NOT NULL)");
    ctx.db.sqlite.prepare("INSERT INTO task_admissions VALUES(?,?,?)").run("t1", "admitted", JSON.stringify({
      main: {
        destination: { model: "ollama/chat:latest", place: { at: "here" } }, fallback: [],
        inputs: [{ kind: "direct_request", id: "private-input", digest: "a".repeat(64) }], budget: { maxTokens: 1, maxCostMicros: 1 },
      },
      workers: [{
        id: "w1", role: "PRIVATE ROLE", instruction: "PRIVATE INSTRUCTION", dependsOn: [], deadlineMs: 1000,
        destination: { model: "claude", place: { at: "provider", name: "Claude" } }, fallback: [],
        inputs: [], budget: { maxTokens: 1, maxCostMicros: 1 },
      }],
      maxConcurrent: 1, budget: { maxTokens: 2, maxCostMicros: 2 }, localOnly: false,
    }));
    const blocked = await remove();
    expect(blocked.status).toBe(409);
    expect(blocked.data.references).toMatchObject({ total: 1, complete: true, counts: { tasks: 1 } });
    expect(blocked.data.references.locations).toEqual([{ kind: "tasks", location: "main", count: 1 }]);
    expect(JSON.stringify(blocked.data)).not.toMatch(/PRIVATE (ROLE|INSTRUCTION|input)/);
    expect(deletes).toEqual([]);
  });
});
