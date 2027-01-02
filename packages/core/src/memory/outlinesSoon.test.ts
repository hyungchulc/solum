import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryForestAdapter } from "./memoryForest.js";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "solum-outlines-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** A memory on a disk that gives out a page only when the test lets it. */
class SlowMemory extends MemoryForestAdapter {
  readonly reads: string[] = [];
  private open = false;
  private readonly held: (() => void)[] = [];
  let(many = Infinity) { this.open = many === Infinity; for (const go of this.held.splice(0, many)) go(); }
  protected override async loadListed(path: string, missed: Set<string>, checked?: never) {
    this.reads.push(path);
    if (!this.open) await new Promise<void>((resolve) => this.held.push(resolve));
    if (path.endsWith("cloud.md")) { missed.add(path); return null; }
    return super.loadListed(path, missed, checked);
  }
}
const PAGES = 40;
const write = (name: string, title: string) => { mkdirSync(join(dir, "03-mtm"), { recursive: true }); writeFileSync(join(dir, "03-mtm", `${name}.md`), `# ${title}\n`); };
async function memory() {
  for (let i = 0; i < PAGES; i++) write(`page-${String(i).padStart(2, "0")}`, `Title ${i}`);
  const slow = new SlowMemory(dir);
  await slow.init();
  return slow;
}
const titles = ({ pages }: { pages: { path: string; title: string }[] }) => Object.fromEntries(pages.map(({ path, title }) => [path, title]));

it("lists every page at once by the name of its file, and more titles each time, from one reading", async () => {
  const slow = await memory(), first = await slow.outlinesSoon(1);
  expect(first.reading).toBe(first.pages.length);
  expect(titles(first)).toMatchObject({ "03-mtm/page-00.md": "page-00", "03-mtm/page-39.md": "page-39" });
  await vi.waitFor(() => expect(slow.reads.length).toBeGreaterThanOrEqual(10));
  slow.let(10);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const second = await slow.outlinesSoon(1);
  expect(second.pages).toHaveLength(first.pages.length);
  expect(second.reading).toBe(first.reading! - 10);
  expect(Object.values(titles(second)).filter((title) => title.startsWith("Title"))).toHaveLength(10);
  slow.let();
  const last = await slow.outlinesSoon();
  expect(last.reading ?? 0).toBe(0);
  expect(last.pages).toEqual(await slow.outlines());
  // Three questions, and each page was read once.
  expect(slow.reads).toHaveLength(new Set(slow.reads).size);
});

it("has what was changed, added and deleted while it was reading, once it says that it is through", async () => {
  const slow = await memory();
  await slow.outlinesSoon(1);
  await vi.waitFor(() => expect(slow.reads.length).toBeGreaterThanOrEqual(16));
  slow.let(16);
  await new Promise((resolve) => setTimeout(resolve, 30));
  write("page-00", "A much longer title than before");
  write("page-99", "New");
  rmSync(join(dir, "03-mtm/page-01.md"));
  slow.let();
  let list = await slow.outlinesSoon();
  while (list.reading) list = await slow.outlinesSoon();
  expect(titles(list)).toMatchObject({ "03-mtm/page-00.md": "A much longer title than before", "03-mtm/page-99.md": "New" });
  expect(titles(list)).not.toHaveProperty(["03-mtm/page-01.md"]);
});

it("knows when each page was changed before it has read any, and what each says first afterwards", async () => {
  const slow = await memory(), at = new Date("2026-11-02T08:00:00.000Z");
  writeFileSync(join(dir, "03-mtm/page-07.md"), "# Travel\n\nBooks a **window seat**. Two bags at most.\n");
  utimesSync(join(dir, "03-mtm/page-07.md"), at, at);
  const page = async () => (await slow.outlinesSoon(50)).pages.find(({ path }) => path === "03-mtm/page-07.md");
  await vi.waitFor(async () => expect(await page()).toEqual({ path: "03-mtm/page-07.md", title: "page-07", layer: "mtm", updatedAt: at.toISOString() }));
  slow.let();
  await vi.waitFor(async () => expect(await page()).toMatchObject({ title: "Travel", first: "Books a window seat.", updatedAt: at.toISOString() }));
});

it("tells the pages that came with the memory, as long as nobody has written there", async () => {
  const slow = new SlowMemory(dir);
  slow.let();
  await slow.init();
  const starters = async () => (await slow.outlines()).filter(({ starter }) => starter).map(({ path }) => path), [index, day] = await starters();
  expect([index, day]).toEqual(["01-xltm/index.md", expect.stringMatching(/^05-daily\/.+\.md$/)]);
  writeFileSync(join(dir, index!), "# Memory Forest\n\nAnswer in Korean.\n");
  expect(await starters()).toEqual([day]);
});

it("does not say forever that it reads when a page cannot be read", async () => {
  const slow = await memory();
  write("cloud", "Not on this disk");
  slow.let();
  const list = await slow.outlinesSoon(5_000);
  expect(list).not.toHaveProperty("reading");
  expect(titles(list)).not.toHaveProperty(["03-mtm/cloud.md"]);
  expect(slow.unreadable()).toEqual(["03-mtm/cloud.md"]);
  // Too little time for a look at each page, but nothing new to read, so it waits for that look.
  expect(await slow.outlinesSoon(0)).not.toHaveProperty("reading");
});

it("passes on why a memory cannot be listed at all", async () => {
  const slow = await memory();
  rmSync(dir, { recursive: true, force: true });
  await expect(slow.outlinesSoon()).rejects.toMatchObject({ code: "ENOENT" });
  mkdirSync(dir);
  expect(await slow.outlinesSoon()).toEqual({ pages: [] });
});
