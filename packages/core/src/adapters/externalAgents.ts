import { randomUUID } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { told } from "../texts.js";
import { parseMcpEndpoint, type McpServerCheck } from "./mcpClient.js";

/**
 * External agent services that the user has connected to Solum over MCP, and what the last read-only check saw of each.
 *
 * The address never holds a user name or password, and no credential is stored here. A check is the same handshake as
 * `checkMcpServer`: it calls no tool, sends nothing of the workspace and is only kept so the Connections view can show
 * who answered, how fast and what they offer after a restart.
 */
export interface ExternalAgentConnection {
  id: string;
  name: string;
  /** The saved address, without credentials. */
  endpoint: string;
  createdAt: string;
  /** The last read-only handshake and when it was made. Null until the server has been checked. */
  check: (McpServerCheck & { checkedAt: string }) | null;
}

export const EXTERNAL_AGENTS_SCHEMA = `
CREATE TABLE IF NOT EXISTS external_agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  last_check TEXT
);
`;

const NAME_MOST = 80;

function cleanName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name || name.length > NAME_MOST) {
    throw told(TypeError, "An external agent service needs a name of at most {count} characters.", { count: NAME_MOST });
  }
  return name;
}

type Row = Record<string, unknown>;

export class ExternalAgentConnections {
  constructor(private readonly db: OneDb) {
    db.sqlite.exec(EXTERNAL_AGENTS_SCHEMA);
  }

  /** Oldest first. */
  list(): ExternalAgentConnection[] {
    return (this.db.sqlite.prepare("SELECT * FROM external_agents ORDER BY created_at, rowid").all() as Row[]).map((row) => this.read(row));
  }

  get(id: string): ExternalAgentConnection | null {
    const row = this.db.sqlite.prepare("SELECT * FROM external_agents WHERE id = ?").get(id) as Row | undefined;
    return row ? this.read(row) : null;
  }

  /** A new server. One address is connected once, so every check has one place to go. */
  add(name: string, rawEndpoint: string, now = new Date()): ExternalAgentConnection {
    const endpoint = parseMcpEndpoint(rawEndpoint).href;
    const clean = cleanName(name);
    if (this.db.sqlite.prepare("SELECT 1 FROM external_agents WHERE endpoint = ?").get(endpoint)) {
      throw told(TypeError, "An external agent service at this address is connected already.");
    }
    const id = randomUUID();
    this.db.sqlite.prepare("INSERT INTO external_agents (id, name, endpoint, created_at, last_check) VALUES (?, ?, ?, ?, NULL)")
      .run(id, clean, endpoint, now.toISOString());
    return this.get(id)!;
  }

  /** Only the name. The address cannot change here: another server is another connection. */
  rename(id: string, name: string): ExternalAgentConnection {
    this.find(id);
    this.db.sqlite.prepare("UPDATE external_agents SET name = ? WHERE id = ?").run(cleanName(name), id);
    return this.get(id)!;
  }

  remove(id: string): boolean {
    return this.db.sqlite.prepare("DELETE FROM external_agents WHERE id = ?").run(id).changes > 0;
  }

  /** Keeps what a read-only check saw of the server, and when. */
  recordCheck(id: string, check: McpServerCheck, now = new Date()): ExternalAgentConnection {
    this.find(id);
    this.db.sqlite.prepare("UPDATE external_agents SET last_check = ? WHERE id = ?").run(JSON.stringify({ ...check, checkedAt: now.toISOString() }), id);
    return this.get(id)!;
  }

  private find(id: string): ExternalAgentConnection {
    const agent = this.get(id);
    if (!agent) throw told(TypeError, "This external agent service is not connected.");
    return agent;
  }

  private read(row: Row): ExternalAgentConnection {
    return {
      id: row.id as string,
      name: row.name as string,
      endpoint: row.endpoint as string,
      createdAt: row.created_at as string,
      check: row.last_check === null ? null : JSON.parse(row.last_check as string) as ExternalAgentConnection["check"],
    };
  }
}
