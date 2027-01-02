import { clockOf, MODEL_IMAGE_LIMITS, modelWindow, PART_BREAK, providerOfChoice, tokensOf, type AttachmentMeta, type FileKind, type FilesFor, type ModelImage, type Unread } from "@solum/core";

/** Why there is nothing of a file: as its reader has found, or because of where Solum runs and how. */
export type Unseen = Unread | /** Only the app on a Mac reads this kind. */ "elsewhere" | /** Nothing may be on the disk now, and this kind is read only from a file. */ "incognito" | /** Nobody here can write down what is said. */ "unheard" | /** A large folder has others before it. */ "many" | "failed";
const WHY: Record<Unseen, string> = {
  unknown: "Solum cannot read what is in this file", locked: "A password protects this file, so Solum cannot read what is in it", damaged: "This file is damaged, so Solum cannot read what is in it",
  tooLarge: "This file is too large for Solum to read", empty: "There is no text in this file", elsewhere: "Solum cannot read files of this kind on this computer",
  incognito: "Solum is incognito and keeps nothing on the disk, so it could not listen to this file", unheard: "Solum could not write down what is said in this file",
  many: "Solum reads only the first files of a large folder", failed: "Solum could not read this file",
};
const isHeard = (kind?: FileKind) => kind === "sound" || kind === "film";
const whyOf = (why: Unseen, kind?: FileKind) => (why === "empty" && isHeard(kind) ? "Solum has heard nobody speak in this file" : WHY[why]);
/** For the model, in the place of what is in a file. Without it, a model writes about a file that it has never seen. */
export const notRead = (why: Unseen = "unknown", kind?: FileKind): string => `[${whyOf(why, kind)}, so only its name is here. Say so when the message is about what is in it.]`;

type File = Pick<AttachmentMeta, "name" | "kind">;
/** A file of a message as far as Solum has read it. */
export interface SeenFile {
  meta: File;
  /** The folder that it came with. Its name is the one in there. */
  folder?: string;
  /** It was attached to a message before this one. */
  earlier?: true;
  kind: FileKind;
  why?: Unseen;
  text: string;
  /** `text` is only its start, and what share of the file that is where somebody knows it. */
  cut?: true;
  share?: number;
  /** Said before the text, such as how long a sound is. */
  note?: string;
  /** What there is of it to look at, by the numbers of its pages where it has some. */
  pictures: readonly number[];
  /** Those of them as a model takes them, and nothing for one that cannot be made. */
  looks(numbers: readonly number[]): Promise<(Omit<ModelImage, "name"> | undefined)[]>;
  /** What is written in a picture, or why nobody can say. Only who cannot see it waits for that. */
  words?(): Promise<Pick<SeenFile, "text" | "why">>;
  /** What is said in place of its snippet, for the files of a mark on the screen. */
  instead?(snippet: string): string;
}

/** About how much of the files of one message goes along, in tokens as `tokensOf` counts them, and what each of them gets in any case. */
const ALL_FILES = 120_000, EACH = 700, PICTURE = 1_600;
/** When nobody says how much a model takes: what every one of the programs and companies takes at least. */
const windowOf = async (modelId: string) => await modelWindow(modelId) ?? (providerOfChoice(modelId) === "claude" ? 200_000 : 128_000);
/** What the files of one message may take of a request: in a small window no more than leaves room for the rest. */
export const roomFor = (files: number, window = Infinity): number => Math.floor(Math.min(Math.max(ALL_FILES, EACH * files), window / 3));

/** What each gets when they want so much together: one that needs less leaves the rest to the others. */
export function shares(wanted: readonly number[], room: number): number[] {
  const got = wanted.map(() => 0), smallest = [...wanted.keys()].sort((a, b) => wanted[a]! - wanted[b]!);
  let left = room;
  smallest.forEach((index, at) => { got[index] = Math.min(wanted[index]!, Math.floor(left / (smallest.length - at))); left -= got[index]!; });
  return got;
}

/** The tokens of a text, or at least `most` for a longer one. */
const wantedBy = (text: string, most: number) => tokensOf(text.slice(0, 3 * most + 3));
/** The start of a text as far as `most` tokens go. */
function startOf(text: string, most: number): string {
  let left = 3 * most, end = 0;
  for (const letter of text) {
    left -= letter <= "\x7f" ? 1 : 3 * letter.length;
    if (left < 0) break;
    end += letter.length;
  }
  return text.slice(0, end);
}
const onlyStart = (what: string, share?: number) => `[Only the start of this ${what} is here${share === undefined ? "" : `, about ${Math.max(1, Math.min(99, Math.round(100 * share)))}% of it`}. The rest did not fit. Say so when the answer can depend on it.]`;

/** As much of a text as `most` tokens hold. What is missing is said. Each of its parts, such as the sheets of a workbook, gets its share. */
function fitted({ text, cut, share: known = 1 }: Pick<SeenFile, "text" | "cut" | "share">, most: number): string {
  const parts = text.split(PART_BREAK).map((part) => part.trim()).filter(Boolean), got = shares(parts.map((part) => wantedBy(part, most)), most);
  return parts.map((part, index) => {
    const start = startOf(part, got[index]!).trim(), last = index === parts.length - 1, share = start.length / part.length * (last ? known : 1);
    return share < 1 || last && cut ? `${start}\n${onlyStart(parts.length > 1 ? "part" : "file", last && cut ? undefined : share)}` : start;
  }).join("\n\n");
}

/** Numbers one after the other as "1 to 4, 7". */
const listOf = (numbers: readonly number[]) => numbers.reduce<[number, number][]>((runs, number) => {
  const last = runs.at(-1);
  if (last && number === last[1] + 1) last[1] = number; else runs.push([number, number]);
  return runs;
}, []).map(([from, to]) => (from === to ? `${from}` : `${from}${to === from + 1 ? "," : " to"} ${to}`)).join(", ");

/** What is said about the pictures of a file: which of those of the message they are, or that nobody sees them. */
function aboutPictures({ kind, pictures }: SeenFile, at: ReadonlyMap<number, number>): string | undefined {
  if (!pictures.length) return undefined;
  const shown = pictures.filter((number) => at.has(number)), numbers = shown.map((number) => at.get(number)!), others = pictures.filter((number) => !at.has(number));
  const many = shown.length > 1, as = `attached as ${numbers.length > 1 ? "pictures" : "picture"} ${listOf(numbers)}`, look = `Look at ${many ? "them" : "it"}.`, named = (word: string, of: readonly number[]) => `${word}${of.length > 1 ? "s" : ""} ${listOf(of)}`;
  if (kind === "picture") return shown.length ? `[It is ${as}. ${look}]` : undefined;
  // The pictures of a film are named by their seconds.
  if (kind === "film") return shown.length ? `[What is seen in it at ${shown.map((second) => clockOf(second * 1000)).join(", ")} is ${as}. ${look}]` : "[You cannot see what is shown in it. Say so when the message is about that.]";
  return [
    ...(shown.length ? [`[${named("Page", shown)} ${many ? "are" : "is"} ${as}, because there is no text in ${many ? "them" : "it"} but only a picture. ${look}]`] : []),
    ...(others.length ? [`[You cannot see ${named("page", others)}, which ${others.length > 1 ? "are" : "is"} only a picture. What is written there was read by Solum.]`] : []),
  ].join("\n");
}

const KINDS: Partial<Record<FileKind, string>> = { picture: "image", sound: "recording", film: "film" };
/** What a model gets of one file: its name, what it has to know, and as much of the text as `most` tokens hold. `at` is which of the pictures of the message show it. */
export function snippetOf(file: SeenFile, most: number, at: ReadonlyMap<number, number> = new Map(), words: Pick<SeenFile, "text" | "why"> = file): string {
  const { kind, note } = file, label = `${file.earlier ? "From an earlier message. " : ""}${file.folder === undefined ? `Attached ${KINDS[kind] ?? file.meta.kind}` : `From the folder ${file.folder}`}: ${file.meta.name}`;
  const seen = aboutPictures(file, at), shown = file.pictures.some((number) => at.has(number)), why = kind === "picture" ? words.why : file.why;
  const all = (...lines: (string | undefined)[]) => [label, ...lines].filter(Boolean).join("\n");
  // Without its text, a film or a scanned page can still be looked at.
  if (why && !shown) return all(why === "empty" && kind === "text" ? "[The file is empty.]" : notRead(why, kind));
  if (kind !== "picture") return all(note, seen, why ? kind === "film" ? `[${whyOf(why, kind)}. Say so when the message is about what is said in it.]` : undefined : file.text && fitted(file, most));
  if (seen) return all(seen);
  const read = words.text.trim();
  return all(`[You cannot see this picture. ${read ? "This is only the text that Solum has read in it." : "Solum has found no text in it."} Say so when the message is about ${read ? "anything else in it" : "what is on it"}.]`, read && fitted({ text: read }, most));
}

/** Which pictures go along when not all do: the first of each file, then the second of each, and so on. In the order of the files. */
function chosenPictures(files: readonly SeenFile[], most: number): { file: number; number: number }[] {
  const rows = files.flatMap(({ pictures }, file) => pictures.map((number, turn) => ({ file, number, turn })));
  return rows.sort((a, b) => a.turn - b.turn || a.file - b.file).slice(0, most).sort((a, b) => a.file - b.file || a.turn - b.turn);
}

export interface AttachedFiles {
  /** The most that anybody gets of the text of each file. */
  texts(): Promise<string[]>;
  /** There is something in them to look at. */
  pictures: boolean;
  /** What this model gets. A small window gets less, because Ollama cuts the start of a long request away, with the rules in it. */
  to(modelId: string): Promise<FilesFor>;
  /** The same with files of earlier messages behind them. */
  and(files: readonly SeenFile[]): AttachedFiles;
}
/**
 * The files of one message. Who gets them is certain only when it goes out, see `attached` of a ChatRequest. `sees` says whether that one
 * may be given pictures, and `before` how many other pictures the message has.
 */
export function attachedFiles(files: readonly SeenFile[], { sees = async () => false, before = 0 }: { sees?(modelId: string): Promise<boolean>; before?: number } = {}): AttachedFiles | undefined {
  if (!files.length) return undefined;
  // The files of a folder share what it gets.
  const count = files.filter(({ folder }) => folder === undefined).length, pictures = files.some(({ pictures }) => pictures.length);
  const written = async (room: number, at: readonly ReadonlyMap<number, number>[] = []) => {
    const words = await Promise.all(files.map(async (file, index) => (file.kind === "picture" ? at[index]?.size ? { text: "" } : await file.words?.() : undefined) ?? file));
    const got = shares(words.map(({ text }) => wantedBy(text, room)), room);
    return files.map((file, index) => { const snippet = snippetOf(file, got[index]!, at[index], words[index]); return file.instead?.(snippet) ?? snippet; });
  };
  return {
    texts: () => written(roomFor(count)),
    pictures,
    and: (more) => attachedFiles([...files, ...more], { sees, before })!,
    to: async (modelId) => {
      const room = roomFor(count, await windowOf(modelId)), images: (ModelImage & { name: string })[] = [], at = files.map(() => new Map<number, number>());
      if (pictures && await sees(modelId)) {
        const chosen = chosenPictures(files, Math.min(MODEL_IMAGE_LIMITS.count - before, Math.max(1, Math.floor(room / 2 / PICTURE))));
        const looks = await Promise.all(files.map(({ looks }, file) => { const numbers = chosen.filter((one) => one.file === file).map(({ number }) => number); return numbers.length ? looks(numbers) : []; }));
        for (const [index, { meta }] of files.entries()) for (const [turn, { number }] of chosen.filter((one) => one.file === index).entries()) {
          const look = looks[index]![turn];
          if (look) at[index]!.set(number, before + images.push({ ...look, name: meta.name }));
        }
      }
      return { texts: await written(Math.max(Math.floor(room / 2), room - images.length * PICTURE), at), ...(images.length && { images }) };
    },
  };
}
