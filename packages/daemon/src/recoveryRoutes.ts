import { assertExecutionAllowed, clearCrashLog, recoveryStatus, setSafeMode } from "@solum/core";
import type { SolumContext } from "./app.js";
import { InputError, optBoolean, type Input } from "./validate.js";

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
  return { recovery: { ...recovery, restartRequired } };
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

/** Empties the local crash log. */
export function clearRecoveryLog({ ctx }: RecoveryCall) {
  clearCrashLog(ctx.workspaceDir);
  return recoveryOf(ctx);
}
