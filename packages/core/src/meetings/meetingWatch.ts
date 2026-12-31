import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import type { OneDb } from "../db/oneDb.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { evaluateIngestFilter } from "../security/ingestFilter.js";
import { getSettings, settingsToExclusionRules } from "../settings/settings.js";
import { told } from "../texts.js";
import { AGAIN_MS, BEGIN_MS, CALL_APPS, callAppOf, END_MS, type CallApp } from "./callApps.js";

/** The user's yes to being told of a call, to recordings that begin by themselves, and to the sound of the others. No export, sync or restore takes it along. */
export const MEETING_WATCH_KEY = "meetings.watch";

interface Consent {
  /** Another one after a restore, and for a copy in another folder. */
  workspace: string;
  folder: string;
  notice: boolean;
  own: string[];
  others: boolean;
}
export interface MeetingChoice {
  /** Solum looks whether a call app uses the microphone, and offers to record. */
  notice: boolean;
  /** The apps whose calls are recorded without asking each time. Only while `notice` is on. */
  own: string[];
  /** A recording has the sound of the call app too. */
  others: boolean;
}
const folderOf = ({ workspaceDir }: OneDb) => String(statSync(workspaceDir, { bigint: true }).ino);
const mayBeOwn = (id: unknown): id is string => CALL_APPS.some((app) => app.id === id && !app.browser);

/** Read again before every step. Anything that is not exactly what this version writes is a no. */
export function meetingChoice(db: OneDb): MeetingChoice {
  const kept = db.getSetting<Partial<Consent>>(MEETING_WATCH_KEY), off = { notice: false, own: [], others: false };
  if (!kept || kept.workspace !== workspaceKey(db) || kept.folder !== folderOf(db)) return off;
  const notice = kept.notice === true;
  return { notice, own: notice && Array.isArray(kept.own) ? kept.own.filter(mayBeOwn) : [], others: kept.others === true };
}

export type MeetingChange = { notice: boolean } | { others: boolean } | { app: string; own: boolean };
/** One yes for one thing. Without the notice nothing begins by itself, and switching it on again brings none of those apps back. */
export function chooseMeetings(db: OneDb, change: MeetingChange): MeetingChoice {
  db.transaction(() => {
    const now = meetingChoice(db);
    if ("app" in change) {
      if (!mayBeOwn(change.app)) throw told(TypeError, "Solum cannot record calls of this app by itself.");
      if (change.own && !now.notice) throw told(TypeError, "Switch on the notice of a call first.");
      now.own = [...now.own.filter((id) => id !== change.app), ...(change.own ? [change.app] : [])];
    } else if ("notice" in change) { now.notice = change.notice; if (!change.notice) now.own = []; }
    else now.others = change.others;
    if (!now.notice && !now.others) { db.setSetting(MEETING_WATCH_KEY, null); return; }
    const consent: Consent = { workspace: workspaceKey(db), folder: folderOf(db), ...now };
    db.setSetting(MEETING_WATCH_KEY, consent);
  });
  return meetingChoice(db);
}

/**
 * The call apps that the user has not excluded: by the name that they have here, by the name of a program of theirs, or by the one that
 * macOS shows for it. Only `shown` knows that one, for each program, and it is what the capture of the screen compares with.
 */
export function allowedCallApps(db: OneDb, shown: ReadonlyMap<string, string> = new Map()): CallApp[] {
  const rules = settingsToExclusionRules(getSettings(db));
  return CALL_APPS.filter(({ name, bundles }) => bundles.every((bundleId) => [name, shown.get(bundleId)].every((appName) => evaluateIngestFilter({ kind: "capture", appName, bundleId }, rules).allowed)));
}

/** What the user, or a yes from before, has made of a call. */
type Taken = "asked" | "own" | "no" | "other";
export interface NoticedCall { id: string; app: CallApp; over: boolean; taken?: Taken }

/**
 * Tells from the programs that use the microphone when a call has probably begun or ended. That is a hint and no proof: the sound check of
 * a call app looks the same. One call at a time, and what was decided about it holds until it is over.
 */
export class MeetingSigns {
  call?: NoticedCall;
  private since = new Map<string, number>();
  /** Apps that only get an offer, and when each has used the microphone last: a no holds longer than its call, and what was there before anybody looked may have had one. */
  private offered = new Map<string, number>();
  private seenAt = 0;
  private lookedAt = -Infinity;

  /** `using` are the names of programs as the system gives them, `now` never goes back. */
  look(using: readonly string[], now: number): void {
    // Nobody looked meanwhile, such as while the computer slept, so nothing was held for so long.
    const again = now - this.lookedAt > BEGIN_MS;
    if (again) { this.since.clear(); if (this.call) this.seenAt = now; }
    this.lookedAt = now;
    const apps = CALL_APPS.filter((app) => using.some((name) => callAppOf(name) === app));
    for (const app of apps) if (this.offered.has(app.id) || (again && !(this.call?.app === app && !this.call.over))) this.offered.set(app.id, now);
    for (const [id, last] of this.offered) if (now - last > AGAIN_MS) this.offered.delete(id);
    for (const id of this.since.keys()) if (!apps.some((app) => app.id === id)) this.since.delete(id);
    for (const { id } of apps) if (!this.since.has(id)) this.since.set(id, now);
    if (this.call && !this.call.over) {
      if (apps.includes(this.call.app)) { this.seenAt = now; return; }
      if (now - this.seenAt < END_MS) return;
      this.call.over = true;
    }
    const begun = apps.find(({ id }) => now - this.since.get(id)! >= BEGIN_MS);
    if (begun) { this.call = { id: randomUUID(), app: begun, over: false }; this.seenAt = now; }
  }
  take(taken: Taken): void {
    if (!this.call || this.call.taken) return;
    this.call.taken = taken;
    if (taken === "no") this.offered.set(this.call.app.id, this.seenAt);
    if (taken === "asked") this.offered.delete(this.call.app.id);
  }
  /** A recording has ended. While its call goes on, that is a no to this call. */
  stopped(): void { if (this.call && !this.call.over) this.offered.set(this.call.app.id, this.seenAt); }
  /** Whether a yes from before is enough for this call. */
  mayBeOwn(): boolean { return !!this.call && !this.offered.has(this.call.app.id); }
  forget(): void { this.call = undefined; this.since.clear(); this.offered.clear(); this.lookedAt = -Infinity; }
}

/** Why only the microphone is in the recording. */
export type OthersState = { state: "waiting" } | { state: "on"; app: string; /** False until something else than silence came. */ heard: boolean } | { state: "off" };
export interface MeetingWatchStatus extends MeetingChoice {
  /** Only the Mac app can see who uses the microphone. */
  supported: boolean;
  /** Whether macOS lets Solum hear other programs. It is the same permission as for the screen. */
  permission: "allowed" | "missing" | "unknown";
  /** The helper does not answer, or this macOS cannot tell who uses the microphone. */
  problem?: "helper" | "system";
  call?: { id: string; app: string; state: "ask" | "own" | "taken" | "over" };
}
