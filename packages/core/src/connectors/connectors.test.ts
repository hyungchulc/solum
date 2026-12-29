import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OneDb } from "../db/oneDb.js";
import { clearRestoredConnectors, ConnectorStore } from "./connectorStore.js";
import {
  canTransition, CONNECTOR_CAPABILITIES, CONNECTOR_CATALOG, connectorDefinition, ConnectorError, connectorService, CONNECTOR_STATES, ConnectorStateError,
  isCapabilityAvailable, scopesFor, scopeStringsFor, serviceScopeStrings, type ConnectorState,
} from "./registry.js";

describe("the connector catalog (#521)", () => {
  it("is the short Tier 1 list, and only Google has code in this build", () => {
    expect(CONNECTOR_CATALOG.filter((connector) => connector.status === "available").map((connector) => connector.id)).toEqual(["google"]);
    expect(CONNECTOR_CATALOG.map((connector) => connector.id)).toEqual([
      "google", "slack", "notion", "github", "linear", "figma", "discord", "microsoft365",
      "apple-calendar", "apple-reminders", "apple-contacts", "apple-location", "apple-mail", "apple-messages", "apple-notes",
    ]);
    for (const connector of CONNECTOR_CATALOG) {
      expect(["cross", "macos"]).toContain(connector.os);
      expect(["broker", "local_only", "none"]).toContain(connector.share);
      expect(connector.auth.length).toBeGreaterThan(0);
      if (connector.id === "google") expect(connector.os).toBe("cross");
      else expect(connector.services).toEqual([]);
      if (connector.id.startsWith("apple-")) expect(connector.os).toBe("macos");
    }
    // No separate iOS-only connector, as the owner decided.
    expect(CONNECTOR_CATALOG.some((connector) => /ios|health/i.test(connector.id))).toBe(false);
    // Google Keep has no consumer API and is left out.
    expect(CONNECTOR_CATALOG.some((connector) => /keep/i.test(connector.id))).toBe(false);
    expect(connectorDefinition("google")?.services.map((service) => service.id)).toEqual([
      "gmail", "calendar", "drive", "docs", "sheets", "slides", "tasks", "contacts", "chat", "meet", "forms",
    ]);
  });

  it("says which capability of which service this build can use", () => {
    expect(isCapabilityAvailable("google", "gmail", "read")).toBe(true);
    expect(isCapabilityAvailable("google", "gmail", "write")).toBe(false);
    expect(isCapabilityAvailable("google", "gmail", "send")).toBe(false);
    expect(isCapabilityAvailable("google", "contacts", "read")).toBe(true);
    expect(isCapabilityAvailable("google", "contacts", "write")).toBe(false);
    expect(isCapabilityAvailable("google", "contacts", "send")).toBe(false);
    expect(isCapabilityAvailable("google", "calendar", "read")).toBe(true);
    expect(isCapabilityAvailable("google", "calendar", "write")).toBe(false);
    expect(isCapabilityAvailable("google", "calendar", "send")).toBe(false);
    expect(isCapabilityAvailable("google", "drive", "read")).toBe(true);
    expect(isCapabilityAvailable("google", "drive", "write")).toBe(false);
    expect(isCapabilityAvailable("google", "drive", "send")).toBe(false);
    expect(isCapabilityAvailable("google", "docs", "read")).toBe(true);
    expect(isCapabilityAvailable("google", "docs", "write")).toBe(false);
    expect(isCapabilityAvailable("google", "docs", "send")).toBe(false);
    expect(isCapabilityAvailable("google", "sheets", "read")).toBe(true);
    expect(isCapabilityAvailable("google", "sheets", "write")).toBe(false);
    expect(isCapabilityAvailable("google", "sheets", "send")).toBe(false);
    expect(isCapabilityAvailable("google", "slides", "read")).toBe(true);
    expect(isCapabilityAvailable("google", "slides", "write")).toBe(false);
    expect(isCapabilityAvailable("google", "slides", "send")).toBe(false);
    expect(isCapabilityAvailable("google", "tasks", "read")).toBe(true);
    expect(isCapabilityAvailable("google", "tasks", "write")).toBe(false);
    expect(isCapabilityAvailable("google", "tasks", "send")).toBe(false);
    expect(isCapabilityAvailable("google", "forms", "read")).toBe(true);
    expect(isCapabilityAvailable("google", "forms", "write")).toBe(false);
    expect(isCapabilityAvailable("google", "forms", "send")).toBe(false);
    expect(isCapabilityAvailable("google", "meet", "read")).toBe(true);
    expect(isCapabilityAvailable("google", "meet", "write")).toBe(false);
    expect(isCapabilityAvailable("google", "meet", "send")).toBe(false);
    for (const service of connectorDefinition("google")!.services.filter((entry) => !["gmail", "contacts", "calendar", "drive", "docs", "sheets", "slides", "tasks", "forms", "meet"].includes(entry.id))) {
      expect(isCapabilityAvailable("google", service.id, "read"), service.id).toBe(false);
    }
    expect(isCapabilityAvailable("google", "nope", "read")).toBe(false);
    expect(isCapabilityAvailable("slack", "channels", "read")).toBe(false);
    expect(CONNECTOR_CAPABILITIES).toEqual(["read", "write", "send"]);
    expect(connectorService("google", "gmail")?.name).toBe("Gmail");
  });

  it("lists the least-privilege Google scopes, never the permanent-delete scope, and keeps advanced ones off by default", () => {
    expect(scopeStringsFor("google", "gmail", "read")).toEqual(["https://www.googleapis.com/auth/gmail.readonly"]);
    expect(scopeStringsFor("google", "gmail", "write")).toEqual(["https://www.googleapis.com/auth/gmail.compose"]);
    expect(scopeStringsFor("google", "gmail", "send")).toEqual(["https://www.googleapis.com/auth/gmail.send"]);
    // Contacts asks only for the least-privilege scope by default; other contacts and the Workspace directory are advanced.
    expect(scopeStringsFor("google", "contacts", "read")).toEqual(["https://www.googleapis.com/auth/contacts.readonly"]);
    expect(scopeStringsFor("google", "contacts", "read", { advanced: true })).toEqual([
      "https://www.googleapis.com/auth/contacts.readonly", "https://www.googleapis.com/auth/contacts.other.readonly", "https://www.googleapis.com/auth/directory.readonly",
    ]);
    expect(scopeStringsFor("google", "contacts", "write")).toEqual(["https://www.googleapis.com/auth/contacts"]);
    // Calendar read asks only for the two least-privilege read scopes; the write scope stays listed and refused.
    expect(scopeStringsFor("google", "calendar", "read")).toEqual([
      "https://www.googleapis.com/auth/calendar.events.readonly", "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
    ]);
    expect(scopeStringsFor("google", "calendar", "read", { advanced: true })).toEqual([
      "https://www.googleapis.com/auth/calendar.events.readonly", "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
    ]);
    expect(scopeStringsFor("google", "calendar", "write")).toEqual(["https://www.googleapis.com/auth/calendar.events"]);
    expect(scopeStringsFor("google", "drive", "read")).toEqual(["https://www.googleapis.com/auth/drive.file"]);
    expect(scopeStringsFor("google", "drive", "read", { advanced: true })).toEqual([
      "https://www.googleapis.com/auth/drive.file", "https://www.googleapis.com/auth/drive.readonly", "https://www.googleapis.com/auth/drive.metadata.readonly",
    ]);
    expect(scopesFor("google", "drive", "read").every((entry) => !entry.advanced)).toBe(true);
    expect(scopeStringsFor("google", "drive", "write")).toEqual(["https://www.googleapis.com/auth/drive.file"]);
    // Docs read asks only for documents.readonly; the write scope documents stays listed and refused.
    expect(scopeStringsFor("google", "docs", "read")).toEqual(["https://www.googleapis.com/auth/documents.readonly"]);
    expect(scopeStringsFor("google", "docs", "read", { advanced: true })).toEqual(["https://www.googleapis.com/auth/documents.readonly"]);
    expect(scopesFor("google", "docs", "read").every((entry) => !entry.advanced)).toBe(true);
    expect(scopeStringsFor("google", "docs", "write")).toEqual(["https://www.googleapis.com/auth/documents"]);
    // Tasks read asks only for tasks.readonly; the write scope tasks stays listed and refused.
    // Sheets read asks only for spreadsheets.readonly; the write scope spreadsheets stays listed and refused.
    expect(scopeStringsFor("google", "sheets", "read")).toEqual(["https://www.googleapis.com/auth/spreadsheets.readonly"]);
    expect(scopeStringsFor("google", "sheets", "read", { advanced: true })).toEqual(["https://www.googleapis.com/auth/spreadsheets.readonly"]);
    expect(scopesFor("google", "sheets", "read").every((entry) => !entry.advanced)).toBe(true);
    expect(scopeStringsFor("google", "sheets", "write")).toEqual(["https://www.googleapis.com/auth/spreadsheets"]);
    // Slides read asks only for presentations.readonly; the write scope presentations stays listed and refused.
    expect(scopeStringsFor("google", "slides", "read")).toEqual(["https://www.googleapis.com/auth/presentations.readonly"]);
    expect(scopeStringsFor("google", "slides", "read", { advanced: true })).toEqual(["https://www.googleapis.com/auth/presentations.readonly"]);
    expect(scopesFor("google", "slides", "read").every((entry) => !entry.advanced)).toBe(true);
    expect(scopeStringsFor("google", "slides", "write")).toEqual(["https://www.googleapis.com/auth/presentations"]);
    // Tasks read asks only for tasks.readonly; the write scope tasks stays listed and refused.
    expect(scopeStringsFor("google", "tasks", "read")).toEqual(["https://www.googleapis.com/auth/tasks.readonly"]);
    expect(scopeStringsFor("google", "tasks", "read", { advanced: true })).toEqual(["https://www.googleapis.com/auth/tasks.readonly"]);
    expect(scopesFor("google", "tasks", "read").every((entry) => !entry.advanced)).toBe(true);
    expect(scopeStringsFor("google", "tasks", "write")).toEqual(["https://www.googleapis.com/auth/tasks"]);
    // Forms read asks only for the two least-privilege read scopes; the write scope forms.body stays listed and refused.
    expect(scopeStringsFor("google", "forms", "read")).toEqual([
      "https://www.googleapis.com/auth/forms.body.readonly", "https://www.googleapis.com/auth/forms.responses.readonly",
    ]);
    expect(scopeStringsFor("google", "forms", "read", { advanced: true })).toEqual([
      "https://www.googleapis.com/auth/forms.body.readonly", "https://www.googleapis.com/auth/forms.responses.readonly",
    ]);
    expect(scopesFor("google", "forms", "read").every((entry) => !entry.advanced)).toBe(true);
    expect(scopeStringsFor("google", "forms", "write")).toEqual(["https://www.googleapis.com/auth/forms.body"]);
    // Meet read asks only for meetings.space.readonly; creation, settings and the Drive recording scope stay listed and refused.
    expect(scopeStringsFor("google", "meet", "read")).toEqual(["https://www.googleapis.com/auth/meetings.space.readonly"]);
    expect(scopeStringsFor("google", "meet", "read", { advanced: true })).toEqual(["https://www.googleapis.com/auth/meetings.space.readonly"]);
    expect(scopesFor("google", "meet", "read").every((entry) => !entry.advanced)).toBe(true);
    expect(scopeStringsFor("google", "meet", "write")).toEqual([
      "https://www.googleapis.com/auth/meetings.space.created",
      "https://www.googleapis.com/auth/meetings.space.settings",
      "https://www.googleapis.com/auth/drive.meet.readonly",
    ]);
    expect(connectorDefinition("google")?.identityScopes?.map((entry) => entry.scope)).toEqual(["openid", "email"]);
    expect(serviceScopeStrings("google", "gmail")).toEqual([
      "https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose", "https://www.googleapis.com/auth/gmail.send",
    ]);
    const every = CONNECTOR_CATALOG.flatMap((connector) => connector.services.flatMap((service) => Object.values(service.scopes).flat().map((entry) => entry.scope)));
    expect(every.length).toBeGreaterThan(20);
    for (const scope of every) {
      expect(scope.startsWith("https://www.googleapis.com/auth/") || ["openid", "email"].includes(scope), scope).toBe(true);
      expect(scope.includes("mail.google.com"), scope).toBe(false);
    }
  });
});

describe("connector states", () => {
  it("moves only along the state machine, never straight to connected", () => {
    expect(CONNECTOR_STATES).toEqual(["discovered", "configured", "authenticated", "connected", "error", "needs_reauth", "revoked"]);
    const allowed: [ConnectorState, ConnectorState][] = [
      ["discovered", "configured"], ["configured", "authenticated"], ["authenticated", "connected"], ["connected", "needs_reauth"], ["needs_reauth", "configured"],
      ["revoked", "authenticated"], ["error", "connected"], ["connected", "revoked"],
    ];
    for (const [from, to] of allowed) expect(canTransition(from, to), `${from} -> ${to}`).toBe(true);
    const refused: [ConnectorState, ConnectorState][] = [
      ["discovered", "connected"], ["discovered", "authenticated"], ["configured", "connected"], ["needs_reauth", "connected"], ["authenticated", "discovered"],
    ];
    for (const [from, to] of refused) expect(canTransition(from, to), `${from} -> ${to}`).toBe(false);
    for (const state of CONNECTOR_STATES) expect(canTransition(state, state)).toBe(true);
  });
});

describe("the connector store", () => {
  let dir: string, db: OneDb, store: ConnectorStore;
  let clock = 1_780_000_000_000;
  const now = () => clock;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "solum-connectors-"));
    db = new OneDb({ workspaceDir: dir });
    store = new ConnectorStore(db, now);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts every service of the catalog as discovered, with nothing turned on", () => {
    expect(store.account("google")).toBeUndefined();
    expect(store.service("google", "gmail")).toEqual({
      connectorId: "google", serviceId: "gmail", state: "discovered", scopes: [], enabled: { read: false, write: false, send: false },
    });
    expect(store.services("google")).toHaveLength(11);
    expect(store.services("google").every((service) => service.state === "discovered" && !service.updatedAt)).toBe(true);
    expect(store.service("google", "nope")).toBeUndefined();
    expect(store.services("slack")).toEqual([]);
    expect(() => store.markConfigured("nope")).toThrow(ConnectorError);
    expect(() => store.markServiceRequested("google", "nope")).toThrow(ConnectorError);
  });

  it("goes configured -> authenticated -> connected and stores the scopes the provider granted", () => {
    store.markConfigured("google");
    expect(store.account("google")).toMatchObject({ connectorId: "google", state: "configured" });
    store.markServiceRequested("google", "gmail");
    expect(store.service("google", "gmail")).toMatchObject({ state: "configured" });
    // Not authenticated until a token exchange says so.
    expect(() => store.markConnected("google", "gmail")).toThrow(ConnectorStateError);
    store.markAuthenticated("google", { serviceId: "gmail", scopes: ["https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.readonly"], capabilities: ["read"], account: "me@example.com" });
    expect(store.account("google")).toMatchObject({ state: "authenticated", account: "me@example.com", authenticatedAt: new Date(clock).toISOString() });
    expect(store.service("google", "gmail")).toMatchObject({
      state: "authenticated", scopes: ["https://www.googleapis.com/auth/gmail.readonly"], enabled: { read: true, write: false, send: false },
    });
    clock += 1000;
    store.markConnected("google", "gmail");
    expect(store.account("google")?.state).toBe("connected");
    expect(store.service("google", "gmail")).toMatchObject({ state: "connected", connectedAt: new Date(clock).toISOString() });
  });

  it("does not let a service be authenticated before it was asked, nor a capability on that has no code", () => {
    expect(() => store.markAuthenticated("google", { serviceId: "gmail", scopes: [], capabilities: ["read"] })).toThrow(ConnectorStateError);
    store.markConfigured("google");
    expect(() => store.markAuthenticated("google", { serviceId: "gmail", scopes: [], capabilities: ["read"] })).toThrow(ConnectorStateError);
    store.markServiceRequested("google", "gmail");
    expect(() => store.markAuthenticated("google", { serviceId: "gmail", scopes: [], capabilities: ["send"] })).toThrow(/not available in this build/);
    expect(store.service("google", "gmail")?.state).toBe("configured");
    expect(store.account("google")?.state).toBe("configured");
    store.markAuthenticated("google", { serviceId: "gmail", scopes: ["https://www.googleapis.com/auth/gmail.readonly"], capabilities: ["read"] });
    expect(() => store.setEnabled("google", "gmail", "write", true)).toThrow(/not available in this build/);
    expect(() => store.setEnabled("google", "gmail", "read", true)).not.toThrow();
    expect(store.setEnabled("google", "gmail", "read", false).enabled).toEqual({ read: false, write: false, send: false });
  });

  it("refuses to turn a capability on before Gmail is connected, and refuses to configure a connected account again", () => {
    store.markConfigured("google");
    store.markServiceRequested("google", "gmail");
    expect(() => store.setEnabled("google", "gmail", "read", true)).toThrow(/Connect Gmail first/);
    store.markAuthenticated("google", { serviceId: "gmail", scopes: ["https://www.googleapis.com/auth/gmail.readonly"], capabilities: ["read"] });
    expect(() => store.markConfigured("google")).toThrow(ConnectorStateError);
  });

  it("shows a provider error on the service, and the next success clears it", () => {
    store.markConfigured("google");
    store.markServiceRequested("google", "gmail");
    store.markAuthenticated("google", { serviceId: "gmail", scopes: ["https://www.googleapis.com/auth/gmail.readonly"], capabilities: ["read"] });
    store.markConnected("google", "gmail");
    store.markError("google", "Gmail answered with error 503.", "gmail");
    expect(store.service("google", "gmail")).toMatchObject({ state: "error", lastError: "Gmail answered with error 503." });
    expect(store.account("google")?.state).toBe("connected");
    store.markError("google", "x".repeat(900), "gmail");
    expect(store.service("google", "gmail")?.lastError).toHaveLength(500);
    store.markConnected("google", "gmail");
    expect(store.service("google", "gmail")).toMatchObject({ state: "connected" });
    expect(store.service("google", "gmail")?.lastError).toBeUndefined();
  });

  it("moves an account that lost its grant to needs_reauth, and with it every service that was in use", () => {
    store.markConfigured("google");
    store.markServiceRequested("google", "gmail");
    store.markAuthenticated("google", { serviceId: "gmail", scopes: ["https://www.googleapis.com/auth/gmail.readonly"], capabilities: ["read"] });
    store.markConnected("google", "gmail");
    store.markServiceRequested("google", "drive");
    // Drive was only requested: it never got a token, so a dead token does not move it.
    store.markNeedsReauth("google", "invalid_grant");
    expect(store.account("google")).toMatchObject({ state: "needs_reauth", lastError: "invalid_grant" });
    expect(store.service("google", "gmail")).toMatchObject({ state: "needs_reauth", lastError: "invalid_grant" });
    expect(store.service("google", "drive")?.state).toBe("configured");
    // A fresh consent takes it back to authenticated, then connected.
    store.markServiceRequested("google", "gmail");
    expect(store.service("google", "gmail")?.state).toBe("configured");
    store.markAuthenticated("google", { serviceId: "gmail", scopes: ["https://www.googleapis.com/auth/gmail.readonly"], capabilities: ["read"] });
    expect(store.account("google")?.state).toBe("authenticated");
  });

  it("marks one service for a new sign-in when only its scope is missing", () => {
    store.markConfigured("google");
    store.markServiceRequested("google", "gmail");
    store.markAuthenticated("google", { serviceId: "gmail", scopes: ["https://www.googleapis.com/auth/gmail.readonly"], capabilities: ["read"] });
    store.markConnected("google", "gmail");
    store.markNeedsReauth("google", "Gmail read was revoked.", "gmail");
    expect(store.service("google", "gmail")).toMatchObject({ state: "needs_reauth", lastError: "Gmail read was revoked." });
    expect(store.account("google")?.state).toBe("connected");
  });

  it("clears scopes and switches on revoke, and keeps the state in One DB for another instance", () => {
    store.markConfigured("google");
    store.markServiceRequested("google", "gmail");
    store.markAuthenticated("google", { serviceId: "gmail", scopes: ["https://www.googleapis.com/auth/gmail.readonly"], capabilities: ["read"] });
    store.markConnected("google", "gmail");
    const again = new ConnectorStore(db, now);
    expect(again.service("google", "gmail")?.state).toBe("connected");
    expect(again.account("google")?.state).toBe("connected");
    again.markRevoked("google");
    expect(again.account("google")).toMatchObject({ state: "revoked" });
    expect(again.account("google")?.authenticatedAt).toBeUndefined();
    expect(again.service("google", "gmail")).toMatchObject({ state: "revoked", scopes: [], enabled: { read: false, write: false, send: false } });
    expect(again.service("google", "gmail")?.connectedAt).toBeUndefined();
    expect(again.service("google", "drive")?.state).toBe("discovered");
    // A new client or a new consent starts from configured again.
    again.markConfigured("google");
    expect(again.account("google")?.state).toBe("configured");
    expect(() => again.markRevoked("web")).toThrow(ConnectorError);
  });

  it("revokes nothing of a connector that was never set up, and clears every row on restore", () => {
    expect(() => store.markRevoked("google")).not.toThrow();
    store.markConfigured("google");
    store.markServiceRequested("google", "gmail");
    store.markAuthenticated("google", { serviceId: "gmail", scopes: ["https://www.googleapis.com/auth/gmail.readonly"], capabilities: ["read"] });
    clearRestoredConnectors(db.sqlite);
    expect(store.account("google")).toBeUndefined();
    expect(store.service("google", "gmail")?.state).toBe("discovered");
    expect(() => clearRestoredConnectors(db.sqlite)).not.toThrow();
  });
});
