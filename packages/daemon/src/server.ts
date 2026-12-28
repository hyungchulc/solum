#!/usr/bin/env node
import { startChannels, startScheduler } from "@solum/core";
import { createSolumContext, createSolumServer } from "./app.js";

const port = Number(process.env.SOLUM_PORT) || 47821;
const ctx = await createSolumContext({ port, finishRestore: true });
const server = createSolumServer(ctx);
let stopScheduler = async () => {};
let stopChannels = async () => {};

server.on("error", (error) => {
  console.error(`Solum daemon could not start: ${error.message}`);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  console.log(`Solum daemon listening on http://127.0.0.1:${ctx.port}`);
  // Only after the port is ours, so a second daemon that fails to start runs nothing.
  stopScheduler = startScheduler(ctx.scheduler, async () => {
    await ctx.followSettings();
    // While the connected folder is away, jobs wait. They would work on the built-in one instead.
    return ctx.memoryHub.unavailableDir() ? null : ctx.memoryHub;
  });
  stopChannels = startChannels(ctx.channels);
});

function shutdown() {
  const stopped = Promise.all([stopScheduler(), stopChannels()]);
  server.close(async () => {
    await stopped;
    ctx.db.close();
    process.exit(0);
  });
  server.closeIdleConnections();
  setTimeout(() => process.exit(0), 3000).unref();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
