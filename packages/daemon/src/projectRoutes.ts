import { assertExecutionAllowed, Projects, type ProjectView } from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError, refuse } from "./refuse.js";
import type { ProjectTaskRun } from "./taskLifecycle.js";
import { InputError, type Input } from "./validate.js";

const UI_ACTOR = "desktop_ui";
/** A project as its record shows it. The result of a Task stays with the Task, so it is here from the moment the Task ends and goes with it. */
export interface ProjectDetail extends ProjectView { runs: ProjectTaskRun[] }

type Call = { ctx: SolumContext; params: string[]; body: Input; workspaceSeen?: string };
function here({ ctx, workspaceSeen }: Call): Projects {
  if (workspaceSeen !== ctx.workspaceKey) throw new HttpError(409, "The project is of another workspace. Refresh it.");
  return new Projects(ctx.db);
}

export function projectView(call: Call): ProjectDetail {
  const view = here(call).view(call.params[0]!);
  if (!view) throw new HttpError(404, "Project not found.");
  const runs = view.parts.flatMap(({ id, type }) => type === "task" ? call.ctx.taskLifecycle?.stateOf(id) ?? [] : []);
  return { ...view, runs, lastActivityAt: [view.lastActivityAt, ...runs.map(({ at }) => at)].sort().at(-1)! };
}

/** `projectId` null takes the message out of its project. */
export function placeInProject(call: Call) {
  const to = call.body.projectId;
  if (to !== null && (typeof to !== "string" || !to)) throw new InputError("projectId must be the id of a project, or null.");
  const { db } = call.ctx;
  const placed = here(call).place(call.params[0]!, to, UI_ACTOR, (id) =>
    void assertExecutionAllowed({ action: "delete_record", target: id, provenance: "user_direct", actor: UI_ACTOR }, (decision) => db.recordAudit({ ...decision, actor: UI_ACTOR })));
  if (!placed) throw refuse(404, "This message is not there any more.");
  return placed;
}
