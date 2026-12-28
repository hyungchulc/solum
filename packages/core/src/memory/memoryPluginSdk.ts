import { lstat, mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { CustomMemoryBackendManifest, MemoryBackendPlugin, MemoryBackendSchema, MemoryBackendTemplateKind, MemoryExportEntry, MemoryLayer } from "../types.js";
import { MarkdownAdapter } from "./memoryForest.js";
import { validateMemoryPluginManifest } from "./memoryManifest.js";
export { MEMORY_BACKEND_ID_PATTERN, BUILT_IN_MEMORY_IDS, validateMemoryPluginManifest } from "./memoryManifest.js";

/** Refuse symlinks in the root and its existing ancestors, including before mkdir. */
async function checkRoot(root: string) {
  let current = root;
  while (true) {
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("Memory root must be a directory without symlinks");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

export class MarkdownFolderMemoryPlugin extends MarkdownAdapter implements MemoryBackendPlugin {
  readonly kind: string;
  readonly schema: MemoryBackendSchema;
  readonly manifest: CustomMemoryBackendManifest;
  protected readonly directories: string[] = [];

  constructor(raw: CustomMemoryBackendManifest) {
    const manifest = validateMemoryPluginManifest(raw);
    super(manifest.rootDir);
    this.manifest = Object.freeze({ ...manifest, rootDir: this.rootDir });
    this.kind = manifest.id;
    this.schema = {
      id: this.kind, name: manifest.name, description: manifest.description, version: manifest.version,
      builtIn: false, supportedLayers: [manifest.defaultLayer ?? "wiki"],
      supportsHierarchy: manifest.templateKind === "markdown-folder", supportsBacklinks: false,
      supportsMigration: true, templateKind: manifest.templateKind,
    };
  }

  protected async local(path: string) {
    await checkRoot(this.rootDir);
    return super.local(path);
  }
  protected async pages() {
    await checkRoot(this.rootDir);
    return super.pages();
  }
  protected shouldWalk(_parent: string, name: string) {
    return this.manifest.templateKind === "markdown-folder" && !name.startsWith(".");
  }
  protected layerOf(path: string): MemoryLayer | undefined {
    if (path.split("/").some(part => part.startsWith(".")) || !path.endsWith(".md")) return;
    if (this.manifest.templateKind === "flat-notes" && path.includes("/")) return;
    return this.manifest.defaultLayer ?? "wiki";
  }
  // Attaching an existing folder never adds example pages.
  protected async seed() {}
  protected importPath(entry: MemoryExportEntry) {
    return this.manifest.templateKind === "flat-notes" ? basename(entry.path) : entry.path;
  }
}

export async function createMemoryBackendStarterTemplate(input: {
  id: string; name: string; description?: string; rootDir: string; templateKind?: MemoryBackendTemplateKind;
  version?: string; defaultLayer?: MemoryLayer; createdAt?: string;
}): Promise<{ manifest: CustomMemoryBackendManifest; manifestPath: string; readmePath: string; samplePagePath: string }> {
  const validated = validateMemoryPluginManifest({ ...input,
    description: input.description ?? "", templateKind: input.templateKind ?? "markdown-folder",
    version: input.version ?? "1.0.0", createdAt: input.createdAt ?? new Date().toISOString() });
  const manifest = { ...validated, rootDir: resolve(validated.rootDir) };
  await checkRoot(manifest.rootDir);
  const manifestPath = join(manifest.rootDir, "solum-memory-plugin.json");
  const readmePath = join(manifest.rootDir, "README.md");
  const samplePagePath = join(manifest.rootDir, "welcome.md");
  const files = [
    [manifestPath, JSON.stringify(manifest, null, 2) + "\n"],
    [readmePath, `# ${manifest.name}\n\n${manifest.description}\n\nA Solum ${manifest.templateKind} memory backend.\n\nEdit Markdown pages in this folder, or attach it in Solum → Memory → Register Custom Backend.\nUse the ID and template style in solum-memory-plugin.json. ${manifest.templateKind === "flat-notes" ? "Keep notes at the root." : "Organize notes in subfolders."}\n\n.solum-meta contains proposals and revision history; do not edit it. External content stays pending until you approve it.\n`],
    [samplePagePath, `# Welcome to ${manifest.name}\n\nStart your memory here.\n`],
  ];
  // Preflight all names, and use exclusive creation so existing user files are never replaced.
  for (const [file] of files) {
    const existing = await lstat(file!).catch(error => { if (error.code !== "ENOENT") throw error; return null; });
    if (existing) throw new Error(`Starter file already exists: ${file}`);
  }
  await mkdir(manifest.rootDir, { recursive: true });
  for (const [file, content] of files) await writeFile(file!, content!, { flag: "wx", mode: 0o600 });
  return { manifest, manifestPath, readmePath, samplePagePath };
}
