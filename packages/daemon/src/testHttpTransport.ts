/** Socket-free HTTP transport for environments that prohibit bind(2).
 * Both sides still use Node's real HTTP parser and the production server handlers.
 */
import http from "node:http";
import type net from "node:net";
import { Duplex } from "node:stream";

class MemorySocket extends Duplex {
  peer!: MemorySocket;
  override _read() {}
  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
    if (!this.peer.destroyed) this.peer.push(chunk);
    callback();
  }
  override _final(callback: (error?: Error | null) => void) { this.peer.push(null); callback(); }
  override _destroy(error: Error | null, callback: (error?: Error | null) => void) {
    if (!this.peer.destroyed) this.peer.destroy();
    callback(error);
  }
  setTimeout() { return this; }
  setNoDelay() { return this; }
  setKeepAlive() { return this; }
}

export function inMemoryHttpAgent(server: http.Server): http.Agent {
  const agent = new http.Agent();
  agent.createConnection = () => {
    const client = new MemorySocket(), accepted = new MemorySocket();
    client.peer = accepted; accepted.peer = client;
    server.emit("connection", accepted);
    return client as unknown as net.Socket;
  };
  return agent;
}
