import { CONNECTED_DIRS_KEY, PLUGIN_DIRS_KEY } from "../backup/backup.js";
import { ENCRYPTION_KEY } from "../backup/encryption.js";
import { SECURE_SKIPS_KEY } from "../reprise/nativeCaptureWriter.js";
import { GENERATION_KEY } from "../db/workspaceKey.js";
import { PROGRAMS_KEY } from "../models/programChoice.js";
import { INCOGNITO_KEY } from "../incognito/session.js";
import { FOREST_AGENT_KEY } from "../memory/forestAgent.js";
import { MODEL_DOWNLOADS_KEY } from "../models/modelName.js";
import { SYNC_KEY } from "../sync/folderSync.js";
import { scrubJson, scrubSecrets } from "../security/scrubSecrets.js";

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
  /** The same in JSON, which stays the text that it is. */
  scrubbedJson?: string;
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

/** JSON of Solum or a program, such as why a model was passed over in its own words. */
const parsedClean = (value: unknown) => parsed(typeof value === "string" ? scrubJson(value) : value);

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

/** The sign-in state of a server. `file`, `next` and `asked` name the files that hold its tokens, so they stay behind. */
function accountOf(value: unknown): unknown {
  const stored = parsed(value) as Row | null;
  if (!stored) return null;
  const { state, issuer, since, scopes, more, clientId } = stored;
  return { state, issuer: originOf(issuer), since: since ?? null, scopes: scopes ?? null, more: more ?? null, clientId: clientId ?? null };
}

/**
 * What an export of everything has, table by table. Nothing goes out because it is there: a table or a column that nobody has decided
 * about stays behind, the manifest names it, and a test fails.
 */
export const EXPORTED: Record<string, Kept> = {
  records: { file: "records", plain: "id type title body status priority due_at start_at end_at provenance created_at updated_at", json: "repeats tags properties" },
  // The captures of the screen are moments, in a store of their own (#957), with their own pictures (attachments.moment_id).
  moments: { file: "moments", plain: "id at kind title body app_name bundle_id url source source_id provenance bookmarked_at end_at created_at updated_at", json: "properties" },
  moment_links: { file: "moment-links", plain: "part_id whole_id created_at" },
  record_links: { file: "record-links", plain: "part_id whole_id created_at" },
  bookmarks: { file: "bookmarks", plain: "record_id created_at" },
  attachments: {
    file: "attachments", plain: "id record_id moment_id name mime_type size_bytes kind uploaded_at",
    as: { relative_path: ["file", (path, file) => file(String(path)) ?? null] },
  },
  // The receipt is what Undo goes by, and that counts only in this workspace.
  record_changes: { file: "record-history", plain: "id record_id at actor action", as: { before: ["before", (value, file) => exported("records", parsed(value) as Row, file)] }, not: "receipt" },
  trash: {
    file: "trash", plain: "id bookmarked_at deleted_at deleted_by",
    as: {
      record: ["record", (value, file) => exported("records", parsed(value) as Row, file)],
      attachments: ["attachments", (value, file) => (parsed(value) as Row[]).map((row) => exported("attachments", row, file))],
      changes: ["changes", (value, file) => (parsed(value) as Row[]).map((row) => exported("record_changes", row, file))],
    },
    // The row of imported_notes, which comes back when the note does.
    not: "imported",
  },
  trash_links: { file: "trash-links", plain: "trash_id part_id whole_id created_at" },
  // `written` is what the last import wrote, to tell an edit of the user from it. The note itself is in the records.
  imported_notes: { file: "imported-notes", plain: "record_id identity source", not: "hash written" },
  // With the widgets of the user's own: those have a version and a size.
  dashboards: { file: "dashboards", plain: "id title description prompt version size created_at updated_at", json: "widgets", flags: "drawn_by_solum" },
  // The same for views. The view itself is in the next one.
  imported_views: { file: "imported-views", plain: "identity view_id", not: "written" },
  saved_views: { file: "saved-views", plain: "id name created_at", json: "view", flags: "pinned" },
  saved_searches: { file: "searches", plain: "id query searched_at", json: "filters" },
  saved_search_hits: { file: "search-results", plain: "search_id position record_id score" },
  saved_moment_hits: { file: "search-result-moments", plain: "search_id position moment_id score" },
  conversations: { file: "chats", plain: "id title model created_at updated_at imported_from imported_id", flags: "pinned on_device forest" },
  // `forest` only says which forest has a message already, by a number that means nothing outside.
  conversation_turns: { file: "chat-messages", plain: "id conversation_id message reply model_used created_at usage_id unfinished", as: { routing: ["routing", parsedClean] }, json: "context files rules web tools pages memory_context record_context", flags: "on_device imported private_mode", not: "forest" },
  // Messages the user sent while the service of a model could not be reached, waiting or held. The consent and the claim stay.
  chat_queue: { file: "chat-queue", plain: "id conversation_id message model chosen state created_at", scrubbedJson: "reason", json: "files reach", flags: "web", not: "consent claim" },
  // Messages sent on Home during an answer that have not gone out yet. What the user let them do counts only here.
  home_next: { file: "home-next", plain: "number id message model effort chosen adds_to state reason revision created_at", json: "files", flags: "on_device", not: "help policy authorized waits" },
  // The other columns are for the window that records, and one of them lets it go on.
  recordings: { file: "recording-now", plain: "record_id bytes started_at", not: "lane lease attachment_id heard_at" },
  meeting_completion: {file:"meeting-completion",plain:"record_id state created_at finished_at",not:"attachment_id workspace_key generation record_revision file_identity claim claim_at claim_expires_at source_digest notice_claimed_at failure_reason speech_language"},
  harness_versions: { file: "rules", plain: "id scope text saved_at" },
  project_profiles: { file: "project-profiles", plain: "id name extends_id created_at updated_at", json: "overrides" },
  project_profile_folders: { file: "project-profile-folders", plain: "folder profile_id created_at" },
  scheduler_jobs: { file: "jobs", plain: "id name type schedule time_zone owner description last_run_at last_status", flags: "enabled", scrubbed: "last_summary" },
  scheduler_runs: { file: "job-runs", plain: "id job_id job_name job_type owner started_at finished_at status", json: "metrics late", scrubbed: "summary", scrubbedJson: "problems" },
  // The jobs that the user made: what they ask, of whom, what they read and where the answer goes. Which proposal of a chat one came from means nothing elsewhere.
  scheduler_own_jobs: { file: "own-jobs", plain: "job_id version prompt model_id answers ended", json: "more", flags: "on_device reads_records reads_memory to_note to_notice", not: "proposal_id" },
  // The steps that the user put in order for a job, with a prompt of their own when they added one.
  scheduler_pipelines: { file: "job-steps", plain: "job_id version", json: "steps" },
  scheduler_run_steps: {
    // `pages` holds what a pass of a Memory Forest would change, with the lines as they are (kept-out words and secrets masked).
    file: "job-run-steps", plain: "run_id position job_id step_id state started_at finished_at", json: "step metrics pages waits_for", scrubbed: "summary log", scrubbedJson: "problem",
  },
  model_usage: {
    // `why` holds the reasons of Auto and Quota as texts with keys, in every language; `mode` says which of them picked the model.
    file: "usage", plain: "id at model task mode status input_tokens cached_input_tokens output_tokens usage_source cost_usd duration_ms", json: "rules hit_limit", scrubbed: "reason error", as: { why: ["why", parsedClean] },
  },
  sent_requests: { file: "what-left-this-computer", plain: "id at used_for name task reason effort characters status usage_id", json: "place parts allowed searched text", flags: "web" },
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
      account: ["account", accountOf],
    },
    not: "id secret_file last_check offs",
  },
  // Calendars that are read. The address of a calendar can be its own key or name its owner, so only the host goes out.
  calendar_accounts: { file: "calendar-accounts", plain: "id kind name host username created_at last_ok", flags: "enabled", not: "secret_file tries next_at problem" },
  calendars: { file: "calendars", plain: "id account_id name synced_at", flags: "chosen", not: "href token about" },
  // Which event became which record.
  calendar_events: { file: "calendar-events", plain: "calendar_id uid day record_id", flags: "gone", not: "href starts seen" },
  // What the user has let Solum write there.
  calendar_writes: { file: "calendar-writing", plain: "calendar_id new_since", flags: "writes readonly", not: "missing missing_go" },
  // The lists of tasks, what the user has allowed for each, and which task became which record.
  calendar_task_lists: { file: "calendar-task-lists", plain: "id account_id name new_since synced_at", flags: "chosen writes readonly", not: "href mark unread withheld missing missing_go about" },
  // Which list the new tasks of a project or a view go to.
  calendar_task_places: { file: "calendar-task-places", plain: "place list_id since" },
  calendar_tasks: { file: "calendar-tasks", plain: "list_id uid record_id", flags: "gone", not: "href etag seen record_at sent held wish" },
  // The calendars and lists of which Solum tells when something in them is due.
  due_sources: { file: "reminders-from", plain: "id since" },
  // A rating of an answer in a chat, and the fixed reason for a down vote. The hash that matches it to the answer stays.
  answer_feedback: { file: "answer-feedback", plain: "id conversation_id turn_id rating reason model task created_at updated_at", json: "rules", not: "answer_revision" },
  // What the user has inserted into other apps with Quick write.
  quick_writes: { file: "quick-writes", plain: "id at kind app request result" },
  // The questions that the user saved from rated answers, what a right answer must do, and how each went. The edit revision is this computer's.
  answer_eval_cases: { file: "answer-tests", plain: "id created_at updated_at question model task run_with", json: "cited rules expectation source", flags: "on_device", not: "revision" },
  answer_eval_results: { file: "answer-test-results", plain: "id case_id at outcome model", scrubbed: "answer", as: { problem: ["problem", parsedClean] } },
  // What the search of the memory is asked, who wrote it, and where the right page came. The hash of the page is only for the comparison.
  retrieval_questions: { file: "search-questions", plain: "id created_at system path question made_by case_id asked_at rank left_out", flags: "other_language", not: "page_hash" },
  // Servers that the user installed for every CLI at once. `spec` holds the names of secrets, never a value of one.
  extensions: { file: "extensions", plain: "id kind name title source added_at", json: "spec", flags: "leaving" },
  // The files of a skill that Solum installed, with their content as Base64.
  skill_files: {
    file: "skill-files", plain: "extension_id path", flags: "executable",
    as: { content: ["contentBase64", (value) => Buffer.from(value as Uint8Array).toString("base64")] },
  },
  // App plugins, and what each has kept for itself. The yes to its files and to what it may do counts only here.
  app_plugins: { file: "app-plugins", plain: "id dir", json: "manifest", flags: "enabled", not: "digest granted note terms imported" },
  app_plugin_storage: { file: "app-plugin-storage", plain: "plugin_id key", as: { value: ["value", parsedClean] } },
  // The inbox for agents in the cloud: the agents (never the hash of a token), the tasks the user left and what came back.
  inbox_agents: { file: "inbox-agents", plain: "id kind name created_at token_made_at token_ended last_seen_at last_route last_claim_at last_done_at hello hello_at note icon token_ends_at token_days", not: "token_hash" },
  inbox_tasks: { file: "inbox-tasks", plain: "number id agent_id text created_at state reason finished_at claims claim_id lease_until", not: "post_key" },
  inbox_claims: { file: "inbox-claims", plain: "id task_id agent_id at given sent_id answer answer_status answered_at late", not: "claim_key" },
  // Versions from another device that the user has not decided about yet.
  sync_conflicts: { file: "sync-conflicts", plain: "id kind item_id device found_at", json: "content", not: "version" },
  // Files that an agent has sent are somebody else's, so they stay data here too, and no file that a press could open.
  inbox_files: { file: "inbox-files", plain: "number id task_id claim_id name type size sha256 record_id", as: { content: ["contentBase64", (value) => Buffer.from(value as Uint8Array).toString("base64")] } },
  inbox_notes: { file: "inbox-notes", plain: "number task_id claim_id at text", not: "note_key" },
  // The phones and other devices of the user, never the hash of a token.
  devices: { file: "paired-devices", plain: "id name paired_at last_seen_at", json: "may rights reads", not: "token_hash" },
  // Which messages of the Home chat came from one of them. The messages themselves are above.
  device_questions: { file: "device-questions", plain: "id device_id name turn_id asked_at", not: "request" },
  // Of a workspace that a company shares: who is in it, who may read what, and the log. An import gives nobody a right.
  team_people: { file: "team-people", plain: "id name created_at", flags: "active" },
  team_identities: { file: "team-identities", plain: "channel external_id person_id verified_at" },
  team_groups: { file: "team-groups", plain: "id name created_at" },
  team_members: { file: "team-members", plain: "group_id person_id" },
  team_sources: { file: "team-sources", plain: "id name system place created_at" },
  team_entries: { file: "team-entries", plain: "id kind ref source_id asker_id agent created_at", flags: "own_list" },
  team_made_from: { file: "team-made-from", plain: "entry_id from_id" },
  team_access: { file: "team-access", plain: "object who", flags: "can_write" },
  team_log: { file: "team-log", plain: "id at person_id channel agent held model policy_id policy_revision", json: "tools" },
  team_log_given: { file: "team-log-given", plain: "log_id entry_id" },
  // The role and group keys of a person as a company retrieval policy names them, and the policy itself, one active at a time (#159).
  team_rbac_people: { file: "team-rbac-people", plain: "person_id updated_at", json: "roles groups" },
  team_rbac_policies: { file: "team-rbac-policies", plain: "id revision updated_at", json: "policy", flags: "active" },
};

/** The settings have rows of their own kinds, so `exportAll` goes through them by name. */
export const SETTINGS_TABLE = "settings";

/** Rows of it that are no settings and go out in a form of their own. */
export const OTHER_SETTINGS: ReadonlySet<string> = new Set([CONNECTED_DIRS_KEY, PLUGIN_DIRS_KEY, FOREST_AGENT_KEY]);
/** Rows of it that stay behind on purpose: the locked key of backups, which nothing but a passphrase guards, and notes of Solum about itself. */
export const LEFT_SETTINGS: ReadonlySet<string> = new Set([
  ENCRYPTION_KEY, GENERATION_KEY, "workspace.id", "search.indexVersion", SECURE_SKIPS_KEY,
  // Which CLIs extensions are written to, and the open doors for agents and for devices: state of Solum's own files and server, not a setting.
  "extensions.choices", "agentInbox.door", "agentInbox.keptPorts", "devices.door", "devices.home",
  // Which folders of Apple Notes Solum may read on this Mac: a yes that counts only here.
  "appleNotes.choice",
  // That Solum may look people up in Apple Contacts on this Mac: the same.
  "appleContacts.connection",
  // Which mailboxes of Apple Mail Solum may look in on this Mac: the same.
  "appleMail.connection",
  // That a model may ask where the user is: the same.
  "appleLocation.connection",
  // That Solum may record the screen: a yes for this workspace on this disk.
  "capture.consent", "capture.interruptions",
  // Which whisper.cpp may turn recordings into text: a yes for this very file on this disk.
  "speech.program",
  // That Solum may notice calls, record some by itself and hear the call app: the same.
  "meetings.watch",
  // A yes to anonymous telemetry counts only in the workspace where it was given (#170); an export leaves it behind.
  "telemetry.consent",
  // Where Home may look among what is connected on this computer: the same.
  "homeLooks.allowed",
  // Models that Ollama is getting for Solum right now, or was when it was stopped.
  MODEL_DOWNLOADS_KEY,
  // Where the sync folder is, and how far this device is with it.
  SYNC_KEY,
  // That Solum is incognito now. What it holds is only in memory, so no export has it.
  INCOGNITO_KEY,
  // What the last startup database recovery did, shown once as a notice: Solum's own work, not a setting of the user.
  "database.recovery",
  // That programs that Solum could not run were taken once off the list of Auto: a note of Solum about a list it has cleaned, not a choice of the user.
  "auto.listCleared",
  // That the line about the examples of a new workspace was answered with Keep: a note of Solum about its own question, not something of the user's.
  "examples.prompt",
  // Which pages each pass of a Memory Forest has last seen: a note of Solum about its own work, made again with the next pass.
  "memory.forestPassSeen",
  // A disconnected workspace needs an explicit choice before it opens another store.
  "memory.disconnected",
  // That the one-time cleanup of models whose terms say they may learn has been done: a note of Solum about its own work.
  "models.learnsCleared",
  // That an older workspace took out the defaults of its first day once, and what the line about it still asks: a note of Solum about its own work (#939).
  "settings.firstDayDefaults",
  // Which file on this computer is used for each AI program. It says nothing on another one.
  PROGRAMS_KEY,
]);

/**
 * Tables that stay behind: what Solum makes again by itself, and notes about its own work. None has words of the user that are nowhere else.
 * And what the user has allowed, with its log: a yes counts only here, and a command that was allowed can hold a key.
 */
export const LEFT_TABLES: ReadonlySet<string> = new Set([
  "brief_items",
  "search_docs", "search_index", "search_pending", "memory_vectors", "meaning_embeddings", "meaning_items", "meaning_builds", "deleted_files", "channel_messages", "channel_sent", "notices_seen", "disk_space", "due_told",
  "meeting_completion_policy", "scheduler_cursors", "scheduler_seen_memory", "highlight_lines", "scheduler_open_runs", "native_capture_policy", "permission_grants", "permission_audit",
  // Who has written to a messenger without being answered, until the user has said yes or no: a question of Solum, not something of the user's.
  "channel_others",
  // What agents have asked to change. It waits for a day at most, is listed for another one when nobody answered, and what the user allowed is where it was made.
  "agent_asks",
  // Where Solum has written extension entries in files of other programs: paths of this computer and what it wrote, which the export never carries.
  "extension_places",
  // What was last read of each file of a calendar: marks of its server, and the titles of a few events that could not be read.
  "calendar_files",
  // What is still to go to a calendar, and answers about deleted events: about this computer and its server.
  "calendar_event_writes",
  // What a person has changed in events that repeat or have guests, for a day, with the text of the file at the server, and how many guests an event has.
  "calendar_changes", "calendar_event_facts",
  // Which task at Google is which one here, with the time of day and the priority that Google does not keep. The tasks themselves have both.
  "calendar_google_tasks",
  // What each program last reported about its limits; it comes again with the next answer.
  "model_limits",
  // Derived LLM context caches are reconstructed from canonical turns, not exported.
  "home_conversation_summaries",
  // An unsent draft and live admission are explicitly omitted in the manifest. Completed turns are exported above.
  "home_conversation", "home_aside", "chat_note_origins",
  // What the system of a source said about somebody last. It is asked again with the next question.
  "team_checks",
  // Where the overwrite of deleted rows stands, with the generation of the last mark: bookkeeping of the database itself.
  "scrub_state",
  // The captures of an earlier version before they became moments: kept in this workspace as the backup of the move (#957),
  // never carried in an export. The moments themselves are above.
  "moments_migration_backup",
  // What sync knows of versions and devices, by ids. The records and chats themselves are above.
  "sync_items", "sync_changed", "sync_devices", "sync_links",
  // What a Task was admitted with and whether that admission still holds in this workspace generation. The exported Task record
  // carries the user's request; the ledger itself is Solum's own authorization record and is never restored (a restored Task gets no plan back).
  "task_admissions",
  // Live claims, reservations and receipts belong to a generation-bound execution ledger, not a portable grant.
  "task_dispatch_workers", "task_api_starts", "task_api_tokens", "task_api_policy",
  // What Solum decided about the Task record of a Task that Home made (done, or what is missing), by its run id: bookkeeping of
  // this workspace, made again from the chat and the run receipts, and never a portable grant.
  "home_task_closures",
  // Which old capture pictures were already made half the size, and the note of a run that stopped partway: bookkeeping of the files themselves, which stay as they are.
  "picture_compaction", "picture_compaction_pending",
  // What Solum has read in the files, which are in the export themselves. It is read again from them.
  "attachment_texts",
  // Per-agent Memory Forest read grants and their one-time prompts. A yes counts only where it was given, so a restore shows none (#524).
  "forest_read_grants", "forest_read_prompts",
  // The review queue of Memory Forest proposals from agents with a propose grant: it waits for the user on this device, and a restore
  // clears it with the grants (#524). The Memory Forest folder keeps the proposals themselves.
  "forest_proposals",
  // CLI permission presets, Bypass consents, the Bypass audit log and the last verified CLI probe. A choice and a yes count only in this workspace, a restore drops the
  // presets, consents and probe snapshots, and the log names folders of this computer (#525).
  "cli_permission_presets", "cli_bypass_consents", "cli_bypass_audit", "cli_permission_probes",
  // By which a request that a paired device sends again is known: hashes, and nothing for the user. What came of each is in the history of its record.
  "device_requests",
  // Files that a paired device is sending: what is not whole yet, and by which one is known that is sent again. What was saved is a file of its note.
  "device_uploads",
  // For which model companies there is a key, by the name of the key in the keychain, and which of their models were chosen. The yes to the bill counts only here (#516).
  "model_api_keys",
  // Connector states and granted scopes. Tokens are not in a backup either, and a restore starts the connector over (#521).
  "connector_accounts", "connector_services",
  // Which agents on this computer are let in. That counts only here, and each needs a key that is in no backup and no export.
  "local_agents",
  // Files picked in the Google Drive Picker: the pick belongs to this device's Google connection (whose tokens are not in a backup either) and its drive.file grant (#521).
  "drive_picked_files",
  // Which connection has stopped, and since when. It is looked at again with every try, so it says nothing anywhere else (#721).
  "connection_outages",
  // Brokered connection grants. A yes to an agent counts only on the device where it was given (#521).
  "connection_grants",
  // Routing decisions of One DB tasks: a log of this workspace, which names ids and fixed codes only and is kept on this
  // device (#517). The selector on the task itself is in records.properties and goes with the record.
  "task_routing_audit",
  // The sidebar and landing dashboard layouts are how this computer shows its views (#518, #519), not workspace data:
  // like settings and dashboards, a restore leaves them as they are.
  "workspace_layouts",
  // The first-run agent-history bootstrap: a preview frozen in staging and the ledger of what was handed to a Memory Forest of
  // this computer. Raw records of another program's files and a local import in progress; never carried in an export (#622).
  "agent_history_imports", "agent_history_records", "agent_history_imported", "agent_history_runs",
]);

/** FTS5 and AUTOINCREMENT have tables of their own. */
export const isInternal = (table: string) => /^(?:sqlite_|search_index_)/.test(table);

/** Every column that somebody has decided about. */
export const decided = ({ plain, json, flags, scrubbed, scrubbedJson, as = {}, not }: Kept) => new Set([plain, json, flags, scrubbed, scrubbedJson, not].flatMap(words).concat(Object.keys(as)));

/** One row, or a part of one, as it goes out. */
export function exported(table: string, row: Row, file: FileOf): Row {
  const { plain, json, flags, scrubbed, scrubbedJson, as = {} } = EXPORTED[table]!;
  const out: Row = {};
  const put = (columns: string | undefined, value: (value: unknown) => unknown) => {
    for (const name of words(columns)) if (Object.hasOwn(row, name)) out[camel(name)] = value(row[name]);
  };
  put(plain, (value) => value);
  put(flags, (value) => value === 1);
  put(json, parsed);
  put(scrubbed, (value) => (typeof value === "string" ? scrubSecrets(value) : value));
  put(scrubbedJson, (value) => (typeof value === "string" ? scrubJson(value) : value));
  for (const [column, [name, value]] of Object.entries(as)) if (Object.hasOwn(row, column)) out[name] = value(row[column], file);
  return out;
}

/** The columns to read, of those that the table has. */
export const wanted = (table: string, columns: readonly string[]) => {
  const left = new Set(words(EXPORTED[table]!.not)), known = decided(EXPORTED[table]!);
  return columns.filter((name) => known.has(name) && !left.has(name));
};
