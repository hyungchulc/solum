import { createHash, createHmac, hkdfSync, randomUUID, timingSafeEqual } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { collect, decrypt, encrypt, lockTo, lockWithPassphrase, newIdentity, recipientOf, unlockWithIdentity, unlockWithPassphrase } from "../backup/age.js";
import { newPassphrase } from "../backup/encryption.js";
import { normalPassphrase } from "../backup/passphrase.js";
import { told } from "../texts.js";
import { replaceFile } from "../replaceFile.js";
import type { SyncDoc, SyncKind } from "./contents.js";
import type { Version } from "./versions.js";

/** What Solum calls its own folder in the one that the user has chosen. */
export const SYNC_FOLDER = "solum-sync";
const KEY_FILE = "key.age", DEVICES = "devices", FORMAT = 1;
/** No file that Solum writes comes near this. A larger one is not read into memory. */
const LARGEST = 512 * 1024 * 1024;
const DEVICE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/, NUMBERED = /^(\d{6,12})\.age$/, UNFINISHED = /^\.solum-[0-9a-f-]{36}\.tmp$/;
/** iCloud Drive leaves this in the place of a file that is not on this computer now. */
const AWAY = /^\.(.+)\.icloud$/;

/** What has changed: the whole record or chat as it is now, or null when it is gone for good. */
export interface Change { kind: SyncKind; id: string; version: Version; doc: SyncDoc | null }
export interface Head {
  /** Of the device, as its user calls it. */
  name: string;
  /** What is needed from this device begins with this number. The files before it are on their way out. */
  base: number;
  at: string;
}
/** `folder` is the id in the key file, so a file from another sync folder does not pass here. */
export interface SyncKey { identity: string; folder: string }

/** Not there yet, or not whole. Another try may read it. */
export class UnreadableError extends Error {}
/** It is fine, and this Solum does not know how to read it. */
export class NewerFormatError extends Error {}

const infoOf = (path: string) => lstat(path).catch(() => undefined);
/** Empty when it is not there. Any other trouble is no answer. */
const namesIn = (path: string) => readdir(path).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return [] as string[]; throw error; });
const isOfSystem = (name: string) => /^(?:\.DS_Store|desktop\.ini|Thumbs\.db|Icon\r)$/i.test(name) || UNFINISHED.test(name);
const sumOf = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const fileName = (number: number) => `${String(number).padStart(6, "0")}.age`;

/** The files of a device by number, and how large each is. `away` is what only a sync service has now. `others` are not from Solum, or not by this name. */
export interface Listing { numbers: number[]; away: Set<number>; bytes: Map<number, number>; others: number }

/** The folder that the devices share. Each writes in a place of its own, so a sync service never has two versions of one file. */
export class SyncFolder {
  readonly root: string;
  constructor(readonly dir: string) {
    this.root = join(dir, SYNC_FOLDER);
  }

  private of(device: string) {
    return join(this.root, DEVICES, device);
  }

  /** "wait" when something of a sync folder is there and its key is not. A new key would lock the others out. */
  async state(): Promise<"new" | "join" | "wait"> {
    if ((await infoOf(join(this.root, KEY_FILE)))?.isFile()) return "join";
    return (await namesIn(this.root)).some((name) => name === DEVICES || AWAY.exec(name)?.[1] === KEY_FILE) ? "wait" : "new";
  }

  /** Stands for the key file, so that another one in its place is noticed. Nothing when it is not there. */
  async keySum(): Promise<string | undefined> {
    return readFile(join(this.root, KEY_FILE)).then(sumOf, () => undefined);
  }

  /** For the first device. The passphrase locks the key, and the key the files, as in an encrypted backup. */
  async create(passphrase: string): Promise<SyncKey & { sum: string }> {
    const words = newPassphrase(passphrase), key: SyncKey = { identity: newIdentity(), folder: randomUUID() };
    const file = await collect(encrypt([Buffer.from(`# Solum sync\n# folder: ${key.folder}\n${key.identity}\n`)], await lockWithPassphrase(words)));
    await mkdir(this.root, { mode: 0o700 }).catch(unlessThere);
    await put(this.root, KEY_FILE, file);
    return { ...key, sum: sumOf(file) };
  }

  /** A wrong passphrase, or a key file that is not whole, changes nothing. */
  async open(passphrase: string): Promise<SyncKey & { sum: string }> {
    const file = await readFile(join(this.root, KEY_FILE)), text = await collect(decrypt([file], unlockWithPassphrase(normalPassphrase(passphrase)))).then(String, () => "");
    const [, folder, identity] = /^# Solum sync\n# folder: ([0-9a-f-]{36})\n(AGE-SECRET-KEY-\S+)\n$/.exec(text) ?? [];
    if (!folder || !identity) throw told(Error, "This passphrase does not open the sync folder, or its key file is not whole yet. Nothing was changed.");
    return { identity, folder, sum: sumOf(file) };
  }

  async devices(): Promise<{ ids: string[]; others: number }> {
    const names = await namesIn(join(this.root, DEVICES)), ids = names.filter((name) => DEVICE.test(name));
    return { ids: ids.sort(), others: names.filter((name) => !DEVICE.test(name) && !isOfSystem(name)).length };
  }

  async list(device: string): Promise<Listing> {
    const found: Listing = { numbers: [], away: new Set(), bytes: new Map(), others: 0 };
    for (const name of await namesIn(this.of(device))) {
      const away = AWAY.exec(name)?.[1], number = Number(NUMBERED.exec(away ?? name)?.[1]);
      if (!(number > 0) || fileName(number) !== (away ?? name)) { if (!isOfSystem(name)) found.others++; continue; }
      found.numbers.push(number);
      if (away) found.away.add(number);
      else found.bytes.set(number, (await infoOf(join(this.of(device), name)))?.size ?? 0);
    }
    found.numbers.sort((a, b) => a - b);
    return found;
  }

  async read(key: SyncKey, device: string, number: number): Promise<{ head: Head; changes: Change[] }> {
    const path = join(this.of(device), fileName(number)), info = await infoOf(path);
    if (!info?.isFile() || info.size > LARGEST) throw new UnreadableError();
    const text = await readFile(path).then((file) => collect(decrypt([file], unlockWithIdentity(key.identity)))).catch((cause: unknown) => { throw new UnreadableError(undefined, { cause }); });
    // The last line says that whoever wrote it has the key, and the first one that this is its place.
    const end = text.lastIndexOf("\n", text.length - 2) + 1, body = text.subarray(0, end), mac = Buffer.from(text.subarray(end).toString().trim(), "hex"), right = macOf(key, body);
    if (mac.length !== right.length || !timingSafeEqual(mac, right)) throw new UnreadableError();
    const [first, ...lines] = body.toString("utf8").trimEnd().split("\n"), head = JSON.parse(first!) as Head & SyncKey & { format: number; device: string; number: number };
    if (head.folder !== key.folder || head.device !== device || head.number !== number) throw new UnreadableError();
    if (head.format !== FORMAT) throw new NewerFormatError();
    return { head, changes: lines.map((line) => JSON.parse(line) as Change) };
  }

  /** Ready to be written. Its place is part of it. */
  async seal(key: SyncKey, device: string, number: number, head: Head, changes: readonly Change[]): Promise<Buffer> {
    const body = Buffer.from([{ format: FORMAT, folder: key.folder, device, number, ...head }, ...changes].map((line) => JSON.stringify(line) + "\n").join(""));
    return collect(encrypt([body, Buffer.from(macOf(key, body).toString("hex") + "\n")], lockTo(recipientOf(key.identity))));
  }

  /** `may` throws once it may not go out any more. It is asked before anything is made, and right before the file gets its name. */
  async write(device: string, number: number, file: Buffer, may: () => void = () => {}): Promise<void> {
    may();
    // Not the folder above: when that is not there, this is not the sync folder now, such as on a drive that is not connected.
    for (const path of [join(this.root, DEVICES), this.of(device)]) await mkdir(path, { mode: 0o700 }).catch(unlessThere);
    await put(this.of(device), fileName(number), file, may);
  }

  async remove(device: string, numbers: readonly number[], may: () => void = () => {}): Promise<void> {
    for (const number of numbers) for (const name of [fileName(number), `.${fileName(number)}.icloud`]) may(), await rm(join(this.of(device), name), { force: true });
  }

  /** Everything of one device. What Solum did not write there stays, and its folder with it. */
  async removeDevice(device: string): Promise<void> {
    await this.remove(device, (await this.list(device)).numbers);
    const left = await namesIn(this.of(device));
    for (const name of left) if (UNFINISHED.test(name)) await rm(join(this.of(device), name), { force: true });
    if (left.every(isOfSystem)) await rm(this.of(device), { recursive: true, force: true });
  }
}

const unlessThere = (error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; };

const macOf = ({ identity, folder }: SyncKey, body: Uint8Array) =>
  createHmac("sha256", Buffer.from(hkdfSync("sha256", identity, folder, "solum/sync/v1/file", 32))).update(body).digest();

/** Under its name only when it is whole and on the disk, and never in the place of another one. */
async function put(folder: string, name: string, bytes: Buffer, may: () => void = () => {}): Promise<void> {
  const half = join(folder, `.solum-${randomUUID()}.tmp`), whole = join(folder, name);
  try {
    const file = await open(half, "wx", 0o600);
    try {
      await file.writeFile(bytes);
      // Some network drives cannot. A file that did not arrive is then noticed the next time.
      await file.sync().catch(() => {});
    } finally {
      await file.close();
    }
    if (await infoOf(whole)) throw new Error(`${name} is there already.`);
    may();
    await replaceFile(half, whole);
  } finally {
    await rm(half, { force: true });
  }
}
