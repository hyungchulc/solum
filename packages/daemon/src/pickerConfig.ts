import {
  assertExecutionAllowed, DRIVE_PICKER_CONFIG, DrivePickerConfigStore, pickerConfigInputOf,
  type DrivePickerConfigInput, type DrivePickerConfigView, type OneDb,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import type { Input } from "./validate.js";

/**
 * The daemon's part of the Google Drive Picker configuration (#521, slice 4a of docs/research/connector-catalog.md).
 * The validation core, the Credentials store and the view are `pickerConfig.ts` in @solum/core; this module only
 * exposes the app's own port:
 *
 * - `GET /api/connectors/google/drive/picker-config` — `{ configured, appId }`. A plain read: no header, no
 *   audit, writes nothing, and never answers with the API key.
 * - `PUT /api/connectors/google/drive/picker-config` — body `{ appId?, apiKey? }`; saves the Google Cloud project
 *   number, the Picker API key, or both (a value left out keeps what is stored). Needs the header
 *   `X-Solum-Request: 1` (403 without it). A bad body, app ID or API key is 400 before anything is audited, and
 *   the error names the field and the rule, never the value. The API key is kept in `Credentials`
 *   (`credentials-connectors/google-picker-api-key`, the keychain where there is one) and is never in the
 *   answer, the audit log, the settings or the database. Only the two credential key names are in the audit
 *   target; the API key and the app ID value never are.
 * - `DELETE /api/connectors/google/drive/picker-config` — removes the stored app ID and API key and answers
 *   `{ configured: false, appId: null }`. Needs the header. With nothing stored it changes nothing and audits
 *   nothing; otherwise the removal is audited as `user_direct` `settings_change`.
 *
 * Every change is the user's own and recorded as a `user_direct` `settings_change` with fixed words only.
 * The Picker configuration is in code comments here: `docs/connectors.md` is left untouched in this lane because
 * the Google Meet slice (#585) edits it at the same time.
 */

const UI_ACTOR = "desktop_ui";
const HEADER = "X-Solum-Request: 1";

interface PickerConfigCall {
  ctx: SolumContext;
  body: Input;
  /** The request has the `X-Solum-Request: 1` header of the user's app. */
  asked: boolean;
}

/** One configuration store per workspace database, kept for the life of that database. */
const stores = new WeakMap<OneDb, DrivePickerConfigStore>();
export function drivePickerConfigOf(db: OneDb): DrivePickerConfigStore {
  let store = stores.get(db);
  if (!store) {
    store = new DrivePickerConfigStore(db);
    stores.set(db, store);
  }
  return store;
}

/** Every change here is the user's own, so it goes into the audit log as it is made. Only fixed words are in it. */
function authorize(ctx: SolumContext, target: string) {
  assertExecutionAllowed(
    { action: "settings_change", target, provenance: "user_direct", actor: UI_ACTOR },
    (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
  );
}

function requireAsked(asked: boolean, what: string): void {
  if (!asked) throw new HttpError(403, `${what} needs the header ${HEADER}.`);
}

/** The Picker configuration as the app may see it: `{ configured, appId }` only, never the API key. For whoever sets it up, so it reads the app ID. */
export function readDrivePickerConfig({ ctx }: { ctx: SolumContext }): Promise<DrivePickerConfigView> {
  return drivePickerConfigOf(ctx.db).view();
}

/**
 * Saves the Picker app ID (the Google Cloud project number), its API key, or both. The whole body is checked
 * before anything is audited, so a refused body leaves no audit entry and stores nothing. The audit target
 * names the credential keys that were saved — never the API key or the app ID value.
 */
export async function saveDrivePickerConfig({ ctx, body, asked }: PickerConfigCall): Promise<DrivePickerConfigView> {
  requireAsked(asked, "Saving the Google Drive Picker configuration");
  const input: DrivePickerConfigInput = pickerConfigInputOf(body);
  const names: string[] = [];
  if (input.appId !== undefined) names.push(DRIVE_PICKER_CONFIG.appIdName);
  if (input.apiKey !== undefined) names.push(DRIVE_PICKER_CONFIG.apiKeyName);
  authorize(ctx, `save the Google Drive Picker configuration (${names.join(", ")}) for Google Workspace`);
  return drivePickerConfigOf(ctx.db).save(input);
}

/**
 * Removes the stored app ID and API key. Without the header it does nothing; with nothing stored it changes
 * nothing and leaves no audit entry. Otherwise the removal is audited with fixed words only.
 */
export async function removeDrivePickerConfig({ ctx, asked }: PickerConfigCall): Promise<DrivePickerConfigView> {
  requireAsked(asked, "Removing the Google Drive Picker configuration");
  const store = drivePickerConfigOf(ctx.db);
  if (store.hasStored()) {
    authorize(ctx, "remove the Google Drive Picker configuration (google-picker-app-id, google-picker-api-key) for Google Workspace");
    await store.clear();
  }
  return store.state();
}
