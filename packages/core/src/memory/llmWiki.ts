import type { MemoryAdapter, MemoryExportEntry, MemoryLayer } from "../types.js";
import { folders, headingOf, MarkdownAdapter } from "./memoryForest.js";

const start = "<!-- solum:pages -->";
const end = "<!-- /solum:pages -->";

export class LlmWikiAdapter extends MarkdownAdapter implements MemoryAdapter {
  readonly kind = "llm-wiki";
  protected readonly directories = ["entities", "topics"];

  protected layerOf(path: string): MemoryLayer | undefined {
    if (path === "index.md" || path === "log.md" || path.startsWith("entities/")) return "wiki";
    if (!path.startsWith("topics/")) return;
    // Keep migrated daily notes discoverable by maintenance jobs.
    return (Object.keys(folders) as Array<keyof typeof folders>)
      .find(layer => path.startsWith("topics/" + folders[layer] + "/")) ?? "wiki";
  }

  protected override upkept(path: string) { return path === "index.md" || path === "log.md"; }

  protected async seed(paths: string[]) {
    if (!paths.includes("log.md")) await this.save("log.md", "# Wiki log\n");
    if (!paths.includes("index.md")) await this.updateIndex(paths);
  }

  protected importPath(entry: MemoryExportEntry) {
    const path = entry.path.replace(/^03-mtm\/wiki\//, "");
    if (path.startsWith("entities/") || path.startsWith("topics/")) return path;
    return "topics/" + entry.path;
  }

  private async updateIndex(paths: string[]) {
    const links: string[] = [];
    for (const path of paths) {
      if (path === "index.md" || path === "log.md") continue;
      const page = await this.loadListed(path, new Set());
      const title = (page !== null && headingOf(page)) || path.slice(0, -3);
      const href = path.split("/").map(part => encodeURIComponent(part).replaceAll(")", "%29")).join("/");
      links.push("- [" + title.replace(/[\[\]\\]/g, "\\$&") + "](" + href + ")");
    }
    const index = (await this.load("index.md")) ?? "# LLM Wiki\n";
    const section = [start, ...links, end].join("\n");
    const left = index.indexOf(start);
    const right = index.indexOf(end, left);
    const content = left >= 0 && right > left
      ? index.slice(0, left) + section + index.slice(right + end.length)
      : index.trimEnd() + "\n\n" + section + "\n";
    await this.save("index.md", content);
  }

  protected async onChange(paths: string[], action: string) {
    const log = (await this.load("log.md")) ?? "# Wiki log\n";
    const timestamp = new Date().toISOString();
    const lines = paths.map(path => "- " + timestamp + " " + action + " " + path);
    const missed = new Set<string>(), pages = await this.pages(missed);
    // The index would lose its links to pages in a folder that cannot be read at the moment.
    if (!missed.size) await this.updateIndex(pages);
    await this.save("log.md", [log.trimEnd(), ...lines, ""].join("\n"));
  }
}
