import type { ModelProviderInfo, SolumSettings } from "../types.js";
import { apiKeyLabel, type ApiKeyInfo } from "./apiVendors.js";
import type { LocalModels } from "./localModels.js";
import type { CatalogModel, ModelUpdatePolicy, ProviderCatalog } from "./modelUpdates.js";
import { OLLAMA_PREFIX } from "./providers.js";

/**
 * Turns the free metadata that Solum already reads into provider catalogs for `diffModelCatalogs` (#527, Slice 2).
 *
 * Nothing here sends a model request or reads an account. `detectAvailableModels({ includeOllama: false })` only looks
 * for CLI programs on PATH and reads OpenCode's compiled-in list, and `readLocalModels` asks only the configured Ollama
 * endpoint for its tags. What these say becomes a catalog with no I/O of its own.
 */

/** The Ollama provider id in a catalog and in the user's decisions. */
export const OLLAMA_PROVIDER = "ollama";

/** The parenthetical suffix of a per-model entry, such as "OpenCode" in "MiMo V2.6 Flash (OpenCode)". */
const SUFFIX = /\s+\(([^()]+)\)$/;

function withoutSuffix(name: string): string | null {
  const stripped = name.replace(SUFFIX, "").trim();
  return stripped || null;
}

/** The parenthetical part every entry of the group shares, which names the provider ("OpenCode"). */
function sharedSuffix(entries: readonly ModelProviderInfo[]): string | null {
  const first = entries[0]?.name.match(SUFFIX)?.[1];
  if (!first) return null;
  return entries.every((entry) => entry.name.endsWith(` (${first})`)) ? first : null;
}

/**
 * Catalogs from `detectAvailableModels({ includeOllama: false })`.
 *
 * Per-model entries (OpenCode's free models) are grouped by the program they run through, and each keeps Solum's model
 * id (`opencode/<name>`) and name, so an explicit switch can put the id straight into the settings. An entry that only
 * says that its CLI is installed carries no model id and is left out: no model is invented. The rows of `namedModelRows`
 * are what an account CLI itself lists (Codex in its own file, Claude in its help). The Fast row of one is a verified fact
 * of that model and no other model. An unavailable program is never checked.
 */
export function catalogsFromDetectedModels(models: readonly ModelProviderInfo[]): ProviderCatalog[] {
  const groups = new Map<string, ModelProviderInfo[]>();
  for (const entry of models) {
    if (!entry.available || entry.model === undefined || entry.serviceTier) continue;
    const provider = entry.command ?? entry.id;
    const group = groups.get(provider);
    if (group) group.push(entry);
    else groups.set(provider, [entry]);
  }
  const catalogs: ProviderCatalog[] = [];
  for (const [provider, entries] of groups) {
    // An account CLI has an entry of its own beside its models.
    const account = models.find((entry) => entry.id === provider && entry.kind === "cli" && entry.model === undefined);
    const seen = new Set<string>();
    const catalogModels: CatalogModel[] = [];
    for (const entry of entries) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      catalogModels.push({
        id: entry.id,
        // "(latest)" says something about the model itself.
        name: account ? entry.name.replace(/ \(Codex\)$/, "") : withoutSuffix(entry.name),
        ...(account && models.some((other) => other.serviceTier === "fast" && other.command === entry.command && other.model === entry.model) ? { fast: true } : {}),
        ...(entry.efforts?.length ? { efforts: entry.efforts } : {}),
        ...(entry.learns === true ? { learns: true } : {}),
      });
    }
    if (!catalogModels.length) continue;
    const name = account?.name ?? sharedSuffix(entries);
    // All entries of a group come from one program; if one ever says it reaches the internet (api), the group does.
    const kind = entries.some((entry) => entry.kind === "api") ? "api" : entries[0]!.kind;
    catalogs.push({ provider, kind, ...(name ? { name } : {}), models: catalogModels, ...(account ? { silentAtFirst: true as const } : {}) });
  }
  return catalogs;
}

/**
 * The Ollama catalog from `readLocalModels`.
 *
 * A model whose placement Ollama does not make clear (`location: "unknown"`) is left out. The tag's digest is its
 * version, so a tag re-pulled to another build counts as a new version of that model; the declared context length is
 * kept exactly as Ollama reported it. Reasoning levels and Fast are not offered, because Ollama verifies neither
 * (#481).
 *
 * `kind` follows the endpoint: the Ollama on this computer is `local`, and an Ollama at another computer
 * (`OLLAMA_HOST`) is `api`, so the local-only and offline policies keep only the one on this computer. Models that the
 * Ollama on this computer lists as remote (`remote_host`, Ollama Cloud) are described as Ollama lists them; detection
 * asks only this computer's endpoint and sends nothing to their host.
 */
export function catalogsFromLocalModels(local: LocalModels): ProviderCatalog[] {
  const models: CatalogModel[] = [];
  const seen = new Set<string>();
  for (const model of local.models) {
    if (!model.name || model.location === "unknown" || seen.has(model.name)) continue;
    seen.add(model.name);
    models.push({
      id: OLLAMA_PREFIX + model.name,
      name: model.name,
      ...(model.digest ? { version: model.digest } : {}),
      ...(model.contextLength !== null ? { contextLength: model.contextLength } : {}),
      learns: false,
    });
  }
  if (!models.length) return [];
  return [{ provider: OLLAMA_PROVIDER, kind: local.elsewhere ? "api" : "local", name: "Ollama", models }];
}

/**
 * What the companies have listed for the user's own API keys, all of it and not only the chosen models. A key stands for itself: two
 * keys of one company can have other models and have other bills. Its first list is no news, and a key whose yes to the bill does not
 * hold any more, or that was never checked, says nothing.
 */
export function catalogsFromApiKeys(keys: readonly ApiKeyInfo[]): ProviderCatalog[] {
  return keys.filter(({ ready, models }) => ready && models.length).map(({ vendor, slot, name, models }) => ({
    provider: slot, kind: "api", name: apiKeyLabel({ vendor, name }), silentAtFirst: true,
    models: models.map((model) => ({ id: `${slot}/${model.id}`, name: model.name ?? model.id, ...(model.efforts?.length && { efforts: model.efforts }) })),
  }));
}

/**
 * How detection follows the user's settings. `models.newModelNotices` (Settings → Models, "Tell me about new models")
 * switches detection off completely; a local-only Home or private mode with local-only keeps to the Ollama on this
 * computer. Only the lists of the companies with an API key of the user are read from the internet, and one that cannot be reached
 * keeps the list that it gave last, so there is no offline switch to apply here.
 */
export function modelUpdatePolicy(settings: Pick<SolumSettings, "models" | "privacy">): ModelUpdatePolicy {
  const { privacy } = settings;
  return {
    enabled: settings.models.newModelNotices !== false,
    localOnly: privacy.homeLocalOnly || (privacy.privateMode && privacy.privateLocalOnly),
  };
}
