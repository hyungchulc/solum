import { posix } from "node:path";
import type { MemoryLayer } from "../types.js";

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

/** A page without its text: what lists and backlinks need. */
export interface MemoryPageOutline {
  path: string;
  title: string;
  layer: MemoryLayer;
  updatedAt: string;
  /** With the line each one is on, cut to a length to show. */
  links: (Pick<RawMemoryLink, "kind" | "target" | "line"> & { excerpt: string })[];
}

/** The links of a page with their lines. */
export function outlinedLinks(content: string): MemoryPageOutline["links"] {
  const links = linksIn(content);
  if (!links.length) return [];
  const lines = content.split(/\r?\n/);
  return links.map(({ kind, target, line }) => ({ kind, target, line, excerpt: lines[line]!.trim().slice(0, 280) }));
}

export function decoded(link: string) {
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
