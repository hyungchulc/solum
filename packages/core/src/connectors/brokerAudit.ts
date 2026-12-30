import type { OneDb } from "../db/oneDb.js";
import { assertConnectorAccountId, LEGACY_CONNECTOR_ACCOUNT_ID } from "./connectorStore.js";
import { PermissionStore, type PermissionAuditEntry } from "../security/permissions.js";

/**
 * Audit entries for the connection broker (#521, slice 2 of docs/research/connector-catalog.md).
 *
 * The record carries only who asked (the agent), what it asked (connector, service, action) and the verdict
 * (`allow`, `deny` or `ask`). It is written to the #188 permission audit log (`permission_audit`) under the subject
 * `connector:<connector>/<service>`. There is no field for a message body, a token, a secret or any other provider
 * content, and the builder never copies caller text into the record: a reason is built from the fixed fields alone.
 */

export const CONNECTION_AUDIT_EVENTS = ["granted", "revoked", "used", "denied"] as const;
export type ConnectionAuditEvent = typeof CONNECTION_AUDIT_EVENTS[number];

export const CONNECTION_AUDIT_DECISIONS = ["allow", "deny", "ask"] as const;
export type ConnectionAuditDecision = typeof CONNECTION_AUDIT_DECISIONS[number];

export const CONNECTION_AUDIT_LIMITS = {
  agent: 180, connector: 80, service: 80, action: 100, grantId: 200,
} as const;

/** What the broker passes in. Nothing else is accepted: no body, no token, no free text. */
export interface ConnectionAuditInput {
  event: ConnectionAuditEvent;
  agentId: string;
  connectorId: string;
  /** Opaque device-local account ID, never the provider subject or email. */
  accountId?: string;
  serviceId: string;
  action: string;
  decision: ConnectionAuditDecision;
  grantId?: string;
}

/** The closed record that goes to `PermissionStore.noteConnection`. */
export interface ConnectionAuditRecord {
  event: ConnectionAuditEvent;
  subject: { kind: "connector"; id: string };
  target: string;
  actor: string;
  decision: ConnectionAuditDecision;
  reason: string;
  grantId?: string;
}

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;
const ID = /^[A-Za-z0-9_-]+$/;
const ACTION = /^[A-Za-z0-9_.:-]+$/;
const normalize = (text: string) => text.normalize("NFC");

function cleanText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw new TypeError(`${field} must be text.`);
  if (CONTROL_CHARS.test(value)) throw new TypeError(`${field} must not contain control characters.`);
  const clean = normalize(value).trim();
  if (!clean) throw new TypeError(`${field} must not be empty.`);
  if (clean.length > max) throw new TypeError(`${field} must be at most ${max} characters.`);
  return clean;
}

function cleanId(value: unknown, field: string, max: number): string {
  const clean = cleanText(value, field, max);
  if (!ID.test(clean)) throw new TypeError(`${field} is not a valid identifier.`);
  return clean;
}

/**
 * Builds the one audit record for a connection broker decision. Every field is checked and the result contains only
 * the fields below; anything else on the input (a mail body, a token, a secret, an agent's reason) is never copied.
 */
export function buildConnectionAuditEntry(input: ConnectionAuditInput): ConnectionAuditRecord {
  if (!input || typeof input !== "object") throw new TypeError("A connection audit entry is required.");
  if (!(CONNECTION_AUDIT_EVENTS as readonly string[]).includes(input.event)) throw new TypeError("Unknown connection audit event.");
  if (!(CONNECTION_AUDIT_DECISIONS as readonly string[]).includes(input.decision)) throw new TypeError("Unknown connection audit decision.");
  const agentId = cleanText(input.agentId, "The agent id", CONNECTION_AUDIT_LIMITS.agent);
  const connectorId = cleanId(input.connectorId, "The connector id", CONNECTION_AUDIT_LIMITS.connector);
  const serviceId = cleanId(input.serviceId, "The service id", CONNECTION_AUDIT_LIMITS.service);
  const action = cleanText(input.action, "The action", CONNECTION_AUDIT_LIMITS.action);
  if (!ACTION.test(action)) throw new TypeError("The action is not a valid connection action.");
  const grantId = input.grantId === undefined ? undefined : cleanText(input.grantId, "The grant id", CONNECTION_AUDIT_LIMITS.grantId);
  const accountId=input.accountId??LEGACY_CONNECTOR_ACCOUNT_ID;
  assertConnectorAccountId(accountId);
  const subjectId = accountId===LEGACY_CONNECTOR_ACCOUNT_ID?`${connectorId}/${serviceId}`:`${connectorId}/${accountId}/${serviceId}`;
  const actor = `agent:${agentId}`;
  const reason = input.event === "granted"
    ? `Allowed ${actor} for ${subjectId} ${action}.`
    : input.event === "revoked"
      ? `Revoked ${actor} for ${subjectId} ${action}.`
      : input.decision === "ask"
        ? `Agent ${agentId} asked for ${subjectId} ${action}; waiting for the user.`
        : input.event === "used"
          ? `Used ${subjectId} ${action} as ${actor}.`
          : `Refused ${actor} for ${subjectId} ${action}.`;
  return {
    event: input.event,
    subject: { kind: "connector", id: subjectId },
    target: action,
    actor,
    decision: input.decision,
    reason,
    ...(grantId !== undefined && { grantId }),
  };
}

/** Writes and reads the broker's entries in the #188 permission audit log. */
export class ConnectionAudit {
  private readonly permissions: PermissionStore;

  constructor(db: OneDb, permissions = new PermissionStore(db)) {
    this.permissions = permissions;
  }

  record(input: ConnectionAuditInput): ConnectionAuditRecord {
    const entry = buildConnectionAuditEntry(input);
    this.permissions.noteConnection(entry);
    return entry;
  }

  /** Newest first, only the broker's own entries. */
  list(limit = 100): PermissionAuditEntry[] {
    return this.permissions.listConnectionAudit(limit);
  }
}
