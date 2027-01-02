import { describe, expect, it } from "vitest";
import type { ModelProviderInfo } from "../types.js";
import { connectedPrograms, programOrder } from "./programOrder.js";

const row = (id: string, extra: Partial<ModelProviderInfo> = {}): ModelProviderInfo => ({ id, name: id, kind: "cli", command: id.split("/")[0]!, available: true, note: "", ...extra });

describe("who is connected", () => {
  it("is every program that can be started, whatever Solum knows of its sign-in, but not one that is known to be signed out", () => {
    expect(connectedPrograms([
      row("solum-local", { kind: "builtin" }), row("claude"), row("codex", { signedIn: false }), row("agy", { signedIn: true }),
      row("grok", { available: false }), row("cursor-agent", { signedIn: undefined }), row("opencode/big-pickle"), row("opencode/hy4-flash-free"),
    ])).toEqual(["claude", "agy", "cursor-agent", "opencode"]);
  });

  it("counts models on this computer once, and neither a model with a key nor Apple's as a program", () => {
    expect(connectedPrograms([
      row("ollama/gemma3:4b", { kind: "local", command: "ollama" }), row("ollama/qwen3:8b", { kind: "local", command: "ollama" }),
      row("openai-api@1/gpt-6.2", { kind: "api", command: undefined }), row("apple-intelligence", { kind: "local", command: undefined }),
    ])).toEqual(["ollama"]);
  });
});

describe("whom Solum may choose", () => {
  const order = (providerPriority: string[], connected?: string[], providersOff: string[] = []) => programOrder({ providerPriority, providersOff }, connected);

  it("is every connected program, those that the user has put in order first", () => {
    expect(order(["claude"], ["codex", "claude", "agy", "grok", "cursor-agent", "opencode"])).toEqual(["claude", "codex", "agy", "grok", "cursor-agent", "opencode"]);
    expect(order(["codex", "claude", "ollama"], ["claude", "agy"])).toEqual(["claude", "agy"]);
  });

  it("is never one that the user has switched off, under none of its names", () => {
    expect(order(["claude@1a2b3c4d", "claude", "codex"], ["codex", "claude", "agy"], ["claude", "agy"])).toEqual(["codex"]);
    expect(order([], ["claude"], ["claude"])).toEqual([]);
  });

  it("names a program once, and its other accounts, its models and what costs extra only where the user has", () => {
    expect(order(["claude@1a2b3c4d", "codex"], ["codex", "claude"])).toEqual(["claude@1a2b3c4d", "codex"]);
    expect(order(["opencode/big-pickle", "openai-api@1/gpt-6.2"], ["codex", "opencode"])).toEqual(["opencode/big-pickle", "openai-api@1/gpt-6.2", "codex"]);
  });

  it("has the models on this computer last, and never Solum Local, which answers nothing", () => {
    expect(order(["ollama", "solum-local", "apple-intelligence", "codex"], ["codex", "claude", "ollama"])).toEqual(["codex", "claude", "ollama", "apple-intelligence"]);
  });
});
