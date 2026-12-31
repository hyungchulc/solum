import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freeForModels, ollamaHere, pullOllamaModel, readLocalModels, removeOllamaModel, type PullProgress, type RemovalYes } from "./localModels.js";
import { runnable } from "../../../../scripts/testing/stand-in.mjs";

type Answer = (req: http.IncomingMessage, res: http.ServerResponse, body: any) => unknown;
let home: string, server: http.Server, seen: string[], answers: Record<string, Answer>;

/** Not a real Ollama: it says what each test wants. */
beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "solum-local-models-")));
  seen = [];
  answers = {};
  server = http.createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : undefined;
    seen.push(`${req.method} ${req.url}${body ? ` ${body.model}` : ""}`);
    const answer = answers[req.url!];
    if (!answer) return res.writeHead(404).end("404 page not found");
    const value = await answer(req, res, body);
    if (value !== undefined) res.end(JSON.stringify(value));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  vi.stubEnv("OLLAMA_HOST", `127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv("OLLAMA_MODELS", "");
  vi.stubEnv("PATH", home);
});
afterEach(() => {
  vi.unstubAllEnvs();
  server.closeAllConnections();
  server.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 10 });
});

/** An address where nothing listens. */
async function nobody() {
  const once = http.createServer();
  await new Promise<void>((resolve) => once.listen(0, "127.0.0.1", resolve));
  const { port } = once.address() as AddressInfo;
  await new Promise((resolve) => once.close(resolve));
  return `127.0.0.1:${port}`;
}

const chat = { name: "chat:4b", model: "chat:4b", size: 3_000_000_000, digest: "aa", modified_at: "2026-11-02T10:00:00.123456789+09:00", details: { family: "gemma3", parameter_size: "4.3B", quantization_level: "Q4_K_M" } };
const far = { name: "big:cloud", size: 380, digest: "bb", remote_host: "https://ollama.com:443", remote_model: "big" };
const read = () => readLocalModels({ home });

describe("what is in Ollama", () => {
  it("lists size, family, context, date and what is loaded", async () => {
    Object.assign(answers, {
      "/api/tags": () => ({ models: [chat, far] }), "/api/version": () => ({ version: "0.12.3" }),
      "/api/ps": () => ({ models: [{ name: "chat:4b", size: 4_000_000_000, size_vram: 3_000_000_000 }] }),
      "/api/show": (_req, _res, { model }) => model === "chat:4b" ? { capabilities: ["completion", "vision"], model_info: { "general.architecture": "gemma3", "gemma3.context_length": 131072 } } : { error: "no" },
    } satisfies Record<string, Answer>);
    mkdirSync(join(home, ".ollama/models"), { recursive: true });
    const found = await read();
    expect(found).toMatchObject({ state: "ready", version: "0.12.3", elsewhere: false, commandFound: false, loadedKnown: true, listedBytes: 3_000_000_000, freeBytes: expect.any(Number) });
    expect(found.models[0]).toEqual({
      name: "chat:4b", location: "this-computer", sizeBytes: 3_000_000_000, digest: "aa", family: "gemma3", parameterSize: "4.3B", quantization: "Q4_K_M",
      modifiedAt: "2026-11-02T01:00:00.123Z", contextLength: 131072, capabilities: ["completion", "vision"], loaded: { memoryBytes: 4_000_000_000, gpuBytes: 3_000_000_000 },
    });
    expect(found.models[1]).toMatchObject({ location: "ollama-cloud", capabilities: null, loaded: null, modifiedAt: null });
  });

  it("tells missing, stopped, another program and an old version apart", async () => {
    answers["/api/tags"] = () => ({ models: [chat] });
    expect(await read()).toMatchObject({ state: "ready", version: null, loadedKnown: false, freeBytes: null });
    answers["/api/tags"] = (_req, res) => void res.writeHead(200, { "Content-Type": "text/html" }).end("<html>Router</html>");
    expect((await read()).state).toBe("unclear");
    answers["/api/tags"] = (_req, res) => void res.writeHead(302, { Location: "/api/version" }).end();
    answers["/api/version"] = () => ({ models: [] });
    expect((await read()).state).toBe("unclear");
    vi.stubEnv("OLLAMA_HOST", await nobody());
    expect(await read()).toMatchObject({ state: "missing", models: [], listedBytes: null });
    runnable(join(home, "ollama"), `#!${process.execPath}\nprocess.exit(1);`);
    expect((await read()).state).toBe("stopped");
  });

  it("does not read an answer without end, and believes no number that cannot be", async () => {
    answers["/api/tags"] = (_req, res) => { const more = () => { while (!res.destroyed && res.write("x".repeat(65536))); }; res.on("drain", more); more(); };
    expect((await read()).state).toBe("unclear");
    answers["/api/tags"] = () => ({ models: [chat, { ...chat, name: "odd", model: "odd", size: -5, details: { family: "f\n".repeat(300) } }] });
    answers["/api/ps"] = () => ({ models: [{ name: "odd", size: 10, size_vram: 1e30 }, null] });
    // One that nobody can name could be any of them.
    expect((await read()).loadedKnown).toBe(false);
    answers["/api/ps"] = () => ({ models: [{ name: "odd", size: 10, size_vram: 1e30 }] });
    const { models, listedBytes } = await read();
    expect(listedBytes).toBeNull();
    expect(models[1]).toMatchObject({ sizeBytes: null, loaded: { memoryBytes: 10, gpuBytes: null } });
    expect(models[1]!.family).toHaveLength(100);
  });

  it("knows the free space only where the folder is", async () => {
    const system = join(home, "system"), env = {};
    expect(await freeForModels({ home, env, system })).toBeNull();
    mkdirSync(join(system, ".ollama/models"), { recursive: true });
    expect(await freeForModels({ home, env, system })).toBeGreaterThan(0);
    expect(await freeForModels({ home, env: { OLLAMA_MODELS: join(home, "gone") }, system })).toBeNull();
    vi.stubEnv("OLLAMA_HOST", "192.0.2.4");
    expect(await freeForModels({ home, env, system })).toBeNull();
  });
});

describe("getting a model", () => {
  const lines = (...rows: unknown[]): Answer => (_req, res) => void res.end(rows.map((row) => (typeof row === "string" ? row : JSON.stringify(row)) + "\n").join(""));
  const pull = (options?: { stalledMs?: number }, signal = new AbortController().signal, onProgress = (_: PullProgress) => {}) =>
    pullOllamaModel({ model: "chat:4b", host: "registry.ollama.ai", address: ollamaHere() }, onProgress, signal, options);
  const layer = (digest: string, total: unknown, completed?: unknown) => ({ status: `pulling ${digest}`, digest, total, completed });

  it("adds up the parts and goes through the steps, also when lines are cut anywhere", async () => {
    answers["/api/pull"] = async (_req, res) => {
      const text = Buffer.from([{ status: "pulling manifest" }, layer("한", 1000), layer("한", 1000, 400), layer("한", 1000, 1000), layer("b", 10, 10), { status: "verifying sha256 digest" }, { status: "writing manifest" }, { status: "success" }].map((row) => JSON.stringify(row)).join("\r\n"));
      for (let at = 0; at < text.length; at += 7) { res.write(text.subarray(at, at + 7)); await new Promise(setImmediate); }
      res.end();
    };
    const steps: PullProgress[] = [];
    await pull({}, undefined, (progress) => steps.push(progress));
    expect(steps.map(({ step, totalBytes, doneBytes }) => [step, doneBytes, totalBytes])).toEqual([
      ["looking", null, null], ["downloading", 0, 1000], ["downloading", 400, 1000], ["downloading", 1000, 1000], ["downloading", 1010, 1010], ["checking", 1010, 1010], ["checking", 1010, 1010],
    ]);
  });

  it("counts a size that cannot be true as not known", async () => {
    for (const row of [layer("a", 100, 400), layer("a", 100, -1), layer("a", 100, "50"), layer("a", "100", 1), layer("a", 2 ** 60, 1), layer("a", 0, 0)]) {
      answers["/api/pull"] = lines(row, { status: "success" });
      let last: PullProgress | undefined;
      await pull({}, undefined, (progress) => { last = progress; });
      expect(last!.doneBytes, JSON.stringify(row)).toBeNull();
    }
  });

  it.each([
    ["pull model manifest: file does not exist", "registry.ollama.ai has no model \"chat:4b\""],
    ["pull model manifest: Get \"https://registry.ollama.ai/v2/\": dial tcp: lookup registry.ollama.ai: no such host", "Ollama could not reach registry.ollama.ai."],
    ["pull model manifest: 412: The model you are attempting to pull requires a newer version of Ollama.", "needs a newer version of Ollama"],
    ["write /m/blob: no space left on device", "not enough free space"],
    ["Get \"https://files.example/x?X-Amz-Signature=secret&k=1\": odd", "Ollama: Get \"https://files.example/x?…\": odd"],
  ])("says what went wrong: %s", async (error, said) => {
    answers["/api/pull"] = lines({ status: "pulling manifest" }, { error });
    await expect(pull()).rejects.toThrow(said);
  });

  it("takes no end without success, no HTML, no endless line and no silence for a download", async () => {
    answers["/api/pull"] = lines(layer("a", 100, 100));
    await expect(pull()).rejects.toThrow("ended the download before");
    answers["/api/pull"] = lines("<html>");
    await expect(pull()).rejects.toThrow("is not Ollama");
    answers["/api/pull"] = (_req, res) => void res.write("x".repeat(200_000));
    await expect(pull()).rejects.toThrow("is not Ollama");
    answers["/api/pull"] = (_req, res) => { res.write(JSON.stringify(layer("a", 100, 1)) + "\n"); setTimeout(() => res.destroy(), 20); };
    await expect(pull()).rejects.toThrow("ended the download before");
    answers["/api/pull"] = (_req, res) => { const timer = setInterval(() => res.write(JSON.stringify(layer("a", 100, 1)) + "\n"), 10); res.on("close", () => clearInterval(timer)); };
    await expect(pull({ stalledMs: 150 })).rejects.toThrow("nothing new");
    vi.stubEnv("OLLAMA_HOST", await nobody());
    await expect(pull()).rejects.toThrow("Ollama is not running");
  });

  it("ends the request itself when it is stopped or the caller has had enough, so that Ollama stops too", async () => {
    for (const how of ["signal", "caller"]) {
      let closed!: () => void;
      const gone = new Promise<void>((resolve) => { closed = resolve; });
      answers["/api/pull"] = (_req, res) => { res.on("close", closed); res.write(JSON.stringify(layer("a", 100, 1)) + "\n"); };
      const stop = new AbortController();
      await expect(pull({}, stop.signal, () => { if (how === "caller") throw new RangeError("enough"); stop.abort(new RangeError("enough")); })).rejects.toThrow("enough");
      await gone;
    }
  });
});

describe("removing a model", () => {
  const yes = { model: "chat:4b", digest: "aa", sizeBytes: 3_000_000_000 };
  const remove = (given: Partial<RemovalYes> = yes, check = () => {}) => removeOllamaModel({ ...yes, address: new URL(ollamaHere()).host, ...given }, check, new AbortController().signal);

  it("removes the one that the user has seen, and looks whether it is gone", async () => {
    let models: unknown[] = [chat, far];
    Object.assign(answers, { "/api/tags": () => ({ models }), "/api/ps": () => ({ models: [{ name: "other:latest", digest: "cc" }] }), "/api/delete": (_req, res) => { models = [far]; res.end(); } } satisfies Record<string, Answer>);
    await remove();
    expect(seen).toEqual(["GET /api/tags", "GET /api/ps", "DELETE /api/delete chat:4b", "GET /api/tags"]);
  });

  it("asks for nothing when it is another one by now, runs elsewhere, or may not go", async () => {
    answers["/api/tags"] = () => ({ models: [chat, far] });
    answers["/api/ps"] = () => ({ models: [] });
    await expect(remove({ address: "127.0.0.1:1" })).rejects.toThrow("Stale list");
    await expect(remove({ ...yes, digest: "ab" })).rejects.toThrow("Stale list");
    await expect(remove({ ...yes, sizeBytes: 1 })).rejects.toThrow("Stale list");
    await expect(remove({ ...yes, model: "chat" })).rejects.toThrow("Stale list");
    await expect(remove({ model: far.name, digest: "bb", sizeBytes: 380 })).rejects.toThrow("not on this computer");
    await expect(remove(yes, () => { throw new Error("in use"); })).rejects.toThrow("in use");
    expect(seen.some((line) => line.startsWith("DELETE"))).toBe(false);
  });

  it("removes none that is loaded, under this name or another, and none when Ollama does not say so clearly", async () => {
    answers["/api/tags"] = () => ({ models: [chat, far] });
    for (const row of [{ name: "chat:4b" }, { model: "chat:4b" }, { name: "library/chat:4b" }, { name: "twin:latest", digest: "aa" }]) {
      answers["/api/ps"] = () => ({ models: [row] });
      await expect(remove(), JSON.stringify(row)).rejects.toThrow("is loaded now");
    }
    for (const said of [{}, { models: null }, { models: [null] }, { models: [{ size: 1 }] }, {models:[{name:""}]}]) {
      answers["/api/ps"] = () => said;
      await expect(remove(), JSON.stringify(said)).rejects.toThrow("does not say which models are loaded");
    }
    delete answers["/api/ps"];
    await expect(remove()).rejects.toThrow("does not say which models are loaded");
    answers["/api/ps"] = () => ({ models: [] });
    answers["/api/tags"] = () => ({ models: [{ name: "chat:4b" }] });
    await expect(remove({ digest: null, sizeBytes: null })).rejects.toThrow("Stale list");
    answers["/api/tags"]=()=>({models:[{name:"chat:4b",digest:"aa"}]});
    await expect(remove({digest:"aa",sizeBytes:null})).rejects.toThrow("Stale list");
    vi.stubEnv("OLLAMA_HOST", "192.0.2.4");
    await expect(removeOllamaModel({ ...yes, address: "192.0.2.4:11434" }, () => {}, new AbortController().signal)).rejects.toThrow("another computer");
    expect(seen.some((line) => line.startsWith("DELETE"))).toBe(false);
  });

  it("does not say that it is gone when Ollama still lists it or refuses", async () => {
    answers["/api/tags"] = () => ({ models: [chat] });
    answers["/api/ps"] = () => ({ models: [] });
    answers["/api/delete"] = (_req, res) => void res.end();
    await expect(remove()).rejects.toThrow("did not say whether");
    answers["/api/delete"] = (_req, res) => void res.writeHead(500).end('{"error":"busy"}');
    await expect(remove()).rejects.toThrow("Ollama: busy");
  });
});
