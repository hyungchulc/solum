// A memory plugin for Solum that keeps every page in one SQLite file. Copy this folder to start your own.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** @type {import("@solum/core").CreateMemoryStore} */
export default function createStore({ dataDir }) {
  // There is no dispose hook on a memory store. Windows needs every handle closed to restore the workspace.
  function withDb(work) {
    const db = new DatabaseSync(join(dataDir, "pages.db"));
    try {
      db.exec("PRAGMA busy_timeout = 5000;");
      return work(db);
    } finally {
      db.close();
    }
  }
  withDb(db => db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS pages (path TEXT PRIMARY KEY, content TEXT NOT NULL, updated_at TEXT NOT NULL);
  `));

  return {
    list: async () => withDb(db => db.prepare("SELECT path FROM pages").all().map((page) => page.path)),
    read: async (path) => withDb(db => db.prepare("SELECT content FROM pages WHERE path = ?").get(path)?.content ?? null),
    async write(path, content) {
      withDb(db => db.prepare("INSERT OR REPLACE INTO pages VALUES (?, ?, ?)").run(path, content, new Date().toISOString()));
    },
    async remove(path) {
      withDb(db => db.prepare("DELETE FROM pages WHERE path = ?").run(path));
    },
    updatedAt: async (path) => withDb(db => db.prepare("SELECT updated_at FROM pages WHERE path = ?").get(path).updated_at),
  };
}
