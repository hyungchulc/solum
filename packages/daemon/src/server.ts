#!/usr/bin/env node
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { startChannels, startChatQueue, startScheduler } from "@solum/core";
import { createSolumContext, createSolumServer, type SolumContext } from "./app.js";
import { acquireDaemonWorkspace } from "./daemonOwnership.js";
import { announceManagedReady, readManagedLaunch } from "./managedLaunch.js";

const port = Number(process.env.SOLUM_PORT) || 47821;
// Own the port before constructing a database, applying a restore, loading
// plugins, creating directories or otherwise touching a workspace.
const starting: http.RequestListener = (_req, res) => {
  res.writeHead(503, { "Content-Type": "application/json", "Connection": "close" });
  res.end('{"error":"Solum is starting."}');
};
const server = http.createServer(starting);
let ctx: SolumContext | undefined;
let release: (() => void) | undefined;
let stopScheduler = async () => {};
let stopChannels = async () => {};
let stopChatQueue = async () => {};
let stopping = false;
let ready = false;
let shuttingDown = false;
let startupDeadline: ReturnType<typeof setTimeout> | undefined;

// Keep the lease closure (and its database) alive up to process termination.
// Plugin timers, sockets and even exit handlers must not outlive ownership.
function exitDaemon(code: number): never {
  void release;
  process.exit(code);
}

function shutdown() {
  stopping = true;
  if (!ready) {
    // If a plugin or restore hangs during startup, the launcher must not be
    // left with an indefinitely unresponsive child. The restore journal and
    // OS lock survive/release according to their own crash semantics.
    startupDeadline ??= setTimeout(() => exitDaemon(1), 5_000);
    startupDeadline.unref();
    return;
  }
  if (shuttingDown) return;
  clearTimeout(startupDeadline);
  shuttingDown = true;
  // Stop accepting/writing new work. Keep the lease until existing work is
  // drained and the database is closed; a crash releases it automatically.
  const stopped = Promise.all([stopScheduler(), stopChannels(), stopChatQueue(), ctx?.repriseImport.close(), ctx?.mcpServers.close(), ctx?.inboxServer.close()]);
  const deadline = setTimeout(() => exitDaemon(1), 3000);
  deadline.unref();
  server.close(async () => {
    try {
      await stopped;
      // A request that has ended since then can have asked for a new token, and the old one is used up.
      await ctx?.mcpServers.close();
      ctx?.db.close();
      clearTimeout(deadline);
      exitDaemon(0);
    } catch {
      // An uncertain shutdown must not release the lease before exit.
      exitDaemon(1);
    }
  });
  server.closeIdleConnections();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

try {
  const managedDigest = await readManagedLaunch();
  if (stopping) exitDaemon(1);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const workspace = path.resolve(process.env.SOLUM_WORKSPACE_DIR || path.join(os.homedir(), ".solum"));
  if (!stopping) release = await acquireDaemonWorkspace(workspace);
  if (!stopping) ctx = await createSolumContext({ port, finishRestore: true });
  if (!stopping && ctx) {
    server.off("request", starting);
    createSolumServer(ctx, server);
    // The listener was bound before the context. A production port is fixed;
    // do not announce readiness until the actual context and handler exist.
    // A workspace that waits for the owner's recovery choice has no scheduler, channel, chat queue or inbox server to start.
    if (!ctx.recoveryOnly) {
      stopScheduler = startScheduler(ctx.scheduler, async () => {
        await ctx!.followSettings();
        return ctx!.memoryHub.unavailableDir() ? null : ctx!.memoryHub;
      });
      stopChannels = startChannels(ctx.channels);
      stopChatQueue = startChatQueue(ctx.chatQueue);
      // Only when the user has opened it.
      void ctx.inboxServer.start();
    }
    server.on("error", (error) => {
      console.error(`Solum daemon error: ${error.message}`);
      shutdown();
    });
    ready = true;
    if (managedDigest !== undefined) announceManagedReady(managedDigest, ctx.port);
    console.log(`Solum daemon listening on http://127.0.0.1:${ctx.port}`);
  } else {
    ready = true;
    shutdown();
  }
} catch (error) {
  clearTimeout(startupDeadline);
  console.error(`Solum daemon could not start: ${(error as Error).message}`);
  ctx?.db.close();
  if (server.listening) {
    server.close();
    server.closeAllConnections();
  }
  exitDaemon(1);
}
