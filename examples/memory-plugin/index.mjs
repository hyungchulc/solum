// A memory plugin for Solum that keeps every page in one SQLite file. Copy this folder to start your own.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** @type {import("@solum/core").CreateMemoryStore} */
export default function createStore({ dataDir }) {
  const db = new DatabaseSync(join(dataDir, "pages.db"));
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS pages (path TEXT PRIMARY KEY, content TEXT NOT NULL, updated_at TEXT NOT NULL);
  `);

  return {
    list: async () => db.prepare("SELECT path FROM pages").all().map((page) => page.path),
    read: async (path) => db.prepare("SELECT content FROM pages WHERE path = ?").get(path)?.content ?? null,
    async write(path, content) {
      db.prepare("INSERT OR REPLACE INTO pages VALUES (?, ?, ?)").run(path, content, new Date().toISOString());
    },
    async remove(path) {
      db.prepare("DELETE FROM pages WHERE path = ?").run(path);
    },
    updatedAt: async (path) => db.prepare("SELECT updated_at FROM pages WHERE path = ?").get(path).updated_at,
    // There is no search() here, so Solum ranks the pages itself.
  };
}
