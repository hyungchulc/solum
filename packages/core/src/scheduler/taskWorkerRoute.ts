import type { TaskThinking } from "./taskAdmission.js";
import type { Destination } from "../models/providers.js";
import { namedChoice, providerOfChoice } from "../models/namedChoices.js";
import { withoutAccount } from "../models/accountIds.js";

/** With the account behind the company, as `accountPlace` writes it. That it is still the same one is checked by the whole destination before anything is sent. */
const isAt=(name:string,company:string)=>name===company||name.startsWith(company+" (");

/** Only previously established bounded CLI text routes. Named choices never
 * widen the provider recipient or enable Fast/paid-priority service. The
 * current catalog is revalidated by runRouted immediately before dispatch. */
export function taskWorkerProvider(to:Destination):"claude"|"codex"|undefined {
  if(to?.place?.at!=="provider")return;
  const id=to.model,provider=providerOfChoice(id),named=namedChoice(id);
  if(named?.serviceTier)return;
  if(withoutAccount(id)!==provider&&!named)return;
  if(provider==="claude"&&isAt(to.place.name,"Claude"))return provider;
  if(provider==="codex"&&isAt(to.place.name,"Codex"))return provider;
}

/** A model of Ollama on this very computer. That it still is one is checked on its exact address right before anything is sent, see `askModel`. */
export const taskWorkerHere=(to:Destination)=>to?.place?.at==="here"&&to.model.startsWith("ollama/");

/** How long a worker has: to look things up takes many minutes, and a model on this computer can be slow. It is working time, so sleep does not count. */
export const taskDeadline = ({ place }: Destination) => (place.at === "here" ? 45 : 30) * 60_000;

/** Undefined preserves the routing of older plans. A recorded default must not pick up a new level at dispatch. */
export const taskEffort = (thinking?: TaskThinking) => thinking === "default" || thinking === "unsupported" ? null : thinking;
