import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { NOT_SYNCED, SYNCED } from "../sync/contents.js";
import { EXPORTED, LEFT_TABLES } from "../transfer/exportTables.js";
import { clearRestoredConnectionGrants, ConnectionGrants, connectionGrantStatus, type ConnectionGrantInput } from "./connectionGrants.js";
import { ConnectorError } from "./registry.js";

const READ_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const COMPOSE_SCOPE = "https://www.googleapis.com/auth/gmail.compose";

describe("connection grants (#521)", () => {
  let dir: string, db: OneDb, grants: ConnectionGrants;
  let clock = 1_780_000_000_000;
  const now = () => new Date(clock);
  const hour = 3_600_000;
  const readGrant = (overrides: Partial<ConnectionGrantInput> = {}): ConnectionGrantInput => ({
    agentId: "pickle", connectorId: "google", serviceId: "gmail", capabilities: ["read"], expiresAt: new Date(clock + hour), ...overrides,
  });

  beforeEach(() => {
    clock = 1_780_000_000_000;
    dir = mkdtempSync(join(tmpdir(), "solum-connection-grants-"));
    db = new OneDb({ workspaceDir: dir });
    grants = new ConnectionGrants(db, now);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts empty and grants Gmail read with least-privilege scopes, bound to this workspace", () => {
    expect(grants.list()).toEqual([]);
    expect(grants.get("pickle", "google", "gmail")).toBeUndefined();

    const grant = grants.grant(readGrant({ agentName: "Pickle" }));
    expect(grant).toMatchObject({
      agentId: "pickle", agentName: "Pickle", connectorId: "google", serviceId: "gmail",
      capabilities: ["read"], scopes: [READ_SCOPE], enabled: true,
      createdAt: new Date(clock).toISOString(), updatedAt: new Date(clock).toISOString(),
      expiresAt: new Date(clock + hour).toISOString(),
    });
    expect(grant.id.length).toBeGreaterThan(10);
    expect(grant.revokedAt).toBeUndefined();
    expect(grant.workspaceKey.length).toBeGreaterThan(10);
    expect(connectionGrantStatus(grant, now(), grant.workspaceKey)).toBe("active");

    // Another instance of the store reads the same row from One DB.
    expect(new ConnectionGrants(db, now).get("pickle", "google", "gmail")).toEqual(grant);
    expect(grants.listForAgent("muse")).toEqual([]);
  });

  it("refuses capabilities this build does not have, unknown connectors or services, bad scopes and bad dates", () => {
    expect(() => grants.grant(readGrant({ capabilities: ["send"] }))).toThrow(ConnectorError);
    expect(() => grants.grant(readGrant({ capabilities: ["send"] }))).toThrow(/not available in this build/);
    expect(() => grants.grant(readGrant({ capabilities: ["write"] }))).toThrow(/not available in this build/);
    expect(() => grants.grant(readGrant({ capabilities: [] }))).toThrow(TypeError);
    expect(() => grants.grant(readGrant({ capabilities: ["delete" as never] }))).toThrow(TypeError);
    expect(() => grants.grant(readGrant({ connectorId: "nope" }))).toThrow(ConnectorError);
    expect(() => grants.grant(readGrant({ serviceId: "slides" }))).toThrow(ConnectorError);
    expect(() => grants.grant(readGrant({ scopes: [COMPOSE_SCOPE.replace("gmail.compose", "not.a.scope")] }))).toThrow(ConnectorError);
    expect(() => grants.grant(readGrant({ scopes: [] }))).toThrow(TypeError);
    expect(() => grants.grant(readGrant({ scopes: "gmail.readonly" as never }))).toThrow(TypeError);
    expect(() => grants.grant(readGrant({ expiresAt: new Date(clock) }))).toThrow(/later than now/);
    expect(() => grants.grant(readGrant({ expiresAt: "not a date" }))).toThrow(TypeError);
    expect(() => grants.grant(readGrant({ agentId: "" }))).toThrow(TypeError);
    expect(() => grants.grant(readGrant({ agentId: "bad\u0000agent" }))).toThrow(/control/);
    expect(() => grants.grant(readGrant({ agentId: "a".repeat(181) }))).toThrow(/at most 180/);
    expect(() => grants.grant(null as never)).toThrow(TypeError);
    expect(grants.list()).toEqual([]);

    // A listed scope that is not the read scope is stored as approved, and the broker refuses calls it does not cover.
    const narrow = grants.grant(readGrant({ scopes: [COMPOSE_SCOPE] }));
    expect(narrow.scopes).toEqual([COMPOSE_SCOPE]);
  });

  it("replaces the earlier grant of one agent and service, and keeps agents apart", () => {
    const first = grants.grant(readGrant({ agentName: "Pickle" }));
    clock += 1000;
    const second = grants.grant(readGrant({ expiresAt: new Date(clock + 2 * hour), agentName: "Pickle Bot" }));
    expect(second.id).toBe(first.id);
    expect(second.createdAt).toBe(new Date(clock).toISOString());
    expect(second.updatedAt).toBe(new Date(clock).toISOString());
    expect(second.expiresAt).toBe(new Date(clock + 2 * hour).toISOString());
    expect(second.agentName).toBe("Pickle Bot");
    expect(grants.listForAgent("pickle")).toHaveLength(1);

    const muse = grants.grant(readGrant({ agentId: "muse" }));
    expect(grants.list()).toHaveLength(2);
    expect(grants.listForAgent("pickle").map((grant) => grant.id)).toEqual([second.id]);
    expect(grants.listForAgent("muse").map((grant) => grant.id)).toEqual([muse.id]);
    expect(grants.get("pickle", "google", "gmail")?.id).toBe(second.id);
  });

  it("switches off and on, and revokes one, an agent's grants or all of them for good", () => {
    const pickle = grants.grant(readGrant());
    const muse = grants.grant(readGrant({ agentId: "muse" }));

    expect(grants.disable("pickle", "google", "gmail")).toBe(true);
    expect(grants.get("pickle", "google", "gmail")).toMatchObject({ enabled: false });
    expect(connectionGrantStatus(grants.get("pickle", "google", "gmail")!, now())).toBe("disabled");
    expect(grants.disable("pickle", "google", "gmail")).toBe(true);
    expect(grants.enable("pickle", "google", "gmail")).toBe(true);
    expect(grants.get("pickle", "google", "gmail")).toMatchObject({ enabled: true });
    expect(grants.enable("pickle", "google", "gmail")).toBe(true);
    expect(grants.disable("nobody", "google", "gmail")).toBe(false);

    expect(grants.revoke("pickle", "google", "gmail")).toBe(true);
    expect(grants.get("pickle", "google", "gmail")).toMatchObject({ enabled: false, revokedAt: new Date(clock).toISOString() });
    expect(connectionGrantStatus(grants.get("pickle", "google", "gmail")!, now())).toBe("revoked");
    expect(grants.revoke("pickle", "google", "gmail")).toBe(false);
    // A revoked grant cannot be switched back on; a new explicit yes replaces it.
    expect(grants.enable("pickle", "google", "gmail")).toBe(false);
    const fresh = grants.grant(readGrant());
    expect(fresh.id).toBe(pickle.id);
    expect(fresh.revokedAt).toBeUndefined();
    expect(fresh.enabled).toBe(true);

    // Expired grants cannot be switched back on either, while a new yes with a future expiry can.
    clock += 2 * hour;
    expect(connectionGrantStatus(grants.get("pickle", "google", "gmail")!, now())).toBe("expired");
    expect(grants.enable("pickle", "google", "gmail")).toBe(false);
    grants.grant(readGrant());
    expect(grants.enable("pickle", "google", "gmail")).toBe(true);

    expect(grants.revokeAgent("pickle")).toBe(1);
    expect(grants.revokeAgent("pickle")).toBe(0);
    expect(grants.get("muse", "google", "gmail")?.revokedAt).toBeUndefined();
    expect(grants.get("muse", "google", "gmail")?.id).toBe(muse.id);
    expect(grants.revokeAll()).toBe(1);
    expect(grants.revokeAll()).toBe(0);
  });

  it("stores no token, mail body or agent reason", () => {
    const input = { ...readGrant(), body: "TOP-SECRET-MAIL-BODY", token: "ya29.fake-token", reason: "AGENT-REASON-TEXT" } as unknown as ConnectionGrantInput;
    grants.grant(input);
    const rows = JSON.stringify(db.sqlite.prepare("SELECT * FROM connection_grants").all());
    expect(rows).not.toContain("TOP-SECRET-MAIL-BODY");
    expect(rows).not.toContain("ya29.fake-token");
    expect(rows).not.toContain("AGENT-REASON-TEXT");
  });

  it("clears every grant on restore and leaves no audit content behind", () => {
    grants.grant(readGrant());
    grants.grant(readGrant({ agentId: "muse" }));
    expect(grants.list()).toHaveLength(2);
    clearRestoredConnectionGrants(db.sqlite);
    expect(grants.list()).toEqual([]);
    expect(grants.get("pickle", "google", "gmail")).toBeUndefined();
    db.sqlite.exec("DROP TABLE connection_grants");
    expect(() => clearRestoredConnectionGrants(db.sqlite)).not.toThrow();
  });

  it("is device-only and is decided for sync and export", () => {
    expect(NOT_SYNCED.has("connection_grants")).toBe(true);
    expect(Object.hasOwn(SYNCED, "connection_grants")).toBe(false);
    expect(LEFT_TABLES.has("connection_grants")).toBe(true);
    expect(Object.hasOwn(EXPORTED, "connection_grants")).toBe(false);
    const tables = db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'connection_%'").all().map(({ name }) => name as string);
    expect(tables).toEqual(["connection_grants"]);
  });
});
