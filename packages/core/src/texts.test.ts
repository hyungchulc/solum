import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SOLUM_TEXTS } from "./texts.js";

const sources = ["packages/core/src", "packages/daemon/src"].flatMap((folder) => {
  const dir = join(import.meta.dirname, "../../..", folder);
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts") && name !== "texts.ts")
    .map((name) => readFileSync(join(dir, name), "utf8"));
}).join("\n").replace(/\\(["'`])/g, "$1");

it.each(SOLUM_TEXTS)("the code still says: %s", (text) => {
  // {name} stands for anything that the code puts in with ${…}.
  const pattern = text.split(/\{\w+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\$\\{[^}]+\\}");
  expect(new RegExp(`["'\`]${pattern}["'\`]`).test(sources)).toBe(true);
});
