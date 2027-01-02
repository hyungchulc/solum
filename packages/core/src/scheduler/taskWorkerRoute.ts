import type { TaskThinking } from "./taskAdmission.js";
import type { Destination } from "../models/providers.js";
import { namedChoice, providerOfChoice } from "../models/namedChoices.js";
import { withoutAccount } from "../models/accountIds.js";
import { PROGRAM_NAMES } from "../models/programNames.js";

/** With the account behind the name, as `accountPlace` writes it. That it is still the same one is checked by the whole destination before anything is sent. */
const isAt=(name:string,program:string)=>name===program||name.startsWith(program+" (");

/** Only previously established bounded CLI text routes. Named choices never
 * widen the provider recipient or enable Fast/paid-priority service. The
 * current catalog is revalidated by runRouted immediately before dispatch. */
export function taskWorkerProvider(to:Destination):"claude"|"codex"|undefined {
  if(to?.place?.at!=="provider")return;
  const id=to.model,provider=providerOfChoice(id),named=namedChoice(id);
  if(named?.serviceTier)return;
  if(withoutAccount(id)!==provider&&!named)return;
  // A plan of an earlier version has Claude Code as "Claude".
  if(provider==="claude"&&(isAt(to.place.name,PROGRAM_NAMES.claude)||isAt(to.place.name,"Claude")))return provider;
  if(provider==="codex"&&isAt(to.place.name,PROGRAM_NAMES.codex))return provider;
}

/** A model of Ollama on this very computer. That it still is one is checked on its exact address right before anything is sent, see `askModel`. */
export const taskWorkerHere=(to:Destination)=>to?.place?.at==="here"&&to.model.startsWith("ollama/");

/** Undefined preserves the routing of older plans. A recorded default must not pick up a new level at dispatch. */
export const taskEffort = (thinking?: TaskThinking) => thinking === "default" || thinking === "unsupported" ? null : thinking;
