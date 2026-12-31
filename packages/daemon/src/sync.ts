import { assertExecutionAllowed, SYNC_KINDS, type SyncLook, type SyncStatus } from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError, refuse } from "./refuse.js";
import { InputError, optString, reqEnum, reqString, type Input } from "./validate.js";

/**
 * Whether this build offers sync at all. Off until somebody else than its author has looked at the security of it, and it was tried in the
 * packaged app: #189 asks for both first. With it on, sync is still off for everybody until they have looked and said yes.
 */
export const DEVICE_SYNC = false;

const UI_ACTOR = "desktop_ui";
interface SyncCall { ctx: SolumContext; params: string[]; body: Input }
type Answer = { sync: SyncStatus };

const allow = ({ db }: SolumContext, target: string) => assertExecutionAllowed(
  { action: "settings_change", target, provenance: "user_direct", actor: UI_ACTOR }, (decision) => db.recordAudit({ ...decision, actor: UI_ACTOR }),
);
export const syncStatus = ({ ctx }: SyncCall): Answer => ({ sync: ctx.sync.status() });

const kindsOf = (body: Input) => {
  const { kinds } = body;
  if (!Array.isArray(kinds)) throw new InputError("kinds must be a list.");
  return kinds as SyncStatus["kinds"];
};
/** For what nobody may do before there is a yes. Looking, saying yes, taking it back, and choosing between two versions that are both here need none. */
function agreed({ ctx }: SyncCall): void {
  if (!ctx.sync.status().on) throw refuse(403, "Device sync is off. Look at what would leave this computer, and say yes to that first.");
}

/** What would leave, and for where, before the user says yes to exactly that. It writes nothing. */
export const lookAtSync = async ({ ctx, body }: SyncCall): Promise<{ look: SyncLook }> => {
  const dir = optString(body, "dir");
  return { look: await ctx.sync.look({ ...(dir !== undefined && { dir }), kinds: kindsOf(body) }) };
};

/** The first sync can take long, so the answer does not wait for it. */
export async function startSyncing(call: SyncCall): Promise<Answer> {
  const { ctx, body } = call, dir = reqString(body, "dir"), passphrase = reqString(body, "passphrase"), kinds = kindsOf(body), seen = reqString(body, "seen");
  allow(ctx, `sync ${SYNC_KINDS.filter((kind) => kinds.includes(kind)).join(" and ")} with the folder ${dir}`);
  await ctx.sync.start({ dir, passphrase, kinds, seen, name: optString(body, "name") ?? "" });
  void ctx.sync.run();
  return syncStatus(call);
}

/** Less goes at once. More needs what `lookAtSync` has shown. */
export async function changeSync(call: SyncCall): Promise<Answer> {
  agreed(call);
  const { ctx, body } = call, kinds = kindsOf(body), seen = optString(body, "seen");
  allow(ctx, `sync only ${SYNC_KINDS.filter((kind) => kinds.includes(kind)).join(" and ")}`);
  await ctx.sync.change({ kinds, ...(seen !== undefined && { seen }) });
  void ctx.sync.run();
  return syncStatus(call);
}

export async function syncNow(call: SyncCall): Promise<Answer> {
  agreed(call);
  await call.ctx.sync.run();
  return syncStatus(call);
}

export async function stopSyncing(call: SyncCall): Promise<Answer> {
  const { remove } = call.body;
  if (typeof remove !== "boolean") throw new InputError("remove must be true or false.");
  allow(call.ctx, `turn sync off${remove ? " and remove the files of this device from the sync folder" : ""}`);
  await call.ctx.sync.stop({ remove });
  return syncStatus(call);
}

export async function forgetSyncDevice(call: SyncCall): Promise<Answer> {
  agreed(call);
  allow(call.ctx, `remove the files of the device ${call.params[0]!} from the sync folder`);
  await call.ctx.sync.forget(call.params[0]!);
  return syncStatus(call);
}

export function settleSyncConflict(call: SyncCall): Answer {
  const id = Number(call.params[0]);
  if (!Number.isSafeInteger(id)) throw new InputError("Not the id of a conflict.");
  call.ctx.sync.resolve(id, reqEnum(call.body, "keep", ["mine", "theirs", "both"]), reqString(call.body, "seen"));
  return syncStatus(call);
}

/** Sync belongs to the app of the open workspace, and not to any program on this computer that knows the header. */
export function gateSync({ sync }: SolumContext, managedWorkspace: boolean): void {
  if (!managedWorkspace) throw new HttpError(403, "Authenticated workspace sync request required.");
  if (sync.status().unavailable) throw new HttpError(403, "Device sync is not available in this build.");
}
