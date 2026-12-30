import { assertNoExchange, cancelRestore, restoreStatus } from "@solum/core";

/**
 * The user has called a restore off in the window of an app whose solumd does not come up (#726). solumd does it first thing
 * at its next start, while it has the workspace for itself, and then goes on with the workspace of before.
 */
export async function callOffRestore(workspaceDir: string, id: string): Promise<void> {
  const waiting = restoreStatus(workspaceDir);
  // Finished meanwhile, or another one that the user has not seen. Its note stays for the app to show.
  if (waiting?.id !== id || waiting.done) return;
  try {
    // It has begun to move the workspace, and from there it only goes on or takes everything back.
    assertNoExchange(workspaceDir);
  } catch (error) {
    console.error(`The restore was not cancelled: ${(error as Error).message}`);
    return;
  }
  // When this fails, the start fails: going on would restore what the user has just called off.
  await cancelRestore(workspaceDir, id);
}
