import { open, readFile } from "node:fs/promises";
import path from "node:path";
import {
  clockOf, fileText, forgetFileText, isHeard, isIncognito, keepFileText, kindOf, listed, mediaType, MISSING_PARTS, MODEL_IMAGE_LIMITS, noteLanguage, readPacked, RECORDING_LIMITS, textIn, UnreadFile, withoutPlace,
  type AttachmentMeta, type FileKind, type FileState, type FileText, type FileWords, type ModelImage, type OneDb, type PictureType, type ReadElse, type SpeechFailure, type Unseen,
} from "@solum/core";
import type { SeenFile } from "./attachedText.js";
import type { FileHelper } from "./fileHelper.js";
import { spokenLanguage, type NativeSpeechService } from "./nativeSpeechOwner.js";
import { soundOfWav, type SoundPart } from "./waveFile.js";
import { WAITS, whenFree, writeDown } from "./writtenSound.js";

/** A file that the user has attached. `bytes` only when it is nowhere but in memory, while Solum is incognito. */
export interface AttachedFile { meta: AttachmentMeta; bytes?: Buffer }
/** Told which file of a message is still being read, and when none is any more. */
export type Waits = (file: { name: string; heard: boolean } | undefined) => void;

type Read = Omit<FileText, "unread"> & { why?: Unseen; speech?: SpeechFailure };
type Look = Omit<ModelImage, "name">;
type Waiting = <T>(file: AttachedFile, kind: FileKind, read: Promise<T>) => Promise<T>;
interface Job {
  read: Promise<Read>;
  /** Of a picture, what a model gets. It is there before the words in it are read. */
  jpeg: Promise<Buffer | undefined>;
  ready?: true;
  /** Nobody wants it any more. */
  stop: AbortController;
  at?: { doneMs: number; totalMs: number };
}

/** More of a file that is text itself goes to nobody. One that is read as a whole is in memory for that. */
const TEXT_BYTES = 8 * 1024 * 1024, START_BYTES = 64 * 1024, WHOLE_BYTES = 256 * 1024 * 1024;
/** Of a folder: so many of its files are read, and so much of each. Of an archive, so many that are no text themselves. */
const MOST_IN_FOLDER = 200, LETTERS_IN_FOLDER = 400_000, MOST_IN_ARCHIVE = 20;
/** So many pictures stay as they go to a model, for the next question about them. */
const KEPT = 10;
/** Of a folder, so many sounds are written down. Each takes a while. */
const MOST_HEARD = 10;
/** With a longer sound it is said how far Solum is, and in its text when something was said. */
const LONG_MS = 5 * 60_000, TIMES_FROM_S = 120;
/** These say nothing about the file, so the next time can be another. */
const NOT_KEPT: ReadonlySet<Unseen | undefined> = new Set<Unseen>(["elsewhere", "incognito", "unheard", "many", "failed"]);

/** Runs so many at a time, in the order in which they came. */
function lane(most: number) {
  const waiting: (() => void)[] = [];
  let running = 0;
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (running < most) running++; else await new Promise<void>((go) => { waiting.push(go); });
    try { return await work(); } finally {
      const next = waiting.shift();
      if (next) next(); else running--;
    }
  };
}
/** Ends the waiting and not the work, because the next message wants that as well. */
function until<T>(signal: AbortSignal | undefined, work: Promise<T>): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

/**
 * Reads what the user has attached: once, and kept with the file. It begins when somebody asks for it, which is the window where the file
 * was attached, or else the message that it goes with.
 */
export class FileReading {
  helper?: FileHelper;
  private readonly jobs = new Map<string, Job>();
  private readonly kinds = new Map<string, Promise<FileKind>>();
  /** What was read of a file that is only in memory, for as long as that is there. */
  private readonly held = new WeakMap<Buffer, Read>();
  /** What was not read, and would not be a moment later either, or could not be kept. */
  private readonly unseen = new Map<string, Read>();
  private readonly jpegs = new Map<string, Buffer>();
  private readonly closed = new AbortController();
  /** What somebody has said that is spoken in a file. */
  private readonly spoken = new Map<string, string>();
  /** A picture is there soon, so none waits behind a long document, and a document none behind a sound. */
  private readonly quick = lane(2);
  private readonly slow = lane(1);
  private readonly ear = lane(1);
  /** Tests wait less for whoever else is being heard. */
  waits = WAITS;

  /** `find` is for the files of a folder, and `speech` for what is said in a sound. */
  constructor(private readonly db: OneDb, private readonly find: (id: string) => AttachedFile | undefined, private readonly speech: () => NativeSpeechService | undefined = () => undefined) {}

  /** Only the app on a Mac has the program for pictures, PDF, old documents and sound. */
  readWith(helper: FileHelper): void { this.helper = helper; }

  async close(): Promise<void> {
    this.closed.abort();
    await Promise.all([...this.jobs.values()].map(({ read }) => read));
  }

  /** Begins to read it when nobody has. */
  async state(file: AttachedFile): Promise<FileState> {
    if (file.meta.kind === "folder") {
      const states = await Promise.all((await this.inside(file)).map(({ file: one, many }) => (one && !many ? this.state(one) : undefined)));
      return { kind: "folder", ...(states.some((state) => state?.reading) && { reading: true as const }) };
    }
    const kind = await this.kind(file);
    if (kind === "text") return { kind };
    const read = this.known(file) ?? this.unseen.get(file.meta.id);
    if (!read || read.why === "incognito" && this.mayHear(file)) {
      const { ready, at } = this.begin(file, kind);
      return { kind, ...(!ready && { reading: true as const, ...(at && at.totalMs > LONG_MS && at) }) };
    }
    // Without the program it can still be shown to a model.
    const why = kind === "picture" && read.why === "elsewhere" ? await this.look(file).then((look) => (typeof look === "string" ? look : undefined)) : read.why === "empty" && read.scanned?.length ? undefined : read.why;
    return { kind: read.kind, ...(why && { why }), ...(why && read.speech && { speech: read.speech }) };
  }

  /** Nobody waits for it any more, such as when it was taken out of the message. */
  stop({ meta: { id } }: AttachedFile): void {
    this.jobs.get(id)?.stop.abort();
    this.jobs.delete(id);
  }

  /** Reads it once more: something that was in the way is gone, or another language is spoken in it than Solum thought. */
  async again(file: AttachedFile, language?: string): Promise<FileState> {
    const { id } = file.meta;
    if (language) {
      this.stop(file);
      this.spoken.set(id, language);
      if (file.bytes) this.held.delete(file.bytes); else forgetFileText(this.db, id);
    }
    this.unseen.delete(id);
    return this.state(file);
  }

  /** All that was read in it, for whoever wants to look at that. */
  async text(file: AttachedFile, signal?: AbortSignal): Promise<FileWords> {
    if (file.meta.kind === "folder") return { kind: "folder", text: await this.listOf(await this.inside(file)) };
    const kind = await this.kind(file);
    if (kind !== "text") return until(signal, this.read(file, kind));
    const { text, why, share } = await this.textOf(file);
    return { kind, text, ...(why && { why }), ...(share !== undefined && { cut: true }) };
  }

  /** A picture as a window can show it. Nothing when there is no program for that, or the file is none. */
  async shown(file: AttachedFile): Promise<string | undefined> {
    if (!this.helper || await this.kind(file) !== "picture") return undefined;
    const look = await this.look(file);
    return typeof look === "string" ? undefined : `data:${look.mimeType};base64,${look.dataBase64}`;
  }

  /** The files of a message with what a model may get of them. A folder is followed by the files in it. */
  async seen(files: readonly AttachedFile[], signal?: AbortSignal, waits?: Waits): Promise<SeenFile[]> {
    const open = new Set<NonNullable<Parameters<Waits>[0]>>();
    const waiting = async <T>(file: AttachedFile, kind: FileKind, read: Promise<T>): Promise<T> => {
      const mine = { name: file.meta.name, heard: isHeard(kind) };
      if (!this.known(file)) waits?.([...open.add(mine)][0]);
      try { return await until(signal, read); } finally { if (open.delete(mine)) waits?.([...open][0]); }
    };
    return (await Promise.all(files.map((file) => (file.meta.kind === "folder" ? this.folder(file, waiting, signal) : this.one(file, waiting, signal).then((one) => [one]))))).flat();
  }

  private async one(file: AttachedFile, waiting: Waiting, signal?: AbortSignal): Promise<SeenFile> {
    const { meta } = file, kind = await this.kind(file);
    if (kind === "text") return { meta, kind, ...await this.textOf(file), pictures: [], looks: async () => [] };
    // What was in the way the last time can be gone.
    this.unseen.delete(meta.id);
    if (kind === "picture") return {
      meta, kind, text: this.known(file)?.text ?? "", pictures: [1],
      looks: async () => { const look = await until(signal, this.look(file)); return [typeof look === "string" ? undefined : look]; },
      words: async () => {
        const { text, why } = await until(signal, this.read(file, kind)), look = why === "elsewhere" ? await this.look(file) : undefined;
        return { text, why: typeof look === "string" ? look : why };
      },
    };
    const read = await waiting(file, kind, this.read(file, kind)), { text, why, cut, pages, seconds, scanned = [] } = read;
    const note = pages ? pages === 1 ? "[It has one page.]" : `[It has ${pages} pages.]` : seconds ? `[It is ${clockOf(seconds * 1000)} long.${text ? " What is said in it was written down by Solum, which can have misheard a word." : ""}]` : undefined;
    return {
      meta, kind: read.kind, text, ...(why && { why }), ...(cut && { cut }), ...(note && { note }), pictures: scanned,
      looks: (numbers) => until(signal, read.kind === "film" ? this.moments(file, numbers) : this.pages(file, numbers)),
    };
  }

  // Folders

  /** The files that came with a folder. Of a large one, only the first are read. */
  private async inside(folder: AttachedFile): Promise<{ path: string; file?: AttachedFile; many: boolean }[]> {
    let list: unknown, sounds = 0;
    try { list = JSON.parse((await this.bytesOf(folder)).toString("utf8")); } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
    return (Array.isArray(list) ? list as ({ path?: unknown; id?: unknown } | null)[] : []).flatMap((item, at) => {
      if (typeof item?.path !== "string" || typeof item.id !== "string") return [];
      const file = this.find(item.id);
      return [{ path: item.path, file, many: at >= MOST_IN_FOLDER || /^(?:audio|video)\//.test(file?.meta.mimeType ?? "") && ++sounds > MOST_HEARD }];
    });
  }
  private listOf(files: readonly { path: string; file?: AttachedFile }[]): Promise<string> {
    return listed(files.map(({ path, file }) => ({ path, size: file?.meta.sizeBytes, read: async () => undefined })));
  }
  private async folder(folder: AttachedFile, waiting: Waiting, signal?: AbortSignal): Promise<SeenFile[]> {
    const files = await this.inside(folder), some = lane(4), { name } = folder.meta;
    const read = await Promise.all(files.flatMap(({ path, file, many }) => (file && file.meta.kind !== "folder" ? [some(async (): Promise<SeenFile> => {
      if (many) return { meta: { name: path, kind: file.meta.kind }, folder: name, kind: "other", why: "many", text: "", pictures: [], looks: async () => [] };
      const one = await this.one(file, waiting, signal), text = one.text.slice(0, LETTERS_IN_FOLDER);
      return { ...one, meta: { name: path, kind: file.meta.kind }, folder: name, text, ...(text.length < one.text.length && { cut: true as const }) };
    })] : [])));
    return [{ meta: folder.meta, kind: "other", text: await this.listOf(files), pictures: [], looks: async () => [] }, ...read.filter(({ why }) => why !== "many")];
  }

  // One file

  private pathOf({ relativePath }: AttachmentMeta): string { return path.join(this.db.workspaceDir, relativePath); }
  private async bytesOf({ meta, bytes }: AttachedFile, most?: number): Promise<Buffer> {
    if (bytes) return bytes.subarray(0, most);
    if (most === undefined) {
      if (meta.sizeBytes > WHOLE_BYTES) throw new UnreadFile("tooLarge");
      return readFile(this.pathOf(meta));
    }
    const file = await open(this.pathOf(meta));
    try {
      const room = Buffer.alloc(Math.min(most, (await file.stat()).size)), { bytesRead } = await file.read(room, 0, room.length, 0);
      return room.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  }
  private kind(file: AttachedFile): Promise<FileKind> {
    const { id, mimeType } = file.meta, there = this.kinds.get(id);
    if (there) return there;
    const kind = this.bytesOf(file, START_BYTES).then((start) => kindOf(start, mimeType));
    this.kinds.set(id, kind);
    kind.catch(() => this.kinds.delete(id));
    return kind;
  }
  private async textOf(file: AttachedFile): Promise<Pick<SeenFile, "text" | "why" | "share">> {
    const bytes = await this.bytesOf(file, TEXT_BYTES), text = textIn(bytes, file.meta.mimeType), share = bytes.length / file.meta.sizeBytes;
    return text === undefined ? { text: "", why: "unknown" } : { text, ...(!text.trim() && { why: "empty" as const }), ...(share < 1 && { share }) };
  }
  private known({ meta, bytes }: AttachedFile): Read | undefined {
    if (bytes) return this.held.get(bytes);
    const stored = fileText(this.db, meta.id);
    if (!stored) return undefined;
    const { unread, ...read } = stored;
    return { ...read, ...(unread && { why: unread }) };
  }
  private async read(file: AttachedFile, kind: FileKind): Promise<Read> { return this.known(file) ?? this.begin(file, kind).read; }

  private begin(file: AttachedFile, kind: FileKind): Job {
    const { id } = file.meta, running = this.jobs.get(id);
    if (running) return running;
    let has!: (jpeg?: Buffer) => void;
    const stop = new AbortController(), signal = AbortSignal.any([this.closed.signal, stop.signal]), job: Job = {
      stop, jpeg: new Promise((resolve) => { has = resolve; }),
      read: (kind === "picture" ? this.quick : isHeard(kind) ? this.ear : this.slow)(async () => {
        signal.throwIfAborted();
        return isHeard(kind) ? this.hear(file, kind, signal, (at) => { job.at = at; }) : this.readNow(file, kind, signal, (jpeg) => { job.ready = true; has(jpeg); });
      })
        .catch((error: unknown): Read => ({ kind, text: "", why: error instanceof UnreadFile ? error.why : "failed" }))
        .then(async (read) => { if (!signal.aborted) await this.keep(file, read); return read; })
        .finally(() => { has(); if (this.jobs.get(id) === job) this.jobs.delete(id); }),
    };
    this.jobs.set(id, job);
    return job;
  }
  /**
   * Nothing is written down for a session that keeps nothing. What was read does not get lost because it could not be written down, as on a
   * full disk: whoever waits for it gets it, and the next message with the file reads it once more.
   */
  private async keep({ meta, bytes }: AttachedFile, read: Read): Promise<void> {
    const { why, speech: _, ...rest } = read;
    if (NOT_KEPT.has(why)) this.unseen.set(meta.id, read);
    else if (bytes) this.held.set(bytes, read);
    else try {
      await this.db.writing(async () => { if (!isIncognito(this.db)) keepFileText(this.db, meta.id, { ...rest, ...(why && { unread: why as FileText["unread"] }) }); });
    } catch (error) {
      console.error(`What was read in a file could not be kept: ${(error as Error).message}`);
      this.unseen.set(meta.id, read);
    }
  }

  private async readNow(file: AttachedFile, kind: FileKind, signal: AbortSignal, has: (jpeg: Buffer) => void): Promise<Read> {
    const { helper } = this, elsewhere: Read = { kind, text: "", why: "elsewhere" };
    switch (kind) {
      case "picture": {
        if (!helper) return elsewhere;
        const { text } = await helper.picture(await this.bytesOf(file), true, signal, (jpeg) => { if (!file.bytes) this.keepJpeg(file.meta.id, jpeg); has(jpeg); });
        return { kind, text };
      }
      case "pdf": {
        if (!helper) return elsewhere;
        const { pages, texts, looked } = await helper.pdf(await this.bytesOf(file), signal), text = ofPages(texts);
        return { kind, text, pages, ...(looked.length && { scanned: looked }), ...(texts.length < pages && { cut: true }), ...(!text && { why: "empty" }) };
      }
      case "document": return helper ? { kind, ...written(await helper.document(await this.bytesOf(file), signal)) } : elsewhere;
      case "office": case "archive": {
        const bytes = await this.bytesOf(file), read = await readPacked(bytes, this.inArchive(signal));
        if (read !== "document") return { kind, text: read.text, ...(read.cut && { cut: true }) };
        return helper ? { kind, ...written(await helper.document(bytes, signal)) } : elsewhere;
      }
      default: return { kind, text: "", why: "unknown" };
    }
  }

  // Sounds and films

  /** Whoever writes down what is said needs the sound in a file, and while Solum is incognito nothing gets on the disk. */
  private mayHear({ bytes }: AttachedFile): boolean { return !bytes && !isIncognito(this.db); }
  private async hear(file: AttachedFile, named: FileKind, signal: AbortSignal, told: (at: Job["at"]) => void): Promise<Read> {
    const { helper, db } = this, { id } = file.meta, path = this.pathOf(file.meta), may = () => this.mayHear(file), most = RECORDING_LIMITS.seconds;
    if (!may()) return { kind: named, text: "", why: "incognito" };
    if (!helper && mediaType("sound", await this.bytesOf(file, 16)) !== "audio/wav") return { kind: named, text: "", why: "elsewhere" };
    const parts = helper ? helper.sound(path, most, signal) : soundOfWav(path, most);
    let about: Read = { kind: named, text: "" };
    try {
      const first = (await parts.next()).value as SoundPart | undefined, { seconds = 0, film = false } = first && "facts" in first ? first.facts : {};
      about = { kind: film ? "film" : "sound", text: "", seconds: Math.round(seconds), ...(film && { scanned: momentsOf(seconds) }) };
      const speech = this.speech(), language = this.spoken.get(id) ?? spokenLanguage(db);
      if (!speech?.writes) return { ...about, why: "unheard", speech: "helperUnavailable" };
      const can = await whenFree(() => speech.languages(language), (found) => found === "busy", signal, this.waits);
      if (typeof can === "string") return { ...about, why: may() ? "unheard" : "incognito", speech: can };
      const totalMs = Math.min(seconds, most) * 1000, tell = (doneMs: number) => told({ doneMs: Math.min(doneMs, totalMs), totalMs });
      tell(0);
      const written = await writeDown(speech, soundIn(parts), language, signal, { may, waits: this.waits, told: tell });
      if ("why" in written) return { ...about, why: may() ? "unheard" : "incognito", speech: written.why === "cancelled" || written.why === "timedOut" ? "recognitionFailed" : written.why };
      const missing = MISSING_PARTS[noteLanguage(db)];
      const text = written.parts.some(({ text }) => text) ? written.parts.map(({ ms, text = missing }) => (seconds > TIMES_FROM_S ? `[${clockOf(ms)}] ${text}` : text)).join("\n") : "";
      return { ...about, text, ...(written.language && { language: written.language }), ...(seconds > most && { cut: true }), ...(!text && { why: "empty" }) };
    } catch (error) {
      // A film without a sound can still be looked at.
      if (!(error instanceof UnreadFile)) throw error;
      return { ...about, why: error.why };
    } finally {
      await parts.return(undefined);
    }
  }
  private async moments(file: AttachedFile, seconds: readonly number[]): Promise<(Look | undefined)[]> {
    const { helper } = this;
    if (!helper || !seconds.length || file.bytes) return [];
    return this.quick(() => helper.film(this.pathOf(file.meta), seconds, this.closed.signal)).then((moments) => moments.map((moment) => moment && jpegLook(moment)), () => []);
  }
  /** What is in an archive is read from memory. */
  private inArchive(signal: AbortSignal): ReadElse {
    let left = MOST_IN_ARCHIVE;
    return async (_, bytes, kind) => {
      const { helper } = this;
      if (!helper || signal.aborted || left-- <= 0) return undefined;
      return kind === "picture" ? (await helper.picture(bytes, true, signal)).text : kind === "pdf" ? ofPages((await helper.pdf(bytes, signal)).texts) : kind === "document" ? helper.document(bytes, signal) : undefined;
    };
  }

  // Pictures

  private keepJpeg(id: string, jpeg: Buffer): void {
    this.jpegs.delete(id);
    this.jpegs.set(id, jpeg);
    for (const oldest of [...this.jpegs.keys()].slice(0, -KEPT)) this.jpegs.delete(oldest);
  }
  /** A picture as a model gets it, or why it cannot. */
  private async look(file: AttachedFile): Promise<Look | Unseen> {
    const { id } = file.meta, { helper } = this;
    if (!helper) return this.asItIs(file);
    const kept = this.jpegs.get(id) ?? await this.jobs.get(id)?.jpeg;
    if (kept) return jpegLook(kept);
    return this.quick(async () => helper.picture(await this.bytesOf(file), false, this.closed.signal)).then(({ jpeg }) => {
      if (!file.bytes) this.keepJpeg(id, jpeg);
      return jpegLook(jpeg);
    }, (error: unknown) => (error instanceof UnreadFile ? error.why : "failed"));
  }
  /** Where nothing can make another one of it. The place where it was taken goes, and how it is turned stays. */
  private async asItIs(file: AttachedFile): Promise<Look | Unseen> {
    const bytes = await this.bytesOf(file), type = mediaType("picture", bytes), clean = type === "image/gif" ? bytes : withoutPlace(bytes);
    if (!TAKEN.has(type)) return "elsewhere";
    if (!clean) return "damaged";
    return clean.length > MODEL_IMAGE_LIMITS.bytes ? "tooLarge" : { mimeType: type as PictureType, dataBase64: clean.toString("base64") };
  }
  private async pages(file: AttachedFile, numbers: readonly number[]): Promise<(Look | undefined)[]> {
    const { helper } = this;
    if (!helper || !numbers.length) return [];
    return this.quick(async () => helper.pages(await this.bytesOf(file), numbers, this.closed.signal)).then((pages) => pages.map((page) => page && jpegLook(page)), () => []);
  }
}

const TAKEN: ReadonlySet<string | undefined> = new Set<PictureType>(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const jpegLook = (jpeg: Buffer): Look => ({ mimeType: "image/jpeg", dataBase64: jpeg.toString("base64") });
async function* soundIn(parts: AsyncGenerator<SoundPart>): AsyncGenerator<Buffer> { for await (const part of parts) if ("bytes" in part) yield part.bytes; }
/** A few moments of a film, one in the middle of each part of it. */
const momentsOf = (seconds: number) => { const count = seconds > 10 ? 6 : 3; return seconds ? Array.from({ length: count }, (_, at) => Math.round((at + 0.5) * seconds / count * 10) / 10) : []; };
const ofPages = (texts: readonly string[]) => texts.flatMap((text, at) => (text.trim() ? [`[Page ${at + 1}]\n${text.trim()}`] : [])).join("\n\n");
const written = (text: string): Pick<Read, "text" | "why"> => ({ text, ...(!text.trim() && { why: "empty" as const }) });
