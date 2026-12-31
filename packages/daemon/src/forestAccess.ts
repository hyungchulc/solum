import {
  cleanForestPagePath, ForestReadDeniedError, isIncognito, KEPT_BACK, layerOfPath, PermissionStore,
  type ForestPage, type ForestReadGrant, type ForestReadGrants,
  type MemoryLayer, type MemorySearchHit, type MemoryTimelineEntry, type PermissionActor,
} from "@solum/core";
import { AgentView } from "./agentView.js";
import type { SolumContext } from "./app.js";
import { forestGrantsOf, scopeWords } from "./forestGrants.js";

/**
 * The MCP read path of the per-agent Memory Forest permission (#524). Every read through MCP first asks `openForestGate`
 * for the agent that the request says it is: the grant is read from the database again for every request, so a revoke,
 * a switch-off or an expiry stops the very next read. A page is then decided by `ForestReadGrants` (path, and for a
 * `tags` scope the front matter of the page); a list, a search or a timeline keeps only the pages the grant covers.
 * A `folders` or `layers` scope is decided by path before a page is read, so a page outside it is not even opened.
 *
 * The grant is the agent's self-declared name (clientInfo.name or the `agent` argument): a name proves nothing by
 * itself, as everywhere else. Nothing here writes page content or a page path into a log; the audit entry carries the
 * agent, the tool, the decision and the grant's scope only.
 */

/** Who an MCP request says it is (#524). */
export interface ForestAgent { id: string; name: string }

/** NFC, one line, bounded: the same name always gives the same id, and nothing invisible gets into the log. */
export function forestAgentFrom(name: string | undefined): ForestAgent | undefined {
  if (typeof name !== "string") return undefined;
  const clean = name.normalize("NFC").replace(/\p{C}/gu, "").replace(/\s+/g, " ").trim().slice(0, 100);
  return clean ? { id: clean, name: clean } : undefined;
}

/** The active grant of one request, together with what the decision functions read from the database. */
export interface ForestGate {
  agent: ForestAgent;
  store: ForestReadGrants;
  grant: ForestReadGrant;
  /** The grant's scope in one line, for the audit log. */
  scope: string;
}

export type ForestOpenState = "missing" | "revoked" | "disabled" | "expired";

export type ForestOpen =
  | { ok: true; gate: ForestGate }
  | { ok: false; state: ForestOpenState; reason: string; scope?: string };

/** Why a closed grant refuses an agent, in one line. */
export function closedReason(agent: ForestAgent, state: ForestOpenState): string {
  if (state === "revoked") return `The Memory Forest permission of agent ${agent.name} was revoked.`;
  if (state === "disabled") return `The Memory Forest permission of agent ${agent.name} is switched off.`;
  if (state === "expired") return `The Memory Forest permission of agent ${agent.name} has expired.`;
  return `Agent ${agent.name} has no Memory Forest read permission.`;
}

/** Why an agent may not read now, without asking the user or writing anything. Undefined while the grant is active. */
export function forestClosedReason(store: ForestReadGrants, agent: ForestAgent): string | undefined {
  const state = store.accessState(agent.id);
  return state.active ? undefined : closedReason(agent, state.state);
}

/**
 * Whether the agent may read Memory Forest at all now. With no grant, or after its grant expired, the user is asked
 * once (`requestPrompt`); memory stays closed. A switched-off or revoked grant is not asked about again.
 */
export function openForestGate(ctx: Pick<SolumContext, "db">, agent: ForestAgent): ForestOpen {
  const store = forestGrantsOf(ctx.db), state = store.accessState(agent.id);
  if (state.active) return { ok: true, gate: { agent, store, grant: state.grant, scope: scopeWords(state.grant.scope) } };
  const base = closedReason(agent, state.state), scope = state.grant ? scopeWords(state.grant.scope) : undefined;
  if (state.state === "revoked" || state.state === "disabled") return { ok: false, state: state.state, reason: base, ...(scope && { scope }) };
  // While Solum is incognito, no ask is recorded: the agent is refused and the question waits until the session is over.
  if (isIncognito(ctx.db)) return { ok: false, state: state.state, reason: `${base} Solum is incognito, so the ask waits until you leave that.`, ...(scope && { scope }) };
  const decision = store.requestPrompt(agent.id, { agentName: agent.name }), prompt = store.promptOf(agent.id);
  const next = decision.show ? "The user has been asked in Solum to allow it."
    : decision.blockedBy === "name" ? "The user is not asked, because the name looks like a key or a folder. Use another name."
    : decision.blockedBy === "full" ? "The user is not asked now, because too many agents already wait for an answer."
    : prompt?.state === "declined" ? "The user declined Memory Forest access for this agent."
    : "Memory Forest access for this agent waits for the user's yes in Solum.";
  return { ok: false, state: state.state, reason: `${base} ${next}`, ...(scope && { scope }) };
}

/** What the grant can decide by without opening the page: its path, and the layer that the memory in use has it in. */
export const pageAt = ({ memoryHub }: Pick<SolumContext, "memoryHub">, path: string): ForestPage => {
  const layer = layerOfPath(memoryHub.activeKind, path);
  return { path, ...(layer && { layer }) };
};

/** How many pages are read at once to see the front matter tags of a `tags` scope. */
const CONTENT_AT_ONCE = 16;

/** Reads what a `tags` scope needs to decide (the front matter); a page that is gone counts as outside the scope. */
async function pageContentsOf(ctx: Pick<SolumContext, "memoryHub">, paths: readonly string[], found = new Map<string, string | undefined>()): Promise<Map<string, string | undefined>> {
  const unique = [...new Set(paths)].filter((path) => !found.has(path));
  for (let i = 0; i < unique.length; i += CONTENT_AT_ONCE) {
    await Promise.all(unique.slice(i, i + CONTENT_AT_ONCE).map(async (path) => {
      try { found.set(path, (await ctx.memoryHub.read(path)).content); } catch { found.set(path, undefined); }
    }));
  }
  return found;
}

/**
 * Keeps only the pages that the grant allows now (a search's hits, a timeline's entries, the resources of the list).
 * Every other scope is decided by path alone; a `tags` scope reads the page to see its front matter tags. `seen` keeps what was
 * read, for a caller that asks in steps.
 */
export async function filterForestPages<T extends { path: string }>(ctx: Pick<SolumContext, "memoryHub">, gate: ForestGate, pages: readonly T[], seen?: Map<string, string | undefined>): Promise<T[]> {
  const { store, agent, grant } = gate;
  if (grant.scope.kind !== "tags") return pages.filter((page) => store.authorize(agent.id, pageAt(ctx, page.path)).allowed);
  const contents = await pageContentsOf(ctx, pages.map((page) => page.path), seen);
  return pages.filter((page) => {
    const content = contents.get(page.path);
    return content !== undefined && store.authorize(agent.id, { path: page.path, content }).allowed;
  });
}

export type ForestPageRead =
  | { ok: true; page: { path: string; content: string; totalLines: number; revision: string; keptBack?: true } }
  | { ok: false; reason: string };

/** A part of a page, without what the user keeps from agents. That needs the whole page, because the word can stand above the part. */
function slicePage<T extends { path: string; content: string }>({ db }: Pick<SolumContext, "db">, page: T, lineStart?: number, lineEnd?: number): T & { keptBack?: true } {
  const view = new AgentView(db);
  if (view.has(page.path)) return { ...page, content: KEPT_BACK, ...view.said };
  if (lineStart === undefined && lineEnd === undefined) return { ...page, content: view.text(page.content), ...view.said };
  const lines = page.content.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return { ...page, content: view.text(lines.join("\n"), { from: Math.max(0, (lineStart ?? 1) - 1), until: Math.max(0, lineEnd ?? lines.length) }), ...view.said };
}

/**
 * Reads one page of Memory Forest only while the grant allows it. Every scope but `tags` is decided by path before
 * the page is opened, and checked again after the read (`guardedRead`). A `tags` scope reads the page to see its
 * front matter and only returns it when the tags are covered; a revoke, switch-off or expiry during the read discards it.
 */
export async function readForestPage(
  ctx: Pick<SolumContext, "db" | "memoryHub">,
  gate: ForestGate,
  path: string,
  range: { lineStart?: number; lineEnd?: number } = {},
): Promise<ForestPageRead> {
  let clean: string;
  try { clean = cleanForestPagePath(path); } catch (error) { return { ok: false, reason: `Invalid memory page path: ${(error as Error).message}` }; }
  const { store, agent } = gate;
  if (gate.grant.scope.kind !== "tags") {
    const decision = store.authorize(agent.id, pageAt(ctx, clean));
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    try {
      const page = await store.guardedRead(agent.id, pageAt(ctx, clean), () => ctx.memoryHub.read(clean));
      return { ok: true, page: slicePage(ctx, page, range.lineStart, range.lineEnd) };
    } catch (error) {
      if (error instanceof ForestReadDeniedError) return { ok: false, reason: error.message };
      throw error;
    }
  }
  const closed = forestClosedReason(store, agent);
  if (closed) return { ok: false, reason: closed };
  const full = await ctx.memoryHub.read(clean);
  const first = store.authorize(agent.id, { path: clean, content: full.content });
  if (!first.allowed) return { ok: false, reason: first.reason };
  // A revoke, switch-off or expiry while the page was being read discards it.
  const after = store.authorize(agent.id, { path: clean, content: full.content });
  if (!after.allowed) return { ok: false, reason: after.reason };
  return { ok: true, page: slicePage(ctx, full, range.lineStart, range.lineEnd) };
}

/**
 * What an agent may have of hits or entries, by the pages they are on as these are now. `lineOf` says where one begins, or nothing
 * where the memory gives no line: then it stays here when its text is on a line that does.
 */
async function withoutKeptBack<T extends { path: string; title: string; excerpt: string }>(ctx: Pick<SolumContext, "db" | "memoryHub">, view: AgentView, items: readonly T[], pages: Map<string, string | undefined>, lineOf: (item: T) => number | undefined): Promise<T[]> {
  await pageContentsOf(ctx, items.map(({ path }) => path), pages);
  const held = new Map<string, { lines: Set<number>; texts: string[] }>();
  const heldOn = (path: string) => {
    let found = held.get(path);
    if (!found) {
      const content = pages.get(path) ?? "", lines = view.held(content), all = content.split(/\r?\n/);
      held.set(path, found = { lines, texts: [...lines].map((line) => bare(all[line]!)).filter(Boolean) });
    }
    return found;
  };
  return items.filter((item) => {
    if (view.has(item.path, item.title, item.excerpt)) return false;
    const { lines, texts } = heldOn(item.path), line = lineOf(item), said = item.excerpt.split("\n").map(bare).filter(Boolean);
    // An excerpt can be cut in the middle of a line. A very short one would stand in many others.
    return !(line === undefined ? said.some((part) => texts.some((text) => text === part || part.length > 3 && text.includes(part))) : item.excerpt.split("\n").some((_, index) => lines.has(line + index)));
  });
}
/** What is the same of a line and of an excerpt from it. */
const bare = (text: string) => text.normalize("NFC").replace(/^[\s>*+-]+/, "").replace(/\s+/g, " ").trim();

export type ForestSearchResult = { ok: true; hits: MemorySearchHit[] } | { ok: false; reason: string };

/** Said instead of an empty list, which a model would take for a fact. It tells nothing of what is there. */
const NO_PART_SEARCH = "This memory cannot be searched with access to some of its pages only, so this does not mean that nothing is there. Read a page by its path, list the dated entries with memory_timeline, or ask the user for access to all pages.";

/**
 * Searches Memory Forest within the grant. A `folders` or `layers` scope is passed to the memory as `only`, so a page outside it
 * is not read for the search. Of a `tags` scope only the front matter of a page can tell, so more hits are looked at until
 * the limit is reached or none are left: better hits outside of it hide nothing. The grant is read again after each search,
 * so a revoke, switch-off or expiry while it ran returns nothing.
 *
 * What the user keeps from agents is not among the hits, and nothing says so: the agent has chosen the words, so it would learn from
 * that whether they are there. Such a hit takes no place of another one.
 */
export async function searchForest(
  ctx: Pick<SolumContext, "db" | "memoryHub">,
  gate: ForestGate,
  query: string,
  options: { limit?: number; layer?: MemoryLayer } = {},
): Promise<ForestSearchResult> {
  const { store, agent, grant } = gate, hub = ctx.memoryHub, layer = options.layer !== undefined && { layer: options.layer };
  const part = grant.scope.kind === "folders" || grant.scope.kind === "layers";
  if (part && hub.active.searchesPart === false) return { ok: false, reason: NO_PART_SEARCH };
  const only = part && { only: (path: string) => store.authorize(agent.id, pageAt(ctx, path)).allowed }, tags = grant.scope.kind === "tags";
  const wanted = options.limit ?? hub.retrieval?.(hub.activeKind).limit ?? 20, seen = new Map<string, string | undefined>(), view = new AgentView(ctx.db);
  for (let ask = tags ? wanted * 4 : wanted, before = -1; ; ask *= 4) {
    const hits = wanted ? await hub.search(query, { limit: ask, ...layer, ...only }) : [];
    const closed = forestClosedReason(store, agent);
    if (closed) return { ok: false, reason: closed };
    const kept = (await withoutKeptBack(ctx, view, await filterForestPages(ctx, gate, hits, seen), seen, ({ line }) => line - 1)).map((hit) => {
      const also = hit.also?.filter(({ line, excerpt }) => !view.has(excerpt) && !view.held(seen.get(hit.path) ?? "").has(line - 1));
      return also && also.length < hit.also!.length ? { ...hit, also } : hit;
    });
    // The grant can have ended while the pages were read.
    const later = forestClosedReason(store, agent);
    if (later) return { ok: false, reason: later };
    // A connected forest can give fewer than it was asked for and still have more, so only a list that has stopped growing is the end.
    if (kept.length >= wanted || hits.length < ask && hits.length === before) return { ok: true, hits: kept.slice(0, wanted) };
    before = hits.length;
  }
}

export type ForestTimelineResult = { ok: true; entries: MemoryTimelineEntry[]; note?: string; keptBack?: true } | { ok: false; reason: string };

export const TIMELINE_KEEP = ["newest", "oldest"] as const;
const AT_ONCE = 64;

/**
 * Lists dated entries within the grant, in the order of time. With a limit, the newest ones of those that the agent may see, or the
 * oldest when it asks for them, and `note` says that there are others. The grant is read again after the wait.
 */
export async function timelineForest(
  ctx: Pick<SolumContext, "db" | "memoryHub">,
  gate: ForestGate,
  { limit, keep = "newest", ...options }: { since?: string; until?: string; subject?: string; limit?: number; keep?: typeof TIMELINE_KEEP[number]; signal?: AbortSignal } = {},
): Promise<ForestTimelineResult> {
  let incomplete = false;
  // Only with access to all pages can the memory cut the list itself. Otherwise what the agent may not see would take up places.
  const cut = limit !== undefined && keep === "newest" && gate.grant.scope.kind === "all" && { newest: true, limit: limit + 1, onIncomplete: () => { incomplete = true; } };
  const all = await ctx.memoryHub.timeline({ ...options, ...cut });
  const closed = forestClosedReason(gate.store, gate.agent);
  if (closed) return { ok: false, reason: closed };
  // Stable, so that the entries of one day stay as the memory has them.
  const found = all.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  // A subject is words of the agent, as in a search, so then nothing says that something stays here.
  const seen = new Map<string, string | undefined>(), entries: MemoryTimelineEntry[] = [], view = new AgentView(ctx.db), said = () => options.subject === undefined ? view.said : {};
  // To read a page of a connected forest starts its program, and there can be very many entries. There only the entries themselves are looked at.
  const pages = (await ctx.memoryHub.status()).readOnly ? new Map(found.map(({ path }) => [path, undefined])) : seen;
  const allowed = async (part: MemoryTimelineEntry[]) => withoutKeptBack(ctx, view, await filterForestPages(ctx, gate, part, seen), pages, () => undefined);
  if (limit === undefined) return { ok: true, entries: await allowed(found), ...said() };
  for (let at = 0; at < found.length && entries.length <= limit; at += AT_ONCE) {
    const part = keep === "oldest" ? found.slice(at, at + AT_ONCE) : found.slice(Math.max(0, found.length - at - AT_ONCE), found.length - at), kept = await allowed(part);
    if (keep === "oldest") entries.push(...kept);
    else entries.unshift(...kept);
  }
  const more = entries.length > limit, some = incomplete ? "The memory took too long to give all of them, so some can be missing." : "";
  const others = keep === "oldest" ? `These are the oldest entries, ${limit} at most. There are newer ones: ask with a later since, or without keep for the newest.` : `These are the newest entries, ${limit} at most. There are older ones: ask with an earlier until, or with keep "oldest".`;
  const note = [more ? others : "", some].filter(Boolean).join(" ");
  return { ok: true, entries: keep === "oldest" ? entries.slice(0, limit) : entries.slice(Math.max(0, entries.length - limit)), ...(note && { note }), ...said() };
}

/** What the permission log says of a decision: only these words, never a page path or its content. */
export type ForestOutcome = "granted" | "no grant" | "revoked" | "disabled" | "expired" | "outside scope" | "invalid path" | "read-only grant" | "unnamed agent" | "no inbox token" | "no key" | "permission changed" | "kept back";

/** Where the request came in: over MCP, or through the agent inbox (the remote path, under the inbox token). */
export type ForestReadWay = "mcp_http" | "mcp_stdio" | "inbox";

export type ForestProposeCheck = { ok: true; path: string } | { ok: false; reason: string; outcome: ForestOutcome };

/**
 * Whether the grant lets the agent propose a change to this page right now (#524). Fail-closed: the path is cleaned
 * first (and the cleaned path is the one to write), the grant is read from the database again and must be active and
 * in `propose` mode, and the page must lie inside its scope. Every other scope is decided by path alone; a
 * `tags` scope is decided by the front matter tags of the page as it would be after the change (the page now with an
 * append applied, or the content given for a replace or a new page), so the page is read only for that.
 */
export async function checkForestPropose(
  ctx: Pick<SolumContext, "db" | "memoryHub">,
  gate: ForestGate,
  path: string,
  content: string,
  mode: "append" | "replace",
): Promise<ForestProposeCheck> {
  let clean: string;
  try { clean = cleanForestPagePath(path); } catch (error) { return { ok: false, reason: `Invalid memory page path: ${(error as Error).message}`, outcome: "invalid path" }; }
  const { store, agent } = gate;
  const state = store.accessState(agent.id);
  if (!state.active) return { ok: false, reason: closedReason(agent, state.state), outcome: state.state === "missing" ? "no grant" : state.state };
  if (state.grant.mode !== "propose") return { ok: false, reason: `Agent ${agent.id} may only read Memory Forest pages, not propose changes.`, outcome: "read-only grant" };
  let page = pageAt(ctx, clean);
  if (content.includes(KEPT_BACK)) return { ok: false, reason: `Leave out the line “${KEPT_BACK}”. It is no part of the page.`, outcome: "kept back" };
  // The agent does not know the lines that are kept from it, so they would be gone. Looked at only for a page that it may read.
  if (mode === "replace" && store.authorize(agent.id, page).allowed) {
    const old = await ctx.memoryHub.read(clean).catch((error: NodeJS.ErrnoException) => { if (error.code !== "ENOENT") throw error; });
    const view = new AgentView(ctx.db);
    if (old && (view.has(clean) || view.held(old.content).size)) return { ok: false, reason: "The user keeps a part of this page from agents, so an agent cannot replace all of it. Append to it instead.", outcome: "kept back" };
  }
  if (state.grant.scope.kind === "tags") {
    let before: string | undefined;
    if (mode === "append") {
      try { before = (await ctx.memoryHub.read(clean)).content; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    page = { path: clean, content: before === undefined ? content : before + (before.endsWith("\n") ? "" : "\n") + content };
  }
  const decision = store.authorize(agent.id, page, "propose");
  if (!decision.allowed) {
    // authorize reads the database again: a revoke, switch-off or expiry since the line above is what refused it.
    const after = store.accessState(agent.id);
    if (!after.active) return { ok: false, reason: decision.reason, outcome: after.state === "missing" ? "no grant" : after.state };
    return { ok: false, reason: decision.reason, outcome: after.grant.mode !== "propose" ? "read-only grant" : "outside scope" };
  }
  return { ok: true, path: clean };
}

/**
 * Writes one Memory Forest decision (a read, or a propose) for an agent to the permission log (`What you have allowed`)
 * and to the security audit: the agent, the tool, the decision, the grant's scope and, for a proposal, its id.
 * Never the page, its path or its content. A log that cannot be written is no error for the agent, which would only
 * try again (the same as `note`).
 */
export function auditForestRead(
  ctx: Pick<SolumContext, "db">, by: ForestReadWay, agentId: string, tool: string, allowed: boolean, outcome: ForestOutcome, scope?: string,
  proposalId?: string,
): void {
  const line = (text: string, max: number) => text.replace(/\p{C}/gu, " ").slice(0, max);
  const id = line(agentId, 100), name = line(tool, 100), words = scope === undefined ? undefined : line(scope, 300);
  const pid = proposalId === undefined ? undefined : line(proposalId, 100);
  const reason = `Memory Forest ${name} ${allowed ? "allowed" : "refused"} for agent ${id}: ${outcome}${pid === undefined ? "" : `, proposal ${pid}`}${words === undefined ? "" : `, scope ${words}`}.`;
  try {
    new PermissionStore(ctx.db).noteForestRead(allowed ? "used" : "denied", id, {
      tool: name, ...(words !== undefined && { scope: words }), reason, by: by as PermissionActor,
    });
  } catch (error) {
    console.error(`The log of permissions could not be written: ${(error as Error).message}`);
  }
  try {
    ctx.db.recordAudit({
      allowed, reason: line(reason, 500), provenance: "agent_service", action: "agent_service_call", target: name, actor: by,
      summary: line(reason, 500), checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error(`The audit log could not be written: ${(error as Error).message}`);
  }
}
