import type { ModelRole, SolumSettings } from "../types.js";

/** Where the user has chosen a model by name: the default model, or one of the roles. */
export type ModelPlace = "default" | ModelRole;

/** One press on "Use it": `from` stands in all of these places now, and `to` would stand there afterwards. */
export interface ModelSwitch {
  from: string;
  to: string;
  places: ModelPlace[];
}

const providerOf = (id: string) => id.split("/")[0]!;
/** Codex has its Fast mode in the id. */
const FAST = "/fast";

/**
 * Where a new model can take the place of the one that the user has from the same provider: one entry for each model that stands
 * somewhere. Only what counts now is looked at: the default model when it is a chosen one, and the roles, which workers and jobs
 * ask first. The role for private things is left out, because what a provider lists can also run elsewhere. Fast stays when
 * the new one has it too. A chosen default model of another provider can be replaced as well, and says so by `from`.
 */
export function modelSwitches({ routingMode, defaultProvider, taskOverrides }: Pick<SolumSettings["models"], "routingMode" | "defaultProvider" | "taskOverrides">, { modelId, fast }: { modelId: string; fast: boolean }): ModelSwitch[] {
  const chosen: [ModelPlace, string][] = [
    ...(routingMode === "manual" ? [["default", defaultProvider] as [ModelPlace, string]] : []),
    ...(Object.entries(taskOverrides) as [ModelRole, string][]).filter(([role, id]) => providerOf(id) === providerOf(modelId) && role !== "local_private"),
  ];
  const switches = new Map<string, ModelSwitch>();
  for (const [place, from] of chosen) {
    const to = fast && providerOf(from) === "codex" && providerOf(modelId) === "codex" && from.endsWith(FAST) ? modelId + FAST : modelId;
    if (from === to) continue;
    const one = switches.get(from) ?? { from, to, places: [] };
    one.places.push(place);
    switches.set(from, one);
  }
  return [...switches.values()];
}
