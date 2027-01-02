import { createHash } from "node:crypto";
import type { SQLInputValue } from "node:sqlite";
import { Conversations, titleOfChat } from "../db/conversations.js";
import { installHomeConversationSchema } from "../db/homeConversationSchema.js";
import type { OneDb } from "../db/oneDb.js";
import { noteEdit, RecordTrash } from "../db/recordTrash.js";
import { FOREST_AGENT_KEY, type ForestAgentInfo } from "../memory/forestAgent.js";
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import { scrubSecrets } from "../security/scrubSecrets.js";
import type { ExclusionRules } from "../types.js";

/** What a person can let leave this computer. A kind that is not in here cannot be chosen, and stays. */
export const SYNC_KINDS = ["record", "chat"] as const;
export type SyncKind = typeof SYNC_KINDS[number];
type Row = Record<string, SQLInputValue>;
type Link = [whole: string, createdAt: string];

/** A record or a chat as it goes to the other devices, by the names of the columns. */
export interface SyncDoc {
  row: Row;
  /** Of a record. */
  bookmarked?: string | null;
  partOf?: Link[];
  trashed?: { at: string; by: string } | null;
  /** Of a chat. */
  turns?: Row[];
}

export interface SyncStays { captures: number; files: number; /** Messages of the conversation on Home. */ home: number; privateMessages: number; drafts: number }

const words = (text = "") => text.split(" ").filter(Boolean);

/**
 * What sync sends, table by table and column by column. Nothing goes because it is there: a test fails for a table or a column
 * that nobody has decided about. `not` stays on the device.
 */
export const SYNCED: Record<string, { sent: string; not?: string }> = {
  records: { sent: "id type title body status priority due_at start_at end_at repeats tags properties provenance created_at updated_at" },
  bookmarks: { sent: "record_id created_at" },
  record_links: { sent: "part_id whole_id created_at" },
  // The files of attachments do not go, so a record says nothing about them elsewhere. The history is of what was done here.
  trash: { sent: "record bookmarked_at deleted_at deleted_by", not: "id attachments changes imported" },
  trash_links: { sent: "part_id whole_id created_at", not: "trash_id" },
  // The model and whether a forest gets it are a yes for this device, and so is `on_device`: see `writeChat`. `imported_id` is unique
  // here, and the same chat can have been imported on two devices.
  conversations: { sent: "id title pinned created_at updated_at imported_from", not: "model on_device forest imported_id" },
  // What was private in one place stays so on every device (`private_mode`). Of `files` only the names. `rules` counts versions of the rules on this device. `on_device` is a private turn that stays on this
  // computer: only turns with `on_device = 0` are sent, and the receipts of local tools stay here too (see `sharedTools`). `context`
  // quotes captures, memory and records that may not go, and `routing` is about the accounts of this device.
  conversation_turns: { sent: "message reply model_used files web tools imported unfinished private_mode created_at", not: "id conversation_id rules routing context forest on_device memory_context record_context usage_id pages" },
};

/** Tables that stay on the device, whatever is in them. */
export const NOT_SYNCED: ReadonlySet<string> = new Set([
  // A later part, if at all.
  // The widgets of the user's own are in "dashboards".
  "settings", "dashboards", "saved_views", "project_profiles", "project_profile_folders", "harness_versions", "attachments", "attachment_texts", "imported_notes", "imported_views",
  // Moments — the captures of the screen — stay on this computer, in their own store (#957), with their links and pictures.
  "moments", "moment_links", "saved_moment_hits", "moments_migration_backup",
  // What was done here.
  "brief_items",
  "record_changes", "saved_searches", "saved_search_hits", "answer_feedback", "answer_eval_cases", "answer_eval_results", "retrieval_questions", "chat_queue", "recordings", "quick_writes", "notices_seen", "disk_space", "deleted_files", "picture_compaction", "picture_compaction_pending",
  "scheduler_jobs", "scheduler_own_jobs", "scheduler_runs", "scheduler_pipelines", "scheduler_run_steps", "scheduler_open_runs", "scheduler_cursors", "scheduler_seen_memory", "highlight_lines",
  "model_usage", "model_limits", "sent_requests", "security_audit",
  // Routing decisions of One DB tasks are kept on the device where they were made (#517).
  "task_routing_audit",
  // What is allowed or connected here. A yes counts only on the device where it was given.
  "permission_grants", "permission_audit", "agent_asks", "native_capture_policy", "channel_connections", "channel_messages", "channel_sent", "channel_others", "mcp_servers",
  "extensions", "extension_places", "skill_files", "inbox_agents", "inbox_tasks", "inbox_claims", "inbox_files", "inbox_notes", "local_agents", "task_admissions",
  // Per-agent Memory Forest read grants and their one-time prompts: a yes counts only on the device where it was given (#524).
  "forest_read_grants", "forest_read_prompts",
  // The review queue of Memory Forest proposals from agents with a propose grant: approval counts only on the device where it is given (#524).
  "forest_proposals",
  // CLI permission presets, Bypass consents, the Bypass audit log and the last verified CLI probe: a choice and a yes count only on the device where they were given (#525).
  "cli_permission_presets", "cli_bypass_consents", "cli_bypass_audit", "cli_permission_probes",
  // The user's own keys for model companies, by name only: a key and the yes to its bill count only on the device where they were given (#516).
  "model_api_keys",
  // The sidebar and landing dashboard layouts are this computer's view (#518, #519), like settings and dashboards.
  "workspace_layouts",
  // Connector states: a sign-in and a granted scope count only on the device where the user gave them (#521).
  "connector_accounts", "connector_services",
  // Which of them has stopped, and since when: about the connections of this device (#721).
  "connection_outages",
  // Files picked in the Google Drive Picker: the pick belongs to the Google connection of this device (#521).
  "drive_picked_files",
  // Connection broker grants: a yes to an agent counts only where and while it was given (#521).
  "connection_grants",
  // App plugins run from a folder on this computer, and their yes counts only on this device. What each has kept for itself stays here too.
  "app_plugins", "app_plugin_storage",
  // The phones and other devices paired with this computer: the yes to each one counts only here, and its token never leaves this computer.
  "devices", "device_requests", "device_uploads", "device_questions",
  // Calendars read from their servers on this computer, with the sign-in of this device and the marks of what was read.
  "calendar_accounts", "calendars", "calendar_events", "calendar_files",
  // The same for lists of tasks. That Solum may write to one, or to a calendar, is a yes for this device.
  "calendar_task_lists", "calendar_tasks", "calendar_task_places", "calendar_writes", "calendar_event_writes", "calendar_changes", "calendar_event_facts", "calendar_google_tasks",
  // Which tasks and events were told on this computer, and which calendars it tells of.
  "due_told", "due_sources",
  // Of a workspace that a company shares: who is in it, who may read what, and the log. These belong to the one database of the team, not to the devices of one person.
  "team_people", "team_identities", "team_groups", "team_members", "team_sources", "team_entries", "team_made_from", "team_access", "team_log", "team_log_given", "team_checks",
  // The role and group keys of a person and the company retrieval policy: gates of a question on the one server of the team (#159).
  "team_rbac_people", "team_rbac_policies",
  // What Solum makes again by itself.
  "search_docs", "search_index", "search_pending", "memory_vectors", "meaning_embeddings", "meaning_items", "meaning_builds", "scrub_state",
  // The first-run agent-history bootstrap: staging of local agent histories and the ledger of a Memory Forest on this computer (#622).
  "agent_history_imports", "agent_history_records", "agent_history_imported", "agent_history_runs",
  // Sync itself.
  "sync_items", "sync_changed", "sync_devices", "sync_links", "sync_conflicts",
  "meeting_completion", "meeting_completion_policy", "home_conversation_summaries", "home_conversation", "home_aside", "home_next", "task_dispatch_workers", "task_api_starts", "task_api_tokens", "task_api_policy", "home_task_closures", "chat_note_origins",
]);

const RECORD = words(SYNCED.records!.sent), TURN = words(SYNCED.conversation_turns!.sent), CHAT = words(SYNCED.conversations!.sent);
/** They say when, and never what. Two devices that did the same thing have done the same. */
const TIMES = new Set(["id", "created_at", "updated_at"]);
const RECORD_SAYS = RECORD.filter((name) => !TIMES.has(name) && name !== "repeats"), CHAT_SAYS = CHAT.filter((name) => !TIMES.has(name));

/** Links that wait here: the whole is not on this device, or two devices have made a circle together. And what has changed since the last look. */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS sync_links (
  part_id TEXT NOT NULL,
  whole_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (part_id, whole_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sync_changed (kind TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID;
`;

/**
 * The screen is captured every few seconds, so captures do not even get as far as being looked at. A capture is a moment in
 * its own store and no row of `records` any more (#957); the guards stay so that the rows an earlier version kept in `records`,
 * deleted by the one-time move, are never noted for sync.
 */
const TRIGGERS: [name: string, on: string, kind: SyncKind, id: string, when?: string][] = [
  ["record_added", "INSERT ON records", "record", "NEW.id", "NEW.type <> 'capture'"],
  ["record_changed", "UPDATE ON records", "record", "NEW.id", "NEW.type <> 'capture'"],
  ["record_removed", "DELETE ON records", "record", "OLD.id", "OLD.type <> 'capture'"],
  ["trash_added", "INSERT ON trash", "record", "json_extract(NEW.record, '$.id')"],
  ["trash_removed", "DELETE ON trash", "record", "json_extract(OLD.record, '$.id')"],
  ["bookmark_added", "INSERT ON bookmarks", "record", "NEW.record_id"],
  ["bookmark_removed", "DELETE ON bookmarks", "record", "OLD.record_id"],
  ["link_added", "INSERT ON record_links", "record", "NEW.part_id"],
  ["link_removed", "DELETE ON record_links", "record", "OLD.part_id"],
  ["chat_added", "INSERT ON conversations", "chat", "NEW.id"],
  ["chat_changed", "UPDATE OF title, pinned ON conversations", "chat", "NEW.id"],
  ["chat_removed", "DELETE ON conversations", "chat", "OLD.id"],
  ["turn_added", "INSERT ON conversation_turns", "chat", "NEW.conversation_id"],
  ["turn_changed", "UPDATE OF message, reply, model_used, files, web, tools ON conversation_turns", "chat", "NEW.conversation_id"],
  ["turn_removed", "DELETE ON conversation_turns", "chat", "OLD.conversation_id"],
];

const list = (columns: readonly string[]) => columns.join(", "), marks = (columns: readonly string[]) => list(columns.map(() => "?"));
const ALL_LINKS = "(SELECT part_id, whole_id, created_at FROM record_links UNION ALL SELECT part_id, whole_id, created_at FROM trash_links UNION ALL SELECT part_id, whole_id, created_at FROM sync_links)";

/** Reads and writes what is synced. The caller holds the transaction of every write. */
export class SyncContents {
  private readonly trash: RecordTrash;
  private readonly chats: Conversations;

  constructor(private readonly db: OneDb) {
    this.trash = new RecordTrash(db);
    this.chats = new Conversations(db);
    installHomeConversationSchema(db);
    db.sqlite.exec(SCHEMA);
  }

  private isHome(id: string): boolean {
    return this.db.sqlite.prepare("SELECT 1 FROM home_conversation WHERE conversation_id = ?").get(id) !== undefined;
  }

  /** Notes every change from now on, whichever program on this workspace makes it. */
  watch(on: boolean): void {
    for (const [name, event, kind, id, when] of TRIGGERS) {
      this.db.sqlite.exec(on ? `CREATE TRIGGER IF NOT EXISTS sync_${name} AFTER ${event} ${when ? `WHEN ${when} ` : ""}BEGIN
        INSERT INTO sync_changed SELECT '${kind}', ${id} WHERE NOT EXISTS (SELECT 1 FROM sync_changed WHERE kind = '${kind}' AND id = ${id});
      END` : `DROP TRIGGER IF EXISTS sync_${name}`);
    }
  }

  /** Has everything looked at, for changes from when nobody watched. */
  noteAll(): void {
    // `records` holds no capture any more (#957); a capture-shaped snapshot in the trash is left out by `read`.
    this.db.sqlite.exec(`INSERT OR IGNORE INTO sync_changed SELECT 'record', id FROM records
      UNION SELECT 'record', json_extract(record, '$.id') FROM trash UNION SELECT 'chat', id FROM conversations`);
  }

  /** All that could go, before anybody has looked at it. */
  ids(kind: SyncKind): string[] {
    return this.db.sqlite.prepare(kind === "chat" ? "SELECT id FROM conversations ORDER BY id" : "SELECT id FROM records UNION SELECT json_extract(record, '$.id') AS id FROM trash").all().map((row) => row.id as string);
  }

  /** What stays here whatever is chosen, by how many. */
  staying(): SyncStays {
    const count = (sql: string) => this.db.sqlite.prepare(`SELECT count(*) AS n FROM ${sql}`).get()!.n as number;
    return {
      captures: count("moments"), files: count("attachments"),
      home: count("conversation_turns WHERE conversation_id IN (SELECT conversation_id FROM home_conversation)"),
      privateMessages: count("conversation_turns WHERE on_device = 1 AND conversation_id NOT IN (SELECT conversation_id FROM home_conversation WHERE conversation_id IS NOT NULL)"),
      drafts: count("home_conversation WHERE trim(draft) <> ''") + count("home_next") + count("chat_queue"),
    };
  }

  /** Null when it is not here, and nothing when it is here and stays here. */
  read(kind: SyncKind, id: string): SyncDoc | null | undefined {
    return kind === "chat" ? this.readChat(id) : this.readRecord(id);
  }

  private readChat(id: string): SyncDoc | null | undefined {
    const row = this.db.sqlite.prepare(`SELECT ${list(CHAT)} FROM conversations WHERE id = ?`).get(id) as Row | undefined;
    if (!row) return null;
    // Home is one conversation for each computer, with its draft and what it is at. No other device adds to it or takes from it.
    if (this.isHome(id)) return undefined;
    // Private turns stay on this computer, and so do the receipts of local tools. A chat with no shared turn stays here as well:
    // its name comes from its first message, which is private then.
    const turns = this.db.sqlite.prepare(`SELECT ${list(TURN)} FROM conversation_turns WHERE conversation_id = ? AND on_device = 0 ORDER BY id`).all(id) as Row[];
    if (!turns.length) return undefined;
    // A chat is named after its first message. When that one is private, its words do not go; the first shared message names the chat
    // instead, until the user names it.
    const first = this.db.sqlite.prepare("SELECT message, on_device FROM conversation_turns WHERE conversation_id = ? ORDER BY id LIMIT 1").get(id) as { message: string; on_device: number };
    const title = first.on_device === 1 && row.title === titleOfChat(first.message) ? titleOfChat(turns[0]!.message as string) : row.title;
    return { row: { ...row, title }, turns: turns.map((turn) => ({ ...turn, files: namesOf(turn.files as string), tools: sharedTools(turn.tools) })) };
  }

  private inTrash(id: string) {
    return this.db.sqlite.prepare("SELECT * FROM trash WHERE json_extract(record, '$.id') = ? ORDER BY id DESC LIMIT 1").get(id) as Row | undefined;
  }

  private readRecord(id: string): SyncDoc | null | undefined {
    const live = this.db.sqlite.prepare(`SELECT ${list(RECORD)} FROM records WHERE id = ?`).get(id) as Row | undefined, trashed = live ? undefined : this.inTrash(id);
    if (!live && !trashed) return null;
    const from = live ?? JSON.parse(trashed!.record as string) as Row, row = Object.fromEntries(RECORD.map((name) => [name, from[name] ?? null]));
    // A moment put into the trash keeps the shape of the capture record it was, and stays on this computer (#957).
    if (row.type === "capture" || isUntouchedSample(row)) return undefined;
    const bookmark = live && this.db.sqlite.prepare("SELECT created_at FROM bookmarks WHERE record_id = ?").get(id);
    // Also a link that waits in the trash or here. So deleting the one record does not change the other.
    const links = this.db.sqlite.prepare(`SELECT whole_id, min(created_at) AS at FROM ${ALL_LINKS} WHERE part_id = ? GROUP BY whole_id ORDER BY whole_id`).all(id);
    return {
      row, partOf: links.map(({ whole_id: whole, at }): Link => [whole as string, at as string]),
      bookmarked: (bookmark?.created_at ?? trashed?.bookmarked_at ?? null) as string | null,
      trashed: trashed ? { at: trashed.deleted_at as string, by: trashed.deleted_by as string } : null,
    };
  }

  /** Makes it here what it is there. Null takes it away for good. What a record was before stays in its history. */
  write(kind: SyncKind, id: string, doc: SyncDoc | null): void {
    if (kind === "chat") this.writeChat(id, doc);
    else this.writeRecord(id, doc);
  }

  /** Both devices did the same, so only the times can differ. */
  sameAs(kind: SyncKind, id: string, { row }: SyncDoc): void {
    this.db.sqlite.prepare(`UPDATE ${kind === "chat" ? "conversations" : "records"} SET created_at = min(created_at, ?), updated_at = max(updated_at, ?) WHERE id = ?`).run(row.created_at!, row.updated_at!, id);
  }

  /** The user wrote something in this chat that was not sent yet, and it would go with the chat. */
  hasUnsent(kind: SyncKind, id: string): boolean {
    return kind === "chat" && this.db.sqlite.prepare("SELECT 1 FROM chat_queue WHERE conversation_id = ?").get(id) !== undefined;
  }

  private writeRecord(id: string, doc: SyncDoc | null): void {
    const { sqlite } = this.db;
    if (!doc) {
      if (sqlite.prepare("DELETE FROM records WHERE id = ?").run(id).changes) this.db.markScrubNeeded();
      this.trash.forget(id);
      sqlite.prepare("DELETE FROM sync_links WHERE ?1 IN (part_id, whole_id)").run(id);
      return;
    }
    // A device with an earlier version does not know how a task repeats, and so says nothing about it.
    const set = RECORD.filter((name) => name !== "id" && (name !== "repeats" || Object.hasOwn(doc.row, name))).map((name): [string, SQLInputValue] => [name, doc.row[name] ?? null]), names = set.map(([name]) => name), values = set.map(([, value]) => value);
    if (!sqlite.prepare("SELECT 1 FROM records WHERE id = ?").get(id)) {
      const trashed = this.inTrash(id);
      if (trashed) this.trash.restore(trashed.id as number, "sync");
      else sqlite.prepare(`INSERT INTO records (id, ${list(names)}) VALUES (?, ${marks(names)})`).run(id, ...values);
    }
    noteEdit(sqlite, id, "sync", set.filter(([name]) => name !== "provenance" && name !== "created_at"));
    sqlite.prepare(`UPDATE records SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`).run(...values, id);
    if (doc.bookmarked) sqlite.prepare("INSERT OR IGNORE INTO bookmarks (record_id, created_at) VALUES (?, ?)").run(id, doc.bookmarked);
    else sqlite.prepare("DELETE FROM bookmarks WHERE record_id = ?").run(id);
    const links = doc.partOf ?? [], wanted = JSON.stringify(links.map(([whole]) => whole));
    for (const table of ["record_links", "trash_links", "sync_links"]) sqlite.prepare(`DELETE FROM ${table} WHERE part_id = ? AND whole_id NOT IN (SELECT value FROM json_each(?))`).run(id, wanted);
    const link = sqlite.prepare(`INSERT INTO sync_links SELECT ?1, ?2, ?3 WHERE NOT EXISTS (SELECT 1 FROM ${ALL_LINKS} WHERE part_id = ?1 AND whole_id = ?2)`);
    for (const [whole, at] of links) link.run(id, whole, at);
    if (!doc.trashed) return;
    this.placeLinks(id);
    this.trash.put(id, "sync");
    sqlite.prepare("UPDATE trash SET deleted_at = ?, deleted_by = ? WHERE id = ?").run(doc.trashed.at, doc.trashed.by, this.inTrash(id)!.id!);
  }

  /**
   * Links the records that are both here by now. Two devices can close a circle together, where each link was fine for itself. The newest
   * link of the circle then waits, which is the same one on every device. It comes when the user ends another one of the circle.
   */
  placeLinks(only?: string): void {
    const { sqlite } = this.db, here = "SELECT id FROM records", which = "WHERE part_id = ? AND whole_id = ?";
    const waiting = sqlite.prepare(`SELECT * FROM sync_links WHERE part_id IN (${here}) AND whole_id IN (${here}) AND part_id <> whole_id ORDER BY created_at, part_id, whole_id`).all() as unknown as LinkRow[];
    const above = sqlite.prepare("SELECT * FROM record_links WHERE part_id = ?");
    const move = (link: LinkRow, from: string, to: string) => {
      sqlite.prepare(`INSERT OR IGNORE INTO ${to} (part_id, whole_id, created_at) VALUES (?, ?, ?)`).run(link.part_id, link.whole_id, link.created_at);
      sqlite.prepare(`DELETE FROM ${from} ${which}`).run(link.part_id, link.whole_id);
    };
    for (const link of waiting.filter((item) => only === undefined || item.part_id === only)) {
      for (;;) {
        const circle = pathUp(link.whole_id, link.part_id, (id) => above.all(id) as unknown as LinkRow[]), newest = circle && [...circle, link].sort(byAge).at(-1)!;
        if (newest === link) break;
        if (!newest) { move(link, "sync_links", "record_links"); break; }
        move(newest, "record_links", "sync_links");
      }
    }
  }

  private writeChat(id: string, doc: SyncDoc | null): void {
    const { sqlite } = this.db;
    // What a sync may not take away from here: a private turn, and a turn that shows a receipt with its Undo.
    const kept = new Set((sqlite.prepare(`SELECT turn.id FROM conversation_turns turn WHERE turn.conversation_id = ? AND (turn.on_device = 1
      OR EXISTS (SELECT 1 FROM chat_note_origins origin WHERE origin.turn_id = turn.id)
      OR EXISTS (SELECT 1 FROM json_each(turn.tools) WHERE json_extract(value, '$.change') IS NOT NULL))`).all(id) as { id: number }[]).map((turn) => turn.id));
    if (!doc) {
      // Deleted on another device: the shared turns go, and the chat goes when nothing that stays here is left in it.
      if (!kept.size) { this.chats.remove(id); return; }
      this.chats.removeTurns(id, (sqlite.prepare("SELECT id FROM conversation_turns WHERE conversation_id = ? AND on_device = 0").all(id) as { id: number }[])
        .map((turn) => turn.id).filter((turn) => !kept.has(turn)));
      return;
    }
    const { row, turns = [] } = doc, before = sqlite.prepare(`SELECT id, ${list(TURN)} FROM conversation_turns WHERE conversation_id = ? AND on_device = 0 ORDER BY id`).all(id) as Row[];
    if (!sqlite.prepare("UPDATE conversations SET title = ?, pinned = ?, updated_at = ? WHERE id = ?").run(row.title!, row.pinned!, row.updated_at!, id).changes) {
      // Without a model it follows what the user has chosen on this device. A chat that comes from another device has no private turn here.
      sqlite.prepare("INSERT INTO conversations (id, title, pinned, on_device, created_at, updated_at, imported_from) VALUES (?, ?, ?, 0, ?, ?, ?)")
        .run(id, row.title!, row.pinned!, row.created_at!, row.updated_at!, row.imported_from ?? null);
    }
    // Most often a chat has only grown. The messages from before keep their files and what the user thinks of them.
    let same = 0;
    while (same < before.length && same < turns.length && turnSays(before[same]!) === turnSays(turns[same]!)) same++;
    this.chats.removeTurns(id, before.slice(same).map((turn) => turn.id as number).filter((turn) => !kept.has(turn)));
    // Nothing that comes in goes on to a forest: the device where it was said does that, if the user wants it.
    const forest = this.db.getSetting<ForestAgentInfo>(FOREST_AGENT_KEY)?.key ?? null;
    const add = sqlite.prepare(`INSERT INTO conversation_turns (conversation_id, on_device, context, forest, ${list(TURN)}) VALUES (?, 0, '[]', ?, ${marks(TURN)})`);
    // A device from before private mode for one message does not know of it, and must not take it away.
    const wasPrivate = (turn: Row) => !!turn.private_mode || before.some((one) => one.private_mode === 1 && one.message === turn.message && one.reply === turn.reply);
    for (const turn of turns.slice(same)) {
      const files = (JSON.parse(namesOf(turn.files as string)) as string[]).map((name) => ({ id: "", name }));
      add.run(id, forest, ...TURN.map((name) => name === "files" ? JSON.stringify(files) : name === "tools" ? sharedTools(turn.tools) : name === "private_mode" ? Number(wasPrivate(turn)) : turn[name] ?? null));
    }
  }
}

interface LinkRow { part_id: string; whole_id: string; created_at: string }
const byAge = (a: LinkRow, b: LinkRow) => { const [x, y] = [a, b].map((link) => [link.created_at, link.part_id, link.whole_id].join("\n")); return x! < y! ? -1 : 1; };

/** The links that lead from a record up to another one, if any do. */
function pathUp(from: string, to: string, above: (id: string) => LinkRow[]): LinkRow[] | undefined {
  const came = new Map<string, LinkRow | undefined>([[from, undefined]]), open = [from];
  for (let id = open.shift(); id !== undefined; id = open.shift()) {
    if (id === to) {
      const path: LinkRow[] = [];
      for (let link = came.get(id); link; link = came.get(link.part_id)) path.push(link);
      return path;
    }
    for (const link of above(id)) if (!came.has(link.whole_id)) { came.set(link.whole_id, link); open.push(link.whole_id); }
  }
  return undefined;
}

/** From a list of files or of names already. The id is the one of an attachment on another device. */
const namesOf = (files: string) => JSON.stringify((JSON.parse(files) as (string | { name: string })[]).map((file) => typeof file === "string" ? file : file.name));

/**
 * The tool steps of a turn as they go to another device: which tool, and what became of it. What a tool was asked and what it said can be
 * a capture, a mail or a page of the memory, and those stay here. So do the receipts of this computer for a saved note, a change, a Task, a
 * job or a widget, which no other device may act on. What comes in goes through this as well, so a file from another device cannot put a receipt here.
 */
function sharedTools(tools: SQLInputValue | undefined): string | null {
  if (typeof tools !== "string" || !tools) return null;
  const steps = JSON.parse(tools) as unknown;
  if (!Array.isArray(steps)) return null;
  return JSON.stringify(steps.filter((step) => step && typeof step === "object").map(({ server, tool, outcome }: Row) => ({ server, tool, input: {}, outcome, text: "" })));
}

/** What a turn says, as it goes to another device: the same cut on the sound of this computer and of another one. */
const turnSays = (turn: Row) => JSON.stringify(TURN.map((name) => name === "files" ? namesOf(turn.files as string) : name === "tools" ? sharedTools(turn.tools) : name === "private_mode" ? Number(!!turn[name]) : turn[name] ?? null));

/** Every new workspace makes the same ones. They come along once the user has changed them. */
const isUntouchedSample = (row: Row) => row.created_at === row.updated_at && (JSON.parse(row.properties as string) as { demo?: unknown }).demo === true;

/** How a task repeats, without the moment at which it was done: on two devices, that is another one for the same thing. */
function repeatSays(repeats: SQLInputValue | undefined): string | null {
  if (typeof repeats !== "string") return null;
  const { closed: _, ...says } = JSON.parse(repeats) as { closed?: string };
  return JSON.stringify(says);
}

/** Stands for what it says. Two that are equal need no choice. */
export function hashOf({ row, bookmarked, partOf = [], trashed, turns }: SyncDoc): string {
  // Only where a task repeats, so that everything else stands for the same as before there was that.
  const repeats = turns ? null : repeatSays(row.repeats);
  const says = turns ? [CHAT_SAYS.map((name) => row[name] ?? null), turns.map(turnSays)] : [[...RECORD_SAYS.map((name) => row[name] ?? null), ...(repeats ? [repeats] : [])], !!bookmarked, partOf.map(([whole]) => whole).sort(), !!trashed];
  return createHash("sha256").update(JSON.stringify(says)).digest("hex");
}

/** The rules are for what comes from an app or a website. What the user typed has neither. */
export function isExcluded(kind: SyncKind, { row }: SyncDoc, rules: ExclusionRules): boolean {
  if (kind === "chat") return false;
  const [appName, bundleId, url] = ["appName", "bundleId", "url"].map((name) => { const value = (JSON.parse(row.properties as string) as Row)[name]; return typeof value === "string" && value ? value : undefined; });
  if (!appName && !bundleId && !url) return false;
  const site = url && URL.canParse(url) ? new URL(url).host : url;
  return !evaluateIngestFilter({ kind: "capture", appName, bundleId, site, title: row.title as string, body: row.body as string }, rules).allowed;
}

/** The texts in JSON as they were said. In the JSON itself, a line break is an n in front of the next word. */
const textsIn = (value: unknown): string[] => (typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(textsIn) : []);

export type HeldBack = "excluded" | "secret";
/**
 * Why something that is chosen does not go all the same. Asked with what goes, right before it does. A chat counts as a whole: one with a
 * hole in it would say something else.
 */
export function heldBack(kind: SyncKind, doc: SyncDoc, rules: ExclusionRules): HeldBack | undefined {
  const { title, body, tags, properties } = doc.row, said = [title, body, tags, properties, ...(doc.turns ?? []).flatMap(({ message, reply, files, web }) => [message, reply, files, web])].filter((text) => typeof text === "string").join("\n");
  const inside = [tags, properties, ...(doc.turns ?? []).flatMap(({ files, web }) => [files, web])].flatMap((json) => (typeof json === "string" ? textsIn(JSON.parse(json)) : []));
  if (isExcluded(kind, doc, rules) || !evaluateIngestFilter({ kind: "notification", title: "", body: [said, ...inside].join("\n") }, rules).allowed) return "excluded";
  return [said, ...inside].some((text) => scrubSecrets(text) !== text) ? "secret" : undefined;
}

export interface Difference { field: string; mine: unknown; theirs: unknown }

/** What the user decides about, field by field. Of a chat it is what was said from where the two part. */
export function differences(mine: SyncDoc, theirs: SyncDoc): Difference[] {
  const found: Difference[] = [], put = (field: string, a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) found.push({ field, mine: a, theirs: b }); };
  const value = (name: string, { row }: SyncDoc) => name === "tags" || name === "properties" ? JSON.parse(row[name] as string) as unknown : row[name] ?? null;
  for (const name of mine.turns ? CHAT_SAYS : RECORD_SAYS) put(name, value(name, mine), value(name, theirs));
  if (!mine.turns && repeatSays(mine.row.repeats) !== repeatSays(theirs.row.repeats)) put("repeats", ...([mine, theirs].map(({ row }) => (typeof row.repeats === "string" ? JSON.parse(row.repeats) as unknown : null)) as [unknown, unknown]));
  put("bookmarked", !!mine.bookmarked, !!theirs.bookmarked);
  put("partOf", mine.partOf?.map(([whole]) => whole), theirs.partOf?.map(([whole]) => whole));
  put("trashed", !!mine.trashed, !!theirs.trashed);
  if (mine.turns && theirs.turns) {
    const [a, b] = [mine.turns.map(turnSays), theirs.turns.map(turnSays)];
    let same = 0;
    while (same < a.length && a[same] === b[same]) same++;
    const said = (turns: Row[]) => turns.slice(same).map(({ message, reply }) => ({ message, reply }));
    put("turns", said(mine.turns), said(theirs.turns));
  }
  return found;
}
