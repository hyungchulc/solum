import http from "node:http";
import type { AddressInfo } from "node:net";

/** The official addresses, written out here again, so that a change of one shows in the tests. */
export const OFFICIAL = {
  "openai-api": "https://api.openai.com", "anthropic-api": "https://api.anthropic.com", "xai-api": "https://api.grok.com", "gemini-api": "https://generativelanguage.googleapis.com",
} as const;
export type TestVendor = keyof typeof OFFICIAL;
export const TEST_KEYS: Record<TestVendor, string> = {
  "openai-api": "sk-proj-Openai0Test1Key2Value3", "anthropic-api": "sk-ant-api03-Anthropic0Test1Key2", "xai-api": "xai-Grok0Test1Key2Value3Long", "gemini-api": "AIzaGemini0Test1Key2Value3Long4Enough5",
};
/** One model of each that has levels, by the documented form of the list. */
export const TEST_MODELS: Record<TestVendor, string> = { "openai-api": "gpt-6.3-astra", "anthropic-api": "claude-opus-5-6", "xai-api": "grok-4.7", "gemini-api": "gemini-3.8-flash" };

export interface Got { vendor: TestVendor; method: string; path: string; headers: http.IncomingHttpHeaders; body: any }
export type Reply = (res: http.ServerResponse, got: Got) => void;

const LISTS: Record<TestVendor, object> = {
  "openai-api": { object: "list", data: [{ id: "gpt-6.3-astra", object: "model" }, { id: "gpt-4o", object: "model" }, { id: "text-embedding-3-large", object: "model" }, { id: "../v1/files", object: "model" }] },
  "anthropic-api": { data: [{ type: "model", id: "claude-opus-5-6", display_name: "Claude Opus 5.6", max_tokens: 128000, capabilities: { effort: { supported: true, low: { supported: true }, medium: { supported: true }, high: { supported: true }, xhigh: { supported: true }, max: { supported: false } }, image_input: { supported: true } } }], has_more: false, last_id: "claude-opus-5-6" },
  "xai-api": { models: [{ id: "grok-4.7", input_modalities: ["text", "image"], output_modalities: ["text"], capabilities: { reasoning_effort: ["low", "medium", "high", "xhigh"] } }, { id: "grok-pictures", output_modalities: ["picture"] }] },
  "gemini-api": { models: [{ name: "models/gemini-3.8-flash", displayName: "Gemini 3.8 Flash", supportedGenerationMethods: ["generateContent"], thinking: true }, { name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro", supportedGenerationMethods: ["generateContent"], thinking: true }, { name: "models/aqa", supportedGenerationMethods: ["generateAnswer"] }] },
};

const sse = (event: any) => `${event.type ? `event: ${event.type}\n` : ""}data: ${JSON.stringify(event)}\n\n`;
/** What each sends for an answer of two parts, first to last. 12 in, 4 of them known already, and 5 out. */
export const ANSWERS: Record<TestVendor, object[]> = {
  "openai-api": [{ type: "response.created", response: {} }, { type: "response.output_text.delta", delta: "Hello " }, { type: "response.output_text.delta", delta: "there" },
    { type: "response.completed", response: { usage: { input_tokens: 12, input_tokens_details: { cached_tokens: 4 }, output_tokens: 5 } } }],
  "xai-api": [{ type: "response.output_text.delta", delta: "Hello " }, { type: "response.output_text.delta", delta: "there" },
    { type: "response.completed", response: { usage: { input_tokens: 12, input_tokens_details: { cached_tokens: 4 }, output_tokens: 5, cost_in_usd_ticks: 250_000_000 } } }],
  "anthropic-api": [{ type: "message_start", message: { usage: { input_tokens: 8, cache_read_input_tokens: 4, output_tokens: 1 } } }, { type: "ping" }, { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Hm." } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "Hello " } }, { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "there" } },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } }, { type: "message_stop" }],
  "gemini-api": [{ candidates: [{ content: { parts: [{ text: "Hm.", thought: true }] } }] }, { candidates: [{ content: { parts: [{ text: "Hello " }] } }] },
    { candidates: [{ content: { parts: [{ text: "there" }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 12, cachedContentTokenCount: 4, candidatesTokenCount: 3, thoughtsTokenCount: 2 } }],
};
export const streamed = (res: http.ServerResponse, events: object[]) => { res.writeHead(200, { "Content-Type": "text/event-stream" }); for (const event of events) res.write(sse(event)); };
export const refusing = (status: number, body: object, headers: Record<string, string> = {}): Reply => (res) => { res.writeHead(status, { "Content-Type": "application/json", ...headers }); res.end(JSON.stringify(body)); };

/**
 * One server of this computer in the place of all four companies. `fetch` is what a test puts in the place of the global one: only the
 * official addresses lead here, and any other address outside of this computer is an error, so no test can reach a company.
 */
export class ModelCompanies {
  readonly got: Got[] = [];
  /** What a list or a request is answered with, in place of the usual. */
  onList?: Reply;
  onAsk?: Reply;
  private server!: http.Server;
  private port = 0;
  private readonly real = globalThis.fetch;

  async open(): Promise<this> {
    this.server = http.createServer((req, res) => {
      let text = "";
      req.setEncoding("utf8").on("data", (chunk) => { text += chunk; }).on("end", () => {
        const vendor = req.headers["x-test-vendor"] as TestVendor, got: Got = { vendor, method: req.method!, path: req.url!, headers: req.headers, body: text ? JSON.parse(text) : undefined };
        this.got.push(got);
        if (req.method === "GET") return this.onList ? this.onList(res, got) : void res.end(JSON.stringify(LISTS[vendor]));
        if (this.onAsk) return this.onAsk(res, got);
        streamed(res, ANSWERS[vendor]); res.end();
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as AddressInfo).port;
    return this;
  }
  /** For a test whose solumd is a program of its own, which puts something like `fetch` below in place itself. */
  get address() { return `http://127.0.0.1:${this.port}`; }
  asks() { return this.got.filter(({ method }) => method === "POST"); }

  readonly fetch: typeof fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input), [vendor] = Object.entries(OFFICIAL).find(([, origin]) => origin === url.origin) ?? [];
    if (!vendor) return url.hostname === "127.0.0.1" ? this.real(input, init) : Promise.reject(new Error(`A test would have reached ${url.origin}.`));
    return this.real(`http://127.0.0.1:${this.port}${url.pathname}${url.search}`, { ...init, headers: { ...init?.headers as Record<string, string>, "x-test-vendor": vendor } });
  };
  async close() { this.server.closeAllConnections(); await new Promise<void>((resolve) => this.server.close(() => resolve())); }
}
