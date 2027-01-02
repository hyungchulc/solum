import { isChoosing } from "../settings/settings.js";
import type { ModelProviderInfo } from "../types.js";

// The desktop app imports this file too, so nothing here may need Node at run time.

/** Apple's model that is part of macOS. See appleModel.ts. */
export const APPLE_MODEL = "apple-intelligence";

/** Of Ollama or of Apple: it needs no account and has no limit. One of Ollama can still run on its servers, which only `placeOf` knows. */
export const needsNoAccount = (id: string): boolean => id === APPLE_MODEL || id === "ollama" || id.startsWith("ollama/");

/** What a job begins with after a choice for the chat: who is asked on this computer, or nobody, stays so, and otherwise Solum chooses by the work. */
export const jobModel = (chosen: string): string => chosen === "solum-local" || needsNoAccount(chosen) ? chosen : "auto";

/** Workspace tools, routing modes and embedding-only Ollama models cannot write an answer. */
export function isLanguageModel({ id, kind }: Pick<ModelProviderInfo, "id" | "kind">, embeddingModel?: string): boolean {
  if (kind === "builtin" || isChoosing(id) || id === "solum-local" || id === "ollama") return false;
  if (!id.startsWith("ollama/")) return true;
  const name = id.slice("ollama/".length).replace(/:latest$/, "");
  return name !== embeddingModel?.replace(/:latest$/, "") && !/embed|bge-|minilm/i.test(name);
}
