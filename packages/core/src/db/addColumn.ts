import type { OneDb } from "./oneDb.js";

/** For a table that earlier versions of Solum made without it. In a file of its own, because the window has names from files that need it, and it can load nothing of Node. */
export function addColumn({ sqlite }: OneDb, table: string, column: string, type: string) {
  const has = () => sqlite.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name = ?").get(table, column);
  if (has()) return;
  try {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  } catch (error) {
    // Another process on the workspace can have added it in between.
    if (!has()) throw error;
  }
}
