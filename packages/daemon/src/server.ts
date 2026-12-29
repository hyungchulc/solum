#!/usr/bin/env node
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { startChannels, startChatQueue, startSync, startScheduler } from "@solum/core";
import { createSolumContext, createSolumServer, isTrustedLocalHttpRequest, type SolumContext } from "./app.js";
import { acquireDaemonWorkspace } from "./daemonOwnership.js";
import { allowManagedHttp, announceManagedReady, readManagedLaunch, type ManagedLaunch } from "./managedLaunch.js";
import { withProgramFolders } from "./programFolders.js";

const port = Number(process.env.SOLUM_PORT) || 47821;
// Own the port before constructing a database, applying a restore, loading
// plugins, creating directories or otherwise touching a workspace.
let managed: ManagedLaunch | undefined;
const starting: http.RequestListener = (req, res) => {
  if (!allowManagedHttp(req, res, managed?.verifyHttpToken)) return;
  if (managed && !isTrustedLocalHttpRequest(req)) {
    res.writeHead(403, { "Content-Type": "application/json", "Connection": "close" });
    res.end('{"error":"Only Solum and local programs may use this server."}');
    return;
  }
  res.writeHead(503, { "Content-Type": "application/json", "Connection": "close" });
  res.end('{"error":"Solum is starting."}');
};
const server = http.createServer(starting);
let ctx: SolumContext | undefined;
let release: (() => void) | undefined;
let stopScheduler = async () => {};
let stopChannels = async () => {};
let stopChatQueue = async () => {};
let stopSync = async () => {};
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
  ctx?.appPlugins.close();
  // Stop accepting/writing new work. Keep the lease until existing work is
  // drained and the database is closed; a crash releases it automatically.
  const stopped = Promise.all([stopScheduler(), stopChannels(), stopChatQueue(), stopSync(), ctx?.repriseImport.close(), ctx?.dataExport.close(), ctx?.mcpServers.close(), ctx?.inboxServer.close(), ctx?.deviceServer.close(), ctx?.funnel.stop()]);
  // Only the port of a public address makes it wait for longer: the next program there would get what agents send.
  const late = () => { if (!ctx?.inboxServer.mustStay) exitDaemon(1); clearTimeout(deadline); deadline = setTimeout(late, 200); };
  let deadline = setTimeout(late, 3000);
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
      late();
    }
  });
  server.closeIdleConnections();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

try {
  managed = await readManagedLaunch();
  // The app gives a short PATH, without what a version manager such as nvm adds in a terminal. Models, tools and `forest` are searched there.
  if (managed) process.env.PATH = withProgramFolders(process.env.PATH, os.homedir());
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
    createSolumServer(ctx, server, managed?.verifyHttpToken);
    // The listener was bound before the context. A production port is fixed;
    // do not announce readiness until the actual context and handler exist.
    // A workspace that waits for the owner's recovery choice has no scheduler, channel, chat queue or inbox server to start.
    if (!ctx.recoveryOnly) {
      stopScheduler = startScheduler(ctx.scheduler, async () => {
        await ctx!.db.scrubbing;
        await ctx!.followSettings();
        return ctx!.memoryHub.unavailableDir() ? null : ctx!.memoryHub;
      });
      stopChannels = startChannels(ctx.channels);
      stopChatQueue = startChatQueue(ctx.chatQueue);
      stopSync = startSync(ctx.sync);
      // Only when the user has opened it.
      // The door for devices comes second, so it cannot take a port that a public address of the inbox still leads to.
      const inboxStarted = ctx.inboxServer.start().catch((error: Error) => console.error(error));
      void inboxStarted.then(() => ctx!.funnel.resume()).catch((error: Error) => console.error(error));
      void inboxStarted.then(() => ctx!.deviceServer.start());
    }
    server.on("error", (error) => {
      console.error(`Solum daemon error: ${error.message}`);
      shutdown();
    });
    ready = true;
    if (managed) announceManagedReady(managed.digest, ctx.port);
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
