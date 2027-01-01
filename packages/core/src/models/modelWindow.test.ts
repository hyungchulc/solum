import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http, { type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EarlierMessage } from "../db/conversations.js";
import { earlierBudget, fitHistory, LOCAL_WINDOW, modelWindow, tokensOf } from "./modelWindow.js";

let dir: string, ollama: Server | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-window-")); vi.stubEnv("CODEX_HOME", dir); vi.stubEnv("OLLAMA_HOST", "127.0.0.1:1"); });
afterEach(async () => {
  if (ollama) { ollama.closeAllConnections(); await new Promise<void>((resolve) => { ollama!.close(() => resolve()); }); ollama = undefined; }
  vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true });
});
/** Answers of a made-up Ollama, by path. */
async function serve(answers: Record<string, unknown>) {
  const asked: string[] = [];
  ollama = http.createServer((req, res) => { asked.push(req.url!); const answer = answers[req.url!]; res.statusCode = answer ? 200 : 404; res.end(JSON.stringify(answer ?? {})); });
  await new Promise<void>((resolve) => { ollama!.listen(0, "127.0.0.1", resolve); });
  vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(ollama.address() as AddressInfo).port}`);
  return asked;
}
const show = (most: number, parameters = "") => ({ parameters, model_info: { "general.architecture": "fixture", "fixture.context_length": most } });

describe("the window of a model", () => {
  it("is what Ollama has loaded it with, else what is set for it, and never what it could take at most", async () => {
    await serve({ "/api/ps": { models: [{ name: "other:latest", context_length: 9 }, { name: "small:latest", context_length: 32_768 }] }, "/api/show": show(131_072, "temperature 1\nnum_ctx   8192") });
    expect(await modelWindow("ollama/small")).toBe(32_768);
    expect(await modelWindow("ollama/unloaded")).toBe(8192);
  });
  it("is the usual one of Ollama when it says nothing, or less when the model cannot take that", async () => {
    expect(await modelWindow("ollama/any")).toBe(LOCAL_WINDOW);
    await serve({ "/api/show": show(131_072) });
    expect(await modelWindow("ollama/any")).toBe(LOCAL_WINDOW);
    ollama!.close(); await serve({ "/api/show": show(2048), "/api/ps": { models: [{ name: "any", context_length: "a lot" }] } });
    expect(await modelWindow("ollama/any")).toBe(2048);
  });
  it("of a model of Codex is in the list that Codex keeps", async () => {
    const list = (models: object[]) => writeFileSync(join(dir, "models_cache.json"), JSON.stringify({ models }));
    list([{ slug: "large", context_window: 272_000, effective_context_window_percent: 95 }, { slug: "plain", context_window: 100_000 }, { slug: "odd", context_window: "many" }, { slug: "twice", context_window: 5000 }, { slug: "twice", context_window: 6000 }]);
    expect([await modelWindow("codex/large"), await modelWindow("codex/large/fast"), await modelWindow("codex", "plain"), await modelWindow("codex/odd"), await modelWindow("codex/twice"), await modelWindow("codex/none"), await modelWindow("codex")])
      .toEqual([258_400, 258_400, 100_000, undefined, undefined, undefined, undefined]);
    expect([await modelWindow("claude"), await modelWindow("auto"), await modelWindow("solum-local")]).toEqual([undefined, undefined, undefined]);
  });
});

describe("what fits", () => {
  const turns = (count: number, text = "x".repeat(300)): EarlierMessage[] => Array.from({ length: count }, (_, index) => [{ from: "user" as const, text: `Q${index} ${text}` }, { from: "assistant" as const, text: `A${index} ${text}` }]).flat();
  const synopsis: EarlierMessage = { from: "assistant", imported: true, text: "Earlier synopsis" };
  const size = (history: EarlierMessage[]) => history.reduce((sum, { text }) => sum + tokensOf(text), 0);

  it("counts letters that take a token of their own as such", () => {
    expect([tokensOf("abcdef"), tokensOf("가나다"), tokensOf("")]).toEqual([2, 3, 0]);
    expect(earlierBudget(4096)).toBeLessThan(earlierBudget(32_768));
    expect(earlierBudget(10_000_000)).toBe(earlierBudget(200_000));
  });
  it("keeps whole turns from the newest on, the synopsis before them, and says what had to go", () => {
    const history = [synopsis, ...turns(40)], fitted = fitHistory(history, 4096, 1500);
    expect(size(fitted)).toBeLessThanOrEqual(earlierBudget(4096));
    expect(fitted[0]).toBe(synopsis);
    expect(fitted[1]!.text).toMatch(/^\d+ older message\(s\) of this chat did not fit/);
    expect(fitted.slice(2)).toEqual(history.slice(-(fitted.length - 2)));
    expect(fitted[2]!.from).toBe("user");
    expect(Number(fitted[1]!.text.split(" ")[0])).toBe(history.length - fitted.length + 1);
  });
  it("gives way to what else is sent, down to nothing", () => {
    expect(fitHistory(turns(10), 4096, 2900).length).toBeLessThan(fitHistory(turns(10), 4096, 500).length);
    expect(fitHistory([synopsis, ...turns(3)], 4096, 9000)).toEqual([{ from: "assistant", imported: true, text: expect.stringMatching(/^7 older/) }]);
  });
  it("counts escaped characters, message fields and the omitted turn notice in a JSON prompt", () => {
    const history = turns(30).map(turn => ({ ...turn, text: '\\"\n'.repeat(15) }));
    const fitted = fitHistory(history, 4096, 2600, "json");
    expect(fitted[0]?.text).toContain("older message");
    expect(fitted.at(-1)).toBe(history.at(-1));
    expect(tokensOf(JSON.stringify(fitted))).toBeLessThanOrEqual(3072 - 2600);
    expect(fitHistory(history, 4096, 3060, "json")).toEqual([]);
  });
  it("leaves everything as it is when the window is not known, or large", () => {
    const history = [synopsis, ...turns(5)];
    expect(fitHistory(history, undefined, 1e9)).toEqual(history);
    expect(fitHistory(history, 200_000, 3000)).toEqual(history);
    expect(fitHistory([], 4096, 0)).toEqual([]);
  });
});
