import { createHash } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import { nameOfProgram, PROGRAMS } from "../models/programNames.js";
import { inEnglish, type SolumText } from "../texts.js";
import type { SchedulerRunRecord } from "../types.js";

/** A job that works again for less than this, from its first good run to its last one, has not been fixed. So one good run alone never counts. */
const GRACE_MS = 3 * 3_600_000;

const SIGN_IN = /\b(log|sign|signed|logged)[ -]?in\b|signed out|\/login\b|unauthori[sz]ed|\b401\b|authenticat|\bapi[ _-]?key|accept your key|no key for|credential|\boauth\b/i;
const OF_KEY = /\b(your|no) key\b/i;
const LIMIT = /\blimit\b[^.]{0,20}\b(used up|reached)|\b(rate|usage|session|weekly|daily|monthly|spend(ing)?) limit|quota|too many requests|\b429\b/i;
/** A program by its name. Earlier versions have stored its id, or another name. */
const IDS = new Map<string, string>([...PROGRAMS.map((id) => [nameOfProgram(id)!.toLowerCase(), id] as const), ["gemini", "agy"], ["cursor", "cursor-agent"]]);
/** With its account, which has a login and limits of its own, and without the model. */
function programOf(name: string): string {
  const [, program, account = ""] = /^(.*?)(?:(?:\/| · ).*?)?( \(.*\))?$/s.exec(name.trim().toLowerCase())!;
  return account === " (ollama)" ? "ollama" : (IDS.get(program!) ?? program!) + account;
}

/** Why a run failed, for telling whether it is the same as before: what it was about and the kind of failure, without times and numbers. */
export interface Cause { key: string; /** Programs that need a new sign-in, when that is all. Not for a key of the user, which is changed in the settings. */ signIn?: string[] }

/** The words of a failure without what is another one each time: times, numbers, and names of temporary files. */
const steady = (words: string) => words.toLowerCase().replace(/\b(?=[\w-]*\d)[\da-f][\da-f-]{7,}\b/g, "#").replace(/\d+/g, "#").replace(/(#[\s:.,/tz+-]*)+/g, "#").replace(/\s+/g, " ").trim().slice(0, 400);

export function causeOf(failure: string | SolumText): Cause {
  const parts = partsOf(failure), key = [...new Set(parts.map(({ about, kind }) => `${about}|${kind}`))].sort().join("\n");
  const names = [...new Set(parts.map(({ name }) => name))];
  return { key, ...(parts.every(({ about, kind, ofKey }) => about && kind === "sign_in" && !ofKey) && { signIn: names }) };
}

function partsOf(failure: string | SolumText, name = ""): { about: string; name: string; kind: string; ofKey: boolean }[] {
  if (typeof failure !== "string") {
    const { params = {} } = failure, { reasons, reason } = params;
    // What each one that was asked has said.
    if (Array.isArray(reasons)) return reasons.flatMap((each) => partsOf(each));
    const own = typeof params.name === "string" ? params.name : name;
    if (failure.key === "{name}: {reason}" && (typeof reason === "string" || typeof reason === "object" && !Array.isArray(reason))) return partsOf(reason, own);
    name = own;
  }
  const words = typeof failure === "string" ? failure : inEnglish(failure);
  return [{ about: programOf(name), name, kind: LIMIT.test(words) ? "limit" : SIGN_IN.test(words) ? "sign_in" : steady(words), ofKey: OF_KEY.test(words) }];
}

export interface Outage extends Cause {
  jobId: string;
  /** The first and the last run that failed for it. */
  first: string;
  last: string;
  since: string;
  at: string;
  runs: number;
  /** The last run of the job failed for it. */
  now: boolean;
  summary: string;
  problems?: SchedulerRunRecord["problems"];
  /** Of an eval that worked. */
  score?: number;
  /** Names it. The same for as long as it goes on, whatever else fails for the same cause meanwhile. */
  id: string;
}
/** One cause of a run, in the words of the run, with their keys where Solum wrote them. */
interface Failure extends Pick<SchedulerRunRecord, "summary" | "problems"> { cause: Cause }
/** `end` is the first run after it that did not fail for it. */
interface Open extends Omit<Outage, "id"> { several: boolean; from: number; end?: number }

/** "once" has had its only time. Undefined for a job that is gone. */
export type JobState = "on" | "off" | "once" | undefined;

/**
 * What the last run of each job has failed for, by all runs that there are. Nothing is stored for it. `lowScore` gives
 * the score of a run that worked when it is below the mark. That is an outage of its own. Runs that the user has stopped say nothing,
 * and neither do those in `except`. When such a one was the last of its job, what tells of it stands for the job until it runs again.
 */
export function outages(db: OneDb, lowScore: (type: string, metrics: string) => number | undefined, stateOf: (jobId: string) => JobState, except: string[] = []): { found: Outage[]; /** Ids of those of jobs that are off, or of which something else tells. */ held: Set<string> } {
  const { sqlite } = db, steps = new Map<string, Failure[]>();
  if (sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'scheduler_run_steps'").get()) {
    for (const row of sqlite.prepare("SELECT s.run_id, s.summary, s.problem, json_extract(s.step, '$.prompt.name') AS name FROM scheduler_run_steps s JOIN scheduler_runs r ON r.id = s.run_id AND r.status = 'error' WHERE s.state = 'error' ORDER BY s.position").iterate()) {
      const summary = row.summary as string ?? "", problem = row.problem === null ? summary : JSON.parse(row.problem as string) as SolumText, name = row.name as string | null;
      steps.set(row.run_id as string, [...steps.get(row.run_id as string) ?? [], { cause: causeOf(problem), summary: name ? `${name}: ${summary}` : summary, problems: [name ? { key: "{name}: {reason}", params: { name, reason: problem } } : problem] }]);
    }
  }
  const open = new Map<string, Map<string, Open>>(), all: Open[] = [], toldElsewhere = new Set<string>();
  for (const row of sqlite.prepare("SELECT id, job_id, job_type, finished_at, status, summary, problems, metrics FROM scheduler_runs WHERE status <> 'stopped' ORDER BY rowid").iterate()) {
    const run = row.id as string, jobId = row.job_id as string, at = row.finished_at as string, time = Date.parse(at);
    if (except.includes(run)) { toldElsewhere.add(jobId); continue; }
    toldElsewhere.delete(jobId);
    const causes = new Map<string, Failure>();
    if (row.status === "error") {
      const whole = { summary: row.summary as string, problems: typeof row.problems === "string" ? JSON.parse(row.problems) as SchedulerRunRecord["problems"] : undefined };
      const told = steps.get(run) ?? [{ cause: causeOf(whole.summary), ...whole }];
      for (const one of told) if (!causes.has(one.cause.key)) causes.set(one.cause.key, told.every(({ cause }) => cause.key === one.cause.key) ? { ...one, ...whole } : one);
    }
    const score = row.status === "ok" ? lowScore(row.job_type as string, row.metrics as string) : undefined;
    // A score belongs to its job alone.
    if (score !== undefined) causes.set(`low|${jobId}`, { cause: { key: `low|${jobId}` }, summary: row.summary as string });
    const mine = open.get(jobId) ?? new Map<string, Open>();
    open.set(jobId, mine);
    for (const [key, outage] of mine) {
      if (causes.has(key)) continue;
      outage.now = false;
      outage.end ??= time;
      if (time - outage.end >= GRACE_MS) mine.delete(key);
    }
    for (const [key, { cause, summary, problems }] of causes) {
      let outage = mine.get(key);
      if (!outage) {
        outage = { ...cause, jobId, first: run, last: run, since: at, at, runs: 0, now: true, summary, problems, several: causes.size > 1, from: time };
        mine.set(key, outage); all.push(outage);
      }
      delete outage.end;
      Object.assign(outage, { last: run, at, now: true, summary, problems, score, runs: outage.runs + 1 });
    }
  }
  // One that begins while the same thing has stopped another job already, or soon after that, is not told anew.
  const named = (end: (outage: Open) => number) => {
    const ids = new Map<Open, string>(), groups = new Map<string, { id: string; end: number }>();
    for (const outage of [...all].sort((a, b) => a.from - b.from)) {
      let group = groups.get(outage.key);
      if (!group || outage.from > group.end + GRACE_MS) groups.set(outage.key, group = { id: idOf(outage), end: -Infinity });
      group.end = Math.max(group.end, end(outage));
      ids.set(outage, group.id);
    }
    return ids;
  };
  // Nobody knows whether a job that does not go on would work by now, so it hides no failure that comes long after.
  const goesOn = (outage: Open) => stateOf(outage.jobId) === "on", ids = named((outage) => outage.end ?? (goesOn(outage) ? Infinity : Date.parse(outage.at)));
  const ifOn = named((outage) => outage.end ?? Infinity), last = all.filter((outage) => outage.now);
  return {
    found: last.filter(({ jobId }) => !toldElsewhere.has(jobId) && ["on", "once"].includes(stateOf(jobId) ?? "")).map((outage) => ({ ...outage, id: ids.get(outage)! })),
    held: new Set(last.flatMap((outage) => stateOf(outage.jobId) === "off" ? [ifOn.get(outage)!] : toldElsewhere.has(outage.jobId) ? [ids.get(outage)!] : [])),
  };
}

/** By its first run. One run can have failed for several causes. */
const idOf = ({ first, key, several }: Open) => `run:${first}${several ? `:${createHash("sha256").update(key).digest("hex").slice(0, 12)}` : ""}`;
