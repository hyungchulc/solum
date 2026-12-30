import type { Destination } from "../models/providers.js";
import { namedChoice, providerOfChoice } from "../models/namedChoices.js";

/** Only previously established bounded CLI text routes. Named choices never
 * widen the provider recipient or enable Fast/paid-priority service. The
 * current catalog is revalidated by runRouted immediately before dispatch. */
export function taskWorkerProvider(to:Destination):"claude"|"codex"|undefined {
  if(to?.place?.at!=="provider")return;
  const id=to.model,provider=providerOfChoice(id),named=namedChoice(id);
  if(named?.serviceTier)return;
  if(id!==provider&&!named)return;
  if(provider==="claude"&&to.place.name==="Claude")return provider;
  if(provider==="codex"&&to.place.name==="Codex")return provider;
}
