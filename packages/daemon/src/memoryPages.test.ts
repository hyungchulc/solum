import files, { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { StalePageError } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;
let fixtureDay: string, dailyPath: string, wikiDailyPath: string;

beforeEach(async () => {
  // A new workspace seeds today's UTC journal automatically. Keep the test journal
  // two UTC days in the past, including when a test crosses midnight.
  fixtureDay = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
  dailyPath = `05-daily/${fixtureDay}.md`;
  wikiDailyPath = `topics/${dailyPath}`;
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-pages-"));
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
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

async function ok(method: string, route: string, body?: unknown) {
  const { status, data } = await call(method, route, body);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}

const get = (what: "pages" | "page", more: Record<string, string> = {}, headers?: Record<string, string>) =>
  call("GET", `/api/memory/${what}?` + new URLSearchParams({ instance: ctx.memoryHub.instance(), ...more }), undefined, headers);
const page = async (p: string) => {
  const { status, data } = await get("page", { path: p });
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
};
/** A new page, unless `more` says what was seen. */
const save = (p: string, content: string, more: object = {}) =>
  call("POST", "/api/memory/page", { instance: ctx.memoryHub.instance(), path: p, content, seen: null, ...more });
const onDisk = (p: string) => path.join(ctx.memoryHub.rootDir, p);
const pending = async () => (await ctx.memoryHub.listProposals()).filter(({ status }) => status === "pending");

describe("memory pages", () => {
  it("lists pages by layer with the notes of single days", async () => {
    expect((await save(dailyPath, `# ${fixtureDay}\n`)).data).toEqual({ unchanged: false, path: dailyPath, seen: (await page(dailyPath)).seen });
    const { data } = await get("pages");
    expect(data).toMatchObject({ listed: true, readOnly: false, instance: ctx.memoryHub.instance(), dailyFolder: "05-daily" });
    expect(data.pages.map((p: { path: string }) => p.path)).toContain("01-xltm/index.md");
    expect(data.dailyNotes.map((n: { date: string }) => n.date)).toContain(fixtureDay);
    expect((await get("pages", {}, {})).status).toBe(403);
    expect((await get("page", { path: "01-xltm/index.md" }, {})).status).toBe(403);
  });

  it("opens a page with resolved links and backlinks for wikilinks, aliases, Korean titles and relative links", async () => {
    await save("03-mtm/여행 계획.md", "# 여행 계획\n\n본문\n");
    await save("04-stm/today.md", "# Today\n\nSee [[여행 계획|여행]] and [[없는 곳]].\n");
    await save("02-ltm/log.md", "# Log\n\n[trip](../03-mtm/여행 계획.md)\n");
    const target = await page("03-mtm/여행 계획.md");
    expect(target).toMatchObject({ title: "여행 계획", layer: "mtm", backlinkCount: 2 });
    expect(target.backlinks.map((b: { path: string; line: number }) => [b.path, b.line]).sort()).toEqual([["02-ltm/log.md", 3], ["04-stm/today.md", 3]]);
    const { links } = await page("04-stm/today.md");
    expect(links.map((l: { path: string | null; label: string }) => [l.label, l.path])).toEqual([["여행", "03-mtm/여행 계획.md"], ["없는 곳", null]]);
    expect(links[1].suggestedPath).toBe("04-stm/없는 곳.md");
    // Seen at once when another program changes the page, also to a text of the same length.
    await writeFile(onDisk("04-stm/today.md"), "# Today\n\nSee [[여행 게획|여행]] and [[없는 곳]].\n");
    expect((await page("03-mtm/여행 계획.md")).backlinkCount).toBe(1);
    await rm(onDisk("02-ltm/log.md"));
    expect((await page("03-mtm/여행 계획.md")).backlinkCount).toBe(0);
  });

  it("lists what each page says first and when it was changed, and tells the pages that came with the memory", async () => {
    await save("04-stm/travel.md", "# Travel\n\nBooks a **window seat**. Two bags at most.\n");
    const { data } = await get("pages"), of = (path: string) => data.pages.find((p: { path: string }) => p.path === path);
    expect(of("04-stm/travel.md")).toEqual({ path: "04-stm/travel.md", title: "Travel", layer: "stm", first: "Books a window seat.", updatedAt: expect.stringMatching(/^\d{4}-.+Z$/) });
    expect(of("01-xltm/index.md")).toMatchObject({ starter: true });
    await ok("POST", "/api/memory/switch", { kind: "llm-wiki" });
    expect((await get("pages")).data.pages).toMatchObject([{ path: "index.md", starter: true }, { path: "log.md", starter: true }]);
    await save("topics/boats.md", "# Boats\n");
    const pages = (await get("pages")).data.pages;
    expect(pages.map(({ path, starter, upkept }: Record<string, unknown>) => [path, starter, upkept])).toEqual([["index.md", undefined, true], ["log.md", undefined, true], ["topics/boats.md", undefined, undefined]]);
  });

  it("finds the words of pages for the list without the model that compares by meaning", async () => {
    await save("04-stm/travel.md", "# Travel\n\nBooks a window seat.\nNever on Mondays, see [[Bags]].\n");
    await save("04-stm/bags.md", "# Bags\n\nTwo at most.\n");
    const wake = vi.spyOn(ctx.meaning, "wake"), search = vi.spyOn(ctx.memoryHub, "search");
    expect((await ok("GET", "/api/memory/search?q=mondays&words=true")).hits).toMatchObject([{ path: "04-stm/travel.md", excerpt: "Never on Mondays, see [[Bags]]." }]);
    expect(wake).not.toHaveBeenCalledWith();
    expect(search.mock.calls[0]![1]).toMatchObject({ words: true });
  });

  it("lists only resolved inter-page links for this connection, without exposing link text", async () => {
    await save("04-stm/A.md", "# Alpha\n[[A]] [[B|a private label]] [[B]] [[unlisted]] `[[C]]`");
    await save("04-stm/B.md", "# Beta\n[return](A.md)\n");
    await save("04-stm/C.md", "# Gamma\n[[Alpha]]");
    const { data } = await get("pages");
    const paths = data.pages.map(({ path }: { path: string }) => path);
    const pairs = data.graph.edges.map(([i, j]: [number, number]) => [paths[i], paths[j]]);
    expect(pairs.sort()).toEqual([["04-stm/A.md", "04-stm/B.md"], ["04-stm/B.md", "04-stm/A.md"], ["04-stm/C.md", "04-stm/A.md"]]);
    expect(data.graph.truncated).toBe(false);
    expect(JSON.stringify(data.graph)).not.toMatch(/a private label|unlisted/);
    await ok("POST", "/api/memory/switch", { kind: "llm-wiki" });
    expect((await get("pages", { instance: data.instance })).status).toBe(409);
    const wiki = (await get("pages")).data;
    expect(wiki.graph.edges).toEqual([]);
    expect(JSON.stringify(wiki)).not.toContain("Alpha");
  });

  it("does not send a graph if the user switches systems while outlines are loading", async () => {
    vi.spyOn(ctx.memoryHub.active as { outlinesSoon(): Promise<object> }, "outlinesSoon").mockImplementationOnce(async () => {
      await ok("POST", "/api/memory/switch", { kind: "llm-wiki", replace: ctx.memoryHub.instance() });
      return { pages: [{ path: "04-stm/private.md", title: "Private", layer: "stm" }] };
    });
    const { status, data } = await get("pages", { soon: "true" });
    expect(status).toBe(409);
    expect(JSON.stringify(data)).not.toContain("Private");
  });

  it("holds edges until titles are ready and bounds even unresolved lookups", async () => {
    const outlines = vi.spyOn(ctx.memoryHub.active as { outlinesSoon(): Promise<object> }, "outlinesSoon");
    const info = { path: "04-stm/a.md", title: "A", layer: "stm" as const };
    outlines.mockResolvedValueOnce({ pages: [info], reading: 1 });
    expect((await get("pages", { soon: "true" })).data).not.toHaveProperty("graph");
    outlines.mockResolvedValueOnce({ pages: [{ ...info, links: Array(21_000).fill({ kind: "wiki", target: "missing" }) }] });
    expect((await get("pages", { soon: "true" })).data.graph).toEqual({ edges: [], truncated: true });
  });

  it("saves short-term pages directly and can take that back", async () => {
    await save("04-stm/draft.md", "# Draft\n\nOne\n");
    const { seen } = await page("04-stm/draft.md");
    // Another page changes meanwhile. That is no reason to refuse.
    await save("04-stm/other.md", "# Other\n");
    expect((await save("04-stm/draft.md", "# Draft\n\nTwo\n", { seen })).data).toMatchObject({ unchanged: false });
    expect((await page("04-stm/draft.md")).content).toBe("# Draft\n\nTwo\n");
    const revision = (await ctx.memoryHub.status()).currentRevision;
    expect((await save("04-stm/draft.md", "# Draft\n\nTwo\n", { seen: (await page("04-stm/draft.md")).seen })).data).toMatchObject({ unchanged: true });
    expect((await ctx.memoryHub.status()).currentRevision).toBe(revision);
    await ctx.memoryHub.rollback(revision, "test", "user_direct");
    expect((await page("04-stm/draft.md")).content).toBe("# Draft\n\nOne\n");
    // Written elsewhere since it was read: going back to what was read is a change, and needs a look first.
    const read = (await page("04-stm/draft.md")).seen;
    await writeFile(onDisk("04-stm/draft.md"), "# Draft\n\nElsewhere\n");
    expect((await save("04-stm/draft.md", "# Draft\n\nOne\n", { seen: read })).status).toBe(409);
    // Whoever wrote it: the page already is what the user wants.
    expect((await save("04-stm/draft.md", "# Draft\n\nElsewhere\n", { seen: read })).data).toMatchObject({ unchanged: true });
  });

  it("saves what the user wrote at once in the lasting layers too, and only what an agent wrote waits for a yes", async () => {
    const path = "02-ltm/rules.md";
    // The next change can go by this answer, without another look at the page.
    const { seen, ...first } = (await save(path, "# Rules\n\nOld\n")).data;
    expect(first).toEqual({ unchanged: false, path });
    const proposal = await ctx.memoryHub.proposeWrite({
      path, layer: "ltm", content: "- From an agent\n", baseRevision: (await ctx.memoryHub.status()).currentRevision, authorModel: "gpt", agent: "codex", provenance: "agent_service", evidenceRefs: [],
    });
    expect((await page(path)).content).toBe("# Rules\n\nOld\n");
    expect((await save(path, "# Rules\n\nNew\n", { seen })).data).toMatchObject({ unchanged: false, path });
    expect((await page(path)).content).toBe("# Rules\n\nNew\n");
    expect(ctx.db.listAudit()[0]).toMatchObject({ action: "memory_commit_upper", target: path, allowed: true, provenance: "user_direct" });
    expect(await pending()).toMatchObject([{ id: proposal.id, stale: true }]);
    // The yes would have been for the text before that.
    expect((await call("POST", "/api/memory/commit", { proposalId: proposal.id })).status).not.toBe(200);
    expect((await page(path)).content).toBe("# Rules\n\nNew\n");
  });

  it("gives a new page a place of its own, also when another program takes that place meanwhile", async () => {
    const add = async (content: string, more: object = {}) => (await ok("POST", "/api/memory/page", { instance: ctx.memoryHub.instance(), content, ...more })).path;
    expect(await add("# Travel\n\nBy train.\n")).toBe("02-ltm/Travel.md");
    expect(await add("# Travel\n\nBy boat.\n")).toBe("02-ltm/Travel 2.md");
    expect(await add("Tea without sugar. Always.", { layer: "xltm" })).toBe("01-xltm/Tea without sugar.md");
    await writeFile(onDisk("04-stm/Boats.md"), "# Boats\n");
    vi.spyOn(ctx.memoryHub.active as { outlines(): Promise<unknown> }, "outlines").mockResolvedValueOnce([]);
    expect(await add("# Boats\n\nTwo.\n", { layer: "stm" })).toBe("04-stm/Boats 2.md");
    expect((await page("04-stm/Boats.md")).content).toBe("# Boats\n");
    expect(await pending()).toEqual([]);
    await ok("POST", "/api/memory/switch", { kind: "llm-wiki" });
    expect(await add("# Boats\n")).toBe("topics/Boats.md");
  });

  it("does not look for a free place without end in a memory that has a page at every one", async () => {
    const propose = vi.spyOn(ctx.memoryHub.active, "proposeWrite").mockRejectedValue(new StalePageError("Page changed since it was read", ""));
    expect((await call("POST", "/api/memory/page", { instance: ctx.memoryHub.instance(), content: "# Boats\n" })).status).toBe(409);
    expect(propose).toHaveBeenCalledTimes(20);
  });

  it("leaves nothing of the user's own waiting when it cannot be saved", async () => {
    vi.spyOn(ctx.memoryHub.active, "commitWrite").mockRejectedValueOnce(new Error("The disk is full."));
    expect(await save("02-ltm/rules.md", "# Rules\n")).toMatchObject({ status: 400, data: { error: "The disk is full." } });
    expect(await pending()).toEqual([]);
    expect((await get("page", { path: "02-ltm/rules.md" })).status).toBe(404);
  });

  it("leaves a page in another encoding as it is, and says why", async () => {
    const bytes = Buffer.from([0x23, 0x20, 0xb1, 0xe8, 0xc4, 0xa1, 0x0a]);
    await writeFile(onDisk("04-stm/old.md"), bytes);
    const { seen, content } = await page("04-stm/old.md");
    expect(await save("04-stm/old.md", content + "- added\n", { seen })).toMatchObject({ status: 400, data: { text: { params: { path: "04-stm/old.md" } } } });
    expect((await readFile(onDisk("04-stm/old.md"))).equals(bytes)).toBe(true);
  });

  it("never writes over a text that the user has not seen", async () => {
    await save("04-stm/a.md", "# A\n");
    const { seen } = await page("04-stm/a.md");
    // Another program changes the page, and Solum's own revision stays the same.
    await writeFile(onDisk("04-stm/a.md"), "# Elsewhere\n");
    const refused = await save("04-stm/a.md", "# Mine\n", { seen });
    expect(refused).toMatchObject({ status: 409, data: { text: { key: "This page was changed elsewhere while it was open here. Nothing was saved." }, page: { content: "# Elsewhere\n" } } });
    expect(await readFile(onDisk("04-stm/a.md"), "utf8")).toBe("# Elsewhere\n");
    // What came back is what the user sees now.
    expect((await save("04-stm/a.md", "# Mine\n", { seen: refused.data.page.seen })).status).toBe(200);

    // A page that was there after all, and one that is gone.
    expect((await save("04-stm/a.md", "# New\n")).data.page.content).toBe("# Mine\n");
    const last = (await page("04-stm/a.md")).seen;
    await rm(onDisk("04-stm/a.md"));
    expect((await save("04-stm/a.md", "# Mine again\n", { seen: last }))).toMatchObject({ status: 409, data: { page: { content: null } } });
    // Nothing left out counts as seen.
    for (const missing of [{ seen: undefined }, { seen: "" }, { seen: "missing" }, { seen: 5 }, { instance: undefined }, { content: undefined }]) {
      expect((await save("04-stm/a.md", "# X\n", missing)).status, JSON.stringify(missing)).toBe(400);
    }
    await expect(readFile(onDisk("04-stm/a.md"))).rejects.toThrow(/ENOENT/);
  });

  it("lets one of several new pages of the same name win", async () => {
    await expect(readFile(onDisk(dailyPath))).rejects.toThrow(/ENOENT/);
    const answers = await Promise.all(["# One\n", "# Two\n", "# Three\n"].map((content) => save(dailyPath, content)));
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409, 409]);
    const { content } = await page(dailyPath);
    for (const { status, data } of answers) if (status === 409) expect(data.page.content).toBe(content);
  });

  it("writes only to the memory that was on the screen", async () => {
    const forest = ctx.memoryHub.instance();
    expect((await save(dailyPath, "# Forest\n")).status).toBe(200);
    const { seen } = await page(dailyPath);
    await ok("POST", "/api/memory/switch", { kind: "llm-wiki" });
    const text = { key: "Another memory is in use now, or it was connected again. Nothing is shown from it yet." };
    expect(await save(dailyPath, "# X\n", { instance: forest, seen })).toMatchObject({ status: 409, data: { text } });
    expect((await save("topics/x.md", "# X\n", { instance: forest })).status).toBe(409);
    expect((await get("page", { instance: forest, path: dailyPath })).status).toBe(409);
    expect((await get("pages", { instance: forest })).status).toBe(409);
    expect((await get("pages")).data.dailyFolder).toBe("topics/05-daily");
    expect((await save(wikiDailyPath, "# Wiki\n")).status).toBe(200);
    expect((await page(wikiDailyPath)).layer).toBe("daily");
    await ok("POST", "/api/memory/switch", { replace: ctx.memoryHub.instance(), kind: "memory-forest" });

    // Replacing the connection in the middle of a save stops the write to the old folder.
    const { active } = ctx.memoryHub, status = active.status.bind(active);
    const file = onDisk(dailyPath);
    active.status = async () => {
      const before = await status();
      await ctx.memoryHub.activateFolder("llm-wiki", undefined, {}, () => {});
      return before;
    };
    expect((await save(dailyPath, "# Changed\n", { seen })).status).not.toBe(200);
    expect(await readFile(file, "utf8")).toBe("# Forest\n");
    expect(ctx.memoryHub.activeKind).toBe("llm-wiki");
  });

  it("tells a missing page from one that cannot be read, and refuses paths outside", async () => {
    expect((await get("page", { path: "04-stm/missing.md" })).status).toBe(404);
    // There, but no file.
    await mkdir(onDisk("04-stm/folder.md"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await get("page", { path: "04-stm/folder.md" })).status).toBe(500);
    const outlines = vi.spyOn(ctx.memoryHub.active as { outlines(): Promise<unknown> }, "outlines").mockRejectedValue(new Error("The disk does not answer."));
    expect(await get("pages")).toMatchObject({ status: 400, data: { error: "The disk does not answer." } });
    outlines.mockRestore();
    vi.mocked(console.error).mockRestore();
    for (const bad of ["../outside.md", "04-stm/../../outside.md", "/tmp/outside.md", ".solum-meta/state.md", "04-stm/x.txt", "elsewhere/x.md"]) {
      expect((await save(bad, "x")).status, bad).toBe(400);
      expect((await get("page", { path: bad })).status, bad).toBe(400);
    }
    expect((await save("04-stm/big.md", "x".repeat(1_000_001))).status).toBe(413);
  });

  it("starts with all pages after a power cut has emptied its own files", async () => {
    await save("04-stm/kim.md", "# Kim\n\nkimchi\n");
    for (const file of [".solum-meta/state.json", ...(await readdir(onDisk(".solum-meta/revisions"))).map((name) => ".solum-meta/revisions/" + name)]) await writeFile(onDisk(file), "");
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    ctx.db.close();
    ctx = await createSolumContext({ workspaceDir, port: 0 });
    server = createSolumServer(ctx);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    await ok("GET", "/api/bootstrap");
    expect((await ok("GET", "/api/memory/search?q=kimchi")).hits).toMatchObject([{ path: "04-stm/kim.md" }]);
    expect((await ok("GET", "/api/notices")).notices).toMatchObject([{ kind: "memory_list", system: "memory-forest" }]);
    expect((await save("04-stm/lee.md", "# Lee\n")).status).toBe(200);
  });

  it("reads again only the pages that have changed", async () => {
    await page("01-xltm/index.md");
    const load = vi.spyOn(ctx.memoryHub.active as unknown as { load(path: string): Promise<string | null> }, "load");
    const read = () => load.mock.calls.map(([p]) => p).filter((p) => p.endsWith(".md"));
    await get("pages");
    expect(read()).toEqual([]);
    await writeFile(onDisk("04-stm/new.md"), "# New\n");
    expect((await get("pages")).data.pages.map((p: { path: string }) => p.path)).toContain("04-stm/new.md");
    expect(read()).toEqual(["04-stm/new.md"]);
  });

  describe("what cannot be read", () => {
    /** As without permission, or for a file that is only in the cloud. Changing the rights would do nothing for root. */
    const readable = () => { vi.restoreAllMocks(); syncBuiltinESMExports(); };
    const deny = (denied: string[]) => {
      readable();
      const { readFile, readdir } = files, places = new Set<unknown>(denied.map(onDisk)), no = (at: unknown) => places.has(at);
      const refuse = (what: string) => Object.assign(new Error(`EACCES: permission denied, ${what}`), { code: "EACCES" });
      vi.spyOn(files, "readFile").mockImplementation((async (at: string, ...more: []) => { if (no(at)) throw refuse("open"); return readFile(at, ...more); }) as typeof readFile);
      vi.spyOn(files, "readdir").mockImplementation((async (at: string, ...more: []) => { if (no(at)) throw refuse("scandir"); return readdir(at, ...more); }) as typeof readdir);
      syncBuiltinESMExports();
    };
    beforeEach(async () => {
      await mkdir(onDisk("04-stm/private"));
      for (const [p, text] of [["kim.md", `# Kim\n\n${fixtureDay} kimchi\n`], ["lee.md", "# Lee\n"], ["private/park.md", "# Park\n"]]) await writeFile(onDisk("04-stm/" + p), text!);
    });
    afterEach(readable);

    it("hides nothing else, and is named", async () => {
      deny(["04-stm/lee.md", "04-stm/private"]);
      await ok("GET", "/api/bootstrap");
      const { data } = await get("pages"), paths = data.pages.map((p: { path: string }) => p.path);
      expect(paths).toContain("04-stm/kim.md");
      expect(paths).not.toContain("04-stm/lee.md");
      expect(data.unreadable).toEqual(["04-stm/lee.md", "04-stm/private"]);
      expect((await ok("GET", "/api/memory/search?q=kimchi")).hits).toMatchObject([{ path: "04-stm/kim.md" }]);
      expect((await ok("GET", `/api/memory/timeline?since=${fixtureDay}&until=${fixtureDay}`)).entries).toMatchObject([{ path: "04-stm/kim.md" }]);
      // A copy would lack them, and nobody would have said so.
      expect(await call("POST", "/api/memory/migrate", { from: "memory-forest", to: "llm-wiki" })).toMatchObject({ status: 400, data: { text: { key: "This page or folder of the memory cannot be read: {path}", params: { path: "04-stm/private" } } } });
      readable();
      const again = (await get("pages")).data;
      expect(again.unreadable).toEqual([]);
      expect(again.pages.map((p: { path: string }) => p.path)).toEqual(expect.arrayContaining(["04-stm/lee.md", "04-stm/private/park.md"]));
    });

    it("keeps the rest of the app open when the whole memory is one of them", async () => {
      deny([".solum-meta/state.json"]);
      vi.spyOn(console, "error").mockImplementation(() => {});
      const { memoryStatuses, memoryProposals } = await ok("GET", "/api/bootstrap");
      expect(memoryStatuses).toMatchObject([{ kind: "memory-forest", problem: "EACCES: permission denied, open" }, { kind: "llm-wiki", fileCount: 0, connected: false }]);
      expect(memoryStatuses[1]).not.toHaveProperty("problem");
      expect(memoryProposals).toEqual([]);
      await ok("POST", "/api/memory/switch", { kind: "llm-wiki" });
      expect((await get("pages")).status).toBe(200);
    });

    it("keeps the links to it in the index of a wiki", async () => {
      await ok("POST", "/api/memory/switch", { kind: "llm-wiki" });
      await save("topics/04-stm/deep/kim.md", "# Kim\n");
      await save("topics/04-stm/lee.md", "# Lee\n");
      deny(["topics/04-stm/deep"]);
      await save("topics/04-stm/park.md", "# Park\n");
      expect((await page("index.md")).content).toContain("topics/04-stm/deep/kim.md");
      expect((await page("index.md")).content).not.toContain("topics/04-stm/park.md");
      deny(["topics/04-stm/lee.md"]);
      await save("topics/04-stm/choi.md", "# Choi\n");
      for (const p of ["deep/kim", "lee", "park", "choi"]) expect((await page("index.md")).content).toContain(`topics/04-stm/${p}.md`);
    });
  });
});
