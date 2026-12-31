import { createHash } from "node:crypto";
import type http from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import type { ForestReadGrant, MemoryAdapter, PageMark } from "@solum/core";
import type { SolumContext } from "./app.js";
import { auditForestRead, filterForestPages, forestClosedReason, pageAt, type ForestGate, type ForestOutcome } from "./forestAccess.js";
import { assertSwitchedOn, forestDeny, forestGate, INTERNAL_ERROR, INVALID_PARAMS, INVALID_REQUEST, memoryResourceOf, note, RpcError, TOO_MANY_STREAMS, type McpTransport } from "./mcp.js";
import type { Input } from "./validate.js";

/**
 * `http` is for all agents together, because Solum cannot tell one from another there and the name that a client gives itself
 * proves nothing. A program over stdio has one client, so `stdio` is for each.
 */
export const LISTEN_LIMITS = { http: 32, stdio: 8, pages: 100, lookMs: 1_000, beatMs: 15_000, stuckBeats: 4 };
const SUBSCRIPTION_KEY = "io.modelcontextprotocol/subscriptionId";
const AT_ONCE = 16;
const MOVED = "The memory connection changed. List resources again.";

/** The way back to the client of one request, for what goes out before its answer. */
export interface McpOut {
  /** Aborted when the client has gone or has cancelled the request. */
  signal: AbortSignal;
  send(message: object): void;
  /** What was sent has not been taken yet. */
  full(): boolean;
}

interface Listener {
  id: unknown;
  transport: McpTransport;
  out: McpOut;
  /** The memory connection that its pages belong to. */
  instance: string;
  /** Who listens and the Memory Forest grant it was opened under; every look reads the grant again. */
  gate: ForestGate;
  /** Pages by the address that the client gave. */
  pages: Map<string, string>;
  list: boolean;
  /** Since the client was told that it listens. */
  ready: boolean;
  seenPages: Map<string, string | null>;
  seenList?: string;
  /** What has changed and was not said yet: addresses, and null for the list. It cannot grow beyond what was asked for. */
  owed: Set<string | null>;
  end(reason?: string): void;
}

function wishesOf(params: Input) {
  const wanted = params.notifications;
  if (typeof wanted !== "object" || wanted === null || Array.isArray(wanted)) throw new RpcError(INVALID_PARAMS, "notifications must be an object.");
  const { resourceSubscriptions: uris = [], ...lists } = wanted as Input;
  for (const key of ["toolsListChanged", "promptsListChanged", "resourcesListChanged"]) {
    if (lists[key] !== undefined && typeof lists[key] !== "boolean") throw new RpcError(INVALID_PARAMS, `${key} must be true or false.`);
  }
  if (!Array.isArray(uris) || !uris.every((uri) => typeof uri === "string")) throw new RpcError(INVALID_PARAMS, "resourceSubscriptions must be a list of addresses.");
  if (uris.length > LISTEN_LIMITS.pages) throw new RpcError(INVALID_PARAMS, `resourceSubscriptions can have ${LISTEN_LIMITS.pages} addresses at most.`);
  return { list: lists.resourcesListChanged === true, uris: uris as string[] };
}

/** What `resources/list` says of the pages the listener may see (`allow`). */
async function digestOf(adapter: MemoryAdapter, allow?: (path: string) => boolean): Promise<string> {
  const pages = (await adapter.outlines!()).filter(({ path }) => !allow || allow(path)).map(({ path, title, layer }) => JSON.stringify([path, title, layer])).sort();
  return createHash("sha256").update(pages.join("\n")).digest("hex");
}

const PERMISSION_CHANGED = "The Memory Forest permission of this agent changed. List resources again.";
const actorOf = (transport: McpTransport) => (transport === "http" ? "mcp_http" as const : "mcp_stdio" as const);
const grantKey = (grant: ForestReadGrant) => JSON.stringify([grant.updatedAt, grant.scope, grant.mode]);

/** Why a listener may not go on: its grant closed, or its scope was changed. Undefined while it is as it was. */
function changedReason(gate: ForestGate): string | undefined {
  const closed = forestClosedReason(gate.store, gate.agent);
  if (closed) return closed;
  const state = gate.store.accessState(gate.agent.id);
  return state.active && grantKey(state.grant) !== grantKey(gate.grant) ? PERMISSION_CHANGED : undefined;
}

function outcomeOf(gate: ForestGate, reason: string): ForestOutcome {
  if (reason === PERMISSION_CHANGED) return "permission changed";
  const state = gate.store.accessState(gate.agent.id);
  return state.active ? "outside scope" : state.state === "missing" ? "no grant" : state.state;
}

/** A `folders` or `layers` scope sees list changes of its pages only; `all` sees every page. */
const listAllow = (ctx: Pick<SolumContext, "memoryHub">, gate: ForestGate) => (gate.grant.scope.kind === "all" ? undefined : (path: string) => gate.store.authorize(gate.agent.id, pageAt(ctx, path)).allowed);

/** A page that cannot be looked at now is left out. */
async function marksOf(adapter: MemoryAdapter, paths: string[], known: Map<string, PageMark | null>) {
  const marks = new Map<string, PageMark | null>();
  for (let i = 0; i < paths.length; i += AT_ONCE) {
    await Promise.all(paths.slice(i, i + AT_ONCE).map(async (path) => {
      try { marks.set(path, await adapter.markOf!(path, known.get(path))); } catch { /* The next look may. */ }
    }));
  }
  return marks;
}

/**
 * `subscriptions/listen` of MCP 2026-07-28. Pages are files that other programs change too, and settings can be changed by another
 * process on the workspace, so Solum looks, as before every request, and only while somebody listens. One look serves all streams.
 */
export class McpListeners {
  private readonly open = new Set<Listener>();
  private known = new Map<string, PageMark | null>();
  private watching = false;
  private closed = false;

  constructor(private readonly ctx: Pick<SolumContext, "db" | "memoryHub" | "followSettings" | "localAgent">) {}

  /** Resolves to the answer when the stream has ended, whoever ended it. */
  async listen(params: Input, id: unknown, transport: McpTransport, out: McpOut, agentName?: string): Promise<object> {
    const { ctx } = this, { memoryHub } = ctx, { list, uris } = wishesOf(params);
    await ctx.followSettings();
    assertSwitchedOn(ctx, transport);
    if (this.closed) throw new RpcError(INTERNAL_ERROR, "Solum is stopping.");
    const others = [...this.open].filter((one) => one.transport === transport);
    if (transport === "stdio" && others.some((one) => one.id === id)) throw new RpcError(INVALID_REQUEST, "A request with this id is still open.");
    if (others.length >= LISTEN_LIMITS[transport]) throw new RpcError(TOO_MANY_STREAMS, `There are ${LISTEN_LIMITS[transport]} open streams already. Close one first.`);
    const actor = actorOf(transport), gate = forestGate(ctx, actor, { name: agentName }, "subscriptions/listen");

    const instance = memoryHub.instance(), adapter = memoryHub.active;
    const asked = uris.flatMap((uri) => {
      const page = adapter.markOf && memoryResourceOf(uri);
      return page && page.instance === instance ? [[uri, page.path] as const] : [];
    });
    // Only pages the grant covers: by path for all/folders, by the front matter tags for a tags scope.
    const visible = new Set((gate.grant.scope.kind === "tags"
      ? await filterForestPages(ctx, gate, asked.map(([uri, path]) => ({ uri, path }))).then((pages) => pages.map(({ uri }) => uri))
      : asked.filter(([, path]) => gate.store.authorize(gate.agent.id, pageAt(ctx, path)).allowed).map(([uri]) => uri)));
    let end!: () => void;
    const ended = new Promise<void>((resolve) => { end = resolve; });
    const listener: Listener = {
      id, transport, out, instance, gate, list: list && !!adapter.outlines && gate.grant.scope.kind !== "tags", ready: false, seenPages: new Map(), owed: new Set(),
      pages: new Map(asked.filter(([uri]) => visible.has(uri))),
      end: (reason) => {
        if (!this.open.delete(listener)) return;
        if (listener.ready && !out.signal.aborted) this.say(listener, "notifications/cancelled", { requestId: id, ...(reason && { reason }) });
        end();
      },
    };
    // It has its place before anything waits, and the look leaves it alone until it is ready.
    this.open.add(listener);
    const gone = () => listener.end();
    out.signal.addEventListener("abort", gone, { once: true });
    try {
      // Seen before the client is told, so that no change after that is missed.
      const marks = await marksOf(adapter, [...new Set(listener.pages.values())], this.known);
      for (const [uri, path] of listener.pages) {
        const mark = marks.get(path);
        // No page can have this address, so reading it would fail too.
        if (mark === undefined) listener.pages.delete(uri);
        else listener.seenPages.set(path, mark && mark.hash);
      }
      if (listener.list) listener.seenList = await digestOf(adapter, listAllow(ctx, gate));
      assertSwitchedOn(ctx, transport);
      if (memoryHub.instance() !== instance) throw new RpcError(INVALID_PARAMS, MOVED);
      if (this.closed) throw new RpcError(INTERNAL_ERROR, "Solum is stopping.");
      const changed = changedReason(gate);
      if (changed) forestDeny(ctx, actor, gate, "subscriptions/listen", changed, outcomeOf(gate, changed));
      if (!out.signal.aborted) {
        this.say(listener, "notifications/subscriptions/acknowledged", { notifications: {
          ...(listener.list && { resourcesListChanged: true }), ...(listener.pages.size && { resourceSubscriptions: [...listener.pages.keys()] }),
        } });
        listener.ready = true;
        note(ctx, "used", "subscriptions/listen", undefined, transport);
        auditForestRead(ctx, actor, gate.agent.id, "subscriptions/listen", true, "granted", gate.scope);
        void this.watch();
      }
      if (out.signal.aborted) gone();
      await ended;
      return { _meta: { [SUBSCRIPTION_KEY]: id } };
    } finally {
      this.open.delete(listener);
      out.signal.removeEventListener("abort", gone);
    }
  }

  /** Ends every stream, for good. */
  close() {
    this.closed = true;
    for (const listener of this.open) listener.end("Solum is stopping.");
  }

  get size() { return this.open.size; }

  private say({ id, out }: Listener, method: string, params: object = {}) {
    out.send({ jsonrpc: "2.0", method, params: { _meta: { [SUBSCRIPTION_KEY]: id }, ...params } });
  }

  private async watch() {
    if (this.watching) return;
    this.watching = true;
    let looking = false, due = 0, instance = "";
    while (this.open.size) {
      await sleep(LISTEN_LIMITS.lookMs, undefined, { ref: false });
      try { await this.ctx.followSettings(); } catch { /* The memory stays as it was until the next time. */ }
      this.endWithoutRight();
      const began = performance.now(), now = this.ctx.memoryHub.instance();
      // A memory that never answers does not hold up the one after it.
      if (now !== instance) { instance = now; looking = false; due = 0; }
      if (looking || began < due) continue;
      // Not waited for, because a large or slow memory may not keep a stream open that the user has closed.
      looking = true;
      void this.look().catch((error: Error) => console.error(`Changes for agents could not be looked up: ${error.message}`)).finally(() => {
        if (now !== instance) return;
        looking = false;
        // So that looking never takes more than about a tenth of the time.
        due = performance.now() + 10 * (performance.now() - began) - LISTEN_LIMITS.lookMs;
      });
    }
    this.known = new Map();
    this.watching = false;
  }

  private async look() {
    const { memoryHub } = this.ctx;
    const listeners = [...this.open].filter(({ ready }) => ready), adapter = memoryHub.active;
    if (!listeners.length) return;
    // Each stream that is left was opened under this connection, so one adapter is right for all.
    const marks = await marksOf(adapter, [...new Set(listeners.flatMap(({ pages }) => [...pages.values()]))], this.known);
    this.known = marks;
    // The user can have switched agents off or closed a grant meanwhile. Nothing waits from here on.
    this.endWithoutRight();
    // One digest per scope: a listener hears of list changes of the pages its grant covers only.
    const digests = new Map<string, string | null>();
    for (const listener of listeners) {
      if (!this.open.has(listener)) continue;
      const { pages, seenPages, owed, out } = listener;
      if (listener.list) {
        const key = JSON.stringify(listener.gate.grant.scope);
        let list = digests.get(key);
        if (list === undefined) {
          list = await digestOf(adapter, listAllow(this.ctx, listener.gate)).catch(() => null);
          digests.set(key, list);
        }
        if (!this.open.has(listener)) continue;
        if (list !== null && list !== listener.seenList) { listener.seenList = list; owed.add(null); }
      }
      const changed = new Map([...seenPages].flatMap(([path, before]) => {
        const mark = marks.get(path), now = mark && mark.hash;
        return now === undefined || now === before ? [] : [[path, now] as const];
      }));
      for (const [path, now] of changed) seenPages.set(path, now);
      for (const [uri, path] of pages) if (changed.has(path)) owed.add(uri);
      // For a slow reader, what changes meanwhile is joined and waits for the next look.
      if (out.full()) continue;
      for (const uri of owed) {
        if (uri === null) this.say(listener, "notifications/resources/list_changed");
        else this.say(listener, "notifications/resources/updated", { uri });
      }
      owed.clear();
    }
  }

  /** A stream lasts as long as the client could read what it tells of. */
  private endWithoutRight() {
    for (const listener of this.open) {
      if (!listener.ready) continue;
      try {
        assertSwitchedOn(this.ctx, listener.transport);
        if (this.ctx.memoryHub.instance() !== listener.instance) listener.end(MOVED);
        else {
          const changed = changedReason(listener.gate);
          if (changed) {
            auditForestRead(this.ctx, actorOf(listener.transport), listener.gate.agent.id, "subscriptions/listen", false, outcomeOf(listener.gate, changed), listener.gate.scope);
            listener.end(changed);
          }
        }
      } catch (error) {
        listener.end(error instanceof RpcError ? error.message : "Solum cannot read its settings now.");
      }
    }
  }
}

/** One HTTP answer. It becomes an event stream with the first message that goes before the answer. */
export function httpOut(res: http.ServerResponse): McpOut & { finish(answer: unknown): void } {
  const gone = new AbortController();
  let beat: NodeJS.Timeout | undefined, stuck = 0;
  res.on("close", () => { clearInterval(beat); gone.abort(); });
  const event = (message: unknown) => `data: ${JSON.stringify(message)}\n\n`;
  return {
    signal: gone.signal,
    full: () => res.writableNeedDrain,
    send(message) {
      if (gone.signal.aborted) return;
      if (!res.headersSent) {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "X-Accel-Buffering": "no", Connection: "close" });
        beat = setInterval(() => {
          // Whatever is left since the beat before. Windows takes a message of any length at once, and only the beats after it wait.
          stuck = res.writableLength ? stuck + 1 : 0;
          // Nobody reads any more, so it would keep the place of another one.
          if (stuck >= LISTEN_LIMITS.stuckBeats) res.destroy();
          else if (!stuck) res.write(":\n\n");
        }, LISTEN_LIMITS.beatMs).unref();
      }
      res.write(event(message));
    },
    finish(answer) {
      if (gone.signal.aborted) return;
      clearInterval(beat);
      res.end(event(answer));
      // One that does not read may not keep Solum from stopping.
      setTimeout(() => res.destroy(), 2_000).unref();
    },
  };
}
