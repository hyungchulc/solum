import type { OneDb } from "./oneDb.js";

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
 active_owner INTEGER, active_workspace TEXT, active_clear_revision INTEGER, active_turn_count INTEGER,
 -- What there was of its answer, written every few seconds, and what ended it: 'stopped' by the user or 'interrupted'. Restored: its words are in the draft again.
 active_partial TEXT, active_end TEXT, active_restored INTEGER,
 -- What the user added to it while it was running: [{id,message}].
 active_additions TEXT,
 -- Private mode, which only adds to the settings: for the conversation, the draft and the message that is being answered.
 private_mode INTEGER NOT NULL DEFAULT 0, draft_private_mode INTEGER NOT NULL DEFAULT 0, active_private_mode INTEGER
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
 });
}
