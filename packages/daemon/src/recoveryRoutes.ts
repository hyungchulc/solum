import { assertExecutionAllowed, clearCrashLog, clearErrorLog, isIncognito, markStop, noteError, Notices, readErrorLog, recoveryStatus, setSafeMode, stopNotice } from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import { InputError, optBoolean, reqEnum, reqString, type Input } from "./validate.js";
import { VERSION } from "./version.js";

interface RecoveryCall {
  ctx: SolumContext;
  body: Input;
  asked: boolean;
}

const UI_ACTOR = "desktop_ui";

/**
 * Safe mode and the local crash log of this workspace (#190). `restartRequired` is true when safe mode is on and a
 * plugin's code was loaded in this process before: the hub stops calling it at once, but timers the plugin started
 * itself cannot be stopped from outside, so a restart is what makes safe mode fully in effect.
 */
function recoveryOf(ctx: SolumContext) {
  const recovery = recoveryStatus(ctx.workspaceDir);
  const restartRequired = recovery.safeMode.on && ctx.memoryHub.pluginsLoaded().length > 0;
  const stop = stopNotice(ctx.db);
  return { recovery: { ...recovery, restartRequired, errors: readErrorLog(ctx.workspaceDir), ...(stop && { stop }) } };
}

export function readRecovery({ ctx }: RecoveryCall) {
  return recoveryOf(ctx);
}

/** Turns safe mode on for the next start and this one, or takes it off again. Only the user's app can ask. */
export function changeSafeMode({ ctx, body }: RecoveryCall) {
  const on = optBoolean(body, "on");
  if (on === undefined) throw new InputError("on must be true or false.");
  assertExecutionAllowed(
    { action: "settings_change", target: `safe mode ${on ? "on" : "off"}`, provenance: "user_direct", actor: UI_ACTOR },
    (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
  );
  setSafeMode(ctx.workspaceDir, on);
  if (on) ctx.appPlugins.stopAll();
  else ctx.taskLifecycle?.settleAnswers();
  return recoveryOf(ctx);
}

/** The app says that it shows what the last stop has cut off, or that the user has closed that. Then the bell counts it as seen, too. */
export async function seeStop({ ctx, body }: RecoveryCall) {
  const id = reqString(body, "id"), as = reqEnum(body, "as", ["told", "closed"]);
  markStop(ctx.workspaceDir, id, as);
  if (as === "closed") await new Notices(ctx.db, ctx.memoryHub).markSeen([`stop:${id}`]);
  return recoveryOf(ctx);
}

/** The name of a class of errors, and the name of a part of the app or a file of it with its line and column. A path is refused, because it can hold a name. */
const APP_KIND = /^[A-Z][A-Za-z0-9]{0,59}$/, APP_PLACE = /^(?!.*\.\.)[A-Za-z_$][\w$.-]{0,79}(?::\d{1,7}){0,2}$/;

/** Takes an error of the app's window into the log of errors (#727). The app sends only these two, and anything else is refused. The window can fail before it knows a workspace, so none is asked for. */
export function noteAppError({ ctx, body, asked }: RecoveryCall) {
  if (!asked) throw new HttpError(403, "This is a line in the log of errors, so the request needs the header X-Solum-Request: 1.");
  const kind = reqString(body, "kind"), place = reqString(body, "place");
  if (Object.keys(body).some((key) => key !== "kind" && key !== "place")) throw new InputError("Only kind and place are taken.");
  if (!APP_KIND.test(kind)) throw new InputError("kind must be the name of a class of errors, such as TypeError.");
  if (!APP_PLACE.test(place)) throw new InputError("place must be the name of a component, or a file with its line and column, without folders.");
  return { noted: !isIncognito(ctx.db) && noteError(ctx.workspaceDir, { kind, place, version: VERSION, from: "app" }) };
}

/** Empties the local crash log and the log of errors. */
export function clearRecoveryLog({ ctx }: RecoveryCall) {
  clearCrashLog(ctx.workspaceDir);
  clearErrorLog(ctx.workspaceDir);
  return recoveryOf(ctx);
}
