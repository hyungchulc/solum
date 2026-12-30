#!/usr/bin/env node
import { createInterface } from "node:readline";
import { createSolumContext } from "./app.js";
import { handleMcpRequest, mcpParseError } from "./mcp.js";

// stdout carries protocol messages only; diagnostics go to stderr.
const ctx = await createSolumContext(), caller = {};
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
