import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { connectTestForest } from "./connectedForest.testFixture.js";
import { ForestProposals, updateSettings } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

const WORD = "Quetzalcoatlus";
let workspaceDir: string, ctx: SolumContext, server: http.Server;
beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-page-versions-"));
  ctx = await createSolumContext({ workspaceDir, port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = { "X-Solum-Request": "1" }) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, { method, headers: { "Content-Type": "application/json", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}
const here = () => ({ instance: ctx.memoryHub.instance() });
const get = (route: string, more: Record<string, string> = {}) => call("GET", `/api/memory/${route}?` + new URLSearchParams({ ...here(), ...more }));
const post = (route: string, body: object) => call("POST", `/api/memory/${route}`, { ...here(), ...body });
const good = async <T extends { status: number; data: any }>(answer: Promise<T>) => { const { status, data } = await answer; expect(status, JSON.stringify(data)).toBe(200); return data; };
const page = (p: string) => good(get("page", { path: p }));
const save = async (p: string, content: string) => good(post("page", { path: p, content, seen: (await get("page", { path: p })).data.seen ?? null }));
const versionsOf = async (p: string) => (await good(get("versions", { path: p }))).versions;
/** What an agent has asked for over MCP. */
const tool = async (name: string, args: object) => (await call("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })).data;
const revision = async () => (await ctx.memoryHub.status()).currentRevision;
const proposed = async (p: string, content: string, mode: "replace" | "append" = "replace") => ctx.memoryHub.proposeWrite({
  path: p, layer: "ltm", content, mode, baseRevision: await revision(), authorModel: "gpt", agent: "codex", provenance: "agent_service", evidenceRefs: [`it said ${content.trim().replaceAll("\n", " ")}`],
});
const files = async (root: string): Promise<string[]> => (await Promise.all((await readdir(root, { withFileTypes: true })).map((entry) => (entry.isDirectory() ? files(path.join(root, entry.name)) : [path.join(root, entry.name)])))).flat();
const holding = async (word: string) => (await Promise.all((await files(workspaceDir)).map(async (file) => ((await readFile(file)).includes(word) ? [path.relative(workspaceDir, file)] : [])))).flat();

describe("earlier versions of a page", () => {
  it("take a wrong yes back, take that back too, and the history names each step", async () => {
    const p = "02-ltm/plan.md";
    await good(call("POST", "/api/memory/commit", { proposalId: (await proposed(p, "# Plan\n\nMonday\n")).id }));
    await good(call("POST", "/api/memory/commit", { proposalId: (await proposed(p, "# Plan\n\nFriday\n")).id }));
    const [last] = await versionsOf(p);
    expect(await good(get("versions/one", { path: p, revision: last.revision }))).toMatchObject({ before: "# Plan\n\nMonday\n", now: "# Plan\n\nFriday\n", isNow: true, seen: (await page(p)).seen, diff: "@ 1\n # Plan\n \n-Monday\n+Friday" });
    const back = await good(post("versions/put-back", { path: p, revision: last.revision }));
    expect((await page(p)).content).toContain("Monday");
    await good(post("versions/put-back", { path: p, revision: back.revision }));
    expect((await page(p)).content).toContain("Friday");
    expect((await versionsOf(p)).map(({ action, by, name, approved }: Record<string, unknown>) => [action, by, name, approved])).toEqual([
      ["restored", "user", undefined, undefined], ["restored", "user", undefined, undefined], ["changed", "agent", "codex", true], ["created", "agent", "codex", true],
    ]);
    expect(ctx.db.listAudit().filter(({ target }) => /back to an earlier/.test(target))).toHaveLength(2);
  });

  it("answer with the page as it is now when it has changed, and act only on the one that was seen", async () => {
    const p = "04-stm/a.md";
    await save(p, "one\n"); await save(p, "two\n");
    const [last] = await versionsOf(p);
    await writeFile(path.join(ctx.memoryHub.rootDir, p), "by an agent\n");
    const refused = await post("versions/put-back", { path: p, revision: last.revision });
    expect(refused).toMatchObject({ status: 409, data: { text: { key: "This page was changed after that. Nothing was put back. Look at both texts first." }, page: { content: "by an agent\n" } } });
    await writeFile(path.join(ctx.memoryHub.rootDir, p), "by an agent again\n");
    expect(await post("versions/put-back", { path: p, revision: last.revision, seen: refused.data.page.seen })).toMatchObject({ status: 409, data: { page: { content: "by an agent again\n" } } });
    expect((await page(p)).content).toBe("by an agent again\n");
    await good(post("versions/put-back", { path: p, revision: last.revision, seen: (await page(p)).seen }));
    expect((await page(p)).content).toBe("one\n");
    // A page that is gone was seen, too.
    await rm(path.join(ctx.memoryHub.rootDir, p));
    await good(post("versions/put-back", { path: p, revision: last.revision, seen: null }));
    for (const wrong of [{ seen: "missing" }, { seen: 5 }, { path: "../a.md" }, { instance: undefined }]) expect((await post("versions/put-back", { path: p, revision: last.revision, ...wrong })).status, JSON.stringify(wrong)).toBe(400);
    expect((await post("versions/put-back", { path: "04-stm/b.md", revision: last.revision })).status).toBe(409);
    expect((await post("versions/put-back", { path: p, revision: last.revision, instance: "another" })).status).toBe(409);
  });

  it("are the user's alone: no tool of an agent puts back, deletes or removes", async () => {
    updateSettings(ctx.db, { connections: { mcpServerEnabled: true, mcpHttpEnabled: true } });
    const p = "04-stm/a.md";
    await save(p, "one\n"); await save(p, "two\n");
    const [{ revision: id }] = await versionsOf(p);
    expect((await tool("memory_rollback", { revisionId: id, provenance: "user_direct" })).error.code).toBe(-32001);
    const { result } = (await call("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" })).data;
    expect(result.tools.map(({ name }: { name: string }) => name).filter((name: string) => /^memory_/.test(name) && /delete|remove|forget|trash|version|rollback/.test(name))).toEqual(["memory_rollback"]);
    expect((await page(p)).content).toBe("two\n");
  });
});

it("a deleted page is in the trash of its memory, and comes back with its text", async () => {
  const p = "04-stm/a.md";
  await save(p, "# A\n\nText\n"); await save("04-stm/b.md", "See [[A]]\n");
  const { seen, backlinks } = await page(p);
  expect((await page("04-stm/b.md")).mayDelete).toBe(true);
  expect(backlinks).toMatchObject([{ path: "04-stm/b.md" }]);
  await save(p, "# A\n\nMore text\n");
  expect(await post("pages/delete", { path: p, seen })).toMatchObject({ status: 409, data: { page: { content: "# A\n\nMore text\n" } } });
  const { revision: id } = await good(post("pages/delete", { path: p, seen: (await page(p)).seen }));
  expect((await get("page", { path: p })).status).toBe(404);
  expect((await good(get("pages/deleted"))).pages).toMatchObject([{ path: p, title: "A", revision: id, by: "user" }]);
  await good(post("versions/put-back", { path: p, revision: id }));
  expect((await page(p)).content).toBe("# A\n\nMore text\n");
  expect((await good(get("pages/deleted"))).pages).toEqual([]);
});

describe("removing earlier versions for good", () => {
  it("leaves a word that was only in one in no file of the workspace, the database and its log among them", async () => {
    const p = "02-ltm/plan.md";
    for (const [content, mode] of [[`# Plan\n\nThe ${WORD} pays.\n`, "replace"], [`${WORD} two\n`, "append"], [`# No ${WORD}\n`, "replace"]] as const) {
      const proposal = await proposed(p, content, mode), { id, path: at, layer, authorModel, evidenceRefs, baseRevision, createdAt } = proposal;
      // As for an agent with a grant: the queue in the database has the text, too.
      new ForestProposals(ctx.db).enqueue({ id, agentId: "codex", path: at, layer, mode: proposal.mode, content: proposal.content, authorModel, evidenceRefs, baseRevision, createdAt });
      if (content.startsWith("# No")) await good(call("POST", "/api/memory/reject", { proposalId: id }));
      else await good(call("POST", "/api/memory/commit", { proposalId: id }));
    }
    const { seen } = await page(p);
    const waiting = await post("page", { path: p, content: "# Plan\n\nSomebody pays.\n", seen });
    expect(waiting.status).toBe(200);
    for (const { id } of (await ctx.memoryHub.listProposals()).filter(({ status }) => status === "pending")) await good(call("POST", "/api/memory/commit", { proposalId: id }));
    // Vectors of a text that is on no page any more.
    const vector = ctx.db.sqlite.prepare("INSERT INTO memory_vectors VALUES ('memory-forest', 'm', ?, 0, 0, 0, 1, ?)");
    vector.run("an-old-page", Buffer.from(WORD));
    expect((await holding(WORD)).some((file) => file.startsWith("solum.db"))).toBe(true);

    const list = await good(get("versions/forget", { path: p }));
    expect(list).toMatchObject({ versions: 3, proposals: 4, pages: 1, waiting: 0, setAside: [] });
    expect((await post("versions/forget", { path: p, digest: "0".repeat(64) })).status).toBe(409);
    expect(await good(post("versions/forget", { path: p, digest: list.digest }))).toEqual({ versions: 3, proposals: 4, filesLeft: 0 });
    await ctx.db.finishScrub();
    expect(await holding(WORD)).toEqual([]);
    expect(ctx.db.sqlite.prepare("SELECT COUNT(*) AS n FROM memory_vectors").get()!.n).toBe(0);
    expect((await page(p)).content).toBe("# Plan\n\nSomebody pays.\n");
    expect(await versionsOf(p)).toEqual([]);
  });

  it("says what it does not reach: a workspace that was set aside here, and what still waits for a yes", async () => {
    await mkdir(path.join(workspaceDir, "before-restore-20300101-000000"));
    await proposed("02-ltm/plan.md", "A text that waits\n");
    expect(await good(get("versions/forget"))).toMatchObject({ versions: 0, waiting: 1, setAside: ["before-restore-20300101-000000"] });
  });
});

describe("a memory that somebody else looks after", () => {
  const refused = async (key: string) => {
    for (const answer of [get("versions", { path: "04-stm/a.md" }), get("pages/deleted"), get("versions/forget"), post("versions/put-back", { path: "04-stm/a.md", revision: "x" }), post("pages/delete", { path: "04-stm/a.md", seen: null }), post("versions/forget", { digest: "x" })])
      expect(await answer).toMatchObject({ status: 403, data: { text: { key } } });
  };

  it("offers none of it and says why when a plugin keeps the pages", async () => {
    const plugin = await mkdtemp(path.join(os.tmpdir(), "solum-box-"));
    await writeFile(path.join(plugin, "solum-memory.json"), JSON.stringify({ id: "box", name: "Box", main: "main.mjs" }));
    await writeFile(path.join(plugin, "main.mjs"), "const pages = new Map([['04-stm/a.md', 'A']]); export default () => ({ list: async () => [...pages.keys()], read: async (p) => pages.get(p) ?? null, write: async (p, t) => void pages.set(p, t), remove: async (p) => void pages.delete(p) });");
    try {
      await good(call("POST", "/api/memory/plugins", { dirPath: plugin }));
      await good(call("POST", "/api/memory/switch", { kind: "custom:box" }));
      expect(await good(get("pages"))).toMatchObject({ readOnly: false, versions: "plugin" });
      await refused("A plugin keeps the pages of this memory, so Solum cannot put earlier versions back or delete pages here.");
      expect((await page("04-stm/a.md")).content).toBe("A");
    } finally { await rm(plugin, { recursive: true, force: true }); }
  });

  it("offers none of it and says why for an Agent Memory Forest", async () => {
    const forestDir = await mkdtemp(path.join(workspaceDir, "agent-forest-"));
    await writeFile(path.join(forestDir, "forest.toml"), "");
    await connectTestForest(ctx, forestDir, async () => ({ agents: [] }));
    await refused("This memory is looked after outside Solum, so its pages can only be read here.");
  });
});
