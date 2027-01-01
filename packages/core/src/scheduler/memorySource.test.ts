import { describe, expect, it } from "vitest";
import { nightlyMemoryOf } from "./memorySource.js";

const workspace = "/Users/me/Solum";
const status = (more: object = {}) => ({ kind: "memory-forest" as const, rootDir: `${workspace}/memory-forest`, ...more });

describe("the memory the nightly run works on", () => {
  it("is Solum's own in the workspace for the built-in memories and plugins", () => {
    expect(nightlyMemoryOf(status(), workspace)).toEqual({ works: "own" });
    expect(nightlyMemoryOf({ kind: "llm-wiki", rootDir: `${workspace}/llm-wiki` }, workspace)).toEqual({ works: "own" });
    expect(nightlyMemoryOf({ kind: "custom:mem0", rootDir: `${workspace}/memory-plugins/mem0` }, workspace)).toEqual({ works: "own" });
    // A slash at the end or another system's slashes change nothing.
    expect(nightlyMemoryOf({ kind: "memory-forest", rootDir: "C:\\Users\\me\\Solum\\memory-forest" }, "C:\\Users\\me\\Solum")).toEqual({ works: "own" });
    expect(nightlyMemoryOf(undefined, workspace)).toEqual({ works: "own" });
  });

  it("is connected when Solum may change a folder outside the workspace", () => {
    expect(nightlyMemoryOf({ kind: "memory-forest", rootDir: "/Users/me/Vault/forest" }, workspace)).toEqual({ works: "connected" });
    expect(nightlyMemoryOf({ kind: "llm-wiki", rootDir: "/Users/me/wiki/" }, workspace)).toEqual({ works: "connected" });
  });

  it("is read-only when Solum only reads the memory, and away when its folder cannot be reached", () => {
    expect(nightlyMemoryOf(status({ rootDir: "/Users/me/studio-forest", readOnly: true }), workspace)).toEqual({ works: "read-only" });
    expect(nightlyMemoryOf(status({ unavailableDir: "/Users/me/Away" }), workspace)).toEqual({ works: "away" });
    expect(nightlyMemoryOf(status({ readOnly: true, unavailableDir: "/Users/me/Away" }), workspace)).toEqual({ works: "away" });
  });
});
