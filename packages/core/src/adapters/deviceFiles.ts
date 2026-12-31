import { createHash, randomUUID } from "node:crypto";
import { constants, mkdirSync, readdirSync, renameSync, rmSync, statfsSync, statSync, truncateSync } from "node:fs";
import { open, readFile, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { buildQuickCaptureRecord } from "../capture/quickCapture.js";
import { addColumn, type OneDb } from "../db/oneDb.js";
import { languageFor, type Language } from "../languages.js";
import { mediaType } from "../mediaType.js";
import { placeIn, soundTypeOf, withoutPlace } from "../privacy/photoPlace.js";
import { getSettings } from "../settings/settings.js";
import type { AttachmentMeta } from "../types.js";

/**
 * Photos and files that a paired device sends with a note:
 *
 *   start -> parts, each where the one before ended -> finish -> attachment of the note
 *
 * What has come is in a file of `incoming` from the first byte on, so a connection can break at any point and the device goes on from
 * there. How far it is, is how long that file is. When all of it is there and its SHA-256 is right, the place is taken out of a photo, and
 * the file becomes an attachment in `uploads` like any other. Nothing here opens, unpacks or runs a file.
 *
 * A spoken note is such a file, and the device says so. Its note has a line in place of the text until somebody on this computer has written that.
 */
const TABLES = `
CREATE TABLE IF NOT EXISTS device_uploads (
  -- A hash of the device and all that it has said at the start. So the same start again is the same file.
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  size INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  -- These three are emptied when it is saved.
  name TEXT NOT NULL,
  note TEXT NOT NULL,
  text TEXT NOT NULL,
  keep_place INTEGER NOT NULL,
  -- The id of the note that has it.
  saved TEXT
);
CREATE INDEX IF NOT EXISTS idx_device_uploads_device ON device_uploads(device_id, started_at);`;

/** In the workspace. A restore does not bring it back, and no backup has it. */
export const INCOMING_FOLDER = "incoming";
const DAY_MS = 86_400_000, MB = 1_000_000;
export const DEVICE_FILE_LIMITS = {
  file: 100 * MB,
  /** Of one device, in any 24 hours. */
  day: 1_000 * MB,
  /** Of one device, started and not finished. */
  open: 5,
  name: 200,
  /** An upload that is not finished by then goes. */
  openMs: DAY_MS,
  /** How many saved files of one device are known again. */
  saved: 1_000,
  /** What stays free on the disk. A photo is there twice for a moment. */
  room: 512 * 1024 * 1024,
} as const;

/** Why a file is not taken, for the device to tell the person. */
export type DeviceFileWhy = "too_large" | "day_full" | "too_many" | "no_room" | "offset" | "damaged" | "place" | "gone";
export class DeviceFileRefusal extends Error {
  constructor(readonly why: DeviceFileWhy, message: string, readonly more: { /** What is there. The device goes on from here. */ at?: number; /** In how many milliseconds to try again. */ again?: number } = {}) { super(message); }
}

export interface NewDeviceFile {
  /** Stands for this one file. */
  key: string; name: string; size: number;
  /** What to write with it. */
  text?: string;
  /** Files with the same one, and the same text, are in one note. */
  note?: string;
  /** The person wants to keep where the photo was taken. */
  keepPlace?: boolean;
  /** The person has said this note, and it is a sound. */
  spoken?: boolean;
}
export interface DeviceFileState { id: string; state: "open" | "saved"; at: number; size: number; /** Of an open one. */ until?: string; /** The id of the note. */ saved?: string }
interface Owner { id: string; name: string }
interface Row { id: string; device_id: string; size: number; started_at: number; name: string; note: string; text: string; keep_place: number; spoken: number; saved: string | null }
/** `stop` ends the connection that the bytes come from. */
export interface FileBytes { bytes: AsyncIterable<Buffer>; stop(): void }

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
/** Of a note from a device. Made from all of it, so another text under the same key is another note. */
export const deviceNoteId = (device: string, key: string, text: string) => `device-${hash(JSON.stringify([device, key, text])).slice(0, 32)}`;
/** Stands in a spoken note in place of the text that is not there. */
const NO_TEXT: Record<Language, string> = {
  en: "(There is no text of “{name}” yet.)", ko: "(“{name}”의 글이 아직 없습니다.)", ja: "（「{name}」の文字はまだありません。）", "zh-Hans": "（“{name}”还没有文字。）", "zh-Hant": "（「{name}」還沒有文字。）",
  es: "(Todavía no hay texto de «{name}».)", "pt-BR": "(Ainda não há texto de “{name}”.)", fr: "(Il n’y a pas encore de texte de « {name} ».)", de: "(Von „{name}“ gibt es noch keinen Text.)",
  sv: "(Det finns ingen text av ”{name}” ännu.)",
};
const gone = () => new DeviceFileRefusal("gone", "There is no such file on its way. Start it again.");
const noRoom = () => new DeviceFileRefusal("no_room", "There is not enough free space on the computer.");
const FULL = new Set(["ENOSPC", "EDQUOT", "EFBIG"]);
/** Also when it is the database that has no room any more. */
const isFull = (error: unknown) => (error instanceof DeviceFileRefusal && error.why === "no_room") || FULL.has((error as NodeJS.ErrnoException).code ?? "") || (error as { errcode?: number }).errcode === 13;

export class DeviceFiles {
  private readonly writing = new Map<string, { stop(): void; done: Promise<unknown> }>();
  private readonly finishing = new Map<string, Promise<DeviceFileState>>();
  private cleaning: Promise<unknown> = Promise.resolve();
  /** Copies in the folder that somebody works with now, by the name of the file. */
  readonly inUse = new Set<string>();
  /** A spoken note was saved, with this line where its text belongs. */
  onSpoken?: (spoken: { note: string; file: AttachmentMeta; line: string }) => void;
  /** Tests have a disk that is full. */
  disk = {
    free: (folder: string): number => { const { bavail, bsize } = statfsSync(folder); return bavail * bsize; },
    write: async (file: FileHandle, bytes: Buffer, at: number): Promise<number> => (await file.write(bytes, 0, bytes.length, at)).bytesWritten,
  };

  constructor(private readonly db: OneDb, private readonly now: () => number, /** Notes that a device has used its right. */ private readonly used: (device: Owner) => void) {
    db.sqlite.exec(TABLES);
    addColumn(db, "device_uploads", "spoken", "INTEGER NOT NULL DEFAULT 0");
  }

  /** The same again says how far it is, and changes nothing. */
  start({ id: device }: Owner, { key, name, size, text = "", note = key, keepPlace = false, spoken = false }: NewDeviceFile): DeviceFileState {
    if (!Number.isSafeInteger(size) || size < 1) throw new TypeError("size must be the length of the file in bytes.");
    if (spoken && keepPlace) throw new TypeError("A spoken note is always kept without a place.");
    this.sweep();
    const id = hash(JSON.stringify([device, key, name, size, note, text, keepPlace, ...(spoken ? ["spoken"] : [])])).slice(0, 32), known = this.row(device, id);
    if (known) return this.stateOf(known);
    if (size > DEVICE_FILE_LIMITS.file) throw new DeviceFileRefusal("too_large", `A file can have at most ${DEVICE_FILE_LIMITS.file} bytes.`);
    const { sqlite } = this.db, now = this.now(), all = sqlite.prepare("SELECT size, started_at, saved FROM device_uploads WHERE device_id = ? AND started_at > ? ORDER BY started_at").all(device, now - DAY_MS) as unknown as Row[];
    if (all.filter(({ saved }) => saved === null).length >= DEVICE_FILE_LIMITS.open) throw new DeviceFileRefusal("too_many", `At most ${DEVICE_FILE_LIMITS.open} files can be on their way. Finish one first.`);
    let over = all.reduce((sum, one) => sum + one.size, size) - DEVICE_FILE_LIMITS.day;
    if (over > 0) {
      const last = all.find((one) => (over -= one.size) <= 0)!;
      throw new DeviceFileRefusal("day_full", `One device can send at most ${DEVICE_FILE_LIMITS.day} bytes in a day.`, { again: last.started_at + DAY_MS - now });
    }
    this.needRoom(size * 2);
    this.db.transaction(() => {
      sqlite.prepare("INSERT INTO device_uploads (id, device_id, size, started_at, name, note, text, keep_place, spoken) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, device, size, now, name, deviceNoteId(device, note, text), text, Number(keepPlace), Number(spoken));
      sqlite.prepare("DELETE FROM device_uploads WHERE device_id = ?1 AND saved IS NOT NULL AND rowid <= (SELECT rowid FROM device_uploads WHERE device_id = ?1 AND saved IS NOT NULL ORDER BY rowid DESC LIMIT 1 OFFSET ?2)").run(device, DEVICE_FILE_LIMITS.saved);
    });
    return this.state({ id: device }, id);
  }

  state({ id: device }: Pick<Owner, "id">, id: string): DeviceFileState { return this.stateOf(this.mine(device, id)); }

  /** Writes a part where the one before ended. What has come stays when the connection breaks, and a new part ends an old one that hangs. */
  async take({ id: device }: Owner, id: string, at: number, { bytes, stop }: FileBytes): Promise<DeviceFileState> {
    await this.finishing.get(id)?.catch(() => {});
    if (this.mine(device, id).saved) return this.state({ id: device }, id);
    const before = this.writing.get(id), work = (async () => {
      before?.stop();
      await before?.done.catch(() => {});
      return this.write(this.mine(device, id), at, bytes);
    })(), mine = { stop, done: work };
    this.writing.set(id, mine);
    try {
      return await work;
    } catch (error) {
      if (!isFull(error)) throw error;
      // A part of a file is of no use, and the computer needs the room now. The device has the whole one.
      this.drop(id);
      throw noRoom();
    } finally {
      if (this.writing.get(id) === mine) this.writing.delete(id);
    }
  }

  private async write(row: Row, at: number, bytes: AsyncIterable<Buffer>): Promise<DeviceFileState> {
    const { id, size } = row, there = this.sizeOf(id);
    if (row.saved) return this.stateOf(row);
    if (at !== there) throw new DeviceFileRefusal("offset", "The file goes on from another place.", { at: there });
    this.needRoom(size - at + size);
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    const file = await open(this.part(id), constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
    let left = false;
    try {
      let to = at;
      for await (const piece of bytes) {
        // Ended, too old, or without the right by now.
        if (!this.isOpen(id)) { left = true; throw gone(); }
        // A film is refused at its beginning and not after all of it has come.
        if (to === 0 && !row.keep_place && placeIn(piece, !!row.spoken) === "stuck") { this.drop(id); left = true; throw stuck(); }
        if (to + piece.length > size) throw new DeviceFileRefusal("too_large", "This is more than the size that was said at the start.", { at: to });
        for (let done = 0; done < piece.length;) {
          const written = await this.disk.write(file, piece.subarray(done), to);
          if (!written) throw Object.assign(new Error("The disk took nothing."), { code: "ENOSPC" });
          done += written;
          to += written;
        }
      }
    } finally {
      await file.close();
      if (left) this.remove(id);
    }
    return this.state({ id: row.device_id }, id);
  }

  /** Two at once are one. `still` says whether the device may come in at all at this moment. */
  finish(device: Owner, id: string, whole: { size: number; sha256: string }, still: () => boolean): Promise<DeviceFileState> {
    const running = this.finishing.get(id);
    if (running && this.row(device.id, id)) return running;
    const work = this.check(device, id, whole, still).catch((error: unknown) => {
      if (!isFull(error)) throw error;
      this.drop(id);
      throw noRoom();
    }).finally(() => { this.finishing.delete(id); });
    this.finishing.set(id, work);
    return work;
  }

  private async check(device: Owner, id: string, { size, sha256 }: { size: number; sha256: string }, still: () => boolean): Promise<DeviceFileState> {
    const row = this.mine(device.id, id), writer = this.writing.get(id), part = this.part(id), clean = join(this.folder, `${id}.clean`);
    if (row.saved) return this.stateOf(row);
    writer?.stop();
    await writer?.done.catch(() => {});
    const at = this.sizeOf(id);
    if (size !== row.size || at !== row.size) throw new DeviceFileRefusal("offset", "Not all of the file is there.", { at });
    let source = part, sizeBytes = size, start: Buffer;
    const file = await open(part, "r+").catch((error: NodeJS.ErrnoException) => { throw error.code === "ENOENT" ? gone() : error; });
    try {
      const sum = createHash("sha256");
      for await (const piece of file.createReadStream({ start: 0, autoClose: false })) sum.update(piece as Buffer);
      if (sum.digest("hex") !== sha256.toLowerCase()) {
        if (this.isOpen(id)) truncateSync(part, 0);
        throw new DeviceFileRefusal("damaged", "This is not the file that was sent. Send it again from the beginning.", { at: 0 });
      }
      await file.sync();
      start = Buffer.alloc(Math.min(size, 65_536));
      await file.read(start, 0, start.length, 0);
    } finally {
      await file.close();
    }
    const place = row.keep_place ? "none" : placeIn(start, !!row.spoken);
    if (place !== "none") {
      // A photo is in memory for this, so one after the other, however many come at once.
      const turn = this.cleaning.then(() => (place === "removable" ? this.clean(part, clean) : undefined));
      this.cleaning = turn.catch(() => {});
      const bytes = await turn;
      if (bytes === undefined) { this.drop(id); throw stuck(); }
      source = clean;
      sizeBytes = bytes;
    }
    // From here on nothing waits before it is saved.
    if (!still() || !this.isOpen(id)) { rmSync(clean, { force: true }); throw gone(); }
    const sound = source === clean && !mediaType("picture", start) ? soundTypeOf(start) : undefined;
    return this.save(device, row, source, sizeBytes, sound ? [sound, ENDINGS[sound]!] : typeOf(start));
  }

  /** Writes the photo without its place, and says how long it is then. */
  private async clean(from: string, to: string): Promise<number | undefined> {
    const without = withoutPlace(await readFile(from));
    if (!without) return undefined;
    this.needRoom(without.length);
    const copy = await open(to, "w", 0o600);
    try { await copy.writeFile(without); await copy.sync(); } finally { await copy.close(); }
    return without.length;
  }

  /** As `OneDb.addAttachment`, but the file is there already and only moves. */
  private save(device: Owner, { id, note, text, name: given, spoken }: Row, source: string, sizeBytes: number, type: Kind | undefined): DeviceFileState {
    const { sqlite } = this.db, name = nameFor(given, type), mimeType = type?.[0] ?? "application/octet-stream", kind = type?.[2] ? "image" : "file", file = randomUUID();
    // Its name on the disk is Solum's own, and ends as the content says. So nothing of a name that somebody else chose is there.
    const meta: AttachmentMeta = { id: file, name, mimeType, sizeBytes, relativePath: `uploads/${file}-from-device${type?.[1][0] ?? ""}`, kind, uploadedAt: new Date().toISOString() };
    mkdirSync(join(this.db.workspaceDir, "uploads"), { recursive: true });
    // Until it is listed, it counts as one to be removed. So nothing stays when Solum stops in between, and the device sends it again.
    sqlite.prepare("INSERT OR IGNORE INTO deleted_files VALUES (?)").run(meta.relativePath);
    const line = spoken && mimeType.startsWith("audio/") ? NO_TEXT[noteLanguage(this.db)].replace("{name}", () => name) : undefined;
    let heard: string | undefined;
    try {
      renameSync(source, join(this.db.workspaceDir, meta.relativePath));
      this.db.transaction(() => {
        // A note that the user has deleted does not come back for a photo that is late. The photo is not lost either, and gets one of its own.
        const has = !!this.db.getRecord(note), to = has || !sqlite.prepare("SELECT 1 FROM trash WHERE json_extract(record, '$.id') = ?").get(note) ? note : `device-${id}`;
        if (!has) this.db.createRecord({ ...(buildQuickCaptureRecord({ type: "note", text: text.replaceAll("\0", "") }) ?? { type: "note", title: name, status: "inbox", provenance: "user_direct" }), id: to, properties: { device: device.name } });
        this.db.listFile(meta, to);
        if (line) { const { body } = this.db.getRecord(to)!; this.db.updateRecord(to, { body: `${body}${body && "\n\n"}${line}` }); heard = to; }
        sqlite.prepare("UPDATE device_uploads SET saved = ?, name = '', note = '', text = '' WHERE id = ?").run(to, id);
        this.used(device);
      });
    } catch (error) {
      this.db.dropFile(meta);
      throw error;
    }
    this.remove(id);
    if (line && heard) this.onSpoken?.({ note: heard, file: meta, line });
    return this.state(device, id);
  }

  /** The device does not want to send it any more. */
  cancel({ id: device }: Owner, id: string): void {
    if (this.mine(device, id).saved) return;
    this.writing.get(id)?.stop();
    this.drop(id);
  }

  /** What is too old, and what is of a device that was ended or may not send files any more, goes. Also what a crash or a restore has left. */
  sweep(): void {
    const { sqlite } = this.db;
    sqlite.prepare(`DELETE FROM device_uploads WHERE saved IS NULL AND (started_at <= ? OR NOT EXISTS (${MAY}))`).run(this.now() - DEVICE_FILE_LIMITS.openMs);
    let names: string[];
    try { names = readdirSync(this.folder); } catch { return; }
    for (const name of names) {
      const id = /^([0-9a-f]{32})\.(?:part|clean|wav)$/.exec(name)?.[1];
      if (!id || this.inUse.has(name)) continue;
      // The sound of a spoken note as the computer reads it, left by a crash.
      if (name.endsWith(".wav")) rmSync(join(this.folder, name), { force: true }); else if (!this.isOpen(id)) this.remove(id);
    }
  }

  get folder() { return join(this.db.workspaceDir, INCOMING_FOLDER); }
  private part(id: string) { return join(this.folder, `${id}.part`); }
  private sizeOf(id: string) { return statSync(this.part(id), { throwIfNoEntry: false })?.size ?? 0; }
  private row(device: string, id: string) { return this.db.sqlite.prepare("SELECT * FROM device_uploads WHERE id = ? AND device_id = ?").get(id, device) as unknown as Row | undefined; }
  /** One of another device is as one that is not there. */
  private mine(device: string, id: string): Row { const row = this.row(device, id); if (!row) throw gone(); return row; }
  private isOpen(id: string) { return !!this.db.sqlite.prepare(`SELECT 1 FROM device_uploads WHERE id = ? AND saved IS NULL AND EXISTS (${MAY})`).get(id); }
  private stateOf({ id, size, saved, started_at: from }: Row): DeviceFileState {
    return saved ? { id, state: "saved", at: size, size, saved } : { id, state: "open", at: this.sizeOf(id), size, until: new Date(from + DEVICE_FILE_LIMITS.openMs).toISOString() };
  }
  /** The file first, so that the database has room again to forget it. */
  private drop(id: string) { this.remove(id); this.db.sqlite.prepare("DELETE FROM device_uploads WHERE id = ? AND saved IS NULL").run(id); }
  /** One that is still open in this moment stays on Windows, and goes at the next look. */
  private remove(id: string) { for (const end of ["part", "clean"]) try { rmSync(join(this.folder, `${id}.${end}`), { force: true }); } catch { /* The next look. */ } }
  private needRoom(bytes: number) {
    let free: number;
    // A disk that does not say how much room it has. Then writing decides.
    try { free = this.disk.free(this.db.workspaceDir); } catch { return; }
    if (free < bytes + DEVICE_FILE_LIMITS.room) throw noRoom();
  }
}

/** Whether the device of a row may send files at this moment. */
const MAY = "SELECT 1 FROM devices, json_each(devices.may) WHERE devices.id = device_uploads.device_id AND json_each.value = 'files'";
const stuck = () => new DeviceFileRefusal("place", "Solum cannot take the place out of this kind of file, or not of this one. Ask the person whether to send it with the place.");

/** Of what Solum itself writes into a note. */
export function noteLanguage(db: OneDb): Language {
  const { language } = getSettings(db).general;
  return language === "system" ? languageFor(Intl.DateTimeFormat().resolvedOptions().locale) ?? "en" : language;
}

/** What a file is by its content: the type, the endings that fit, and whether Solum shows it as a picture. */
type Kind = readonly [type: string, endings: readonly string[], picture?: true];
const ENDINGS: Record<string, readonly string[]> = {
  "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/gif": [".gif"], "image/webp": [".webp"], "image/heic": [".heic", ".heif"],
  "audio/wav": [".wav"], "audio/mpeg": [".mp3"], "audio/ogg": [".ogg", ".oga", ".opus"], "audio/flac": [".flac"], "audio/mp4": [".m4a", ".mp4", ".m4b", ".3gp", ".aac"], "audio/webm": [".webm", ".weba"],
  "audio/aac": [".aac"], "audio/amr": [".amr"], "audio/x-caf": [".caf"],
};
function typeOf(start: Buffer): Kind | undefined {
  const picture = mediaType("picture", start), sound = mediaType("sound", start), text = start.toString("latin1", 0, 16);
  if (picture) return [picture, ENDINGS[picture]!, true];
  if (sound) return [sound, ENDINGS[sound]!];
  // What phones and their programs record besides.
  const recorded = /^\xff[\xf0\xf1\xf8\xf9]/.test(text) ? "audio/aac" : text.startsWith("#!AMR") ? "audio/amr" : text.startsWith("caff\0\x01") ? "audio/x-caf" : undefined;
  if (recorded) return [recorded, ENDINGS[recorded]!];
  if (/^.{4}ftypavi[fs]/s.test(text)) return ["image/avif", [".avif"]];
  if (/^.{4}ftypqt/s.test(text)) return ["video/quicktime", [".mov"]];
  if (/^.{4}ftyp/s.test(text)) return ["video/mp4", [".mp4", ".m4v", ".3gp"]];
  if (text.startsWith("%PDF-")) return ["application/pdf", [".pdf"]];
  // Never as a page or a program, whatever its words are. The end can be in the middle of a letter.
  try { if (!/[\0-\x08\x0e-\x1a]/.test(new TextDecoder("utf-8", { fatal: true }).decode(start, { stream: true }))) return ["text/plain", []]; } catch { /* No text. */ }
  return undefined;
}

/** One line without a folder in it and without what is not seen or turns the text around. A picture ends as what it is, so that no name says something else. */
function nameFor(given: string, type: Kind | undefined): string {
  const plain = (given.split(/[\\/]/).pop() ?? "").replace(/[\p{C}\p{Z}\s]+/gu, " ").trim().replace(/^\.+/, ""), [, endings = []] = type ?? [];
  const end = /\.[A-Za-z0-9]{1,10}$/.exec(plain)?.[0] ?? "", fits = !endings.length || endings.includes(end.toLowerCase());
  const letters = [...(fits ? plain.slice(0, plain.length - end.length) : plain)].slice(0, 100).join("").trim();
  return (letters || "file") + (fits ? end : endings[0]!);
}
