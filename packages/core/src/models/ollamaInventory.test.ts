import { describe, expect, it } from "vitest";
import { enrichOllamaModel, parseOllamaTags } from "./ollamaInventory.js";

describe("read-only Ollama tags metadata", () => {
  it("preserves reported tag names, sizes, digest and details without confusing cloud and on-device", () => {
    const list = parseOllamaTags({ models: [
      { name: "chat:latest", model: "chat:latest", size: 9_000_000_000, digest: "synthetic-digest", details: { parameter_size: "8B", quantization_level: "Q4_K_M" } },
      { name: "chat:alias", size: 9_000_000_000, digest: "synthetic-digest" },
      { model: "embedding:latest", size: 300_000_000 },
      { name: "big:cloud", remote_host: "https://ollama.com", size: 42 },
    ] }, "this-computer")!;
    expect(list.models.map(({ name, location, sizeBytes }) => ({ name, location, sizeBytes }))).toEqual([
      { name: "chat:latest", location: "this-computer", sizeBytes: 9_000_000_000 },
      { name: "chat:alias", location: "this-computer", sizeBytes: 9_000_000_000 },
      { name: "embedding:latest", location: "this-computer", sizeBytes: 300_000_000 },
      { name: "big:cloud", location: "ollama-cloud", sizeBytes: 42 },
    ]);
    expect(list.models[0]).toMatchObject({ digest: "synthetic-digest", parameterSize: "8B", quantization: "Q4_K_M", contextLength: null, capabilities: null });
    // A logical sum of tag sizes, not a measure of shared physical storage.
    expect(list.localListedSizeBytes).toBe(18_300_000_000);
    expect(list.models[3]).not.toHaveProperty("remote_host");
  });

  it("does not call models on another server local just because that server stores them", () => {
    const list = parseOllamaTags({ models: [
      { name: "remote:latest", size: 20 },
      { name: "cloud:latest", size: 0, remote_host: "https://ollama.com" },
    ] }, "other-computer")!;
    expect(list.models.map((m) => m.location)).toEqual(["other-computer", "ollama-cloud"]);
    expect(list.localListedSizeBytes).toBeNull();
  });

  it("only identifies the official Ollama Cloud HTTPS origin and never assumes remote-model-only is local", () => {
    for (const remote_host of ["https://ollama.com", "https://ollama.com:443/", "HTTPS://OLLAMA.COM"]) {
      const list = parseOllamaTags({ models: [{ name: "m", remote_host, remote_model: "big:cloud", size: 10 }] }, "this-computer")!;
      expect(list.models[0]!.location).toBe("ollama-cloud");
      expect(list.localListedSizeBytes).toBe(0);
    }
    for (const fields of [
      { remote_model: "big:cloud" },
      { remote_host: "", remote_model: "big:cloud" },
      { remote_host: "https://other.example" },
      { remote_host: "not-a-host" },
      { remote_host: "http://ollama.com" },
      { remote_host: "https://ollama.com:444" },
      { remote_host: "https://ollama.com.example" },
      { remote_host: "https://other.example@ollama.com" },
      { remote_host: "https://ollama.com/upstream" },
      { remote_host: "https://ollama.com?q=x" },
      { remote_host: "https://ollama.com#label" },
      { remote_host: "https://ollama.com", remote_model: null },
      { remote_host: "https://ollama.com", remote_model: "not a model" },
      { remote_model: 42 },
    ]) {
      const list = parseOllamaTags({ models: [{ name: "local", size: 20 }, { name: "m", size: 10, ...fields }] }, "this-computer")!;
      expect(list.models[1]!.location, JSON.stringify(fields)).toBe("unknown");
      expect(list.localListedSizeBytes).toBeNull();
    }
    expect(parseOllamaTags({ models: [{ name: "m", size: 10, remote_host: "", remote_model: "" }] }, "this-computer")!.localListedSizeBytes).toBe(10);
  });

  it("distinguishes an empty inventory from invalid or ambiguous responses", () => {
    expect(parseOllamaTags({ models: [] }, "this-computer")).toEqual({ models: [], localListedSizeBytes: 0 });
    for (const value of [null, {}, { error: "stopped" }, { models: null }, { models: [null] }, { models: [{}] }, { models: [{ name: " " }] }, { models: [{ name: "m" }, { name: "m" }] }, { models: [], error: "stopped" }, { models: [{ name: "m", model: "n" }] }, { models: [{ name: null, model: "m" }] }, { models: [{ name: "m", model: 12 }] }, { models: [{ name: "m n" }] }]) {
      expect(parseOllamaTags(value, "this-computer")).toBeNull();
    }
  });

  it("keeps unknown sizes and placement unknown instead of quietly reporting zero", () => {
    for (const size of [undefined, null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "123"]) {
      const list = parseOllamaTags({ models: [{ name: "m", size }] }, "this-computer")!;
      expect(list.models[0]!.sizeBytes).toBeNull();
      expect(list.localListedSizeBytes).toBeNull();
    }
    for (const remote_host of [null, 0, true, {}, " "]) {
      const list = parseOllamaTags({ models: [{ name: "m", remote_host, size: 10 }] }, "this-computer")!;
      expect(list.models[0]!.location).toBe("unknown");
      expect(list.localListedSizeBytes).toBeNull();
    }
    expect(parseOllamaTags({ models: [{ name: "m", remote_host: "", size: 0 }] }, "this-computer")!.localListedSizeBytes).toBe(0);
    expect(parseOllamaTags({ models: [{ name: "m", size: Number.MAX_SAFE_INTEGER }, { name: "n", size: 1 }] }, "this-computer")!.localListedSizeBytes).toBeNull();
  });
});

describe("read-only Ollama show metadata", () => {
  const model = parseOllamaTags({ models: [{ name: "chat", size: 999, digest: "mock", details: { parameter_size: "8B", quantization_level: "Q4" } }] }, "this-computer")!.models[0]!;

  it("uses the architecture's advertised context, not another component or configured num_ctx", () => {
    const enriched = enrichOllamaModel(model, {
      name: "not-the-identity", size: 1, remote_host: "remote", digest: "not-the-digest",
      parameters: "num_ctx 512",
      details: { parameter_size: "8.1B", quantization_level: "Q4_K_M" },
      model_info: { "general.architecture": "fixture", "fixture.context_length": 8192, "fixture.vision.context_length": 256 },
      capabilities: ["completion", "tools", "vision", "new-capability", "tools"],
      license: "not copied", template: "not copied",
    });
    expect(enriched).toEqual({
      ...model, parameterSize: "8.1B", quantization: "Q4_K_M", contextLength: 8192,
      capabilities: ["completion", "tools", "vision", "new-capability"],
    });
    expect(model.contextLength).toBeNull();
    expect(model.capabilities).toBeNull();
  });

  it("keeps absent or malformed metadata unknown and retains valid tag details", () => {
    for (const value of [undefined, null, { error: "not found" }, { error: "not found", capabilities: ["tools"], details: { parameter_size: "2B" }, model_info: { "general.architecture": "x", "x.context_length": 8192 } }, { details: { parameter_size: null, quantization_level: 5 }, model_info: { "general.architecture": "x", "x.context_length": -1 }, capabilities: ["", "vision"] }]) {
      expect(enrichOllamaModel(model, value)).toEqual(model);
    }
    expect(enrichOllamaModel(model, { capabilities: [] }).capabilities).toEqual([]);
    expect(enrichOllamaModel(model, { model_info: { "other.context_length": 2000 }, parameters: "num_ctx 1000" }).contextLength).toBeNull();
    expect(enrichOllamaModel(model, { model_info: { "general.architecture": "x", "x.context_length": "8192" } }).contextLength).toBeNull();
  });
});
