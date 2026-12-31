import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Keep, type Sql } from "../src/phone/keep";
import { Phone, type Files, type Secrets } from "../src/phone/phone";
import type { HomeLine } from "../src/phone/home";
import type { Fetch } from "../src/phone/requests";

export function sqlOf(file: string): Sql & { close(): void } {
  const db = new DatabaseSync(file);
  return { exec: (sql) => db.exec(sql), run: (sql, ...values) => { db.prepare(sql).run(...values); }, all: (sql, ...values) => db.prepare(sql).all(...values), close: () => db.close() };
}

/** One phone. What is in `kept` and in the file outlives the app, and `restart` closes the app at any moment. */
export class Handset {
  /** What lies in the storage of the app. */
  readonly stored = new Map<string, Uint8Array<ArrayBuffer>>();
  readonly files: Files = {
    read: async (place, at, length) => this.stored.get(place)!.slice(at, at + length), sha256: async (place) => createHash("sha256").update(this.stored.get(place)!).digest("hex"), delete: (place) => { this.stored.delete(place); },
  };
  readonly kept = new Map<string, string>();
  secrets: Secrets = { get: async (name) => this.kept.get(name) ?? null, set: async (name, value) => { this.kept.set(name, value); }, delete: async (name) => { this.kept.delete(name); } };
  phone!: Phone;
  now = () => Date.now();
  rest?: (ms: number) => Promise<void>;
  home?: HomeLine;
  private sql?: ReturnType<typeof sqlOf>;
  constructor(readonly file: string, readonly fetch: Fetch) {}
  private starts = 0;
  async start() {
    this.sql?.close();
    // An app that was closed hears nothing any more.
    const mine = ++this.starts, only = <T>(one: Promise<T>) => new Promise<T>((resolve, reject) => { one.then((value) => { if (mine === this.starts) resolve(value); }, (error) => { if (mine === this.starts) reject(error); }); });
    this.sql = sqlOf(this.file);
    this.phone = new Phone({ keep: new Keep(this.sql), secrets: this.secrets, files: this.files, fetch: (url, init) => only(this.fetch(url, init)), now: () => this.now(), key: () => randomUUID(), rest: this.rest, home: this.home });
    await this.phone.begin();
    return this.phone;
  }
  close() { this.starts++; this.sql?.close(); this.sql = undefined; }
}
