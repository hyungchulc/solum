import type { DatabaseSync } from "node:sqlite";
import type { OneDb } from "./oneDb.js";
import { addColumn } from "./addColumn.js";

/** What holds turns of Home that are on their way: the newest one, and those that go on beside it. */
export const HOME_TURN_TABLES=["home_conversation","home_aside"] as const;
/** The columns that both have. */
export const HOME_TURN_COLUMNS="active_id,active_message,active_private,active_files,active_model,active_effort,active_phase,active_started,active_call,active_owner,active_workspace,active_partial,active_end,active_restored,active_additions,active_private_mode,active_answer";

const SCHEMA=`
CREATE TABLE IF NOT EXISTS home_conversation (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 initialized INTEGER NOT NULL DEFAULT 0,
 legacy_history INTEGER NOT NULL DEFAULT 0,
 conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
 draft TEXT NOT NULL DEFAULT '',
 draft_private INTEGER NOT NULL DEFAULT 0,
 draft_files TEXT NOT NULL DEFAULT '[]',
 draft_model TEXT, draft_effort TEXT,
 revision INTEGER NOT NULL DEFAULT 0,
 active_id TEXT, active_message TEXT, active_private INTEGER, active_files TEXT, active_model TEXT, active_effort TEXT,
 active_phase TEXT, active_started TEXT, active_call TEXT,
 -- Only an earlier Solum reads active_turn_count.
 active_owner INTEGER, active_workspace TEXT, active_clear_revision INTEGER, active_turn_count INTEGER,
 -- The turn in the conversation that it has become. Written with that turn, so that a crash right after it cannot make it look unanswered.
 active_answer INTEGER,
 -- What there was of its answer, written every few seconds, and what ended it: 'stopped' by the user or 'interrupted'. Restored: its words are in the draft again.
 active_partial TEXT, active_end TEXT, active_restored INTEGER,
 -- What the user added to it while it was running: [{id,message}].
 active_additions TEXT,
 -- Private mode, which only adds to the settings: for the conversation, the draft and the message that is being answered.
 private_mode INTEGER NOT NULL DEFAULT 0, draft_private_mode INTEGER NOT NULL DEFAULT 0, active_private_mode INTEGER
);
-- Turns that went on when something else was asked. The columns are those of the newest one above.
CREATE TABLE IF NOT EXISTS home_aside (
 active_id TEXT PRIMARY KEY, active_message TEXT NOT NULL, active_private INTEGER, active_files TEXT, active_model TEXT, active_effort TEXT,
 active_phase TEXT NOT NULL, active_started TEXT NOT NULL, active_call TEXT, active_owner INTEGER, active_workspace TEXT,
 active_partial TEXT, active_end TEXT, active_restored INTEGER, active_additions TEXT, active_private_mode INTEGER, active_answer INTEGER
);
INSERT OR IGNORE INTO home_conversation(singleton) VALUES(1);
`;
/** Idempotent schema only: no conversation adoption, model dispatch or user data reset. */
export function installHomeConversationSchema(db:OneDb):void {
 db.transaction(()=>{
  db.sqlite.exec(SCHEMA);
  const columns=db.sqlite.prepare("PRAGMA table_info(home_conversation)").all();
  if(!columns.some(x=>x.name==="legacy_history"))db.sqlite.exec("ALTER TABLE home_conversation ADD COLUMN legacy_history INTEGER NOT NULL DEFAULT 0");
  for(const column of ["private_mode INTEGER NOT NULL DEFAULT 0","draft_private_mode INTEGER NOT NULL DEFAULT 0","active_private_mode INTEGER"])
   if(!columns.some(x=>x.name===column.split(" ")[0]))db.sqlite.exec("ALTER TABLE home_conversation ADD COLUMN "+column);
  if(!columns.some(x=>x.name==="active_restored"))db.sqlite.exec("ALTER TABLE home_conversation ADD COLUMN active_restored INTEGER");
  for(const column of ["draft_model","draft_effort","active_effort","active_partial","active_end","active_additions"])
   if(!columns.some(x=>x.name===column))db.sqlite.exec("ALTER TABLE home_conversation ADD COLUMN "+column+" TEXT");
  addColumn(db,"home_conversation","active_answer","INTEGER");
 });
}
/** After a restore nobody answers what was on its way in the backup. Its question stays, with what there was of an answer, and without the
 * model of then. A backup of an earlier Solum has not all of the columns. */
export function endRestoredTurns(sqlite:DatabaseSync):void {
 for(const table of HOME_TURN_TABLES){
  const there=new Set(sqlite.prepare("SELECT name FROM pragma_table_info(?)").all(table).map(({name})=>String(name)));
  if(!there.size)continue;
  const set=(values:Record<string,string>)=>Object.entries(values).filter(([column])=>there.has(column)).map(([column,value])=>`${column} = ${value}`).join(", ");
  // It was written down together with its answer, so that stands in the conversation already.
  const answered=[...there.has("active_answer")?["active_answer IS NOT NULL"]:[],...there.has("active_turn_count")?["active_turn_count < (SELECT count(*) FROM conversation_turns WHERE conversation_id = home_conversation.conversation_id)"]:[]].join(" OR ");
  if(table==="home_aside")sqlite.exec(`DELETE FROM home_aside WHERE ${answered}`);
  else sqlite.exec(`UPDATE home_conversation SET ${set(Object.fromEntries([...HOME_TURN_COLUMNS.split(","),"active_turn_count"].map(column=>[column,"NULL"])))} WHERE ${answered}`);
  sqlite.exec(`UPDATE ${table} SET ${set({
   active_end:"CASE WHEN active_phase = 'cancelling' THEN 'stopped' ELSE coalesce(active_end, 'interrupted') END",active_phase:"'interrupted'",
   active_model:"NULL",active_effort:"NULL",active_call:"NULL",active_owner:"NULL",active_workspace:"NULL",active_clear_revision:"NULL",
  })} WHERE active_id IS NOT NULL`);
 }
}
