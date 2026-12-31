import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { ForestReadGrants } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-forest-grants-"));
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
    headers: { "Content-Type": "application/json", "X-Solum-Request": "1" },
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

describe("Memory Forest read grants API", () => {
  it("starts closed: no agent has a grant and no request waits", async () => {
    expect(await ok("GET", "/api/forest-grants")).toEqual({ grants: [], prompts: [] });
    expect(new ForestReadGrants(ctx.db).canRead("pickle", { path: "01-xltm/index.md" })).toBe(false);
  });

  it("records the user's explicit yes for one agent with its scope, mode and expiry, and leaves every other agent closed", async () => {
    const expiresAt = new Date(Date.now() + 3_600_000).toISOString();
    const granted = await ok("PUT", "/api/forest-grants/pickle", {
      scope: { kind: "folders", folders: ["projects", "02-ltm/projects"] }, mode: "propose", expiresAt, agentName: "Pickle",
    });
    expect(granted.grant).toMatchObject({
      agentId: "pickle", agentName: "Pickle", enabled: true, mode: "propose",
      scope: { kind: "folders", folders: ["02-ltm/projects", "projects"] }, expiresAt,
    });
    expect(granted.grant.revokedAt).toBeUndefined();
    expect(granted.grants).toHaveLength(1);
    expect(granted.prompts).toEqual([]);

    const store = new ForestReadGrants(ctx.db);
    expect(store.canRead("pickle", { path: "02-ltm/projects/solum.md" })).toBe(true);
    expect(store.canPropose("pickle", { path: "02-ltm/projects/solum.md" })).toBe(true);
    expect(store.canRead("pickle", { path: "02-ltm/projects-archive/solum.md" })).toBe(false);
    expect(store.canRead("pickle", { path: "01-xltm/index.md" })).toBe(false);
    // Another agent is not covered by this agent's yes.
    expect(store.canRead("muse", { path: "02-ltm/projects/solum.md" })).toBe(false);

    // Read-only is the default mode, and a tag scope keeps an agent to pages that carry the tag.
    const readOnly = await ok("PUT", "/api/forest-grants/muse", { scope: { kind: "tags", tags: ["#Solum"] } });
    expect(readOnly.grant).toMatchObject({ agentId: "muse", enabled: true, mode: "read-only", scope: { kind: "tags", tags: ["Solum"] } });
    expect(readOnly.grants).toHaveLength(2);
    expect(store.canRead("muse", { path: "02-ltm/projects/solum.md", tags: ["solum"] })).toBe(true);
    expect(store.canPropose("muse", { path: "02-ltm/projects/solum.md", tags: ["solum"] })).toBe(false);
    expect(store.canRead("muse", { path: "02-ltm/projects/solum.md", tags: ["work"] })).toBe(false);
  });

  it("refuses an invalid grant with 400 and keeps the store as it was", async () => {
    const invalid: unknown[] = [
      {},
      { scope: null },
      { scope: { kind: "everything" } },
      { scope: { kind: "folders", folders: [] } },
      { scope: { kind: "tags", tags: [42] } },
      { scope: { kind: "all" }, mode: "write" },
      { scope: { kind: "all" }, expiresAt: "2000-01-01T00:00:00Z" },
      { scope: { kind: "all" }, expiresAt: 123 },
      { scope: { kind: "folders", folders: ["../outside"] } },
      { scope: { kind: "folders", folders: ["projects/*"] } },
      { scope: { kind: "tags", tags: ["   "] } },
      { scope: { kind: "all" }, agentName: "n".repeat(201) },
    ];
    for (const body of invalid) expect((await call("PUT", "/api/forest-grants/pickle", body)).status, JSON.stringify(body)).toBe(400);
    // An empty or over-long agent id is refused as well.
    expect((await call("PUT", "/api/forest-grants/%20%20", { scope: { kind: "all" } })).status).toBe(400);
    expect((await call("PUT", `/api/forest-grants/${"a".repeat(201)}`, { scope: { kind: "all" } })).status).toBe(400);
    expect(await ok("GET", "/api/forest-grants")).toEqual({ grants: [], prompts: [] });
    expect(new ForestReadGrants(ctx.db).canRead("pickle", { path: "01-xltm/index.md" })).toBe(false);
  });

  it("switches a grant off and on at once, revokes it for good, and needs a new explicit yes to open it again", async () => {
    await ok("PUT", "/api/forest-grants/pickle", { scope: { kind: "all" }, agentName: "Pickle" });
    const store = () => new ForestReadGrants(ctx.db);
    const page = { path: "01-xltm/index.md" };

    const off = await ok("POST", "/api/forest-grants/pickle/disable");
    expect(off.grants[0]).toMatchObject({ agentId: "pickle", enabled: false, scope: { kind: "all" } });
    expect(store().canRead("pickle", page)).toBe(false);

    const on = await ok("POST", "/api/forest-grants/pickle/enable");
    expect(on.grants[0]).toMatchObject({ enabled: true, scope: { kind: "all" } });
    expect(store().canRead("pickle", page)).toBe(true);

    const revoked = await ok("POST", "/api/forest-grants/pickle/revoke");
    expect(revoked.revoked).toBe(true);
    expect(revoked.grants[0]).toMatchObject({ enabled: false, scope: { kind: "all" } });
    expect(revoked.grants[0].revokedAt).toEqual(expect.any(String));
    expect(store().canRead("pickle", page)).toBe(false);

    // Revoking again changes nothing, and a revoked grant cannot be switched back on.
    expect((await ok("POST", "/api/forest-grants/pickle/revoke")).revoked).toBe(false);
    const denied = await call("POST", "/api/forest-grants/pickle/enable");
    expect(denied.status).toBe(409);
    expect(denied.data.error).toContain("was revoked");

    // Only a new explicit yes replaces the revoked grant, with the new scope and no revoke left on it.
    const again = await ok("PUT", "/api/forest-grants/pickle", { scope: { kind: "folders", folders: ["02-ltm"] } });
    expect(again.grant).toMatchObject({ enabled: true, scope: { kind: "folders", folders: ["02-ltm"] } });
    expect(again.grant.revokedAt).toBeUndefined();
    expect(again.grant.agentName).toBe("Pickle");
    expect(store().canRead("pickle", { path: "02-ltm/projects/solum.md" })).toBe(true);
    expect(store().canRead("pickle", page)).toBe(false);

    // An unknown agent has nothing to switch off, switch on or revoke.
    for (const action of ["disable", "enable", "revoke"]) expect((await call("POST", `/api/forest-grants/nobody/${action}`)).status).toBe(404);
  });

  it("keeps a grant whose expiry has passed closed and does not switch it back on", async () => {
    await ok("PUT", "/api/forest-grants/muse", { scope: { kind: "all" }, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    ctx.db.sqlite.prepare("UPDATE forest_read_grants SET expires_at = ? WHERE agent_id = ?").run(new Date(Date.now() - 1_000).toISOString(), "muse");
    expect(new ForestReadGrants(ctx.db).canRead("muse", { path: "01-xltm/index.md" })).toBe(false);

    const denied = await call("POST", "/api/forest-grants/muse/enable");
    expect(denied.status).toBe(409);
    expect(denied.data.error).toContain("has expired");

    // A new yes without an expiry opens it again.
    const again = await ok("PUT", "/api/forest-grants/muse", { scope: { kind: "all" } });
    expect(again.grant.expiresAt).toBeUndefined();
    expect(new ForestReadGrants(ctx.db).canRead("muse", { path: "01-xltm/index.md" })).toBe(true);
  });

  it("answers an agent's request: declining keeps memory closed and reopening lets the agent ask once more", async () => {
    const store = () => new ForestReadGrants(ctx.db), page = { path: "01-xltm/index.md" };

    // An agent asks; nothing is allowed while the request waits.
    expect(store().requestPrompt("muse", { agentName: "Muse" })).toEqual({ show: true, state: "asked" });
    expect((await ok("GET", "/api/forest-grants")).prompts).toMatchObject([{ agentId: "muse", agentName: "Muse", state: "asked" }]);
    expect(store().canRead("muse", page)).toBe(false);

    // The user says no: memory stays closed and the agent is not asked again by itself.
    const declined = await ok("POST", "/api/forest-grants/muse/decline");
    expect(declined.prompt).toMatchObject({ agentId: "muse", agentName: "Muse", state: "declined" });
    expect(declined.prompts).toMatchObject([{ agentId: "muse", state: "declined" }]);
    expect(store().canRead("muse", page)).toBe(false);
    expect(store().requestPrompt("muse", { agentName: "Muse" })).toMatchObject({ show: false, state: "declined", blockedBy: "declined" });

    // Reopening clears the answer, so the agent asks once more.
    const reopened = await ok("POST", "/api/forest-grants/muse/reopen");
    expect(reopened.reopened).toBe(true);
    expect(reopened.prompts).toEqual([]);
    expect(store().requestPrompt("muse", { agentName: "Muse" })).toEqual({ show: true, state: "asked" });

    // An explicit yes clears the request, keeps the name the agent gave, and lets it read.
    const granted = await ok("PUT", "/api/forest-grants/muse", { scope: { kind: "all" } });
    expect(granted.grants.find((grant: { agentId: string }) => grant.agentId === "muse")).toMatchObject({ agentName: "Muse", enabled: true });
    expect(granted.prompts).toEqual([]);
    expect(store().canRead("muse", page)).toBe(true);

    // Saying no to an agent that already had a grant revokes that grant as well.
    const no = await ok("POST", "/api/forest-grants/muse/decline");
    expect(no.prompt).toMatchObject({ agentId: "muse", agentName: "Muse", state: "declined" });
    expect(no.grants.find((grant: { agentId: string }) => grant.agentId === "muse")).toMatchObject({ enabled: false });
    expect(no.grants.find((grant: { agentId: string }) => grant.agentId === "muse").revokedAt).toEqual(expect.any(String));
    expect(store().canRead("muse", page)).toBe(false);

    // Nothing to reopen for an agent that never asked, and nothing to decline either.
    expect((await ok("POST", "/api/forest-grants/nobody/reopen")).reopened).toBe(false);
    expect((await call("POST", "/api/forest-grants/nobody/decline")).status).toBe(404);
  });

  it("revokes every grant at once", async () => {
    await ok("PUT", "/api/forest-grants/pickle", { scope: { kind: "all" } });
    await ok("PUT", "/api/forest-grants/muse", { scope: { kind: "tags", tags: ["work"] } });
    const all = await ok("POST", "/api/forest-grants/revoke-all");
    expect(all.revoked).toBe(2);
    expect(all.grants.every((grant: { enabled: boolean; revokedAt?: string }) => !grant.enabled && grant.revokedAt)).toBe(true);
    expect(new ForestReadGrants(ctx.db).canRead("pickle", { path: "01-xltm/index.md" })).toBe(false);
    expect((await ok("POST", "/api/forest-grants/revoke-all")).revoked).toBe(0);
    for (const agentId of ["pickle", "muse"]) expect((await call("POST", `/api/forest-grants/${agentId}/enable`)).status).toBe(409);
  });

  it("records every change in the audit log as the user's settings_change, naming the agent and scope", async () => {
    await ok("PUT", "/api/forest-grants/pickle", { scope: { kind: "folders", folders: ["02-ltm/projects"] }, mode: "propose", agentName: "Pickle" });
    await ok("POST", "/api/forest-grants/pickle/disable");
    await ok("POST", "/api/forest-grants/pickle/enable");
    await ok("POST", "/api/forest-grants/pickle/revoke");
    await ok("POST", "/api/forest-grants/revoke-all");
    await ok("PUT", "/api/forest-grants/muse", { scope: { kind: "all" } });
    await ok("POST", "/api/forest-grants/muse/disable");

    const entries = ctx.db.listAudit({ limit: 50 }).filter(({ action }) => action === "settings_change");
    expect(entries.length).toBeGreaterThanOrEqual(6);
    expect(entries.every(({ allowed, provenance, actor }) => allowed && provenance === "user_direct" && actor === "desktop_ui")).toBe(true);
    expect(entries.map(({ target }) => target)).toEqual(expect.arrayContaining([
      "let the agent Pickle read Memory Forest: folders 02-ltm/projects, propose",
      "switch off the Memory Forest permission of agent Pickle",
      "switch on the Memory Forest permission of agent Pickle",
      "revoke the Memory Forest permission of agent Pickle",
      "revoke the Memory Forest permission of every agent",
      "let the agent muse read Memory Forest: all pages, read-only",
      "switch off the Memory Forest permission of agent muse",
    ]));
  });
});

describe("off and on without a revoke", () => {
  it("switches on only what the user has looked at", async () => {
    const { grant } = await ok("PUT", "/api/forest-grants/pickle", { scope: { kind: "folders", folders: ["02-ltm"] } });
    const off = (await ok("POST", "/api/forest-grants/pickle/disable")).grants[0];
    expect(off).toMatchObject({ enabled: false, scope: grant.scope });
    // Another window makes it wider and switches it off again.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await ok("PUT", "/api/forest-grants/pickle", { scope: { kind: "all" } });
    const wider = (await ok("POST", "/api/forest-grants/pickle/disable")).grants[0];
    expect(await call("POST", "/api/forest-grants/pickle/enable", { seen: off.updatedAt })).toMatchObject({ status: 409, data: { error: expect.stringMatching(/^Stale/) } });
    expect(new ForestReadGrants(ctx.db).canRead("pickle", { path: "02-ltm/a.md" })).toBe(false);
    expect((await ok("POST", "/api/forest-grants/pickle/enable", { seen: wider.updatedAt })).grants[0]).toMatchObject({ enabled: true, scope: { kind: "all" } });
  });
});
