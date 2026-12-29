import {
  backlinksOf, checkReaderPath, dailyFolder, dailyNotes, layerOfPath, pageHash, pageIndex, resolveLinks, suggestedPathFor, titleOf,
  type MemoryHub,
} from "@solum/core";
import { refuse } from "./refuse.js";
import { InputError, reqString, type Input } from "./validate.js";

const UI_ACTOR = "desktop_ui";
const MOST = { chars: 1_000_000, backlinks: 200 };

export function requireInstance(hub: MemoryHub, instance: string | undefined) {
  if (instance && hub.instance() !== instance) throw refuse(409, "Another memory is in use now, or it was connected again. Nothing is shown from it yet.");
}

/**
 * The memory in use, if it is still the connection that the user looks at. Everything after goes to this one, also when another
 * one is chosen meanwhile.
 */
function shown(hub: MemoryHub, instance: string) {
  hub.requireReachable();
  requireInstance(hub, instance);
  return hub.active;
}

function checked(path: string) {
  try {
    checkReaderPath(path);
  } catch {
    throw refuse(400, "This is not a page of this memory: {path}", { path });
  }
}

export async function listPages(hub: MemoryHub, instance: string) {
  const memory = shown(hub, instance);
  const [pages, { readOnly }] = await Promise.all([memory.outlines?.(), memory.status()]);
  return {
    instance, readOnly: !!readOnly, listed: !!pages,
    pages: (pages ?? []).map(({ path, title, layer, updatedAt }) => ({ path, title, layer, updatedAt })).sort((a, b) => a.path.localeCompare(b.path)),
    unreadable: pages && memory.unreadable?.() || [], dailyNotes: dailyNotes(pages ?? []), dailyFolder: dailyFolder(memory.kind, pages ?? []),
  };
}

/** `seen` goes back with a change of the page, so that it reaches only the text that was shown. */
export async function readPage(hub: MemoryHub, instance: string, path: string) {
  const memory = shown(hub, instance), { kind } = memory;
  checked(path);
  const { content } = await memory.read(path);
  const [pages, { readOnly }] = await Promise.all([memory.outlines?.(), memory.status()]);
  const layer = layerOfPath(kind, path) ?? "wiki", title = titleOf(path, content);
  const index = pageIndex(pages ?? [{ path, title, layer }]);
  const backlinks = backlinksOf(path, pages ?? [], index);
  return {
    instance, path, title, layer, content, seen: pageHash(content), readOnly: !!readOnly, listed: !!pages,
    links: resolveLinks(path, content, index, (from, link) => suggestedPathFor(kind, from, link)),
    backlinks: backlinks.slice(0, MOST.backlinks), backlinkCount: backlinks.length,
  };
}

/**
 * Saves what the user wrote. `seen` is that of the page as it was read, or null for a page that was not there. A layer that needs
 * approval gets a proposal, and the page changes once that is approved. Each change can be rolled back.
 */
export async function savePage(hub: MemoryHub, body: Input) {
  const memory = shown(hub, reqString(body, "instance"));
  const path = reqString(body, "path"), { content, seen } = body;
  checked(path);
  const layer = layerOfPath(memory.kind, path);
  if (!layer) throw refuse(400, "This is not a page of this memory: {path}", { path });
  if (typeof content !== "string") throw new InputError("content must be a string.");
  if (content.length > MOST.chars) throw refuse(413, "This page is too large to save here.");
  if (seen !== null && (typeof seen !== "string" || !/^[\da-f]{64}$/.test(seen))) {
    throw new InputError("seen must come from the page as it was read, or be null for a new page.");
  }
  const status = await memory.status();
  if (status.readOnly) throw refuse(403, "This memory is read-only in Solum.");
  const stored = await memory.read(path).then((page) => page.content, (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  // Whatever was seen: the page is as the user wants it.
  if (stored === content) return { saved: true, unchanged: true, path };
  const proposal = await memory.proposeWrite({
    path, layer, content, mode: "replace", baseRevision: status.currentRevision, seen: seen ?? pageHash(null),
    authorModel: UI_ACTOR, provenance: "user_direct", evidenceRefs: [],
  });
  return { saved: proposal.status === "committed", unchanged: false, path };
}
