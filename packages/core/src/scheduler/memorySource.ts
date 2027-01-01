import type { MemoryAdapterStatus } from "../types.js";

/**
 * The memory that the nightly run works on: Solum's own in the workspace, a connected folder that it may change,
 * one that it only reads, or a connected folder that cannot be reached now.
 */
export type NightlyMemory =
  | { works: "own" }
  | { works: "connected" }
  | { works: "read-only" }
  | { works: "away" };

/** Without slashes that differ between systems, and without a slash at the end. */
const plainPath = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");

/**
 * Tells which memory the steps of the nightly run work on, as the memory in use says of itself. A memory that Solum
 * only reads has its night work done elsewhere, and its connected folder is left as it is. Nothing here reads or writes a page.
 */
export function nightlyMemoryOf(
  memory: Pick<MemoryAdapterStatus, "kind" | "rootDir" | "readOnly" | "unavailableDir"> | undefined,
  workspaceDir: string,
): NightlyMemory {
  if (!memory) return { works: "own" };
  if (memory.unavailableDir) return { works: "away" };
  if (memory.readOnly) return { works: "read-only" };
  // A plugin keeps its pages under the workspace, next to the two built-in memories.
  const own = memory.kind.startsWith("custom:") || plainPath(memory.rootDir) === `${plainPath(workspaceDir)}/${memory.kind}`;
  return own ? { works: "own" } : { works: "connected" };
}
