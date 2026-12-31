import { assertExecutionAllowed, projectRules, projectRulesFile, Projects, rulesInFile, sameRules, setProjectRules, TASK_PROGRAMS, type ProjectRules, type ProjectView } from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError, refuse } from "./refuse.js";
import type { ProjectTaskRun } from "./taskLifecycle.js";
import { asObject, InputError, optBoolean, optStrings, reqString, type Input } from "./validate.js";

const UI_ACTOR = "desktop_ui";
/** A project as its record shows it. The result of a Task stays with the Task, so it is here from the moment the Task ends and goes with it. */
export interface ProjectDetail extends ProjectView { runs: ProjectTaskRun[]; rules: ProjectRules }

type Call = { ctx: SolumContext; params: string[]; body: Input; workspaceSeen?: string };
function here({ ctx, workspaceSeen }: Call): Projects {
  if (workspaceSeen !== ctx.workspaceKey) throw new HttpError(409, "The project is of another workspace. Refresh it.");
  return new Projects(ctx.db);
}

export function projectView(call: Call): ProjectDetail {
  const view = here(call).view(call.params[0]!);
  if (!view) throw new HttpError(404, "Project not found.");
  const runs = view.parts.flatMap(({ id, type }) => type === "task" ? call.ctx.taskLifecycle?.stateOf(id) ?? [] : []);
  return { ...view, runs, rules: projectRules(call.ctx.db, view.project.id), lastActivityAt: [view.lastActivityAt, ...runs.map(({ at }) => at)].sort().at(-1)! };
}

/** Those rules as a file for another project or another computer. */
export function projectRulesAsFile(call: Call): { content: string } {
  here(call);
  const content = projectRulesFile(call.ctx.db, call.params[0]!);
  if (content === null) throw new HttpError(404, "Project not found.");
  return { content };
}
/** What such a file would set. Saving that is a request of its own, with what the user has seen and said yes to. */
export function readProjectRules(call: Call): ReturnType<typeof rulesInFile> {
  here(call);
  try { return rulesInFile(reqString(call.body, "content")); } catch (error) { throw new InputError(error instanceof Error ? error.message : "The file cannot be read."); }
}

/** All of it at once, so nothing that another window has set stays without being seen. `seen` is what the user saw of it, where that was compared with a file. `programs` missing lets every program of the settings work. */
export function changeProjectRules(call: Call): { rules: ProjectRules } {
  const { db } = call.ctx, id = call.params[0]!, projects = here(call), privateMode = optBoolean(call.body, "privateMode"), programs = optStrings(call.body, "programs");
  if (privateMode === undefined) throw new InputError("privateMode must be true or false.");
  if (programs?.some((program) => !(TASK_PROGRAMS as readonly string[]).includes(program))) throw new InputError(`programs can only have ${TASK_PROGRAMS.join(" and ")}.`);
  const seen = call.body.seen === undefined ? undefined : asObject(call.body.seen, "seen"), had = seen && { privateMode: optBoolean(seen, "privateMode") ?? false, ...(seen.programs !== undefined && { programs: optStrings(seen, "programs")! }) };
  const rules = db.transaction(() => {
    if (had && !sameRules(projectRules(db, id), had)) throw refuse(409, "It has changed since you saw it, so nothing was done. Look at it again.");
    const set = setProjectRules(db, id, { privateMode, ...(programs && { programs }) });
    if (set?.privateMode) projects.cover(id);
    return set;
  });
  if (!rules) throw new HttpError(404, "Project not found.");
  return { rules };
}

/** `projectId` null takes the message out of its project. */
export function placeInProject(call: Call) {
  const to = call.body.projectId;
  if (to !== null && (typeof to !== "string" || !to)) throw new InputError("projectId must be the id of a project, or null.");
  const { db } = call.ctx;
  const placed = here(call).place(call.params[0]!, to, UI_ACTOR, (id) =>
    void assertExecutionAllowed({ action: "delete_record", target: id, provenance: "user_direct", actor: UI_ACTOR }, (decision) => db.recordAudit({ ...decision, actor: UI_ACTOR })));
  if (!placed) throw refuse(404, "This message is not there any more.");
  if (to && projectRules(db, to).privateMode) new Projects(db).cover(to);
  return placed;
}
