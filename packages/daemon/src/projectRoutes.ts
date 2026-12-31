import { assertExecutionAllowed, projectRules, Projects, setProjectRules, TASK_PROGRAMS, type ProjectRules, type ProjectView } from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError, refuse } from "./refuse.js";
import type { ProjectTaskRun } from "./taskLifecycle.js";
import { InputError, optBoolean, optStrings, type Input } from "./validate.js";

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

/** All of it at once, so nothing that another window has set stays without being seen. `programs` missing lets every program of the settings work. */
export function changeProjectRules(call: Call): { rules: ProjectRules } {
  const { db } = call.ctx, id = call.params[0]!, projects = here(call), privateMode = optBoolean(call.body, "privateMode"), programs = optStrings(call.body, "programs");
  if (privateMode === undefined) throw new InputError("privateMode must be true or false.");
  if (programs?.some((program) => !(TASK_PROGRAMS as readonly string[]).includes(program))) throw new InputError(`programs can only have ${TASK_PROGRAMS.join(" and ")}.`);
  const rules = db.transaction(() => {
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
