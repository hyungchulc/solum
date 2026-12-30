import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Team, type RetrievalAccessPolicy, type StoredRetrievalPolicy } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import type { TeamRbacStatus } from "./teamRbacRoutes.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;
let team: Team;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-team-rbac-api-"));
  ctx = await createSolumContext({ workspaceDir, port: 0, seedDemo: false });
  server = createSolumServer(ctx);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

async function call(method: string, route: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`http://127.0.0.1:${ctx.port}${route}`, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : undefined };
}

async function ok(method: string, route: string, body?: unknown, headers: Record<string, string> = {}): Promise<TeamRbacStatus> {
  const { status, data } = await call(method, route, body, headers);
  expect(status, JSON.stringify(data)).toBe(200);
  return data as TeamRbacStatus;
}

/** The header of the user's app that every write here needs. */
const ASKED = { "X-Solum-Request": "1" };

/** A team in this workspace with two people; no policy or key is stored yet. */
function setUpTeam() {
  team = Team.setUp(ctx.db, ctx.memoryHub);
  return { ceo: team.addPerson("Ceo"), intern: team.addPerson("Intern") };
}

const folderPolicy: RetrievalAccessPolicy = {
  roleHierarchy: ["guest", "member", "manager", "director", "ceo"],
  allow: [
    { minRole: "ceo" },
    { allowedGroups: ["marketing"], folders: ["02-ltm/marketing"] },
    { folders: ["02-ltm/public"] },
  ],
  explicitDeny: [
    { folders: ["02-ltm/finance/payroll", "02-ltm/hr/salaries"], allowedRoles: ["marketing_intern"] },
    { folders: ["02-ltm/finance/payroll", "02-ltm/hr/salaries"], allowedGroups: ["marketing"] },
  ],
};

const tagPolicy: RetrievalAccessPolicy = {
  allow: [
    { allowedRoles: ["ceo"] },
    { allowedGroups: ["marketing"], tags: ["marketing"] },
    { tags: ["public"] },
  ],
};

const ceoOnly: RetrievalAccessPolicy = { allow: [{ allowedRoles: ["ceo"] }] };

/** Every audit entry this feature has written, newest first. */
const rbacAudit = () => ctx.db.listAudit({ limit: 200 }).filter((entry) => /team (retrieval policy|role and group keys)/.test(entry.target));
const allAudit = () => ctx.db.listAudit({ limit: 200 });
const policyRows = () => ctx.db.sqlite.prepare("SELECT id, revision, active, policy, updated_at FROM team_rbac_policies ORDER BY id").all();
const membershipRows = () => ctx.db.sqlite.prepare("SELECT person_id, roles, groups, updated_at FROM team_rbac_people ORDER BY person_id").all();
const teamTables = () => ctx.db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'team_%' ORDER BY name").all().map(({ name }) => name as string);
/** Memberships without their timestamps, ordered by person id, for exact comparisons. */
const membershipsOf = (status: { memberships: { personId: string; roles: string[]; groups: string[] }[] }) =>
  status.memberships.map(({ personId, roles, groups }) => ({ personId, roles, groups })).sort((a, b) => a.personId.localeCompare(b.personId));
const policyOf = (status: { policies: StoredRetrievalPolicy[] }, id: string) => status.policies.find((entry) => entry.id === id);

describe("team RBAC API in a personal workspace (no team)", () => {
  it("answers the safe empty status on GET, creates no team tables and writes no audit", async () => {
    const before = await ok("GET", "/api/team/rbac");
    expect(before).toEqual({ teamEnabled: false, policy: null, policies: [], memberships: [] });
    expect(teamTables()).toEqual([]);
    expect(allAudit()).toEqual([]);
    // Reading again is the same and still changes nothing.
    expect(await ok("GET", "/api/team/rbac")).toEqual(before);
    expect(teamTables()).toEqual([]);
    expect(allAudit()).toEqual([]);
  });

  it("refuses every write with 409 (and 403 without the header) and leaves the workspace without team tables", async () => {
    const person = "some-person";
    expect((await call("PUT", "/api/team/rbac/policy", { id: "p", policy: tagPolicy }, ASKED)).status).toBe(409);
    expect((await call("POST", "/api/team/rbac/policy/active", { id: "p", active: true }, ASKED)).status).toBe(409);
    expect((await call("DELETE", "/api/team/rbac/policy/p", undefined, ASKED)).status).toBe(409);
    expect((await call("PUT", `/api/team/rbac/memberships/${person}`, { roles: ["ceo"], groups: [] }, ASKED)).status).toBe(409);
    expect((await call("DELETE", `/api/team/rbac/memberships/${person}`, undefined, ASKED)).status).toBe(409);
    // Without the header the request is refused before anything else is looked at.
    expect((await call("PUT", "/api/team/rbac/policy", { id: "p", policy: tagPolicy })).status).toBe(403);
    expect((await call("DELETE", "/api/team/rbac/policy/p")).status).toBe(403);
    expect(teamTables()).toEqual([]);
    expect(allAudit()).toEqual([]);
    expect(await ok("GET", "/api/team/rbac")).toEqual({ teamEnabled: false, policy: null, policies: [], memberships: [] });
  });
});

describe("team RBAC API on a team workspace", () => {
  it("GET reads the active policy, every stored policy and each person's keys without writing or auditing", async () => {
    const { ceo, intern } = setUpTeam();
    expect(await ok("GET", "/api/team/rbac")).toEqual({ teamEnabled: true, policy: null, policies: [], memberships: [] });
    expect(allAudit()).toEqual([]);

    await ok("PUT", "/api/team/rbac/policy", { id: "company-2026", policy: folderPolicy }, ASKED);
    await ok("PUT", "/api/team/rbac/policy", { id: "other-policy", policy: ceoOnly }, ASKED);
    await ok("PUT", `/api/team/rbac/memberships/${ceo}`, { roles: ["CEO"], groups: ["Executive"] }, ASKED);
    await ok("PUT", `/api/team/rbac/memberships/${intern}`, { roles: ["marketing_intern"], groups: ["marketing"] }, ASKED);

    const status = await ok("GET", "/api/team/rbac");
    expect(status.teamEnabled).toBe(true);
    expect(status.policy).toMatchObject({ id: "other-policy", revision: 1, active: true, policy: ceoOnly });
    expect(status.policies.map(({ id, revision, active }) => ({ id, revision, active }))).toEqual([
      { id: "company-2026", revision: 1, active: false },
      { id: "other-policy", revision: 1, active: true },
    ]);
    expect(membershipsOf(status)).toEqual([
      { personId: ceo, roles: ["ceo"], groups: ["executive"] },
      { personId: intern, roles: ["marketing_intern"], groups: ["marketing"] },
    ].sort((a, b) => a.personId.localeCompare(b.personId)));
    expect(status.memberships.every(({ updatedAt }) => !Number.isNaN(Date.parse(updatedAt)))).toBe(true);

    // Reading is not a change: the same answer, no audit entry, and the stored rows are untouched.
    const audits = rbacAudit().length, policies = policyRows(), memberships = membershipRows();
    expect(await ok("GET", "/api/team/rbac")).toEqual(status);
    expect(await ok("GET", "/api/team/rbac")).toEqual(status);
    expect(rbacAudit()).toHaveLength(audits);
    expect(policyRows()).toEqual(policies);
    expect(membershipRows()).toEqual(memberships);
  });

  it("refuses every write without the X-Solum-Request: 1 header with 403 and changes nothing", async () => {
    const { ceo } = setUpTeam();
    await ok("PUT", "/api/team/rbac/policy", { id: "company-2026", policy: folderPolicy }, ASKED);
    await ok("PUT", `/api/team/rbac/memberships/${ceo}`, { roles: ["ceo"], groups: ["executive"] }, ASKED);
    const before = await ok("GET", "/api/team/rbac");
    const audits = allAudit().length;

    const attempts: [string, string, unknown][] = [
      ["PUT", "/api/team/rbac/policy", { id: "another", policy: tagPolicy }],
      ["POST", "/api/team/rbac/policy/active", { id: "company-2026", active: false }],
      ["DELETE", "/api/team/rbac/policy/company-2026", undefined],
      ["PUT", `/api/team/rbac/memberships/${ceo}`, { roles: ["intern"], groups: [] }],
      ["DELETE", `/api/team/rbac/memberships/${ceo}`, undefined],
    ];
    for (const [method, route, body] of attempts) {
      const { status, data } = await call(method, route, body);
      expect(status, `${method} ${route}`).toBe(403);
      expect(data.error, `${method} ${route}`).toContain("X-Solum-Request: 1");
    }
    // Only the exact value "1" counts as the header.
    expect((await call("PUT", "/api/team/rbac/policy", { id: "another", policy: tagPolicy }, { "X-Solum-Request": "0" })).status).toBe(403);
    expect((await call("PUT", "/api/team/rbac/policy", { id: "another", policy: tagPolicy }, { "X-Solum-Request": "true" })).status).toBe(403);

    expect(await ok("GET", "/api/team/rbac")).toEqual(before);
    expect(allAudit()).toHaveLength(audits);
  });

  it("refuses a malformed policy, id or body with 400 before auditing or storing anything", async () => {
    setUpTeam();
    await ok("PUT", "/api/team/rbac/policy", { id: "company-2026", policy: folderPolicy }, ASKED);
    const before = await ok("GET", "/api/team/rbac");
    const audits = allAudit().length;

    const badPolicies: [string, unknown][] = [
      ["a string", "everything"],
      ["a list", []],
      ["no allow list", { explicitDeny: [] }],
      ["allow is not a list", { allow: "everything" }],
      ["an empty rule", { allow: [{}] }],
      ["an unknown policy key", { allow: [{ allowedRoles: ["ceo"] }], extra: true }],
      ["an unknown rule key", { allow: [{ roles: ["ceo"] }] }],
      ["an empty value list", { allow: [{ allowedRoles: [] }] }],
      ["minRole without a role hierarchy", { allow: [{ minRole: "ceo" }] }],
      ["a folder with a wildcard", { allow: [{ folders: ["02-ltm/*"] }] }],
      ["a traversal folder", { allow: [{ folders: ["../secret"] }] }],
      ["an empty tag", { allow: [{ tags: [""] }] }],
      ["a non-text role", { allow: [{ allowedRoles: [42] }] }],
    ];
    for (const [label, policy] of badPolicies) {
      const { status, data } = await call("PUT", "/api/team/rbac/policy", { id: "bad-policy", policy }, ASKED);
      expect(status, label).toBe(400);
      expect(typeof data.error, label).toBe("string");
    }

    const badBodies: [string, unknown][] = [
      ["no id", { policy: tagPolicy }],
      ["an empty id", { id: "", policy: tagPolicy }],
      ["a blank id", { id: "   ", policy: tagPolicy }],
      ["a control character in the id", { id: "bad\u0000id", policy: tagPolicy }],
      ["an id over 200 characters", { id: "x".repeat(201), policy: tagPolicy }],
      ["a non-text id", { id: 7, policy: tagPolicy }],
      ["no policy", { id: "bad-policy" }],
      ["an unknown body field", { id: "bad-policy", policy: tagPolicy, extra: true }],
    ];
    for (const [label, body] of badBodies) {
      const { status, data } = await call("PUT", "/api/team/rbac/policy", body, ASKED);
      expect(status, label).toBe(400);
      expect(typeof data.error, label).toBe("string");
    }

    expect(await ok("GET", "/api/team/rbac")).toEqual(before);
    expect(allAudit()).toHaveLength(audits);
    expect(policyOf(await ok("GET", "/api/team/rbac"), "bad-policy")).toBeUndefined();
  });

  it("refuses malformed membership keys (400) and unknown persons or policies (404) before auditing or storing", async () => {
    const { ceo } = setUpTeam();
    await ok("PUT", "/api/team/rbac/policy", { id: "company-2026", policy: folderPolicy }, ASKED);
    await ok("PUT", `/api/team/rbac/memberships/${ceo}`, { roles: ["ceo"], groups: ["executive"] }, ASKED);
    const before = await ok("GET", "/api/team/rbac");
    const audits = allAudit().length;

    const badBodies: [string, unknown][] = [
      ["no groups", { roles: ["ceo"] }],
      ["no roles", { groups: [] }],
      ["roles is not a list", { roles: "ceo", groups: [] }],
      ["a non-text role", { roles: [42], groups: [] }],
      ["a control character in a role", { roles: ["bad\u0000role"], groups: [] }],
      ["a role over 300 characters", { roles: ["x".repeat(301)], groups: [] }],
      ["a group over 300 characters", { roles: [], groups: ["x".repeat(301)] }],
      ["more than 200 roles", { roles: Array.from({ length: 201 }, (_, index) => `role${index}`), groups: [] }],
      ["an empty role key", { roles: ["  "], groups: [] }],
      ["an unknown body field", { roles: ["ceo"], groups: [], extra: true }],
    ];
    for (const [label, body] of badBodies) {
      const { status, data } = await call("PUT", `/api/team/rbac/memberships/${ceo}`, body, ASKED);
      expect(status, label).toBe(400);
      expect(typeof data.error, label).toBe("string");
    }

    // A person the team does not know.
    expect((await call("PUT", "/api/team/rbac/memberships/no-such-person", { roles: ["ceo"], groups: [] }, ASKED)).status).toBe(404);
    expect((await call("DELETE", "/api/team/rbac/memberships/no-such-person", undefined, ASKED)).status).toBe(404);
    // A policy that is not stored.
    expect((await call("POST", "/api/team/rbac/policy/active", { id: "no-such-policy", active: true }, ASKED)).status).toBe(404);
    expect((await call("DELETE", "/api/team/rbac/policy/no-such-policy", undefined, ASKED)).status).toBe(404);
    // Bad switches.
    expect((await call("POST", "/api/team/rbac/policy/active", { id: "company-2026", active: "yes" }, ASKED)).status).toBe(400);
    expect((await call("POST", "/api/team/rbac/policy/active", { active: true }, ASKED)).status).toBe(400);
    expect((await call("POST", "/api/team/rbac/policy/active", { id: "company-2026", active: true, extra: 1 }, ASKED)).status).toBe(400);

    expect(await ok("GET", "/api/team/rbac")).toEqual(before);
    expect(allAudit()).toHaveLength(audits);
  });

  it("saves a policy, raises its revision, switches policies active on and off, and deletes them (round trip)", async () => {
    setUpTeam();

    const first = await ok("PUT", "/api/team/rbac/policy", { id: "finance-rules", policy: folderPolicy }, ASKED);
    expect(first.policy).toMatchObject({ id: "finance-rules", revision: 1, active: true, policy: folderPolicy });
    expect(first.policies).toHaveLength(1);

    // Saving the same id again raises its revision.
    const second = await ok("PUT", "/api/team/rbac/policy", { id: "finance-rules", policy: tagPolicy }, ASKED);
    expect(second.policy).toMatchObject({ id: "finance-rules", revision: 2, active: true, policy: tagPolicy });
    expect(second.policies.map(({ id, revision }) => ({ id, revision }))).toEqual([{ id: "finance-rules", revision: 2 }]);

    // A second policy becomes the active one; the first stays, switched off.
    const third = await ok("PUT", "/api/team/rbac/policy", { id: "backup-rules", policy: ceoOnly }, ASKED);
    expect(third.policy).toMatchObject({ id: "backup-rules", revision: 1, active: true });
    expect(third.policies.map(({ id, active }) => ({ id, active }))).toEqual([
      { id: "backup-rules", active: true },
      { id: "finance-rules", active: false },
    ]);

    // Switching one on switches the other off; `active` missing means on.
    const switched = await ok("POST", "/api/team/rbac/policy/active", { id: "finance-rules" }, ASKED);
    expect(switched.policy).toMatchObject({ id: "finance-rules", revision: 2, active: true });
    expect(switched.policies.map(({ id, active }) => ({ id, active }))).toEqual([
      { id: "backup-rules", active: false },
      { id: "finance-rules", active: true },
    ]);

    // Switching off leaves no active policy and keeps both stored.
    const off = await ok("POST", "/api/team/rbac/policy/active", { id: "finance-rules", active: false }, ASKED);
    expect(off.policy).toBeNull();
    expect(off.policies.map(({ id, active }) => ({ id, active }))).toEqual([
      { id: "backup-rules", active: false },
      { id: "finance-rules", active: false },
    ]);

    const on = await ok("POST", "/api/team/rbac/policy/active", { id: "finance-rules", active: true }, ASKED);
    expect(on.policy).toMatchObject({ id: "finance-rules", active: true });

    // Deleting one removes only it; deleting it again is 404.
    const removed = await ok("DELETE", "/api/team/rbac/policy/finance-rules", undefined, ASKED);
    expect(removed.policy).toBeNull();
    expect(removed.policies.map(({ id }) => id)).toEqual(["backup-rules"]);
    expect((await call("DELETE", "/api/team/rbac/policy/finance-rules", undefined, ASKED)).status).toBe(404);

    // GET mirrors the last answer.
    expect(await ok("GET", "/api/team/rbac")).toEqual(removed);
  });

  it("saves, normalizes and removes each person's role and group keys (round trip)", async () => {
    const { ceo, intern } = setUpTeam();

    const saved = await ok("PUT", `/api/team/rbac/memberships/${ceo}`, { roles: [" CEO ", "ceo"], groups: ["Executive", "executive"] }, ASKED);
    expect(membershipsOf(saved)).toEqual([{ personId: ceo, roles: ["ceo"], groups: ["executive"] }]);
    expect(team.memberships(ceo)).toEqual({ roles: ["ceo"], groups: ["executive"] });

    const both = await ok("PUT", `/api/team/rbac/memberships/${intern}`, { roles: ["marketing_intern"], groups: ["marketing"] }, ASKED);
    expect(membershipsOf(both)).toEqual([
      { personId: ceo, roles: ["ceo"], groups: ["executive"] },
      { personId: intern, roles: ["marketing_intern"], groups: ["marketing"] },
    ].sort((a, b) => a.personId.localeCompare(b.personId)));

    // Updating one person leaves the other as it was.
    const updated = await ok("PUT", `/api/team/rbac/memberships/${ceo}`, { roles: ["ceo", "manager"], groups: [] }, ASKED);
    expect(membershipsOf(updated).find(({ personId }) => personId === ceo)).toEqual({ personId: ceo, roles: ["ceo", "manager"], groups: [] });
    expect(membershipsOf(updated).find(({ personId }) => personId === intern)).toEqual({ personId: intern, roles: ["marketing_intern"], groups: ["marketing"] });

    // DELETE removes the row of that person only.
    const removed = await ok("DELETE", `/api/team/rbac/memberships/${ceo}`, undefined, ASKED);
    expect(membershipsOf(removed)).toEqual([{ personId: intern, roles: ["marketing_intern"], groups: ["marketing"] }]);
    expect(team.memberships(ceo)).toBeNull();

    // Deleting again is a 200 no-op with no new audit entry.
    const audits = allAudit().length;
    expect(await ok("DELETE", `/api/team/rbac/memberships/${ceo}`, undefined, ASKED)).toEqual(removed);
    expect(allAudit()).toHaveLength(audits);

    // Both lists empty also removes the mapping (as the store documents).
    await ok("PUT", `/api/team/rbac/memberships/${intern}`, { roles: ["marketing_intern", "intern"], groups: ["marketing"] }, ASKED);
    expect(membershipsOf(await ok("PUT", `/api/team/rbac/memberships/${intern}`, { roles: [], groups: [] }, ASKED))).toEqual([]);
    expect(team.memberships(intern)).toBeNull();
  });

  it("audits each change as the user's own settings change with only the policy id and revision or the person id", async () => {
    const { ceo } = setUpTeam();

    const saved = await ok("PUT", "/api/team/rbac/policy", { id: "secret-policy", policy: folderPolicy }, ASKED);
    expect(saved.policy).toMatchObject({ id: "secret-policy", revision: 1 });
    expect(rbacAudit()[0]).toMatchObject({
      allowed: true, action: "settings_change", provenance: "user_direct", actor: "desktop_ui",
      target: "save the team retrieval policy secret-policy (revision 1)",
    });

    await ok("PUT", "/api/team/rbac/policy", { id: "secret-policy", policy: tagPolicy }, ASKED);
    expect(rbacAudit()[0]?.target).toBe("save the team retrieval policy secret-policy (revision 2)");

    await ok("POST", "/api/team/rbac/policy/active", { id: "secret-policy", active: false }, ASKED);
    expect(rbacAudit()[0]?.target).toBe("switch off the team retrieval policy secret-policy");

    await ok("POST", "/api/team/rbac/policy/active", { id: "secret-policy", active: true }, ASKED);
    expect(rbacAudit()[0]?.target).toBe("switch on the team retrieval policy secret-policy");

    await ok("PUT", `/api/team/rbac/memberships/${ceo}`, { roles: ["ceo", "marketing_intern"], groups: ["marketing"] }, ASKED);
    expect(rbacAudit()[0]?.target).toBe(`save the team role and group keys of person ${ceo}`);

    await ok("DELETE", `/api/team/rbac/memberships/${ceo}`, undefined, ASKED);
    expect(rbacAudit()[0]?.target).toBe(`remove the team role and group keys of person ${ceo}`);

    await ok("DELETE", "/api/team/rbac/policy/secret-policy", undefined, ASKED);
    expect(rbacAudit()[0]?.target).toBe("remove the team retrieval policy secret-policy");

    const entries = rbacAudit();
    expect(entries).toHaveLength(7);
    for (const entry of entries) {
      expect(entry).toMatchObject({ allowed: true, action: "settings_change", provenance: "user_direct", actor: "desktop_ui" });
      // Never the policy document or the role and group key values — only ids, the revision and fixed words.
      const text = JSON.stringify(entry);
      for (const word of ["payroll", "salaries", "marketing_intern", "allowedGroups", "explicitDeny", "02-ltm", "roleHierarchy"]) {
        expect(text, entry.target).not.toContain(word);
      }
    }
    // The first entry has the policy id and the revision, and nothing else that is the policy.
    expect(entries.at(-1)?.target).toBe("save the team retrieval policy secret-policy (revision 1)");
  });

  it("sits behind the same local boundary as every other route and answers only its methods", async () => {
    const { ceo } = setUpTeam();
    await ok("PUT", "/api/team/rbac/policy", { id: "company-2026", policy: folderPolicy }, ASKED);
    await ok("PUT", `/api/team/rbac/memberships/${ceo}`, { roles: ["ceo"], groups: ["executive"] }, ASKED);
    const before = await ok("GET", "/api/team/rbac");
    const audits = allAudit().length;
    const evil = { Origin: "https://evil.example" }, elsewhere = { "X-Solum-Workspace": "another-workspace" };

    // Another website's Origin is 403 on the read and on every write.
    expect((await call("GET", "/api/team/rbac", undefined, evil)).status).toBe(403);
    expect((await call("PUT", "/api/team/rbac/policy", { id: "another", policy: tagPolicy }, { ...ASKED, ...evil })).status).toBe(403);
    expect((await call("POST", "/api/team/rbac/policy/active", { id: "company-2026", active: false }, { ...ASKED, ...evil })).status).toBe(403);
    expect((await call("DELETE", "/api/team/rbac/policy/company-2026", undefined, { ...ASKED, ...evil })).status).toBe(403);
    expect((await call("PUT", `/api/team/rbac/memberships/${ceo}`, { roles: ["intern"], groups: [] }, { ...ASKED, ...evil })).status).toBe(403);
    expect((await call("DELETE", `/api/team/rbac/memberships/${ceo}`, undefined, { ...ASKED, ...evil })).status).toBe(403);
    // Another workspace is 409 on the read and on every write.
    expect((await call("GET", "/api/team/rbac", undefined, elsewhere)).status).toBe(409);
    expect((await call("PUT", "/api/team/rbac/policy", { id: "another", policy: tagPolicy }, { ...ASKED, ...elsewhere })).status).toBe(409);
    expect((await call("POST", "/api/team/rbac/policy/active", { id: "company-2026", active: false }, { ...ASKED, ...elsewhere })).status).toBe(409);
    expect((await call("DELETE", "/api/team/rbac/policy/company-2026", undefined, { ...ASKED, ...elsewhere })).status).toBe(409);
    expect((await call("PUT", `/api/team/rbac/memberships/${ceo}`, { roles: ["intern"], groups: [] }, { ...ASKED, ...elsewhere })).status).toBe(409);
    expect((await call("DELETE", `/api/team/rbac/memberships/${ceo}`, undefined, { ...ASKED, ...elsewhere })).status).toBe(409);
    expect(await ok("GET", "/api/team/rbac")).toEqual(before);
    expect(allAudit()).toHaveLength(audits);

    // Only the methods the routes take.
    for (const [method, route] of [
      ["POST", "/api/team/rbac"], ["DELETE", "/api/team/rbac"], ["GET", "/api/team/rbac/policy"],
      ["PATCH", "/api/team/rbac/policy"], ["GET", "/api/team/rbac/policy/active"], ["PUT", "/api/team/rbac/policy/active"],
      ["POST", "/api/team/rbac/policy/company-2026"], ["GET", `/api/team/rbac/memberships/${ceo}`], ["POST", `/api/team/rbac/memberships/${ceo}`],
    ] as [string, string][]) {
      expect((await call(method, route, method === "GET" || method === "DELETE" ? undefined : {}, ASKED)).status, `${method} ${route}`).toBe(405);
    }

    // This app's own origin with this workspace: the read and a write go through.
    const own = { Origin: "tauri://localhost", "X-Solum-Workspace": ctx.workspaceKey };
    expect((await call("GET", "/api/team/rbac", undefined, own)).status).toBe(200);
    const saved = await call("PUT", "/api/team/rbac/policy", { id: "own-origin", policy: ceoOnly }, { ...ASKED, ...own });
    expect(saved.status, JSON.stringify(saved.data)).toBe(200);
    expect(saved.data.policy).toMatchObject({ id: "own-origin", revision: 1, active: true });

    // While the workspace waits for a recovery choice none of these routes runs and nothing changes.
    const afterSave = policyRows(), auditsAfterSave = allAudit().length;
    ctx.recoveryOnly = true;
    try {
      expect((await call("GET", "/api/team/rbac")).status).toBe(503);
      expect((await call("PUT", "/api/team/rbac/policy", { id: "during-recovery", policy: tagPolicy }, ASKED)).status).toBe(503);
      expect((await call("POST", "/api/team/rbac/policy/active", { id: "own-origin", active: false }, ASKED)).status).toBe(503);
      expect((await call("DELETE", "/api/team/rbac/memberships/whatever", undefined, ASKED)).status).toBe(503);
    } finally {
      ctx.recoveryOnly = false;
    }
    expect(policyRows()).toEqual(afterSave);
    expect(allAudit()).toHaveLength(auditsAfterSave);
  });
});
