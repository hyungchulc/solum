#!/usr/bin/env node
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import { readAgentKey } from "@solum/core";
import { createSolumContext } from "./app.js";
import { EXECUTION_DENIED, handleMcpRequest, mcpParseError, RpcError } from "./mcp.js";

// stdout carries protocol messages only; diagnostics go to stderr.
const ctx = await createSolumContext(), caller = {};

/** In the app that people install, nobody comes in without a key, as at the address `/mcp`. From the sources, an agent can still say only its name. */
const installed = () => { try { return (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { solumInstalled?: unknown }).solumInstalled === true; } catch { return false; } };
const flag = process.argv.indexOf("--agent"), id = flag < 0 ? undefined : process.argv[flag + 1] ?? "";
if (id !== undefined || installed()) {
  const key = id === undefined ? undefined : readAgentKey(ctx.workspaceDir, id);
  ctx.localAgent = () => {
    const agent = id === undefined ? undefined : ctx.localAgents.admit(id, key);
    if (!agent) throw new RpcError(EXECUTION_DENIED, id === undefined ? "Solum does not know this agent. The user can let it in: Solum, Connections, Agents on this computer." : "The user has taken this agent back in Solum, or has restored a backup since. To let it in again: Solum, Connections, Agents on this computer.");
    return agent;
  };
}
process.stdout.on("error", () => process.exit(0));

const write = (message: unknown) => { process.stdout.write(JSON.stringify(message) + "\n"); };
/** Requests that have no answer yet, by id, so that the client can cancel them. */
const open = new Map<unknown, AbortController>();
const streams = new Set<Promise<void>>();
/** How many lines are read ahead, so that a cancellation is seen while a request before it is still carried out. */
const AHEAD = 100;
let turn = Promise.resolve(), waiting = 0;

async function answer(body: unknown, id: unknown, stop: AbortController) {
  if (!stop.signal.aborted) {
    const response = await handleMcpRequest(body, ctx, "stdio", undefined, { signal: stop.signal, send: write, full: () => process.stdout.writableNeedDrain }, caller);
    // Nothing more is said about a request that was cancelled.
    if (response !== undefined && !stop.signal.aborted) write(response);
  }
  if (open.get(id) === stop) open.delete(id);
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  let body: unknown;
  try { body = JSON.parse(line); } catch { turn = turn.then(() => write(mcpParseError())); continue; }
  const { id, method, params } = (typeof body === "object" && body !== null ? body : {}) as { id?: unknown; method?: unknown; params?: { requestId?: unknown } | null };
  if (method === "notifications/cancelled" && id === undefined) {
    open.get(params?.requestId)?.abort();
    continue;
  }
  const stop = new AbortController();
  // The first one with an id keeps it.
  if (id !== undefined && !open.has(id)) open.set(id, stop);
  if (method === "subscriptions/listen") {
    // It stays open, so the others do not wait for it.
    const stream = answer(body, id, stop).finally(() => streams.delete(stream));
    streams.add(stream);
    continue;
  }
  waiting++;
  turn = turn.then(() => answer(body, id, stop)).catch(console.error).finally(() => { waiting--; });
  if (waiting >= AHEAD) await turn;
}

await turn;
ctx.mcpListeners.close();
await Promise.allSettled(streams);
ctx.db.close();
