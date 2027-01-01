import { findExecutables, isOther, isProgramCommand, lookAtPrograms, programName, programChoices, programOf, PROGRAMS_KEY, shownPath, type ProgramKind, type ProgramView } from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError, refuse } from "./refuse.js";
import { InputError } from "./validate.js";

/** Which AI programs are on this computer. It starts each of them for its version, so the routes need the header of the app. */
export const programs = async (): Promise<{ programs: ProgramView[] }> => ({ programs: await lookAtPrograms() });

/**
 * Chooses the file that Solum uses for one command, or with null again the first one that is found. Only one that is on the PATH of
 * solumd now can be chosen, and none that says that it is another program. The files themselves are never touched.
 */
export async function chooseProgram({ ctx, params, body, authorize }: { ctx: SolumContext; params: string[]; body: Record<string, unknown>; authorize: (target: string) => void }): Promise<{ programs: ProgramView[] }> {
  const command = params[0] ?? "", { path } = body, { db } = ctx;
  if (!isProgramCommand(command)) throw new HttpError(404, "Solum does not look for this program.");
  if (path !== null && typeof path !== "string") throw new InputError("path must be one of the found paths, or null for the first one that is found.");
  if (path !== null) {
    if (!(await findExecutables(command)).includes(path)) throw refuse(409, "Solum does not find this program any more, so nothing was changed. Look at the list again.");
    const [view] = await lookAtPrograms([command]), one = view!.found.find((found) => found.path === path);
    if (!view!.choice) throw new InputError("Solum asks this program nothing, so there is nothing to choose.");
    if (isOther(command, one)) throw refuse(409, "The program at {path} is {other}, and not {name}. Solum sends it nothing that is meant for {name}.", { path: shownPath(path), other: programName(one!.is as ProgramKind, one!.version), name: programName(programOf(command)) });
    if (ctx.db !== db) throw refuse(409, "Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it.");
  }
  authorize(path === null ? `use the first ${command} that is found` : `use ${command} at ${shownPath(path)}`);
  const { [command]: _, ...others } = programChoices(db.getSetting(PROGRAMS_KEY));
  db.setSetting(PROGRAMS_KEY, path === null ? others : { ...others, [command]: path });
  await ctx.followSettings();
  return programs();
}
