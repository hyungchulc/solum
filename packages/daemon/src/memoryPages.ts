import { readdirSync } from "node:fs";
import {
  backlinksOf, checkReaderPath, dailyFolder, dailyNotes, dropOldVectors, forgetProposalTexts, isPluginKind, layerOfPath, lineDiff, newPagePath, pageHash, pageIndex, resolveLinks,
  StalePageError, suggestedPathFor, titleOf, told, type MemoryAdapter, type MemoryHub, type MemoryLayer, type MemoryPageListing, type MemoryVersions, type OneDb,
} from "@solum/core";
import { refuse } from "./refuse.js";
import { InputError, MEMORY_LAYERS, optEnum, optString, reqString, type Input } from "./validate.js";

const UI_ACTOR = "desktop_ui";
const MOST = { chars: 1_000_000, backlinks: 200, graphEdges: 65_536, skippedLinks: 20_000, names: 20 };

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

/** Whether Solum keeps what pages were before a change, or who looks after them. */
const versionsIn = (memory: MemoryAdapter): "kept" | "plugin" | "elsewhere" => (memory.versions ? "kept" : isPluginKind(memory.kind) ? "plugin" : "elsewhere");

function kept(memory: MemoryAdapter): MemoryVersions {
  if (memory.versions) return memory.versions;
  throw versionsIn(memory) === "plugin" ? refuse(403, "A plugin keeps the pages of this memory, so Solum cannot put earlier versions back or delete pages here.")
    : refuse(403, "This memory is looked after outside Solum, so its pages can only be read here.");
}

// Resolve in adapter order, just like readPage (ambiguous titles are order-sensitive).
// Send indices into this response only. No snippets, unresolved names or additional page reads.
function pageGraph(outlines: MemoryPageListing["pages"], sorted: { path: string }[]) {
  const edges: [number, number][] = [];
  const positions = new Map(sorted.map(({ path }, i) => [path, i]));
  let index: ReturnType<typeof pageIndex> | undefined, skipped = 0;
  for (const { path, links } of outlines) {
    if (!links?.length) continue;
    index ??= pageIndex(outlines);
    const from = positions.get(path)!, seen = new Set<number>();
    for (const { kind, target } of links) {
      const resolved = kind === "wiki" ? index.wiki(target) : index.markdown(path, target);
      const to = resolved && positions.get(resolved);
      if (typeof to !== "number" || to === from || seen.has(to)) {
        if (++skipped > MOST.skippedLinks) return { edges, truncated: true };
        continue;
      }
      if (edges.length === MOST.graphEdges) return { edges, truncated: true };
      edges.push([from, to]);
      seen.add(to);
    }
  }
  return { edges, truncated: false };
}

/** With `soon` the caller asks again as long as `reading` says that some titles are only the names of files. */
export async function listPages(hub: MemoryHub, instance: string, soon = false) {
  const memory = shown(hub, instance);
  const listed = async (): Promise<Partial<MemoryPageListing>> => (soon && memory.outlinesSoon ? memory.outlinesSoon() : { pages: await memory.outlines?.() });
  const [{ pages, reading }, { readOnly }] = await Promise.all([listed(), memory.status()]);
  shown(hub, instance);
  const sorted = (pages ?? []).map(({ links: _links, ...page }) => page).sort((a, b) => a.path.localeCompare(b.path));
  return {
    instance, readOnly: !!readOnly, listed: !!pages, versions: versionsIn(memory), ...(reading && { reading }),
    pages: sorted, ...(pages && !reading && { graph: pageGraph(pages, sorted) }),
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
    instance, path, title, layer, content, seen: pageHash(content), readOnly: !!readOnly, listed: !!pages, mayDelete: !!memory.versions?.mayDelete(path),
    links: resolveLinks(path, content, index, (from, link) => suggestedPathFor(kind, from, link)),
    backlinks: backlinks.slice(0, MOST.backlinks), backlinkCount: backlinks.length,
  };
}

/** Asked before a change of a layer where others would have to wait for a yes. */
type Allow = (path: string) => void;

function written({ content }: Input) {
  if (typeof content !== "string") throw new InputError("content must be a string.");
  if (content.length > MOST.chars) throw refuse(413, "This page is too large to save here.");
  return content;
}

/** In every layer at once: only what others want to write waits. Without `seen`, only where no page is. */
async function write(memory: MemoryAdapter, page: { path: string; layer: MemoryLayer; content: string; baseRevision: string }, seen: string | null, allow: Allow) {
  const proposal = await memory.proposeWrite({ ...page, mode: "replace", seen: seen ?? pageHash(null), authorModel: UI_ACTOR, provenance: "user_direct", evidenceRefs: [] });
  if (proposal.status !== "pending") return;
  try {
    allow(page.path);
    await memory.commitWrite(proposal.id, UI_ACTOR, "user_direct");
  } catch (error) {
    await memory.rejectWrite(proposal.id, "user_direct").catch(() => {});
    throw error;
  }
}

/**
 * Saves what the user wrote. `seen` is that of the page as it was read, or null for a page that was not there. The answer has that
 * of the text that is there now. Each change can be put back, see `putBack`.
 */
export async function savePage(hub: MemoryHub, body: Input, allow: Allow) {
  const memory = shown(hub, reqString(body, "instance"));
  const path = reqString(body, "path"), { seen } = body;
  checked(path);
  const layer = layerOfPath(memory.kind, path);
  if (!layer) throw refuse(400, "This is not a page of this memory: {path}", { path });
  const content = written(body);
  if (seen !== null && (typeof seen !== "string" || !/^[\da-f]{64}$/.test(seen))) {
    throw new InputError("seen must come from the page as it was read, or be null for a new page.");
  }
  const { readOnly, currentRevision: baseRevision } = await memory.status();
  if (readOnly) throw refuse(403, "This memory is read-only in Solum.");
  const stored = await memory.read(path).then((page) => page.content, (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  // Whatever was seen: the page is as the user wants it.
  if (stored === content) return { unchanged: true, path, seen: pageHash(content) };
  await write(memory, { path, layer, content, baseRevision }, seen, allow);
  return { unchanged: false, path, seen: pageHash(content) };
}

/** A new page, which goes by its heading or by what it says first. `layer` is where it goes in a Memory Forest. */
export async function addPage(hub: MemoryHub, body: Input, allow: Allow) {
  const memory = shown(hub, reqString(body, "instance")), content = written(body);
  const layer = optEnum(body, "layer", MEMORY_LAYERS) ?? (memory.kind === "memory-forest" ? "ltm" : "wiki");
  const { readOnly, currentRevision: baseRevision } = await memory.status();
  if (readOnly) throw refuse(403, "This memory is read-only in Solum.");
  const taken = (await memory.outlines?.() ?? []).map(({ path }) => path);
  for (let tries = 1; ; tries++) {
    const path = newPagePath(memory.kind, layer, content, taken);
    try {
      await write(memory, { path, layer: layerOfPath(memory.kind, path) ?? layer, content, baseRevision }, null, allow);
      return { unchanged: false, path, seen: pageHash(content) };
    } catch (error) {
      // Written by another program meanwhile.
      if (!(error instanceof StalePageError) || tries === MOST.names) throw error;
      taken.push(path);
    }
  }
}

/** What happened to a page, newest first, without the texts. */
export async function listVersions(hub: MemoryHub, instance: string, path: string, limit = 50) {
  const memory = shown(hub, instance), versions = kept(memory);
  checked(path);
  return { instance, path, ...await versions.list(path, limit) };
}

/** One change of a page: the text before it, what it changed, and the page now. `seen` goes back with `putBack` once the user has looked at both. */
export async function readVersion(hub: MemoryHub, instance: string, path: string, revision: string) {
  const memory = shown(hub, instance), versions = kept(memory);
  checked(path);
  const { before, after, now, isNow } = await versions.text(path, revision);
  return { instance, path, revision, before, now, seen: seenOf(now), isNow, ...(after !== undefined && { diff: lineDiff(before ?? "", after ?? "") }) };
}

const seenOf = (content: string | null) => (content === null ? null : pageHash(content));

/** Null is a page that was not there when the user looked. */
function reqSeen(body: Input): string {
  const { seen } = body;
  if (seen === null) return pageHash(null);
  if (typeof seen !== "string" || !/^[\da-f]{64}$/.test(seen)) throw new InputError("seen must come from the page as it was read, or be null for no page.");
  return seen;
}

/**
 * Gives a page the text from before a change, which is a change of its own. Without `seen` only when nothing has changed the page
 * since. Otherwise the answer has the page as it is now, and `seen` says that the user has looked at that beside the earlier text.
 */
export async function putBack(hub: MemoryHub, body: Input) {
  const memory = shown(hub, reqString(body, "instance")), versions = kept(memory), path = reqString(body, "path"), revision = reqString(body, "revision");
  checked(path);
  // The page that the user looks at, and no other one that this revision may be of. It also refuses one that is not kept any more.
  const { now, isNow } = await versions.text(path, revision);
  if (body.seen === undefined && !isNow) throw told(StalePageError, "This page was changed after that. Nothing was put back. Look at both texts first.", undefined, now);
  const { restoredRevision } = await memory.rollback(revision, UI_ACTOR, "user_direct", body.seen === undefined ? pageHash(now) : reqSeen(body));
  return { path, revision: restoredRevision };
}

export async function deletedPages(hub: MemoryHub, instance: string) {
  return { instance, pages: await kept(shown(hub, instance)).deleted() };
}

/** Moves a page to the trash of its memory. `seen` is that of the page as the user has read it. */
export async function deletePage(hub: MemoryHub, body: Input) {
  const memory = shown(hub, reqString(body, "instance")), versions = kept(memory), path = reqString(body, "path");
  checked(path);
  const { revisionId } = await versions.deletePage(path, reqSeen(body), UI_ACTOR);
  return { path, revision: revisionId };
}

/** Whole copies of an earlier workspace that Solum has set aside here and never deletes. They have the memory of then. */
const setAside = (workspaceDir: string) => readdirSync(workspaceDir).filter((name) => /^(before-restore|damaged)-/.test(name)).sort();

function pathIn(path: string | undefined) {
  if (path !== undefined) checked(path);
  return path;
}

/** What `forgetVersions` would remove for good, of one page or of all, and what Solum does not reach with that. */
export async function forgettable({ hub, db }: { hub: MemoryHub; db: OneDb }, instance: string, page?: string) {
  const memory = shown(hub, instance), plan = await kept(memory).forgetting(pathIn(page));
  return { instance, ...(page !== undefined && { path: page }), ...plan, setAside: setAside(db.workspaceDir) };
}

/** Exactly what was listed under `digest`. After it, the text is in no page, no version, no proposal and not in the database. */
export async function forgetVersions({ hub, db }: { hub: MemoryHub; db: OneDb }, body: Input) {
  const memory = shown(hub, reqString(body, "instance")), page = pathIn(optString(body, "path"));
  const { versions, proposals, filesLeft } = await kept(memory).forget(reqString(body, "digest"), page);
  // Marked before the rest, so that a stop right here still ends in a clean database.
  db.markScrubNeeded();
  forgetProposalTexts(db, proposals);
  dropOldVectors(db, memory.kind, await memory.exportEntries().catch(() => []));
  db.flushScrub();
  return { versions, proposals: proposals.length, filesLeft };
}
