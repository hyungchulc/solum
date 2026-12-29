import { stat, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { told, type SolumText } from "../texts.js";
import { enrichOllamaModel, parseOllamaTags, type OllamaInventoryModel } from "./ollamaInventory.js";
import { sameModel } from "./modelName.js";
import { findExecutable, localOllamaUrl, ModelError, ollamaElsewhere, ollamaUrl } from "./providers.js";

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
  /** Only a literal local endpoint can receive mutation consent. */
  endpoint?:string;
  generation?:string;
  deletionAvailable?:boolean;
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

/**
 * The Ollama on this computer, by its literal address. What changes something there goes to exactly this one until it has ended,
 * and what was agreed to for one address does not hold for another.
 */
export function ollamaHere(expected?:string): string {
  const url = localOllamaUrl(ollamaUrl("/"));
  if (!url) throw told(Error, "Ollama runs on another computer. Get and delete its models there.");
  if(expected!==undefined&&url.origin!==expected)throw told(Error,"Stale request: this download has changed meanwhile. Look at it again.");
  return url.origin;
}

function send(path: string, { method = "GET", body, signal, at }: { method?: string; body?: Json; signal: AbortSignal; at?: string }): Promise<Response> {
  const url=at?new URL(path,at):ollamaUrl(path);
  if(at&&!localOllamaUrl(url))throw told(Error,"Ollama runs on another computer. Get and delete its models there.");
  return fetch(url, {
    // Another address could be another computer.
    method, signal, redirect: "error", ...(body && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
}

/** Null when nobody takes the connection. Without `body`, the answer was none of Ollama's. */
async function look(path: string, signal: AbortSignal, body?: Json, at?: string): Promise<{ status: number; body?: Json } | null> {
  const limited = AbortSignal.any([signal, AbortSignal.timeout(LOOK_MS)]);
  let response: Response;
  try {
    response = await send(path, { at, signal: limited, ...(body && { method: "POST", body }) });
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

async function tags(signal: AbortSignal, at?: string) {
  const answer = await look("/api/tags", signal, undefined, at);
  const list = answer?.status === 200 ? parseOllamaTags(answer.body, !at && ollamaElsewhere() ? "other-computer" : "this-computer") : null;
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

/** What Ollama has loaded now. Undefined when it does not say so in a way that is clear for every model. */
async function loadedNow(signal: AbortSignal, at?: string) {
  const answer = await look("/api/ps", signal, undefined, at);
  if (answer?.status !== 200 || !Array.isArray(answer.body?.models)) return undefined;
  const rows = answer.body.models.map(object);
  return rows.length<=MAX_MODELS&&rows.every(row=>row&&[row.name,row.model].some(name=>typeof name==="string"&&name.trim().length>0))?rows as Json[]:undefined;
}

export async function readLocalModels({ signal = new AbortController().signal, home }: { signal?: AbortSignal; home?: string } = {}): Promise<LocalModels> {
  let endpoint:string|undefined;try{endpoint=ollamaHere()}catch{/* Remote inventory remains read-only. */}
  const address=ollamaUrl("/").host,elsewhere=ollamaElsewhere()!==undefined;
  const [{ answered, list }, version, commandFound, freeBytes] = await Promise.all([
    tags(signal,endpoint), look("/api/version", signal,undefined,endpoint), findExecutable("ollama").then((path) => path !== undefined), freeForModels({ home }),
  ]);
  const found: LocalModels = {
    state: list ? "ready" : answered ? "unclear" : commandFound || ollamaElsewhere() ? "stopped" : "missing",
    address, elsewhere, ...(endpoint&&{endpoint}), commandFound,
    version: list && typeof version?.body?.version === "string" ? clip(version.body.version) : null,
    models: [], loadedKnown: false, listedBytes: list?.localListedSizeBytes ?? null, freeBytes,
  };
  if (!list) return found;

  const rows = await loadedNow(signal,endpoint);
  found.loadedKnown = rows !== undefined;
  // What a model can do takes a question for each. One that is slow or fails leaves its facts open, and the list still comes.
  const enough = AbortSignal.any([signal, AbortSignal.timeout(SHOW_ALL_MS)]), queue = list.models.entries();
  await Promise.all(Array.from({ length: SHOW_AT_ONCE }, async () => {
    for (const [index, model] of queue) {
      const show = enough.aborted ? null : await look("/api/show", enough, named(model.name),endpoint).catch(() => null);
      const { capabilities, ...facts } = enrichOllamaModel(model, show?.status === 200 ? show.body : undefined);
      const row = rows?.find((each) => [each.name,each.model].some(name=>typeof name==="string"&&sameModel(name,model.name))||!!model.digest&&each.digest===model.digest);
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
  /** The part that it named first. Another one means that the name leads to another version by now. */
  firstPart: string | null;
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
  { model, host, address }: { model: string; host: string; address: string }, onProgress: (progress: PullProgress) => void, signal: AbortSignal, { stalledMs = STALLED_MS } = {},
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
    const progress: PullProgress = { step, totalBytes: sum("total"), doneBytes: sum("done"), firstPart: layers.keys().next().value ?? null };
    // Only something new counts. A server that repeats itself for ever has stopped, too.
    const now = `${row.status} ${progress.totalBytes} ${progress.doneBytes}`;
    if (now === before) return;
    before = now;
    moved();
    onProgress(progress);
  };

  try {
    const response = await send("/api/pull", { at: address, method: "POST", body: { ...named(model), stream: true }, signal: all });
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

/** Whether the Ollama at an address lists a model now. Null when it does not say. */
export async function hasOllamaModel(address: string, is: (name: string) => boolean, signal: AbortSignal): Promise<boolean | null> {
  const { list } = await tags(signal, address);
  return list && list.models.some(({ name }) => is(name));
}

/** What the user has seen and said yes to. */
export interface RemovalYes {
  /** Host and port of the Ollama whose list it was. */
  address: string;
  /** Full literal origin for a daemon-owned inventory confirmation. */
  endpoint?:string;
  model: string;
  digest: string | null;
  sizeBytes: number | null;
}

/**
 * Removes one tag that is still the one of the yes, and that Ollama says is not loaded. `check` throws when it may not go, right
 * before it does. Between the last look and the end of it, another program can still begin to use the model.
 */
export async function removeOllamaModel(yes: RemovalYes, check: () => void, signal: AbortSignal): Promise<void> {
  const at = ollamaHere(yes.endpoint);
  const { answered, list } = await tags(signal, at);
  if (!list) throw answered ? notOllama() : notRunning();
  const model = list.models.find(({ name }) => name === yes.model);
  if (!model || new URL(at).host !== yes.address || clip(model.digest) !== yes.digest || model.sizeBytes !== yes.sizeBytes) throw told(Error, "Stale list: this model has changed or is gone since you looked. Nothing was deleted.");
  if (model.location !== "this-computer") throw told(Error, "This model is not on this computer, so there is nothing to delete here.");
  // Without it, nothing shows that this is the one that the user has seen.
  if(!model.digest||clip(model.digest)!==model.digest||model.sizeBytes===null)throw told(Error,"Stale list: this model has changed or is gone since you looked. Nothing was deleted.");
  const loaded=await loadedNow(signal,at);
  if (!loaded) throw told(Error, "Ollama does not say which models are loaded, so Solum does not know whether this one is in use. Nothing was deleted.");
  if (loaded.some(row=>[row.name,row.model].some(name=>typeof name==="string"&&sameModel(name,model.name))||row.digest===model.digest)) {
    throw told(Error, "Stale list: this model is loaded now, so something may be using it. Nothing was deleted. Ollama lets go of it some minutes after its last use.");
  }
  signal.throwIfAborted();ollamaHere(at);check();
  let response: Response;
  try {
    response = await send("/api/delete", { at, method: "DELETE", body: named(model.name), signal: AbortSignal.timeout(60_000) });
  } catch {
    throw told(ModelError, "Ollama did not say whether the model was deleted. Look at the list again.");
  }
  const { error } = await readJson(response).catch(() => undefined) ?? {};
  if (!response.ok) throw typeof error === "string" ? told(ModelError, "{name}: {reason}", { name: "Ollama", reason: cleaned(error) }) : notOllama();
  if (await hasOllamaModel(at, (name) => name === model.name, AbortSignal.timeout(LOOK_MS)) !== false) {
    throw told(ModelError, "Ollama did not say whether the model was deleted. Look at the list again.");
  }
}

export type DownloadState = "running" | "asks" | "done" | "unclear" | "stopped" | "interrupted" | "failed";

/** A download that solumd looks after. */
export interface ModelDownload extends PullProgress {
  id: string;
  /** As Ollama lists it. */
  model: string;
  /** The server that Ollama gets it from. */
  host: string;
  /** The Ollama on this computer that gets it. A yes holds only there. */
  address: string;
  /** Lifecycle revision, renewed on restart and transitions. */
  revision?:string;
  /** "asks" waits for a yes to the size. "unclear": Ollama said that it is done, and then not whether the model is there. "interrupted": solumd was ended meanwhile. */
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
