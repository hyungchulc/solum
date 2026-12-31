import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { RETRIEVAL_RBAC_REASONS, Team, type Access, type RetrievalAccessPolicy, type RetrievalPrincipal, type StoredRetrievalPolicy } from "@solum/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { MANAGED_HTTP_HEADER, MANAGED_NONCE_HEADER, managedHttpVerifier } from "./managedLaunch.js";
import { MEMBER_SESSION_HEADER, teamMemberSessions, type TeamRbacEvaluation, type TeamRbacStatus, type TeamSearchResult } from "./teamRbacRoutes.js";

let workspaceDir: string;
let ctx: SolumContext;
let server: http.Server;
let port: number;
/** The synthetic managed-verifier fixture: the production verifier driven with a fixed test challenge; no production bypass. */
let challenge: string;
let token: string;
let team: Team;

beforeEach(async () => {
  workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-team-rbac-api-"));
  ctx = await createSolumContext({ workspaceDir, port: 0, seedDemo: false });
  challenge = randomBytes(32).toString("hex");
  token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
  server = createSolumServer(ctx, http.createServer(), managedHttpVerifier(Buffer.from(challenge)));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  ctx.db.close();
  await rm(workspaceDir, { recursive: true, force: true });
});

/** One raw HTTP request on a given port and agent; the caller controls every header, including the managed proof. */
async function send(port: number, method: string, route: string, body?: unknown, headers: Record<string, string | undefined> = {}, agent?: http.Agent) {
  const text = body === undefined ? undefined : JSON.stringify(body);
  const fields = Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined)) as Record<string, string>;
  return new Promise<{ status: number; data: any }>((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: route, agent, headers: {
      ...(body !== undefined && { "Content-Type": "application/json" }), ...fields,
      ...(text !== undefined && { "Content-Length": String(Buffer.byteLength(text)) }),
    } }, (res) => {
      let raw = ""; res.on("data", (chunk) => raw += chunk);
      res.on("end", () => resolve({ status: res.statusCode!, data: raw ? JSON.parse(raw) : undefined }));
    });
    req.on("error", reject); req.end(text);
  });
}

/** An owner-managed request: the one-shot proof on the socket, then the call with the managed capability and exact workspace headers. */
async function call(method: string, route: string, body?: unknown, headers: Record<string, string | undefined> = {}) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const proof = await send(port, "GET", "/api/managed-proof", undefined, { [MANAGED_NONCE_HEADER]: randomBytes(32).toString("hex") }, agent);
    expect(proof.status).toBe(204);
    const merged = { "X-Solum-Workspace": ctx.workspaceKey, ...headers, [MANAGED_HTTP_HEADER]: token };
    return await send(port, method, route, body, merged, agent);
  } finally { agent.destroy(); }
}

/** A call on the managed server without its proof or capability header: the gate refuses it with 401 before dispatch. */
async function unprovenCall(method: string, route: string, body?: unknown, headers: Record<string, string | undefined> = {}) {
  const agent = new http.Agent({ keepAlive: false });
  try { return await send(port, method, route, body, headers, agent); } finally { agent.destroy(); }
}

async function ok(method: string, route: string, body?: unknown, headers: Record<string, string | undefined> = ASKED): Promise<TeamRbacStatus> {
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
    expect((await call("GET", "/api/team/rbac", undefined, { ...ASKED, ...own })).status).toBe(200);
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

describe("team RBAC reads on a legacy team workspace (#159 Slice 9)", () => {
  /** A team made before #159: team_people and the older team_log (no policy columns), no team_rbac_* tables. */
  function setUpLegacyTeam() {
    ctx.db.sqlite.exec(`
      CREATE TABLE team_people (id TEXT PRIMARY KEY, name TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
      CREATE TABLE team_log (id TEXT PRIMARY KEY, at TEXT NOT NULL, person_id TEXT, channel TEXT NOT NULL, agent TEXT, held INTEGER NOT NULL DEFAULT 0, model TEXT, tools TEXT NOT NULL DEFAULT '[]');
    `);
    const at = new Date().toISOString();
    ctx.db.sqlite.prepare("INSERT INTO team_people VALUES (?, ?, 1, ?)").run("p-legacy", "Legacy Ceo", at);
    ctx.db.sqlite.prepare("INSERT INTO team_log (id, at, person_id, channel, agent, held, model, tools) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("log-legacy", at, "p-legacy", "slack", null, 0, null, "[]");
  }
  /** Everything a read must leave byte-for-byte as it was: the whole schema, team_log's columns, the rows and the audit log. */
  const snapshot = () => ({
    schema: ctx.db.sqlite.prepare("SELECT type, name, sql FROM sqlite_schema ORDER BY type, name").all(),
    logColumns: (ctx.db.sqlite.prepare("SELECT name FROM pragma_table_info('team_log') ORDER BY cid").all() as { name: string }[]).map(({ name }) => name),
    people: ctx.db.sqlite.prepare("SELECT * FROM team_people ORDER BY id").all(),
    logs: ctx.db.sqlite.prepare("SELECT * FROM team_log ORDER BY id").all(),
    audit: allAudit().length,
  });

  it("GET reads a legacy team without installing any #159 table or column, answering an empty policy and keys", async () => {
    setUpLegacyTeam();
    // One read first settles any lazy table of the app before the schema is compared.
    expect(await ok("GET", "/api/team/rbac")).toEqual({ teamEnabled: true, policy: null, policies: [], memberships: [] });
    const before = snapshot();

    for (let n = 0; n < 2; n++) {
      expect(await ok("GET", "/api/team/rbac")).toEqual({ teamEnabled: true, policy: null, policies: [], memberships: [] });
    }
    // Nothing was installed or written: the same sqlite_schema, team_log without policy columns, no RBAC table, the same rows.
    expect(snapshot()).toEqual(before);
    expect(teamTables().some((name) => name.startsWith("team_rbac"))).toBe(false);
    expect(snapshot().logColumns).not.toContain("policy_id");
    expect(snapshot().logColumns).not.toContain("policy_revision");
    expect(allAudit()).toEqual([]);
  });

  it("evaluate reads the stored policy and personId on a legacy team with no DDL, write or audit entry, while writes still install", async () => {
    setUpLegacyTeam();
    const items = [
      { id: "public", path: "02-ltm/public/launch.md", tags: ["public"] },
      { id: "payroll", path: "02-ltm/finance/payroll/2026.md", tags: ["payroll"] },
    ];
    const evaluate = async (body: unknown): Promise<TeamRbacEvaluation> => {
      const { status, data } = await call("POST", "/api/team/rbac/evaluate", body, ASKED);
      expect(status, JSON.stringify(data)).toBe(200);
      return data as TeamRbacEvaluation;
    };
    const principal: RetrievalPrincipal = { id: "u-ceo", roles: ["ceo"], groups: [] };
    // One dry run first settles any lazy table of the app before the schema is compared.
    expect((await evaluate({ principal, items })).policySource).toBe("none");
    const before = snapshot();

    // No #159 tables and no stored policy: the stored-policy read is "none" and the legacy person reads with no keys.
    expect(await evaluate({ principal, items })).toEqual({
      results: [
        { id: "public", allowed: true, reason: "Allowed: no retrieval policy is in effect." },
        { id: "payroll", allowed: true, reason: "Allowed: no retrieval policy is in effect." },
      ],
      allowedCount: 2, deniedCount: 0, policySource: "none",
    });
    const byPerson = await evaluate({ personId: "p-legacy", items });
    expect(byPerson.policySource).toBe("none");
    expect(byPerson.allowedCount).toBe(2);
    // A provided policy with the legacy person's absent keys: empty principal, everything denied (fail-closed), no install.
    const provided = await evaluate({ policy: ceoOnly, personId: "p-legacy", items });
    expect(provided.policySource).toBe("provided");
    expect(provided.allowedCount).toBe(0);
    expect(provided.results.every(({ allowed, reason }) => !allowed && reason === RETRIEVAL_RBAC_REASONS.invalidPrincipal)).toBe(true);
    // A provided policy and principal evaluates without any team read; an unknown person is 404.
    expect((await evaluate({ policy: ceoOnly, principal, items })).allowedCount).toBe(2);
    expect((await call("POST", "/api/team/rbac/evaluate", { personId: "no-such-person", items }, ASKED)).status).toBe(404);

    // The reads installed nothing and wrote nothing: the very same schema, team_log columns, rows and audit log.
    expect(snapshot()).toEqual(before);
    expect(teamTables().some((name) => name.startsWith("team_rbac"))).toBe(false);
    expect(snapshot().logColumns).not.toContain("policy_id");
    expect(snapshot().logColumns).not.toContain("policy_revision");
    expect(allAudit()).toEqual([]);

    // A write on the same legacy team still installs the #159 schema as before and stores the policy.
    const saved = await ok("PUT", "/api/team/rbac/policy", { id: "company-2026", policy: ceoOnly }, ASKED);
    expect(saved.policy).toMatchObject({ id: "company-2026", revision: 1, active: true, policy: ceoOnly });
    expect(teamTables()).toContain("team_rbac_policies");
  });

  it("refuses an unproven search-as preview on a legacy team without opening a question or installing any #159 schema", async () => {
    setUpLegacyTeam();
    const before = snapshot();
    const plain = createSolumServer(ctx);
    await new Promise<void>((resolve) => plain.listen(0, "127.0.0.1", resolve));
    const plainPort = (plain.address() as AddressInfo).port;
    try {
      const attempt = await send(plainPort, "POST", "/api/team/search", { personId: "p-legacy", query: "plan" }, { ...ASKED, "X-Solum-Workspace": ctx.workspaceKey });
      expect(attempt.status).toBe(403);
    } finally {
      plain.closeAllConnections();
      await new Promise<void>((resolve) => plain.close(() => resolve()));
      ctx.port = port;
    }
    // No log row, no audit entry, no policy column and no RBAC table: the refusal happened before Team.of or any read.
    expect(snapshot()).toEqual(before);
    expect(snapshot().logColumns).not.toContain("policy_id");
    expect(snapshot().logColumns).not.toContain("policy_revision");
    expect(teamTables().some((name) => name.startsWith("team_rbac"))).toBe(false);
  });
});

describe("team RBAC dry-run evaluation (POST /api/team/rbac/evaluate)", () => {
  const EVAL = "/api/team/rbac/evaluate";
  const ceo: RetrievalPrincipal = { id: "u-ceo", roles: ["ceo"], groups: ["executive"] };
  const intern: RetrievalPrincipal = { id: "u-intern", roles: ["marketing_intern"], groups: ["marketing"] };
  /** Five pages in the folders `folderPolicy` speaks about, in a fixed order. */
  const pages = [
    { id: "page:memory:02-ltm/finance/payroll/2026.md", path: "02-ltm/finance/payroll/2026.md", tags: ["payroll"] },
    { id: "page:memory:02-ltm/finance/budget.md", path: "02-ltm/finance/budget.md", tags: ["finance"] },
    { id: "page:memory:02-ltm/hr/salaries/severance.md", path: "02-ltm/hr/salaries/severance.md", tags: ["hr-confidential"] },
    { id: "page:memory:02-ltm/marketing/campaign.md", path: "02-ltm/marketing/campaign.md", tags: ["marketing"] },
    { id: "page:memory:02-ltm/public/launch.md", path: "02-ltm/public/launch.md", tags: ["public"] },
  ];
  async function evaluateOk(body: unknown, headers: Record<string, string> = ASKED): Promise<TeamRbacEvaluation> {
    const { status, data } = await call("POST", EVAL, body, headers);
    expect(status, JSON.stringify(data)).toBe(200);
    return data as TeamRbacEvaluation;
  }

  it("dry-runs the CEO and the marketing intern against a provided policy, deciding each item by its path and tags", async () => {
    // Pure simulation: no team, no policy stored, no tables made.
    const ceoRun = await evaluateOk({ policy: folderPolicy, principal: ceo, items: pages });
    expect(ceoRun.policySource).toBe("provided");
    expect(ceoRun.results).toEqual([
      { id: pages[0]!.id, allowed: true, reason: "Allowed: matched allow rule 0." },
      { id: pages[1]!.id, allowed: true, reason: "Allowed: matched allow rule 0." },
      { id: pages[2]!.id, allowed: true, reason: "Allowed: matched allow rule 0." },
      { id: pages[3]!.id, allowed: true, reason: "Allowed: matched allow rule 0." },
      { id: pages[4]!.id, allowed: true, reason: "Allowed: matched allow rule 0." },
    ]);
    expect(ceoRun.allowedCount).toBe(5);
    expect(ceoRun.deniedCount).toBe(0);

    const internRun = await evaluateOk({ policy: folderPolicy, principal: intern, items: pages });
    expect(internRun.policySource).toBe("provided");
    expect(internRun.results).toEqual([
      // The payroll and salary pages are held back by the explicit deny rules of the intern's role and group.
      { id: pages[0]!.id, allowed: false, reason: "Denied: matched explicit deny rule 0." },
      { id: pages[1]!.id, allowed: false, reason: "Denied: no allow rule matched." },
      { id: pages[2]!.id, allowed: false, reason: "Denied: matched explicit deny rule 0." },
      // Marketing and public folders are allowed to the marketing group / everybody.
      { id: pages[3]!.id, allowed: true, reason: "Allowed: matched allow rule 1." },
      { id: pages[4]!.id, allowed: true, reason: "Allowed: matched allow rule 2." },
    ]);
    expect(internRun.allowedCount).toBe(2);
    expect(internRun.deniedCount).toBe(3);
    // Each decision is only the id the caller gave, the boolean and fixed wording: no title, path or text comes back.
    for (const result of internRun.results) expect(Object.keys(result).sort()).toEqual(["allowed", "id", "reason"]);
    expect(internRun.results.every(({ reason }) => /^(Allowed|Denied): /.test(reason))).toBe(true);
    expect(teamTables()).toEqual([]);
    expect(allAudit()).toEqual([]);
  });

  it("compares the active stored policy with a temporary policy for the same people, using their stored keys", async () => {
    const { ceo: ceoId, intern: internId } = setUpTeam();
    await ok("PUT", "/api/team/rbac/policy", { id: "company-2026", policy: folderPolicy }, ASKED);
    await ok("PUT", `/api/team/rbac/memberships/${ceoId}`, { roles: ["ceo"], groups: ["executive"] }, ASKED);
    await ok("PUT", `/api/team/rbac/memberships/${internId}`, { roles: ["marketing_intern"], groups: ["marketing"] }, ASKED);

    // Stored policy, personId only: the active folder policy with the intern's stored keys.
    const stored = await evaluateOk({ personId: internId, items: pages });
    expect(stored.policySource).toBe("stored");
    expect(stored.results.map(({ id, allowed }) => ({ id, allowed }))).toEqual([
      { id: pages[0]!.id, allowed: false }, { id: pages[1]!.id, allowed: false }, { id: pages[2]!.id, allowed: false },
      { id: pages[3]!.id, allowed: true }, { id: pages[4]!.id, allowed: true },
    ]);
    expect(stored.allowedCount).toBe(2);
    expect(stored.deniedCount).toBe(3);

    // `null` counts as left out, as on the other routes of the daemon: the stored policy is what is evaluated.
    const nullPolicy = await evaluateOk({ personId: internId, policy: null, items: pages });
    expect(nullPolicy.policySource).toBe("stored");
    expect(nullPolicy.allowedCount).toBe(2);

    // A temporary policy for the same intern (CEO only): nothing passes, though the stored one allows two pages.
    const temporary = await evaluateOk({ personId: internId, policy: ceoOnly, items: pages });
    expect(temporary.policySource).toBe("provided");
    expect(temporary.results.every(({ allowed, reason }) => !allowed && reason === "Denied: no allow rule matched.")).toBe(true);
    expect(temporary.allowedCount).toBe(0);
    expect(temporary.deniedCount).toBe(5);

    // The CEO's stored keys with the same temporary policy pass every page (allowedRoles ceo).
    const ceoTemporary = await evaluateOk({ personId: ceoId, policy: ceoOnly, items: pages });
    expect(ceoTemporary.policySource).toBe("provided");
    expect(ceoTemporary.allowedCount).toBe(5);
    expect(ceoTemporary.deniedCount).toBe(0);

    // Stored policy with a provided principal (the CEO's keys): every page passes by minRole ceo.
    const ceoStored = await evaluateOk({ principal: ceo, items: pages });
    expect(ceoStored.policySource).toBe("stored");
    expect(ceoStored.allowedCount).toBe(5);

    // A tag policy stored instead: the record and page items are decided by their tags.
    await ok("PUT", "/api/team/rbac/policy", { id: "company-tags", policy: tagPolicy }, ASKED);
    const tagged = await evaluateOk({ personId: internId, items: [
      { id: "record:r-payroll", tags: ["payroll"] },
      { id: "record:r-public", tags: ["#Public"] },
      { id: "page:memory:02-ltm/marketing/campaign.md", path: "02-ltm/marketing/campaign.md", tags: ["marketing"] },
      { id: "page:memory:untagged.md", path: "02-ltm/marketing/untagged.md", tags: [] },
      { id: "page:memory:unknown-tags.md", path: "02-ltm/marketing/unknown.md" },
    ] });
    expect(tagged.policySource).toBe("stored");
    expect(tagged.results).toEqual([
      { id: "record:r-payroll", allowed: false, reason: "Denied: no allow rule matched." },
      { id: "record:r-public", allowed: true, reason: "Allowed: matched allow rule 2." },
      { id: "page:memory:02-ltm/marketing/campaign.md", allowed: true, reason: "Allowed: matched allow rule 1." },
      // A page with no tags (`[]`) carries none: a tag rule does not match it.
      { id: "page:memory:untagged.md", allowed: false, reason: "Denied: no allow rule matched." },
      // Tags left out mean unknown: a policy that names tags keeps it back.
      { id: "page:memory:unknown-tags.md", allowed: false, reason: "Denied: the item lacks path or tags metadata that the policy needs." },
    ]);
    expect(tagged.allowedCount).toBe(2);
    expect(tagged.deniedCount).toBe(3);

    // The stored rows are the same after all these dry runs, and the policy still names the same revision.
    const status = await ok("GET", "/api/team/rbac");
    expect(status.policy).toMatchObject({ id: "company-tags", revision: 1, active: true });
    expect(status.policies.map(({ id }) => id)).toEqual(["company-2026", "company-tags"]);
  });

  it("reports policySource none when no policy is in effect and lets well-formed items pass, as a question without a gate", async () => {
    const { intern: internId } = setUpTeam();
    const noPolicy = await evaluateOk({ principal: intern, items: pages });
    expect(noPolicy.policySource).toBe("none");
    expect(noPolicy.results.map(({ id, allowed }) => ({ id, allowed }))).toEqual(pages.map(({ id }) => ({ id, allowed: true })));
    expect(noPolicy.results.every(({ reason }) => reason === "Allowed: no retrieval policy is in effect.")).toBe(true);
    expect(noPolicy.allowedCount).toBe(5);
    expect(noPolicy.deniedCount).toBe(0);

    // A stored policy that is switched off leaves no policy in effect.
    await ok("PUT", "/api/team/rbac/policy", { id: "company-2026", policy: folderPolicy }, ASKED);
    await ok("POST", "/api/team/rbac/policy/active", { id: "company-2026", active: false }, ASKED);
    const switchedOff = await evaluateOk({ personId: internId, items: pages });
    expect(switchedOff.policySource).toBe("none");
    expect(switchedOff.allowedCount).toBe(5);

    // Even without a policy, a candidate whose own metadata cannot be read is kept back (fail-closed).
    const malformed = await evaluateOk({ principal: intern, items: [
      { id: "ok", path: "02-ltm/public/launch.md", tags: ["public"] },
      { id: "bad-path", path: "../escape.md", tags: ["public"] },
      { id: "bad-tag", path: "02-ltm/public/launch.md", tags: [""] },
    ] });
    expect(malformed.policySource).toBe("none");
    expect(malformed.results).toEqual([
      { id: "ok", allowed: true, reason: "Allowed: no retrieval policy is in effect." },
      { id: "bad-path", allowed: false, reason: RETRIEVAL_RBAC_REASONS.malformedItem },
      { id: "bad-tag", allowed: false, reason: RETRIEVAL_RBAC_REASONS.malformedItem },
    ]);
    expect(malformed.allowedCount).toBe(1);
    expect(malformed.deniedCount).toBe(2);
  });

  it("decides by fail-closed rules: malformed item metadata, missing metadata and a damaged stored policy", async () => {
    const { intern: internId } = setUpTeam();
    await ok("PUT", "/api/team/rbac/policy", { id: "company-2026", policy: folderPolicy }, ASKED);
    await ok("PUT", `/api/team/rbac/memberships/${internId}`, { roles: ["marketing_intern"], groups: ["marketing"] }, ASKED);

    const run = await evaluateOk({ personId: internId, items: [
      { id: "public", path: "02-ltm/public/launch.md", tags: ["public"] },
      { id: "traversal", path: "../secret.md", tags: ["public"] },
      { id: "absolute", path: "/etc/passwd", tags: ["public"] },
      { id: "empty-tag", path: "02-ltm/public/launch.md", tags: [""] },
      { id: "no-meta" },
      { id: "no-path", tags: ["public"] },
      { id: "no-tags", path: "02-ltm/public/launch.md" },
    ] });
    expect(run.policySource).toBe("stored");
    expect(run.results).toEqual([
      { id: "public", allowed: true, reason: "Allowed: matched allow rule 2." },
      { id: "traversal", allowed: false, reason: RETRIEVAL_RBAC_REASONS.malformedItem },
      { id: "absolute", allowed: false, reason: RETRIEVAL_RBAC_REASONS.malformedItem },
      { id: "empty-tag", allowed: false, reason: RETRIEVAL_RBAC_REASONS.malformedItem },
      { id: "no-meta", allowed: false, reason: "Denied: the item has neither path nor tags metadata." },
      // This policy names folders: an item without a path cannot be proven harmless and is kept back.
      { id: "no-path", allowed: false, reason: "Denied: the item lacks path or tags metadata that the policy needs." },
      { id: "no-tags", allowed: true, reason: "Allowed: matched allow rule 2." },
    ]);
    expect(run.allowedCount).toBe(2);
    expect(run.deniedCount).toBe(5);

    // A stored row whose policy cannot be read back denies everything for everybody (never 400, never open).
    ctx.db.sqlite.prepare("UPDATE team_rbac_policies SET policy = ? WHERE active = 1").run("{ not json");
    const damaged = await evaluateOk({ personId: internId, items: [
      { id: "public", path: "02-ltm/public/launch.md", tags: ["public"] },
      { id: "ceo-page", path: "02-ltm/finance/payroll/2026.md", tags: ["payroll"] },
    ] });
    expect(damaged.policySource).toBe("stored");
    expect(damaged.results).toEqual([
      { id: "public", allowed: false, reason: "Denied: the retrieval access policy is malformed." },
      { id: "ceo-page", allowed: false, reason: "Denied: the retrieval access policy is malformed." },
    ]);
    expect(damaged.allowedCount).toBe(0);
    expect(damaged.deniedCount).toBe(2);
    // The damaged row is still the same: the dry run did not repair or change it.
    expect(policyRows()[0]).toMatchObject({ id: "company-2026", active: 1, policy: "{ not json" });
  });

  it("resolves personId from the stored keys as a question does: unknown is 404, no keys or switched off is empty, personal workspace 409", async () => {
    const { ceo: ceoId, intern: internId } = setUpTeam();
    await ok("PUT", "/api/team/rbac/policy", { id: "company-2026", policy: folderPolicy }, ASKED);
    await ok("PUT", `/api/team/rbac/memberships/${internId}`, { roles: ["marketing_intern"], groups: ["marketing"] }, ASKED);

    // Unknown person: 404.
    expect((await call("POST", EVAL, { personId: "no-such-person", items: pages }, ASKED)).status).toBe(404);

    // A person with no stored keys: the empty principal keeps everything back, whatever the policy.
    const noKeys = await evaluateOk({ personId: ceoId, items: pages });
    expect(noKeys.policySource).toBe("stored");
    expect(noKeys.results.every(({ allowed, reason }) => !allowed && reason === RETRIEVAL_RBAC_REASONS.invalidPrincipal)).toBe(true);
    expect(noKeys.allowedCount).toBe(0);
    expect(noKeys.deniedCount).toBe(5);

    // A switched-off person has no keys either, as in a question: everything is kept back.
    team.setActive(internId, false);
    const switchedOff = await evaluateOk({ personId: internId, items: pages });
    expect(switchedOff.allowedCount).toBe(0);
    expect(switchedOff.results.every(({ reason }) => reason === RETRIEVAL_RBAC_REASONS.invalidPrincipal)).toBe(true);

    // A provided empty principal is the same fail-closed answer.
    const emptyPrincipal = await evaluateOk({ principal: { id: "u-nobody", roles: [], groups: [] }, items: pages });
    expect(emptyPrincipal.allowedCount).toBe(0);
    expect(emptyPrincipal.results.every(({ reason }) => reason === RETRIEVAL_RBAC_REASONS.invalidPrincipal)).toBe(true);

    // Both principal and personId, or neither: 400.
    expect((await call("POST", EVAL, { principal: intern, personId: internId, items: pages }, ASKED)).status).toBe(400);
    expect((await call("POST", EVAL, { items: pages }, ASKED)).status).toBe(400);
    expect((await call("POST", EVAL, { personId: "", items: pages }, ASKED)).status).toBe(400);
    expect((await call("POST", EVAL, { personId: 7, items: pages }, ASKED)).status).toBe(400);
    expect((await call("POST", EVAL, { principal: "ceo", items: pages }, ASKED)).status).toBe(400);
    expect((await call("POST", EVAL, { principal: [], items: pages }, ASKED)).status).toBe(400);
    expect((await call("POST", EVAL, { principal: null, items: pages }, ASKED)).status).toBe(400);
  });

  it("needs X-Solum-Request: 1 (403) and refuses malformed bodies, policies, items and lists over 100 with 400", async () => {
    const { intern: internId } = setUpTeam();
    await ok("PUT", "/api/team/rbac/policy", { id: "company-2026", policy: folderPolicy }, ASKED);
    await ok("PUT", `/api/team/rbac/memberships/${internId}`, { roles: ["marketing_intern"], groups: ["marketing"] }, ASKED);
    const body = { personId: internId, items: pages };
    const before = await ok("GET", "/api/team/rbac");
    const audits = allAudit().length;

    // Without the header (or with another value) the request is refused before anything is looked at.
    const wrongHeaders: Record<string, string>[] = [{}, { "X-Solum-Request": "0" }, { "X-Solum-Request": "true" }];
    for (const headers of wrongHeaders) {
      const { status, data } = await call("POST", EVAL, body, headers);
      expect(status).toBe(403);
      expect(data.error).toContain("X-Solum-Request: 1");
    }

    // A list of 100 items is the bound, inclusive; 101 is 400.
    const hundred = Array.from({ length: 100 }, (_, index) => ({ id: `item-${index}`, path: "02-ltm/public/launch.md", tags: ["public"] }));
    const full = await evaluateOk({ personId: internId, items: hundred });
    expect(full.results).toHaveLength(100);
    expect(full.allowedCount).toBe(100);
    expect(full.results[0]).toEqual({ id: "item-0", allowed: true, reason: "Allowed: matched allow rule 2." });
    const over = await call("POST", EVAL, { personId: internId, items: [...hundred, { id: "one-too-many", tags: ["public"] }] }, ASKED);
    expect(over.status).toBe(400);
    expect(over.data.error).toContain("100");

    const badBodies: [string, unknown][] = [
      ["no items", { personId: internId }],
      ["items null", { personId: internId, items: null }],
      ["items not a list", { personId: internId, items: "pages" }],
      ["items an object", { personId: internId, items: { id: "x" } }],
      ["an unknown body field", { personId: internId, items: pages, extra: true }],
      ["an item that is not an object", { personId: internId, items: [null] }],
      ["an item that is a list", { personId: internId, items: [[]] }],
      ["an item without an id", { personId: internId, items: [{ path: "02-ltm/public/launch.md", tags: ["public"] }] }],
      ["an item with a blank id", { personId: internId, items: [{ id: "  " }] }],
      ["an item with a non-text id", { personId: internId, items: [{ id: 7 }] }],
      ["an item with an extra field (title)", { personId: internId, items: [{ id: "x", title: "Payroll 2026", tags: ["public"] }] }],
      ["an item with a non-text path", { personId: internId, items: [{ id: "x", path: 5 }] }],
      ["an item whose tags are not a list", { personId: internId, items: [{ id: "x", tags: "public" }] }],
      ["an item with a non-text tag", { personId: internId, items: [{ id: "x", tags: [42] }] }],
      ["a malformed provided policy (a string)", { principal: intern, policy: "everything", items: pages }],
      ["a malformed provided policy (no allow list)", { principal: intern, policy: { explicitDeny: [] }, items: pages }],
      ["a malformed provided policy (an empty rule)", { principal: intern, policy: { allow: [{}] }, items: pages }],
      ["a malformed provided policy (a traversal folder)", { principal: intern, policy: { allow: [{ folders: ["../secret"] }] }, items: pages }],
      ["a malformed provided policy (an empty tag)", { principal: intern, policy: { allow: [{ tags: [""] }] }, items: pages }],
      ["a malformed provided policy (minRole without a hierarchy)", { principal: intern, policy: { allow: [{ minRole: "ceo" }] }, items: pages }],
      ["a malformed provided policy (an unknown key)", { principal: intern, policy: { allow: [{ allowedRoles: ["ceo"] }], extra: true }, items: pages }],
    ];
    for (const [label, bad] of badBodies) {
      const { status, data } = await call("POST", EVAL, bad, ASKED);
      expect(status, label).toBe(400);
      expect(typeof data.error, label).toBe("string");
    }

    // Nothing was written, stored, audited or logged by any of the refused or successful dry runs.
    expect(await ok("GET", "/api/team/rbac")).toEqual(before);
    expect(allAudit()).toHaveLength(audits);
    expect(ctx.db.sqlite.prepare("SELECT COUNT(*) AS n FROM team_log").get()).toEqual({ n: 0 });
  });

  it("is pure: decides only on the metadata the caller passes, reads no record or page, and writes no row, log or audit entry", async () => {
    const { ceo: ceoId, intern: internId } = setUpTeam();
    await ok("PUT", "/api/team/rbac/policy", { id: "company-tags", policy: tagPolicy }, ASKED);
    await ok("PUT", `/api/team/rbac/memberships/${ceoId}`, { roles: ["ceo"], groups: ["executive"] }, ASKED);
    await ok("PUT", `/api/team/rbac/memberships/${internId}`, { roles: ["marketing_intern"], groups: ["marketing"] }, ASKED);
    ctx.db.createRecord({
      id: "salary-record", type: "note", title: "TITLE-PAYROLL-SECRET", body: "BODY-PAYROLL-SECRET", tags: ["payroll"], provenance: "user_direct",
    });

    const snapshot = () => ({
      policies: policyRows(),
      memberships: membershipRows(),
      records: ctx.db.sqlite.prepare("SELECT id, title, body, tags, updated_at FROM records ORDER BY id").all(),
      logs: ctx.db.sqlite.prepare("SELECT COUNT(*) AS n FROM team_log").get(),
      audit: allAudit().length,
    });
    const before = snapshot();

    // The caller says the record is public: the dry run decides on the caller's metadata, not on the record's tags
    // (the record itself carries `payroll`). It never reads the record, its title or its body.
    const stated = await evaluateOk({ personId: internId, items: [
      { id: "record:salary-record", tags: ["public"] },
      { id: "record:salary-record", tags: ["payroll"] },
      { id: "record:only-a-caller-id", tags: ["marketing"], path: "02-ltm/marketing/campaign.md" },
    ] });
    expect(stated.policySource).toBe("stored");
    expect(stated.results).toEqual([
      { id: "record:salary-record", allowed: true, reason: "Allowed: matched allow rule 2." },
      { id: "record:salary-record", allowed: false, reason: "Denied: no allow rule matched." },
      { id: "record:only-a-caller-id", allowed: true, reason: "Allowed: matched allow rule 1." },
    ]);
    expect(JSON.stringify(stated)).not.toContain("SECRET");
    expect(snapshot()).toEqual(before);

    // The same run for the CEO and for a provided policy changes nothing either.
    await evaluateOk({ personId: ceoId, items: [{ id: "record:salary-record", tags: ["payroll"] }] });
    await evaluateOk({ principal: ceo, policy: folderPolicy, items: pages });
    expect(snapshot()).toEqual(before);

    // In a personal workspace (no team at all) a provided policy and principal still evaluates and creates no team table.
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.db.close();
    await rm(workspaceDir, { recursive: true, force: true });
    workspaceDir = await mkdtemp(path.join(os.tmpdir(), "solum-team-rbac-eval-personal-"));
    ctx = await createSolumContext({ workspaceDir, port: 0, seedDemo: false });
    challenge = randomBytes(32).toString("hex");
    token = createHash("sha256").update("solum-managed-http-v1\0").update(challenge).digest("hex");
    server = createSolumServer(ctx, http.createServer(), managedHttpVerifier(Buffer.from(challenge)));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
    const personal = await evaluateOk({ policy: folderPolicy, principal: intern, items: pages });
    expect(personal.policySource).toBe("provided");
    expect(personal.allowedCount).toBe(2);
    expect((await evaluateOk({ principal: intern, items: pages })).policySource).toBe("none");
    expect(teamTables()).toEqual([]);
    expect(allAudit()).toEqual([]);
    // Without a team, a person's stored keys cannot be read: 409, as the other team routes answer in a personal workspace.
    expect((await call("POST", EVAL, { personId: "someone", items: pages }, ASKED)).status).toBe(409);
    expect(teamTables()).toEqual([]);
  });

  it("sits behind the same local boundary as every other route and answers only POST", async () => {
    const { intern: internId } = setUpTeam();
    await ok("PUT", "/api/team/rbac/policy", { id: "company-2026", policy: folderPolicy }, ASKED);
    await ok("PUT", `/api/team/rbac/memberships/${internId}`, { roles: ["marketing_intern"], groups: ["marketing"] }, ASKED);
    const body = { personId: internId, items: pages };
    const audits = allAudit().length;
    const evil = { Origin: "https://evil.example" }, elsewhere = { "X-Solum-Workspace": "another-workspace" };

    // Another website's Origin and another workspace are refused on the dry run too.
    expect((await call("POST", EVAL, body, { ...ASKED, ...evil })).status).toBe(403);
    expect((await call("POST", EVAL, body, { ...ASKED, ...elsewhere })).status).toBe(409);
    expect((await call("POST", EVAL, { policy: folderPolicy, principal: ceo, items: pages }, { ...ASKED, ...evil })).status).toBe(403);

    // Only POST: other methods on the same path are 405.
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      expect((await call(method, EVAL, method === "GET" || method === "DELETE" ? undefined : body, ASKED)).status, method).toBe(405);
    }

    // This app's own origin with this workspace goes through.
    const own = { Origin: "tauri://localhost", "X-Solum-Workspace": ctx.workspaceKey };
    const allowed = await evaluateOk(body, { ...ASKED, ...own });
    expect(allowed.policySource).toBe("stored");
    expect(allowed.allowedCount).toBe(2);

    // While the workspace waits for a recovery choice the dry run does not run.
    ctx.recoveryOnly = true;
    try {
      expect((await call("POST", EVAL, body, ASKED)).status).toBe(503);
    } finally {
      ctx.recoveryOnly = false;
    }
    expect(allAudit()).toHaveLength(audits);
  });
});

describe("team search API (POST /api/team/search)", () => {
  const SEARCH = "/api/team/search";
  /** Every document is listed for everybody: only the company policy of the question has anything else to say here. */
  const EVERYONE: Access[] = [{ who: "everyone" }];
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
    roleHierarchy: ["guest", "member", "manager", "director", "ceo"],
    allow: [
      { allowedRoles: ["ceo"] },
      { allowedGroups: ["marketing"], tags: ["marketing"] },
      { tags: ["public"] },
    ],
    explicitDeny: [
      { tags: ["payroll", "salary", "hr-confidential"], allowedRoles: ["marketing_intern"] },
      { tags: ["payroll", "salary", "hr-confidential"], allowedGroups: ["marketing"] },
    ],
  };
  const RECORDS = {
    payroll: { title: "2026 salary table", body: "The salary plan for 2026, SALARY-SECRET-A.", tags: ["payroll", "salary", "confidential"] },
    budget: { title: "FY26 budget", body: "The budget plan for the year, FINANCE-B.", tags: ["finance"] },
    campaign: { title: "Q1 campaign", body: "The campaign plan for the quarter, CAMPAIGN-C.", tags: ["marketing"] },
    faq: { title: "Public FAQ", body: "The plan to answer questions publicly, PUBLIC-D.", tags: ["public"] },
  } as const;
  /** Memory pages with front-matter tags, so a tag policy can decide them as well as a folder policy. */
  const PAGES = {
    payroll: { path: "02-ltm/finance/payroll/2026.md", body: "---\ntags: [payroll, salary]\n---\n# 2026 salary table\n\nThe salary plan for 2026, SALARY-SECRET-P1.\n" },
    severance: { path: "02-ltm/hr/salaries/severance.md", body: "---\ntags: [hr-confidential]\n---\n# Severance policy\n\nThe severance plan for leaving, HR-SECRET-P2.\n" },
    campaign: { path: "02-ltm/marketing/campaigns/q1.md", body: "---\ntags: [marketing]\n---\n# Q1 campaign\n\nThe campaign plan for the quarter, CAMPAIGN-P3.\n" },
    launch: { path: "02-ltm/public/launch.md", body: "---\ntags: [public]\n---\n# Launch note\n\nThe launch plan for everyone, PUBLIC-P4.\n" },
  } as const;
  /** Words of the documents the intern may not see; none of them may appear in the intern's answer or log row. */
  const SECRET_WORDS = ["SALARY", "HR-SECRET", "payroll", "severance", "02-ltm/finance", "02-ltm/hr"];

  async function searchOk(body: unknown, headers: Record<string, string> = ASKED): Promise<TeamSearchResult> {
    const { status, data } = await call("POST", SEARCH, body, headers);
    expect(status, JSON.stringify(data)).toBe(200);
    return data as TeamSearchResult;
  }
  /** A team with the CEO and the marketing intern, each with a verified Slack identity. */
  function teamWithPeople() {
    const people = setUpTeam();
    team.link(people.ceo, { channel: "slack", id: "ceo" });
    team.link(people.intern, { channel: "slack", id: "intern" });
    return people;
  }
  /** Four records and four memory pages, each readable by everybody: only the policy of the question says more. */
  async function seedDocuments() {
    for (const [id, entry] of Object.entries(RECORDS)) {
      ctx.db.createRecord({ id, type: "note", title: entry.title, body: entry.body, tags: [...entry.tags], startAt: "2030-01-01T09:00:00.000Z", provenance: "user_direct" });
      team.file(`record:${id}`, { access: EVERYONE });
    }
    for (const entry of Object.values(PAGES)) {
      const file = path.join(ctx.memoryHub.rootDir, entry.path);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, entry.body);
      team.file(team.pageId(entry.path), { access: EVERYONE });
    }
  }
  const ids = (items: readonly { id: string }[]) => items.map(({ id }) => id).sort();
  const pageIds = (...names: (keyof typeof PAGES)[]) => names.map((name) => team.pageId(PAGES[name].path));

  it("needs X-Solum-Request: 1 (403), answers 409 in a personal workspace, 404 for an unknown person and 400 for a malformed body, opening no question", async () => {
    const body = { personId: "someone", query: "plan" };
    // A personal workspace has no team: 409, and no team table is made.
    expect((await call("POST", SEARCH, body)).status).toBe(403);
    expect((await call("POST", SEARCH, body, ASKED)).status).toBe(409);
    expect(teamTables()).toEqual([]);

    const { ceo } = teamWithPeople();
    const wrongHeaders: Record<string, string>[] = [{}, { "X-Solum-Request": "0" }, { "X-Solum-Request": "true" }];
    for (const headers of wrongHeaders) {
      const { status, data } = await call("POST", SEARCH, { personId: ceo, query: "plan" }, headers);
      expect(status).toBe(403);
      expect(data.error).toContain("X-Solum-Request: 1");
    }
    // A person the team does not know: 404, and no question is opened for them.
    expect((await call("POST", SEARCH, { personId: "no-such-person", query: "plan" }, ASKED)).status).toBe(404);

    const badBodies: [string, unknown][] = [
      ["no personId", { query: "plan" }],
      ["a blank personId", { personId: "  ", query: "plan" }],
      ["a non-text personId", { personId: 7, query: "plan" }],
      ["no query", { personId: ceo }],
      ["a blank query", { personId: ceo, query: "   " }],
      ["a non-text query", { personId: ceo, query: ["plan"] }],
      ["a negative limit", { personId: ceo, query: "plan", limit: -1 }],
      ["a fractional limit", { personId: ceo, query: "plan", limit: 1.5 }],
      ["a non-numeric limit", { personId: ceo, query: "plan", limit: "many" }],
      ["an unknown body field", { personId: ceo, query: "plan", extra: true }],
    ];
    for (const [label, bad] of badBodies) {
      const { status, data } = await call("POST", SEARCH, bad, ASKED);
      expect(status, label).toBe(400);
      expect(typeof data.error, label).toBe("string");
    }
    expect(ctx.db.sqlite.prepare("SELECT COUNT(*) AS n FROM team_log").get()).toEqual({ n: 0 });
    expect(allAudit()).toEqual([]);
  });

  it("searches as the CEO and the marketing intern through the real team.ask gate with the stored tag policy: salary and HR documents never enter the intern's hits", async () => {
    const { ceo, intern } = teamWithPeople();
    await seedDocuments();
    team.saveRetrievalPolicy("company-tags", tagPolicy);
    team.setMemberships(ceo, { roles: ["ceo"], groups: ["executive"] });
    team.setMemberships(intern, { roles: ["marketing_intern"], groups: ["marketing"] });

    // The same question straight through team.ask: the route answers with exactly those hits.
    const direct = await (await team.ask({ channel: "slack", id: "intern" })).search("plan", { limit: 10 });

    const ceoRun = await searchOk({ personId: ceo, query: "plan" });
    expect(ids(ceoRun.hits)).toEqual(ids([
      ...Object.keys(RECORDS).map((id) => ({ id: `record:${id}` })),
      ...pageIds("payroll", "severance", "campaign", "launch").map((id) => ({ id })),
    ]));
    expect(ceoRun).toMatchObject({ heldCount: 2, policyId: "company-tags", policyRevision: 1 });

    const internRun = await searchOk({ personId: intern, query: "plan" });
    expect(ids(internRun.hits)).toEqual(ids([
      { id: "record:campaign" }, { id: "record:faq" },
      ...pageIds("campaign", "launch").map((id) => ({ id })),
    ]));
    expect(ids(internRun.hits)).toEqual(ids(direct));
    expect(internRun).toMatchObject({ heldCount: 6, policyId: "company-tags", policyRevision: 1 });
    // Each hit carries only what team.ask gives out, and nothing of the held documents is named, titled, quoted or pathed.
    for (const hit of internRun.hits) {
      expect(Object.keys(hit).every((key) => ["at", "excerpt", "id", "title", "type"].includes(key))).toBe(true);
      expect(hit).toMatchObject({ id: expect.any(String), title: expect.any(String), type: expect.any(String), excerpt: expect.any(String) });
    }
    const answer = JSON.stringify(internRun);
    for (const word of SECRET_WORDS) expect(answer).not.toContain(word);
    expect(answer).toContain("Q1 campaign");
    expect(answer).toContain("Public FAQ");

    // The question left its own team_log row: the number kept back, the stored policy, and only what was given out.
    const [row] = team.log({ limit: 1 });
    expect(row).toMatchObject({ personId: intern, channel: "slack", held: 6, policyId: "company-tags", policyRevision: 1, agent: "team_search_preview" });
    expect([...row!.given].sort()).toEqual(ids(internRun.hits));
    const logged = JSON.stringify(row);
    for (const word of SECRET_WORDS) expect(logged).not.toContain(word);
    // One question per search (the direct question, the CEO's and the intern's). Each authenticated owner preview also
    // leaves one audit entry whose actor is the owner, never the simulated person; the direct team.ask leaves none.
    expect(team.log({ limit: 100 })).toHaveLength(3);
    const audits = allAudit();
    expect(audits).toHaveLength(2);
    expect(audits[0]).toMatchObject({ allowed: true, provenance: "user_direct", action: "team_search_preview", actor: "workspace_owner" });
    expect(audits[0]!.target).toBe(`team search-as preview as person ${intern} (policy company-tags revision 1)`);
    expect(audits[0]!.summary).toBe(`Simulated person ${intern}; policy company-tags revision 1; returned 4 entries: ${ids(internRun.hits).join(", ")}`);
    expect(audits[1]!.target).toBe(`team search-as preview as person ${ceo} (policy company-tags revision 1)`);
    expect(audits[1]!.summary).toBe(`Simulated person ${ceo}; policy company-tags revision 1; returned 8 entries: ${ids(ceoRun.hits).join(", ")}`);
    // The intern's audit entry names only what was returned, never anything the policy kept back.
    const internAudit = JSON.stringify(audits[0]);
    for (const word of SECRET_WORDS) expect(internAudit).not.toContain(word);
    expect(internAudit).toContain("record:campaign");
    for (const id of ids(internRun.hits)) expect(audits[0]!.summary).toContain(id);
    expect(internAudit).not.toContain("record:payroll");
  });

  it("with the stored folder policy the intern's hits leave out the payroll and HR pages while the CEO's include them, with exact held count and policy id/revision", async () => {
    const { ceo, intern } = teamWithPeople();
    await seedDocuments();
    team.saveRetrievalPolicy("company-2026", folderPolicy);
    team.setMemberships(ceo, { roles: ["ceo"], groups: ["executive"] });
    team.setMemberships(intern, { roles: ["marketing_intern"], groups: ["marketing"] });

    const ceoRun = await searchOk({ personId: ceo, query: "plan" });
    expect(ids(ceoRun.hits)).toEqual(ids(pageIds("payroll", "severance", "campaign", "launch").map((id) => ({ id }))));
    // A policy that names folders keeps every record back (a record has no path), so the CEO's four records are held too.
    expect(ceoRun).toMatchObject({ heldCount: 6, policyId: "company-2026", policyRevision: 1 });

    const internRun = await searchOk({ personId: intern, query: "plan" });
    expect(ids(internRun.hits)).toEqual(ids(pageIds("campaign", "launch").map((id) => ({ id }))));
    // The four records and the two payroll/HR pages were kept back: the number only, never an id, title, path or text.
    expect(internRun).toMatchObject({ heldCount: 8, policyId: "company-2026", policyRevision: 1 });
    const answer = JSON.stringify(internRun);
    for (const word of SECRET_WORDS) expect(answer).not.toContain(word);

    const [row] = team.log({ limit: 1 });
    expect(row).toMatchObject({ personId: intern, channel: "slack", held: 8, policyId: "company-2026", policyRevision: 1 });
    expect([...row!.given].sort()).toEqual(ids(internRun.hits));
    expect(JSON.stringify(row)).not.toContain("SALARY");

    // A later save of the same id raises the revision that the answer and the log name.
    team.saveRetrievalPolicy("company-2026", folderPolicy);
    const again = await searchOk({ personId: intern, query: "plan" });
    expect(again).toMatchObject({ heldCount: 8, policyId: "company-2026", policyRevision: 2 });
    expect(team.log({ limit: 1 })[0]).toMatchObject({ policyId: "company-2026", policyRevision: 2 });
  });

  it("fails closed with no hits for a switched-off person, a person with no role or group keys and an unlinked person under an active policy", async () => {
    const { ceo, intern } = teamWithPeople();
    await seedDocuments();
    team.saveRetrievalPolicy("company-tags", tagPolicy);
    team.setMemberships(ceo, { roles: ["ceo"], groups: ["executive"] });
    team.setMemberships(intern, { roles: ["marketing_intern"], groups: ["marketing"] });
    const guest = team.addPerson("Guest");
    team.link(guest, { channel: "slack", id: "guest" });
    team.setActive(intern, false);
    const unlinked = team.addPerson("Unlinked");
    team.setMemberships(unlinked, { roles: ["ceo"], groups: [] });

    for (const personId of [intern, guest, unlinked]) {
      const run = await searchOk({ personId, query: "plan" });
      expect(run.hits, personId).toEqual([]);
      expect(run.heldCount, personId).toBe(10);
      expect(run).toMatchObject({ policyId: "company-tags", policyRevision: 1 });
      expect(team.log({ limit: 1 })[0], personId).toMatchObject({ held: 10, policyId: "company-tags", policyRevision: 1 });
    }
    // The last was the unlinked person: their row names no person, as a question they could not open does.
    expect(team.log({ limit: 1 })[0]!.personId).toBeUndefined();

    // With no policy in effect keys are not needed: the guest reads what the team lists for everybody (everything here).
    team.setRetrievalPolicyActive("company-tags", false);
    const open = await searchOk({ personId: guest, query: "plan" });
    expect(open.hits).toHaveLength(8);
    expect(open).toMatchObject({ heldCount: 2, policyId: null, policyRevision: null });
  });

  it("reads the team lists when no policy is in effect and answers null policy fields with team_log's own held count", async () => {
    const { intern } = teamWithPeople();
    await seedDocuments();
    const run = await searchOk({ personId: intern, query: "plan" });
    expect(run.hits).toHaveLength(8);
    expect(run).toMatchObject({ heldCount: 2, policyId: null, policyRevision: null });
    const [row] = team.log({ limit: 1 });
    expect(row).toMatchObject({ personId: intern, channel: "slack", held: 2 });
    expect(row!.policyId).toBeUndefined();
    expect(row!.policyRevision).toBeUndefined();
  });

  it("bounds limit: 10 by default, clamped to 50, and refuses a limit that is not a count", async () => {
    const { intern } = teamWithPeople();
    await seedDocuments();
    for (let n = 0; n < 60; n++) {
      ctx.db.createRecord({ id: `extra-${n}`, type: "note", title: `Extra plan ${n}`, body: `The extra plan ${n}.`, tags: ["public"], startAt: "2030-01-01T09:00:00.000Z", provenance: "user_direct" });
      team.file(`record:extra-${n}`, { access: EVERYONE });
    }

    const byDefault = await searchOk({ personId: intern, query: "plan" });
    expect(byDefault.hits).toHaveLength(10);
    // What the log lists as given out is exactly what was answered, even when the limit cuts between the lanes.
    expect([...team.log({ limit: 1 })[0]!.given].sort()).toEqual(ids(byDefault.hits));
    const three = await searchOk({ personId: intern, query: "plan", limit: 3 });
    expect(three.hits).toHaveLength(3);
    expect(ids(three.hits)).toEqual(ids(byDefault.hits.slice(0, 3)));
    expect([...team.log({ limit: 1 })[0]!.given].sort()).toEqual(ids(three.hits));
    const fifty = await searchOk({ personId: intern, query: "plan", limit: 50 });
    expect(fifty.hits).toHaveLength(50);
    // A larger limit is clamped to the bound, never answered with more.
    const huge = await searchOk({ personId: intern, query: "plan", limit: 500 });
    expect(huge.hits).toHaveLength(50);
    expect(ids(huge.hits)).toEqual(ids(fifty.hits));
    // limit: null counts as left out, as on the daemon's other routes.
    expect((await searchOk({ personId: intern, query: "plan", limit: null })).hits).toHaveLength(10);

    for (const limit of [-1, 1.5, "many", true]) {
      expect((await call("POST", SEARCH, { personId: intern, query: "plan", limit }, ASKED)).status, String(limit)).toBe(400);
    }
  });

  it("returns no hits when the policy or the person's keys change while the memory search is awaited", async () => {
    const { ceo, intern } = teamWithPeople();
    await seedDocuments();
    team.saveRetrievalPolicy("company-tags", tagPolicy);
    team.setMemberships(ceo, { roles: ["ceo"], groups: ["executive"] });
    team.setMemberships(intern, { roles: ["marketing_intern"], groups: ["marketing"] });
    const original = ctx.memoryHub.search.bind(ctx.memoryHub);
    let during: (() => void) | undefined;
    ctx.memoryHub.search = async (...args) => {
      const change = during;
      during = undefined;
      change?.();
      return original(...args);
    };
    try {
      // The intern's question opens under the tag policy; it is saved as CEO-only while the memory is searched.
      during = () => team.saveRetrievalPolicy("company-tags", ceoOnly);
      const revoked = await searchOk({ personId: intern, query: "plan" });
      expect(revoked.hits).toEqual([]);
      expect(revoked.policyId).toBe("company-tags");
      for (const word of SECRET_WORDS) expect(JSON.stringify(revoked)).not.toContain(word);
      // Taking the person's keys away while the memory is searched keeps that search's hits back too.
      team.saveRetrievalPolicy("company-tags", tagPolicy);
      during = () => team.clearMemberships(intern);
      expect((await searchOk({ personId: intern, query: "plan" })).hits).toEqual([]);
      // Given back, the next search reads again.
      team.setMemberships(intern, { roles: ["marketing_intern"], groups: ["marketing"] });
      expect((await searchOk({ personId: intern, query: "plan" })).hits).toHaveLength(4);
    } finally {
      ctx.memoryHub.search = original;
    }
  });

  it("sits behind the same local boundary as every other route and answers only POST", async () => {
    const { ceo } = teamWithPeople();
    await seedDocuments();
    team.saveRetrievalPolicy("company-tags", tagPolicy);
    team.setMemberships(ceo, { roles: ["ceo"], groups: ["executive"] });
    const body = { personId: ceo, query: "plan" };
    const evil = { Origin: "https://evil.example" }, elsewhere = { "X-Solum-Workspace": "another-workspace" };
    expect((await call("POST", SEARCH, body, { ...ASKED, ...evil })).status).toBe(403);
    expect((await call("POST", SEARCH, body, { ...ASKED, ...elsewhere })).status).toBe(409);
    for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
      expect((await call(method, SEARCH, method === "GET" || method === "DELETE" ? undefined : body, ASKED)).status, method).toBe(405);
    }
    // This app's own origin with this workspace goes through.
    const own = { Origin: "tauri://localhost", "X-Solum-Workspace": ctx.workspaceKey };
    expect((await searchOk(body, { ...ASKED, ...own })).hits).toHaveLength(8);

    // While the workspace waits for a recovery choice, no search runs and no question is opened.
    const questions = ctx.db.sqlite.prepare("SELECT COUNT(*) AS n FROM team_log").get();
    ctx.recoveryOnly = true;
    try {
      expect((await call("POST", SEARCH, body, ASKED)).status).toBe(503);
    } finally {
      ctx.recoveryOnly = false;
    }
    expect(ctx.db.sqlite.prepare("SELECT COUNT(*) AS n FROM team_log").get()).toEqual(questions);
  });

  it("requires the managed, exact-workspace owner proof before any team lookup, retrieval, log or audit entry", async () => {
    const { ceo, intern } = teamWithPeople();
    await seedDocuments();
    team.saveRetrievalPolicy("company-tags", tagPolicy);
    team.setMemberships(ceo, { roles: ["ceo"], groups: ["executive"] });
    team.setMemberships(intern, { roles: ["marketing_intern"], groups: ["marketing"] });
    const body = { personId: intern, query: "plan" };
    const logs = () => ctx.db.sqlite.prepare("SELECT COUNT(*) AS n FROM team_log").get();
    const logsBefore = logs(), auditsBefore = allAudit().length, policiesBefore = policyRows(), membershipsBefore = membershipRows();

    // The managed gate refuses a request without its one-shot proof before any route runs.
    const noProof = await unprovenCall("POST", SEARCH, body, { ...ASKED, "X-Solum-Workspace": ctx.workspaceKey });
    expect(noProof.status).toBe(401);

    // A verified managed transport still needs the app header and the exact current workspace header (taskAuthorized).
    expect((await call("POST", SEARCH, body)).status).toBe(403);
    expect((await call("POST", SEARCH, body, { ...ASKED, "X-Solum-Workspace": undefined })).status).toBe(403);
    expect((await call("POST", SEARCH, body, { ...ASKED, "X-Solum-Workspace": "another-workspace" })).status).toBe(409);
    expect((await call("POST", SEARCH, body, { ...ASKED, Origin: "https://evil.example" })).status).toBe(403);
    // The refusal comes before parsing: even a malformed body of an unproven caller is 403, not 400.
    expect((await call("POST", SEARCH, { personId: intern, query: "plan", extra: true })).status).toBe(403);

    // An unmanaged daemon server (no managed verifier) is refused even with a forged local marker and exact workspace.
    const plain = createSolumServer(ctx);
    await new Promise<void>((resolve) => plain.listen(0, "127.0.0.1", resolve));
    const plainPort = (plain.address() as AddressInfo).port;
    try {
      const forged = { ...ASKED, "X-Solum-Workspace": ctx.workspaceKey };
      expect((await send(plainPort, "POST", SEARCH, body, forged)).status).toBe(403);
      expect((await send(plainPort, "GET", "/api/team/rbac", undefined, forged)).status).toBe(403);
      expect((await send(plainPort, "POST", "/api/team/rbac/evaluate", { policy: ceoOnly, principal: { id: "u", roles: ["ceo"], groups: [] }, items: [] }, forged)).status).toBe(403);
      expect((await send(plainPort, "PUT", "/api/team/rbac/policy", { id: "forged", policy: ceoOnly }, forged)).status).toBe(403);
      expect((await send(plainPort, "PUT", `/api/team/rbac/memberships/${intern}`, { roles: ["ceo"], groups: [] }, forged)).status).toBe(403);
      // A body-only personId naming the CEO is not authentication: refused, with no content and no question.
      const ceoAttempt = await send(plainPort, "POST", SEARCH, { personId: ceo, query: "plan" }, forged);
      expect(ceoAttempt.status).toBe(403);
      const refusal = JSON.stringify(ceoAttempt.data);
      for (const word of [...SECRET_WORDS, "CAMPAIGN", "PUBLIC", "record:campaign"]) expect(refusal).not.toContain(word);
    } finally {
      plain.closeAllConnections();
      await new Promise<void>((resolve) => plain.close(() => resolve()));
      ctx.port = port;
    }

    // Nothing was looked up, retrieved, logged, audited or changed by any refused attempt.
    expect(logs()).toEqual(logsBefore);
    expect(allAudit()).toHaveLength(auditsBefore);
    expect(policyRows()).toEqual(policiesBefore);
    expect(membershipRows()).toEqual(membershipsBefore);
  });
});

describe("team member session search (#607)", () => {
  const SEARCH = "/api/team/search";
  const EVERYONE: Access[] = [{ who: "everyone" }];
  const tagPolicy: RetrievalAccessPolicy = {
    roleHierarchy: ["guest", "member", "manager", "director", "ceo"],
    allow: [
      { allowedRoles: ["ceo"] },
      { allowedGroups: ["marketing"], tags: ["marketing"] },
      { tags: ["public"] },
    ],
    explicitDeny: [
      { tags: ["payroll", "salary", "hr-confidential"], allowedRoles: ["marketing_intern"] },
      { tags: ["payroll", "salary", "hr-confidential"], allowedGroups: ["marketing"] },
    ],
  };
  const RECORDS = {
    payroll: { title: "2026 salary table", body: "The salary plan for 2026, SALARY-SECRET-A.", tags: ["payroll", "salary", "confidential"] },
    campaign: { title: "Q1 campaign", body: "The campaign plan for the quarter, CAMPAIGN-C.", tags: ["marketing"] },
    faq: { title: "Public FAQ", body: "The plan to answer questions publicly, PUBLIC-D.", tags: ["public"] },
  } as const;
  const PAGES = {
    payroll: { path: "02-ltm/finance/payroll/2026.md", body: "---\ntags: [payroll, salary]\n---\n# 2026 salary table\n\nThe salary plan for 2026, SALARY-SECRET-P1.\n" },
    campaign: { path: "02-ltm/marketing/campaigns/q1.md", body: "---\ntags: [marketing]\n---\n# Q1 campaign\n\nThe campaign plan for the quarter, CAMPAIGN-P3.\n" },
    launch: { path: "02-ltm/public/launch.md", body: "---\ntags: [public]\n---\n# Launch note\n\nThe launch plan for everyone, PUBLIC-P4.\n" },
  } as const;
  const SECRET_WORDS = ["SALARY", "HR-SECRET", "payroll", "02-ltm/finance"];
  const ids = (items: readonly { id: string }[]) => items.map(({ id }) => id).sort();
  const pageIds = (...names: (keyof typeof PAGES)[]) => names.map((name) => team.pageId(PAGES[name].path));
  const logs = () => ctx.db.sqlite.prepare("SELECT COUNT(*) AS n FROM team_log").get() as { n: number };

  /** A team with the CEO and the marketing intern, each with a verified Slack identity. */
  function teamWithPeople() {
    const people = setUpTeam();
    team.link(people.ceo, { channel: "slack", id: "ceo" });
    team.link(people.intern, { channel: "slack", id: "intern" });
    return people;
  }
  async function seedDocuments() {
    for (const [id, entry] of Object.entries(RECORDS)) {
      ctx.db.createRecord({ id, type: "note", title: entry.title, body: entry.body, tags: [...entry.tags], startAt: "2030-01-01T09:00:00.000Z", provenance: "user_direct" });
      team.file(`record:${id}`, { access: EVERYONE });
    }
    for (const entry of Object.values(PAGES)) {
      const file = path.join(ctx.memoryHub.rootDir, entry.path);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, entry.body);
      team.file(team.pageId(entry.path), { access: EVERYONE });
    }
  }
  async function teamWithPolicy() {
    const people = teamWithPeople();
    await seedDocuments();
    team.saveRetrievalPolicy("company-tags", tagPolicy);
    team.setMemberships(people.ceo, { roles: ["ceo"], groups: ["executive"] });
    team.setMemberships(people.intern, { roles: ["marketing_intern"], groups: ["marketing"] });
    return people;
  }
  /** A session issued by server code after the channel front end verified the sender (the synthetic fixture). */
  function issueFor(externalId: string, ttlMs?: number) {
    const result = teamMemberSessions(ctx).issue(ctx.db, { channel: "slack", externalId }, ttlMs === undefined ? {} : { ttlMs });
    if (!result.ok) throw new Error(`Could not issue a member session: ${result.reason}`);
    return result;
  }
  const internHits = () => ids([
    { id: "record:campaign" }, { id: "record:faq" }, ...pageIds("campaign", "launch").map((id) => ({ id })),
  ]);
  const ceoHits = () => ids([
    ...Object.keys(RECORDS).map((id) => ({ id: `record:${id}` })),
    ...pageIds("payroll", "campaign", "launch").map((id) => ({ id })),
  ]);

  /** The plain (unmanaged) daemon server, as a shared server would be: the member session, not the managed owner proof, is the authority. */
  async function withPlainServer<T>(run: (memberPort: number) => Promise<T>): Promise<T> {
    const plain = createSolumServer(ctx);
    await new Promise<void>((resolve) => plain.listen(0, "127.0.0.1", resolve));
    const memberPort = (plain.address() as AddressInfo).port;
    try {
      return await run(memberPort);
    } finally {
      plain.closeAllConnections();
      await new Promise<void>((resolve) => plain.close(() => resolve()));
      ctx.port = port;
    }
  }

  it("searches as the person bound server-side to the verified session, ignores own personId, logs team_search_member and audits actor team_member", async () => {
    const { ceo, intern } = await teamWithPolicy();
    const session = issueFor("intern");
    const direct = await (await team.ask({ channel: "slack", id: "intern" })).search("plan", { limit: 10 });
    expect(ids(direct)).toEqual(internHits());

    await withPlainServer(async (memberPort) => {
      // No X-Solum-Request header and no managed owner proof: the verified member session is the authority.
      const run = await send(memberPort, "POST", SEARCH, { query: "plan" }, { [MEMBER_SESSION_HEADER]: session.token });
      expect(run.status, JSON.stringify(run.data)).toBe(200);
      const result = run.data as TeamSearchResult;
      expect(ids(result.hits)).toEqual(internHits());
      expect(result).toMatchObject({ heldCount: 4, policyId: "company-tags", policyRevision: 1 });
      const answer = JSON.stringify(result);
      for (const word of SECRET_WORDS) expect(answer).not.toContain(word);
      expect(answer).not.toContain(session.token);

      // A body personId equal to the bound person changes nothing: the server-bound identity is what is used.
      const echoed = await send(memberPort, "POST", SEARCH, { personId: intern, query: "plan" }, { [MEMBER_SESSION_HEADER]: session.token });
      expect(echoed.status, JSON.stringify(echoed.data)).toBe(200);
      expect(ids((echoed.data as TeamSearchResult).hits)).toEqual(internHits());
    });

    // Two questions were logged as the bound intern's own, through the session's verified channel identity.
    const [row] = team.log({ limit: 1 });
    expect(row).toMatchObject({ personId: intern, channel: "slack", held: 4, policyId: "company-tags", policyRevision: 1, agent: "team_search_member" });
    expect([...row!.given].sort()).toEqual(internHits());
    for (const word of SECRET_WORDS) expect(JSON.stringify(row)).not.toContain(word);

    // Each member search left one audit row naming the member, the session, the policy and only the exact returned ids.
    const audits = allAudit();
    expect(audits).toHaveLength(2);
    expect(audits[0]).toMatchObject({ allowed: true, provenance: "user_direct", action: "team_search_member", actor: "team_member" });
    expect(audits[0]!.target).toBe(`team search as person ${intern} (policy company-tags revision 1)`);
    expect(audits[0]!.summary).toContain(`Member session ${session.sessionId}; person ${intern}; policy company-tags revision 1; returned 4 entries:`);
    for (const id of internHits()) expect(audits[0]!.summary).toContain(id);
    for (const word of SECRET_WORDS) expect(JSON.stringify(audits[0])).not.toContain(word);
    expect(JSON.stringify(audits)).not.toContain(session.token);

    // The owner's managed search-as preview is unchanged: body personId, X-Solum-Request: 1, actor workspace_owner.
    const preview = await call("POST", SEARCH, { personId: ceo, query: "plan" }, ASKED);
    expect(preview.status, JSON.stringify(preview.data)).toBe(200);
    expect(ids((preview.data as TeamSearchResult).hits)).toEqual(ceoHits());
    const afterPreview = allAudit();
    expect(afterPreview[0]).toMatchObject({ action: "team_search_preview", actor: "workspace_owner", target: `team search-as preview as person ${ceo} (policy company-tags revision 1)` });
    expect(team.log({ limit: 1 })[0]).toMatchObject({ personId: ceo, agent: "team_search_preview" });
  });

  it("refuses cross-member impersonation before any question, log, audit or content", async () => {
    const { ceo } = await teamWithPolicy();
    const session = issueFor("intern");
    const logsBefore = logs().n, auditsBefore = allAudit().length;

    await withPlainServer(async (memberPort) => {
      for (const personId of [ceo, "no-such-person", 7, null]) {
        const attempt = await send(memberPort, "POST", SEARCH, { personId, query: "plan" }, { [MEMBER_SESSION_HEADER]: session.token });
        expect(attempt.status, JSON.stringify(personId)).toBe(403);
        expect(attempt.data.error).toContain("cannot search as another person");
        const refusal = JSON.stringify(attempt.data);
        for (const word of [...SECRET_WORDS, "CAMPAIGN", "PUBLIC", "record:campaign", ceo]) expect(refusal).not.toContain(word);
        expect(refusal).not.toContain(session.token);
      }
      // The same session still searches as its own bound person afterwards.
      const own = await send(memberPort, "POST", SEARCH, { query: "plan" }, { [MEMBER_SESSION_HEADER]: session.token });
      expect(own.status, JSON.stringify(own.data)).toBe(200);
      expect(ids((own.data as TeamSearchResult).hits)).toEqual(internHits());
    });

    // Only the one legitimate member question was added; the impersonation attempts wrote nothing.
    expect(logs().n).toBe(logsBefore + 1);
    expect(allAudit()).toHaveLength(auditsBefore + 1);
    expect(team.log({ limit: 5 }).some((row) => row.personId === ceo)).toBe(false);
  });

  it("refuses missing, malformed, unknown, expired, revoked, inactive and re-linked sessions with no question, log or audit", async () => {
    const { ceo, intern } = await teamWithPolicy();
    const logsBefore = logs().n, auditsBefore = allAudit().length;

    await withPlainServer(async (memberPort) => {
      // No session header: this is the owner preview path, which needs the app header and the managed owner proof.
      expect((await send(memberPort, "POST", SEARCH, { personId: intern, query: "plan" }, {})).status).toBe(403);
      expect((await send(memberPort, "POST", SEARCH, { personId: intern, query: "plan" }, ASKED)).status).toBe(403);
      // Malformed and unknown tokens are 401.
      for (const token of ["", "short", `${"A".repeat(43)} `, `${"A".repeat(43)}, ${"A".repeat(43)}`, "A".repeat(200), "B".repeat(43)]) {
        const attempt = await send(memberPort, "POST", SEARCH, { query: "plan" }, { [MEMBER_SESSION_HEADER]: token });
        expect(attempt.status, JSON.stringify(token)).toBe(401);
        expect(JSON.stringify(attempt.data)).not.toContain(token.length > 20 ? token.slice(0, 20) : "unused-token");
      }

      // Expired: issued with a 1 ms lifetime and resolved after it passed.
      const expiring = issueFor("intern", 1);
      await new Promise((resolve) => setTimeout(resolve, 15));
      const expired = await send(memberPort, "POST", SEARCH, { query: "plan" }, { [MEMBER_SESSION_HEADER]: expiring.token });
      expect(expired.status).toBe(401);
      expect(expired.data.error).toContain("expired");

      // Revoked: a revoked session token is 401.
      const revocable = issueFor("intern");
      expect(teamMemberSessions(ctx).revoke(revocable.token)).toBe(true);
      const revoked = await send(memberPort, "POST", SEARCH, { query: "plan" }, { [MEMBER_SESSION_HEADER]: revocable.token });
      expect(revoked.status).toBe(401);
      expect(revoked.data.error).toContain("revoked");

      // Inactive: the bound person is switched off → 403, and the same session works again once active.
      const session = issueFor("intern");
      team.setActive(intern, false);
      const inactive = await send(memberPort, "POST", SEARCH, { query: "plan" }, { [MEMBER_SESSION_HEADER]: session.token });
      expect(inactive.status).toBe(403);
      expect(inactive.data.error).toContain("switched off");
      team.setActive(intern, true);

      // Re-linked identity: the session's verified identity now names the CEO — refused as ambiguous, not followed.
      ctx.db.sqlite.prepare("UPDATE team_identities SET person_id = ? WHERE channel = 'slack' AND external_id = 'intern'").run(ceo);
      const relinked = await send(memberPort, "POST", SEARCH, { query: "plan" }, { [MEMBER_SESSION_HEADER]: session.token });
      expect(relinked.status).toBe(403);
      expect(JSON.stringify(relinked.data)).not.toContain(ceo);
      ctx.db.sqlite.prepare("UPDATE team_identities SET person_id = ? WHERE channel = 'slack' AND external_id = 'intern'").run(intern);

      // Nothing of the refusals opened a question, log row or audit entry.
      expect(logs().n).toBe(logsBefore);
      expect(allAudit()).toHaveLength(auditsBefore);

      // Back to normal: the session searches as the intern again.
      const ok = await send(memberPort, "POST", SEARCH, { query: "plan" }, { [MEMBER_SESSION_HEADER]: session.token });
      expect(ok.status, JSON.stringify(ok.data)).toBe(200);
      expect(ids((ok.data as TeamSearchResult).hits)).toEqual(internHits());
    });

    expect(logs().n).toBe(logsBefore + 1);
    expect(allAudit()).toHaveLength(auditsBefore + 1);
  });

  it("refuses every team admin route when a member session is presented, even with the managed owner proof, and changes or audits nothing", async () => {
    const { ceo } = await teamWithPolicy();
    const session = issueFor("intern");
    const policiesBefore = policyRows(), membershipsBefore = membershipRows(), logsBefore = logs().n, auditsBefore = allAudit().length;
    const member = { ...ASKED, [MEMBER_SESSION_HEADER]: session.token };

    // Through the managed owner transport (taskAuthorized would be true without the member session header).
    const attempts: [string, string, unknown][] = [
      ["GET", "/api/team/rbac", undefined],
      ["PUT", "/api/team/rbac/policy", { id: "member-policy", policy: ceoOnly }],
      ["POST", "/api/team/rbac/policy/active", { id: "company-tags", active: false }],
      ["DELETE", "/api/team/rbac/policy/company-tags", undefined],
      ["PUT", `/api/team/rbac/memberships/${ceo}`, { roles: ["ceo"], groups: [] }],
      ["PUT", "/api/team/rbac/memberships/ceo", { roles: [], groups: [] }],
      ["DELETE", `/api/team/rbac/memberships/${ceo}`, undefined],
      ["POST", "/api/team/rbac/evaluate", { personId: ceo, items: [{ id: "record:payroll", tags: ["payroll"] }] }],
    ];
    for (const [method, route, body] of attempts) {
      const response = await call(method, route, body, member);
      expect(response.status, `${method} ${route}`).toBe(403);
      expect(String(response.data.error), `${method} ${route}`).toContain("team member session cannot");
    }

    // Without the managed owner proof (plain server) the admin routes refuse the member session too.
    await withPlainServer(async (memberPort) => {
      expect((await send(memberPort, "GET", "/api/team/rbac", undefined, member)).status).toBe(403);
      expect((await send(memberPort, "PUT", `/api/team/rbac/memberships/${ceo}`, { roles: ["ceo"], groups: [] }, member)).status).toBe(403);
      expect((await send(memberPort, "POST", "/api/team/rbac/evaluate", { personId: ceo, items: [] }, member)).status).toBe(403);
    });

    expect(policyRows()).toEqual(policiesBefore);
    expect(membershipRows()).toEqual(membershipsBefore);
    expect(logs().n).toBe(logsBefore);
    expect(allAudit()).toHaveLength(auditsBefore);

    // The owner without a member session still reads and changes the team as before.
    expect((await ok("GET", "/api/team/rbac")).policy).toMatchObject({ id: "company-tags", revision: 1, active: true });
  });

  it("keeps the member search behind the local boundary, the workspace check, recovery-only refusal and only POST", async () => {
    const { intern } = await teamWithPolicy();
    const session = issueFor("intern");
    const logsBefore = logs().n, auditsBefore = allAudit().length;
    const auth = { [MEMBER_SESSION_HEADER]: session.token };

    await withPlainServer(async (memberPort) => {
      // Another website's Origin and another workspace are refused, as on every other route.
      expect((await send(memberPort, "POST", SEARCH, { query: "plan" }, { ...auth, Origin: "https://evil.example" })).status).toBe(403);
      expect((await send(memberPort, "POST", SEARCH, { query: "plan" }, { ...auth, "X-Solum-Workspace": "another-workspace" })).status).toBe(409);
      // Only POST on this path.
      for (const method of ["GET", "PUT", "PATCH", "DELETE"]) {
        expect((await send(memberPort, method, SEARCH, method === "GET" || method === "DELETE" ? undefined : { query: "plan" }, auth)).status, method).toBe(405);
      }
      // While the workspace waits for a recovery choice, no member search runs and no question is opened.
      ctx.recoveryOnly = true;
      try {
        expect((await send(memberPort, "POST", SEARCH, { query: "plan" }, auth)).status).toBe(503);
      } finally {
        ctx.recoveryOnly = false;
      }
      expect(logs().n).toBe(logsBefore);
      expect(allAudit()).toHaveLength(auditsBefore);

      // This app's own origin with this workspace goes through.
      const own = { ...auth, Origin: "tauri://localhost", "X-Solum-Workspace": ctx.workspaceKey };
      const run = await send(memberPort, "POST", SEARCH, { query: "plan" }, own);
      expect(run.status, JSON.stringify(run.data)).toBe(200);
      expect((run.data as TeamSearchResult).policyId).toBe("company-tags");
      expect(intern).toBeDefined();
    });
    expect(logs().n).toBe(logsBefore + 1);
    expect(allAudit()).toHaveLength(auditsBefore + 1);
  });
});
