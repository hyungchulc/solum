import type { CustomMemoryBackendManifest, MemoryLayer } from "../types.js";

// Browser-safe validation shared by settings and the filesystem SDK.
export const MEMORY_BACKEND_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,48}$/;
export const BUILT_IN_MEMORY_IDS = ["memory-forest", "llm-wiki"] as const;
const layers: MemoryLayer[] = ["xltm", "ltm", "mtm", "stm", "daily", "wiki"];

export function validateMemoryPluginManifest(raw: unknown): CustomMemoryBackendManifest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new TypeError("Memory manifest must be an object");
  const data = raw as Record<string, unknown>;
  const keys = ["id", "name", "description", "version", "rootDir", "templateKind", "defaultLayer", "createdAt"];
  for (const key of Object.keys(data)) if (!keys.includes(key)) throw new TypeError(`Unknown manifest field: ${key}`);
  for (const key of keys.filter(key => key !== "defaultLayer")) {
    const value = data[key];
    if (typeof value !== "string" || /[\x00-\x1f\x7f-\x9f]/.test(value) || (key !== "description" && !value.trim())) {
      throw new TypeError(`Invalid manifest ${key}`);
    }
  }
  if (!MEMORY_BACKEND_ID_PATTERN.test(data.id as string) || (BUILT_IN_MEMORY_IDS as readonly string[]).includes(data.id as string)) {
    throw new TypeError("Invalid or reserved memory backend id");
  }
  if (data.templateKind !== "markdown-folder" && data.templateKind !== "flat-notes") throw new TypeError("Invalid templateKind");
  if (data.defaultLayer !== undefined && !layers.includes(data.defaultLayer as MemoryLayer)) throw new TypeError("Invalid defaultLayer");
  if (!Number.isFinite(Date.parse(data.createdAt as string))) throw new TypeError("Invalid createdAt");
  return { ...data } as unknown as CustomMemoryBackendManifest;
}
