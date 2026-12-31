import type { ProjectRules } from "./projectRules.js";
import { TASK_PROGRAMS } from "./taskPrograms.js";

// What it means to take the rules of a file or of another project over. The desktop app imports this file too, so nothing here may need Node at run time.

const may = ({ programs }: ProjectRules) => TASK_PROGRAMS.filter((program) => !programs || programs.includes(program));

/** What `next` would allow that `now` does not. Only a yes of the user to exactly this lets it in. */
export function widens(now: ProjectRules, next: ProjectRules): { privateMode: boolean; programs: string[] } {
  const had: readonly string[] = may(now);
  return { privateMode: now.privateMode && !next.privateMode, programs: may(next).filter((program) => !had.includes(program)) };
}
/** Both together: what only one of them takes away stays away. */
export function together(now: ProjectRules, next: ProjectRules): ProjectRules {
  const other: readonly string[] = may(next), programs = may(now).filter((program) => other.includes(program));
  return { privateMode: now.privateMode || next.privateMode, ...(programs.length < TASK_PROGRAMS.length && { programs }) };
}
export const sameRules = (left: ProjectRules, right: ProjectRules): boolean => left.privateMode === right.privateMode && String(may(left)) === String(may(right));
