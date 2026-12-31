import {
  assertExecutionAllowed, FOREST_GRANT_MODES, FOREST_GRANT_SCOPES, FOREST_LAYERS, ForestReadGrants, layerOfPath, scopeValues, tagKey, tagsOfPage,
  type ForestGrantMode, type ForestGrantScope, type MemoryLayer, type ForestPrompt, type ForestReadGrant, type OneDb,
} from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import { InputError, optString, type Input } from "./validate.js";

/**
 * The daemon's part of the per-agent Memory Forest read permission (#524): the app lists the grants and the one-time
 * prompts, gives the user's explicit yes for one agent (scope, mode, expiry), switches a grant off and on, revokes it
 * at once, and answers or re-opens an agent's prompt. The store and the enforcement rule are `ForestReadGrants`; this
 * module reads and changes it for the user only. The MCP memory tools and the inbox check the same store on every read,
 * and a yes counts only on the device where it was given.
 */

const UI_ACTOR = "desktop_ui";

interface GrantCall {
  ctx: SolumContext;
  params: string[];
  body: Input;
  /** The request has the header `X-Solum-Request: 1`. */
  asked: boolean;
  /** The packaged app started this daemon, so requests come over its verified transport only. */
  managed?: boolean;
  /** Over that transport, with the header, and for exactly this workspace. */
  taskAuthorized?: boolean;
}

/**
 * Only the user says what an agent may read. A page of another website cannot send the header, and no tool over MCP or
 * the inbox leads here. In the packaged app the request also needs the credential of this start and this very workspace.
 * Started by hand, solumd has no such credential, and a program of the user can send the header (docs/security.md).
 */
const byOwner = <T>(change: (call: GrantCall) => T) => (call: GrantCall): T => {
  if (!call.asked) throw new HttpError(403, "This changes what an agent may read, so the request needs the header X-Solum-Request: 1.");
  if (call.managed && !call.taskAuthorized) throw new HttpError(403, "Authenticated workspace request required.");
  return change(call);
};

/** One store per workspace database. The store keeps no cache: every decision still reads the row as it is now. */
const stores = new WeakMap<OneDb, ForestReadGrants>();
export function forestGrantsOf(db: OneDb): ForestReadGrants {
  let store = stores.get(db);
  if (!store) { store = new ForestReadGrants(db); stores.set(db, store); }
  return store;
}

/** The agent of an inbox token, or one of this computer with its key. Any other id is only what a program over MCP calls itself. */
type ViaInbox = { viaInbox?: true; onThisComputer?: true };
export interface ForestGrantStatus {
  grants: (ForestReadGrant & ViaInbox)[];
  prompts: (ForestPrompt & ViaInbox)[];
}

/** Every grant in whatever state it is, and every prompt that was recorded, newest first. */
export function forestGrantStatus(ctx: SolumContext): ForestGrantStatus {
  const store = forestGrantsOf(ctx.db), inbox = new Set(ctx.inbox.agents().map(({ id }) => id)), local = new Set(ctx.localAgents.list().map(({ id }) => id));
  const marked = <T extends { agentId: string }>(row: T): T & ViaInbox => inbox.has(row.agentId) ? { ...row, viaInbox: true } : local.has(row.agentId) ? { ...row, onThisComputer: true } : row;
  return { grants: store.list().map(marked), prompts: store.listPrompts().map(marked) };
}

/** Every change here is the user's own, so it goes into the audit log before it is made. Nothing of a page is in it. */
function authorize(ctx: SolumContext, target: string) {
  assertExecutionAllowed(
    { action: "settings_change", target, provenance: "user_direct", actor: UI_ACTOR },
    (decision) => ctx.db.recordAudit({ ...decision, actor: UI_ACTOR }),
  );
}

/** What the user sees as the agent: the name it is known by, or its id when it has none. One readable line. */
const labelOf = (name: string | undefined, id: string) => (name ?? "").replace(/\p{C}/gu, "").replace(/\s+/g, " ").trim().slice(0, 100) || id;

const SCOPE_WORDS_MAX = 300;
/** The scope in one line for the screen and the log: `all pages`, `folders 02-ltm, 03-mtm`, `tags x`, `layers ltm`. Never page content. */
export function scopeWords(scope: ForestGrantScope): string {
  if (scope.kind === "all") return "all pages";
  const values = scopeValues(scope);
  const shown = values.slice(0, 5).join(", ") + (values.length > 5 ? `, and ${values.length - 5} more` : "");
  return `${scope.kind} ${shown}`.slice(0, SCOPE_WORDS_MAX);
}

/** `{ kind: "all" }`, or `folders`, `tags` or `layers` with a list of that name. The store cleans and narrows each value. */
function scopeOf(body: Input): ForestGrantScope {
  const raw = body.scope;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new InputError("scope must be an object: { kind: \"all\" }, { kind: \"folders\", folders: [...] }, { kind: \"tags\", tags: [...] } or { kind: \"layers\", layers: [...] }.");
  }
  const kind = (raw as { kind?: unknown }).kind;
  if (kind === "all") return { kind: "all" };
  if (kind === "folders" || kind === "tags" || kind === "layers") {
    const values = (raw as Record<string, unknown>)[kind];
    if (!Array.isArray(values) || values.length === 0 || !values.every((value) => typeof value === "string")) {
      throw new InputError(`scope.${kind} must be a non-empty list of strings.`);
    }
    return { kind, [kind]: values } as ForestGrantScope;
  }
  throw new InputError(`scope.kind must be one of: ${FOREST_GRANT_SCOPES.join(", ")}.`);
}

/** Whether an expiry that is on the row has already passed (a corrupt expiry counts as passed, as in the store). */
function expired(grant: ForestReadGrant): boolean {
  if (!grant.expiresAt) return false;
  const until = Date.parse(grant.expiresAt);
  return !Number.isFinite(until) || until <= Date.now();
}

/**
 * The user's explicit yes for one agent: enabled at once, for the scope, mode (read-only by default) and optional
 * expiry given. A new yes replaces the earlier grant of that agent, also after a revoke, and clears its prompt.
 */
export const grantForestRead = byOwner(({ ctx, params, body }) => {
  const agentId = params[0] ?? "", scope = scopeOf(body), mode = optString(body, "mode"), agentName = optString(body, "agentName");
  if (mode !== undefined && !(FOREST_GRANT_MODES as readonly string[]).includes(mode)) {
    throw new InputError(`mode must be one of: ${FOREST_GRANT_MODES.join(", ")}.`);
  }
  const expiresAt = body.expiresAt === null ? null : optString(body, "expiresAt"), store = forestGrantsOf(ctx.db);
  // Reads any earlier grant and pending request, and refuses an invalid agent id before anything is audited. The name
  // the agent gave when it asked is kept unless this yes names it differently.
  const earlier = store.get(agentId), asked = store.promptOf(agentId), name = agentName ?? asked?.agentName;
  authorize(ctx, `let the agent ${labelOf(name ?? earlier?.agentName, earlier?.agentId ?? agentId)} read Memory Forest: ${scopeWords(scope)}, ${mode ?? "read-only"}`);
  const grant = store.grant(agentId, {
    scope,
    ...(mode !== undefined && { mode: mode as ForestGrantMode }),
    ...(expiresAt !== undefined && { expiresAt }),
    ...(name !== undefined && { agentName: name }),
  });
  return { grant, ...forestGrantStatus(ctx) };
});

/** Switches an existing grant off at once, keeping its scope. The agent's next read is refused. */
export const disableForestRead = byOwner(({ ctx, params }) => {
  const store = forestGrantsOf(ctx.db), grant = store.get(params[0] ?? "");
  if (!grant) throw new HttpError(404, "Memory Forest permission not found for this agent.");
  authorize(ctx, `switch off the Memory Forest permission of agent ${labelOf(grant.agentName, grant.agentId)}`);
  store.disable(grant.agentId);
  return forestGrantStatus(ctx);
});

/** Switches an existing grant back on, with `seen` only as it was after that change of it. A revoked or expired grant needs a new explicit yes instead. */
export const enableForestRead = byOwner(({ ctx, params, body }) => {
  const store = forestGrantsOf(ctx.db), grant = store.get(params[0] ?? "");
  if (!grant) throw new HttpError(404, "Memory Forest permission not found for this agent.");
  const label = labelOf(grant.agentName, grant.agentId), seen = optString(body, "seen");
  if (seen !== undefined && seen !== grant.updatedAt) throw new HttpError(409, "Stale permission: it was changed since you looked at it, so it was not switched on. Look at it again.");
  if (grant.revokedAt) throw new HttpError(409, `The Memory Forest permission of agent ${label} was revoked. Grant it again to let the agent read.`);
  if (expired(grant)) throw new HttpError(409, `The Memory Forest permission of agent ${label} has expired. Grant it again to let the agent read.`);
  authorize(ctx, `switch on the Memory Forest permission of agent ${label}`);
  if (!store.enable(grant.agentId)) throw new HttpError(409, `The Memory Forest permission of agent ${label} cannot be switched on any more. Grant it again to let the agent read.`);
  return forestGrantStatus(ctx);
});

/** Revokes the agent's grant for good: the next read is refused and it cannot be switched on again. */
export const revokeForestRead = byOwner(({ ctx, params }) => {
  const store = forestGrantsOf(ctx.db), grant = store.get(params[0] ?? "");
  if (!grant) throw new HttpError(404, "Memory Forest permission not found for this agent.");
  if (grant.revokedAt) return { revoked: false, ...forestGrantStatus(ctx) };
  authorize(ctx, `revoke the Memory Forest permission of agent ${labelOf(grant.agentName, grant.agentId)}`);
  return { revoked: store.revoke(grant.agentId), ...forestGrantStatus(ctx) };
});

/** Revokes every grant that is not revoked yet, and says how many there were. */
export const revokeAllForestReads = byOwner(({ ctx }) => {
  const store = forestGrantsOf(ctx.db);
  authorize(ctx, "revoke the Memory Forest permission of every agent");
  return { revoked: store.revokeAll(), ...forestGrantStatus(ctx) };
});

/**
 * The user said no to an agent's request: it stays closed (any grant it had is revoked) and the agent is not asked
 * again until the user re-opens it or grants it explicitly.
 */
export const declineForestRead = byOwner(({ ctx, params, body }) => {
  const store = forestGrantsOf(ctx.db), prompt = store.promptOf(params[0] ?? ""), grant = store.get(params[0] ?? "");
  if (!prompt && !grant) throw new HttpError(404, "No Memory Forest request from this agent.");
  const agentId = prompt?.agentId ?? grant!.agentId, agentName = prompt?.agentName ?? grant?.agentName ?? optString(body, "agentName");
  authorize(ctx, `decline the Memory Forest read request of agent ${labelOf(agentName, agentId)}`);
  const declined = store.declinePrompt(agentId, { ...(agentName !== undefined && { agentName }) });
  return { prompt: declined, ...forestGrantStatus(ctx) };
});

/** Lets the one-time prompt be shown again for an agent the user declined: the agent asks once more. */
export const reopenForestRead = byOwner(({ ctx, params }) => {
  const store = forestGrantsOf(ctx.db), prompt = store.promptOf(params[0] ?? "");
  if (!prompt) return { reopened: false, ...forestGrantStatus(ctx) };
  authorize(ctx, `ask the agent ${labelOf(prompt.agentName, prompt.agentId)} for Memory Forest access again`);
  return { reopened: store.reopenPrompt(prompt.agentId), ...forestGrantStatus(ctx) };
});

/** What the user can choose from. More than that nobody looks through, and the list says so. */
const CHOICES = 200, READ_AT_ONCE = 16, MOST_READ = 2_000;
export interface ForestChoices { folders: string[]; tags: string[]; layers: MemoryLayer[]; /** There can be more folders or tags than are listed. */ more?: true; /** This memory gives out no list of its pages. */ unlisted?: true }

/**
 * The folders, tags and layers that the memory in use has now, for the form of a permission. Each folder also stands for those above
 * it. The tags are in the pages, so these are read, up to a number. For the user's own screen alone: no agent gets this.
 */
export async function forestChoices({ ctx, signal }: Pick<GrantCall, "ctx"> & { signal: AbortSignal }): Promise<ForestChoices> {
  await ctx.followSettings();
  const { memoryHub } = ctx, adapter = memoryHub.active, instance = memoryHub.instance(), kind = memoryHub.activeKind;
  // A connected Agent Memory Forest names only its layers.
  if (!adapter.outlines && adapter.searchesPart === false) return { folders: [], tags: [], layers: FOREST_LAYERS.filter((layer) => layer !== "wiki"), unlisted: true };
  const paths = (await (adapter.outlines?.() ?? adapter.exportEntries())).map(({ path }) => path).sort((a, b) => a.localeCompare(b));
  const folders = new Set(paths.flatMap((path) => { const parts = path.split("/").slice(0, -1); return parts.map((_, index) => parts.slice(0, index + 1).join("/")); }));
  const tags = new Map<string, string>(), layers = new Set(paths.map((path) => layerOfPath(kind, path)));
  for (let i = 0; i < Math.min(paths.length, MOST_READ) && !signal.aborted; i += READ_AT_ONCE) {
    // One that cannot be read now has no tags to offer.
    for (const content of await Promise.all(paths.slice(i, i + READ_AT_ONCE).map((path) => memoryHub.read(path).then((page) => page.content, () => "")))) for (const tag of tagsOfPage(content)) if (!tags.has(tagKey(tag))) tags.set(tagKey(tag), tag);
  }
  if (memoryHub.instance() !== instance) throw new HttpError(409, "Stale list: the memory connection changed. Open the form again.");
  const sorted = (all: Iterable<string>) => [...all].sort((a, b) => a.localeCompare(b));
  return {
    folders: sorted(folders).slice(0, CHOICES), tags: sorted(tags.values()).slice(0, CHOICES), layers: FOREST_LAYERS.filter((layer) => layers.has(layer)),
    ...((folders.size > CHOICES || tags.size > CHOICES || paths.length > MOST_READ) && { more: true }),
  };
}
