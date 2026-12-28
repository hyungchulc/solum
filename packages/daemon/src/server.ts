#!/usr/bin/env node
import { createSolumContext, createSolumServer } from "./app.js";

const port = Number(process.env.SOLUM_PORT) || 47821;
const ctx = await createSolumContext({ port });
const server = createSolumServer(ctx);

server.on("error", (error) => {
  console.error(`Solum daemon could not start: ${error.message}`);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  console.log(`Solum daemon listening on http://127.0.0.1:${ctx.port}`);
});

function shutdown() {
  server.close(() => {
    ctx.db.close();
    process.exit(0);
  });
  server.closeIdleConnections();
  setTimeout(() => process.exit(0), 3000).unref();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
