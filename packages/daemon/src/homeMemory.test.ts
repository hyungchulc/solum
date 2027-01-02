import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http, { type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSettings, updateSettings } from "@solum/core";
import { runnable } from "../../../scripts/testing/stand-in.mjs";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { MEMORY_WAIT } from "./homeSources.js";

/** What Home gets from the memory, over HTTP, with a stand-in for the model that says what it is told to and keeps what it was sent. */
let dir: string, ctx: SolumContext, server: Server, ollama: Server, embedded: string[], waited: number;
type Sent = { system: string; prompt: string };
/** A line for each. They are only added, because Windows puts no other file in the place of one that is being read at the moment. */
const sent = (): Sent[] => existsSync(join(dir, "log")) ? readFileSync(join(dir, "log"), "utf8").split("\n").slice(0, -1).map((line) => JSON.parse(line) as Sent) : [];
const answer = (text: string, wait?: true) => ({ answer: text, ...(wait && { wait }) });
/** Says these one after another. One with `wait` comes only after `go()`. */
function script(...replies: Record<string, unknown>[]) {
  writeFileSync(join(dir, "claude"), `#!${process.execPath}
const fs=require("node:fs"),log=${JSON.stringify(join(dir, "log"))},replies=${JSON.stringify(replies)};
const n=fs.existsSync(log)?fs.readFileSync(log,"utf8").split("\\n").length-1:0;
fs.appendFileSync(log,JSON.stringify({prompt:fs.readFileSync(0,"utf8"),system:fs.readFileSync("instructions.txt","utf8")})+"\\n");
const {wait,...reply}=replies[n]??{answer:"UNEXPECTED"};
const say=()=>console.log(JSON.stringify({type:"result",is_error:false,result:reply.plain??JSON.stringify(reply)}));
if(!wait)say();else{const look=()=>fs.existsSync(${JSON.stringify(join(dir, "go"))}+n)?say():setTimeout(look,10);look()}
`);
  runnable(join(dir, "claude"));
}
const go = () => writeFileSync(join(dir, `go${waited - 1}`), "");
const sentUntil = async (count: number) => { await vi.waitFor(() => { expect(sent()).toHaveLength(count); }, { timeout: 8000 }); waited = count; };
async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}${route}`, {
    method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", "X-Solum-Workspace": ctx.workspaceKey }, ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: await response.json() };
}
async function ask(message: string, more: object = {}) {
  const { data } = await call("GET", "/api/home/conversation");
  const draft = await call("PATCH", "/api/home/draft", { value: message, modelId: "claude", onDevice: false, attachmentIds: [], ...more, expectedRevision: data.draft.revision });
  return call("POST", "/api/home/ask", { message, modelId: "claude", onDevice: false, attachmentIds: [], expectedRevision: draft.data.draft?.revision ?? expect.fail(JSON.stringify(draft)), ...more });
}
const page = (path: string, text: string) => { const at = join(ctx.memoryHub.rootDir, path); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); };
/** As the user saves it in the app. */
const save = async (path: string, content: string, mode: "append" | "replace" = "append") => {
  const layer = path.startsWith("04-stm") ? "stm" as const : "ltm" as const, { currentRevision } = await ctx.memoryHub.status();
  const { id, status } = await ctx.memoryHub.proposeWrite({ path, layer, content, mode, baseRevision: currentRevision, authorModel: "user", provenance: "user_direct", evidenceRefs: [] });
  if (status === "pending") await ctx.memoryHub.commitWrite(id, "user", "user_direct");
};
const looked = (data: { tools?: { looked?: object[] }[] }) => (data.tools ?? []).flatMap((step) => step.looked ?? []);
const plugin = async (code: string, id = "fixture") => {
  const at = join(dir, "plugin-" + id);
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "solum-memory.json"), JSON.stringify({ id, name: "Fixture", main: "index.mjs" }));
  writeFileSync(join(at, "index.mjs"), code);
  expect((await call("POST", "/api/memory/plugins", { dirPath: at })).status).toBe(200);
  expect((await call("POST", "/api/memory/switch", { kind: `custom:${id}` })).status).toBe(200);
  return at;
};
const PLUGIN = `import {appendFileSync} from "node:fs";const pages={"02-ltm/zebra.md":"# Zebra\\n\\nIt lives in the zoo of Busan.\\n"};
export default ({dataDir})=>({list:async()=>Object.keys(pages),read:async(path)=>pages[path]??null,write:async()=>{},remove:async()=>{},search:async(query)=>{appendFileSync(${"`${dataDir}/asked`"},query+"\\n");return Object.keys(pages).map(path=>({path,score:1,line:3}))}});`;
const asked = (id = "fixture") => { const at = join(ctx.workspaceDir, "memory-plugins", id, "data", "asked"); return existsSync(at) ? readFileSync(at, "utf8") : ""; };

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "solum-home-memory-"));
  embedded = []; waited = 0;
  // Texts about the boiler point one way, whatever their language, and all others another way.
  ollama = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "embed" }, { name: "small" }] }));
    if (req.url !== "/api/embed") return res.end(JSON.stringify({ message: { content: JSON.stringify(/results":\[\]/.test(body.replaceAll("\\", "")) ? { tool: "search_memory", query: "When was the boiler serviced?" } : { answer: "Local" }) } }));
    const { input } = JSON.parse(body) as { input: string[] };
    embedded.push(...input);
    res.end(JSON.stringify({ embeddings: input.map((text) => (/boiler|보일러/.test(text) ? [3, 1] : [0, 2])) }));
  });
  await new Promise<void>((resolve) => { ollama.listen(0, "127.0.0.1", resolve); });
  for (const [key, value] of [["HOME", dir], ["PATH", dir], ["OLLAMA_HOST", `127.0.0.1:${(ollama.address() as { port: number }).port}`], ["SOLUM_CREDENTIALS", "file"]] as const) vi.stubEnv(key, value);
  script();
  runnable(join(dir, "ollama"), `#!${process.execPath}\n`);
  ctx = await createSolumContext({ workspaceDir: join(dir, "workspace"), port: 0, finishRestore: true });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
});
afterEach(async () => {
  for (const each of [server, ollama]) { each.closeAllConnections(); await new Promise<void>((resolve) => { each.close(() => resolve()); }); }
  ctx.db.close();
  vi.restoreAllMocks(); vi.unstubAllEnvs();
  MEMORY_WAIT.ms = 30_000;
  rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

describe("a memory that changes while an answer is made (#719)", () => {
  it("keeps the answer when a page is saved that it has not used", async () => {
    page("02-ltm/rent.md", "# Rent\n\nRent is 900 a month.\n");
    script({ tool: "search_memory", query: "rent" }, answer("900 [M1].", true));
    const asking = ask("How much is my rent?");
    await sentUntil(2);
    await save("02-ltm/garden.md", "# Garden\n\nTomatoes.\n");
    go();
    const { status, data } = await asking;
    expect(status, data.error).toBe(200);
    expect(data.reply).toBe("900 [M1].");
    expect(sent()).toHaveLength(2);
  });

  it("reads a page once more that has changed, also when it changes again, and not in a loop", async () => {
    page("02-ltm/rent.md", "# Rent\n\nRent is 900 a month.\n");
    script({ tool: "search_memory", query: "rent" }, { tool: "read_memory", source: "M1", wait: true }, answer("950", true), answer("960 [M1].", true));
    const asking = ask("How much is my rent?");
    await sentUntil(2);
    go();
    await sentUntil(3);
    await save("02-ltm/rent.md", "Rent is 960 a month.\n");
    go();
    await sentUntil(4);
    expect(sent()[3]!.prompt).toContain("Rent is 960 a month.");
    // What was read on is read anew as well.
    expect(sent()[3]!.prompt.match(/Rent is 960/g)).toHaveLength(2);
    await save("02-ltm/rent.md", "Rent is 970 a month.\n");
    go();
    const { status, data } = await asking;
    expect(status, data.error).toBe(200);
    expect(data.reply).toBe("960 [M1].");
    expect(sent()).toHaveLength(4);
    expect(data.memoryContext.sources).toEqual([expect.objectContaining({ path: "02-ltm/rent.md", line: 4 })]);
  });

  it("leaves out a page that was taken away meanwhile", async () => {
    page("02-ltm/rent.md", "# Rent\n\nRent is GONE-900 a month.\n"); page("02-ltm/deposit.md", "# Deposit\n\nThe deposit for the rent is 2000.\n");
    script({ tool: "search_memory", query: "rent" }, answer("GONE", true), answer("I only know of the deposit [M1] [M2]."));
    const asking = ask("How much is my rent?");
    await sentUntil(2);
    rmSync(join(ctx.memoryHub.rootDir, "02-ltm/rent.md"));
    go();
    const { data } = await asking;
    expect(sent()[2]!.prompt).not.toContain("GONE-900");
    expect(data.reply).toBe("I only know of the deposit [M1] [?].");
    expect(data.memoryContext.sources).toEqual([expect.objectContaining({ path: "02-ltm/deposit.md" })]);
  });

  it("answers questions while 1,000 captures are imported", async () => {
    page("02-ltm/rent.md", "# Rent\n\nRent is 900 a month.\n");
    const { active } = ctx.memoryHub;
    let done = 0, revisions = new Set<string>();
    const importing = (async () => {
      for (; done < 1000; done++) await active.upsertImportedCapture!({ path: `05-daily/reprise/reprise-${String(done).padStart(32, "0")}.md`, layer: "daily", title: "x", content: `# Capture ${done}\n\nSomething on the screen.\n`, updatedAt: new Date().toISOString() });
    })();
    script({ tool: "search_memory", query: "rent" }, { tool: "read_memory", source: "M1" }, answer("900 [M1]."), { tool: "search_memory", query: "rent" }, answer("900 again [M1]."));
    for (const reply of ["900 [M1].", "900 again [M1]."]) {
      revisions.add((await active.status()).currentRevision);
      const { status, data } = await ask(`How much is my rent? ${reply}`);
      expect(status, data.error).toBe(200);
      expect(data.reply).toBe(reply);
    }
    expect(done).toBeLessThan(1000);
    expect(revisions.size).toBe(2);
    await importing;
  }, 60_000);

  it.each([
    ["fails", () => Promise.reject(new Error("EIO: /secret/path"))],
    ["hangs", () => new Promise<never>(() => undefined)],
  ])("answers from the rest and says so when reading on %s", async (_, reads) => {
    page("02-ltm/rent.md", "# Rent\n\nRent is 900 a month.\n");
    MEMORY_WAIT.ms = 200;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    script({ tool: "search_memory", query: "rent" }, { tool: "read_memory", source: "M1", wait: true }, { done: true }, { plain: "900 [M1]. The memory did not respond." });
    const asking = ask("How much is my rent?");
    await sentUntil(2);
    vi.spyOn(ctx.memoryHub.active, "read").mockImplementation(reads);
    go();
    const { status, data } = await asking;
    expect(status, data.error).toBe(200);
    expect(sent()[2]!.prompt).toContain("The memory did not respond while a page of it was read on.");
    expect(sent()[3]!.prompt + sent()[3]!.system).toContain("The memory did not respond while a page of it was read on.");
    expect(sent()[3]!.prompt).toContain("Rent is 900");
    expect(looked(data)).toContainEqual({ place: "memory", found: null, why: "read_on" });
    expect(data.memoryContext.sources).toHaveLength(1);
    expect(JSON.stringify([sent(), data])).not.toContain("/secret/path");
  });

  it("drops what was read on when it cannot be looked at once more before it is sent", async () => {
    page("02-ltm/rent.md", `# Rent\n\nRent is 900 a month.\n\nREAD-ON the garage is 50.\n`);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    script({ tool: "search_memory", query: "rent" }, { tool: "read_memory", source: "M1" }, { tool: "search_records", query: "garage", wait: true }, answer("900 [M1]."));
    const asking = ask("How much is my rent?");
    await sentUntil(3);
    expect(sent()[2]!.prompt).toContain("READ-ON");
    vi.spyOn(ctx.memoryHub.active, "read").mockRejectedValue(new Error("EIO"));
    go();
    const { status } = await asking;
    expect(status).toBe(200);
    expect(sent()[3]!.prompt).not.toContain("READ-ON");
    expect(sent()[3]!.prompt).toContain("Rent is 900");
    expect(sent()[3]!.prompt).toContain("The memory did not respond");
  });

  it.each([
    ["another memory is used", () => call("POST", "/api/memory/switch", { kind: "llm-wiki" })],
    ["the way to search is changed", () => call("PATCH", "/api/settings", { memory: { retrievalMode: "keyword" } })],
    ["Home is kept on this computer", () => call("PATCH", "/api/settings", { privacy: { homeLocalOnly: true } })],
  ])("still stops, and sends nothing more, when %s", async (_, change) => {
    page("02-ltm/rent.md", "# Rent\n\nRent is 900 a month.\n");
    script({ tool: "search_memory", query: "rent" }, { tool: "read_memory", source: "M1", wait: true }, answer("no"));
    const asking = ask("How much is my rent?");
    await sentUntil(2);
    expect((await change()).status).toBe(200);
    go();
    expect((await asking).status).toBeGreaterThanOrEqual(400);
    expect(sent()).toHaveLength(2);
    expect((await call("GET", "/api/home/conversation")).data.turns).toEqual([]);
  });
});

describe("the way to search (#741)", () => {
  const QUESTION = "When was the boiler serviced?";
  beforeEach(() => {
    page("02-ltm/home.md", "# 집\n\n보일러 점검은 10월 3일에 했다.\n"); page("02-ltm/lunch.md", "# Lunch\n\nNoodles.\n"); page("02-ltm/dinner.md", "# Dinner\n\nRice.\n");
    updateSettings(ctx.db, { memory: { retrievalMode: "vector", embeddingModel: "embed" } });
  });

  it.each(["Home and Quick Ask", "the timeline"])("finds by its meaning what has no word of the question, in %s", async (from) => {
    // The timeline asks with the moment that is looked at as a file, and Quick Ask in the same way as Home.
    const { id } = ctx.db.createRecord({ type: "capture", title: "Window", body: "A lunch menu", provenance: "ocr", startAt: "2026-12-30T05:00:00.000Z", properties: { app: "Browser" } });
    const attachmentIds = from === "the timeline" ? [(await call("POST", "/api/home/moment", { id })).data.attachment.id] : [];
    script({ tool: "search_memory", query: QUESTION }, attachmentIds.length ? { done: true } : answer("On October 3 [M1]."), { plain: "On October 3 [M1]." });
    const { status, data } = await ask(QUESTION, { attachmentIds });
    expect(status, data.error).toBe(200);
    expect(data.reply).toBe("On October 3 [M1].");
    expect(data.memoryContext.sources[0]).toMatchObject({ path: "02-ltm/home.md", line: 3 });
    expect(embedded).toContain(QUESTION);
  });

  it("asks no model for it in a turn that stays on this computer, and goes by the words there", async () => {
    updateSettings(ctx.db, { privacy: { homeLocalOnly: true } });
    page("02-ltm/boiler.md", "# Heating\n\nThe boiler is old.\n");
    const { status, data } = await ask(QUESTION, { modelId: "ollama/small", onDevice: true });
    expect(status, data.error).toBe(200);
    expect(data.memoryContext.sources).toEqual([expect.objectContaining({ path: "02-ltm/boiler.md" })]);
    expect(embedded).toEqual([]);
  });

  it("goes by the words when the model for the meaning never answers", async () => {
    page("02-ltm/boiler.md", "# Heating\n\nThe boiler is old.\n");
    MEMORY_WAIT.ms = 300;
    const similar = vi.spyOn(ctx.vectors, "similar").mockImplementation(() => new Promise(() => undefined));
    script({ tool: "search_memory", query: QUESTION }, answer("Old [M1]."));
    const { status, data } = await ask(QUESTION);
    expect(status, data.error).toBe(200);
    expect(similar).toHaveBeenCalledTimes(1);
    expect(data.memoryContext.sources).toEqual([expect.objectContaining({ path: "02-ltm/boiler.md" })]);
  });
});

describe("a memory plugin (#741)", () => {
  it("is not searched before the user has allowed that one, and this is no failure", async () => {
    await plugin(PLUGIN);
    script({ tool: "search_everything", queries: ["zebra"] }, answer("Home does not search this memory."), { tool: "search_records", query: "zebra" }, answer("No."));
    const { data } = await ask("Where is the zebra?");
    expect(looked(data)).toContainEqual({ place: "memory", found: null, why: "not_allowed" });
    expect(sent()[0]!.prompt).toContain("a plugin that Home does not search");
    expect(sent()[1]!.prompt).toContain("the user has not allowed that");
    expect(sent()[1]!.prompt).not.toContain("could not be searched now");
    expect(asked()).toBe("");
    // Also when the model looks only in the records.
    expect(looked((await ask("And the zebra?")).data)).toContainEqual({ place: "memory", found: null, why: "not_allowed" });
    expect(asked()).toBe("");
  });

  it("is searched once it is allowed, and the yes ends with the plugin, with another one of that name, and for a question that stays here", async () => {
    // The choice as it counts: the default of today is no row (#939).
    const at = await plugin(PLUGIN), allow = () => call("PATCH", "/api/settings", { memory: { homePlugin: "custom:fixture" } }), yes = () => getSettings(ctx.db).memory.homePlugin;
    expect((await allow()).status).toBe(200);
    script({ tool: "search_everything", queries: ["zebra"] }, answer("In Busan [M1]."));
    const { data } = await ask("Where is the zebra?");
    expect(data.reply).toBe("In Busan [M1].");
    expect(asked()).toBe("zebra\n");
    const kept = await ask("Where is the zebra now?", { modelId: "ollama/small", onDevice: true });
    expect(looked(kept.data)).toContainEqual({ place: "memory", found: null, why: "stays_here" });
    expect(asked()).toBe("zebra\n");
    // The same folder again is the plugin that was allowed.
    expect((await call("POST", "/api/memory/plugins", { dirPath: at, reload: "custom:fixture" })).status).toBe(200);
    expect(yes()).toBe("custom:fixture");
    const other = join(dir, "other");
    mkdirSync(other);
    for (const name of ["solum-memory.json", "index.mjs"]) writeFileSync(join(other, name), readFileSync(join(at, name)));
    expect((await call("POST", "/api/memory/plugins", { replace: ctx.memoryHub.instance(), dirPath: other })).status).toBe(200);
    expect(yes()).toBe("");
    await allow();
    await call("POST", "/api/memory/switch", { replace: ctx.memoryHub.instance(), kind: "memory-forest" });
    expect((await call("DELETE", "/api/memory/plugins/fixture")).status).toBe(200);
    expect(yes()).toBe("");
    expect((await call("PATCH", "/api/settings", { memory: { homePlugin: "memory-forest" } })).status).toBe(400);
  });

  it("that is allowed and fails is said to have failed", async () => {
    await plugin(PLUGIN.replace("search:async(query)=>{", "search:async(query)=>{throw new Error('down');"));
    await call("PATCH", "/api/settings", { memory: { homePlugin: "custom:fixture" } });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    script({ tool: "search_memory", query: "zebra" }, answer("I could not look."));
    const { data } = await ask("Where is the zebra?");
    expect(looked(data)).toEqual([{ place: "memory", found: null }]);
    expect(sent()[1]!.prompt).toContain("could not be searched now");
  });
});

describe("what a later search finds (#741)", () => {
  it("takes the place of weaker hits, and never of a page that was read", async () => {
    for (const name of ["a", "b", "c", "d", "e", "f"]) page(`02-ltm/${name}.md`, `# ${name}\n\nThe meeting ${"about something ".repeat(name.charCodeAt(0) - 96)}was long.\n`);
    page("02-ltm/zebra.md", "# Zebra\n\nIt lives in the zoo.\n");
    script({ tool: "search_memory", query: "meeting" }, { tool: "read_memory", source: "M5" }, { tool: "search_memory", query: "zebra" }, answer("In the zoo."));
    const { data } = await ask("Where is the zebra from the meeting?");
    const paths = data.memoryContext.sources.map(({ path }: { path: string }) => path);
    expect(paths).toHaveLength(5);
    expect(paths).toContain("02-ltm/zebra.md");
    const read = /\[M5\] (\w+) /.exec(sent()[1]!.prompt)![1];
    expect(paths[4]).toBe(`02-ltm/${read}.md`);
    // The one that went was the weakest of those that nobody had read, and each label has what the list says.
    expect(paths[3]).toBe("02-ltm/zebra.md");
    expect(sent()[3]!.prompt).toMatch(/\[M4\] Zebra /);
    expect(sent()[3]!.prompt.match(/\[M4\]/g)).toHaveLength(1);
  });
});

describe("two values on one page (#745)", () => {
  it.each([
    ["How much is my rent?", "rent", "Rent is 900 a month", "Rent is 950 a month"],
    ["월세가 얼마야?", "월세", "월세는 90만원", "월세가 95만원으로 올랐다"],
    ["家賃はいくら？", "家賃", "家賃は9万円", "家賃が9.5万円になった"],
  ])("shows the model both with their days, and leads to the newer one: %s", async (question, query, old, now) => {
    page("02-ltm/home.md", `# Home\n\n## 2026-03-02\n\n${old}\n${"\nSomething else.\n".repeat(20)}\n## 2026-11-03\n\n${now}\n`);
    page("02-ltm/undated.md", `# Other\n\n${query}\n`);
    script({ tool: "search_memory", query }, answer("The newer one [M1]."));
    const { data } = await ask(question);
    const { prompt, system } = sent()[1]!, home = data.memoryContext.sources.findIndex(({ path }: { path: string }) => path === "02-ltm/home.md");
    expect(data.memoryContext.sources[home].line).toBe(readFileSync(join(ctx.memoryHub.rootDir, "02-ltm/home.md"), "utf8").split("\n").indexOf(now) + 1);
    expect(prompt.replaceAll("\\n", "\n")).toContain(`from 2026-11-03)\nline 5, 2026-03-02: ${old}\nline ${data.memoryContext.sources[home].line}, 2026-11-03: ${now}`);
    expect(prompt).toMatch(/page last changed \d{4}-\d\d-\d\d/);
    expect(system).toContain("the newer one counts");
  });
});
