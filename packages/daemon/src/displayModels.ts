import { APPLE_MODEL, APPLE_NOTES, catalogIdentity, findExecutable, type ModelProviderInfo } from "@solum/core";

type History = { rows: ModelProviderInfo[]; failures: number; identity: string };
const histories = new WeakMap<object, Map<string, History>>();

// A failed status probe is inconclusive. An explicit empty list, missing
// binary, changed endpoint or denial is authoritative on the first check.
// Only used for presentation. Model execution checks the live destination.
export async function displayModels(scope: object, models: ModelProviderInfo[]) {
  let history = histories.get(scope);
  if (!history) histories.set(scope, history = new Map());
  let result = models;
  for (const id of [APPLE_MODEL, "ollama"]) {
    const matches = (row: ModelProviderInfo) => row.id === id || row.command === id;
    const found = models.filter(matches);
    const first = found[0];
    const uncertain = first && !first.available && (id === APPLE_MODEL
      ? first.note === APPLE_NOTES.unknown
      : first.note === "Installed but not running. Open Ollama to use its models.");
    if (!first?.available && !uncertain) {
      history.delete(id);
      continue;
    }
    let identity: string = id;
    if (id === "ollama") {
      const path = await findExecutable(id);
      const binary = path && await catalogIdentity(path);
      if (!binary) { history.delete(id); continue; }
      identity = JSON.stringify([binary.key, process.env.OLLAMA_HOST]);
    }
    const previous = history.get(id);
    if (first?.available) history.set(id, { rows: found, identity, failures: 0 });
    else if (previous && previous.identity === identity && ++previous.failures <= 2) {
      result = result.flatMap(row => row === first ? previous.rows : [row]);
    } else history.delete(id);
  }
  return result;
}
