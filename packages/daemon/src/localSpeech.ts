import { createHash } from "node:crypto";
import { constants, realpathSync } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import {
  getSettings, isDiskFull, isIncognito, ModelError, openPlain, READ_NOW, requireRoom, roomOn, SPEECH_MODELS, SPEECH_MODELS_AT, textOf, told,
  type OneDb, type ReadRoom, type SpeechModel, type SpeechModelDownload, type SpeechSetup,
} from "@solum/core";
import type { SpeechJob, SpeechProgram } from "./nativeSpeechOwner.js";
import { findWhisper, heardParts, keyOfFile, linesOf, runWhisper, sameFile, whisperArguments, whisperFolder, whisperLanguage, whisperPlaces, WHISPER_PIECE_MS, WORDS_FILE, type WhereWhisper, type WhisperProgram } from "./whisper.js";

/** In the workspace, where every name down to the sound is plain ASCII. No backup, export or other device has it. */
export const SPEECH_MODELS_FOLDER = "speech-models";
const MAKER = "Hugging Face", STALLED_MS = 60_000, MOST_REDIRECTS = 5, MOST_WORDS = 2 * 1024 * 1024;
/** Hugging Face sends on to its own stores, whose names change. */
const FROM = /^(?:[a-z0-9-]+\.)*(?:huggingface\.co|hf\.co)$/;
const { O_NOFOLLOW = 0 } = constants as { O_NOFOLLOW?: number };

const notReached = () => told(ModelError, "{maker} could not be reached. Check the connection and try again.", { maker: MAKER });
const notIt = () => told(ModelError, "What {maker} sent is not the model that Solum expects, so it was thrown away. Try again.", { maker: MAKER });
/** Nobody can say of such a one what it is, so Solum neither gets nor uses it. */
const checkable = ({ sha256, bytes }: SpeechModel) => /^[0-9a-f]{64}$/.test(sha256) && Number.isSafeInteger(bytes) && bytes > 0;

async function digestOf(file: FileHandle, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256"), buffer = Buffer.alloc(4 * 1024 * 1024);
  for (let at = 0; ;) {
    signal?.throwIfAborted();
    const { bytesRead } = await file.read(buffer, 0, buffer.length, at);
    if (!bytesRead) return hash.digest("hex");
    hash.update(buffer.subarray(0, bytesRead)); at += bytesRead;
  }
}

/** The rest of a file from `from` on. Every step of the way has to be https at the makers. The answer says where in the file it begins. */
async function ask(get: typeof fetch, model: SpeechModel, from: number, signal: AbortSignal): Promise<{ at: number; body: ReadableStream<Uint8Array> }> {
  let url = new URL(model.file, SPEECH_MODELS_AT);
  for (let step = 0; step <= MOST_REDIRECTS; step++) {
    if (url.protocol !== "https:" || !FROM.test(url.hostname) || url.port || url.username || url.password) throw notIt();
    const answer = await get(url, { signal, redirect: "manual", headers: { "Accept-Encoding": "identity", ...(from && { Range: `bytes=${from}-` }) } });
    if ([301, 302, 303, 307, 308].includes(answer.status)) {
      const next = answer.headers.get("location");
      await answer.body?.cancel().catch(() => undefined);
      if (!next || !URL.canParse(next, url)) throw notIt();
      url = new URL(next, url);
      continue;
    }
    const part = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(answer.headers.get("content-range") ?? "");
    if (answer.body && (answer.status === 200 || answer.status === 206 && part && Number(part[1]) === from && Number(part[3]) === model.bytes)) return { at: answer.status === 200 ? 0 : from, body: answer.body };
    await answer.body?.cancel().catch(() => undefined);
    throw answer.status === 416 || answer.status === 206 || answer.status === 404 ? notIt() : notReached();
  }
  throw notIt();
}

export interface LocalSpeechTools { where: WhereWhisper; places?: string[]; fetch: typeof fetch; room: ReadRoom; models: readonly SpeechModel[]; stalledMs: number; pieceMs: number }

/**
 * What a computer without a speech recognition of its own needs to turn a recording into text: whisper.cpp, which Solum only looks for, and
 * a model, which it gets after a yes to its size. Both are looked at when somebody asks. In between, a file that is another one than at
 * that look counts as gone.
 */
export class LocalSpeech implements SpeechProgram {
  private readonly tools: LocalSpeechTools;
  private program?: WhisperProgram;
  private some = false;
  private readonly models = new Map<string, { path: string; key: string }>();
  /** Files that are not what their name says, so that the same one is read only once. */
  private readonly wrong = new Set<string>();
  private looking?: Promise<void>;
  private job?: SpeechModelDownload;
  private work?: { stop: AbortController; ended: Promise<void> };
  private closed = false;
  /** The recording for which somebody has picked the language. */
  private picked?: { id: string; language: string };

  constructor(private readonly db: OneDb, tools: Partial<LocalSpeechTools> = {}) {
    this.tools = { where: { platform: process.platform, home: homedir(), env: process.env }, fetch: (...of) => fetch(...of), room: roomOn, models: SPEECH_MODELS, stalledMs: STALLED_MS, pieceMs: WHISPER_PIECE_MS, ...tools };
  }

  // What the owner of a transcription asks.
  readonly words = WORDS_FILE;
  get pieceMs() { return this.tools.pieceMs; }
  get path() { return this.program?.path ?? ""; }
  private model() { return this.tools.models.map(({ id }) => this.models.get(id)).find((model) => model && sameFile(model.path, model.key)); }
  current(): boolean { return !this.closed && !!this.program && sameFile(this.program.path, this.program.key) && !!this.model(); }
  pick(id: string, language: string) { this.picked = { id, language }; }
  /**
   * The app gives every recording the language of the captions, or its own when nobody has chosen one for those. The second is a guess, and
   * whisper.cpp hears a language better than it obeys a wrong one. So only what somebody has chosen counts: for the captions, or another one for this recording.
   */
  languageFor(id: string, language: string | undefined): string {
    return language && (this.picked?.id === id && this.picked.language === language || getSettings(this.db).appearance.captionSpoken === language) ? language : "auto";
  }

  run({ dir, sound, lengthMs, language, again, ready, abort, told: tell }: SpeechJob) {
    const { program, tools: { where, pieceMs } } = this, model = this.model(), known = whisperLanguage(language), words = join(dir, WORDS_FILE);
    const no = (code: string) => ({ over: Promise.resolve({ version: 1, status: "failed", code }), stop: () => {} });
    if (!program || !model || !sameFile(program.path, program.key)) return no("helperUnavailable");
    if (!known) return no("invalidLocale");
    const args = whisperArguments({ platform: where.platform, cwd: dir, sound, model: model.path, language: known, program, slow: again });
    if (!args) return no("invalidFile");
    const { over, stop } = runWhisper({ program, where, cwd: dir, args, timeoutMs: pieceMs, ready: () => ready() && sameFile(model.path, model.key), abort, told: tell });
    return { stop, over: over.then(async (end) => {
      if (end.how === "stopped") return { version: 1, status: abort.aborted || !ready() ? "cancelled" : "failed", ...(!abort.aborted && ready() && { code: "helperUnavailable" }) };
      if (end.how === "timedOut") return { version: 1, status: "timedOut" };
      if (end.how !== "ended") return { version: 1, status: "failed", code: "helperUnavailable" };
      // An older version ends with 0 also when it could not read the sound. Then there is nothing in the file.
      const parts = end.code === 0 ? await this.read(words).catch(() => undefined) : undefined;
      if (!parts) return { version: 1, status: "failed", code: "recognitionFailed" };
      const lines = linesOf(parts, 0, lengthMs);
      return lines.length ? { version: 1, status: "transcribed", text: lines.map(({ text }) => text).join(" "), lines } : { version: 1, status: "failed", code: "emptyTranscript" };
    }) };
  }
  private async read(path: string) {
    const file = await openPlain(path, READ_NOW);
    try { return (await file.stat()).size > MOST_WORDS ? undefined : heardParts(await file.readFile()); } finally { await file.close(); }
  }

  // What the window asks.
  private get folder() { return join(this.db.workspaceDir, SPEECH_MODELS_FOLDER); }
  /** Looks again for both. It starts a program that it finds only to ask what that can do. */
  look(): Promise<void> {
    return this.looking ??= this.lookNow().finally(() => { this.looking = undefined; });
  }
  private async lookNow() {
    if (this.closed) return;
    const { where, places } = this.tools, unpacked = places ? [] : await readdir(whisperFolder(where), { withFileTypes: true }).then((all) => all.filter((entry) => entry.isDirectory()).map(({ name }) => name).slice(0, 20), () => []);
    const found = await findWhisper(where, this.db.workspaceDir, places ?? whisperPlaces(where, unpacked), this.program);
    this.program = found.program; this.some = found.some;
    for (const model of this.tools.models) await this.lookAt(model);
  }
  /** A model is there when it is a file of ours, or one that somebody has put there, with the size and the checksum of the makers. */
  private async lookAt(model: SpeechModel): Promise<boolean> {
    const known = this.models.get(model.id);
    if (known && sameFile(known.path, known.key)) return true;
    this.models.delete(model.id);
    if (!checkable(model)) return false;
    try {
      const folder = await this.ownFolder(), path = join(folder, model.file);
      if ((await lstat(path)).size !== model.bytes) return false;
      const key = await keyOfFile(path);
      if (this.wrong.has(key)) return false;
      const file = await openPlain(path, READ_NOW);
      try { if (await digestOf(file) !== model.sha256) { this.wrong.add(key); return false; } } finally { await file.close(); }
      if (!sameFile(path, key)) return false;
      this.models.set(model.id, { path, key });
      return true;
    } catch { return false; }
  }
  /** The folder itself, and nothing that a link leads to. */
  private async ownFolder(make = false): Promise<string> {
    // In the same way as the owner of the copy, which Windows could otherwise give another name for the same folder.
    const root = realpathSync(this.db.workspaceDir), folder = join(root, SPEECH_MODELS_FOLDER);
    if (make) await mkdir(folder, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
    if (!(await lstat(folder)).isDirectory() || realpathSync(folder) !== folder || relative(root, folder) !== SPEECH_MODELS_FOLDER) throw new Error("Not a folder of Solum.");
    return folder;
  }

  async setup(): Promise<SpeechSetup> {
    // A window asks every second while a model comes, and nothing else changes then.
    if (!this.work) await this.look();
    return this.state();
  }
  /** What the last look has found, and how far a download is. */
  async state(): Promise<SpeechSetup> {
    const { where, models, room } = this.tools;
    return {
      ready: this.current(), program: this.program ? "found" : this.some ? "unusable" : "missing", folder: whisperFolder(where),
      models: await Promise.all(models.filter(checkable).map(async ({ id, name, bytes, file }) => ({ id, name, bytes, there: this.models.has(id), partBytes: this.models.has(id) ? 0 : (await lstat(join(this.folder, `${file}.part`)).catch(() => undefined))?.size ?? 0 }))),
      freeBytes: (await room(this.db.workspaceDir))?.free ?? null, ...(this.job && { download: { ...this.job } }),
    };
  }

  modelOf(id: string): SpeechModel | undefined { return this.tools.models.find((model) => model.id === id); }

  /** `bytes` is the size that the user has seen and said yes to. */
  async start(id: string, bytes: number, authorize: (model: SpeechModel) => void = () => {}): Promise<void> {
    const model = this.modelOf(id);
    if (!model || !checkable(model) || model.bytes !== bytes) throw told(Error, "Stale request: this download has changed meanwhile. Look at it again.");
    const may = () => {
      if (this.closed || this.work) throw told(Error, "Stale request: this model is being downloaded already.");
      if (isIncognito(this.db)) throw told(ModelError, "Solum is incognito, so it gets no model now. Leave that first.");
    };
    may();
    const folder = await this.ownFolder(true), part = join(folder, `${model.file}.part`);
    const have = (await lstat(part).catch(() => undefined))?.size ?? 0;
    await requireRoom([{ dir: folder, bytes: Math.max(0, model.bytes - have) }], { read: this.tools.room, Kind: ModelError as new (message: string) => Error });
    // Somebody else can have asked for it meanwhile.
    may(); authorize(model);
    const job: SpeechModelDownload = this.job = { model: id, state: "running", step: "downloading", doneBytes: Math.min(have, model.bytes), totalBytes: model.bytes }, stop = new AbortController();
    const ended = this.download(model, folder, part, job, stop.signal).then(() => { if (this.job === job) this.job = undefined; }, (error: unknown) => {
      if (stop.signal.aborted) { job.state = "stopped"; return; }
      const why = error instanceof ModelError ? error : isDiskFull(error) ? told(ModelError, "There is not enough free space for this model.") : error instanceof TypeError ? notReached() : undefined;
      // Without the path of the file.
      if (!why) console.error(`A speech model could not be stored: ${(error as NodeJS.ErrnoException).code ?? (error as Error).name}`);
      const text = why && textOf(why);
      job.state = "failed"; job.error = why?.message ?? "Internal error."; if (text) job.errorText = text;
    }).finally(() => { this.work = undefined; });
    this.work = { stop, ended };
  }

  private async download(model: SpeechModel, folder: string, part: string, job: SpeechModelDownload, signal: AbortSignal): Promise<void> {
    if (await this.lookAt(model)) return;
    const incognito = () => { if (isIncognito(this.db)) { this.work?.stop.abort(); signal.throwIfAborted(); } };
    const file = await open(part, constants.O_RDWR | constants.O_CREAT | O_NOFOLLOW, 0o600);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.nlink !== 1 || (await lstat(part)).isSymbolicLink()) throw notIt();
      let have = info.size;
      if (have > model.bytes) { await file.truncate(0); have = 0; }
      if (have < model.bytes) {
        const stalled = new AbortController(), all = AbortSignal.any([signal, stalled.signal]);
        let timer = setTimeout(() => stalled.abort(), this.tools.stalledMs);
        try {
          incognito();
          const { at, body } = await ask(this.tools.fetch, model, have, all);
          if (at !== have) { await file.truncate(at); have = at; }
          job.doneBytes = have;
          for await (const piece of body) {
            timer.refresh(); incognito(); all.throwIfAborted();
            // More than they said is not what the yes was for.
            if (have + piece.length > model.bytes) { await file.truncate(0); throw notIt(); }
            for (let written = 0; written < piece.length;) { const { bytesWritten } = await file.write(piece, written, piece.length - written, have + written); written += bytesWritten; }
            job.doneBytes = have += piece.length;
          }
        } catch (error) {
          signal.throwIfAborted();
          if (stalled.signal.aborted) throw notReached();
          throw error;
        } finally { clearTimeout(timer); }
        if (have < model.bytes) throw notReached();
      }
      job.step = "checking";
      await file.sync();
      if (await digestOf(file, signal) !== model.sha256) { await file.truncate(0); job.doneBytes = 0; throw notIt(); }
    } finally { await file.close(); }
    signal.throwIfAborted();
    await rename(part, join(folder, model.file));
    if (!await this.lookAt(model)) throw notIt();
  }

  /** What has come stays for the next time. */
  async stop(): Promise<void> { this.work?.stop.abort(); await this.work?.ended; }

  /** The model, and what is there of one that was not finished. */
  async remove(id: string): Promise<void> {
    const model = this.modelOf(id);
    if (!model || this.work && this.job?.model === id) throw told(Error, "Stale request: this download has changed meanwhile. Look at it again.");
    this.models.delete(id);
    const folder = await this.ownFolder().catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; });
    if (folder) for (const name of [model.file, `${model.file}.part`]) await rm(join(folder, name), { force: true, maxRetries: 10 });
    if (this.job?.model === id) this.job = undefined;
  }

  async close(): Promise<void> { this.closed = true; await this.stop(); }
}
