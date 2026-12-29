import { assertExecutionAllowed, type SyncStatus } from "@solum/core";
import type { SolumContext } from "./app.js";
import { InputError, optString, reqEnum, reqString, type Input } from "./validate.js";

const UI_ACTOR = "desktop_ui";
interface SyncCall { ctx: SolumContext; params: string[]; body: Input }
type Answer = { sync: SyncStatus };

const allow = ({ db }: SolumContext, target: string) => assertExecutionAllowed(
  { action: "settings_change", target, provenance: "user_direct", actor: UI_ACTOR }, (decision) => db.recordAudit({ ...decision, actor: UI_ACTOR }),
);
export const syncStatus = ({ ctx }: SyncCall): Answer => ({ sync: ctx.sync.status() });

/** Whether a folder has a sync folder of Solum already, before the user is asked for a passphrase. */
export const lookAtSync = async ({ ctx, body }: SyncCall) => ({ there: await ctx.sync.look(reqString(body, "dir")) });

/** The first sync can take long, so the answer does not wait for it. */
export async function startSyncing(call: SyncCall): Promise<Answer> {
  const { ctx, body } = call, dir = reqString(body, "dir"), expects = reqEnum(body, "expects", ["new", "join"]), passphrase = reqString(body, "passphrase");
  allow(ctx, `sync with the folder ${dir}`);
  await ctx.sync.start({ dir, passphrase, expects, name: optString(body, "name") ?? "" });
  void ctx.sync.run();
  return syncStatus(call);
}

export async function syncNow(call: SyncCall): Promise<Answer> {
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
