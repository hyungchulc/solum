import { MODEL_IMAGE_LIMITS, UnreadFile } from "@solum/core";
import { askHelper } from "./helperRun.js";
import type { TrustedHelper } from "./nativeSpeechOwner.js";
import type { SoundPart } from "./waveFile.js";

/** As in FileReading.swift: a letter for what comes, its length, and that. */
const MOST_BYTES = 64 * 1024 * 1024;
/** The longest time without anything new. macOS gets its reading of pictures ready when a program asks for that the first time, which takes more than a minute. */
const PATIENCE_MS = 150_000;
/** How large a picture of a file gets. The models make it smaller than that themselves, and the text on a page can still be read. */
const LONGEST = 2000, FILM_LONGEST = 1000, FILM_BYTES = 400_000;
/** More of a long PDF is read by nobody, and a page that is only a picture takes about a second. */
const MOST_PAGES = 2000, MOST_LOOKED = 100;

interface Facts { page?: number; pages?: number; text?: string; looked?: boolean; seconds?: number; film?: boolean; made?: string; end?: string }
type Part = { facts: Facts } | { bytes: Buffer };

/** What the program of the Mac app reads in files, each in a process of its own that is ended when it takes too long. */
export class FileHelper {
  constructor(private readonly helper: TrustedHelper, private readonly patience = PATIENCE_MS) {}

  /** Everything up to its last part, which says how it went. */
  private async *parts(request: unknown[], file?: Uint8Array, signal?: AbortSignal): AsyncGenerator<Part> {
    const run = askHelper(this.helper, "read-file", [`${JSON.stringify([1, "readFile", ...request])}\n`, ...(file ? [file] : [])], this.patience, signal);
    const notStarted = () => new Error("The program that reads files could not be started.");
    if (!run) throw notStarted();
    try {
      for (;;) {
        const head = await run.take(5), length = head?.readUInt32LE(1) ?? 0, bytes = head && length <= MOST_BYTES ? await run.take(length) : undefined;
        signal?.throwIfAborted();
        if (!run.started()) throw notStarted();
        // The file has brought it to an end.
        if (!head || !bytes) throw new UnreadFile("damaged");
        if (String.fromCharCode(head[0]!) !== "F") { yield { bytes }; continue; }
        const facts = JSON.parse(bytes.toString()) as Facts;
        if (facts.end === undefined) { yield { facts }; continue; }
        if (facts.end === "done") return;
        throw new UnreadFile(facts.end === "locked" || facts.end === "tooLarge" ? facts.end : facts.end === "silent" ? "empty" : "damaged");
      }
    } finally {
      await run.close();
    }
  }

  /** Upright, as a JPEG and without anything that the file says about it. `words` also reads what is written in it, and `has` gets the picture before that. */
  async picture(file: Uint8Array, words: boolean, signal?: AbortSignal, has?: (jpeg: Buffer) => void): Promise<{ jpeg: Buffer; text: string }> {
    let jpeg: Buffer | undefined, text = "";
    for await (const part of this.parts(["picture", LONGEST, MODEL_IMAGE_LIMITS.bytes, words], file, signal)) {
      if ("bytes" in part) { jpeg = part.bytes; has?.(jpeg); } else text = part.facts.text ?? "";
    }
    if (!jpeg?.length) throw new UnreadFile("damaged");
    return { jpeg, text };
  }
  /** `looked`: the pages without a text of their own, whose text was read from a picture of them. */
  async pdf(file: Uint8Array, signal?: AbortSignal): Promise<{ pages: number; texts: string[]; looked: number[] }> {
    const texts: string[] = [], looked: number[] = [];
    let pages = 0;
    for await (const part of this.parts(["pdf", MOST_PAGES, MOST_LOOKED], file, signal)) if ("facts" in part) {
      const { facts } = part;
      pages = facts.pages ?? pages;
      if (facts.page === undefined) continue;
      texts[facts.page - 1] = facts.text ?? "";
      if (facts.looked) looked.push(facts.page);
    }
    return { pages, texts: Array.from(texts, (text) => text ?? ""), looked };
  }
  async pages(file: Uint8Array, numbers: readonly number[], signal?: AbortSignal): Promise<(Buffer | undefined)[]> {
    return this.pictures(["pages", LONGEST, MODEL_IMAGE_LIMITS.bytes, numbers], file, signal);
  }
  async document(file: Uint8Array, signal?: AbortSignal): Promise<string> {
    let text = "";
    for await (const part of this.parts(["document"], file, signal)) if ("facts" in part) text = part.facts.text ?? "";
    return text;
  }
  /** First how long it is, then what is heard as 16 kHz, one channel, 16 bits. */
  sound(path: string, seconds: number, signal?: AbortSignal): AsyncGenerator<SoundPart> {
    return this.parts(["sound", path, seconds], undefined, signal);
  }
  /** What is seen at these seconds of a film. */
  async film(path: string, seconds: readonly number[], signal?: AbortSignal): Promise<(Buffer | undefined)[]> {
    return this.pictures(["film", path, FILM_LONGEST, FILM_BYTES, seconds], undefined, signal);
  }
  private async pictures(request: unknown[], file?: Uint8Array, signal?: AbortSignal): Promise<(Buffer | undefined)[]> {
    const pictures: (Buffer | undefined)[] = [];
    for await (const part of this.parts(request, file, signal)) if ("bytes" in part) pictures.push(part.bytes.length ? part.bytes : undefined);
    return pictures;
  }
}
