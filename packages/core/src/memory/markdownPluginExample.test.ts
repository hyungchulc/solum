import { cp, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkStore, openStore, readManifest, type MemoryStore } from "./plugin.js";

const example = resolve(import.meta.dirname, "../../../../examples/memory-plugin-markdown");

let dir: string;
let pluginDir: string;
let dataDir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "solum-markdown-plugin-"));
  pluginDir = join(dir, "plugin");
  dataDir = join(dir, "data");
  await cp(example, pluginDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function store(): Promise<{ store: MemoryStore; mainPath: string }> {
  const { mainPath } = await readManifest(pluginDir);
  return { store: await openStore(mainPath, dataDir), mainPath };
}

async function useNotesFolder(folder: string) {
  await writeFile(join(pluginDir, "config.json"), JSON.stringify({ folder }), "utf8");
}

describe("Markdown folder memory plugin example (#71)", () => {
  it("has a valid manifest and passes Solum's plugin contract check with its default workspace folder", async () => {
    const manifest = await readManifest(pluginDir);
    expect(manifest).toMatchObject({ id: "markdown-folder", name: "Markdown folder" });
    const problems = await checkStore(async () => (await store()).store);
    expect(problems).toEqual([]);
    // The default keeps pages inside the workspace data folder, not in the plugin folder.
    const { store: opened } = await store();
    await opened.write("02-ltm/first.md", "# First\n");
    expect(await readFile(join(dataDir, "notes", "02-ltm", "first.md"), "utf8")).toBe("# First\n");
  });

  it("uses the notes folder from config.json and keeps existing Markdown files as pages", async () => {
    const notes = join(dir, "my notes");
    await mkdir(join(notes, "Projects"), { recursive: true });
    await mkdir(join(notes, "02-ltm"), { recursive: true });
    await mkdir(join(notes, ".obsidian"), { recursive: true });
    await writeFile(join(notes, "Projects", "plan.md"), "# Plan\n\nShip it.\n", "utf8");
    await writeFile(join(notes, "02-ltm", "note.md"), "기존 메모\n", "utf8");
    await writeFile(join(notes, ".obsidian", "ignored.md"), "hidden\n", "utf8");
    await writeFile(join(notes, "Projects", "sketch.png"), "not markdown", "utf8");
    await useNotesFolder(notes);

    const { store: opened } = await store();
    expect(await opened.list()).toEqual(["02-ltm/note.md", "Projects/plan.md"]);
    expect(await opened.read("Projects/plan.md")).toBe("# Plan\n\nShip it.\n");
    expect(await opened.read("missing.md")).toBeNull();
    expect(Date.parse((await opened.updatedAt!("02-ltm/note.md"))!)).toBeGreaterThan(0);

    // Writing a new page puts a real Markdown file in the notes folder (creating folders as needed).
    await opened.write("05-daily/2026-12-29.md", "# Today\n");
    expect(await readFile(join(notes, "05-daily", "2026-12-29.md"), "utf8")).toBe("# Today\n");
    expect(await opened.list()).toEqual(["02-ltm/note.md", "05-daily/2026-12-29.md", "Projects/plan.md"]);

    // Replacing and removing work on the same files; removing a missing page does nothing.
    await opened.write("02-ltm/note.md", "바뀐 메모\n");
    expect(await readFile(join(notes, "02-ltm", "note.md"), "utf8")).toBe("바뀐 메모\n");
    await opened.remove("Projects/plan.md");
    await opened.remove("Projects/plan.md");
    expect(await opened.list()).toEqual(["02-ltm/note.md", "05-daily/2026-12-29.md"]);
  });

  it("refuses paths that leave the notes folder, bad extensions and symbolic links", async () => {
    const notes = join(dir, "notes");
    const outside = join(dir, "outside");
    await mkdir(join(notes, "real"), { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, "secret.md"), "secret\n", "utf8");
    await writeFile(join(notes, "real", "ok.md"), "ok\n", "utf8");
    await symlink(outside, join(notes, "link"));
    await symlink(join(outside, "secret.md"), join(notes, "secret-link.md"));
    await useNotesFolder(notes);

    const { store: opened } = await store();
    expect(await opened.list()).toEqual(["real/ok.md"]);
    for (const path of ["../outside/secret.md", "real/../../outside/secret.md", "/etc/hosts.md", "real\\ok.md", "a/../ok.md", "./ok.md", "notes.txt", "", "a//b.md"]) {
      await expect(opened.read(path), path).rejects.toThrow(TypeError);
      await expect(opened.write(path, "x"), path).rejects.toThrow(TypeError);
    }
    await expect(opened.read("link/secret.md")).rejects.toThrow(/symbolic link/);
    await expect(opened.write("link/new.md", "x")).rejects.toThrow(/symbolic link/);
    await expect(opened.read("secret-link.md")).rejects.toThrow(/symbolic link/);
    await expect(opened.remove("link/secret.md")).rejects.toThrow(TypeError);
    // Nothing was written outside the folder.
    expect(await readFile(join(outside, "secret.md"), "utf8")).toBe("secret\n");
    await expect(lstat(join(outside, "new.md"))).rejects.toThrow();
  });

  it("refuses a config.json folder that is not absolute", async () => {
    await writeFile(join(pluginDir, "config.json"), JSON.stringify({ folder: "relative/path" }), "utf8");
    await expect(store()).rejects.toThrow(/absolute path/);
  });
});
