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
  family: string | null;
  parameterSize: string | null;
  quantization: string | null;
  /** When Ollama last changed this tag here, as an ISO time. */
  modifiedAt: string | null;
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
/** Ollama writes nanoseconds and a zone, and year 1 where it has no time. */
const time = (value: unknown): string | null => {
  const at = typeof value === "string" && value.length < 64 ? Date.parse(value) : NaN;
  return at > 0 ? new Date(at).toISOString() : null;
};
const integer = (value: unknown, minimum: number): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= minimum ? value : null;

/** A missing or explicitly empty upstream field is the local-model case.
 * Nonempty remote_model alone is enough to make local placement uncertain. */
function upstreamField(tag: Json, key: string): string | null {
  if (!Object.hasOwn(tag, key) || tag[key] === "") return "";
  const value = tag[key];
  return typeof value === "string" && value.length > 0 && !/[\s\x00-\x1f\x7f]/u.test(value) ? value : null;
}

function tagLocation(tag: Json, server: OllamaServerLocation): OllamaModelLocation {
  const host = upstreamField(tag, "remote_host"), model = upstreamField(tag, "remote_model");
  if (host === null || model === null) return "unknown";
  if (!host && !model) return server;
  // remote_host describes an upstream, not necessarily Ollama Cloud. Only
  // positively identify the supported HTTPS origin, with no userinfo/path.
  if (/^https:\/\/ollama\.com(?::443)?\/?$/i.test(host)) return "ollama-cloud";
  return "unknown";
}

/** Prefer neither conflicting nor malformed identities. Older servers can
 * omit one of the two keys, but when both occur they must name the same tag. */
function tagName(tag: Json): string | null {
  const name = Object.hasOwn(tag, "name") ? text(tag.name) : undefined;
  const model = Object.hasOwn(tag, "model") ? text(tag.model) : undefined;
  if (name === null || model === null || (name && model && name !== model)) return null;
  const identity = name ?? model;
  return identity && !/[\s\x00-\x1f\x7f]/u.test(identity) ? identity : null;
}

/**
 * Parse the /api/tags envelope. Invalid envelopes or ambiguous model names
 * return null rather than masquerading as an empty installation. Optional
 * fields from old Ollama versions or unexpected metadata remain null.
 * Supply the location already established for the configured Ollama server;
 * this function does not infer that from model names or perform DNS/network I/O.
 */
export function parseOllamaTags(value: unknown, server: OllamaServerLocation): OllamaInventory | null {
  const envelope = object(value);
  if (!envelope || Object.hasOwn(envelope, "error")) return null;
  const rows = envelope.models;
  if (!Array.isArray(rows)) return null;
  const models: OllamaInventoryModel[] = [], names = new Set<string>();
  let localListedSizeBytes: number | null = server === "this-computer" ? 0 : null;
  for (const entry of rows) {
    const tag = object(entry);
    if (!tag) return null;
    const name = tagName(tag);
    if (!name || names.has(name)) return null;
    names.add(name);
    const details = object(tag.details);
    const location = tagLocation(tag, server);
    const sizeBytes = integer(tag.size, 0);
    models.push({
      name, location, sizeBytes, digest: text(tag.digest), family: text(details?.family), modifiedAt: time(tag.modified_at),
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
  const envelope = object(value);
  const show = envelope && !Object.hasOwn(envelope, "error") ? envelope : undefined;
  const details = object(show?.details), info = object(show?.model_info);
  const arch = text(info?.["general.architecture"]);
  // Ollama exposes architecture-specific context length among many fields.
  // Do not substitute the vision/audio context or configured num_ctx.
  const contextLength = arch ? integer(info?.[`${arch}.context_length`], 1) : null;
  return {
    ...model,
    parameterSize: text(details?.parameter_size) ?? model.parameterSize,
    quantization: text(details?.quantization_level) ?? model.quantization,
    contextLength,
    capabilities: ollamaCapabilities(value),
  };
}

/**
 * The capabilities that Ollama's `/api/show` names for one model, deduplicated, or null when it names none that can be
 * trusted (an error envelope, a missing field, or a value that is not all non-empty text). Never inferred from a name.
 */
export function ollamaCapabilities(value: unknown): string[] | null {
  const envelope = object(value);
  const show = envelope && !Object.hasOwn(envelope, "error") ? envelope : undefined;
  const capabilities = show?.capabilities;
  return Array.isArray(capabilities) && capabilities.every((item): item is string => typeof item === "string" && item.trim().length > 0)
    ? [...new Set(capabilities)] : null;
}
