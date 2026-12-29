import type { OneDb } from "../db/oneDb.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS task_api_starts (
  run_id TEXT PRIMARY KEY, workspace TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('running','finished','uncertain')),
  reserved_cost INTEGER NOT NULL, started_at TEXT NOT NULL, finished_at TEXT
);
CREATE TABLE IF NOT EXISTS task_api_tokens (
  run_id TEXT NOT NULL, model TEXT NOT NULL, reserved_tokens INTEGER NOT NULL, PRIMARY KEY(run_id,model)
);
CREATE TABLE IF NOT EXISTS task_api_policy (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL);
INSERT OR IGNORE INTO task_api_policy VALUES(1,0);
`;
const SETTINGS = "(key LIKE 'models.%' OR key LIKE 'privacy.%' OR key LIKE 'usage.%')";
/** Inert schema and policy revision trigger only; never admits or runs a Task. */
export function installTaskLifecycleSchema(db:OneDb):void {
    db.sqlite.exec(SCHEMA);
    // Existing starts have no known finish time; do not manufacture one during migration.
    db.transaction(()=>{if(!db.sqlite.prepare("PRAGMA table_info(task_api_starts)").all().some(column=>column.name==="finished_at"))db.sqlite.exec("ALTER TABLE task_api_starts ADD COLUMN finished_at TEXT");});
    for(const action of ["INSERT","UPDATE","DELETE"]) {
      const condition=action==="INSERT"?SETTINGS.replaceAll("key","NEW.key"):action==="DELETE"?SETTINGS.replaceAll("key","OLD.key"):
        "OLD.value<>NEW.value AND "+SETTINGS.replaceAll("key","NEW.key");
      db.sqlite.exec(`CREATE TRIGGER IF NOT EXISTS task_api_policy_${action.toLowerCase()} AFTER ${action} ON settings WHEN ${condition}
        BEGIN UPDATE task_api_policy SET revision=revision+1 WHERE singleton=1; END;`);
    }
}
