import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { OneDb } from "../db/oneDb.js";
import { assertNotIncognito } from "../incognito/session.js";
import { ForestError, runForest, type ForestRunner } from "../memory/agentForest.js";
import { ForestAgent } from "../memory/forestAgent.js";
import { handToForest, takesNone } from "../memory/forestIntake.js";
import { removeSecrets } from "../security/scrubSecrets.js";
import type { MemorySystemKind } from "../types.js";
import { told } from "../texts.js";
import { AgentHistoryError, StaleAgentHistoryError } from "./errors.js";
import { inLanes } from "./lanes.js";
import { scanExport, scanLocal, type AgentRecordRole, type ReadAgentRecord, type ScanOptions, type SourceScan } from "./records.js";
import { computerWith, localHistory, sha256Hex, sourceIdOf, unsupportedProgramName, type AgentHistoryProvider, type HistoryComputer } from "./sources.js";
import { AgentHistoryStore, ledgerOf, type StagedAgentRecord } from "./store.js";

/**
 * First-run Memory Forest bootstrap from existing agent histories (#622): a preview freezes the approved source IDs and
 * content hashes, the date/exclusion scope and the destination Forest identity into a receipt. The import replans once
 * before the first write and refuses a stale receipt with nothing staged. After that the approved batch is frozen in
 * `agent_history_records`: an interrupted run resumes only that batch, never records that arrived after approval.
 *
 * Raw records are evidence in staging, apart from derived memory. They are never added to Main and never call the chat
 * import destination (`Conversations`, `importChats`). What this reads as tool calls and tool output is data: it is
 * kept in staging with role `tool` and is not handed over as something the owner said.
 */

export interface AgentHistoryForest {
  /** The Memory Forest folder. */
  dir: string;
  /** The agent of that forest that Solum brings the records in as. */
  agent: string;
  /** Of Solum as an agent there, see `ForestAgentInfo`. With it, only what was said is read, and what a lane of the forest has already stays out. */
  key?: string;
}

/** The memory of Solum as the destination: pages are proposed there, and the user approves each one. */
export interface AgentHistoryMemory {
  dir: string;
  memory: MemorySystemKind;
}

/** The destination forest, bound into the preview receipt: another folder, agent or setup is another forest. */
export interface ForestIdentity {
  dir: string;
  real: string;
  agent: string;
  /** Hash of `.forest/setup/<agent>.json`, or `memory:<kind>` for a memory of Solum, which has no such file. */
  setup: string;
  key?: string;
}

export interface AgentHistoryScope {
  /** First day (`YYYY-MM-DD`, UTC) or moment kept, inclusive. */
  since?: string;
  /** Last day (`YYYY-MM-DD`, UTC, to its end) or moment kept, inclusive. */
  until?: string;
  /** Sessions left out: `provider:sessionId` as in the preview, or the bare session ID. */
  excludeSessions?: string[];
  /** A record with any of these in its text (case-insensitive) is left out before anything is kept. */
  excludeTerms?: string[];
  /** Folders whose conversations are left out, as `projects` of a preview names them. "" stands for those without a folder. */
  excludeProjects?: string[];
}

export interface NormalizedScope {
  since?: string;
  until?: string;
  excludeSessions: string[];
  excludeTerms: string[];
  /** Missing when there is none, so that a receipt from before stays the same. */
  excludeProjects?: string[];
}

export interface AgentHistorySourceChoice {
  /** The id of a source that detection showed. */
  id: string;
  /** Where it is. Needed for an export chosen by hand, and checked against the id. */
  path?: string;
}

export interface AgentHistoryRequest {
  sources: AgentHistorySourceChoice[];
  scope?: AgentHistoryScope;
  forest: AgentHistoryForest | AgentHistoryMemory;
}

export interface AgentHistoryCounts {
  /** Records of the approved batch: in scope, not excluded, not private, deduplicated. */
  records: number;
  owner: number;
  agent: number;
  /** Tool calls and tool output: kept as data for a forest, and left out and only counted for a memory of Solum. */
  data: number;
  sessions: number;
  /** Out of the date range or excluded by session or term. */
  excluded: number;
  /** Marked private, incognito or no-share by the source. */
  private: number;
  /** Harness text, sidechains and subagents: not a conversation of the owner. */
  leftOut: number;
  /** Same stable message ID or scoped content digest: in this plan, or handed over before in this workspace. */
  duplicates: number;
  malformed: number;
  unreadable: number;
  /** Records whose text had at least one credential masked before anything was kept. */
  redacted: number;
  /** Said in a folder of somebody else's home on this computer. Always left out. */
  otherPeople: number;
  /** What a lane of the connected forest has already, also when its own agents have brought it there. */
  inForest?: number;
}

export interface AgentHistorySourceSummary {
  id: string;
  provider: string;
  name: string;
  root: string;
  contentHash: string;
  files: number;
  bytes: number;
  records: number;
  excluded: number;
  duplicates: number;
  malformed: number;
}

export interface AgentHistorySessionSummary {
  key: string;
  provider: string;
  sessionId: string;
  records: number;
  since: string;
  until: string;
}

/** What was said in one folder. */
export interface AgentHistoryProject {
  /** The folder, "" for conversations without one. */
  folder: string;
  records: number;
  characters: number;
  sessions: number;
  since: string;
  until: string;
}

export interface AgentHistoryPreview {
  /** Stands for exactly this preview. The import takes no other. */
  receipt: string;
  forest: ForestIdentity;
  scope: NormalizedScope;
  sources: AgentHistorySourceSummary[];
  counts: AgentHistoryCounts;
  /** Of the approved records. */
  since?: string;
  until?: string;
  sessions: AgentHistorySessionSummary[];
  /** The one with the newest conversation first. */
  projects: AgentHistoryProject[];
}

/** One batch for the Memory Forest's raw intake lane (`forest intake --from=jsonl`). */
export interface AgentHistoryHandover {
  receipt: string;
  forest: ForestIdentity;
  /** JSONL lines `{at, session, role, text, id}`: only what the owner or an agent said. Empty when the batch is only data. */
  transcript: string;
  /** Goes before the others when the batch does not begin with something that the owner said, because the forest waits for that. It has it once all the same. */
  opener?: string;
  /** Position of the first record of the batch in the frozen batch. */
  first: number;
  /** Records in the batch. */
  count: number;
  total: number;
}

export type AgentHistoryHandOver = (batch: AgentHistoryHandover) => Promise<void>;

export interface AgentHistoryImportOptions {
  computer?: HistoryComputer;
  /** Records per handover. Default 200. */
  batchSize?: number;
  /** Hands over at most this many batches; a later call with the same receipt goes on from the fixed batch. */
  batches?: number;
  signal?: AbortSignal;
  /** Receives one batch. Default: `forest intake` for the destination forest. */
  handOver?: AgentHistoryHandOver;
  now?: () => string;
}

export interface AgentHistoryImportResult {
  receipt: string;
  /** Records staged for the first time by this call (the frozen batch). */
  staged: number;
  /** True when this call continued a batch that was staged before, without reading the sources again. */
  resumed: boolean;
  /** Records handed over by this call. */
  handed: number;
  total: number;
  remaining: number;
  done: boolean;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const AGENT_ID = /^[a-z0-9][a-z0-9-]*$/;

function instant(value: string, end: boolean): string {
  const text = value.trim();
  if (DAY.test(text)) {
    const time = Date.parse(`${text}T00:00:00.000Z`);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== text) throw new TypeError(`Not a date: ${value}`);
    return new Date(end ? time + 86_400_000 - 1 : time).toISOString();
  }
  const time = Date.parse(text);
  if (!Number.isFinite(time)) throw new TypeError(`Not a date: ${value}`);
  return new Date(time).toISOString();
}

/** As words that the user keeps out are compared. A name that comes from the Finder has "한" in parts, and people type it whole. */
export const plainWords = (text: string) => text.normalize("NFC").toLowerCase();

export function normalizeScope(scope: AgentHistoryScope = {}): NormalizedScope {
  const since = scope.since?.trim() ? instant(scope.since, false) : undefined;
  const until = scope.until?.trim() ? instant(scope.until, true) : undefined;
  if (since && until && since > until) throw new TypeError("The date range ends before it begins.");
  const unique = (values: string[] | undefined, lower = false) => [...new Set((values ?? []).map((value) => (lower ? plainWords(value.trim()) : value.trim())).filter(Boolean))].sort();
  return { ...(since && { since }), ...(until && { until }), excludeSessions: unique(scope.excludeSessions), excludeTerms: unique(scope.excludeTerms, true), ...(scope.excludeProjects?.length && { excludeProjects: [...new Set(scope.excludeProjects)].sort() }) };
}

/** The forest as it is on disk now. Another folder, agent or setup record is another forest. */
export function forestIdentity(forest: AgentHistoryForest | AgentHistoryMemory): ForestIdentity {
  if ("memory" in forest) return { dir: resolve(forest.dir), real: realpathSync(forest.dir), agent: "", setup: `memory:${forest.memory}` };
  const dir = resolve(forest.dir), agent = forest.agent.trim();
  if (!AGENT_ID.test(agent)) throw new TypeError(`Not an agent ID of a Memory Forest: ${JSON.stringify(agent).slice(0, 80)}`);
  let real: string;
  try {
    real = realpathSync(dir);
  } catch {
    throw new AgentHistoryError(`There is no Memory Forest folder at ${dir}.`);
  }
  if (!lstatSync(real).isDirectory()) throw new AgentHistoryError(`The Memory Forest is not a folder: ${dir}`);
  let setup: string;
  try {
    setup = sha256Hex(readFileSync(join(real, ".forest", "setup", `${agent}.json`)));
  } catch {
    throw new AgentHistoryError(`The Memory Forest at ${dir} has not set up "${agent}" as an agent.`);
  }
  return { dir, real, agent, setup, ...(forest.key && { key: forest.key }) };
}

const DIGEST_VERSION = "agent-history/1";

/** Binds the role, the original time and the redacted text: the same message from two sources deduplicates, two different ones do not. */
export function contentDigest(role: string, at: string, text: string): string {
  return sha256Hex(JSON.stringify([DIGEST_VERSION, role, at, text.trim()]));
}

const PREVIEW_VERSION = "agent-history-preview/1";
const receiptOf = (workspaceDir: string, forest: ForestIdentity, scope: NormalizedScope, scans: SourceScan[], records: { recordId: string; digest: string }[]) =>
  sha256Hex(JSON.stringify([PREVIEW_VERSION, workspaceDir, forest, scope, scans.map((scan) => [scan.id, scan.provider, scan.contentHash]), records.map((record) => [record.recordId, record.digest])]));

async function scanChoice(choice: AgentHistorySourceChoice, computer: Required<HistoryComputer>, options: ScanOptions): Promise<SourceScan> {
  const id = choice.id;
  if (id.startsWith("export:")) {
    const path = choice.path?.trim();
    if (!path) throw new AgentHistoryError("An export source needs the path of the export.");
    const full = resolve(path);
    if (sourceIdOf("export", full) !== id) throw new AgentHistoryError(`The export at ${full} is not the source ${id} that this request names.`);
    const info = await lstat(full).catch(() => undefined);
    if (!info || info.isSymbolicLink() || !(info.isDirectory() || info.isFile())) throw told(AgentHistoryError, "There is no folder, zip or JSON file at {path}.", { path: full });
    return scanExport(full, options);
  }
  for (const provider of ["claude-code", "codex"] as const) {
    const history = await localHistory(provider, computer);
    if (sourceIdOf(provider, history.root) !== id) continue;
    if (history.state === "denied") throw told(AgentHistoryError, "This agent history cannot be read: {folder}", { folder: history.root });
    if (history.state !== "available") throw told(AgentHistoryError, "There is no agent history of {name} at {folder}.", { name: history.name, folder: history.root });
    return scanLocal(provider, computer, options);
  }
  const unsupported = unsupportedProgramName(id);
  if (unsupported) throw new AgentHistoryError(`Solum does not read ${unsupported} histories yet.`);
  throw new AgentHistoryError(`Unknown agent history source: ${id}`);
}

export interface PlannedRecord extends StagedAgentRecord {
  position: number;
}

export interface AgentHistoryPlan {
  preview: AgentHistoryPreview;
  records: PlannedRecord[];
}

/** In the home folder of another user of this computer. What was done there is not the owner's to bring in without a look. */
export function isOtherPersons(folder: string, home: string): boolean {
  const homes = /^(?:\/(?:Users|home)\/|[A-Za-z]:[\\/]Users[\\/])([^\\/]+)/, person = homes.exec(folder);
  // "Shared" on a Mac and "Public" on Windows are everybody's.
  if (!person || ["Shared", "Public"].includes(person[1]!)) return false;
  const same = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return same(person[0]) !== same(home) && !same(folder).startsWith(same(home) + "/");
}

export const sessionKey = (provider: string, sessionId: string) => `${provider}:${sessionId}`;
const ROLE_RANK: Record<AgentRecordRole, number> = { owner: 0, agent: 1, tool: 2 };

/** The preview with the records behind it. Reads the chosen sources, writes nothing. */
export async function planAgentHistory(db: OneDb, request: AgentHistoryRequest, computer: Required<HistoryComputer>): Promise<AgentHistoryPlan> {
  if (!request.sources?.length) throw new TypeError("Choose at least one agent history to bring in.");
  const forest = forestIdentity(request.forest), scope = normalizeScope(request.scope);
  const store = new AgentHistoryStore(db);
  const chosen = [...new Map(request.sources.map((choice, index) => [choice.id, { choice, index }])).values()].sort((a, b) => (a.choice.id < b.choice.id ? -1 : 1));
  const scans: SourceScan[] = [];
  for (const { choice } of chosen) scans.push(await scanChoice(choice, computer, { speechOnly: "memory" in request.forest || !!request.forest.key }));

  const candidates: { record: ReadAgentRecord; source: number }[] = [];
  scans.forEach((scan, source) => { for (const record of scan.records) candidates.push({ record, source }); });
  // Oldest first; within the same millisecond what the owner said comes before the agent's answer and its tools.
  candidates.sort((a, b) => {
    const left = a.record, right = b.record;
    if (left.at !== right.at) return left.at < right.at ? -1 : 1;
    if (left.role !== right.role) return ROLE_RANK[left.role] - ROLE_RANK[right.role];
    if (left.provider !== right.provider) return left.provider < right.provider ? -1 : 1;
    return left.recordId < right.recordId ? -1 : left.recordId > right.recordId ? 1 : 0;
  });

  const inside = ({ at }: { at: string }) => (scope.since === undefined || at >= scope.since) && (scope.until === undefined || at <= scope.until);
  const toForest = !("memory" in request.forest), internal = new Set(toForest ? ownWork(candidates.map(({ record }) => record)) : []), ledger = ledgerOf(forest);
  const dated = forest.key ? candidates.filter(({ record }) => inside(record)) : [];
  const there = dated.length ? await inLanes(forest.real, dated[0]!.record.at, dated.at(-1)!.record.at) : () => false;

  const summaries: AgentHistorySourceSummary[] = scans.map((scan) => ({
    id: scan.id, provider: scan.provider, name: scan.name, root: scan.root, contentHash: scan.contentHash,
    files: scan.files, bytes: scan.bytes, records: 0, excluded: 0, duplicates: 0, malformed: scan.malformed,
  }));
  const counts: AgentHistoryCounts = {
    records: 0, owner: 0, agent: 0, data: 0, sessions: 0,
    excluded: 0, private: scans.reduce((sum, scan) => sum + scan.private, 0), leftOut: scans.reduce((sum, scan) => sum + scan.leftOut, 0),
    duplicates: 0, malformed: scans.reduce((sum, scan) => sum + scan.malformed, 0), unreadable: scans.reduce((sum, scan) => sum + scan.unreadable, 0),
    redacted: 0, otherPeople: 0,
  };
  counts.data = scans.reduce((sum, scan) => sum + scan.tools, 0);
  const projects = new Map<string, AgentHistoryProject & { keys: Set<string> }>();
  const records: PlannedRecord[] = [];
  const ids = new Set<string>(), digests = new Set<string>();
  const sessions = new Map<string, AgentHistorySessionSummary>();

  for (const { record, source } of candidates) {
    const summary = summaries[source]!;
    const key = sessionKey(record.provider, record.sessionId);
    if (isOtherPersons(record.project, computer.home)) {
      counts.otherPeople++;
      continue;
    }
    if (internal.has(key)) {
      counts.leftOut++;
      continue;
    }
    const excluded = !inside(record) || scope.excludeProjects?.includes(record.project) || scope.excludeSessions.includes(key) || scope.excludeSessions.includes(record.sessionId)
      || scope.excludeTerms.some((term) => plainWords(record.text).includes(term));
    if (excluded) {
      counts.excluded++;
      summary.excluded++;
      continue;
    }
    // Before anything is persisted or handed over: what looks like a credential is masked, never kept.
    const { text, removed } = removeSecrets(record.text);
    const digest = contentDigest(record.role, record.at, text);
    if (ids.has(record.recordId) || digests.has(digest) || store.imported(ledger, record.recordId, digest)) {
      counts.duplicates++;
      summary.duplicates++;
      continue;
    }
    if (there(record)) {
      counts.inForest = (counts.inForest ?? 0) + 1;
      continue;
    }
    ids.add(record.recordId);
    digests.add(digest);
    const planned: PlannedRecord = {
      position: records.length, recordId: record.recordId, provider: record.provider, sessionId: record.sessionId, at: record.at,
      role: record.role, text, locator: record.locator, digest, redactions: removed, project: record.project,
    };
    records.push(planned);
    summary.records++;
    counts.records++;
    if (record.role === "owner") counts.owner++;
    else if (record.role === "agent") counts.agent++;
    else counts.data++;
    if (removed > 0) counts.redacted++;
    const session = sessions.get(key) ?? { key, provider: record.provider, sessionId: record.sessionId, records: 0, since: record.at, until: record.at };
    session.records++;
    if (record.at < session.since) session.since = record.at;
    if (record.at > session.until) session.until = record.at;
    sessions.set(key, session);
    // They come oldest first.
    const project = projects.get(record.project) ?? { folder: record.project, records: 0, characters: 0, sessions: 0, since: record.at, until: record.at, keys: new Set<string>() };
    project.records++;
    project.characters += text.length;
    project.sessions = project.keys.add(key).size;
    project.until = record.at;
    projects.set(record.project, project);
  }
  counts.sessions = sessions.size;
  const receipt = receiptOf(db.workspaceDir, forest, scope, scans, records);
  const preview: AgentHistoryPreview = {
    receipt, forest, scope, sources: summaries, counts,
    ...(records[0] && { since: records[0].at }),
    ...(records.at(-1) && { until: records.at(-1)!.at }),
    sessions: [...sessions.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    projects: [...projects.values()].sort((a, b) => (a.until < b.until ? 1 : a.until > b.until ? -1 : a.folder < b.folder ? -1 : 1)).map(({ keys: _, ...project }) => project),
  };
  return { preview, records };
}

/** What would come in: the approved records and counts. Reads the chosen sources, writes nothing. */
export async function previewAgentHistory(db: OneDb, request: AgentHistoryRequest, options: { computer?: HistoryComputer } = {}): Promise<AgentHistoryPreview> {
  return (await planAgentHistory(db, request, computerWith(options.computer))).preview;
}

const HOME = /^(?:\/(?:Users|home)\/[^/]+|[A-Za-z]:[\\/]Users[\\/][^\\/]+)(?=[\\/]|$)/;
/** The lines that a forest gets. `place` is what leads back to the source, with the folder, which the forest cannot know otherwise. */
export function transcriptOf(records: readonly StagedAgentRecord[]): string {
  return records.filter((record) => record.role !== "tool").map((record) => JSON.stringify({
    at: record.at, session: sessionKey(record.provider, record.sessionId), role: record.role === "owner" ? "owner" : "agent", text: record.text, id: record.recordId,
    source: { place: record.locator + (record.project && ` in ${record.project.replace(HOME, "~")}`) },
  }) + "\n").join("");
}

/** A session that the keeper of a forest was started for opens with this line. It is no conversation, and the forest takes in nothing of a file that opens so. */
const opensAsWork = (text: string) => /^\ufeff?[ \t]*MEMORY_FOREST_INTERNAL[ \t]*(?:\n|\r|$)/.test(text);
/** `records` are the oldest first. */
function ownWork(records: readonly ReadAgentRecord[]): string[] {
  const first = new Map<string, boolean>();
  for (const { role, provider, sessionId, text } of records) if (role === "owner" && !first.has(sessionKey(provider, sessionId))) first.set(sessionKey(provider, sessionId), opensAsWork(text));
  return [...first].filter(([, work]) => work).map(([key]) => key);
}

/**
 * Brings the approved batch of this receipt into staging and hands it over to the Memory Forest in batches.
 *
 * The first call replans and takes no receipt but the one of the same sources, scope and forest; on a difference it
 * throws `StaleAgentHistoryError` and writes nothing. The approved batch is then frozen in one transaction. A batch
 * that fails (or a later call with `batches`) leaves the batch and its checkpoint as they are: the next call with the
 * same receipt resumes only those frozen records and does not read the sources again, so it needs no `request`.
 */
export async function importAgentHistory(db: OneDb, request: AgentHistoryRequest | undefined, receipt: string, options: AgentHistoryImportOptions = {}): Promise<AgentHistoryImportResult> {
  assertNotIncognito(db);
  const store = new AgentHistoryStore(db), now = options.now ?? (() => new Date().toISOString());
  const resumed = store.get(receipt) !== undefined;
  let staged = 0;
  if (!resumed) {
    if (!request) throw told(AgentHistoryError, "There is nothing here to go on with.");
    const plan = await planAgentHistory(db, request, computerWith(options.computer));
    if (plan.preview.receipt !== receipt) {
      throw told(StaleAgentHistoryError, "Stale preview: the agent histories, the choice or the Memory Forest have changed since the preview was made. Nothing was imported. Look at the new preview first.");
    }
    db.transaction(() => {
      assertNotIncognito(db);
      store.create(receipt, JSON.stringify(plan.preview.scope), JSON.stringify(plan.preview.forest), plan.records.length, now());
      for (const record of plan.records) store.addRecord(receipt, record.position, record);
      if (!plan.records.length) store.finish(receipt, now());
    });
    staged = plan.records.length;
  }
  const row = store.get(receipt)!;
  const forest = JSON.parse(row.forest) as ForestIdentity, total = row.total;
  if (row.state === "done") return { receipt, staged, resumed, handed: 0, total, remaining: 0, done: true };

  const handOver = options.handOver ?? forestIntake(db);
  const batchSize = Math.min(1000, Math.max(1, Math.floor(options.batchSize ?? 200)));
  const maxBatches = options.batches ?? Infinity;
  let handedNow = 0;
  for (let batch = 0; batch < maxBatches; batch++) {
    if (options.signal?.aborted) break;
    const pending = store.pending(receipt, batchSize);
    if (!pending.length) {
      db.transaction(() => { assertNotIncognito(db); store.finish(receipt, now()); });
      break;
    }
    const transcript = transcriptOf(pending);
    // The checkpoint moves only after the forest has taken this batch: a failure leaves it pending for a retry. A batch of
    // tool data alone has nothing spoken to hand over; its records stay in staging as data.
    const speaks = pending.find(({ role }) => role === "owner"), opener = speaks && !opensAsWork(speaks.text) ? undefined : store.said(receipt).find(({ text }) => !opensAsWork(text));
    if (transcript) await handOver({ receipt, forest, transcript, ...(opener && { opener: transcriptOf([opener]) }), first: pending[0]!.position, count: pending.length, total });
    db.transaction(() => {
      assertNotIncognito(db);
      store.markHanded(receipt, pending, now(), ledgerOf(forest));
    });
    handedNow += pending.length;
  }
  const count = store.counts(receipt);
  return { receipt, staged, resumed, handed: handedNow, total, remaining: count.remaining, done: store.get(receipt)!.state === "done" };
}

/** For a forest whose settings or answers keep these messages out. `note` is in its own words. */
export const leftOut = (note: string) => told(ForestError, "The forest did not take these messages: {reason}", { reason: note });

function ensureForest(forest: ForestIdentity): void {
  let real: string | undefined, setup: string | undefined;
  try {
    real = realpathSync(forest.real);
    setup = sha256Hex(readFileSync(join(forest.real, ".forest", "setup", `${forest.agent}.json`)));
  } catch {
    // Reported below as another forest or none.
  }
  if (real !== forest.real || setup !== forest.setup) {
    throw told(ForestError, "This is not the forest any more in which you have set Solum up, or it was set up there in another way. Nothing goes there until you do that again: {folder}", { folder: forest.dir });
  }
}

/** The forest as it is now, when it is still the one of the user's yes. Its answers can be others by now, such as those about who keeps it. */
function sameForest(db: OneDb, forest: ForestIdentity, run: ForestRunner): string {
  if (!forest.key) { ensureForest(forest); return forest.real; }
  const { real, id, key, conversations } = new ForestAgent(db, run).need();
  if (key !== forest.key || id !== forest.agent) throw told(ForestError, "These conversations are for another forest, or for one that you have set Solum up in anew since. Take this back, and choose them again: {folder}", { folder: forest.dir });
  if (conversations === "none") throw takesNone();
  return real;
}

/**
 * Hands one batch to the raw intake lane of the destination forest through its own `forest intake --from=jsonl`
 * command (the same handover the chats use). The forest keeps each record by the ID in its line, so a retried batch is
 * not taken twice. Nothing else of the forest is written here.
 */
export function forestIntake(db: OneDb, run: ForestRunner = runForest): AgentHistoryHandOver {
  // The forest goes by the name of a file. What it has once left out by its settings it never takes from that name, also when the settings are others.
  const once = randomUUID().slice(0, 8);
  return async ({ forest, receipt, transcript, opener = "" }) => {
    const root = sameForest(db, forest, run);
    if (!transcript) return;
    const { whole, note } = await handToForest(db.workspaceDir, run, { root, agent: forest.agent, name: `${forest.agent}-${receipt.slice(0, 12)}-${once}`, lines: opener + transcript });
    // It says that it has read all, also when its settings had it leave all out.
    if (note && whole) throw leftOut(note);
    if (!whole) throw told(ForestError, "The forest has not taken every message yet. “Go on” tries the same ones again, and none is there twice.");
  };
}
