import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ERROR_TEXTS, GROK_COMPATIBILITY_NOTES, NOTE_TEXTS, inEnglish, OLD_PICK_TEXTS, reasonOf, SOLUM_TEXTS, textOf, told } from "./texts.js";

const sources = ["packages/core/src", "packages/daemon/src"].flatMap((folder) => {
  const dir = join(import.meta.dirname, "../../..", folder);
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && name !== "texts.ts")
    .map((name) => readFileSync(join(dir, name), "utf8"));
}).join("\n").replace(/\\(["'`])/g, "$1");
const errors: readonly string[] = ERROR_TEXTS, old: readonly string[] = OLD_PICK_TEXTS;

describe("the texts of Solum", () => {
  it.each(SOLUM_TEXTS)("are still in use, or only in what is stored: %s", (text) => {
    // An error is made by its key. In the others, {name} stands for anything that the code puts in with ${…}.
    const hole = errors.includes(text) ? "\\{\\w+\\}" : "\\$\\{[^}]+\\}";
    const pattern = text.split(/\{\w+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(hole);
    expect(new RegExp(`["'\`]${pattern}["'\`]`).test(sources)).toBe(!old.includes(text));
  });

  it("has one inventory entry for a shared note/error key without losing either usage",()=>{
    expect(SOLUM_TEXTS.length).toBe(new Set(SOLUM_TEXTS).size);
    for(const key of Object.values(GROK_COMPATIBILITY_NOTES)){
      expect(NOTE_TEXTS).toContain(key);
      expect(ERROR_TEXTS).toContain(key);
      expect(SOLUM_TEXTS.filter(item=>item===key)).toHaveLength(1);
      expect(textOf(told(Error,key))?.key).toBe(key);
    }
  });

  it("come with an error, also inside another one, and never with one in someone else's words", () => {
    const inner = told(TypeError, "It stopped with exit code {code}.", { code: "3" });
    expect(inner).toBeInstanceOf(TypeError);
    const outer = told(Error, "{name}: {reason}", { name: "Codex CLI", reason: reasonOf(inner) });
    expect(outer.message).toBe("Codex CLI: It stopped with exit code 3.");
    expect(textOf(outer)?.params?.reason).toEqual({ key: "It stopped with exit code {code}.", params: { code: "3" } });
    const foreign = new Error("It returned no answer.");
    expect(textOf(foreign)).toBeUndefined();
    expect(told(Error, "{name}: {reason}", { name: "X", reason: reasonOf(foreign) }).message).toBe("X: It returned no answer.");
    expect(inEnglish({ key: "{name} was stopped.", params: { name: "{name} $& {reason}" } })).toBe("{name} $& {reason} was stopped.");
  });
});
