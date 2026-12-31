import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { OneDb } from "../db/oneDb.js";
import { forgetHomeLooks } from "./homeLooks.js";
import {
  assertTransition, canTransition, CONNECTOR_CAPABILITIES, CONNECTOR_STATES, connectorDefinition, connectorService, ConnectorError, isCapabilityAvailable,
  type ConnectorCapability, type ConnectorState,
} from "./registry.js";

/**
 * What Solum remembers of its connectors (#521, slice 1 of docs/research/connector-catalog.md): one row per connector
 * account and one row per service, with the state each is in, the scopes the provider granted and the capabilities
 * the user turned on. No token, secret, message or any other content of the provider is in here: tokens live in
 * `Credentials` (the keychain where there is one), and both tables stay on this device.
 *
 * A state is never written without the move the state machine allows (`canTransition`): a service that was never
 * asked cannot show `authenticated`, and nothing shows `connected` before a call to the provider succeeded.
 */

const STATES_SQL = CONNECTOR_STATES.map((state) => `'${state}'`).join(", ");
const SCHEMA = `
CREATE TABLE IF NOT EXISTS connector_accounts (
  connector_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  account TEXT,
  state TEXT NOT NULL CHECK (state IN (${STATES_SQL})),
  updated_at TEXT NOT NULL,
  authenticated_at TEXT,
  last_error TEXT,
  PRIMARY KEY (connector_id, account_id)
);
CREATE TABLE IF NOT EXISTS connector_services (
  connector_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN (${STATES_SQL})),
  scopes TEXT NOT NULL DEFAULT '[]',
  enabled_read INTEGER NOT NULL DEFAULT 0 CHECK (enabled_read IN (0, 1)),
  enabled_write INTEGER NOT NULL DEFAULT 0 CHECK (enabled_write IN (0, 1)),
  enabled_send INTEGER NOT NULL DEFAULT 0 CHECK (enabled_send IN (0, 1)),
  updated_at TEXT NOT NULL,
  connected_at TEXT,
  last_error TEXT,
  PRIMARY KEY (connector_id, account_id, service_id)
);`;

/** Reserved for material written by the original one-account contract. It is not proof of identity. */
export const LEGACY_CONNECTOR_ACCOUNT_ID = "legacy";
export const newConnectorAccountId = () => `acct_${randomUUID().replaceAll("-", "")}`;
export function assertConnectorAccountId(value: string): void {
  if (value !== LEGACY_CONNECTOR_ACCOUNT_ID && !/^acct_[a-f0-9]{32}$/.test(value)) throw new ConnectorError("Invalid connection account identifier.");
}

/** Stay in the existing credential folder. The original default names remain unchanged; new instances never fall back. */
export function connectorCredentialName(accountId: string, name: string): string {
  assertConnectorAccountId(accountId);
  if (!/^[a-z0-9-]+$/.test(name)) throw new ConnectorError("Invalid credential name.");
  return accountId === LEGACY_CONNECTOR_ACCOUNT_ID ? name : `${accountId}-${name}`;
}

/** Preserve every old row in the same device-only table names. Both conversions happen atomically.
 * Legacy identity verification remains the provider adapter's responsibility. */
function installAccountSchema(db: OneDb): void {
  const hasAccountKey = (table: string): boolean => (db.sqlite.prepare(`PRAGMA table_info(${table})`).all() as Array<{name:string}>).some(column => column.name === "account_id");
  db.transaction(() => {
    db.sqlite.exec(SCHEMA);
    const accounts = !hasAccountKey("connector_accounts"), services = !hasAccountKey("connector_services");
    if (!accounts && !services) return;
    if (accounts) db.sqlite.exec("ALTER TABLE connector_accounts RENAME TO connector_accounts_single_account");
    if (services) db.sqlite.exec("ALTER TABLE connector_services RENAME TO connector_services_single_account");
    db.sqlite.exec(SCHEMA);
    if (accounts) {
      db.sqlite.prepare("INSERT INTO connector_accounts (connector_id, account_id, account, state, updated_at, authenticated_at, last_error) SELECT connector_id, ?, account, state, updated_at, authenticated_at, last_error FROM connector_accounts_single_account").run(LEGACY_CONNECTOR_ACCOUNT_ID);
      db.sqlite.exec("DROP TABLE connector_accounts_single_account");
    }
    if (services) {
      db.sqlite.prepare("INSERT INTO connector_services (connector_id, account_id, service_id, state, scopes, enabled_read, enabled_write, enabled_send, updated_at, connected_at, last_error) SELECT connector_id, ?, service_id, state, scopes, enabled_read, enabled_write, enabled_send, updated_at, connected_at, last_error FROM connector_services_single_account").run(LEGACY_CONNECTOR_ACCOUNT_ID);
      db.sqlite.exec("DROP TABLE connector_services_single_account");
    }
  });
}

/** Which capabilities of a service the user has turned on. All are off until the user turns them on. */
export type CapabilityFlags = Record<ConnectorCapability, boolean>;

export interface ConnectorAccount {
  connectorId: string;
  /** Which account at the provider, when it is known (for Google, the address of the account). */
  account?: string;
  state: ConnectorState;
  /** When the tokens were last stored. */
  authenticatedAt?: string;
  updatedAt: string;
  lastError?: string;
}

export interface ConnectorServiceState {
  connectorId: string;
  serviceId: string;
  state: ConnectorState;
  /** The scopes the provider has granted for this service. */
  scopes: string[];
  enabled: CapabilityFlags;
  /** When a read or write last succeeded. */
  connectedAt?: string;
  updatedAt?: string;
  lastError?: string;
}

const LIMITS = { error: 500, account: 254, scope: 300 };

const noFlags = (): CapabilityFlags => ({ read: false, write: false, send: false });
const nowIso = (ms: number) => new Date(ms).toISOString();

const cleanReason = (reason: string): string => {
  const text = (typeof reason === "string" ? reason : "").replace(/\s+/g, " ").trim().slice(0, LIMITS.error);
  return text || "The provider did not say why.";
};

const cleanScopes = (scopes: readonly string[]): string[] => [...new Set((Array.isArray(scopes) ? scopes : [])
  .filter((scope): scope is string => typeof scope === "string" && scope.length > 0 && scope.length <= LIMITS.scope))];

type Row = Record<string, unknown>;

function accountOf(row: Row): ConnectorAccount {
  return {
    connectorId: row.connector_id as string,
    ...(typeof row.account === "string" && row.account && { account: row.account }),
    state: row.state as ConnectorState,
    ...(typeof row.authenticated_at === "string" && { authenticatedAt: row.authenticated_at }),
    updatedAt: row.updated_at as string,
    ...(typeof row.last_error === "string" && row.last_error && { lastError: row.last_error }),
  };
}

function serviceOf(row: Row): ConnectorServiceState {
  let scopes: string[] = [];
  try {
    scopes = cleanScopes(JSON.parse(row.scopes as string) as string[]);
  } catch { /* A row that cannot be read has no granted scope. */ }
  return {
    connectorId: row.connector_id as string,
    serviceId: row.service_id as string,
    state: row.state as ConnectorState,
    scopes,
    enabled: { read: row.enabled_read === 1, write: row.enabled_write === 1, send: row.enabled_send === 1 },
    ...(typeof row.connected_at === "string" && { connectedAt: row.connected_at }),
    updatedAt: row.updated_at as string,
    ...(typeof row.last_error === "string" && row.last_error && { lastError: row.last_error }),
  };
}

const discovered = (connectorId: string, serviceId: string): ConnectorServiceState => ({
  connectorId, serviceId, state: "discovered", scopes: [], enabled: noFlags(),
});

export class ConnectorStore {
  constructor(private readonly db: OneDb, private readonly now: () => number = Date.now, readonly accountId: string = LEGACY_CONNECTOR_ACCOUNT_ID) {
    assertConnectorAccountId(accountId);
    installAccountSchema(db);
  }

  belongsTo(db: OneDb): boolean { return this.db === db; }

  /** Device-local instances for this connector; the label is display-only, never an authorization identity. */
  accounts(connectorId: string): Array<ConnectorAccount & { accountId: string }> {
    this.define(connectorId);
    const rows = this.db.sqlite.prepare("SELECT * FROM connector_accounts WHERE connector_id = ? ORDER BY account_id").all(connectorId) as Row[];
    return rows.map(row=>({...accountOf(row), accountId:row.account_id as string}));
  }

  /** The account row, when the connector has one. A connector that was never set up has none. */
  account(connectorId: string): ConnectorAccount | undefined {
    const row = this.db.sqlite.prepare("SELECT * FROM connector_accounts WHERE connector_id = ? AND account_id = ?").get(connectorId, this.accountId);
    return row ? accountOf(row as Row) : undefined;
  }

  /** One service. A service of the catalog that was never reached is `discovered`, with nothing turned on. */
  service(connectorId: string, serviceId: string): ConnectorServiceState | undefined {
    const row = this.rowOf(connectorId, serviceId);
    if (row) return serviceOf(row);
    return connectorService(connectorId, serviceId) ? discovered(connectorId, serviceId) : undefined;
  }

  /** Every service of the connector: the catalog's in their order, then any row the catalog no longer lists. */
  services(connectorId: string): ConnectorServiceState[] {
    const known = connectorDefinition(connectorId)?.services ?? [];
    const rows = new Map((this.db.sqlite.prepare("SELECT * FROM connector_services WHERE connector_id = ? AND account_id = ? ORDER BY rowid").all(connectorId, this.accountId) as Row[])
      .map((row) => [row.service_id as string, serviceOf(row)]));
    const listed = known.map((service) => rows.get(service.id) ?? discovered(connectorId, service.id));
    for (const service of known) rows.delete(service.id);
    return [...listed, ...rows.values()];
  }

  /** The OAuth client of the connector was saved, or the user set it up again. Nothing was checked at the provider yet. */
  markConfigured(connectorId: string): ConnectorAccount {
    this.define(connectorId);
    const from = this.account(connectorId);
    assertTransition(from?.state ?? "discovered", "configured", connectorId);
    const at = nowIso(this.now());
    this.db.sqlite.prepare("INSERT INTO connector_accounts (connector_id, account_id, account, state, updated_at, authenticated_at, last_error) VALUES (?, ?, ?, 'configured', ?, NULL, NULL) "
      + "ON CONFLICT(connector_id, account_id) DO UPDATE SET state = 'configured', updated_at = excluded.updated_at, last_error = NULL")
      .run(connectorId, this.accountId, from?.account ?? null, at);
    return this.account(connectorId)!;
  }

  /** The user has started to connect one service. A service already authenticated or connected stays so. */
  markServiceRequested(connectorId: string, serviceId: string): ConnectorServiceState {
    this.define(connectorId, serviceId);
    const from = this.service(connectorId, serviceId)!;
    if (from.state === "authenticated" || from.state === "connected") return from;
    assertTransition(from.state, "configured", `${connectorId}/${serviceId}`);
    this.writeService(connectorId, serviceId, { state: "configured" });
    return this.service(connectorId, serviceId)!;
  }

  /**
   * The token exchange succeeded and the provider granted these scopes to one service. The requested capabilities
   * are turned on; a capability this build cannot use is refused instead of being shown as on.
   */
  markAuthenticated(connectorId: string, input: { serviceId: string; scopes: readonly string[]; capabilities?: readonly ConnectorCapability[]; account?: string }): void {
    const { serviceId, capabilities = [] } = input;
    this.define(connectorId, serviceId);
    for (const capability of capabilities) {
      if (!isCapabilityAvailable(connectorId, serviceId, capability)) {
        throw new ConnectorError(`${connectorService(connectorId, serviceId)?.name ?? serviceId} ${capability} is not available in this build.`);
      }
    }
    const account = this.account(connectorId);
    assertTransition(account?.state ?? "discovered", "authenticated", connectorId);
    const from = this.service(connectorId, serviceId)!;
    assertTransition(from.state, "authenticated", `${connectorId}/${serviceId}`);
    const at = nowIso(this.now());
    const label = input.account === undefined ? account?.account ?? null : input.account.slice(0, LIMITS.account) || null;
    this.db.sqlite.prepare("INSERT INTO connector_accounts (connector_id, account_id, account, state, updated_at, authenticated_at, last_error) VALUES (?, ?, ?, 'authenticated', ?, ?, NULL) "
      + "ON CONFLICT(connector_id, account_id) DO UPDATE SET account = ?, state = 'authenticated', updated_at = excluded.updated_at, authenticated_at = excluded.authenticated_at, last_error = NULL")
      .run(connectorId, this.accountId, label, at, at, label);
    const enabled = { ...from.enabled };
    for (const capability of capabilities) enabled[capability] = true;
    this.writeService(connectorId, serviceId, { state: "authenticated", scopes: cleanScopes(input.scopes), enabled, clearError: true });
  }

  /** Previously saved scope evidence may narrow with a new token. Never add scopes to unrelated services. */
  retainGrantedScopes(connectorId: string, granted: readonly string[]): void {
    this.define(connectorId);
    const allowed = new Set(granted);
    this.db.transaction(() => {
      for (const service of this.services(connectorId)) {
        const scopes = service.scopes.filter(scope => allowed.has(scope));
        if (scopes.length !== service.scopes.length) this.writeService(connectorId, service.serviceId, { scopes });
      }
    });
  }

  /** A read or write at the provider succeeded. */
  markConnected(connectorId: string, serviceId: string): void {
    this.define(connectorId, serviceId);
    const from = this.service(connectorId, serviceId)!;
    assertTransition(from.state, "connected", `${connectorId}/${serviceId}`);
    const at = nowIso(this.now());
    this.writeService(connectorId, serviceId, { state: "connected", connectedAt: at, clearError: true });
    const account = this.account(connectorId);
    if (account && canTransition(account.state, "connected")) {
      this.db.sqlite.prepare("UPDATE connector_accounts SET state = 'connected', updated_at = ?, last_error = NULL WHERE connector_id = ? AND account_id = ?").run(at, connectorId, this.accountId);
    }
  }

  /**
   * Something failed. With a service, only that service shows the error; without one, the account does (such as a
   * sign-in that did not finish).
   */
  markError(connectorId: string, reason: string, serviceId?: string): void {
    this.define(connectorId, serviceId);
    const text = cleanReason(reason);
    if (serviceId === undefined) {
      const from = this.account(connectorId)?.state ?? "discovered";
      assertTransition(from, "error", connectorId);
      this.db.sqlite.prepare("UPDATE connector_accounts SET state = 'error', last_error = ?, updated_at = ? WHERE connector_id = ? AND account_id = ?").run(text, nowIso(this.now()), connectorId, this.accountId);
      return;
    }
    const from = this.service(connectorId, serviceId)!;
    assertTransition(from.state, "error", `${connectorId}/${serviceId}`);
    this.writeService(connectorId, serviceId, { state: "error", error: text });
  }

  /**
   * The sign-in is no longer good: the provider ended the token, or a granted scope is missing. With a service, only
   * that service needs the user again; without one, the whole account and every service that was in use do.
   */
  markNeedsReauth(connectorId: string, reason: string, serviceId?: string): void {
    this.define(connectorId, serviceId);
    const text = cleanReason(reason), at = nowIso(this.now());
    if (serviceId !== undefined) {
      const from = this.service(connectorId, serviceId)!;
      assertTransition(from.state, "needs_reauth", `${connectorId}/${serviceId}`);
      this.writeService(connectorId, serviceId, { state: "needs_reauth", error: text });
      return;
    }
    const from = this.account(connectorId)?.state ?? "discovered";
    assertTransition(from, "needs_reauth", connectorId);
    this.db.sqlite.prepare("UPDATE connector_accounts SET state = 'needs_reauth', last_error = ?, updated_at = ? WHERE connector_id = ? AND account_id = ?").run(text, at, connectorId, this.accountId);
    for (const service of this.services(connectorId)) {
      if (["authenticated", "connected", "error"].includes(service.state)) {
        this.writeService(connectorId, service.serviceId, { state: "needs_reauth", error: text });
      }
    }
  }

  /** The user disconnected. Every service that was set up is revoked, and what was turned on and granted is cleared. */
  markRevoked(connectorId: string): void {
    this.define(connectorId);
    // First, so that nothing which goes wrong below leaves it.
    forgetHomeLooks(this.db, `${connectorId}/${this.accountId}`);
    const at = nowIso(this.now());
    const account = this.account(connectorId);
    if (account) {
      assertTransition(account.state, "revoked", connectorId);
      this.db.sqlite.prepare("UPDATE connector_accounts SET state = 'revoked', updated_at = ?, authenticated_at = NULL, last_error = NULL WHERE connector_id = ? AND account_id = ?").run(at, connectorId, this.accountId);
    }
    for (const service of this.services(connectorId)) {
      if (!service.updatedAt || service.state === "discovered" || service.state === "revoked") continue;
      this.writeService(connectorId, service.serviceId, { state: "revoked", scopes: [], enabled: noFlags(), connectedAt: null, clearError: true });
    }
  }

  /**
   * Turns one capability of a service on or off. On needs a granted sign-in and a capability this build can use;
   * off always works. Turning off stops Solum from using the scope: Google revokes a grant only as a whole, on
   * disconnect.
   */
  setEnabled(connectorId: string, serviceId: string, capability: ConnectorCapability, on: boolean): ConnectorServiceState {
    this.define(connectorId, serviceId);
    if (!CONNECTOR_CAPABILITIES.includes(capability)) throw new ConnectorError(`There is no capability called ${String(capability)}.`);
    const service = connectorService(connectorId, serviceId)!;
    const current = this.service(connectorId, serviceId)!;
    if (on) {
      if (!isCapabilityAvailable(connectorId, serviceId, capability)) throw new ConnectorError(`${service.name} ${capability} is not available in this build.`);
      if (!["authenticated", "connected", "error"].includes(current.state)) throw new ConnectorError(`Connect ${service.name} first.`);
    }
    if (!this.rowOf(connectorId, serviceId)) return current;
    const enabled = { ...current.enabled, [capability]: on };
    this.writeService(connectorId, serviceId, { enabled });
    return this.service(connectorId, serviceId)!;
  }

  private define(connectorId: string, serviceId?: string): void {
    if (!connectorDefinition(connectorId)) throw new ConnectorError(`There is no connector called ${connectorId}.`);
    if (serviceId !== undefined && !connectorService(connectorId, serviceId)) throw new ConnectorError(`${connectorId} has no service called ${serviceId}.`);
  }

  private rowOf(connectorId: string, serviceId: string): Row | undefined {
    return this.db.sqlite.prepare("SELECT * FROM connector_services WHERE connector_id = ? AND account_id = ? AND service_id = ?").get(connectorId, this.accountId, serviceId) as Row | undefined;
  }

  private writeService(connectorId: string, serviceId: string, change: {
    state?: ConnectorState; scopes?: string[]; enabled?: CapabilityFlags; error?: string; clearError?: boolean; connectedAt?: string | null;
  }): void {
    const current = this.service(connectorId, serviceId)!;
    const state = change.state ?? current.state;
    const scopes = change.scopes ?? current.scopes;
    const enabled = change.enabled ?? current.enabled;
    const connectedAt = change.connectedAt !== undefined ? change.connectedAt : current.connectedAt ?? null;
    const error = change.clearError ? null : change.error ?? current.lastError ?? null;
    this.db.sqlite.prepare("INSERT INTO connector_services (connector_id, account_id, service_id, state, scopes, enabled_read, enabled_write, enabled_send, updated_at, connected_at, last_error) "
      + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(connector_id, account_id, service_id) DO UPDATE SET state = excluded.state, scopes = excluded.scopes, enabled_read = excluded.enabled_read, "
      + "enabled_write = excluded.enabled_write, enabled_send = excluded.enabled_send, updated_at = excluded.updated_at, connected_at = excluded.connected_at, last_error = excluded.last_error")
      .run(connectorId, this.accountId, serviceId, state, JSON.stringify(cleanScopes(scopes)), Number(enabled.read), Number(enabled.write), Number(enabled.send),
        nowIso(this.now()), connectedAt, error);
  }
}

const hasTable = (sqlite: DatabaseSync, name: string) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = ?").get(name);

/**
 * In a database that a restore has put in place: a connector starts over from `discovered` and asks the user again.
 * Tokens are not in a backup, and the yes to a connection counts only on the device where it was given.
 */
export function clearRestoredConnectors(sqlite: DatabaseSync): void {
  if (hasTable(sqlite, "connector_services")) sqlite.exec("DELETE FROM connector_services");
  if (hasTable(sqlite, "connector_accounts")) sqlite.exec("DELETE FROM connector_accounts");
}
