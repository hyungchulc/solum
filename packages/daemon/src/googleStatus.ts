import {
  connectorDefinition, DRIVE_READONLY_SCOPE, maskAccount, scopeStringsFor,
  type ConnectorCapability, type ConnectorService, type ConnectorServiceState, type ConnectorState,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { googleConnectionOf } from "./connectors.js";
import { pickedDriveFilesOf } from "./drivePicker.js";
import { drivePickerConfigOf } from "./pickerConfig.js";

/**
 * The Google Workspace status summary (#521, slice 5a): one read-only answer for the Connections screen with
 * everything it shows for Google at a glance — whether the account is connected, each catalog service's state and
 * granted read, the Drive Picker configuration, how many files were picked, and whether the advanced whole-Drive
 * `drive.readonly` scope was granted.
 *
 * - `GET /api/connectors/google/status` — no header needed, nothing is audited and nothing is changed: no sign-in
 *   or token renewal is started, Google is never called, no audit row and no setting is written. It only reads the
 *   connector state in One DB, the Picker configuration and the picked-file count.
 * - Never in the answer: an OAuth token, a refresh token, the client secret, the Picker API key, the full account
 *   address (only the masked label `o***@example.com`, the same `maskAccount` rule as `connections_list`), or the
 *   name, body or id of a picked file (only the count).
 *
 * The route lives in its own module so the shared connector routes and `app.ts` stay as they are: `app.ts` gains
 * one import line and one route line only.
 */

/** States in which a sign-in is still held: the grant counts for reading, as the broker's own check does. */
const ACTIVE_STATES: readonly ConnectorState[] = ["authenticated", "connected", "error"];
/** Account states that mean Google accepted the sign-in right now. A saved client, `needs_reauth` or `revoked` do not. */
const CONNECTED_STATES: readonly ConnectorState[] = ["authenticated", "connected"];

export interface GoogleServiceStatusView {
  /** The catalog id of the service (`gmail`, `drive`, ...), in catalog order. */
  id: string;
  /** The capabilities this build can use for the service now; empty for a service that is listed but not built (Chat). */
  available: ConnectorCapability[];
  /** Where the service's connection stands: `discovered` until the user connects it. */
  state: ConnectorState;
  /** How many scopes Google has granted for this service (the advanced ones included). */
  scopesCount: number;
  /**
   * The read capability is granted and usable now: the service is in an active state (not `needs_reauth`, `revoked`
   * or never connected), read is built for it in this build, and every read scope Solum asks for it is granted — or
   * for Google Drive, the advanced whole-Drive `drive.readonly` was granted.
   */
  grantedRead: boolean;
  /** Google Drive only: whether the advanced, restricted whole-Drive `drive.readonly` scope is among the granted scopes. */
  hasAdvancedDriveReadonly?: boolean;
}

export interface GoogleStatusView {
  /** The Google account holds a sign-in Google accepted (`authenticated` or `connected`). */
  connected: boolean;
  /**
   * The account address as the screen may show it, masked by the same rule as `connections_list`
   * (`owner@example.com` → `o***@example.com`), or null when no address is known or the account was disconnected.
   * Never the full address.
   */
  accountLabel: string | null;
  /** Every service of the Google connector in the catalog, then nothing else. */
  services: GoogleServiceStatusView[];
  picker: {
    /** Both the Picker app ID and its API key are stored. The API key itself is never part of this answer. */
    configured: boolean;
    /** The stored Google Cloud project number. Null when none is stored, or when nobody has needed it since Solum started: a look at the state reads nothing of the keychain. */
    appId: string | null;
    /** How many files were picked in the Google Drive Picker. The count only: never a name, a body or an id. */
    pickedCount: number;
  };
}

function serviceStatusOf(service: ConnectorService, state: ConnectorServiceState): GoogleServiceStatusView {
  // The flag the Drive adapter reads too: the allowlist of picked files is lifted exactly when drive.readonly is in
  // the stored granted scopes, whatever the service's state says right now.
  const hasAdvancedDriveReadonly = service.id === "drive" && state.scopes.includes(DRIVE_READONLY_SCOPE);
  // The scopes the default read consent asks for (the advanced ones left out).
  const readScopes = service.available.includes("read") ? scopeStringsFor("google", service.id, "read") : [];
  const active = ACTIVE_STATES.includes(state.state);
  const grantedRead = active && readScopes.length > 0 && (readScopes.every((scope) => state.scopes.includes(scope)) || hasAdvancedDriveReadonly);
  return {
    id: service.id,
    available: [...service.available],
    state: state.state,
    scopesCount: state.scopes.length,
    grantedRead,
    ...(service.id === "drive" && { hasAdvancedDriveReadonly }),
  };
}

/** The Google Workspace status summary. A plain read: no header, no audit, no write, no call to Google. */
export function googleStatus({ ctx }: { ctx: SolumContext }): GoogleStatusView {
  const google = googleConnectionOf(ctx.db), evidence = google.accountEvidence();
  const account = google.currentAccount(evidence);
  const services = (connectorDefinition("google")?.services ?? []).map((service) => serviceStatusOf(service, google.currentService(service.id, evidence)!));
  const picker = drivePickerConfigOf(ctx.db).state();
  const address = account?.state !== "revoked" ? account?.account?.trim() : undefined;
  return {
    connected: account !== undefined && CONNECTED_STATES.includes(account.state),
    accountLabel: address ? maskAccount(address) : null,
    services,
    picker: {
      configured: picker.configured,
      appId: picker.appId,
      pickedCount: pickedDriveFilesOf(ctx.db).count(),
    },
  };
}
