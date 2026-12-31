import { once } from "node:events";
import { createServer } from "node:net";

/**
 * For tests. A port for a program that is started next. The ones that a system gives when asked for any (from 32768 on Linux, from 49152
 * on macOS and Windows) are also what it takes for every connection of the other tests that run meanwhile, so one of those can be gone
 * again before the program has begun. This one comes from below them.
 */
export async function freePort() {
  for (let tries = 0; ; tries++) {
    const port = 20_000 + Math.floor(Math.random() * 10_000), server = createServer();
    try {
      server.listen(port, "127.0.0.1");
      await once(server, "listening");
    } catch (error) {
      if (tries < 50) continue;
      throw error;
    }
    await new Promise((done) => server.close(done));
    return port;
  }
}
