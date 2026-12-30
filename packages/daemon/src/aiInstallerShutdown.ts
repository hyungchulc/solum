import type { SolumContext } from "./app.js";

/** The owned daemon's installer is terminal on close, not merely cleared for reuse in another generation.
 * Recovery-only contexts have no usable installer. No provider work begins here. The returned drain is awaited
 * before closing the workspace database (under the daemon's existing bounded shutdown deadline).
 */
export function bindAiInstallerShutdown(ctx: Pick<SolumContext, "aiInstaller" | "closing" | "recoveryOnly">): () => Promise<void> {
  if (ctx.recoveryOnly) return async () => {};
  const installer = ctx.aiInstaller;
  let stopped: Promise<void> | undefined;
  const stop = () => stopped ??= installer.close();
  const signal = ctx.closing?.signal;
  const onClose = () => { void stop().catch(() => { /* The owned shutdown drain reports a failure. */ }); };
  if (signal?.aborted) onClose();
  else signal?.addEventListener("abort", onClose, { once: true });
  return stop;
}
