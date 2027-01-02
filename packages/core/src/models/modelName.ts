import type { SolumSettings, TaskCategory } from "../types.js";

/** Where Ollama gets a model from when its name says nothing else. */
export const OLLAMA_REGISTRY = "registry.ollama.ai";

/** Where solumd keeps what became of the last downloads. */
export const MODEL_DOWNLOADS_KEY = "ollama.downloads";

export interface OllamaModelName {
  /** As Ollama lists it: with a tag, and without its own registry. */
  name: string;
  /** Who is asked for the files. */
  host: string;
  /** Another registry than Ollama's own. The user has to say yes to it by name. */
  otherHost: boolean;
  /** By its tag, it is only an entry for a model that runs on Ollama's servers. */
  cloud: boolean;
}

export type ModelNameProblem = "address" | "host" | "name";

const PART = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/, SPACE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,79}$/;
/** A name with a dot that no number ends, so neither an IP address nor a name in the user's own network such as "nas". */
const HOST = /^(?=.{4,253}(:|$))([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9](:[1-9]\d{0,4})?$/;

/**
 * Reads a name like Ollama does: `[host/][namespace/]model[:tag]`. Three parts mean that the first one is a server, which Ollama
 * then asks for the files. So it is told apart here, before anything is asked, and what Ollama might read in another way is refused.
 */
export function parseModelName(input: string): OllamaModelName | ModelNameProblem {
  const text = input.trim();
  if (text.includes("://")) return "address";
  const parts = text.split("/");
  if (parts.length > 3) return "name";
  const [model = "", tag = "latest", ...more] = parts.pop()!.split(":");
  const space = parts.pop() ?? "library", host = (parts.pop() ?? OLLAMA_REGISTRY).toLowerCase();
  if (more.length || !PART.test(model) || !PART.test(tag)) return "name";
  // "hf.co/model" has no namespace that Ollama takes: a dot belongs to a server, which needs three parts.
  if (!SPACE.test(space)) return space.includes(".") ? "host" : "name";
  if (!HOST.test(host) || Number(host.split(":")[1] ?? 1) > 65535) return "host";
  const own = host === OLLAMA_REGISTRY;
  return {
    name: `${own ? "" : `${host}/`}${own && space === "library" ? "" : `${space}/`}${model}:${tag}`,
    host, otherHost: !own, cloud: /(^|-)cloud$/i.test(tag),
  };
}

/** Ollama adds ":latest" and does not tell capitals from small letters. */
export function sameModel(a: string, b: string): boolean {
  const whole = (name: string) => {
    const parsed = parseModelName(name);
    return (typeof parsed === "string" ? name : parsed.name).toLowerCase();
  };
  return whole(a) === whole(b);
}

export type ModelUse = "default" | "choice" | "embedding" | TaskCategory;

/** What the settings of this workspace use a model in Ollama for by its name. The entry "ollama" in the order of the programs names none. */
export function usesOfModel({ models, memory }: Pick<SolumSettings, "models" | "memory">, name: string): ModelUse[] {
  const is = (id: string) => id.startsWith("ollama/") && sameModel(id.slice("ollama/".length), name);
  return [
    ...(is(models.defaultProvider) ? ["default" as const] : []),
    ...(models.providerPriority.some(is) ? ["choice" as const] : []),
    ...(Object.entries(models.taskOverrides) as [TaskCategory, string][]).filter(([, id]) => is(id)).map(([task]) => task),
    ...(memory.embeddingModel && sameModel(memory.embeddingModel, name) ? ["embedding" as const] : []),
  ];
}
