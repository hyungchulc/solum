import { CONNECTED_DIRS_KEY, PLUGIN_DIRS_KEY } from "../backup/backup.js";
import { ENCRYPTION_KEY } from "../backup/encryption.js";
import { SECURE_SKIPS_KEY } from "../reprise/nativeCaptureWriter.js";
import { GENERATION_KEY } from "../db/workspaceKey.js";
import { FOREST_AGENT_KEY } from "../memory/forestAgent.js";
import { scrubSecrets } from "../security/scrubSecrets.js";

export type Row = Record<string, unknown>;

/** What an attachment is called in the export, by where it is in the workspace. Missing when it is not in it. */
export type FileOf = (relativePath: string) => string | undefined;

interface Kept {
  /** Its name in `data`. */
  file: string;
  /** Columns that go out as they are, that hold JSON, and that are a yes or no. */
  plain?: string;
  json?: string;
  flags?: string;
  /** Written by Solum or a program, never by the user. What looks like a secret is masked. */
  scrubbed?: string;
  /** Columns that go out as something else, under the name that is given here. */
  as?: Record<string, readonly [name: string, value: (value: unknown, file: FileOf) => unknown]>;
  /** Columns that stay behind on purpose. */
  not?: string;
}

const words = (text = "") => text.split(" ").filter(Boolean);
const camel = (name: string) => name.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());

function parsed(value: unknown): unknown {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    // Damaged, and still what is there.
    return value;
  }
}

/** Only where it is. A path or a query can hold a key, and Solum cannot tell. */
function originOf(value: unknown): string | null {
  return typeof value === "string" && URL.canParse(value) ? new URL(value).origin : null;
}

/** The log has the whole address or command of a server that was added. Both can hold a key. */
function auditTarget(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const [added] = /^add the MCP server [^:]*:/.exec(value) ?? [];
  return added ? `${added} …` : scrubSecrets(value);
}

/**
 * What an export of everything has, table by table. Nothing goes out because it is there: a table or a column that nobody has decided
 * about stays behind, the manifest names it, and a test fails.
 */
export const EXPORTED: Record<string, Kept> = {
  records: { file: "records", plain: "id type title body status priority due_at start_at end_at provenance created_at updated_at", json: "tags properties" },
  record_links: { file: "record-links", plain: "part_id whole_id created_at" },
  bookmarks: { file: "bookmarks", plain: "record_id created_at" },
  attachments: {
    file: "attachments", plain: "id record_id name mime_type size_bytes kind uploaded_at",
    as: { relative_path: ["file", (path, file) => file(String(path)) ?? null] },
  },
  record_changes: { file: "record-history", plain: "id record_id at actor action", as: { before: ["before", (value, file) => exported("records", parsed(value) as Row, file)] } },
  trash: {
    file: "trash", plain: "id bookmarked_at deleted_at deleted_by",
    as: {
      record: ["record", (value, file) => exported("records", parsed(value) as Row, file)],
      attachments: ["attachments", (value, file) => (parsed(value) as Row[]).map((row) => exported("attachments", row, file))],
      changes: ["changes", (value, file) => (parsed(value) as Row[]).map((row) => exported("record_changes", row, file))],
    },
  },
  trash_links: { file: "trash-links", plain: "trash_id part_id whole_id created_at" },
  imported_notes: { file: "imported-notes", plain: "record_id identity source", not: "hash" },
  dashboards: { file: "dashboards", plain: "id title description prompt created_at updated_at", json: "widgets", flags: "drawn_by_solum" },
  saved_views: { file: "saved-views", plain: "id name created_at", json: "view", flags: "pinned" },
  saved_searches: { file: "searches", plain: "id query searched_at", json: "filters" },
  saved_search_hits: { file: "search-results", plain: "search_id position record_id score" },
  conversations: { file: "chats", plain: "id title model created_at updated_at imported_from imported_id", flags: "pinned on_device forest" },
  // `forest` only says which forest has a message already, by a number that means nothing outside.
  conversation_turns: { file: "chat-messages", plain: "id conversation_id message reply model_used created_at", json: "routing context files rules web tools", flags: "on_device imported", not: "forest" },
  // The other columns are for the window that records, and one of them lets it go on.
  recordings: { file: "recording-now", plain: "record_id bytes started_at", not: "lane lease attachment_id heard_at" },
  harness_versions: { file: "rules", plain: "id scope text saved_at" },
  project_profiles: { file: "project-profiles", plain: "id name extends_id created_at updated_at", json: "overrides" },
  project_profile_folders: { file: "project-profile-folders", plain: "folder profile_id created_at" },
  scheduler_jobs: { file: "jobs", plain: "id name type schedule owner description last_run_at last_status", flags: "enabled", scrubbed: "last_summary" },
  scheduler_runs: { file: "job-runs", plain: "id job_id job_name job_type owner started_at finished_at status", json: "metrics", scrubbed: "summary" },
  model_usage: {
    file: "usage", plain: "id at model task reason status input_tokens cached_input_tokens output_tokens usage_source cost_usd duration_ms", json: "rules", scrubbed: "error",
  },
  sent_requests: { file: "what-left-this-computer", plain: "id at used_for name task reason characters status usage_id", json: "place parts searched text", flags: "web" },
  security_audit: { file: "audit-log", plain: "id reason provenance action actor checked_at", flags: "allowed", scrubbed: "summary", as: { target: ["target", auditTarget] } },
  // `id` names the file with the password. The others are the state of the connection.
  channel_connections: { file: "messengers", plain: "channel since", json: "chat names", flags: "enabled", as: { url: ["server", originOf] }, not: "id consent cursor" },
  mcp_servers: {
    file: "tool-servers", plain: "name", flags: "enabled",
    as: {
      url: ["server", originOf],
      command: ["program", (value) => (parsed(value) as string[] | null)?.[0] ?? null],
      secrets: ["namesOfSecrets", parsed],
      tools: ["tools", (value) => (parsed(value) as Row[]).map(({ name, mode }) => ({ name, mode }))],
    },
    not: "id secret_file last_check offs",
  },
};

/** The settings have rows of their own kinds, so `exportAll` goes through them by name. */
export const SETTINGS_TABLE = "settings";

/** Rows of it that are no settings and go out in a form of their own. */
export const OTHER_SETTINGS: ReadonlySet<string> = new Set([CONNECTED_DIRS_KEY, PLUGIN_DIRS_KEY, FOREST_AGENT_KEY]);
/** Rows of it that stay behind on purpose: the locked key of backups, which nothing but a passphrase guards, and notes of Solum about itself. */
export const LEFT_SETTINGS: ReadonlySet<string> = new Set([ENCRYPTION_KEY, GENERATION_KEY, "workspace.id", "search.indexVersion", SECURE_SKIPS_KEY]);

/**
 * Tables that stay behind: what Solum makes again by itself, and notes about its own work. None has words of the user that are nowhere else.
 * And what the user has allowed, with its log: a yes counts only here, and a command that was allowed can hold a key.
 */
export const LEFT_TABLES: ReadonlySet<string> = new Set([
  "search_docs", "search_index", "search_pending", "memory_vectors", "deleted_files", "channel_messages", "channel_sent", "notices_seen",
  "scheduler_cursors", "scheduler_seen_memory", "native_capture_policy", "permission_grants", "permission_audit",
]);

/** FTS5 and AUTOINCREMENT have tables of their own. */
export const isInternal = (table: string) => /^(?:sqlite_|search_index_)/.test(table);

/** Every column that somebody has decided about. */
export const decided = ({ plain, json, flags, scrubbed, as = {}, not }: Kept) => new Set([plain, json, flags, scrubbed, not].flatMap(words).concat(Object.keys(as)));

/** One row, or a part of one, as it goes out. */
export function exported(table: string, row: Row, file: FileOf): Row {
  const { plain, json, flags, scrubbed, as = {} } = EXPORTED[table]!;
  const out: Row = {};
  const put = (columns: string | undefined, value: (value: unknown) => unknown) => {
    for (const name of words(columns)) if (Object.hasOwn(row, name)) out[camel(name)] = value(row[name]);
  };
  put(plain, (value) => value);
  put(flags, (value) => value === 1);
  put(json, parsed);
  put(scrubbed, (value) => (typeof value === "string" ? scrubSecrets(value) : value));
  for (const [column, [name, value]] of Object.entries(as)) if (Object.hasOwn(row, column)) out[name] = value(row[column], file);
  return out;
}

/** The columns to read, of those that the table has. */
export const wanted = (table: string, columns: readonly string[]) => {
  const left = new Set(words(EXPORTED[table]!.not)), known = decided(EXPORTED[table]!);
  return columns.filter((name) => known.has(name) && !left.has(name));
};
