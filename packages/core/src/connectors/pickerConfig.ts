import type { OneDb } from "../db/oneDb.js";
import { Credentials } from "../security/credentials.js";
import { CONNECTOR_CREDENTIALS_FOLDER } from "./google.js";
import { assertConnectorAccountId, connectorCredentialName, LEGACY_CONNECTOR_ACCOUNT_ID } from "./connectorStore.js";

/**
 * The Google Drive Picker's configuration (#521, slice 4a of docs/research/connector-catalog.md).
 *
 * The Picker page opens Google's picker with two values from the user's own Google Cloud project: the app ID
 * (the Cloud project number) and the Picker API key. The API key is a secret: it is kept in `Credentials` next
 * to the Google OAuth client (`credentials-connectors`, the OS keychain where there is one), never in settings,
 * One DB, a backup, an export or a log. The app ID is not a secret, but it is kept beside the key in the same
 * store so the two are saved and removed together and neither reaches the database.
 *
 * What this module returns to the app is `{ configured, appId }` only. The API key is never part of a view, an
 * error or an audit target: an error names the field and the rule, never the value that was given. Only `appId`
 * and `apiKey` are read from an input; anything else on it (a token, an account, a body) is ignored.
 *
 * The configuration belongs to this device and its workspace: it is not synced or exported, and it stays when
 * the Google account is disconnected (it is the user's Cloud project, not the account's grant). Deleting it is
 * its own explicit action in the daemon (`DELETE /api/connectors/google/drive/picker-config`).
 *
 * The daemon routes that serve this store are in `packages/daemon/src/pickerConfig.ts`.
 */

export const DRIVE_PICKER_CONFIG = {
  /** The name of the Picker API key in `Credentials` (the keychain where there is one). */
  apiKeyName: "google-picker-api-key",
  /** The name of the Picker app ID (the Google Cloud project number) in `Credentials`. */
  appIdName: "google-picker-app-id",
  /** Most digits of a Google Cloud project number. */
  appIdMax: 20,
  /** Shortest Picker API key taken. Google's keys are 39 characters; a shorter text is refused as not a key. */
  apiKeyMin: 20,
  /** Longest Picker API key taken. */
  apiKeyMax: 256,
} as const;

/** What the app may see of the Picker configuration: never the API key. */
export interface DrivePickerConfigView {
  /** True only when both the app ID and the API key are stored: the Picker needs both to open. */
  configured: boolean;
  /** The Google Cloud project number that was saved, or null when none is stored or it cannot be read. */
  appId: string | null;
}

/** What a save may carry. Any other field is ignored and never stored. */
export interface DrivePickerConfigInput {
  appId?: string;
  apiKey?: string;
}

/** A Google Cloud project number: digits, no leading zero, at most 20 of them. */
const APP_ID = /^[1-9][0-9]{0,19}$/;
/** A Picker API key as Google gives it: 20 to 256 characters of letters, digits, `-` or `_`. */
const API_KEY = /^[A-Za-z0-9_-]{20,256}$/;

/**
 * The Picker app ID is the Google Cloud project number: digits only, no leading zero, at most 20 characters.
 * Surrounding blanks are trimmed; anything else is refused without repeating the value in the error.
 */
export function cleanPickerAppId(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("The Picker app ID must be text.");
  const appId = value.trim();
  if (!APP_ID.test(appId)) {
    throw new TypeError(`The Picker app ID must be the Google Cloud project number: digits only, at most ${DRIVE_PICKER_CONFIG.appIdMax} characters.`);
  }
  return appId;
}

/**
 * A Picker API key is 20 to 256 characters of letters, digits, `-` or `_` (Google's keys start with `AIza` and
 * are 39 characters). Surrounding blanks are trimmed; anything else is refused without repeating the value.
 */
export function cleanPickerApiKey(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("The Picker API key must be text.");
  const apiKey = value.trim();
  if (!API_KEY.test(apiKey)) {
    throw new TypeError(`The Picker API key must be ${DRIVE_PICKER_CONFIG.apiKeyMin} to ${DRIVE_PICKER_CONFIG.apiKeyMax} characters of letters, digits, '-' or '_'.`);
  }
  return apiKey;
}

/**
 * Validates what a save carries and returns only the clean fields. Only `appId` and `apiKey` are read; a token,
 * an account or anything else on the input is ignored. At least one of the two must be given; `null` counts as
 * left out, while an empty or malformed text is refused.
 */
export function pickerConfigInputOf(input: unknown): DrivePickerConfigInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("The Google Drive Picker configuration must be an object.");
  const raw = input as Record<string, unknown>;
  const appId = raw.appId === undefined || raw.appId === null ? undefined : cleanPickerAppId(raw.appId);
  const apiKey = raw.apiKey === undefined || raw.apiKey === null ? undefined : cleanPickerApiKey(raw.apiKey);
  if (appId === undefined && apiKey === undefined) throw new TypeError("Give the Google Drive Picker app ID, its API key, or both.");
  return { ...(appId !== undefined && { appId }), ...(apiKey !== undefined && { apiKey }) };
}

/**
 * The Picker configuration of one workspace: the app ID and the API key in `Credentials` under
 * `credentials-connectors`, in the same folder as the Google OAuth client and tokens. It holds no database
 * state of its own. A save keeps a value it was not given, so the app ID and the key can be changed one at a
 * time without sending the other back; `configured` is true only when both are stored and well-formed.
 */
export class DrivePickerConfigStore {
  private readonly credentials: Credentials;
  /** The app ID is no secret. It is here after the first time that somebody needed it. */
  private seen: DrivePickerConfigView | undefined;

  constructor(db: OneDb, credentials: Credentials = new Credentials(db.workspaceDir, CONNECTOR_CREDENTIALS_FOLDER), readonly accountId: string = LEGACY_CONNECTOR_ACCOUNT_ID) {
    assertConnectorAccountId(accountId);
    if (!credentials.belongsTo(db.workspaceDir, CONNECTOR_CREDENTIALS_FOLDER)) throw new TypeError("Picker credentials belong to another workspace or folder.");
    this.credentials = credentials;
  }

  private key(name:string):string { return connectorCredentialName(this.accountId,name); }

  /** Whether the app ID and the API key are both stored; the view carries the app ID only, never the key. */
  async view(): Promise<DrivePickerConfigView> {
    const appId = await this.storedAppId();
    const apiKey = await this.credentials.get(this.key(DRIVE_PICKER_CONFIG.apiKeyName));
    const key = typeof apiKey === "string" ? apiKey.trim() : "";
    return this.seen = { configured: appId !== null && API_KEY.test(key), appId };
  }

  /** For a look at the state, such as on the dashboard. It reads nothing, so at first it knows only whether both are there. */
  state(): DrivePickerConfigView {
    return this.seen ?? { configured: this.credentials.saved(this.key(DRIVE_PICKER_CONFIG.appIdName)) && this.credentials.saved(this.key(DRIVE_PICKER_CONFIG.apiKeyName)), appId: null };
  }

  /** Saves the app ID, the API key or both. A value left out keeps what is already stored. */
  async save(input: DrivePickerConfigInput): Promise<DrivePickerConfigView> {
    if (input.appId !== undefined) await this.credentials.add(this.key(DRIVE_PICKER_CONFIG.appIdName), input.appId);
    if (input.apiKey !== undefined) await this.credentials.add(this.key(DRIVE_PICKER_CONFIG.apiKeyName), input.apiKey);
    return this.view();
  }

  /** True when an app ID or an API key is stored, even an incomplete pair. */
  hasStored(): boolean {
    return this.credentials.saved(this.key(DRIVE_PICKER_CONFIG.appIdName)) || this.credentials.saved(this.key(DRIVE_PICKER_CONFIG.apiKeyName));
  }

  /** Removes the stored app ID and API key. Calling it with nothing stored changes nothing. */
  async clear(): Promise<void> {
    this.seen = undefined;
    await this.credentials.delete(this.key(DRIVE_PICKER_CONFIG.appIdName));
    await this.credentials.delete(this.key(DRIVE_PICKER_CONFIG.apiKeyName));
  }

  /** A stored app ID that is still a valid project number; anything else is treated as not stored. */
  private async storedAppId(): Promise<string | null> {
    const text = await this.credentials.get(this.key(DRIVE_PICKER_CONFIG.appIdName));
    if (typeof text !== "string") return null;
    const appId = text.trim();
    return APP_ID.test(appId) ? appId : null;
  }
}
