import { addColumn, type OneDb } from "../db/oneDb.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS task_api_starts (
  run_id TEXT PRIMARY KEY, workspace TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('running','finished','uncertain')),
  -- What older versions set aside for the run, as in task_api_tokens. Nothing reads it any more.
  reserved_cost INTEGER NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
  -- What became of the answer in the chat: 'due' and 'sending' while it is open, then 'model', 'plain' or 'none', which is a run that had no
  -- chat to tell. Older versions left that one NULL.
  -- Only older versions wrote a digest, tokens and a cost.
  answer_state TEXT, answer_digest TEXT, answer_owner TEXT, answer_why TEXT, answer_tokens INTEGER, answer_cost_micros INTEGER
);
CREATE TABLE IF NOT EXISTS task_api_tokens (
  run_id TEXT NOT NULL, model TEXT NOT NULL, reserved_tokens INTEGER NOT NULL, PRIMARY KEY(run_id,model)
);
-- Older versions counted the changes of the settings here, and a Task that waited for a yes was worth nothing after one. Nothing reads it any more.
CREATE TABLE IF NOT EXISTS task_api_policy (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL);
DROP TRIGGER IF EXISTS task_api_policy_insert;
DROP TRIGGER IF EXISTS task_api_policy_update;
DROP TRIGGER IF EXISTS task_api_policy_delete;
`;
/** Whether Solum ended in the middle of this run. Older versions wrote 'uncertain' for it, and for a run that the user had cancelled: ask for that first. */
export const wasCutOff = ({ state, cut_off }: Record<string, unknown>): boolean => state === "uncertain" || cut_off === 1;
/** Only the tables of the runs. It never starts one. */
export function installTaskLifecycleSchema(db:OneDb):void {
    db.sqlite.exec(SCHEMA);
    // Existing starts have no known finish time; do not manufacture one during migration.
    db.transaction(()=>{
      const columns=new Set(db.sqlite.prepare("PRAGMA table_info(task_api_starts)").all().map(column=>column.name));
      for(const name of ["finished_at","answer_state","answer_digest","answer_owner","answer_why","answer_tokens INTEGER","answer_cost_micros INTEGER"])
        if(!columns.has(name.split(" ")[0]))db.sqlite.exec(`ALTER TABLE task_api_starts ADD COLUMN ${name.includes(" ")?name:name+" TEXT"}`);
    });
    db.transaction(()=>{
      // Whether the run ended because Solum did, in the middle of it. What had not come back can be run again.
      addColumn(db,"task_api_starts","cut_off","INTEGER NOT NULL DEFAULT 0");
      // How often the user has had it run again.
      addColumn(db,"task_api_starts","again","INTEGER NOT NULL DEFAULT 0");
      // Where its result is in the notes of the Task, see `ownNotes`.
      addColumn(db,"task_api_starts","answer_kept","TEXT");
    });
}
