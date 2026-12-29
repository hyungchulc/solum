import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";

let dir: string, ctx: SolumContext, server: http.Server;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "solum-permissions-"));
  ctx = await createSolumContext({ workspaceDir: path.join(dir, "workspace"), port: 0 });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(dir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: await response.json() as any };
}

const files = { subject: { kind: "mcp_server", id: "files" }, capability: "read_files", target: "/Users/me/Notes" };

describe("permissions center API", () => {
  it("lists nothing first, then a standing grant and its audit entry", async () => {
    expect((await call("GET", "/api/permissions")).data).toEqual({ grants: [], audit: [] });
    const decided = await call("POST", "/api/permissions/decide", { ...files, choice: "always_allow" });
    expect(decided.status).toBe(200);
    expect(decided.data.grant).toMatchObject({
      subject: files.subject, capability: "read_files", scope: "/Users/me/Notes", mode: "always", useCount: 0,
    });
    const listed = await call("GET", "/api/permissions");
    expect(listed.data.grants).toEqual([decided.data.grant]);
    expect(listed.data.audit).toMatchObject([{ event: "granted", mode: "always", decision: "allow", actor: "desktop_ui", grantId: decided.data.grant.id }]);
    // The user's decision itself is recorded in the security audit as a settings change.
    expect(ctx.db.listAudit({ limit: 1 })[0]).toMatchObject({ action: "settings_change", provenance: "user_direct", allowed: true, actor: "desktop_ui" });
  });

  it("filters grants by subject and capability in the query, but requires the subject pair together", async () => {
    await call("POST", "/api/permissions/decide", { ...files, choice: "always_allow", scope: "/Users/me" });
    await call("POST", "/api/permissions/decide", { subject: { kind: "skill", id: "summarize" }, capability: "network", target: "example.com", choice: "deny", scope: "*" });
    await call("POST", "/api/permissions/decide", { ...files, capability: "write_files", target: "/Users/me/Notes/out.md", choice: "allow_once" });
    const bySubject = await call("GET", "/api/permissions?subjectKind=mcp_server&subjectId=files");
    expect(bySubject.data.grants).toHaveLength(2);
    expect(bySubject.data.grants.every((grant: any) => grant.subject.id === "files")).toBe(true);
    const byCapability = await call("GET", "/api/permissions?capability=network");
    expect(byCapability.data.grants).toMatchObject([{ subject: { kind: "skill", id: "summarize" }, capability: "network", scope: "*", mode: "deny" }]);
    expect((await call("GET", "/api/permissions?subjectKind=mcp_server")).status).toBe(400);
    expect((await call("GET", "/api/permissions?capability=teleport")).status).toBe(400);
  });

  it("keeps allow-once exact and a repeated answer idempotent", async () => {
    const once = await call("POST", "/api/permissions/decide", { ...files, choice: "allow_once" });
    expect(once.data.grant).toMatchObject({ scope: "/Users/me/Notes", mode: "once" });
    const again = await call("POST", "/api/permissions/decide", { ...files, choice: "allow_once" });
    expect(again.data.grant.id).toBe(once.data.grant.id);
    expect((await call("GET", "/api/permissions")).data.grants).toHaveLength(1);
  });

  it("applies the store's rules to scopes and outside actions before changing anything", async () => {
    expect((await call("POST", "/api/permissions/decide", { ...files, choice: "always_allow", scope: "/Users/other" })).status).toBe(400);
    const outside = { subject: { kind: "agent", id: "mailer" }, capability: "send_messages", target: "email:amy@example.com" };
    expect((await call("POST", "/api/permissions/decide", { ...outside, choice: "always_allow", scope: "*" })).status).toBe(400);
    expect((await call("POST", "/api/permissions/decide", { ...outside, choice: "always_allow" })).data.grant).toMatchObject({ scope: "email:amy@example.com", mode: "always" });
    expect((await call("GET", "/api/permissions")).data.grants).toHaveLength(1);
  });

  it("refuses a malformed request with 400 and writes neither a grant nor audit", async () => {
    for (const body of [
      { ...files, capability: "teleport", choice: "always_allow" },
      { ...files, subject: { kind: "toaster", id: "x" }, choice: "always_allow" },
      { ...files, subject: "files", choice: "always_allow" },
      { ...files, target: "", choice: "always_allow" },
      { ...files, choice: "maybe" },
      { ...files },
    ]) {
      expect((await call("POST", "/api/permissions/decide", body)).status).toBe(400);
    }
    expect((await call("GET", "/api/permissions")).data).toEqual({ grants: [], audit: [] });
  });

  it("revokes one grant and resets all of them, with audit entries", async () => {
    const one = (await call("POST", "/api/permissions/decide", { ...files, choice: "always_allow" })).data.grant;
    await call("POST", "/api/permissions/decide", { ...files, capability: "write_files", target: "/Users/me/Notes/out.md", choice: "deny", scope: "*" });
    expect((await call("DELETE", `/api/permissions/${one.id}`)).data).toEqual({ removed: true });
    expect((await call("DELETE", `/api/permissions/${one.id}`)).status).toBe(404);
    expect((await call("GET", "/api/permissions")).data.grants).toMatchObject([{ capability: "write_files", mode: "deny" }]);
    expect((await call("POST", "/api/permissions/reset")).data).toEqual({ removed: 1 });
    expect((await call("GET", "/api/permissions")).data.grants).toEqual([]);
    const events = (await call("GET", "/api/permissions")).data.audit.map((entry: any) => entry.event);
    expect(events).toEqual(["reset", "revoked", "granted", "granted"]);
  });

  it("does not let another website grant itself permissions", async () => {
    const body = { ...files, choice: "always_allow" };
    expect((await call("POST", "/api/permissions/decide", body, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await call("POST", "/api/permissions/decide", body, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    expect((await call("GET", "/api/permissions")).data.grants).toEqual([]);
  });
});
