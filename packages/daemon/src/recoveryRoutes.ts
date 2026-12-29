import { assertExecutionAllowed, clearCrashLog, recoveryStatus, setSafeMode } from "@solum/core";
import type { SolumContext } from "./app.js";
import { InputError, optBoolean, type Input } from "./validate.js";

interface RecoveryCall {
  ctx: SolumContext;
  body: Input;
}

const UI_ACTOR = "desktop_ui";

/** Safe mode and the local crash log of this workspace (#190). */
export function readRecovery({ ctx }: RecoveryCall) {
  return { recovery: recoveryStatus(ctx.workspaceDir) };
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
  return { recovery: recoveryStatus(ctx.workspaceDir) };
}

/** Empties the local crash log. */
export function clearRecoveryLog({ ctx }: RecoveryCall) {
  clearCrashLog(ctx.workspaceDir);
  return { recovery: recoveryStatus(ctx.workspaceDir) };
}
