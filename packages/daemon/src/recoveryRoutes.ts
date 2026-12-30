import { assertExecutionAllowed, clearCrashLog, clearErrorLog, isIncognito, noteError, readErrorLog, recoveryStatus, setSafeMode } from "@solum/core";
import type { SolumContext } from "./app.js";
import { InputError, optBoolean, reqString, type Input } from "./validate.js";
import { VERSION } from "./version.js";

interface RecoveryCall {
  ctx: SolumContext;
  body: Input;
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
  return { recovery: { ...recovery, restartRequired, errors: readErrorLog(ctx.workspaceDir) } };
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
  return recoveryOf(ctx);
}

/** The name of a class of errors, and the name of a part of the app or a file of it with its line and column. A path is refused, because it can hold a name. */
const APP_KIND = /^[A-Z][A-Za-z0-9]{0,59}$/, APP_PLACE = /^(?!.*\.\.)[A-Za-z_$][\w$.-]{0,79}(?::\d{1,7}){0,2}$/;

/** Takes an error of the app's window into the log of errors (#727). The app sends only these two, and anything else is refused. */
export function noteAppError({ ctx, body }: RecoveryCall) {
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
