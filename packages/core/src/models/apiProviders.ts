import { scrubSecrets } from "../security/scrubSecrets.js";
import { reasonOf, told, type SolumText } from "../texts.js";
import type { Effort } from "../types.js";
import { API_VENDORS, apiChoice, type ApiModel, type ApiVendorId } from "./apiVendors.js";
import { limitText } from "./limits.js";
import { reporter, type AnswerLive, type Written } from "./liveAnswer.js";
import { ModelError, picturesOf, wasUnsent, type ModelAnswer, type ModelRequest } from "./providers.js";

type Json = Record<string, any>;

/** What has come of an answer so far. `end` is set by the event that closes it: without that, the rest is missing. */
interface Reading extends Written { usage?: ModelAnswer["usage"]; end?: "done" | "cut" | "declined" }

/** How one API is spoken to. The address is fixed here: neither a setting nor an environment variable leads a key elsewhere. */
interface Api {
  origin: string;
  /** A key in an address would end up in logs on the way, so it is always in a header. */
  headers(key: string): Record<string, string>;
  /** The list costs nothing. `next` is the address of the next page. */
  list: { path: string; read(body: Json): { models: (ApiModel | undefined)[]; next?: string } };
  /** `pictures` are the JPEGs of marked parts of a screen already checked by `picturesOf`, as bare Base64; empty for a text-only request. */
  ask(model: ApiModel, request: ModelRequest, pictures: readonly string[]): { path: string; body: Json };
  /** Throws what an event reports as a failure. */
  read(event: Json, reading: Reading): void;
}

/** Any other level is left out rather than guessed. */
const LEVELS = ["low", "medium", "high", "xhigh", "max"] as const satisfies readonly Effort[];
const levels = (has: (level: string) => boolean) => { const found = LEVELS.filter(has); return found.length ? { efforts: found } : {}; };
const count = (value: unknown) => (typeof value === "number" && value > 0 ? value : 0);
const rows = (value: unknown): Json[] => (Array.isArray(value) ? value.filter((row) => row && typeof row === "object" && typeof (row.id ?? row.name) === "string") : []);
const nameOf = (name: unknown) => (typeof name === "string" && name.trim() ? { name: name.trim().slice(0, 100) } : {});

/**
 * OpenAI's list has ids and nothing about what a model does, and other lists have some of these too. A name that is missing here only
 * makes the list longer: the company refuses what cannot write text.
 */
const NO_TEXT = /embed|whisper|transcri|tts|dall-e|image|imagine|audio|realtime|moderation|sora|veo|video|^(babbage|davinci)-/i;

/** What the documentation of OpenAI names with these three levels. The list does not say it. */
const OPENAI_LEVELS = /^gpt-(5\.4|5\.5|6-astra|6-luna|6\.1-sol|6\.1-terra|6\.2-astra|6\.2-sol|6\.3-astra)(-\d{4}-\d{2}-\d{2})?$/;
/** The same of Google's `thinkingLevel`. Gemini 2.5 has a budget in tokens instead, which is no such choice. */
const GEMINI_LEVELS = /^gemini-(4-argon|3\.8-flash|3\.6-flash|3\.5-flash-lite|3\.1-flash-lite|3-flash)(-preview|-latest)?(-\d+)*$/;

/** One dollar in the unit in which xAI reports what a request has cost. */
const TICKS = 1e10;

/** The Responses API, as OpenAI has made it and xAI speaks it too. xAI's image input takes `input_image` with a data URL (https://docs.grok.com/developers/model-capabilities/images/understanding); OpenAI's list does not say which models take an image, so it is never given one here. */
const responses: Pick<Api, "headers" | "ask" | "read"> = {
  headers: (key) => ({ Authorization: `Bearer ${key}` }),
  ask: ({ id }, { system, prompt, effort }, pictures) => ({
    path: "/v1/responses",
    body: {
      model: id, stream: true, input: [...(system ? [{ role: "system", content: system }] : []),
        { role: "user", content: pictures.length
          ? [...pictures.map((data) => ({ type: "input_image", image_url: `data:image/jpeg;base64,${data}` })), { type: "input_text", text: prompt }]
          : prompt }],
      // Both keep a request for later use otherwise.
      store: false,
      ...(effort && { reasoning: { effort } }),
    },
  }),
  read({ type, delta, response, item, ...event }, reading) {
    if (type === "response.output_item.added" && item?.type === "reasoning") reading.doing = { kind: "thinking" };
    if (type === "response.output_text.delta" && typeof delta === "string") reading.text += delta;
    if (type === "response.refusal.delta") reading.end = "declined";
    if (type === "error") throw problemOf(event.error ?? event);
    if (type === "response.failed") throw Object.assign(problemOf(response?.error), usageOf(response?.usage));
    if (type !== "response.completed" && type !== "response.incomplete") return;
    Object.assign(reading, usageOf(response?.usage));
    reading.end ??= type === "response.completed" ? "done" : response?.incomplete_details?.reason === "content_filter" ? "declined" : "cut";

    function usageOf(usage: Json | null | undefined) {
      return usage ? { usage: {
        inputTokens: count(usage.input_tokens), cachedInputTokens: count(usage.input_tokens_details?.cached_tokens), outputTokens: count(usage.output_tokens),
        ...(typeof usage.cost_in_usd_ticks === "number" && { costUsd: usage.cost_in_usd_ticks / TICKS }),
      } } : {};
    }
  },
};

/** What the documentation of each company says, read on 2026-12-30. The pages are in docs/research/model-apis.md. */
const APIS: Record<ApiVendorId, Api> = {
  "openai-api": {
    ...responses,
    origin: "https://api.openai.com",
    list: { path: "/v1/models", read: ({ data }) => ({ models: rows(data).map(({ id }) => ({ id, ...(OPENAI_LEVELS.test(id) && levels((level) => ["low", "medium", "high"].includes(level))) })) }) },
  },
  "xai-api": {
    ...responses,
    // docs.x.ai leads to docs.grok.com, and every page there names this host.
    origin: "https://api.grok.com",
    list: {
      path: "/v1/language-models",
      read: ({ models }) => ({ models: rows(models).map(({ id, input_modalities: incoming, output_modalities: out, capabilities }) =>
        Array.isArray(out) && !out.includes("text") ? undefined : { id, ...levels((level) => Array.isArray(capabilities?.reasoning_effort) && capabilities.reasoning_effort.includes(level)), ...(Array.isArray(incoming) && incoming.includes("image") && { seesPictures: true as const }) }) }),
    },
  },
  "anthropic-api": {
    origin: "https://api.anthropic.com",
    headers: (key) => ({ "x-api-key": key, "anthropic-version": "2026-10-21" }),
    list: {
      path: "/v1/models?limit=1000",
      read: ({ data, has_more: more, last_id: last }) => ({
        models: rows(data).map(({ id, display_name: name, capabilities, max_tokens: most }) => ({
          id, ...nameOf(name), ...levels((level) => capabilities?.effort?.[level]?.supported === true), ...(count(most) && { maxTokens: count(most) }),
          // Only what the list itself says: `capabilities.image_input.supported === true` (https://platform.claude.com/docs/en/api/models/list).
          ...(capabilities?.image_input?.supported === true && { seesPictures: true as const }),
        })),
        ...(more === true && typeof last === "string" && { next: `/v1/models?limit=1000&after_id=${encodeURIComponent(last)}` }),
      }),
    },
    ask: ({ id, maxTokens = 4096 }, { system, prompt, effort }, pictures) => ({
      path: "/v1/messages",
      // It has to have a limit. This is far longer than an answer in Solum, and what is not used costs nothing.
      // An image is a content block before the text (https://platform.claude.com/docs/en/build-with-claude/vision).
      body: { model: id, max_tokens: Math.min(maxTokens, 32_000), stream: true, ...(system && { system }),
        messages: [{ role: "user", content: pictures.length
          ? [...pictures.map((data) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } })), { type: "text", text: prompt }]
          : prompt }],
        ...(effort && { output_config: { effort } }) },
    }),
    read({ type, message, delta, usage, error, content_block: block }, reading) {
      if (type === "error") throw problemOf(error);
      if (type === "content_block_start" && /thinking/.test(block?.type)) reading.doing = { kind: "thinking" };
      if (type === "content_block_delta" && delta?.type === "text_delta" && typeof delta.text === "string") reading.text += delta.text;
      const now: Json | undefined = type === "message_start" ? message?.usage : type === "message_delta" ? usage : undefined;
      if (now) {
        const { inputTokens = 0, cachedInputTokens = 0, outputTokens = 0 } = reading.usage ?? {};
        reading.usage = {
          // The later numbers are of the whole message, and leave out what has not changed.
          inputTokens: typeof now.input_tokens === "number" ? count(now.input_tokens) + count(now.cache_creation_input_tokens) + count(now.cache_read_input_tokens) : inputTokens,
          cachedInputTokens: typeof now.cache_read_input_tokens === "number" ? count(now.cache_read_input_tokens) : cachedInputTokens,
          outputTokens: typeof now.output_tokens === "number" ? count(now.output_tokens) : outputTokens,
        };
      }
      const reason = type === "message_delta" ? delta?.stop_reason : undefined;
      if (reason) reading.end = reason === "end_turn" || reason === "stop_sequence" ? "done" : reason === "refusal" ? "declined" : "cut";
    },
  },
  "gemini-api": {
    origin: "https://generativelanguage.googleapis.com",
    headers: (key) => ({ "x-goog-api-key": key }),
    list: {
      path: "/v1beta/models?pageSize=1000",
      read: ({ models, nextPageToken: next }) => ({
        models: rows(models).map(({ name, displayName, supportedGenerationMethods: can, thinking }) => {
          const id = String(name).replace(/^models\//, "");
          return Array.isArray(can) && can.includes("generateContent") ? { id, ...nameOf(displayName), ...(thinking === true && GEMINI_LEVELS.test(id) && levels((level) => ["low", "medium", "high"].includes(level))) } : undefined;
        }),
        ...(typeof next === "string" && next && { next: `/v1beta/models?pageSize=1000&pageToken=${encodeURIComponent(next)}` }),
      }),
    },
    ask: ({ id }, { system, prompt, effort }) => ({
      path: `/v1beta/models/${encodeURIComponent(id)}:streamGenerateContent?alt=sse`,
      body: {
        ...(system && { systemInstruction: { parts: [{ text: system }] } }), contents: [{ role: "user", parts: [{ text: prompt }] }],
        // The project of the key can have logs switched on. Those of Solum's requests stay out.
        store: false,
        ...(effort && { generationConfig: { thinkingConfig: { thinkingLevel: effort } } }),
      },
    }),
    read({ error, candidates, promptFeedback, usageMetadata: usage }, reading) {
      if (error) throw problemOf(error);
      const [first] = Array.isArray(candidates) ? candidates as Json[] : [];
      // What it thinks on the way is not its answer.
      for (const { text, thought } of (first?.content?.parts ?? []) as Json[]) {
        if (thought === true) reading.doing = { kind: "thinking" };
        else if (typeof text === "string") reading.text += text;
      }
      if (usage) reading.usage = { inputTokens: count(usage.promptTokenCount), cachedInputTokens: count(usage.cachedContentTokenCount), outputTokens: count(usage.candidatesTokenCount) + count(usage.thoughtsTokenCount) };
      const reason = promptFeedback?.blockReason ? "blocked" : first?.finishReason;
      if (reason) reading.end = reason === "STOP" ? "done" : reason === "MAX_TOKENS" || reason === "CONTINUATION" ? "cut" : "declined";
    },
  },
};

/** What the company itself reports, before it is put into words. `status` is missing for one that comes in the middle of an answer. */
class Reported extends Error {
  usage?: ModelAnswer["usage"];
  constructor(readonly error: Json, readonly status?: number, readonly headers?: Headers) { super(typeof error.message === "string" ? error.message : ""); }
}
const problemOf = (error: unknown) => new Reported(error && typeof error === "object" ? error as Json : {});

/** Limits that waiting does not end. OpenAI, Anthropic and xAI report them under several names, some of them only in words. */
const MONEY = /insufficient_quota|credit_balance|spend_limit|usage_limit_exceeded|\bcredits?\b|spending limit|API usage limits/i;
const BAD_KEY = /api[ _-]?key[^.]{0,40}\b(invalid|incorrect|not valid|expired)|(invalid|incorrect|expired)[^.]{0,20}api[ _-]?key|API_KEY_INVALID/i;

/** When to try again, only as the answer itself says it. */
function retryAt(headers: Headers | undefined, error: Json, now: number): string | undefined {
  const named = (Array.isArray(error.details) ? error.details as Json[] : []).find((detail) => typeof detail?.retryDelay === "string")?.retryDelay as string | undefined;
  const ms = headers?.get("retry-after-ms"), after = headers?.get("retry-after");
  const wait = ms ? Number(ms) : after ? (/^\d+(\.\d+)?$/.test(after) ? Number(after) * 1000 : Date.parse(after) - now) : named && /^[\d.]+s$/.test(named) ? parseFloat(named) * 1000 : NaN;
  return wait > 0 && wait < 32 * 86_400_000 ? new Date(now + wait).toISOString() : undefined;
}

/** In Solum's words where the reason is known. Those of the company can repeat a part of the key, so it is taken out of the others. */
function explain(name: string, model: string | undefined, key: string, { error, status, headers, message, usage }: Reported): ModelError {
  const all = JSON.stringify(error), kindOf = String(error.type ?? error.code ?? error.status ?? "");
  const reason = scrubSecrets(message.split(key).join("[…]")).replace(/\s+/g, " ").trim().slice(0, 300);
  const say = (): ModelError => {
    if (status === 401 || BAD_KEY.test(all)) return told(ModelError, "{name} does not accept your key. It may be mistyped, expired or revoked. Change it under Models in the settings.", { name });
    if ((status === 429 || status === 402 || status === 400 || status === 403) && MONEY.test(all)) return told(ModelError, "{name} says that the credit or the spending limit of your account there is used up.", { name }, "limit");
    if (status === 429 || /rate_limit|RESOURCE_EXHAUSTED/i.test(kindOf)) {
      const resetsAt = retryAt(headers, error, Date.now());
      return Object.assign(told(ModelError, "{name}: {reason}", { name, reason: limitText({ ...(resetsAt && { resetsAt }) }) }, "limit"), { limits: [{ reached: true, ...(resetsAt && { resetsAt }) }] });
    }
    if (status === 403) return told(ModelError, "{name} does not let your key do this. {reason}", { name, reason });
    if (status === 404 && model) return told(ModelError, "{name} has no model “{model}” for your key. Check the key again under Models in the settings.", { name, model });
    if ((status !== undefined && status >= 500) || /overloaded|unavailable|server_error|api_error/i.test(kindOf)) return told(ModelError, "{name} has a fault or too much to do right now. Try again later. {reason}", { name, reason });
    return told(ModelError, "{name}: {reason}", { name, reason: reason || { key: "It returned no answer ({status}).", params: { status: status ?? 200 } } });
  };
  return Object.assign(say(), { answered: true as const }, usage && { usage });
}

/** Far more than an answer with all its events. */
const MAX_BYTES = 20_000_000;

/** Each `data:` of a stream of server-sent events. */
async function* eventsIn(body: AsyncIterable<Uint8Array>): AsyncGenerator<Json> {
  const decoder = new TextDecoder();
  let rest = "", bytes = 0, data: string[] = [];
  for await (const chunk of body) {
    if ((bytes += chunk.length) > MAX_BYTES) throw told(ModelError, "It wrote more than Solum can take in, so it was stopped.");
    const lines = (rest + decoder.decode(chunk, { stream: true })).split(/\r\n|\n/);
    rest = lines.pop()!;
    for (const line of lines) {
      if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
      if (line || !data.length) continue;
      const text = data.join("\n");
      data = [];
      let event: unknown;
      try { event = JSON.parse(text); } catch { continue; }
      if (event && typeof event === "object") yield event as Json;
    }
  }
}

async function reportedBy(response: Response): Promise<Reported> {
  let body: unknown;
  try { body = JSON.parse((await response.text()).slice(0, 100_000)); } catch { /* A gateway on the way can answer with a page. */ }
  const { error, code } = (Array.isArray(body) ? body[0] : body ?? {}) as Json;
  return new Reported(typeof error === "string" ? { message: error, code } : error ?? {}, response.status, response.headers);
}

/** Why nothing went out: the name, the connection or the certificate. Everything later is not certain. */
const notConnected = (error: unknown) => wasUnsent(error) || /CERT|SIGNATURE|^ERR_TLS/.test((error as { cause?: { code?: string } }).cause?.code ?? "");

export interface ApiCall { vendor: ApiVendorId; key: string; signal?: AbortSignal; timeoutMs: number }

/** Runs one exchange and puts every way in which it can fail into words. Nothing here asks a second time. */
async function exchange<T>({ vendor, key, signal, timeoutMs }: ApiCall, model: string | undefined, run: (get: (path: string, body?: Json) => Promise<Response>) => Promise<T>): Promise<T> {
  const { name } = API_VENDORS[vendor], { origin, headers } = APIS[vendor], timeout = AbortSignal.timeout(timeoutMs), combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let out = false;
  try {
    return await run(async (path, body) => {
      combined.throwIfAborted();
      out = true;
      const response = await fetch(new URL(path, origin), {
        method: body ? "POST" : "GET", headers: { ...headers(key), ...(body && { "Content-Type": "application/json" }) }, ...(body && { body: JSON.stringify(body) }),
        // Another address would get the key and the text.
        redirect: "error", signal: combined,
      });
      if (!response.ok) throw await reportedBy(response);
      return response;
    });
  } catch (error) {
    if (error instanceof Reported) throw explain(name, model, key, error);
    const unsent = !out || notConnected(error);
    const failed = (): ModelError => {
      if (timeout.aborted) return told(ModelError, "{name} did not answer within {seconds} seconds.", { name, seconds: Math.round(timeoutMs / 1000) }, "timeout");
      if (signal?.aborted) return signal.reason instanceof ModelError ? signal.reason : told(ModelError, "{name} was stopped.", { name }, "stopped");
      if (error instanceof ModelError) return Object.assign(told(ModelError, "{name}: {reason}", { name, reason: reasonOf(error) }), error.usage && { usage: error.usage });
      const reason = (error as { cause?: { code?: string } }).cause?.code ?? "";
      if (unsent) return told(ModelError, "Solum could not reach the service of {name}. {reason}", { name, reason }, "offline");
      return Object.assign(told(ModelError, "The connection to {name} broke off after the request had gone out. It may have been answered and billed there, so Solum does not send it again by itself.", { name }), { uncertain: true as const });
    };
    throw Object.assign(failed(), unsent && { unsent: true as const });
  }
}

/** What the company lists for this key. It asks no model, so it costs nothing. */
export const listApiModels = (call: ApiCall): Promise<ApiModel[]> => exchange(call, undefined, async (get) => {
  const { list } = APIS[call.vendor], found = new Map<string, ApiModel>();
  let path: string | undefined = list.path;
  // No company has more pages than that at this size.
  for (let page = 0; path && page < 5; page++) {
    const body = await (await get(path)).json().catch(() => ({})) as Json | null;
    const { models, next } = list.read(body ?? {});
    for (const model of models) if (model && !NO_TEXT.test(model.id) && apiChoice(`${call.vendor}/${model.id}`)) found.set(model.id, model);
    path = next;
  }
  return [...found.values()];
});

/** Asks one model once. `began` is called with nothing left to wait for, and what it throws stops the request. */
export async function askApi(call: ApiCall, model: ApiModel, request: ModelRequest, began: () => void, live?: AnswerLive): Promise<ModelAnswer> {
  const { ask, read } = APIS[call.vendor];
  // Fail-closed: a picture goes only to a model whose company's own list says it takes images, never to an API that cannot carry one.
  const pictures = picturesOf(request.images);
  if (pictures.length && model.seesPictures !== true) throw Object.assign(told(ModelError, "The picture of the marked part cannot be used."), { unsent: true as const });
  let refused: { error: unknown } | undefined;
  try {
    return await exchange(call, model.id, async (get) => {
      const { path, body } = ask(model, request, pictures);
      call.signal?.throwIfAborted();
      try { began(); } catch (error) { refused = { error }; throw error; }
      const response = await get(path, body), report = reporter(live), reading: Reading = report.written;
      if (response.body) for await (const event of eventsIn(response.body as unknown as AsyncIterable<Uint8Array>)) { read(event, reading); report.tell(); }
      const paid = reading.usage && { usage: reading.usage };
      // The connection can also end in good order in the middle of an answer.
      if (!reading.end) throw new TypeError("The answer has no end.");
      if (reading.end === "declined") throw Object.assign(told(ModelError, "It declined to answer this."), paid);
      if (reading.end === "cut") throw Object.assign(told(ModelError, "Its answer reached the greatest length that it can have before it was finished, so nothing of it was kept. Ask for less at once."), paid);
      if (!reading.text.trim()) throw Object.assign(told(ModelError, "It returned no answer."), paid);
      return { text: reading.text, ...paid };
    });
  } catch (error) {
    // Not the fault of the model.
    throw refused ? refused.error : error;
  }
}
