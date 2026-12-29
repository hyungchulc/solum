import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = import.meta.dirname;
const exported = (path: string) => readFileSync(join(src, path), "utf8").split("\n")
  .flatMap((line) => [...line.matchAll(/^export .+ from "([^"]+)";$/g)].map((match) => match[1]!));

/** The root index keeps one line per domain, so a change in one domain does not share a list with another (#473). */
describe("what @solum/core offers", () => {
  it("names the files of the root here, and every domain by its own barrel", () => {
    const root = exported("index.ts");
    const barrels = root.filter((path) => path.slice(2).includes("/"));
    // A file inside a folder is named here only through the index of that folder, never directly.
    expect(barrels.filter((path) => !/^\.\/[^/]+\/index\.js$/.test(path))).toEqual([]);
    expect(new Set(barrels).size, "one line per domain").toBe(barrels.length);
    for (const path of root.filter((path) => !path.slice(2).includes("/"))) {
      expect(existsSync(join(src, path.slice(2).replace(/\.js$/, ".ts"))), path).toBe(true);
    }
  });

  it("lets each barrel carry only the files of its own folder, and all of them exist", () => {
    for (const barrel of exported("index.ts").filter((path) => path.slice(2).includes("/"))) {
      const folder = barrel.slice(2, -"/index.js".length);
      expect(existsSync(join(src, folder, "index.ts")), barrel).toBe(true);
      const inside = exported(`${folder}/index.ts`);
      expect(inside.length, barrel).toBeGreaterThan(0);
      for (const path of inside) {
        expect(path, `${folder}/index.ts`).toMatch(/^\.\/[^/]+\.js$/);
        expect(existsSync(join(src, folder, path.slice(2).replace(/\.js$/, ".ts"))), `${folder}/${path}`).toBe(true);
      }
    }
  });
});
