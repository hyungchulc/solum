import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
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

async function call(method: string, route: string, body?: unknown) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

async function ok(method: string, route: string, body?: unknown) {
  const { status, data } = await call(method, route, body);
  expect(status, JSON.stringify(data)).toBe(200);
  return data;
}

const page = (p: string) => ok("GET", "/api/memory/page?path=" + encodeURIComponent(p));

describe("memory page reader", () => {
  it("lists pages by layer with daily notes", async () => {
    await ok("POST", "/api/memory/page", { path: "05-daily/2026-12-20.md", content: "# 2026-12-20\n" });
    const list = await ok("GET", "/api/memory/pages");
    expect(list.listed).toBe(true);
    expect(list.readOnly).toBe(false);
    expect(list.pages.map((p: { path: string }) => p.path)).toContain("01-xltm/index.md");
    expect(list.dailyNotes.map((n: { date: string }) => n.date)).toContain("2026-12-20");
  });

  it("opens a page with resolved links and backlinks for wikilinks, aliases, Korean titles and relative links", async () => {
    const created = await ok("POST", "/api/memory/page", { path: "03-mtm/여행 계획.md", content: "# 여행 계획\n\n본문\n" });
    expect(created.saved).toBe(false);
    await ok("POST", "/api/memory/commit", { proposalId: created.proposal.id });
    await ok("POST", "/api/memory/page", { path: "04-stm/today.md", content: "# Today\n\nSee [[여행 계획|여행]] and [[없는 곳]].\n" });
    const log = await ok("POST", "/api/memory/page", { path: "02-ltm/log.md", content: "# Log\n\n[trip](../03-mtm/여행 계획.md)\n" });
    await ok("POST", "/api/memory/commit", { proposalId: log.proposal.id });
    const target = await page("03-mtm/여행 계획.md");
    expect(target.title).toBe("여행 계획");
    expect(target.layer).toBe("mtm");
    expect(target.backlinks.map((b: { path: string; line: number }) => [b.path, b.line]).sort()).toEqual([["02-ltm/log.md", 3], ["04-stm/today.md", 3]]);

    const source = await page("04-stm/today.md");
    expect(source.links.map((l: { path: string | null; label: string }) => [l.label, l.path])).toEqual([["여행", "03-mtm/여행 계획.md"], ["없는 곳", null]]);
    expect(source.links[1].suggestedPath).toBe("04-stm/없는 곳.md");
  });

  it("saves short-term pages directly and keeps a revision to roll back to", async () => {
    await ok("POST", "/api/memory/page", { path: "04-stm/draft.md", content: "# Draft\n\nOne\n" });
    const before = await page("04-stm/draft.md");
    const saved = await ok("POST", "/api/memory/page", { path: "04-stm/draft.md", content: "# Draft\n\nTwo\n", baseRevision: before.revision });
    expect(saved).toMatchObject({ saved: true, path: "04-stm/draft.md" });
    expect((await page("04-stm/draft.md")).content).toBe("# Draft\n\nTwo\n");
    expect(saved.revision).not.toBe(before.revision);
    await ctx.memoryHub.rollback(saved.revision, "test", "user_direct");
    expect((await page("04-stm/draft.md")).content).toBe("# Draft\n\nOne\n");
  });

  it("routes edits of layers that need approval to the approval queue", async () => {
    await ok("POST", "/api/memory/propose", { path: "02-ltm/rules.md", layer: "ltm", mode: "replace", content: "# Rules\n\nOld\n" });
    const pendingBefore = (await ok("GET", "/api/memory/status")).proposals.filter((p: { status: string }) => p.status === "pending");
    for (const p of pendingBefore) await ok("POST", "/api/memory/commit", { proposalId: p.id });
    expect((await page("02-ltm/rules.md")).content).toBe("# Rules\n\nOld\n");

    const result = await ok("POST", "/api/memory/page", { path: "02-ltm/rules.md", content: "# Rules\n\nNew\n" });
    expect(result.saved).toBe(false);
    expect(result.proposal).toMatchObject({ status: "pending", path: "02-ltm/rules.md", mode: "replace" });
    expect((await page("02-ltm/rules.md")).content).toBe("# Rules\n\nOld\n");
    await ok("POST", "/api/memory/commit", { proposalId: result.proposal.id });
    expect((await page("02-ltm/rules.md")).content).toBe("# Rules\n\nNew\n");
  });

  it("refuses stale saves and paths that leave the memory", async () => {
    await ok("POST", "/api/memory/page", { path: "04-stm/a.md", content: "# A\n" });
    const stale = await call("POST", "/api/memory/page", { path: "04-stm/a.md", content: "# B\n", baseRevision: "not-the-revision" });
    expect(stale.status).toBe(409);
    for (const bad of ["../outside.md", "04-stm/../../outside.md", "/tmp/outside.md", ".solum-meta/state.md"]) {
      expect((await call("POST", "/api/memory/page", { path: bad, content: "x" })).status, bad).toBe(400);
      expect([400, 404]).toContain((await call("GET", "/api/memory/page?path=" + encodeURIComponent(bad))).status);
    }
    expect((await call("GET", "/api/memory/page?path=04-stm/missing.md")).status).toBe(404);
    expect((await call("POST", "/api/memory/page", { path: "04-stm/a.md" })).status).toBe(400);
  });

  it("opens or creates the daily note for the local day, with previous and next day", async () => {
    const created = await ok("POST", "/api/memory/daily", { date: "2026-12-29" });
    expect(created).toMatchObject({ saved: true, created: true, path: "05-daily/2026-12-29.md", previous: "2026-12-28", next: "2026-12-30" });
    expect(await readFile(path.join(workspaceDir, "memory-forest", "05-daily", "2026-12-29.md"), "utf8")).toBe("# 2026-12-29\n\n");
    const again = await ok("POST", "/api/memory/daily", { date: "2026-12-29" });
    expect(again).toMatchObject({ path: "05-daily/2026-12-29.md", unchanged: true });
    expect(again.dailyNotes.map((n: { date: string }) => n.date)).toContain("2026-12-29");
    expect((await call("POST", "/api/memory/daily", { date: "2026-02-30" })).status).toBe(400);
    expect((await call("POST", "/api/memory/daily", { date: "yesterday" })).status).toBe(400);
    expect((await call("POST", "/api/memory/daily", { date: "2026-12-01", create: false })).status).toBe(404);
  });

  it("creates daily notes in LLM Wiki under its daily folder", async () => {
    await ok("POST", "/api/memory/switch", { kind: "llm-wiki" });
    const created = await ok("POST", "/api/memory/daily", { date: "2026-12-29" });
    expect(created).toMatchObject({ saved: true, path: "topics/05-daily/2026-12-29.md" });
    expect((await page("topics/05-daily/2026-12-29.md")).layer).toBe("daily");
  });
});
