import type { TaskThinking } from "./taskAdmission.js";
import type { Destination } from "../models/providers.js";
import { namedChoice } from "../models/namedChoices.js";
import { OPENCODE_MODELS } from "../models/openCodeTerms.js";
import { withoutAccount } from "../models/accountIds.js";
import { taskProgramOf, type TaskProgram } from "../profiles/taskPrograms.js";

/** The program that a part of a Task goes to where it leaves this computer. Fast costs more, so no part of a Task asks for it. That the
 * place is still the one of the plan is checked right before anything is sent. */
export function taskWorkerProvider(to:Destination):Exclude<TaskProgram,"ollama">|undefined {
  if(to?.place?.at!=="provider")return;
  const program=taskProgramOf(to.model),id=withoutAccount(to.model),named=namedChoice(to.model);
  if(!program||program==="ollama"||named?.serviceTier)return;
  if(program==="opencode")return Object.hasOwn(OPENCODE_MODELS,id.slice("opencode/".length))?program:undefined;
  return named||id===program?program:undefined;
}

/** A model of Ollama on this very computer. That it still is one is checked on its exact address right before anything is sent, see `askModel`. */
export const taskWorkerHere=(to:Destination)=>to?.place?.at==="here"&&to.model.startsWith("ollama/");

/** How long a worker has: to look things up takes many minutes, and a model on this computer can be slow. It is working time, so sleep does not count. */
export const taskDeadline = ({ place }: Destination) => (place.at === "here" ? 45 : 30) * 60_000;

/** Undefined preserves the routing of older plans. A recorded default must not pick up a new level at dispatch. */
export const taskEffort = (thinking?: TaskThinking) => thinking === "default" || thinking === "unsupported" ? null : thinking;
