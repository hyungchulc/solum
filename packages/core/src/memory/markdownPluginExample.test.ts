import { chmod, cp, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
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
    for (const path of ["../outside/secret.md", "real/../../outside/secret.md", "/etc/hosts.md", "real\\ok.md", "a/../ok.md", "./ok.md", "notes.txt", "", "a//b.md", ".obsidian/x.md", "real/.hidden.md", ".md"]) {
      await expect(opened.read(path), path).rejects.toThrow(TypeError);
      await expect(opened.write(path, "x"), path).rejects.toThrow(TypeError);
      await expect(opened.remove(path), path).rejects.toThrow(TypeError);
      await expect(opened.updatedAt!(path), path).rejects.toThrow(TypeError);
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

  it("goes to its default folder only when config.json is missing or empty", async () => {
    const config = join(pluginDir, "config.json");
    for (const text of ["", " \n", "{}", '{"folder":""}', '{"folder":null}', undefined]) {
      if (text === undefined) await rm(config);
      else await writeFile(config, text, "utf8");
      expect(await (await store()).store.list(), String(text)).toEqual([]);
    }
    for (const text of ["{", "[]", "null", '"/notes"', '{"folder":5}']) {
      await writeFile(config, text, "utf8");
      await expect(store(), text).rejects.toThrow(/config\.json/);
    }
    // There, but it cannot be read as a file.
    await rm(config);
    await mkdir(config);
    await expect(store()).rejects.toThrow(/EISDIR/);
  });

  it("says that a configured folder is missing, and never makes it", async () => {
    const notes = join(dir, "disk", "notes");
    await useNotesFolder(notes);
    await expect(store()).rejects.toThrow(/not there/);
    await expect(lstat(join(dir, "disk"))).rejects.toThrow(/ENOENT/);

    await mkdir(notes, { recursive: true });
    const { store: opened } = await store();
    await opened.write("a.md", "a");
    // The disk goes away while Solum runs, and comes back.
    await rename(join(dir, "disk"), join(dir, "away"));
    await expect(opened.read("a.md")).rejects.toThrow(/not there/);
    await expect(opened.write("b.md", "b")).rejects.toThrow(/not there/);
    await expect(opened.list()).rejects.toThrow(/ENOENT/);
    await expect(lstat(join(dir, "disk"))).rejects.toThrow(/ENOENT/);
    await rename(join(dir, "away"), join(dir, "disk"));
    expect(await opened.read("a.md")).toBe("a");
  });

  it("never shows half a note, and leaves nothing behind", async () => {
    const notes = join(dir, "notes");
    await mkdir(notes);
    await useNotesFolder(notes);
    const { store: opened } = await store();
    const texts = ["a", "b", "c"].map((letter) => letter.repeat(400_000));
    await opened.write("big.md", texts[0]!);
    let writing = true;
    const seen = new Set<string>();
    const reader = (async () => { while (writing) seen.add(await readFile(join(notes, "big.md"), "utf8")); })();
    for (let i = 0; i < 10; i++) await Promise.all(texts.map((text) => opened.write("big.md", text)));
    writing = false;
    await reader;
    expect([...seen].every((text) => texts.includes(text))).toBe(true);
    // A write that fails at its last step: a folder is in the way.
    await mkdir(join(notes, "folder.md", "inside"), { recursive: true });
    await expect(opened.write("folder.md", "x")).rejects.toThrow();
    expect((await readdir(notes)).sort()).toEqual(["big.md", "folder.md"]);
  });

  it.skipIf(process.platform === "win32")("keeps the permissions of a note, and makes new ones private", async () => {
    const notes = join(dir, "notes");
    await mkdir(notes);
    await writeFile(join(notes, "shared.md"), "old");
    await chmod(join(notes, "shared.md"), 0o664);
    await writeFile(join(notes, "fixed.md"), "old");
    await chmod(join(notes, "fixed.md"), 0o444);
    await useNotesFolder(notes);
    const { store: opened } = await store();
    await opened.write("shared.md", "new");
    await opened.write("new.md", "new");
    await expect(opened.write("fixed.md", "new")).rejects.toThrow(/read-only/);
    const modes = await Promise.all(["shared.md", "new.md", "fixed.md"].map(async (name) => (await stat(join(notes, name))).mode & 0o777));
    expect(modes).toEqual([0o664, 0o600, 0o444]);
    expect(await opened.read("fixed.md")).toBe("old");
  });

  it("does not write over a note in another encoding", async () => {
    const notes = join(dir, "notes");
    await mkdir(notes);
    const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9]);
    await writeFile(join(notes, "latin.md"), latin);
    await useNotesFolder(notes);
    const { store: opened } = await store();
    await expect(opened.write("latin.md", "caf\ufffd!")).rejects.toThrow(/UTF-8/);
    expect(await readFile(join(notes, "latin.md"))).toEqual(latin);
  });
});
