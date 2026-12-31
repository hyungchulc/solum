import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { Keep, type Sql } from "../src/phone/keep";
import { Phone, type Secrets } from "../src/phone/phone";
import type { Fetch } from "../src/phone/requests";

export function sqlOf(file: string): Sql & { close(): void } {
  const db = new DatabaseSync(file);
  return { exec: (sql) => db.exec(sql), run: (sql, ...values) => { db.prepare(sql).run(...values); }, all: (sql, ...values) => db.prepare(sql).all(...values), close: () => db.close() };
}

/** One phone. What is in `kept` and in the file outlives the app, and `restart` closes the app at any moment. */
export class Handset {
  readonly kept = new Map<string, string>();
  secrets: Secrets = { get: async (name) => this.kept.get(name) ?? null, set: async (name, value) => { this.kept.set(name, value); }, delete: async (name) => { this.kept.delete(name); } };
  phone!: Phone;
  now = () => Date.now();
  private sql?: ReturnType<typeof sqlOf>;
  constructor(readonly file: string, readonly fetch: Fetch) {}
  async start() {
    this.sql?.close();
    this.sql = sqlOf(this.file);
    this.phone = new Phone({ keep: new Keep(this.sql), secrets: this.secrets, fetch: this.fetch, now: () => this.now(), key: () => randomUUID() });
    await this.phone.begin();
    return this.phone;
  }
  close() { this.sql?.close(); this.sql = undefined; }
}
