import { describe, expect, it } from "vitest";
import { DEFAULT_SOLUM_SETTINGS } from "../settings/settings.js";
import { parseModelName, sameModel, usesOfModel } from "./modelName.js";

describe("names of models in Ollama", () => {
  it.each([
    ["gemma3", "gemma3:latest", "registry.ollama.ai"],
    [" gemma3:4b ", "gemma3:4b", "registry.ollama.ai"],
    ["library/gemma3:4b", "gemma3:4b", "registry.ollama.ai"],
    ["registry.ollama.ai/library/gemma3", "gemma3:latest", "registry.ollama.ai"],
    ["someone/tiny.model:q4_K_M", "someone/tiny.model:q4_K_M", "registry.ollama.ai"],
    ["HF.co/some-one/Tiny-GGUF:Q4_K_M", "hf.co/some-one/Tiny-GGUF:Q4_K_M", "hf.co"],
    ["models.example.com:5000/a/b", "models.example.com:5000/a/b:latest", "models.example.com:5000"],
    ["registry.ollama.ai.example.com/library/gemma3", "registry.ollama.ai.example.com/library/gemma3:latest", "registry.ollama.ai.example.com"],
  ])("reads %s", (text, name, host) => {
    expect(parseModelName(text)).toMatchObject({ name, host, otherHost: host !== "registry.ollama.ai" });
  });

  it.each([
    ["https://ollama.com/library/gemma3", "address"], ["http://127.0.0.1/a/b", "address"],
    ["hf.co/tiny", "host"], ["127.0.0.1:5000/a/b", "host"], ["10.0.0.4/a/b", "host"], ["localhost/a/b", "host"], ["nas/a/b", "host"],
    ["[::1]/a/b", "host"], ["user@hf.co/a/b", "host"], ["hf.co:99999/a/b", "host"], ["ｈf.co/a/b", "host"],
    ["", "name"], ["  ", "name"], ["ollama run gemma3", "name"], ["gemma3:", "name"], ["a:b:c", "name"], ["../gemma3", "host"], ["a//b", "name"], ["-gemma3", "name"],
    ["a/b/c/d", "name"], ["gemma3@sha256:abc", "name"], ["젬마", "name"], ["gemma3\nx", "name"], ["a".repeat(81), "name"], ["gemma3:4b?insecure=1", "name"],
  ])("refuses %s", (text, problem) => { expect(parseModelName(text)).toBe(problem); });

  it("knows an entry for the cloud by its tag, and the same model under both of its names", () => {
    expect([parseModelName("big:120b-cloud"), parseModelName("big:cloud"), parseModelName("cloud:4b"), parseModelName("a:cloudy")].map((name) => typeof name === "object" && name.cloud)).toEqual([true, true, false, false]);
    expect([sameModel("Gemma3", "gemma3:latest"), sameModel("gemma3", "gemma3:4b"), sameModel("library/a", "a")]).toEqual([true, false, true]);
  });

  it("tells what the settings use a model for, and does not count the general entry of the order", () => {
    const { models, memory } = DEFAULT_SOLUM_SETTINGS;
    expect(usesOfModel({ models, memory }, "a:latest")).toEqual([]);
    expect(usesOfModel({
      models: { ...models, defaultProvider: "ollama/a:latest", providerPriority: ["ollama", "ollama/a"], taskOverrides: { ...models.taskOverrides, local_private: "ollama/a:latest", coding: "ollama/b:latest" } },
      memory: { ...memory, embeddingModel: "a" },
    }, "a:latest")).toEqual(["default", "choice", "local_private", "embedding"]);
  });
});
