import type { TaskRepeat } from "./calendar/repeat.js";
import type { CaptionLanguage } from "./captions/captions.js";
import type { RetrievalOptions } from "./memory/retrieval.js";
import type { Language } from "./languages.js";
import type { SolumText } from "./texts.js";
import type { AccountRow } from "./models/accountIds.js";
import type { MemoryPageListing, MemoryPageOutline } from "./memory/links.js";
import type { Forgotten, MemoryVersions } from "./memory/versions.js";

// Shared contracts for @solum/core, @solum/daemon, and @solum/desktop.

export type ProvenanceTag =
  | "user_direct"
  | "approved_plan"
  | "web"
  | "mail"
  | "contacts"
  | "calendar"
  | "drive"
  | "docs"
  | "sheets"
  | "slides"
  | "forms"
  | "meet"
  | "tasks"
  | "message"
  | "notification"
  | "ocr"
  | "file"
  | "tool_output"
  | "agent_service";

export type ProtectedActionType =
  | "send_message"
  | "send_email"
  | "http_post"
  | "shell_exec"
  | "delete_record"
  | "memory_commit_upper"
  | "vm_command"
  | "agent_service_call"
  | "settings_change"
  | "create_record"
  | "change_record"
  | "run_job"
  | "team_search_preview"
  | "team_search_member";

export interface ExecutionGateRequest {
  action: ProtectedActionType;
  target: string;
  provenance: ProvenanceTag;
  actor: string;
  approvalId?: string;
  approvedTarget?: string;
  approvedAction?: ProtectedActionType;
  summary?: string;
}

export interface ExecutionGateDecision {
  allowed: boolean;
  reason: string;
  provenance: ProvenanceTag;
  action: ProtectedActionType;
  target: string;
  checkedAt: string;
}

export interface ExclusionRules {
  excludeApps: string[];
  excludeNotifications: {
    apps: string[];
    keywords: string[];
  };
}

export interface IngestCandidate {
  kind: "capture" | "notification" | "file" | "message";
  appName?: string;
  bundleId?: string;
  /** The host of the page that a capture shows. */
  site?: string;
  title?: string;
  body?: string;
}

export interface IngestFilterResult {
  allowed: boolean;
  matchedRule?: string;
}

export type RecordType =
  | "task"
  | "event"
  | "note"
  | "project"
  | "artifact"
  | "capture"
  | "dashboard";

export type RecordStatus = "inbox" | "todo" | "in_progress" | "done" | "archived";

export interface AttachmentMeta {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  relativePath: string;
  kind: "file" | "image" | "folder";
  uploadedAt: string;
}

export interface OneDbRecord {
  id: string;
  type: RecordType;
  title: string;
  body: string;
  status: RecordStatus;
  priority: "low" | "medium" | "high";
  dueAt?: string;
  startAt?: string;
  endAt?: string;
  /** Of a task that repeats: how, and which one of the series this is. */
  repeat?: TaskRepeat;
  /** Set while the record is bookmarked. */
  bookmarkedAt?: string;
  /** Ids of the records it is part of, such as the project of a task. Left out when there are none. */
  partOf?: string[];
  tags: string[];
  properties: Record<string, unknown>;
  provenance: ProvenanceTag;
  attachments: AttachmentMeta[];
  createdAt: string;
  updatedAt: string;
}

export interface DashboardWidgetSpec {
  id: string;
  kind: "kpi" | "status_bar" | "record_list" | "timeline";
  title: string;
  query: {
    type?: RecordType;
    status?: RecordStatus;
    tag?: string;
    limit?: number;
  };
  metric?: "count" | "overdue" | "completed_pct";
}

/** Which records a part of a widget is about. Each list says "any of these", and one that is left out leaves nothing out. */
export interface WidgetQuery extends Pick<DashboardWidgetSpec["query"], "limit"> {
  types?: RecordType[];
  statuses?: RecordStatus[];
  priorities?: OneDbRecord["priority"][];
  tags?: string[];
  /** Each of them is in the title. */
  words?: string;
  when?: WidgetWhen;
  sort?: "due" | "start" | "done" | "created" | "changed" | "title" | "priority";
}
/** Days of the calendar of this computer, counted from the day on which the widget is looked at. A week begins on Monday. */
export interface WidgetWhen {
  /** "due" is the day that something is for: its due date, or when it begins if it has none. */
  by: "due" | "start" | "done" | "created" | "changed";
  in: "overdue" | "today" | "tomorrow" | "this_week" | "this_month" | "next_days" | "last_days";
  /** Of next_days and last_days, today included. */
  days?: number;
}
export type WidgetButton = { do: "check_off" | "write_note"; label?: string } | { do: "ask_home"; question: string; label?: string };

/**
 * One part of a widget of the user's own: a `DashboardWidgetSpec` that knows more kinds and can say more in its query. What it may have
 * is in widgets/description.ts, and docs/widgets.md describes it. It never has code, HTML or an address of the web.
 */
export interface WidgetPart extends Partial<Pick<DashboardWidgetSpec, "title">> {
  kind: "kpi" | "record_list" | "check_list" | "progress" | "chart" | "clock" | "countdown" | "text" | "buttons" | "usage";
  /** Requests made by Solum. The time period follows the calendar of this computer. */
  period?: "today" | "this_week" | "this_month" | "last_7_days" | "last_30_days";
  groupBy?: "total" | "model" | "day";
  query?: WidgetQuery;
  tone?: "neutral" | "info" | "success" | "warning" | "destructive";
  /** Of a chart. */
  style?: "bar" | "line";
  /** Of a countdown: a day, or a local time with hour and minute. */
  to?: string;
  /** Of a clock: a name such as "Asia/Tokyo". Without it, the time of this computer. */
  zone?: string;
  /** The user's own words. */
  text?: string;
  buttons?: WidgetButton[];
}

export interface WidgetSpec {
  version: 1;
  title: string;
  size: "small" | "medium" | "large";
  parts: WidgetPart[];
}

export interface LiveDashboardSpec {
  id: string;
  /** Solum chose the titles itself. Nothing from outside can set this. */
  drawnBySolum?: true;
  title: string;
  description: string;
  prompt?: string;
  widgets: DashboardWidgetSpec[];
  createdAt: string;
  updatedAt: string;
}

/** `custom:` is followed by the id of a memory plugin. */
export type MemorySystemKind = "memory-forest" | "llm-wiki" | `custom:${string}`;
export type MemoryLayer = "xltm" | "ltm" | "mtm" | "stm" | "daily" | "wiki";

export interface MemorySearchHit {
  path: string;
  title: string;
  layer: MemoryLayer;
  line: number;
  excerpt: string;
  /** From when the line is: the day or month in it or in a heading above, else the day on which the page was changed last. Missing where the memory cannot tell. */
  date?: string;
  dateOf?: "line" | "page";
  /** Two more lines of the page at most, where they match about as well. */
  also?: { line: number; excerpt: string; date?: string }[];
  score: number;
  /** What each part of the search says, from 0 to 1. Only parts that were used are here. */
  scores?: MemoryHitScores;
  system: MemorySystemKind;
  /**
   * Who wrote it: agents by the name that they gave, or `THE_USER`. `NOBODY` stands for lines that nobody is known to have written.
   * Missing when the memory cannot tell.
   */
  authors?: string[];
}

export interface MemoryHitScores {
  keyword?: number;
  /** Similar in meaning. */
  vector?: number;
  /** By names, folders, headings and links. */
  hierarchy?: number;
  /** How close together the words of the query are. */
  rerank?: number;
}

export interface MemoryTimelineEntry {
  date: string;
  path: string;
  title: string;
  layer: MemoryLayer;
  excerpt: string;
  /**
   * Who wrote it: agents by the name that they gave, or `THE_USER`. `NOBODY` stands for lines that nobody is known to have written.
   * Missing when the memory cannot tell.
   */
  authors?: string[];
}

export interface MemoryProposal {
  id: string;
  system: MemorySystemKind;
  path: string;
  layer: MemoryLayer;
  /** Empty in listProposals once it is committed or rejected. */
  content: string;
  mode: "append" | "replace";
  baseRevision: string;
  authorModel: string;
  /** What the agent calls itself, and its session. */
  agent?: string;
  session?: string;
  provenance: ProvenanceTag;
  evidenceRefs: string[];
  status: "pending" | "committed" | "rejected";
  createdAt: string;
  committedAt?: string;
  rejectedAt?: string;
  revisionId?: string;
  /** Set by listProposals on a pending proposal whose page has changed, so it can only be rejected. */
  stale?: boolean;
}

/** Required with approved_plan. Bound to `memory_commit_upper` and the proposal id. */
export type MemoryApproval = Pick<ExecutionGateRequest, "approvalId" | "approvedAction" | "approvedTarget">;

/**
 * The exact change the owner reviewed (#524): the SHA-256 hex digest of the pending proposal's reviewed fields —
 * id, path, layer, mode, base revision and text (`forestProposalReviewDigest`). An adapter given a review must check
 * the digest against the pending proposal it is about to commit inside its own commit lock, before any gate, audit or
 * page write, and refuse when it differs; an adapter that cannot check a review must refuse a commit that carries
 * one rather than ignore it.
 */
export interface ReviewedChange {
  digest: string;
}

export interface MemoryExportEntry {
  path: string;
  title: string;
  layer: MemoryLayer;
  content: string;
  updatedAt: string;
}

/**
 * What a memory can do and what is known of it, so that somebody can choose. What nobody has told Solum is "unknown", never left out.
 * A text in `says` comes from a plugin itself, in its own words, and Solum has not checked it.
 */
export interface MemoryAbout {
  /** Who finds pages: Solum in the way that the settings say, or the memory itself. */
  search: "solum" | "own" | "unknown";
  pages: "edit" | "read";
  /** Whether Solum shows where the links between pages lead. */
  links: boolean;
  /** Whether pages can be copied to another memory and exported. */
  copy: boolean;
  /** How long something stays. */
  keeps: "until-changed" | "own-rules" | "unknown" | { says: string };
  /** What leaves this computer because of the memory itself, apart from what a model gets for an answer. */
  outside: "nothing" | "unknown" | { says: string | false };
}

export interface MemoryAdapterStatus {
  /** False for a catalog entry. Its pages and proposals have not been read. */
  connected?: boolean;
  kind: MemorySystemKind;
  /** Set for a memory plugin. */
  name?: string;
  rootDir: string;
  fileCount: number;
  pendingProposals: number;
  currentRevision: string;
  /** Set when Solum only reads this memory, and something else maintains it. */
  readOnly?: boolean;
  /** The folder the user connected, while it cannot be reached. `rootDir` is the built-in one until it is back. */
  unavailableDir?: string;
  /** Set by solumd. Another one after each connection, reload, loss of the folder and start of solumd, also for the same folder. */
  instance?: string;
  /** Set for a memory plugin by solumd: the folder its code is loaded from. */
  pluginDir?: string;
  /** Why a memory gives no answers at the moment. */
  problem?: string;
  /** Missing for one that is not loaded, such as a plugin in safe mode. */
  about?: MemoryAbout;
}

/** What copying pages from one memory to another would do. */
export interface MemoryCopyPreview {
  pages: number;
  /** Those that are there already with the same text. Nothing happens to them. */
  same: number;
  /** Those that get a number, because another page has their name. */
  renamed: number;
  /** Stands for exactly these pages and what is there. */
  digest: string;
}

export interface PageMark { /** Of the text. */ hash: string; /** What the file had when it was read. */ stamp?: string }

export interface MemoryAdapter {
  readonly kind: MemorySystemKind;
  readonly rootDir: string;
  init(): Promise<void>;
  status(): Promise<MemoryAdapterStatus>;
  /**
   * An adapter with a search of its own may ignore `retrieval`, but never `only`: a page that it turns down is not read and changes
   * nothing about the others. One that cannot do that finds nothing then.
   */
  /** False for one that cannot search within some of its pages only. Its answer to `only` is then always empty, which does not mean that nothing is there. */
  readonly searchesPart?: false;
  search(query: string, options?: { limit?: number; layer?: MemoryLayer; retrieval?: RetrievalOptions; only?: (path: string) => boolean }): Promise<MemorySearchHit[]>;
  read(relPath: string, lineStart?: number, lineEnd?: number): Promise<{ path: string; content: string; totalLines: number; revision: string }>;
  /** Oldest first, and `limit` keeps the oldest. With `newest` it is the other way round. A call with an aborted `signal` ends early. */
  timeline(options?: { since?: string; until?: string; subject?: string; limit?: number; newest?: boolean; signal?: AbortSignal;
    /** Only entries by this one. The authors in `onAuthors` are those of all entries that were looked at, before this. */
    author?: string; onAuthors?: (authors: string[]) => void;
    /** Called when entries between the days asked for can be missing for another reason than `limit`. */
    onIncomplete?: () => void }): Promise<MemoryTimelineEntry[]>;
  proposeWrite(input: {
    path: string;
    layer: MemoryLayer;
    content: string;
    mode?: "append" | "replace";
    baseRevision: string;
    authorModel: string;
    agent?: string;
    session?: string;
    provenance: ProvenanceTag;
    evidenceRefs: string[];
    /**
     * `pageHash` of the page as its editor saw it, also when there was none. It takes the place of `baseRevision`: other pages
     * may have changed since, but this one may not, whoever changed it. Otherwise it rejects with a StalePageError.
     */
    seen?: string;
    /** Ids of proposals by the same author that still wait. This one has what they said and takes their place. It rejects when one of them was decided meanwhile. */
    replaces?: string[];
  }): Promise<MemoryProposal>;
  /**
   * Stands for the text of a page now, or null without the page. With the one from `before`, a page that is the same is not read again.
   * Missing when only another program can tell, because this is asked again and again.
   */
  markOf?(path: string, before?: PageMark | null): Promise<PageMark | null>;
  /** Many at once, such as an import, with an error in place of each one that is refused. All of them wait for the user. */
  proposeAll(inputs: Parameters<MemoryAdapter["proposeWrite"]>[0][]): Promise<(MemoryProposal | Error)[]>;
  /** All pages without their texts. Missing when the memory does not give out its list. */
  outlines?(): Promise<MemoryPageOutline[]>;
  /** The same without a wait for a large memory that was never read, for a screen that asks again as long as `reading` is there. */
  outlinesSoon?(): Promise<MemoryPageListing>;
  /**
   * The names of the pages, where the memory gives out no list with titles. To read one can still be refused, because only its own
   * program knows who may.
   */
  paths?(): Promise<string[]>;
  /** What the last `outlines` has left out, because it could not be read: paths of pages and folders. */
  unreadable?(): string[];
  commitWrite(
    proposalId: string,
    actor: string,
    provenance: ProvenanceTag,
    approval?: MemoryApproval,
    /** When given, the commit is bound to the exact change the owner reviewed: verified inside the commit lock; a mismatch is refused before any gate or write. */
    review?: ReviewedChange,
  ): Promise<{ revisionId: string; path: string }>;
  rejectWrite(proposalId: string, provenance: ProvenanceTag): Promise<MemoryProposal>;
  /**
   * Gives a page the text from before a change. `seen` is the `pageHash` of the page as somebody has looked at it beside that text.
   * Without it, a page that has changed since that change is refused.
   */
  rollback(revisionId: string, actor: string, provenance: ProvenanceTag, seen?: string): Promise<{ restoredRevision: string }>;
  /** Missing for a memory that somebody else looks after: Solum neither keeps its earlier texts nor deletes its pages. */
  readonly versions?: MemoryVersions;
  /** Removes for good what is older. 0 days is never. A page counts from when it was deleted, a version from when it was replaced. `versions` are those of other pages than `pages`. */
  forgetOld?(days: { versionDays: number; trashDays: number }, now?: Date): Promise<Forgotten & { pages: number }>;
  listProposals(): Promise<MemoryProposal[]>;
  /** Lists of proposals that could not be read any more. Each was kept, and a new one was begun. */
  damagedStates?(): Promise<{ file: string; at: string }[]>;
  exportEntries(): Promise<MemoryExportEntry[]>;
  /** What `importEntries` would do with these. Writes nothing. */
  previewImport?(entries: MemoryExportEntry[]): Promise<Omit<MemoryCopyPreview, "pages">>;
  importEntries(entries: MemoryExportEntry[], actor: string): Promise<{ imported: number }>;
  /** Refresh one importer-owned capture page, never overwriting a locally edited page. */
  upsertImportedCapture?(entry: MemoryExportEntry, previousPageHash?: string, copiedPageHashes?: string[]): Promise<string>;
}

export type SchedulerJobType =
  | "brief"
  | "nightly_maintenance"
  | "retrieval_eval"
  | "answer_eval"
  | "benchmark_eval"
  | "backup"
  | "reprise_sync"
  /** A prompt of the user at set times. See scheduler/ownJobs.ts. */
  | "own"
  /** Brought by an app plugin, which also runs it. */
  | "app_plugin"
  | "custom";

export type SchedulerOwner = "solum_daemon" | "external_mcp" | "disabled";

export interface SchedulerJob {
  id: string;
  name: string;
  type: SchedulerJobType;
  schedule: string;
  /** An IANA zone such as Europe/Stockholm that this job alone runs in, or absent to follow the scheduler setting. */
  timeZone?: string;
  owner: SchedulerOwner;
  enabled: boolean;
  description: string;
  lastRunAt?: string;
  lastStatus?: SchedulerRunRecord["status"];
  lastSummary?: string;
  lastProblems?: SchedulerRunRecord["problems"];
}

/** Of a run by the schedule that came late, or that stands for earlier times that had no run. */
export interface RunLate {
  /** The time that it was planned for. */
  due: string;
  /** How many times right before it had no run, because only the last one is caught up. Counted up to `MOST_MISSED`. */
  missed?: number;
  /** What Solum knows of itself at that time. Missing when it knows nothing, and then nothing is guessed. */
  why?: "started" | "asleep" | "busy" | "safe_mode" | "incognito" | "no_room";
  /** Of "asleep": from when until when the program did not go on. Of "started": only until when. */
  since?: string;
  until?: string;
}

export interface SchedulerRunRecord {
  id: string;
  jobId: string;
  jobName: string;
  jobType: SchedulerJobType;
  owner: SchedulerOwner;
  startedAt: string;
  finishedAt: string;
  /** "stopped" by the user, which is no failure. */
  status: "ok" | "error" | "stopped";
  summary: string;
  /** Of one that failed: what its first lines are, with the key of each that Solum wrote, so that the app can say it in its own language. None from before Solum kept them. */
  problems?: (string | SolumText)[];
  metrics: Record<string, number | string>;
  /** How many steps it has, when the job has some. */
  steps?: number;
  late?: RunLate;
}

export type GrokCompatibility = "unchecked" | "compatible" | "incompatible" | "unknown";

export interface ModelProviderInfo {
  id: string;
  name: string;
  kind: "cli" | "local" | "api" | "builtin";
  available: boolean;
  /** Installed executable and separate runtime-safety compatibility evidence (Grok CLI and Grok Build). */
  installed?: boolean;
  compatibility?: GrokCompatibility;
  /** Last definite sign-in status received in an explicit check on this device. */
  signedIn?: boolean;
  /** What the installed Grok version cannot do, when a required property is missing (#941). */
  compatibilityMissing?: string;
  command?: string;
  /** Explicit named CLI choice, not an additional provider. */
  provider?: string;
  model?: string;
  serviceTier?: "fast";
  note: string;
  /** By the words of its provider, what is sent to it may be used to improve it. */
  learns?: boolean;
  /** How long it can be told to think. Missing for one that has no such choice. */
  efforts?: readonly Effort[];
  /** Whether Solum can tell the program which of its models to use. */
  takesModel?: boolean;
  /** One account of the program, for the order of the programs and for names. It is no model that can be picked for a message. */
  account?: AccountRow;
  /** What is left of the plan that it uses, in percent. "reserve" is the part that the user keeps. Missing for one without a plan. */
  room?: { state: "room" | "unknown" | "reserve" | "used"; left?: number; resetsAt?: string };
  /** For "quota": the program or the account that it takes now. */
  takes?: string;
}

/** One chat of a messenger that the user connected. */
export interface ConnectedChat {
  id: string;
  name: string;
  people: string[];
  /** When there are any, only messages that start with one of them are for Solum. */
  names: string[];
  /** Whether answers there may come from tasks, events and notes, and not only from the memory. */
  records: boolean;
  /** The user has said that they are the one person in this chat and in every other one with this. These share the last turns and `records`. */
  joined?: true;
  enabled: boolean;
  /** Why the last check or answer failed. */
  problem?: string;
  /** For the app, to show the problem in its language. */
  problemText?: SolumText;
  /** When Solum last read the chat without a problem. */
  checkedAt?: string;
}

export interface ChannelAdapterInfo {
  id: "telegram" | "slack" | "whatsapp" | "imessage";
  name: string;
  protocol: string;
  /** Whether this version of Solum can use it. */
  available: boolean;
  configured: boolean;
  enabled: boolean;
  /** Every chat that Solum answers in, the first one first. */
  chats?: ConnectedChat[];
  /** The first of them. */
  chat?: { name: string; people: string[]; names: string[]; records: boolean };
  /** Chats where somebody wrote whom Solum does not answer, and about which the user has not decided. Without anything of what was written. */
  others?: { id: string; chat: { id: string; name: string; people: string[] } }[];
  /** Why the last check or answer failed, of the first chat where one did. */
  problem?: string;
  /** For the app, to show the problem in its language. */
  problemText?: SolumText;
  /** When Solum last read the chat without a problem. */
  checkedAt?: string;
  docsUrl: string;
}

export interface AgentServiceInfo {
  id: "grok-bot" | "generic-mcp" | "pickle" | "muse" | "dots";
  name: string;
  kind: "mcp-client" | "generic" | "inbox" | "manual";
  /** Setup capability is separate from observations of a particular registered token. */
  route?: "scoped-inbox" | "manual-email" | "unverified";
  status?: "not-registered" | "no-token" | "inbox-closed" | "not-seen" | "seen-recently" | "seen-before" | "unavailable";
  connected: boolean;
  enabled: boolean;
  provenanceRequired: boolean;
  description: string;
  configHint: string;
}

export interface RepriseMigrationReport {
  sourcePath: string;
  scanned: number;
  imported: number;
  updated?: number;
  filteredByExcludeApps: number;
  /** Older than the user keeps captures. */
  tooOld?: number;
  /** Keys and passwords that were taken out of the captures that came over. */
  secretsRemoved?: number;
  indexedInMemory: number;
  /** How many there are to look at, when the file says so. */
  total?: number;
  pictures?: number;
  recordings?: number;
  /** Pictures that Reprise has put into a movie, for which no picture came: Reprise kept no thumbnail beside them, or it was missing. */
  inMovies?: number;
  /** Of the pictures and recordings. */
  bytes?: number;
  /** The user stopped it. Another import goes on from there. */
  stopped?: true;
  /** Of the full-size pictures in movies: their movie is not in the folder of Reprise, or it gave no picture. */
  gone?: number;
  unread?: number;
  /** It stopped at the size that the user has seen and agreed to. */
  atLimit?: true;
  errors: string[];
}

/** What the full-size pictures of old screens would take, before they come. */
export interface RepriseFramesSize {
  /** Old screens that have only a small picture, or none. Those whose movie is not there are not in it. */
  count: number;
  gone: number;
  movies: { count: number; bytes: number };
  /** They come up to this size and not beyond. Worked out from a few that were read. */
  bytes: number;
  /** With what the largest movie takes for a while. */
  needs: number;
  /** Null when it is not known. */
  freeBytes: number | null;
}

/** How much an import from Reprise would bring, before it begins. */
export interface RepriseSize {
  encrypted: boolean;
  /** The library itself, with all texts in it. */
  libraryBytes: number;
  /** Missing where only the import can tell. */
  screens?: number;
  transcripts?: number;
  pictures: { count: number; bytes: number };
  recordings: { count: number; bytes: number };
  /** Movies of old screens, which stay with Reprise. */
  movies: { count: number; bytes: number };
  /** Files that an earlier import has brought. They are not counted above. */
  here: number;
  /** A folder could not be looked at, so there can be more. */
  unread: boolean;
  /** At most, on the drive of the workspace: without the files, and with them. */
  needs: { text: number; files: number };
  /** Null when it is not known. */
  freeBytes: number | null;
}

/** An import of a library that solumd does while the user goes on working. */
export interface RepriseImportState {
  id: string;
  running: boolean;
  /** "frames" brings the full-size pictures of old screens out of the movies of Reprise, and nothing else. */
  what: "library" | "frames";
  /** The first makes a copy that Solum can read, and the last makes what came over ready for the search. */
  step: "opening" | "reading" | "finishing";
  withFiles: boolean;
  /** With only the first of its problems. */
  report: RepriseMigrationReport;
  /** How many problems there are. */
  problems: number;
  /** Why it ended early. */
  error?: string;
  errorText?: SolumText;
}

export type AssistantIcon = "solum" | "sparkles" | "orbit" | "leaf" | "star" | "bot" | "moon" | "rabbit" | "cat" | "dog" | "panda" | "bird" | "turtle" | "snail" | "squirrel" | "fish" | "paw" | "flower" | "heart" | "cloud";
export type ThemePreference = "light" | "dark" | "system";
export type AccentPreset = "blue" | "purple" | "pink" | "orange" | "green" | "graphite";
/** Custom values are canonical #RRGGBB after settings validation. */
export type AccentPreference = AccentPreset | `#${string}`;
export type DensityMode = "compact" | "comfortable" | "spacious";
/** How large text is drawn in the app. */
export type TextSize = "default" | "large" | "larger";
/** "system" follows the computer's Reduce Motion setting, "on" always leaves animations out, "off" keeps them. */
export type ReducedMotionPreference = "system" | "on" | "off";
export type LanguagePreference = "system" | Language;
/** Who answers in the chat: the model that the person picked, or with Quota the program with the most left of its plan. */
export type ChatRouting = "manual" | "quota";
/**
 * How the model of one request was chosen. "auto" is for workers and jobs, which also go by how hard the work is. "auto_quota" stands
 * only in what earlier versions have stored.
 */
export type ModelRoutingMode = ChatRouting | "auto" | "auto_quota";
export type OpenAiAuthMode = "codex-cli" | "chatgpt-oauth";
/** How long to think, from the least to the most. Each provider has some of them. */
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";
/** "auto" leaves it to the provider, and for a worker or a job to how hard its work is. */
export type ReasoningEffort = "auto" | Effort;
export type TaskCategory = "chat" | "coding" | "analysis" | "quick_lookup" | "local_private";
/** What a model can be chosen for: the main one for conversation ("chat"), and the others. */
export type ModelRole = TaskCategory | "summary" | "writing";
/** How strong a model of one provider is, next to its others. */
export type Tier = "light" | "standard" | "top";
export interface RoleSettings {
  /** Empty follows the general choice. */
  effort: "" | ReasoningEffort;
  /** No weaker and no stronger model is chosen for this role. */
  min: Tier; max: Tier;
  /** The models for this role, best first. Empty follows the general order. */
  order: string[];
}
/** With "strict", agents can only read and propose memory. */
export type GateStrictness = "strict" | "standard";

/**
 * What the user chose about a picture of the screen going to a model that is not on this computer (#520). Empty until the
 * first time Solum asks (when a picture would go to such a model); then remembered: `always`, `text_only` (only the text of
 * the screen, never the picture), `local_only` (only a model on this computer: neither the picture nor its text goes
 * elsewhere) or `never` (no model gets the picture). "This time only" is never stored.
 */
export type PictureOutsideChoice = "" | "always" | "text_only" | "local_only" | "never";
export type SettingsSection = "general" | "appearance" | "models" | "memory" | "connections" | "scheduler" | "privacy" | "usage" | "advanced";

export interface SolumSettings {
  general: {
    /** Local cosmetic identity only. An empty name uses the localized Home label. */
    assistantName: string;
    assistantIcon: AssistantIcon;
    defaultLandingView: "Dashboard" | "Home" | "One DB" | "Memory" | "Scheduler" | "Connections" | "Security";
    /** How One DB opens without a saved view. "last" is what this computer used last in this workspace. */
    defaultRecordView: "Board" | "Table" | "Gallery" | "Calendar" | "last";
    globalShortcut: string;
    quickCaptureShortcut: string;
    meetingShortcut: string;
    captionsShortcut: string;
    answerShortcut: string;
    /** The key to draw on the screen and ask about the marked part (#954), in every app. Empty for none. */
    freezeShortcut: string;
    /** How long nobody speaks before the captions look for an answer by themselves, while the user has that on. */
    answerPauseMs: number;
    language: LanguagePreference;
    /** A small message in the app when something new needs the user. The bell counts them either way. */
    noticePopups: boolean;
    /** The icon of the app shows how many of them nobody has seen yet, or a dot where the system takes no number. */
    noticeBadge: boolean;
    /** Solum may add one short line of its own at the end of an answer when the moment is there, the way a person would (#952). On from the start. */
    personalTouches: boolean;
    /** Only on a Mac: on power, it does not fall asleep by itself while a Task works. */
    awakeForTasks: boolean;
    /** Look once a day whether there is a newer version. Off, Solum asks only when the user presses the button. */
    updateCheck: boolean;
    /** Get it and put it in place when nothing is running and nobody uses the window. Only with `updateCheck`. */
    updateInstall: boolean;
    updateChannel: "stable" | "beta";
    /** Tell when a task is due and before an event begins. */
    dueReminders: boolean;
    /** The hour at which a task or an event of a whole day is told. */
    dueDayHour: number;
    /** So many minutes before its time. 0 is at its time. */
    dueTaskLeadMin: number;
    dueEventLeadMin: number;
    /** Held down, what is said comes into the message of the chat, from everywhere in Solum. A short press listens until the next one. */
    voiceShortcut: string;
    /** What is spoken into the message field of a chat. Empty is the language of the captions, and without one that of the app. */
    voiceLanguage: "" | CaptionLanguage;
    /** Letting go of the microphone button of a chat also sends the message. */
    voiceSendOnRelease: boolean;
    /** Voice input may use a speech recognition that cannot promise to keep the sound on this computer. */
    voiceElsewhere: boolean;
    /** Answers to spoken messages are read aloud. */
    voiceAnswers: boolean;
    /** The voice of this computer for that, by its address there. Empty, or one that is not here, leaves it to the language of the answer. */
    voiceAnswerVoice: string;
    voiceAnswerSpeed: "slow" | "normal" | "fast" | "faster";
    /** Quick write (#185): three shortcuts of the Mac app that put words at the cursor of another app. Off until the user turns it on. */
    quickWrite: boolean;
    quickWriteDictateShortcut: string;
    quickWriteAskShortcut: string;
    quickWriteTypeShortcut: string;
    /** A model sets the punctuation of what was dictated. */
    quickWriteCleanUp: boolean;
    /** Besides the request and what is selected, the model gets the text of the window in front and notes from the memory. */
    quickWriteContext: boolean;
    /** Whether a short text of a model is shown before it is inserted, too. */
    quickWritePreview: "always" | "long";
    /** A short list of what was inserted, on this computer. */
    quickWriteHistory: boolean;
    /** False until the user finishes the first-run Setup. A new workspace opens Setup by itself until then. */
    onboardingCompleted: boolean;
    /**
     * Whether the person has been given the choice of the memory: Setup's Workspace & Memory page was finished
     * after #935, or the one-time line on the Dashboard about it was closed. A workspace set up with the old
     * fault has false, and sees that line once.
     */
    memoryChoiceOffered: boolean;
  };
  appearance: {
    theme: ThemePreference; accent: AccentPreference; density: DensityMode;
    sidebarDefaultOpen: boolean; inspectorDefaultOpen: boolean;
    /** Follow the system Reduce Motion setting, always reduce motion, or keep animations. */
    reducedMotion: ReducedMotionPreference;
    /** Stronger secondary and tertiary text, separators and focus ring. */
    highContrast: boolean;
    /** Scales all text of the app: Default, Large (115%) or Larger (130%). */
    textSize: TextSize;
    /** Live captions. The size is in pixels, the backdrop in percent, and the place in percent of the room that is left around them. */
    captionSize: number; captionColor: "white" | "yellow" | "black"; captionBackdrop: number; captionLines: number; captionX: number; captionY: number;
    /** What is spoken. Empty for the language of the app. */
    captionSpoken: "" | CaptionLanguage;
    /** What captions are translated to when the user asks for it. */
    captionTarget: "" | CaptionLanguage;
  };
  models: {
    routingMode: ChatRouting; defaultProvider: string; openaiAuthMode: OpenAiAuthMode;
    reasoningEffort: ReasoningEffort;
    /** Who answers a question about a marked part of the screen: the soonest model of the chosen program, or the same as in the chat. */
    screenAnswers: "quick" | "chat";
    /** The user's order of the programs. A connected one that is not in it comes after those that are, see `programOrder`. */
    providerPriority: string[];
    /** The programs that neither Quota nor the choice for workers and jobs asks. */
    providersOff: string[];
    /** The model that the user picked for a role of workers and jobs. Empty leaves it to the choice by the work. */
    taskOverrides: Record<ModelRole, string>; monthlyBudgetUsd: number; autoFallbackOnRateLimit: boolean;
    /** What becomes of a chat message when the service of its model is not reached: say so, send it later, or ask a model on this computer. */
    whenOffline: "tell" | "wait" | "local";
    roles: Record<ModelRole, RoleSettings>;
    /** Let the selected LLM create inert local Task proposals from explicit direct Home work requests. */
    autoTaskProposals: boolean;
    /** The program's own names of its models, by provider and strength. One without a name is the program's own choice. */
    tierModels: Record<string, Partial<Record<Tier, string>>>;
    /** What Quota leaves of each limit until a day before it resets, in percent by provider. DEFAULT_RESERVE where none is given. */
    reserves: Record<string, number>;
    /** Quota takes turns, instead of using first what would expire first. */
    quotaTurns: boolean;
    /**
     * Where Solum stops choosing a model in a budget period, in tokens in and out by model id. It is Solum's own count of finished
     * requests and no hard cap. A model without one has no limit.
     */
    tokenLimits: Record<string, number>;
    /** The same for a day, from midnight to midnight. */
    dailyTokenLimits: Record<string, number>;
    /** The same for all models together, except those in Ollama. 0 is no limit. */
    tokenCapDay: number; tokenCapMonth: number;
    /** A notice when a program reports that this much of one of its limits is used, once for each window. */
    limitWarnings: boolean; limitWarningPct: number;
    /** Settings → Models ("Tell me about new models"): check configured providers for newly available models and ask before switching. Off, nothing is checked or announced. */
    newModelNotices: boolean;
    /**
     * A yes to a model whose terms say that it may learn from what is sent to it, by model id, for the exact version of those
     * terms. Solum chooses such a model only while its version stands here.
     */
    learnsConsent: Record<string, string>;
  };
  memory: {
    activeSystem: MemorySystemKind; autoIndexCaptures: boolean;
    defaultSearchLimit: number; timelineWindowDays: number;
    retrievalMode: "hybrid" | "keyword" | "vector" | "hierarchy";
    keywordWeight: number; vectorWeight: number; hierarchyWeight: number; rerank: boolean;
    /** An embedding model in Ollama on this computer. Empty means that pages are not compared by meaning with it. */
    embeddingModel: string;
    /**
     * Search by meaning with OpenAI's embeddings: one of OPENAI_EMBEDDING_MODELS, and empty when it is off. Nothing goes to OpenAI
     * before `openaiEmbeddingAgreed` matches exactly what the user was shown.
     */
    openaiEmbedding: string;
    /** What may go to OpenAI for it: "pages", "records" and "captures". The app starts with pages and records; captures are off until chosen. */
    openaiEmbeddingSources: string[];
    /** The exact wording, model and places the user agreed to (see meaningConsent). Empty until they agreed. */
    openaiEmbeddingAgreed: string;
    /** The memory plugin that Home may search, or empty. It gets words of the question, and can be a program that sends them on, so a yes counts for this one alone. */
    homePlugin: string;
  };
  connections: {
    mcpServerEnabled: boolean; mcpHttpEnabled: boolean; repriseCaptureEnabled: boolean;
    captureIntervalSec: number;
    /** The address for Grok Bot is the one on a VM that a tunnel leads from. The tunnel itself is the user's. */
    tailscaleBridgeEnabled: boolean;
    /**
     * Whether agents connected to Solum may read the Timeline: the moments of the screen, through the tools of the Timeline, a
     * search or a record read by id (#957). On unless the user switches it off, because that is what was allowed before the switch.
     */
    agentTimelineEnabled: boolean;
  };
  scheduler: {
    /** Off pauses every job. Each one can still be run by hand. */
    enabled: boolean;
    /** Such as Asia/Seoul. Empty means the zone of this computer. */
    timeZone: string;
    /** A memory eval with a lower score than this is a notice. 0 means none is. */
    evalAlertPct: number;
    /** The model that writes the questions of the retrieval eval, and gets the text of the pages for that. Empty for none. */
    questionModel: string;
    /** Writes the first lines of the morning brief. Empty means that no model does, and nothing of it is sent. */
    briefModel: string;
  };
  privacy: {
    /** Restricts Home chat only, including queued chat. */
    homeLocalOnly: boolean;
    homeWebSearch: boolean;
    /** Automatic post-meeting summary is off unless the local-only method was chosen. */
    meetingAutoSummary: "off" | "solum-local";
    gateStrictness: GateStrictness;
    /** How long a change that an agent over MCP asks for waits for a yes: an hour, until nine in the evening, or a day. */
    agentAskWait: "hour" | "evening" | "day";
    /** Marks text from elsewhere that reads like orders to a model. It changes nothing about what is allowed. */
    flagSuspiciousDirectives: boolean;
    excludeApps: string[]; excludeNotificationApps: string[]; excludeNotificationKeywords: string[];
    /** Leaves out a capture that was taken while a password field was active. */
    skipSecureFields: boolean;
    /** Takes what looks like a key or a password out of the text of a capture before it is stored. */
    scrubCaptures: boolean;
    /** Takes personal data out of every request to a model that does not run on this computer, and puts it back into the answer. */
    privateMode: boolean;
    /** With private mode: no model gets anything that does not run on this computer. */
    privateLocalOnly: boolean;
    /** Names and other words that private mode takes out, because they cannot be told by how they look. */
    privateNames: string[];
    /** Keeps word for word what goes to models and tools, in the log of it. Off forgets what was kept. */
    keepSentText: boolean;
    /** How long that log goes back. 0 keeps it all. */
    sentRetentionDays: number;
    /** Whether a picture of the screen may go to a model outside this computer (#520). Empty: not asked yet. A choice for this computer, never brought back by a backup or an export. */
    pictureOutside: PictureOutsideChoice;
    /** The user answered the telemetry question. Until then, sharing stays off and nothing is sent. */
    telemetryAsked: boolean;
    /** Share anonymous usage. Off unless the user opts in. This preference is not authorization to collect. */
    telemetryShare: boolean;
    /** Always false in this version. A later collection policy must ask again before this can become true. */
    telemetryCollectionAuthorized: boolean;
  };
  usage: {
    showCompactIndicator: boolean; showEstimatedBadges: boolean;
    quotaWarningThresholdPct: number; resetDayOfMonth: number;
  };
  advanced: {
    /** Captures older than this are removed every night. 0 keeps them all. */
    dataRetentionDays: number;
    /** Captures are removed oldest first when they take more than this many GB, every night. 0 keeps them all. */
    captureStorageLimitGB: number;
    /** Pictures of captures older than this are made half the size every night. 0 keeps them as they are. */
    shrinkCapturePicturesDays: number;
    /** The sound of meetings older than this is removed every night, and their text stays. 0 keeps it all. */
    soundRetentionDays: number;
    /** Records that have been in the trash for longer are removed for good every night. 0 keeps them all. */
    trashRetentionDays: number;
    /** Days until an earlier version of a memory page is removed for good. 0 keeps them all. */
    versionRetentionDays: number;
    /** Where backups go. Empty until the user has chosen a folder. */
    backupDir: string;
    /** How many of the backups that the scheduler makes stay. */
    backupsKept: number;
  };
}

type DeepPartial<T> = T extends unknown[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;
export type SettingsPatch = DeepPartial<SolumSettings>;
