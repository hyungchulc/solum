import { describe, expect, it, vi } from "vitest";
import type { MemoryHub, MemoryPageListing } from "@solum/core";
import { listPages } from "./memoryPages.js";

function connection(pages?: MemoryPageListing["pages"]) {
  const active = {
    kind: "memory-forest",
    status: async () => ({ readOnly: true }),
    outlines: pages && (async () => pages),
    read: vi.fn(),
    paths: vi.fn(),
  };
  return { active, requireReachable: vi.fn(), instance: () => "test" } as unknown as MemoryHub;
}

const leaf = (i: number) => ({ path: "04-stm/forest/" + i + ".md", layer: "stm" as const, title: "Leaf " + i });
const link = (i: number) => ({ kind: "wiki" as const, target: leaf(i).path, line: 1, excerpt: "private excerpt" });

describe("memory graph metadata", () => {
  it("can carry a full large board without reading bodies or transmitting link excerpts", async () => {
    const pages = Array.from({ length: 11_472 }, (_, i) => leaf(i));
    const board = { path: "03-mtm/forest.md", layer: "mtm" as const, title: "Board", links: pages.map((_, i) => link(i)) };
    const hub = connection([...pages, board]);
    const result = await listPages(hub, "test");
    expect(result.graph?.truncated).toBe(false);
    expect(result.graph?.edges).toHaveLength(pages.length);
    const [from, to] = result.graph!.edges.at(-1)!;
    expect(result.pages[from]!.path).toBe(board.path);
    expect(result.pages[to]!.path).toBe(pages.at(-1)!.path);
    expect(JSON.stringify(result)).not.toContain("private excerpt");
    expect(hub.active.read).not.toHaveBeenCalled();
    expect(hub.active.paths).not.toHaveBeenCalled();
  });

  it("bounds successful links as well as unresolved lookups", async () => {
    const pages = Array.from({ length: 260 }, (_, i) => leaf(i));
    const links = pages.map((_, i) => link(i));
    const { graph } = await listPages(connection(pages.map(page => ({ ...page, links }))), "test");
    expect(graph?.truncated).toBe(true);
    expect(graph?.edges).toHaveLength(65_536);
  });

  it("does not promote an unscoped adapter path list to reader-visible pages", async () => {
    const hub = connection();
    const result = await listPages(hub, "test", true);
    expect(result.listed).toBe(false);
    expect(result.graph).toBeUndefined();
    expect(hub.active.paths).not.toHaveBeenCalled();
    expect(hub.active.read).not.toHaveBeenCalled();
  });
});
