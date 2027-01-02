import type { DeviceRight } from "../adapters/devices.js";
import type { PluginGap } from "../appPlugins/sdk.js";
import type { ToolReach } from "../models/toolFit.js";
import type { SolumText } from "../texts.js";
import type { PermissionCapability, PermissionLevel, PermissionMode, PermissionSubjectKind } from "./permissions.js";

/**
 * What can reach beyond the workspace or act, one kind for each switch. The app says in the language of the user what each one
 * may do. `rule` is one of the PermissionStore, for whatever has no switch of its own. What only this window or this computer knows,
 * such as system notifications, is not here.
 */
export type PermissionKind =
  | "mcp-server" | "mcp-tool" | "agents" | "agents-write" | "agents-http" | "local-agent" | "inbox" | "inbox-agent" | "devices" | "devices-home" | "device" | "channel" | "folder" | "plugin" | "app-plugin" | "forest" | "cli" | "models" | "capture" | "speech-program" | "meetings" | "backup" | "sync" | "rule";

/** One thing that is allowed now, read from the feature itself. */
export interface Permission {
  id: string;
  /** What was shown here. A take-back sends it back, and is refused when the permission has changed since. */
  revision: string;
  kind: PermissionKind;
  /** As the user or a brand calls it. Empty when the kind says it all. */
  name: string;
  /** Of a rule, `deny` is a refusal. To take that back allows nothing, but it asks again. */
  level: PermissionLevel | PermissionMode;
  /** Where it goes or is: an address, a program or a folder. Of a rule: exactly what it covers. Without what looks like a key. */
  place?: string;
  /** Of a rule: who may do what. */
  subject?: PermissionSubjectKind;
  capability?: PermissionCapability;
  /** Of a tool: the id of its server, and what the user saw. `description` is by the server. */
  server?: string;
  digest?: string;
  tool?: string;
  description?: string;
  readOnly?: boolean;
  outside?: true;
  /** Of a tool that acts: how many exact calls it may run without a question. Any other call asks again. */
  exact?: number;
  /** Of a tool that acts, instead of that: in any message, for anybody or only for these. */
  reach?: ToolReach;
  /** Of a server: how many of its tools are not allowed. */
  toolsOff?: number;
  /** Names only. */
  secrets?: string[];
  /** Who can write and read in a chat. */
  people?: string[];
  /** What a paired device may do, and since when each of it. */
  may?: DeviceRight[];
  maySince?: Partial<Record<DeviceRight, string>>;
  /** Which chats a forest gets. */
  chats?: "all" | "asked" | "none";
  /** The models that get messages by default, by id, and whether Solum picks among them. */
  models?: string[];
  auto?: boolean;
  encrypted?: boolean;
  /** Of an app plugin: what nothing keeps it from, as the user was told before the yes. */
  gaps?: PluginGap[];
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
