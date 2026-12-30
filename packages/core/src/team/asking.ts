import { randomUUID } from "node:crypto";
import { HAPPENED, RecordSearch, type RecordSearchFilters } from "../db/recordSearch.js";
import { folders, pageHash, titleOf } from "../memory/memoryForest.js";
import { answerPrompt, cite, passageOf, type RecordAnswer } from "../models/recordAnswers.js";
import type { RetrievalItemMeta } from "../security/retrievalRbac.js";
import { retrievalPolicyNeedsTags } from "../security/retrievalRbac.js";
import type { RecordType } from "../types.js";
import {
  gateCandidate, gateCandidates, MALFORMED_TAGS, pageCandidate, pageTagsOf, recordCandidate, type RetrievalRbac,
} from "./retrievalGate.js";
import { memoryPlace, readable, readableRecords, type Caller, type EntryId, type EntryKind, type Team } from "./team.js";

const PATIENCE_MS = 5_000, FRESH_MS = 60_000;
/** Checks at a source system that run at the same time. */
const AT_ONCE = 8;
/** Pages whose front matter is read at the same time before a search gated by tags. */
const PAGES_AT_ONCE = 16;
const RECORDS_IN_PROMPT = 10, PAGES_IN_PROMPT = 5;

export interface TeamHit { id: EntryId; title: string; type: RecordType | "page"; at?: string; excerpt: string }
export interface TeamText { id: EntryId; title: string; type: RecordType | "page"; at?: string; text: string }
export interface TeamSource extends TeamHit { number: number; cited: boolean }
export interface TeamPrompt { prompt: string; sources: TeamSource[] }
export type TeamAnswer = Required<Pick<RecordAnswer, "answer" | "support">> & { sources: TeamSource[] };

/** The tags of a record as the retrieval filter reads them. A value that cannot be read counts as one malformed tag, which keeps the record back. */
function tagsOf(raw: unknown): string[] {
  try {
    const parsed: unknown = JSON.parse(String(raw));
    return Array.isArray(parsed) && parsed.every((tag) => typeof tag === "string") ? parsed : [""];
  } catch {
    return [""];
  }
}

/**
 * One question of somebody, and the only way to read for them: the tools `search` and `read` that a model may call, the list of other
 * tools, and the request to a model. Each of these looks at the rights again. What is kept back answers like what does not exist.
 * With a `rbac` of the company, the roles and groups of the asker are a second gate in front of every candidate (#159), so what it
 * keeps back never enters a ranking, a count, a request or a citation.
 */
export class Asking {
  private readonly id = randomUUID();
  private readonly held = new Set<string>();
  private readonly used = new Set<string>();
  /** Everything that has left here for this question. Nobody can tell what of it a model has used, so all of it counts as used. */
  private readonly given = new Set<EntryId>();
  /** Entry ids that the company policy kept back, only to count them once in the log. They are never given out. */
  private readonly withheld = new Set<string>();
  /** The stored policy last written into this question's log row, as `id` and revision; empty when none applied. */
  private loggedPolicy?: string;

  private constructor(private readonly team: Team, private readonly caller: Caller, private readonly person: string, private readonly explicitRbac?: RetrievalRbac) {}

  /** The id of this question's row in `team_log`: the row that holds the number kept back and the stored policy that applied. */
  get logId(): string { return this.id; }

  static async open(team: Team, { channel, id, agent }: Caller, rbac?: RetrievalRbac): Promise<Asking> {
    const { sqlite } = team.db;
    const row = sqlite.prepare("SELECT p.id FROM team_identities i JOIN team_people p ON p.id = i.person_id WHERE i.channel = ? AND i.external_id = ? AND p.active = 1").get(channel, id);
    // No person has the empty id, so every look finds nothing.
    const asking = new Asking(team, { channel, id, ...(agent && { agent }) }, (row?.id as string | undefined) ?? "", rbac);
    sqlite.prepare("INSERT INTO team_log (id, at, person_id, channel, agent) VALUES (?, ?, ?, ?, ?)").run(asking.id, new Date(asking.now()).toISOString(), row?.id ?? null, channel, agent ?? null);
    // The log names the policy that applies to the question from its start (#159).
    asking.gate();
    await asking.look({ again: true });
    return asking;
  }

  private now() { return (this.team.options.now ?? Date.now)(); }
  private rights(write = false) { return { write, now: this.now(), freshMs: this.team.options.freshMs ?? FRESH_MS }; }
  /** Which memory the pages of this question are in, as the start of their entry ids (`page:<here><path>`). */
  private get pagePlace() { return `${memoryPlace(this.team.db, this.team.hub.active)}:`; }

  /**
   * The company policy gates of this question as they are now (#159): the stored active policy with the caller's stored role and
   * group keys, and an explicit `rbac` that `team.ask` was given. When both are there a candidate has to pass **both**, so a
   * looser explicit `rbac` cannot open what the stored policy keeps back; either one keeping it back, or a malformed one of
   * them, keeps it back. Empty when no policy applies, which reads under the lists alone as before. A stored policy with no key
   * for the caller gives an empty principal, which the filter denies everything for; a caller who is not a known person never
   * gets anything through it either.
   */
  private gate(): RetrievalRbac[] {
    const stored = this.team.retrievalPolicy();
    this.recordPolicy(stored);
    const gates: RetrievalRbac[] = [];
    if (stored) {
      const keys = this.person ? this.team.memberships(this.person) : null;
      gates.push({ principal: { id: this.person, roles: keys?.roles ?? [], groups: keys?.groups ?? [] }, policy: stored.policy });
    }
    if (this.explicitRbac) gates.push(this.explicitRbac);
    return gates;
  }

  /**
   * What the gates of this question are made of right now (the stored policy with its revision or none, the person's stored
   * keys, an explicit rbac) as text, so that a change during an await is seen (#159).
   */
  private gateKey(): string {
    const stored = this.team.retrievalPolicy();
    const keys = this.person ? this.team.memberships(this.person) : null;
    return JSON.stringify([stored ? [stored.id, stored.revision, stored.policy] : null, keys, this.explicitRbac ?? null]);
  }

  /** Writes the id and revision of the stored policy into the log row of this question, and nothing else about it. */
  private recordPolicy(stored: { id: string; revision: number } | null): void {
    const key = stored ? `${stored.id}\u0000${stored.revision}` : "";
    if (this.loggedPolicy === key) return;
    this.loggedPolicy = key;
    this.team.db.sqlite.prepare("UPDATE team_log SET policy_id = ?, policy_revision = ? WHERE id = ?").run(stored?.id ?? null, stored?.revision ?? null, this.id);
  }

  /**
   * Whether the company policy of this question lets one candidate in: a record by its tags, a page by its path and the tags
   * of its front matter. Without a policy every candidate passes, as before. A candidate that is kept back is counted in the
   * log, and its id is never given out.
   */
  private permits(gates: readonly RetrievalRbac[], meta: RetrievalItemMeta): boolean {
    if (!gates.length) return true;
    if (gateCandidate(gates, meta)) return true;
    this.withheld.add(meta.id);
    return false;
  }

  /** What the policy needs to know about a record entry, or nothing when it is not a record. */
  private recordMetaOf(id: string): RetrievalItemMeta | undefined {
    if (!id.startsWith("record:")) return undefined;
    const recordId = id.slice("record:".length);
    const row = this.team.db.sqlite.prepare("SELECT tags FROM records WHERE id = ?").get(recordId);
    return row ? recordCandidate(recordId, tagsOf(row.tags)) : undefined;
  }

  /**
   * The front matter tags of every page of this memory that the lists of the server let this person read, when a gate names
   * tags (#159), so that the policy decides on a page before the memory searches and ranks it. A gate that names paths
   * alone needs none of them, and then this is undefined and no page is read for it. A memory that gives out no list of its
   * pages (`outlines`) has nothing that could prove a page's tags, so the map stays empty and the gate keeps its pages back.
   */
  private async pageTags(gates: readonly RetrievalRbac[], place: string): Promise<Map<string, readonly string[]> | undefined> {
    if (!gates.some(({ policy }) => retrievalPolicyNeedsTags(policy))) return undefined;
    const { hub } = this.team, mine = this.readable("page"), tags = new Map<string, readonly string[]>();
    let paths: string[];
    try { paths = (await hub.active.outlines?.() ?? []).map(({ path }) => path).filter((path) => mine.has(place + path)); }
    catch { return tags; }
    for (let i = 0; i < paths.length; i += PAGES_AT_ONCE) {
      await Promise.all(paths.slice(i, i + PAGES_AT_ONCE).map(async (path) => {
        try { tags.set(path, pageTagsOf((await hub.read(path)).content)); }
        // A page that cannot be read cannot prove its tags, and a page missing from the map is given as unreadable too.
        catch { tags.set(path, MALFORMED_TAGS); }
      }));
    }
    return tags;
  }

  /** Which entries of a kind somebody may read right now. */
  private readable(kind: EntryKind, write = false): Set<string> {
    const { sql, values } = readable(kind, this.person, this.caller, this.rights(write));
    return new Set(this.team.db.sqlite.prepare(sql).all(values).map(({ ref }) => ref as string));
  }
  private allowed(ids: Iterable<string>, write = false): Set<string> {
    const all = new Set((["record", "page", "tool"] as const).flatMap((kind) => [...this.readable(kind, write)].map((ref) => `${kind}:${ref}`)));
    return new Set([...ids].filter((id) => all.has(id)));
  }

  /**
   * Asks the systems of the sources whether this person may read there: those that have not said so lately, or with `again` all, or all
   * behind `ids`. A source whose list here says no already is not asked.
   */
  private async look({ again = false, ids }: { again?: boolean; ids?: readonly string[] } = {}): Promise<void> {
    const { db: { sqlite }, options: { check, patienceMs = PATIENCE_MS, freshMs = FRESH_MS } } = this.team, now = this.now();
    const sources = sqlite.prepare(`SELECT s.id, s.system, s.place FROM team_sources s WHERE s.system IS NOT NULL
        AND EXISTS (SELECT 1 FROM team_people WHERE id = ?1 AND active = 1)
        AND s.id IN (SELECT object FROM team_access WHERE who = 'everyone' OR who = 'person:' || ?1 OR who IN (SELECT 'group:' || group_id FROM team_members WHERE person_id = ?1))
        AND (?2 OR NOT EXISTS (SELECT 1 FROM team_checks c WHERE c.person_id = ?1 AND c.source_id = s.id AND c.asked_at > ?3 AND c.asked_at <= ?4))
        AND (?5 IS NULL OR s.id IN (SELECT e.source_id FROM team_entries e WHERE e.id IN (SELECT value FROM json_each(?5))
          OR e.id IN (SELECT from_id FROM team_made_from WHERE entry_id IN (SELECT value FROM json_each(?5)))))`)
      .all(this.person, again ? 1 : 0, now - freshMs, now, ids ? JSON.stringify(ids) : null) as { id: string; system: string; place: string }[];
    if (!sources.length) return;
    const identities = sqlite.prepare("SELECT channel, external_id AS id FROM team_identities WHERE person_id = ?").all(this.person).map((row) => ({ channel: row.channel as string, id: row.id as string }));
    const stop = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    // For all of them together, so that many sources of a slow system do not add up.
    const late = new Promise<false>((done) => { timer = setTimeout(() => { done(false); stop.abort(); }, patienceMs); });
    // Of two answers the one to the later question counts, whichever came first, and of the same moment the no. A time ahead of now is of a clock that was wrong.
    const save = sqlite.prepare(`INSERT INTO team_checks VALUES (?1, ?2, ?3, ?4) ON CONFLICT DO UPDATE SET allowed = CASE WHEN asked_at = ?4 THEN min(allowed, ?3) ELSE ?3 END, asked_at = ?4
      WHERE asked_at <= ?4 OR asked_at > ?5`);
    const queue = [...sources];
    const work = async () => {
      for (let source = queue.shift(); source; source = queue.shift()) {
        const { id, system, place } = source, asked = this.now();
        const answer = stop.signal.aborted || !check ? false
          : await Promise.race([Promise.resolve().then(() => check({ id: this.person, identities }, { id, system, place }, stop.signal)).then((yes) => yes === true, () => false), late]);
        save.run(this.person, id, answer ? 1 : 0, asked, this.now());
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, work));
    } finally {
      clearTimeout(timer);
    }
  }

  private note(ids: Iterable<EntryId> = []): void {
    const { db } = this.team;
    db.transaction(() => {
      const add = db.sqlite.prepare("INSERT OR IGNORE INTO team_log_given SELECT id, ? FROM team_log WHERE id = ?");
      for (const id of ids) { this.given.add(id); add.run(id, this.id); }
      db.sqlite.prepare("UPDATE team_log SET held = ?, tools = ? WHERE id = ?").run(this.held.size + this.withheld.size, JSON.stringify([...this.used]), this.id);
    });
  }

  private async find(query: string, { limit, records = limit, pages = limit, ...filters }: RecordSearchFilters & { limit: number; records?: number; pages?: number }): Promise<TeamHit[]> {
    const { db, hub } = this.team;
    const gates = this.gate();
    // What the gates were made of before anything is awaited, so a change while the searches run keeps what was found back.
    const gateKey = this.gateKey();
    const found = await new RecordSearch(db).searchAmong(query, () => readableRecords(this.person, this.caller, this.rights()), {
      ...filters, limit: records,
      // Candidates that the company policy keeps back are gone before anything is ranked or counted, so they move nothing either.
      ...(gates.length ? { keep: ({ recordId, tags }: { recordId: string; tags: readonly string[] }) => this.permits(gates, recordCandidate(recordId, tags)) } : {}),
    });
    for (const id of found.held) this.held.add(`record:${id}`);
    const place = this.pagePlace;
    let mine: Set<string> | undefined;
    const withFilters = Object.values(filters).some((value) => value !== undefined);
    // A gate that names tags decides a page by its front matter, so those are read before the memory is searched: what the
    // policy keeps back is then in no ranking either. A gate that names paths alone reads no page for it.
    const tags = gates.length && !withFilters ? await this.pageTags(gates, place) : undefined;
    const inMemory = withFilters ? [] : await hub.search(query, { limit: pages, only: (path) => {
      mine ??= this.readable("page");
      const id = `page:${place}${path}`;
      if (!mine.has(place + path)) { this.held.add(id); return false; }
      return this.permits(gates, tags ? pageCandidate(id, path, tags.get(path) ?? MALFORMED_TAGS) : pageCandidate(id, path));
    } });
    const hits: TeamHit[] = [
      ...inMemory.map(({ path, title, excerpt }) => ({ id: `page:${place}${path}` as const, title, type: "page" as const, excerpt })),
      ...found.hits.map(({ recordId, title, type, at, excerpt }) => ({ id: `record:${recordId}` as const, title, type, at, excerpt })),
    ];
    // The policy, the keys or the explicit gate changed while the searches were awaited: what was found under the older gate does not go out.
    if (this.gateKey() !== gateKey) return [];
    // Reading the pages took a while.
    return this.still(hits);
  }
  private still<T extends { id: EntryId }>(items: readonly T[]): T[] {
    const allowed = this.allowed(items.map(({ id }) => id));
    for (const { id } of items) if (!allowed.has(id)) this.held.add(id);
    return items.filter(({ id }) => allowed.has(id));
  }

  /**
   * Records and memory pages, best first, pages in front. With a filter, only records, because pages have none of that.
   * `limit` bounds records and pages alike; `total`, when given, bounds the entries in all, and only the ones returned
   * are recorded in the log as given out.
   */
  async search(query: string, { limit = 20, total, ...filters }: RecordSearchFilters & { limit?: number; total?: number } = {}): Promise<TeamHit[]> {
    await this.look();
    const all = await this.find(query, { ...filters, limit });
    const hits = total === undefined ? all : all.slice(0, Math.max(0, Math.floor(total)));
    this.note(hits.map(({ id }) => id));
    return hits;
  }

  /** One entry, by its id. Null when it is not there and when it is not for this person: nothing says which. */
  async read(id: string): Promise<TeamText | null> {
    await this.look();
    const [found] = await this.texts([id], this.gate());
    if (!found && !this.withheld.has(id) && this.team.db.sqlite.prepare("SELECT 1 FROM team_entries WHERE id = ?1 UNION ALL SELECT 1 FROM records WHERE 'record:' || id = ?1").get(id)) this.held.add(id);
    this.note(found && [found.id]);
    return found ?? null;
  }

  /** Reads only what is allowed, and gives out only what still is when all of it has been read. */
  private async texts(ids: readonly string[], gates: readonly RetrievalRbac[]): Promise<TeamText[]> {
    const { db } = this.team, memory = this.team.hub.active, prefix = `page:${this.pagePlace}`;
    const found = new Map<string, TeamText>();
    const allowed = this.allowed(ids);
    // A page is decided by its path and by the tags of its front matter. A gate that names tags reads the page for those
    // before it decides, and keeps nothing of a page it turns down.
    const tagged = gates.some(({ policy }) => retrievalPolicyNeedsTags(policy));
    for (const id of ids) {
      if (!allowed.has(id) || !id.startsWith(prefix)) continue;
      const path = id.slice(prefix.length);
      if (!tagged && !this.permits(gates, pageCandidate(id, path))) continue;
      // It can be gone by now. A page that cannot be read is missing, like one that is not there.
      const page = await memory.read(path).catch(() => null);
      if (!page) continue;
      if (tagged && !this.permits(gates, pageCandidate(id, path, pageTagsOf(page.content)))) continue;
      found.set(id, { id: id as EntryId, title: titleOf(path, page.content), type: "page", text: page.content });
    }
    // From here on nothing waits, so the rights are those of the texts.
    const { clause, values } = readableRecords(this.person, this.caller, this.rights());
    const record = db.sqlite.prepare(`SELECT r.id, r.type, r.title, r.body, ${HAPPENED} AS at FROM records r WHERE r.id = ? AND ${clause}`);
    for (const id of ids) {
      if (!allowed.has(id) || !id.startsWith("record:")) continue;
      // The gate is asked by the tags of the record before its text is read: one it keeps back is not read at all.
      const meta = this.recordMetaOf(id);
      if (!meta || !this.permits(gates, meta)) continue;
      const row = record.get(values, id.slice("record:".length));
      if (row) found.set(id, { id: id as EntryId, title: row.title as string, type: row.type as RecordType, at: row.at as string, text: row.body as string });
    }
    const still = this.allowed(found.keys());
    return ids.flatMap((id) => (still.has(id) && found.get(id)) || []);
  }

  /** How many records there are for this person. With a policy, the tags of each readable record decide too, so they are read and not counted. */
  async count(type?: RecordType): Promise<number> {
    await this.look();
    const { clause, values } = readableRecords(this.person, this.caller, this.rights());
    const where = `WHERE (? IS NULL OR r.type = ?) AND ${clause}`;
    const gates = this.gate();
    if (!gates.length) return this.team.db.sqlite.prepare(`SELECT COUNT(*) AS n FROM records r ${where}`).get(values, type ?? null, type ?? null)!.n as number;
    const rows = this.team.db.sqlite.prepare(`SELECT r.id, r.tags FROM records r ${where}`).all(values, type ?? null, type ?? null);
    return gateCandidates(gates, rows, (row) => recordCandidate(row.id as string, tagsOf(row.tags))).kept.length;
  }

  /** Those of the tools that this person may use. The others are not to be named to a model. */
  async tools(names: readonly string[]): Promise<string[]> {
    await this.look();
    const mine = this.readable("tool");
    for (const name of names) if (!mine.has(name)) this.held.add(`tool:${name}`);
    this.note();
    return names.filter((name) => mine.has(name));
  }
  /** Right before a tool is called. Its answer counts as a source with the rights of the tool. */
  async mayUse(name: string): Promise<boolean> {
    await this.look({ again: true, ids: [`tool:${name}`] });
    const may = this.readable("tool").has(name);
    if (may) this.used.add(name);
    else this.held.add(`tool:${name}`);
    this.note(may ? [`tool:${name}`] : []);
    return may;
  }

  /** Whether this person may change an entry. Its source, its own list and all that it was made from have to say so. */
  async mayWrite(id: string): Promise<boolean> {
    await this.look({ again: true, ids: [id] });
    return this.allowed([id], true).has(id);
  }

  /**
   * The request to a model, with what is found for the question. After the search, the systems behind what was found are asked once more, and
   * the texts are read under the rights of that moment. Null when nothing was found, also for somebody who is not known: then no model is asked.
   */
  async prompt(question: string): Promise<TeamPrompt | null> {
    await this.look();
    const hits = await this.find(question, { limit: 0, records: RECORDS_IN_PROMPT, pages: PAGES_IN_PROMPT });
    await this.look({ again: true, ids: hits.map(({ id }) => id) });
    const texts = new Map((await this.texts(hits.map(({ id }) => id), this.gate())).map((text) => [text.id, text]));
    for (const { id } of hits) if (!texts.has(id)) this.held.add(id);
    // The title as it is now, too: it can have been changed together with the rights.
    const sources = hits.flatMap(({ excerpt, ...hit }) => { const now = texts.get(hit.id); return now ? [{ ...hit, title: now.title, text: passageOf(now.text, excerpt) }] : []; })
      .map(({ text, ...hit }, index) => ({ ...hit, excerpt: text, number: index + 1, cited: false }));
    this.note(sources.map(({ id }) => id));
    if (!sources.length) return null;
    return {
      sources, prompt: answerPrompt(question, new Date(this.now()), sources.map(({ number, type, title, at, excerpt }) => ({ number, type, title, ...(at && { at }), text: excerpt }))),
    };
  }

  /** Whether everything that was given out may still be read, by what is known here. For the moment before a request is sent, which nothing may delay. */
  stillAllowed(): boolean { return this.person !== "" && this.allowed(this.given).size === this.given.size; }

  /** The answer with its sources. Null when a right was taken away while the model was at work: then it has read what is not for this person any more. */
  async answer(reply: string, { sources }: TeamPrompt, model: string): Promise<TeamAnswer | null> {
    this.team.db.sqlite.prepare("UPDATE team_log SET model = ? WHERE id = ?").run(model, this.id);
    await this.look({ again: true, ids: [...this.given] });
    if (!this.stillAllowed()) return null;
    const own = sources.map((source) => ({ ...source, cited: false }));
    return { ...cite(reply, own), sources: own };
  }

  /**
   * Proposes a memory page out of this question. Whoever reads it has to be able to read everything that was given out for it, now and later,
   * so with no such person it is for nobody. Without any source it is for the one who asked. The list is there before the page, which comes
   * with the yes of the one who approves proposals. Solum picks the path, because "taken" would tell of a page. Null for somebody who is not known.
   */
  async remember({ title, text }: { title: string; text: string }): Promise<{ id: EntryId; proposalId: string } | null> {
    const { db, hub } = this.team, memory = hub.active;
    if (!db.sqlite.prepare("SELECT 1 FROM team_identities i JOIN team_people p ON p.id = i.person_id WHERE p.id = ? AND p.active = 1 AND i.channel = ? AND i.external_id = ?").get(this.person, this.caller.channel, this.caller.id)) return null;
    const path = `${memory.kind === "llm-wiki" ? "topics/" : ""}${folders.stm}/answers/${new Date(this.now()).toISOString().slice(0, 10)}-${randomUUID()}.md`;
    const id: EntryId = `page:${memoryPlace(db, memory)}:${path}`, from = [...this.given];
    db.transaction(() => {
      db.sqlite.prepare("INSERT INTO team_entries (id, kind, ref, own_list, asker_id, agent, created_at) VALUES (?, 'page', ?, ?, ?, ?, ?)")
        .run(id, id.slice("page:".length), from.length ? 0 : 1, this.person, this.caller.agent ?? null, new Date(this.now()).toISOString());
      if (!from.length) db.sqlite.prepare("INSERT INTO team_access VALUES (?, ?, 0)").run(id, `person:${this.person}`);
      const add = db.sqlite.prepare("INSERT OR IGNORE INTO team_made_from SELECT ?1, ?2 UNION ALL SELECT ?1, from_id FROM team_made_from WHERE entry_id = ?2");
      for (const source of from) add.run(id, source);
    });
    const { id: proposalId } = await memory.proposeWrite({
      path, layer: "stm", mode: "replace", content: `# ${title.replace(/\s+/g, " ").trim()}\n\n${text.trim()}\n`, baseRevision: "", seen: pageHash(null),
      authorModel: this.caller.agent ?? "solum", ...(this.caller.agent && { agent: this.caller.agent }), provenance: "agent_service", evidenceRefs: from,
    });
    return { id, proposalId };
  }
}
