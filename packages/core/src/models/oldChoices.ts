import type { OneDb } from "../db/oneDb.js";

/** Where a chat, a draft and a message that waits keep whom the user has chosen. */
const CHOSEN: Readonly<Record<string, readonly string[]>> = {
  conversations: ["model"], chat_queue: ["model", "chosen"], home_conversation: ["draft_model"], home_next: ["model", "chosen"],
};

/** "auto" and "auto_quota" could be chosen in the chat once. What was written with them goes on with Quota, and nobody is asked about it. */
export function moveOldChoices(db: OneDb): void {
  const columns = db.sqlite.prepare("SELECT name FROM pragma_table_info(?)");
  db.transaction(() => {
    for (const [table, chosen] of Object.entries(CHOSEN)) {
      const there = columns.all(table).map(({ name }) => name);
      for (const column of chosen.filter((name) => there.includes(name))) db.sqlite.exec(`UPDATE ${table} SET ${column} = 'quota' WHERE ${column} IN ('auto', 'auto_quota')`);
    }
  });
}
