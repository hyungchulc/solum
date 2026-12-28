import { posix } from "node:path";
import type { MemoryLayer, MemorySystemKind } from "../types.js";
import { folders, titleOf, validatePath } from "./memoryForest.js";

/** A page as the reader lists it. */
export interface MemoryPageInfo {
  path: string;
  title: string;
  layer: MemoryLayer;
  updatedAt?: string;
}

export interface MemoryPageSource extends MemoryPageInfo {
  content: string;
}

export type MemoryLinkKind = "wiki" | "markdown";

/** One link written on a page, before it is matched to a page. */
export interface RawMemoryLink {
  kind: MemoryLinkKind;
  /** The whole link as written, such as [[Plan|the plan]]. */
  raw: string;
  /** The page the link names, without alias or heading. */
  target: string;
  /** What the link shows. */
  label: string;
  /** Index of the line it is on, counted from 0. */
  line: number;
}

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

export function isDay(value: string) {
  if (!DAY.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** The day before or after, as YYYY-MM-DD. */
export function shiftDay(day: string, days: number) {
  const date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const key = (name: string) => name.normalize("NFC").trim().toLowerCase().replace(/\.md$/, "");

function decoded(link: string) {
  try {
    return decodeURIComponent(link);
  } catch {
    return link;
  }
}

/** Blanks out fenced and inline code, so a link written as an example is not a link. Line breaks stay. */
function withoutCode(content: string) {
  let fence = "";
  return content.split(/\r?\n/).map((line) => {
    const open = line.match(/^ {0,3}(\x60{3,}|~{3,})/)?.[1];
    if (fence) {
      if (open && open[0] === fence[0] && open.length >= fence.length) fence = "";
      return "";
    }
    if (open) {
      fence = open;
      return "";
    }
    return line.replace(/\x60+[^\x60]*\x60+/g, (code) => " ".repeat(code.length));
  });
}

const LINK = /(!?)\[\[([^\]|#\n]+)(#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]|(!?)\[([^\]\n]*)\]\(<?([^)>#\n]+?)(#[^)>\n]*)?>?(?:\s+"[^"\n]*")?\)/g;

/** Links as [[name]], [[name|alias]] and [text](page.md), in the order they are written. */
export function linksIn(content: string): RawMemoryLink[] {
  const links: RawMemoryLink[] = [];
  withoutCode(content).forEach((line, index) => {
    for (const match of line.matchAll(LINK)) {
      const [raw, embed, wiki, , alias, image, text, file] = match;
      if (wiki !== undefined) {
        if (embed) continue;
        const target = wiki.trim();
        if (target) links.push({ kind: "wiki", raw, target, label: alias?.trim() || target, line: index });
      } else if (!image && file !== undefined) {
        const href = file.trim();
        // Only pages of the memory. Web addresses and other files are not followed.
        if (!/\.md$/i.test(href) || /^[a-z][a-z\d+.-]*:/i.test(href) || href.startsWith("//")) continue;
        links.push({ kind: "markdown", raw, target: href, label: text!.trim() || posix.basename(decoded(href), ".md"), line: index });
      }
    }
  });
  return links;
}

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
export function backlinksOf(path: string, pages: readonly MemoryPageSource[]): MemoryBacklink[] {
  const index = pageIndex(pages);
  const found: MemoryBacklink[] = [];
  for (const page of pages) {
    if (page.path === path) continue;
    const lines = page.content.split(/\r?\n/);
    const seen = new Set<number>();
    for (const link of linksIn(page.content)) {
      const target = link.kind === "wiki" ? index.wiki(link.target) : index.markdown(page.path, link.target);
      if (target !== path || seen.has(link.line)) continue;
      seen.add(link.line);
      found.push({ path: page.path, title: page.title, layer: page.layer, line: link.line + 1, excerpt: lines[link.line]!.trim().slice(0, 280) });
    }
  }
  return found.sort((a, b) => a.title.localeCompare(b.title) || a.line - b.line);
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
export function newPageFolder(kind: MemorySystemKind, layer: "stm" | "daily" | "wiki" = "stm") {
  if (kind === "llm-wiki") return layer === "wiki" ? "topics" : "topics/" + folders[layer];
  if (layer === "wiki") return kind.startsWith("custom:") ? "" : folders.mtm;
  return folders[layer];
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

/** The daily page of a day, if the memory has one. */
export function dailyPageOf(day: string, pages: readonly MemoryPageInfo[]) {
  const named = pages.filter((page) => dayOf(page.path) === day);
  return (named.find((page) => page.layer === "daily") ?? named[0])?.path ?? null;
}

export function dailyNotes(pages: readonly MemoryPageInfo[]) {
  return pages
    .filter((page) => DAY.test(dayOf(page.path)) && isDay(dayOf(page.path)))
    .map((page) => ({ date: dayOf(page.path), path: page.path, title: page.title }))
    .sort((a, b) => b.date.localeCompare(a.date) || a.path.localeCompare(b.path));
}

export function dailyPathFor(kind: MemorySystemKind, day: string, pages: readonly MemoryPageInfo[]) {
  // A memory that keeps its daily notes in a folder of their own gets the new one beside them.
  const used = pages.filter((page) => page.layer === "daily" && DAY.test(dayOf(page.path))).map((page) => posix.dirname(page.path));
  const usual = newPageFolder(kind, "daily");
  const folder = used.includes(usual) || !used.length ? usual : used[0]!;
  return posix.join(folder === "." ? "" : folder, day + ".md");
}

export const dailyTemplate = (day: string) => "# " + day + "\n\n";
export const pageTemplate = (path: string) => "# " + titleOf(path, "") + "\n\n";

