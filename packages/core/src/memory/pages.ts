import { posix } from "node:path";
import type { MemoryLayer, MemorySystemKind } from "../types.js";
import { firstSentence } from "../markdown.js";
import { isDay } from "./newest.js";
import { folders, headingOf, validatePath } from "./memoryForest.js";
import { decoded, linksIn, type MemoryPageOutline, type RawMemoryLink } from "./links.js";

/** A page as the reader lists it. */
export type MemoryPageInfo = Pick<MemoryPageOutline, "path" | "title" | "layer">;

export interface ResolvedMemoryLink extends RawMemoryLink {
  /** The page it leads to, or null when no page matches. */
  path: string | null;
  /** Where a missing page would be created. */
  suggestedPath: string;
}

export interface MemoryBacklink {
  path: string;
  title: string;
  layer: MemoryLayer;
  /** Counted from 1. */
  line: number;
  excerpt: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const key = (name: string) => name.normalize("NFC").trim().toLowerCase().replace(/\.md$/, "");

/** Finds the page a name or path means, the way retrieval follows links. */
export function pageIndex(pages: readonly MemoryPageInfo[]) {
  const byName = new Map<string, string>();
  const names = [({ path }: MemoryPageInfo) => path, ({ path }: MemoryPageInfo) => posix.basename(path), ({ title }: MemoryPageInfo) => title];
  for (const name of names) {
    for (const page of pages) if (!byName.has(key(name(page)))) byName.set(key(name(page)), page.path);
  }
  const paths = new Set(pages.map((page) => page.path.normalize("NFC")));
  return {
    has: (path: string) => paths.has(path.normalize("NFC")),
    wiki(target: string) {
      return byName.get(key(target)) ?? null;
    },
    markdown(from: string, target: string) {
      const file = decoded(target);
      const relative = posix.normalize(posix.join(posix.dirname(from), file));
      return byName.get(key(relative)) ?? (file.startsWith("/") ? byName.get(key(file.slice(1))) ?? null : byName.get(key(file)) ?? null);
    },
  };
}

type Index = ReturnType<typeof pageIndex>;

/** A file name from a link, without characters that a path may not hold. */
function fileName(name: string) {
  const clean = name.normalize("NFC").replace(/\.md$/i, "").replace(/[\\/:*?"<>|#\[\]\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim()
    .replace(/^[. ]+|[. ]+$/g, "");
  return (clean || "Untitled") + ".md";
}

function safeJoin(...parts: string[]) {
  const path = posix.normalize(posix.join(...parts));
  return path.startsWith("../") || path === ".." || path.startsWith("/") ? null : path;
}

export function resolveLinks(
  from: string,
  content: string,
  index: Index,
  newPagePath: (from: string, link: RawMemoryLink) => string,
): ResolvedMemoryLink[] {
  return linksIn(content).map((link) => ({
    ...link,
    path: link.kind === "wiki" ? index.wiki(link.target) : index.markdown(from, link.target),
    suggestedPath: newPagePath(from, link),
  }));
}

/** Pages that link to the page, once per line, with that line. */
export function backlinksOf(path: string, pages: readonly MemoryPageOutline[], index: Index = pageIndex(pages)): MemoryBacklink[] {
  const found: MemoryBacklink[] = [];
  for (const page of pages) {
    if (page.path === path) continue;
    const seen = new Set<number>();
    for (const { kind, target, line, excerpt } of page.links) {
      if (seen.has(line) || (kind === "wiki" ? index.wiki(target) : index.markdown(page.path, target)) !== path) continue;
      seen.add(line);
      found.push({ path: page.path, title: page.title, layer: page.layer, line: line + 1, excerpt });
    }
  }
  return found.sort((a, b) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path) || a.line - b.line);
}

const forestLayers = Object.keys(folders) as (keyof typeof folders)[];
const spacedFolders: Record<string, MemoryLayer> = { "01 xltm": "xltm", "02 ltm": "ltm", "03 mtm": "mtm", "04 stm": "stm", "05 daily": "daily" };

/** The layer a path belongs to in a memory system, as its adapter decides it. */
export function layerOfPath(kind: MemorySystemKind, path: string): MemoryLayer | undefined {
  if (kind === "llm-wiki") {
    if (path === "index.md" || path === "log.md" || path.startsWith("entities/")) return "wiki";
    if (!path.startsWith("topics/")) return undefined;
    return forestLayers.find((layer) => path.startsWith("topics/" + folders[layer] + "/")) ?? "wiki";
  }
  const forest = forestLayers.find((layer) => path.startsWith(folders[layer] + "/"));
  if (forest) return forest;
  // A connected Agent Memory Forest names its folders with spaces.
  const spaced = spacedFolders[path.split("/", 1)[0]!];
  if (spaced) return spaced;
  return kind.startsWith("custom:") && path.endsWith(".md") ? "wiki" : undefined;
}

/** Where new pages of a layer go in this memory system. */
export function newPageFolder(kind: MemorySystemKind, layer: MemoryLayer = "stm") {
  if (kind === "llm-wiki") return layer === "wiki" ? "topics" : "topics/" + folders[layer];
  if (layer === "wiki") return kind.startsWith("custom:") ? "" : folders.mtm;
  return folders[layer];
}

/** In letters. With four bytes for each, the name and a number still fit on every disk. */
const NAME_LENGTH = 60;

/** A place of its own for a new page, which goes by its heading or by what it says first. Many disks take `A.md` for `a.md`. */
export function newPagePath(kind: MemorySystemKind, layer: MemoryLayer, content: string, taken: readonly string[]) {
  const used = new Set(taken.map((path) => path.normalize("NFC").toLowerCase()));
  const name = fileName([...(headingOf(content) ?? firstSentence(content))].slice(0, NAME_LENGTH).join("")).slice(0, -3);
  for (let number = 1; ; number++) {
    const path = posix.join(newPageFolder(kind, layer), name + (number === 1 ? "" : ` ${number}`) + ".md");
    if (!used.has(path.toLowerCase())) return path;
  }
}

/** Where a missing link would create its page. */
export function suggestedPathFor(kind: MemorySystemKind, from: string, link: RawMemoryLink) {
  if (link.kind === "markdown") {
    const joined = safeJoin(posix.dirname(from), decoded(link.target));
    if (joined && layerOfPath(kind, joined)) return joined;
  } else if (link.target.includes("/")) {
    const named = link.target.replace(/\.md$/i, "") + ".md";
    for (const candidate of [named, safeJoin(posix.dirname(from), named) ?? ""]) {
      if (candidate && !candidate.split("/").some((part) => part === "..") && layerOfPath(kind, candidate)) return candidate;
    }
  }
  const folder = posix.dirname(from);
  const base = link.kind === "wiki" ? link.target : decoded(link.target).split("/").pop()!;
  return posix.join(folder === "." ? "" : folder, fileName(base));
}

/** Checks a path that the reader wants to open or write, before it reaches an adapter. */
export function checkReaderPath(path: string) {
  validatePath(path);
  if (!path.endsWith(".md") || path.split("/").includes(".solum-meta")) throw new Error("Invalid memory page path");
}

const dayOf = (path: string) => posix.basename(path, ".md");

export function dailyNotes(pages: readonly MemoryPageInfo[]) {
  return pages
    .filter((page) => DAY.test(dayOf(page.path)) && isDay(dayOf(page.path)))
    .map((page) => ({ date: dayOf(page.path), path: page.path, title: page.title }))
    .sort((a, b) => b.date.localeCompare(a.date) || a.path.localeCompare(b.path));
}

/** Where the notes of single days go. A memory that keeps them in a folder of their own gets new ones beside them. */
export function dailyFolder(kind: MemorySystemKind, pages: readonly MemoryPageInfo[]) {
  const usual = newPageFolder(kind, "daily");
  const used = pages.filter((page) => page.layer === "daily" && DAY.test(dayOf(page.path))).map((page) => posix.dirname(page.path));
  return used.includes(usual) || !used.length ? usual : used[0]!;
}
