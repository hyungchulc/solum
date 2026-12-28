import {
  backlinksOf, checkReaderPath, dailyNotes, dailyPageOf, dailyPathFor, dailyTemplate, isDay, layerOfPath, pageIndex,
  resolveLinks, shiftDay, suggestedPathFor, titleOf,
  type MemoryExportEntry, type MemoryHub, type MemoryPageSource, type MemoryProposal,
} from "@solum/core";

export class PageError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

const UI_ACTOR = "desktop_ui";
/** A page larger than this is not written from the reader. */
const MAX_PAGE_CHARS = 1_000_000;

async function sources(hub: MemoryHub): Promise<{ pages: MemoryPageSource[]; listed: boolean }> {
  try {
    const entries: MemoryExportEntry[] = await hub.exportEntries();
    return { pages: entries, listed: true };
  } catch {
    // A connected Agent Memory Forest does not hand out all its pages. Reading single pages still works.
    return { pages: [], listed: false };
  }
}

async function readOnly(hub: MemoryHub) {
  const status = await hub.status();
  return !!status.readOnly || !!status.unavailableDir;
}

function checked(path: unknown) {
  if (typeof path !== "string" || !path) throw new PageError(400, "path is required.");
  try {
    checkReaderPath(path);
  } catch {
    throw new PageError(400, "Invalid relative memory path");
  }
  return path;
}

export async function listPages(hub: MemoryHub) {
  const [{ pages, listed }, status] = await Promise.all([sources(hub), hub.status()]);
  return {
    system: hub.activeKind,
    readOnly: !!status.readOnly || !!status.unavailableDir,
    listed,
    revision: status.currentRevision,
    pages: pages.map(({ path, title, layer, updatedAt }) => ({ path, title, layer, updatedAt }))
      .sort((a, b) => a.path.localeCompare(b.path)),
    dailyNotes: dailyNotes(pages),
  };
}

const noPage = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT" || /no such (memory )?page/i.test((error as Error).message);

export async function readPage(hub: MemoryHub, rawPath: unknown) {
  const path = checked(rawPath);
  const page = await hub.read(path).catch((error: Error) => {
    if (noPage(error)) throw Object.assign(new Error("ENOENT: no such memory page, " + path), { code: "ENOENT" });
    throw error;
  });
  const [{ pages, listed }, status] = await Promise.all([sources(hub), hub.status()]);
  const kind = hub.activeKind;
  const known: MemoryPageSource[] = listed ? pages :
    [{ path, title: titleOf(path, page.content), layer: layerOfPath(kind, path) ?? "wiki", content: page.content }];
  const index = pageIndex(known);
  return {
    path,
    content: page.content,
    title: titleOf(path, page.content),
    layer: known.find((item) => item.path === path)?.layer ?? layerOfPath(kind, path) ?? "wiki",
    revision: page.revision,
    totalLines: page.totalLines,
    system: kind,
    readOnly: !!status.readOnly || !!status.unavailableDir,
    links: resolveLinks(path, page.content, index, (from, link) => suggestedPathFor(kind, from, link)),
    backlinks: listed ? backlinksOf(path, pages) : [],
    listed,
  };
}

/**
 * Saves a page the user edited. Layers that need approval get a proposal instead, and the page changes only once it is
 * approved. Every write that lands keeps the revision snapshot of the memory, so it can be rolled back.
 */
export async function savePage(hub: MemoryHub, body: Record<string, unknown>) {
  const path = checked(body.path);
  const content = body.content;
  if (typeof content !== "string") throw new PageError(400, "content must be a string.");
  if (content.length > MAX_PAGE_CHARS) throw new PageError(413, "This page is too large to save from the reader.");
  if (body.baseRevision !== undefined && typeof body.baseRevision !== "string") throw new PageError(400, "baseRevision must be a string.");
  hub.requireReachable();
  if (await readOnly(hub)) throw new PageError(403, "This memory is read-only in Solum.");
  const kind = hub.activeKind;
  const layer = layerOfPath(kind, path);
  if (!layer) throw new PageError(400, "Invalid memory page path");

  let before: string | null = null;
  let revision = "";
  try {
    const page = await hub.read(path);
    before = page.content;
    revision = page.revision;
  } catch (error) {
    if (!noPage(error)) throw error;
    revision = (await hub.status()).currentRevision;
  }
  if (typeof body.baseRevision === "string" && body.baseRevision !== revision) {
    throw new PageError(409, "The memory changed since this page was opened. Reload it and save again.");
  }
  if (body.createOnly === true && before !== null) throw new PageError(409, "This page already exists.");
  if (before === content) return { saved: true, unchanged: true, path, revision };

  const proposal: MemoryProposal = await hub.proposeWrite({
    path, layer, content, mode: "replace", baseRevision: revision,
    authorModel: UI_ACTOR, provenance: "user_direct", evidenceRefs: [],
  });
  if (proposal.status === "committed") {
    return { saved: true, unchanged: false, path, revision: proposal.revisionId ?? revision, created: before === null };
  }
  return { saved: false, unchanged: false, path, proposal, created: before === null };
}

/** Opens the daily note of a local day, and creates it when it is missing and the memory can be written. */
export async function dailyPage(hub: MemoryHub, body: Record<string, unknown>) {
  const day = body.date;
  if (typeof day !== "string" || !isDay(day)) throw new PageError(400, "date must be a day as YYYY-MM-DD.");
  const create = body.create !== false;
  const { pages, listed } = await sources(hub);
  const kind = hub.activeKind;
  let path = listed ? dailyPageOf(day, pages) : null;
  if (!path) {
    const candidates = listed ? [dailyPathFor(kind, day, pages)] :
      [dailyPathFor(kind, day, []), "05 daily/" + day + ".md", "topics/05-daily/" + day + ".md"];
    for (const candidate of candidates) {
      try {
        await hub.read(candidate);
        path = candidate;
        break;
      } catch { /* not there */ }
    }
    if (!path) {
      if (!create) throw new PageError(404, "No daily note for " + day + ".");
      const target = candidates[0]!;
      const result = await savePage(hub, { path: target, content: dailyTemplate(day), createOnly: true });
      return { ...result, date: day, previous: shiftDay(day, -1), next: shiftDay(day, 1), dailyNotes: dailyNotes((await sources(hub)).pages) };
    }
  }
  return {
    saved: true, unchanged: true, path, date: day, previous: shiftDay(day, -1), next: shiftDay(day, 1),
    dailyNotes: dailyNotes(pages),
  };
}
