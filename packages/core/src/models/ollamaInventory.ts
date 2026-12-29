/**
 * Pure read-only metadata for the future local-models panel (#231).
 * No fetch, local filesystem, model calls, pull or remove. The caller is
 * responsible for checking the configured server and HTTP response status.
 *
 * Sources: https://docs.ollama.com/api/tags and
 * https://docs.ollama.com/api-reference/show-model-details
 */
export type OllamaServerLocation = "this-computer" | "other-computer";
export type OllamaModelLocation = OllamaServerLocation | "ollama-cloud" | "unknown";

export interface OllamaInventoryModel {
  name: string;
  location: OllamaModelLocation;
  /** Size reported for this tag by Ollama; not the physical bytes freed on removal. */
  sizeBytes: number | null;
  digest: string | null;
  parameterSize: string | null;
  quantization: string | null;
  /** Model's declared context capacity, not configured num_ctx or actual runtime availability. */
  contextLength: number | null;
  /** null means metadata unavailable; [] means the server explicitly listed no capabilities. */
  capabilities: string[] | null;
}

export interface OllamaInventory {
  models: OllamaInventoryModel[];
  /**
   * Sum of sizeBytes for this-computer tags, including aliases. Ollama can
   * share blobs between tags, so this is NOT physical disk usage or freeable
   * disk space. null when any local size/location is uncertain, when the
   * configured server is on another computer, or when the sum is unsafe.
   */
  localListedSizeBytes: number | null;
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined;
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;
const integer = (value: unknown, minimum: number): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= minimum ? value : null;

function tagLocation(tag: Json, server: OllamaServerLocation): OllamaModelLocation {
  const remote = tag.remote_host;
  if (!Object.hasOwn(tag, "remote_host") || remote === "") return server;
  return typeof remote === "string" && remote.trim() ? "ollama-cloud" : "unknown";
}

/**
 * Parse the /api/tags envelope. Invalid envelopes or ambiguous model names
 * return null rather than masquerading as an empty installation. Optional
 * fields from old Ollama versions or unexpected metadata remain null.
 * Supply the location already established for the configured Ollama server;
 * this function does not infer that from model names or perform DNS/network I/O.
 */
export function parseOllamaTags(value: unknown, server: OllamaServerLocation): OllamaInventory | null {
  const rows = object(value)?.models;
  if (!Array.isArray(rows)) return null;
  const models: OllamaInventoryModel[] = [], names = new Set<string>();
  let localListedSizeBytes: number | null = server === "this-computer" ? 0 : null;
  for (const entry of rows) {
    const tag = object(entry);
    if (!tag) return null;
    const name = text(tag.name) ?? text(tag.model);
    if (!name || name !== name.trim() || names.has(name)) return null;
    names.add(name);
    const details = object(tag.details);
    const location = tagLocation(tag, server);
    const sizeBytes = integer(tag.size, 0);
    models.push({
      name, location, sizeBytes, digest: text(tag.digest),
      parameterSize: text(details?.parameter_size), quantization: text(details?.quantization_level),
      contextLength: null, capabilities: null,
    });
    if (location === "unknown") localListedSizeBytes = null;
    if (location === "this-computer" && localListedSizeBytes !== null) {
      localListedSizeBytes = sizeBytes === null ? null : integer(localListedSizeBytes + sizeBytes, 0);
    }
  }
  return { models, localListedSizeBytes };
}

/**
 * Enrich one listed model using that same model's /api/show response. Only
 * display-oriented metadata is copied; the tag identity, placement and size
 * cannot be changed by the show response. Invalid or unavailable optional
 * data remains unknown; never infer capabilities from model names.
 */
export function enrichOllamaModel(model: OllamaInventoryModel, value: unknown): OllamaInventoryModel {
  const show = object(value);
  const details = object(show?.details), info = object(show?.model_info);
  const arch = text(info?.["general.architecture"]);
  // Ollama exposes architecture-specific context length among many fields.
  // Do not substitute the vision/audio context or configured num_ctx.
  const contextLength = arch ? integer(info?.[`${arch}.context_length`], 1) : null;
  const capabilities = show?.capabilities;
  return {
    ...model,
    parameterSize: text(details?.parameter_size) ?? model.parameterSize,
    quantization: text(details?.quantization_level) ?? model.quantization,
    contextLength,
    capabilities: Array.isArray(capabilities) && capabilities.every((item): item is string => typeof item === "string" && item.trim().length > 0)
      ? [...new Set(capabilities)] : null,
  };
}
