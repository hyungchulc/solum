import { createHash } from "node:crypto";
import type { OneDb } from "../db/oneDb.js";
import type { MemorySystemKind } from "../types.js";
import type { SearchablePage } from "./ranking.js";
import type { Similarity } from "./retrieval.js";

/** Turns texts into vectors, one for each. It must run on this computer, because it gets every page of the memory. */
export type Embed = (model: string, texts: string[]) => Promise<number[][]>;

export interface VectorStatus {
  model: string;
  /** How many of the pages can be compared by meaning so far. */
  ready: number;
  total: number;
  /** Why pages were not compared by meaning in the last search. */
  problem?: string;
}

/** Short enough to show as the excerpt of a hit. */
const PASSAGE = 600;
const TOGETHER = 16;
/** A search does not wait longer for pages that are new. The rest continues, and later searches have them. */
const PATIENCE_MS = 2000;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS memory_vectors (
  system TEXT NOT NULL,
  model TEXT NOT NULL,
  page_hash TEXT NOT NULL,
  part INTEGER NOT NULL,
  line INTEGER NOT NULL,
  -- Where the text of the passage starts and ends in the page.
  start INTEGER NOT NULL,
  end INTEGER NOT NULL,
  vector BLOB NOT NULL,
  PRIMARY KEY (system, model, page_hash, part)
);
`;

/** Compares pages with a query by meaning. Vectors are kept until their page changes or goes away. */
export class VectorIndex {
  private filling?: Promise<void>;
  private last?: VectorStatus;

  /** `inUse` says whether the user still wants this model. It is asked before each call and before anything is stored, because making vectors takes a while. */
  constructor(private readonly db: OneDb, private readonly embed: Embed, private readonly inUse: (model: string) => boolean = () => true,
    /** Without it, only what is there already is compared. */ private readonly mayStore: () => boolean = () => true) {
    db.sqlite.exec(SCHEMA);
  }

  /** From the last search that compared by meaning. */
  status(): VectorStatus | undefined { return this.last; }

  clear() {
    this.db.sqlite.exec("DELETE FROM memory_vectors");
    this.last = undefined;
  }

  /** `pages` have to be all pages of the system, because vectors of any other page are deleted. */
  async similar(system: MemorySystemKind, model: string, query: string, pages: readonly SearchablePage[]): Promise<Map<string, Similarity> | null> {
    const hashes = new Map(pages.map((page) => [page.path, pageHash(page)]));
    const status: VectorStatus = { model, ready: 0, total: pages.length };
    this.last = status;
    try {
      if (this.mayStore()) this.prune(system, model, new Set(hashes.values()));
      const [wanted] = await this.embed(model, [asQuery(model, query)]);
      if (!wanted) return null;
      const target = unit(wanted);
      if (this.mayStore()) await this.fill(system, model, pages, hashes, target.length);

      const byHash = new Map<string, Similarity>();
      for (const row of this.db.sqlite
        .prepare("SELECT page_hash, line, start, end, vector FROM memory_vectors WHERE system = ? AND model = ? AND length(vector) = ?")
        .iterate(system, model, target.length * 4)) {
        const similarity = dot(target, floats(row.vector as Uint8Array));
        const known = byHash.get(row.page_hash as string);
        if (!known || similarity > known.similarity) byHash.set(row.page_hash as string, { similarity, line: row.line as number, start: row.start as number, end: row.end as number });
      }
      const found = new Map([...hashes].flatMap(([path, hash]) => (byHash.has(hash) ? [[path, byHash.get(hash)!] as const] : [])));
      status.ready = found.size;
      return found.size ? found : null;
    } catch (error) {
      status.problem = error instanceof Error ? error.message : String(error);
      return null;
    }
  }

  private prune(system: string, model: string, current: Set<string>) {
    const { sqlite } = this.db;
    const gone = sqlite.prepare("SELECT DISTINCT model, page_hash AS hash FROM memory_vectors WHERE system = ?").all(system)
      .filter((row) => row.model !== model || !current.has(row.hash as string));
    if (!gone.length) return;
    const remove = sqlite.prepare("DELETE FROM memory_vectors WHERE system = ? AND model = ? AND page_hash = ?");
    this.db.transaction(() => { for (const row of gone) remove.run(system, row.model!, row.hash!); });
  }

  private async fill(system: string, model: string, pages: readonly SearchablePage[], hashes: Map<string, string>, size: number) {
    await this.db.scrubbing;
    const { sqlite } = this.db;
    // The same name can stand for another model after an update. Vectors of different sizes cannot be compared.
    sqlite.prepare("DELETE FROM memory_vectors WHERE system = ? AND model = ? AND length(vector) <> ?").run(system, model, size * 4);
    const stored = new Set(sqlite.prepare("SELECT DISTINCT page_hash AS hash FROM memory_vectors WHERE system = ? AND model = ?")
      .all(system, model).map(({ hash }) => hash as string));
    const missing = new Map(pages.map((page) => [hashes.get(page.path)!, page] as const).filter(([hash]) => !stored.has(hash)));
    if (missing.size) {
      this.filling ??= this.add(system, model, missing).finally(() => { this.filling = undefined; });
    }
    if (!this.filling) return;
    let timer: NodeJS.Timeout | undefined;
    // What fails after the wait is over shows up again in the next search.
    this.filling.catch(() => {});
    try {
      await Promise.race([this.filling, new Promise((done) => { timer = setTimeout(done, PATIENCE_MS); })]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async add(system: string, model: string, pages: Map<string, SearchablePage>) {
    const insert = this.db.sqlite.prepare("INSERT OR REPLACE INTO memory_vectors VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    let batch: { hash: string; passages: Passage[] }[] = [];
    const send = async () => {
      const passages = batch.flatMap((page) => page.passages);
      const vectors: number[][] = [];
      for (let i = 0; i < passages.length; i += TOGETHER) {
        if (!this.inUse(model) || !this.mayStore()) return false;
        vectors.push(...await this.embed(model, passages.slice(i, i + TOGETHER).map(({ text }) => text)));
      }
      if (vectors.length !== passages.length) throw new Error(`${model} returned ${vectors.length} vectors for ${passages.length} texts.`);
      await this.db.scrubbing;
      // Whole pages at once, so a page is never compared by half of its text.
      const stored = this.db.transaction(() => {
        if (!this.inUse(model) || !this.mayStore()) return false;
        let next = 0;
        for (const { hash, passages } of batch) {
          for (const [part, { line, start, end }] of passages.entries()) {
            insert.run(system, model, hash, part, line, start, end, new Uint8Array(unit(vectors[next++]!).buffer));
          }
        }
        return true;
      });
      batch = [];
      return stored;
    };
    for (const [hash, page] of pages) {
      batch.push({ hash, passages: passagesOf(model, page) });
      if (batch.reduce((sum, { passages }) => sum + passages.length, 0) >= TOGETHER && !(await send())) return;
    }
    if (batch.length) await send();
  }
}

/** Deletes the vectors of every text that is not one of these pages, without waiting for the next search. The caller scrubs. */
export function dropOldVectors(db: OneDb, system: MemorySystemKind, pages: readonly SearchablePage[]): number {
  if (!db.sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'memory_vectors'").get()) return 0;
  const current = new Set(pages.map(pageHash)), remove = db.sqlite.prepare("DELETE FROM memory_vectors WHERE system = ? AND page_hash = ?");
  const old = db.sqlite.prepare("SELECT DISTINCT page_hash AS hash FROM memory_vectors WHERE system = ?").all(system).filter(({ hash }) => !current.has(hash as string));
  db.transaction(() => { for (const { hash } of old) remove.run(system, hash!); });
  return old.length;
}

interface Passage { text: string; line: number; start: number; end: number }

/** Cuts a page at line ends, and a long line at a sentence or a space. Each text gets the title, because it may not name its subject itself. */
function passagesOf(model: string, { title, content }: SearchablePage): Passage[] {
  const passages: Passage[] = [];
  let current: Passage | undefined;
  let line = 0;
  let from = 0;
  for (const full of content.split("\n")) {
    for (let at = 0; at < full.length;) {
      const length = cut(full.slice(at, at + PASSAGE), at + PASSAGE >= full.length);
      const text = full.slice(at, at + length);
      const start = from + at;
      at += length;
      if (!text.trim()) continue;
      if (current && current.text.length + text.length > PASSAGE) current = undefined;
      if (!current) passages.push(current = { text: "", line, start, end: start });
      // Cites text rather than a heading, where the passage has any.
      if (/^(#{1,6} .*\n)+$/.test(current.text)) Object.assign(current, { line, start });
      current.text += text + "\n";
      current.end = start + text.length;
    }
    from += full.length + 1;
    line++;
  }
  if (!passages.length) passages.push({ text: "", line: 0, start: 0, end: 0 });
  return passages.map((passage) => ({ ...passage, text: asDocument(model, `${title}\n${passage.text}`) }));
}

/** How much of a text to take: up to the last sentence or word that ends in it, unless it is the rest of the line. */
function cut(text: string, last: boolean): number {
  if (last) return text.length;
  for (const end of [/^[^]*[.!?。！？]\s/u, /^[^]*\s/u]) {
    const length = end.exec(text)?.[0].length ?? 0;
    if (length > PASSAGE / 4) return length;
  }
  // Never between the halves of a rare character.
  return /[\uD800-\uDBFF]$/.test(text) ? text.length - 1 : text.length;
}

// Nomic's model was trained with these words in front and finds much less without them.
const asQuery = (model: string, text: string) => (model.startsWith("nomic-embed-text") ? `search_query: ${text}` : text);
const asDocument = (model: string, text: string) => (model.startsWith("nomic-embed-text") ? `search_document: ${text}` : text);

const pageHash = ({ title, content }: SearchablePage) => createHash("sha256").update(`${title}\n${content}`).digest("hex");

function unit(vector: readonly number[]): Float32Array {
  const length = Math.hypot(...vector) || 1;
  return Float32Array.from(vector, (value) => value / length);
}

/** SQLite may return bytes at an address that does not fit whole numbers of floats, so they are copied. */
const floats = (bytes: Uint8Array) => new Float32Array(bytes.slice().buffer);

function dot(a: Float32Array, b: Float32Array) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * b[i]!;
  return sum;
}
