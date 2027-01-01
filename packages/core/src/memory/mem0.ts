import { randomUUID } from "node:crypto";
import { MEM0_PLUGIN, mem0Connection } from "../pluginSource.js";
import { Credentials } from "../security/credentials.js";

export interface Mem0Server { address: string; user: string; key?: string }
const credentials = (workspace: string) => new Credentials(workspace, "credentials-memory");

/** Bind the destination to its secret. Settings, backups and plugin paths only get the opaque reference. */
export async function saveMem0Server(workspace: string, server: Mem0Server): Promise<string> {
  const id = randomUUID().replaceAll("-", "");
  await credentials(workspace).add(id, JSON.stringify(server));
  return `${MEM0_PLUGIN}#${id}`;
}

export async function readMem0Server(workspace: string, id: string): Promise<Mem0Server> {
  const stored = await credentials(workspace).get(id);
  if (stored) {
    try {
      const server = JSON.parse(stored) as Mem0Server;
      if (typeof server?.address === "string" && typeof server.user === "string") return server;
    } catch { /* JSON.parse errors can include the key. */ }
  }
  throw new Error("Connect Mem0 again on this computer.");
}

export async function forgetMem0Server(workspace: string, source: string): Promise<void> {
  const id = mem0Connection(source);
  if (id) await credentials(workspace).forget(id);
}
