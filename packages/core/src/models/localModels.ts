import { stat, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { told, type SolumText } from "../texts.js";
import { enrichOllamaModel, parseOllamaTags, type OllamaInventoryModel } from "./ollamaInventory.js";
import { findExecutable, ModelError, ollamaElsewhere, ollamaUrl } from "./providers.js";

// All of this asks the one address of Ollama that Solum uses for answers. What it says is not taken on trust: answers have
// limits in size and time, and a number that cannot be true counts as not known.

export interface LoadedModel {
  /** What it takes, on the graphics processor and beside it. */
  memoryBytes: number | null;
  gpuBytes: number | null;
}

export interface LocalModel extends OllamaInventoryModel {
  loaded: LoadedModel | null;
}

export interface LocalModels {
  /**
   * "missing": nobody answers and there is no `ollama` command. "stopped": there is one. "unclear": something answers, but not
   * as Ollama does.
   */
  state: "ready" | "stopped" | "missing" | "unclear";
  /** Host and port, as Solum asks it. */
  address: string;
  /** That address is another computer. */
  elsewhere: boolean;
  /** Without the command, Solum does not offer the models in the chat. */
  commandFound: boolean;
  version: string | null;
  models: LocalModel[];
  /** False when this version of Ollama does not tell what is loaded. */
  loadedKnown: boolean;
  /** See `OllamaInventory`: tags can share files. */
  listedBytes: number | null;
  freeBytes: number | null;
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Json : undefined;
const bytes = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

const MAX_ANSWER = 8 * 1024 * 1024, MAX_LINE = 64 * 1024, MAX_LAYERS = 1000, MAX_MODELS = 500;
const LOOK_MS = 5000, SHOW_AT_ONCE = 4, SHOW_ALL_MS = 15_000;
/** Checking a large file says nothing for a while. */
const STALLED_MS = 5 * 60_000;

const notOllama = () => told(ModelError, "What answers at {address} is not Ollama, or a version that Solum does not know.", { address: ollamaUrl("/").host });
const notRunning = () => told(ModelError, "Ollama is not running. Open it and try again.");

async function* chunksOf(response: Response): AsyncGenerator<Uint8Array> {
  if (!response.body) return;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    // Also ends the request when nobody wants the rest.
    await reader.cancel().catch(() => {});
  }
}

async function readJson(response: Response): Promise<Json | undefined> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of chunksOf(response)) {
    if ((size += chunk.length) > MAX_ANSWER) return undefined;
    parts.push(chunk);
  }
  try {
    return object(JSON.parse(Buffer.concat(parts).toString("utf8")));
  } catch {
    return undefined;
  }
}

function send(path: string, { method = "GET", body, signal }: { method?: string; body?: Json; signal: AbortSignal }): Promise<Response> {
  return fetch(ollamaUrl(path), {
    // Another address could be another computer.
    method, signal, redirect: "error", ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
}

/** Null when nobody takes the connection. Without `body`, the answer was none of Ollama's. */
async function look(path: string, signal: AbortSignal, body?: Json): Promise<{ status: number; body?: Json } | null> {
  const limited = AbortSignal.any([signal, AbortSignal.timeout(LOOK_MS)]);
  let response: Response;
  try {
    response = await send(path, { signal: limited, ...(body && { method: "POST", body }) });
  } catch (error) {
    if (signal.aborted) throw error;
    const code = (error as { cause?: { code?: string } }).cause?.code;
    // A redirect, an answer without end and one that is no HTTP come from somebody.
    return code && /^(ECONN|ENOTFOUND|EAI_AGAIN|EHOST|ENET|UND_ERR_CONNECT)/.test(code) ? null : { status: 0 };
  }
  return { status: response.status, body: await readJson(response).catch(() => undefined) };
}

/** Older versions know a model by `name`, newer ones by `model`. */
const named = (model: string) => ({ model, name: model });

const clip = (value: string | null) => value && value.replace(/[\x00-\x1f\x7f]/g, " ").slice(0, 100);

async function tags(signal: AbortSignal) {
  const answer = await look("/api/tags", signal);
  const list = answer?.status === 200 ? parseOllamaTags(answer.body, ollamaElsewhere() ? "other-computer" : "this-computer") : null;
  return { answered: answer !== null, list: list && list.models.length <= MAX_MODELS ? list : null };
}

/**
 * What is free on the drive where Ollama keeps its models. Ollama does not tell the folder, so these are the usual ones and the
 * variable that moves it. Null when none is there, or when they are on drives that differ.
 */
export async function freeForModels({ home = homedir(), env = process.env, system = "/usr/share/ollama" }: { home?: string; env?: NodeJS.ProcessEnv; system?: string } = {}): Promise<number | null> {
  if (ollamaElsewhere()) return null;
  const chosen = env.OLLAMA_MODELS?.trim();
  const places = chosen ? [chosen] : [join(home, ".ollama/models"), join(system, ".ollama/models")];
  const found = await Promise.all(places.map(async (place) => {
    try {
      const { dev } = await stat(place), { bavail, bsize } = await statfs(place);
      return { dev, free: bytes(bavail * bsize) };
    } catch {
      return null;
    }
  }));
  const there = found.filter((place) => place !== null);
  return there.length && there.every(({ dev }) => dev === there[0]!.dev) ? there[0]!.free : null;
}

export async function readLocalModels({ signal = new AbortController().signal, home }: { signal?: AbortSignal; home?: string } = {}): Promise<LocalModels> {
  const [{ answered, list }, version, commandFound, freeBytes] = await Promise.all([
    tags(signal), look("/api/version", signal), findExecutable("ollama").then((path) => path !== undefined), freeForModels({ home }),
  ]);
  const found: LocalModels = {
    state: list ? "ready" : answered ? "unclear" : commandFound || ollamaElsewhere() ? "stopped" : "missing",
    address: ollamaUrl("/").host, elsewhere: ollamaElsewhere() !== undefined, commandFound,
    version: list && typeof version?.body?.version === "string" ? clip(version.body.version) : null,
    models: [], loadedKnown: false, listedBytes: list?.localListedSizeBytes ?? null, freeBytes,
  };
  if (!list) return found;

  const running = await look("/api/ps", signal);
  const rows = running?.status === 200 && Array.isArray(running.body?.models) ? running.body.models.map(object) : undefined;
  found.loadedKnown = rows !== undefined;
  // What a model can do takes a question for each. One that is slow or fails leaves its facts open, and the list still comes.
  const enough = AbortSignal.any([signal, AbortSignal.timeout(SHOW_ALL_MS)]), queue = list.models.entries();
  await Promise.all(Array.from({ length: SHOW_AT_ONCE }, async () => {
    for (const [index, model] of queue) {
      const show = enough.aborted ? null : await look("/api/show", enough, named(model.name)).catch(() => null);
      const { capabilities, ...facts } = enrichOllamaModel(model, show?.status === 200 ? show.body : undefined);
      const row = rows?.find((each) => each?.name === model.name || each?.model === model.name);
      const memoryBytes = bytes(row?.size), gpuBytes = bytes(row?.size_vram);
      found.models[index] = {
        ...facts, digest: clip(facts.digest), family: clip(facts.family), parameterSize: clip(facts.parameterSize), quantization: clip(facts.quantization),
        capabilities: capabilities && capabilities.slice(0, 20).map((each) => clip(each)!),
        loaded: row ? { memoryBytes, gpuBytes: memoryBytes !== null && gpuBytes !== null && gpuBytes <= memoryBytes ? gpuBytes : null } : null,
      };
    }
  }));
  signal.throwIfAborted();
  return found;
}

export interface PullProgress {
  step: "looking" | "downloading" | "checking";
  /** Of the parts that Ollama has named so far. It names them one after the other, the largest usually first. */
  totalBytes: number | null;
  /** Of these, what is on the disk. */
  doneBytes: number | null;
}

/** Ollama passes on addresses that it was sent to. What stands behind the "?" can be a key to the file. */
const cleaned = (reason: string) => reason.replace(/[\x00-\x1f\x7f]/g, " ").replace(/\?[^\s"']*/g, "?…").trim().slice(0, 300);

/** Ollama says why only in its own words. */
function pullFailure(reason: string, model: string, host: string): ModelError {
  if (/no space left|not enough space|disk full/i.test(reason)) return told(ModelError, "There is not enough free space for this model.");
  if (/newer version of ollama|\b412\b/i.test(reason)) return told(ModelError, "This model needs a newer version of Ollama. Update Ollama, then try again.");
  if (/file does not exist|\b404\b|not found/i.test(reason) && /manifest/i.test(reason)) return told(ModelError, "{host} has no model \"{model}\". Check the name and what stands behind the colon.", { host, model });
  if (/no such host|network is unreachable|no route to host|connection refused|connection reset|i\/o timeout|TLS handshake|max retries exceeded|server misbehaving|unexpected EOF|deadline exceeded/i.test(reason)) {
    return told(ModelError, "Ollama could not reach {host}. Check the internet connection, then go on.", { host });
  }
  return told(ModelError, "{name}: {reason}", { name: "Ollama", reason: cleaned(reason) });
}

/**
 * Lets Ollama get a model, and tells how it goes. Returns when Ollama says that all of it is there. Ending the request, by the
 * signal or by an error out of `onProgress`, makes Ollama stop. It keeps what has come and goes on from there the next time.
 */
export async function pullOllamaModel(
  { model, host }: { model: string; host: string }, onProgress: (progress: PullProgress) => void, signal: AbortSignal, { stalledMs = STALLED_MS } = {},
): Promise<void> {
  const stalled = new AbortController(), all = AbortSignal.any([signal, stalled.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const moved = () => { clearTimeout(timer); timer = setTimeout(() => stalled.abort(), stalledMs); };
  moved();
  const layers = new Map<string, { total: number | null; done: number | null }>();
  let before = "", finished = false, answered = false;

  const take = (line: string) => {
    if (!line.trim()) return;
    let row: Json | undefined;
    try { row = object(JSON.parse(line)); } catch { /* None of Ollama's. */ }
    if (typeof row?.error === "string") throw pullFailure(row.error, model, host);
    if (typeof row?.status !== "string") throw notOllama();
    if (row.status === "success") { finished = true; return; }
    if (typeof row.digest === "string") {
      if (row.digest.length > 200 || layers.size > MAX_LAYERS) throw notOllama();
      const total = bytes(row.total) || null, done = bytes(row.completed ?? 0);
      layers.set(row.digest, { total, done: total !== null && done !== null && done <= total ? done : null });
    }
    const sum = (key: "total" | "done") => {
      const values = [...layers.values()].map((layer) => layer[key]);
      return values.length && !values.includes(null) ? bytes(values.reduce<number>((all, value) => all + value!, 0)) : null;
    };
    const step = /manifest/i.test(row.status) && !layers.size ? "looking" : typeof row.digest === "string" ? "downloading" : "checking";
    const progress: PullProgress = { step, totalBytes: sum("total"), doneBytes: sum("done") };
    // Only something new counts. A server that repeats itself for ever has stopped, too.
    const now = `${row.status} ${progress.totalBytes} ${progress.doneBytes}`;
    if (now === before) return;
    before = now;
    moved();
    onProgress(progress);
  };

  try {
    const response = await send("/api/pull", { method: "POST", body: { ...named(model), stream: true }, signal: all });
    answered = true;
    if (!response.ok) {
      const { error } = await readJson(response) ?? {};
      throw typeof error === "string" ? pullFailure(error, model, host) : notOllama();
    }
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of chunksOf(response)) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop()!;
      if (rest.length > MAX_LINE || lines.some(({ length }) => length > MAX_LINE)) throw notOllama();
      for (const line of lines) take(line);
      if (finished) return;
    }
    take(rest);
    if (!finished) throw told(ModelError, "Ollama ended the download before all of it was there.");
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (stalled.signal.aborted || code === "UND_ERR_BODY_TIMEOUT" || code === "UND_ERR_HEADERS_TIMEOUT") {
      throw told(ModelError, "Ollama has said nothing new for {minutes} minutes, so Solum has stopped this download.", { minutes: Math.max(1, Math.round(stalledMs / 60_000)) });
    }
    // Of fetch: nobody there, or the connection has ended in the middle.
    if (error instanceof TypeError) throw answered ? told(ModelError, "Ollama ended the download before all of it was there.") : code ? notRunning() : notOllama();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Whether Ollama lists a model now. Null when it does not say. */
export async function hasOllamaModel(is: (name: string) => boolean, signal: AbortSignal): Promise<boolean | null> {
  const { list } = await tags(signal);
  return list && list.models.some(({ name }) => is(name));
}

/** What the user has seen and said yes to. */
export interface RemovalYes {
  model: string;
  digest: string | null;
  sizeBytes: number | null;
}

/** Removes one tag that is still the one of the yes. `check` throws when it may not go, right before it does. */
export async function removeOllamaModel(yes: RemovalYes, check: () => void, signal: AbortSignal): Promise<void> {
  const { answered, list } = await tags(signal);
  if (!list) throw answered ? notOllama() : notRunning();
  if (ollamaElsewhere()) throw told(Error, "Ollama runs on another computer. Get and delete its models there.");
  const model = list.models.find(({ name }) => name === yes.model);
  if (!model || clip(model.digest) !== yes.digest || model.sizeBytes !== yes.sizeBytes) throw told(Error, "Stale list: this model has changed or is gone since you looked. Nothing was deleted.");
  if (model.location !== "this-computer") throw told(Error, "This model is not on this computer, so there is nothing to delete here.");
  check();
  let response: Response;
  try {
    response = await send("/api/delete", { method: "DELETE", body: named(model.name), signal: AbortSignal.timeout(60_000) });
  } catch {
    throw told(ModelError, "Ollama did not say whether the model was deleted. Look at the list again.");
  }
  const { error } = await readJson(response).catch(() => undefined) ?? {};
  if (!response.ok) throw typeof error === "string" ? told(ModelError, "{name}: {reason}", { name: "Ollama", reason: cleaned(error) }) : notOllama();
  if (await hasOllamaModel((name) => name === model.name, AbortSignal.timeout(LOOK_MS)) !== false) {
    throw told(ModelError, "Ollama did not say whether the model was deleted. Look at the list again.");
  }
}

export type DownloadState = "running" | "asks" | "done" | "stopped" | "interrupted" | "failed";

/** A download that solumd looks after. */
export interface ModelDownload extends PullProgress {
  id: string;
  /** As Ollama lists it. */
  model: string;
  /** The server that Ollama gets it from. */
  host: string;
  /** "asks" waits for a yes to the size. "interrupted": solumd was ended meanwhile. */
  state: DownloadState;
  /** The size that the user has agreed to, or "unknown" when they have agreed without one. */
  agreed: number | "unknown" | null;
  /** When the size was last compared with it. Null when it is not known. */
  freeBytes: number | null;
  startedAt: string;
  endedAt?: string;
  error?: string;
  errorText?: SolumText;
}
