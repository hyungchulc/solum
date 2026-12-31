import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import {
  compareVersions, DATA_FORMAT, downloadUpdate, feedAddress, fetchUpdateFeed, installBlockers, isUpdateFile, placeOfUpdates, requireRoom, textOf, told, UPDATE_CHANNELS, UpdateCheckError, UPDATE_SOURCE,
  verifyUpdateFeed, writeAtomic,
  type InstallBlocker, type InstallState, type LinuxPackage, type ReadRoom, type ReadyUpdate, type UpdateChannel, type UpdateFetch, type UpdateFile, type UpdateNews, type UpdateRelease, type UpdateSource, type UpdateView,
} from "@solum/core";

/**
 * Updates of the app (#134), as far as solumd goes: it looks at the one address that is part of the build, gets the file, checks both and
 * says when nothing is running. Putting the new app in place of the old one is for the app itself (`app_update.rs`), because solumd is a
 * part of what is replaced. See docs/updates.md.
 */
export const UPDATES_FOLDER = "updates";
const STATE = "state.json";
/** What the window says of itself: only it knows whether it has the microphone. */
export interface InstallWish { version: string; microphone: boolean }

interface Stored {
  /** The last try, also one that failed. */
  triedAt?: string;
  checkedAt?: string;
  /** The highest version that each channel has offered, so that an old list with a right signature is no news. */
  offered?: Partial<Record<UpdateChannel, string>>;
  /** The highest version that has run here. */
  ran?: string;
  /** The signed list that a complete download is from. It is checked again each time that it is read. */
  ready?: { channel: UpdateChannel; feed: string };
  /** What the next start may be: the news are for the version in there and for no other. */
  ordered?: UpdateNews & { from: string };
  news?: UpdateNews & { from: string };
}
interface Parts {
  workspaceDir: string;
  version: string;
  channel: () => UpdateChannel;
  /** Whether the user lets Solum look by itself. */
  looks: () => boolean;
  incognito: () => boolean;
  state: () => Omit<InstallState, "recording" | "incognito"> & { recording: boolean };
  /** Makes a backup and gives its name. Undefined when no folder for backups is chosen. */
  backup: () => Promise<string | undefined>;
  source?: UpdateSource;
  fetcher?: UpdateFetch;
  platform?: string;
  /** On Linux, how this Solum was installed. */
  package?: LinuxPackage;
  read?: ReadRoom;
}
interface Found { release: UpdateRelease; feed: string; channel: UpdateChannel; file?: UpdateFile; page?: string; notForThis?: true }

const DAY_MS = 24 * 60 * 60_000, LOOK_MS = 10 * 60_000, FIRST_MS = 60_000;
const gone = () => told(UpdateCheckError, "This update is not there any more. Check for updates again.");
const newsOf = ({ version, notes, notesIn, publishedAt }: UpdateRelease): UpdateNews => ({ version, notes, ...(notesIn && { notesIn }), publishedAt });

export class AppUpdates {
  private readonly folder: string;
  private readonly place?: URL;
  private stored: Stored = {};
  /** Only then it reads and changes what is in the folder. */
  private owns = false;
  private found?: Found;
  private problem?: UpdateView["problem"];
  private checking?: Promise<void>;
  private getting?: { stop: AbortController; ended: Promise<void>; done: number };
  private preparing = false;
  private ready = false;
  private readonly closing = new AbortController();

  constructor(private readonly parts: Parts) {
    this.folder = path.join(parts.workspaceDir, UPDATES_FOLDER);
    this.place = placeOfUpdates(parts.source ?? UPDATE_SOURCE);
  }

  /**
   * For the solumd that has the lock of the workspace, before it answers anything. Every agent starts a `solum-mcp` with a context of the
   * same workspace beside it. One of those must take away no file that is just coming, nor what the next start has to know.
   */
  own(): void {
    this.owns = true;
    this.stored = this.recall();
  }

  view(): UpdateView {
    const { version, channel } = this.parts, found = this.found && compareVersions(this.found.release.version, version) > 0 && this.found.channel === channel() && !this.found.notForThis ? this.found : undefined;
    const { checkedAt, ran, news } = this.stored;
    return {
      version, offered: !!this.place, channel: channel(), ...(checkedAt && { checkedAt }),
      ...(found && { found: { ...newsOf(found.release), ...(found.file && { bytes: found.file.size }), ...(found.page && { page: found.page }), ...(ran && compareVersions(ran, found.release.version) >= 0 && { wentBack: true as const }) } }),
      phase: this.checking ? "checking" : this.getting ? "downloading" : this.ready && found ? "ready" : "idle",
      ...(this.getting && { doneBytes: this.getting.done }), ...(this.problem && { problem: this.problem }), ...(news && news.version === version && { news }),
    };
  }

  /** Asks the place for updates once. Two who want it at the same time get the same answer. */
  async check(): Promise<UpdateView> {
    await (this.checking ??= this.look().finally(() => { this.checking = undefined; }));
    return this.view();
  }

  private async look(): Promise<void> {
    const place = this.requirePlace(), channel = this.parts.channel();
    this.problem = undefined;
    this.keep({ triedAt: new Date().toISOString() });
    const feed = await fetchUpdateFeed(feedAddress(place, channel), { ...this.fetching(), signal: this.closing.signal }), found = this.read(feed, channel), { version } = found.release;
    const before = this.stored.offered?.[channel];
    if (before && compareVersions(version, before) < 0) throw told(UpdateCheckError, "The place for updates offers an older version than before, so Solum did not use it.");
    // One that is complete and still the newest stays. Any other is of no use.
    if (this.ready && this.found?.release.version !== version) this.drop();
    if (!this.getting) this.found = found;
    this.keep({ checkedAt: new Date().toISOString(), offered: { ...this.stored.offered, [channel]: version } });
  }

  /** Checks the signature again each time, also for what lies on this disk. */
  private read(feed: string, channel: UpdateChannel): Found {
    let release: UpdateRelease;
    try {
      ({ release } = verifyUpdateFeed(feed, (this.parts.source ?? UPDATE_SOURCE).publicKey));
    } catch {
      throw told(UpdateCheckError, "What the place for updates sent was not signed by the maker of Solum, so Solum did not use it.");
    }
    const platform = this.parts.platform ?? `${process.platform}-${process.arch}`, kind = platform.startsWith("linux-") ? this.parts.package : undefined;
    const file = release.files.find((each) => each.platform === platform && each.package === kind);
    // A beta in the place of the stable list, or a file at another host, which nothing here would ever ask.
    if ((release.channel ?? "stable") !== channel || !kind && file && new URL(file.url).origin !== this.place!.origin) {
      throw told(UpdateCheckError, "The place for updates did not answer as expected. Try again later.");
    }
    // Whoever has a package hears only of a version that has the same kind, and gets its page and never the file: see docs/updates.md, Linux.
    return { release, feed, channel, ...(kind ? { ...(file ? { page: release.page } : { notForThis: true as const }) } : file && { file }) };
  }

  /** Begins to get the file. It goes on when the window is closed, and `view` tells how far it is. */
  async download(version: string): Promise<UpdateView> {
    const place = this.requirePlace(), { found } = this;
    if (!found?.file || found.release.version !== version || compareVersions(version, this.parts.version) <= 0) throw gone();
    if (this.ready || this.getting) return this.view();
    const { file } = found, stop = new AbortController(), job = { stop, done: 0, ended: Promise.resolve() };
    this.getting = job;
    this.problem = undefined;
    const work = async () => {
      try {
        mkdirSync(this.folder, { recursive: true, mode: 0o700 });
        // The file, and what comes out of it.
        await requireRoom([{ dir: this.folder, bytes: file.size * 4 }], { read: this.parts.read });
        await downloadUpdate(file, place, this.fileOf(version), { ...this.fetching(), signal: AbortSignal.any([stop.signal, this.closing.signal]), onBytes: (done) => { job.done = done; } });
        this.ready = true;
        this.keep({ ready: { channel: found.channel, feed: found.feed } }, true);
      } catch (error) {
        this.drop();
        if (!stop.signal.aborted && !this.closing.signal.aborted) this.note(error);
      } finally {
        this.getting = undefined;
      }
    };
    job.ended = work();
    return this.view();
  }

  /** Resolves when nothing of it is left. */
  async stop(): Promise<UpdateView> {
    this.getting?.stop.abort();
    await this.getting?.ended;
    return this.view();
  }

  /**
   * The slow part before an install: checks once more that this is the file of a signed release, and makes a backup of the workspace.
   * `waits` when something is running, and then nothing was done.
   */
  async prepare(wish: InstallWish, withoutBackup = false): Promise<{ waits: InstallBlocker[] } | { needsBackupFolder: true } | { ready: ReadyUpdate }> {
    const file = this.requireReady(wish.version), waits = this.waits(wish.microphone);
    if (waits.length) return { waits };
    this.preparing = true;
    try {
      if (!await isUpdateFile(this.fileOf(wish.version), file, this.closing.signal)) {
        this.drop();
        throw told(UpdateCheckError, "The downloaded update is not the one that was announced, so Solum deleted it. Try again.");
      }
      const backup = withoutBackup ? undefined : await this.parts.backup();
      if (!withoutBackup && backup === undefined) return { needsBackupFolder: true };
      return { ready: { version: wish.version, sha256: file.sha256, size: file.size, dataFormat: DATA_FORMAT, ...(backup && { backup }) } };
    } finally {
      this.preparing = false;
    }
  }

  /** The last question, right before the app ends solumd. What began since `prepare` counts. */
  go(wish: InstallWish): { waits: InstallBlocker[] } {
    this.requireReady(wish.version);
    const waits = this.waits(wish.microphone);
    if (!waits.length) this.keep({ ordered: { ...newsOf(this.found!.release), from: this.parts.version } }, true);
    return { waits };
  }

  /** What is running now, for the way back to the version before, which needs no download. */
  waits(microphone: boolean): InstallBlocker[] {
    return this.preparing ? ["backup"] : this.waitsFor(microphone);
  }

  seen(): UpdateView {
    this.requireOwner();
    this.keep({ news: undefined }, true);
    return this.view();
  }

  /** Looks once a day while the user has that on. Never in incognito, because a look is written down. */
  start(): () => Promise<void> {
    const due = async () => {
      const last = Date.parse(this.stored.triedAt ?? "");
      if (!this.place || !this.parts.looks() || this.parts.incognito() || this.getting || Math.abs(Date.now() - last) < DAY_MS) return;
      // Nobody asked for it, so nobody is told either. The next day tries again, and a press says what is wrong.
      await this.check().catch(() => {});
    };
    const first = setTimeout(() => void due(), FIRST_MS), timer = setInterval(() => void due(), LOOK_MS);
    first.unref();
    timer.unref();
    return () => { clearTimeout(first); clearInterval(timer); return this.close(); };
  }

  async close(): Promise<void> {
    this.closing.abort();
    await Promise.all([this.checking?.catch(() => {}), this.getting?.ended]);
  }

  private fetching() { return this.parts.fetcher ? { fetcher: this.parts.fetcher } : {}; }
  private fileOf(version: string) { return path.join(this.folder, `Solum-${version}.zip`); }
  private waitsFor(microphone: boolean) {
    const state = this.parts.state();
    return installBlockers({ ...state, recording: state.recording || microphone, incognito: this.parts.incognito() });
  }
  private requireOwner() { if (!this.owns) throw new Error("Only the solumd that has the workspace takes care of updates."); }
  private requirePlace(): URL {
    this.requireOwner();
    if (!this.place) throw told(UpdateCheckError, "This build of Solum has no updates yet, because no place for them is set in it.");
    return this.place;
  }
  private requireReady(version: string): UpdateFile {
    this.requirePlace();
    const { found } = this;
    if (!this.ready || !found?.file || found.release.version !== version || compareVersions(version, this.parts.version) <= 0) throw gone();
    return found.file;
  }
  private note(error: unknown) {
    const text = textOf(error);
    if (!text) console.error(error);
    this.problem = { error: text ? (error as Error).message : "Internal error.", ...(text && { errorText: text }) };
  }
  private drop() {
    this.ready = false;
    this.keep({ ready: undefined }, true);
    this.tidy();
  }

  /** `always` for what belongs to a file or to a press. The rest is what a look leaves behind, and incognito writes nothing of that. */
  private keep(change: Partial<Stored>, always = false) {
    this.stored = { ...this.stored, ...change };
    if (!always && this.parts.incognito()) return;
    try {
      writeAtomic(path.join(this.folder, STATE), JSON.stringify(this.stored));
    } catch (error) {
      console.error(`The state of updates could not be saved: ${(error as Error).message}`);
    }
  }

  /** What an earlier run has left: a half file goes, a whole one stays when its signed list still says that it is the next version. */
  private recall(): Stored {
    let stored: Stored = {};
    const file = path.join(this.folder, STATE), { version } = this.parts;
    try { stored = readState(readFileSync(file, "utf8")); } catch { /* There is none, or it says nothing that can be used. */ }
    this.stored = stored;
    if (!this.place) return stored;
    if (stored.ready) {
      try {
        const found = this.read(stored.ready.feed, stored.ready.channel);
        if (found.file && compareVersions(found.release.version, version) > 0 && existsSync(this.fileOf(found.release.version))) {
          this.found = found;
          this.ready = true;
        }
      } catch { /* Another key is in this build. The file is of no use then. */ }
      if (!this.ready) delete stored.ready;
    }
    const { ordered } = stored;
    if (ordered) {
      // It runs now. When it does not, the app has said why, or the user went back.
      if (ordered.version === version) stored.news = ordered;
      delete stored.ordered;
    }
    if (!stored.ran || compareVersions(version, stored.ran) > 0) stored.ran = version;
    this.tidy();
    if (existsSync(this.folder)) this.keep({}, true);
    return stored;
  }

  /** Takes away every download but the one that is ready. */
  private tidy() {
    const keep = this.ready && this.found ? path.basename(this.fileOf(this.found.release.version)) : "";
    try {
      for (const name of readdirSync(this.folder)) if (/^Solum-.+\.zip(?:\.partial)?$/.test(name) && name !== keep) rmSync(path.join(this.folder, name), { force: true });
    } catch { /* The folder is not there. */ }
  }
}

/** Only what has the right form. The file can be changed by hand, and a wrong version in it must not stop the start. */
function readState(text: string): Stored {
  const raw = JSON.parse(text) as Record<string, unknown>, isText = (value: unknown): value is string => typeof value === "string";
  const isVersion = (value: unknown): value is string => { try { return isText(value) && compareVersions(value, value) === 0; } catch { return false; } };
  const news = (value: unknown) => {
    const item = value as (UpdateNews & { from: string }) | undefined;
    return item && isVersion(item.version) && isVersion(item.from) && isText(item.notes) && isText(item.publishedAt) ? item : undefined;
  };
  const offered = Object.fromEntries(UPDATE_CHANNELS.flatMap((channel) => { const value = (raw.offered as Record<string, unknown> | undefined)?.[channel]; return isVersion(value) ? [[channel, value]] : []; }));
  const ready = raw.ready as Stored["ready"], ordered = news(raw.ordered), last = news(raw.news);
  return {
    ...(isText(raw.triedAt) && { triedAt: raw.triedAt }), ...(isText(raw.checkedAt) && { checkedAt: raw.checkedAt }), offered, ...(isVersion(raw.ran) && { ran: raw.ran }),
    ...(ready && isText(ready.feed) && UPDATE_CHANNELS.includes(ready.channel) && { ready: { channel: ready.channel, feed: ready.feed } }), ...(ordered && { ordered }), ...(last && { news: last }),
  };
}
