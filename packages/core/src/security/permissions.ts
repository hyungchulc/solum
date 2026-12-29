import type { SolumText } from "../texts.js";
import type { PermissionLevel } from "./permissionLog.js";

/**
 * What can reach beyond the workspace or act, one kind for each switch. The app says in the language of the user what each one
 * may do. What only this window or this computer knows, such as system notifications, is not here.
 */
export type PermissionKind =
  | "mcp-server" | "mcp-tool" | "agents" | "agents-write" | "agents-http" | "channel" | "folder" | "plugin" | "forest" | "models" | "capture" | "backup";

/** One thing that is allowed now, read from the feature itself. */
export interface Permission {
  id: string;
  kind: PermissionKind;
  /** As the user or a brand calls it. Empty when the kind says it all. */
  name: string;
  level: PermissionLevel;
  /** Where it goes or is: an address, a program or a folder. */
  place?: string;
  /** Of a tool: the id of its server, and what the user saw. `description` is by the server. */
  server?: string;
  digest?: string;
  tool?: string;
  description?: string;
  readOnly?: boolean;
  outside?: true;
  /** Of a server: how many of its tools are not allowed. */
  toolsOff?: number;
  /** Names only. */
  secrets?: string[];
  /** Who can write and read in a chat. */
  people?: string[];
  /** Which chats a forest gets. */
  chats?: "all" | "asked" | "none";
  /** The models that get messages by default, by id, and whether Auto picks among them. */
  models?: string[];
  auto?: boolean;
  encrypted?: boolean;
  /** The memory that is in use. Without it, Solum goes back to its own. */
  inUse?: boolean;
  /** It did not answer the last time. Taking it back works all the same. */
  away?: true;
  /** Since when it is as it is now. With `before`, it was like that already when the record began. */
  since?: string;
  before?: true;
  /** Whether Solum writes down when it is used, and the last use that is still in the record. */
  tracked: boolean;
  lastUsed?: string;
}

export interface PermissionList {
  permissions: Permission[];
  /** When Solum began to write down what is allowed and used. */
  recordedSince: string;
  /** The last search of the web that is still in the list of what was sent. There is no standing permission for one. */
  webSearchedAt?: string;
}

/** One that could not be taken back never keeps the others from it. */
export interface TakenBack extends PermissionList {
  failed: { id: string; error: string; text?: SolumText }[];
}
