import {
  assertExecutionAllowed, cleanPickedDriveFileId, DrivePick, GoogleSignInNeeded, PICKED_DRIVE_FILE_LIMITS, PickedDriveFiles, PickedDriveFilesError, pickedDriveFileInputOf,
  type DrivePickState, type GoogleConnection, type OneDb, type PickedDriveFile,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { accountBody, assertOwnerAccountCurrent, chosenAccount, ownerAccountCurrent, type GoogleAccountCall } from "./connectors.js";
import { HttpError } from "./refuse.js";
import { InputError, optCount, optString, reqString, type Input } from "./validate.js";

/**
 * The daemon's part of the Google Drive Picker's picked-file registry (#521, slice 3h of
 * docs/research/connector-catalog.md). The store, its validation and its bounds are the pure core of
 * `pickedDriveFiles.ts`; this module only exposes what the user explicitly picked in the Picker:
 *
 * - `GET /api/connectors/google/drive/picked` — the picked files, newest pick first (`limit` 1..200, 50 by default),
 *   with how many are kept and the most one workspace keeps. A read never writes and is not audited.
 * - `POST /api/connectors/google/drive/picked` — records one pick: `{ fileId, name?, mimeType? }`. Needs the header
 *   `X-Solum-Request: 1` (403 without it). Picking the same file again is idempotent (`created: false`), a bad file
 *   id, MIME type or body is 400, and a new file beyond 200 picked files is 409. Only those three fields are read;
 *   a body, a token or an account address on the request is ignored and never stored.
 * - `DELETE /api/connectors/google/drive/picked/:fileId` — removes one picked file; removing one that is not kept is
 *   not an error (`removed: false`). Needs the header.
 * - `DELETE /api/connectors/google/drive/picked` — removes every picked file and returns how many there were. Needs
 *   the header.
 *
 * Every change the user makes is audited as a `user_direct` settings change with a fixed target built here; a file
 * name, a file id, a body, a token or an account address is never written to the audit log. A refused or no-op
 * request leaves no audit entry. The picked files themselves leave with the Google connection on disconnect and on
 * a restore (`GoogleConnection.disconnect`, `clearRestoredPickedDriveFiles`).
 *
 * The routes above belong to the one connection of before there were accounts, and record what a caller says was
 * picked. The app uses the ones of an account below (`googleAccountRoutes.ts`), which are for the user's own app only:
 *
 * - `GET …/accounts/:accountId/drive/picked` — the same list for this account, and `pick`: where the last pick stands,
 *   in fixed words and counts.
 * - `POST …/accounts/:accountId/drive/pick` — opens a pick in Google's own picker: answers the address for the browser
 *   and until when Solum waits for it. What comes back is looked up with this account first (`DrivePick` in core).
 * - `DELETE …/accounts/:accountId/drive/picked/:fileId` — removes one.
 */

const UI_ACTOR = "desktop_ui";
const HEADER = "X-Solum-Request: 1";

interface PickedCall {
  ctx: SolumContext;
  params: string[];
  query: Input;
  body: Input;
  /** The request has the `X-Solum-Request: 1` header of the user's app. */
  asked: boolean;
}

/** One store per workspace database: it creates `drive_picked_files` the first time the database needs it. */
const stores = new WeakMap<OneDb, PickedDriveFiles>();
export function pickedDriveFilesOf(db: OneDb): PickedDriveFiles {
  let store = stores.get(db);
  if (!store) {
    store = new PickedDriveFiles(db);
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

export interface PickedDriveFilesView {
  files: PickedDriveFile[];
  /** How many picked files are kept now. */
  count: number;
  /** The most one workspace keeps. */
  max: number;
}

function viewOf(store: PickedDriveFiles, limit?: number): PickedDriveFilesView {
  return {
    files: store.list(limit === undefined ? {} : { limit }),
    count: store.count(),
    max: PICKED_DRIVE_FILE_LIMITS.maxFiles,
  };
}

/** The picked files, newest pick first. Reading changes nothing and needs no header. */
export function listPickedDriveFiles({ ctx, query }: PickedCall): PickedDriveFilesView {
  const limit = optCount(query, "limit");
  if (limit !== undefined && (limit < 1 || limit > PICKED_DRIVE_FILE_LIMITS.listMax)) {
    throw new InputError(`limit must be 1 to ${PICKED_DRIVE_FILE_LIMITS.listMax}.`);
  }
  return viewOf(pickedDriveFilesOf(ctx.db), limit);
}

/**
 * Records one file the user picked in the Google Drive Picker. The whole body is checked before anything is
 * audited, so a refused body leaves no audit entry; the audit target is fixed words only — never the file name, the
 * file id, the body, a token or an account address. Picking the same file again keeps one row (`created: false`).
 */
export function pickDriveFile({ ctx, body, asked }: PickedCall) {
  requireAsked(asked, "Recording a picked Google Drive file");
  const fileId = reqString(body, "fileId");
  const name = optString(body, "name");
  const mimeType = optString(body, "mimeType");
  const input = pickedDriveFileInputOf({
    fileId,
    ...(name !== undefined && { name }),
    ...(mimeType !== undefined && { mimeType }),
  });
  const store = pickedDriveFilesOf(ctx.db);
  if (store.get(input.fileId) === undefined && store.count() >= PICKED_DRIVE_FILE_LIMITS.maxFiles) {
    throw new HttpError(409, `Solum keeps at most ${PICKED_DRIVE_FILE_LIMITS.maxFiles} picked Google Drive files. Remove one first.`);
  }
  authorize(ctx, "record a file picked in the Google Drive picker for Google Workspace");
  let picked: { file: PickedDriveFile; created: boolean };
  try {
    picked = store.pick(input);
  } catch (error) {
    // The list filled between the check above and the write: the same refusal, as a conflict.
    if (error instanceof PickedDriveFilesError) throw new HttpError(409, error.message);
    throw error;
  }
  return { ...picked, ...viewOf(store) };
}

/** Removes one picked file. Removing a file that is not kept answers `removed: false` and changes nothing. */
export function forgetPickedDriveFile({ ctx, params, asked }: PickedCall) {
  requireAsked(asked, "Forgetting a picked Google Drive file");
  const fileId = cleanPickedDriveFileId(params[0] ?? "");
  const store = pickedDriveFilesOf(ctx.db);
  if (store.get(fileId) === undefined) return { removed: false, ...viewOf(store) };
  authorize(ctx, "forget a file picked in the Google Drive picker for Google Workspace");
  const removed = store.remove(fileId);
  return { removed, ...viewOf(store) };
}

/** Removes every picked file. With nothing picked, nothing changes and nothing is audited. */
export function forgetAllPickedDriveFiles({ ctx, asked }: PickedCall) {
  requireAsked(asked, "Forgetting the picked Google Drive files");
  const store = pickedDriveFilesOf(ctx.db);
  if (store.count() === 0) return { cleared: 0, ...viewOf(store) };
  authorize(ctx, "forget every file picked in the Google Drive picker for Google Workspace");
  return { cleared: store.clear(), ...viewOf(store) };
}

/** One pick at a time for each connection. An account that was connected anew is another one. */
const picks = new WeakMap<GoogleConnection, { files: PickedDriveFiles; pick: DrivePick }>();
function pickOf(db: OneDb, google: GoogleConnection) {
  let own = picks.get(google);
  if (!own) {
    const files = new PickedDriveFiles(db, Date.now, google.accountId);
    picks.set(google, own = { files, pick: new DrivePick(google, files) });
  }
  return own;
}

export interface AccountPickedFilesView extends PickedDriveFilesView {
  pick?: DrivePickState;
}
function accountView(db: OneDb, google: GoogleConnection): AccountPickedFilesView {
  const { files, pick } = pickOf(db, google), state = pick.state();
  // All of them, so that each one can be removed.
  return { ...viewOf(files, PICKED_DRIVE_FILE_LIMITS.listMax), ...(state && { pick: state }) };
}

export function accountPickedDriveFiles(call: GoogleAccountCall): AccountPickedFilesView {
  const google = chosenAccount(call);
  return accountView(call.ctx.db, google);
}

export async function pickInGoogleDrive(call: GoogleAccountCall) {
  const google = chosenAccount(call), current = ownerAccountCurrent(call), { db } = call.ctx;
  accountBody(call.body, []);
  const { pick } = pickOf(db, google);
  authorize(call.ctx, "choose files in the Google Drive picker for a Google account");
  let started: { address: string; until: string };
  try { started = await pick.begin(current); }
  catch (error) { throw error instanceof GoogleSignInNeeded ? new HttpError(409, error.message) : error; }
  assertOwnerAccountCurrent(call, current);
  return { accountId: google.accountId, ...started };
}

export function forgetAccountPickedDriveFile(call: GoogleAccountCall) {
  const google = chosenAccount(call), { db } = call.ctx, store = pickOf(db, google).files, fileId = cleanPickedDriveFileId(call.params[1] ?? "");
  if (!store.has(fileId)) return { removed: false, ...accountView(db, google) };
  authorize(call.ctx, "forget a file picked in the Google Drive picker for a Google account");
  return { removed: store.remove(fileId), ...accountView(db, google) };
}
