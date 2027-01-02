import { createHash } from "node:crypto";
import { addColumn, type OneDb } from "../db/oneDb.js";
import { isSafeMode } from "../recovery/recovery.js";
import { installTaskAdmissionTriggers } from "./taskAdmission.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS task_api_starts (
  run_id TEXT PRIMARY KEY, workspace TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('running','finished','uncertain')),
  -- What older versions set aside for the run, as in task_api_tokens. Nothing reads it any more.
  reserved_cost INTEGER NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
  -- What became of the answer in the chat: 'due' and 'sending' while it is open, then 'model', 'plain' or 'none'. NULL when none was due.
  answer_state TEXT, answer_digest TEXT, answer_owner TEXT, answer_why TEXT, answer_tokens INTEGER, answer_cost_micros INTEGER
);
CREATE TABLE IF NOT EXISTS task_api_tokens (
  run_id TEXT NOT NULL, model TEXT NOT NULL, reserved_tokens INTEGER NOT NULL, PRIMARY KEY(run_id,model)
);
CREATE TABLE IF NOT EXISTS task_api_policy (singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision INTEGER NOT NULL);
INSERT OR IGNORE INTO task_api_policy VALUES(1,0);
`;
/**
 * A waiting proposal is good as long as nothing has changed about who gets a Task, what may leave this computer and the limits of the user.
 * These settings are about none of that: what is shown and warned of, what is captured, and how long a log is kept. A setting that is
 * not named here makes a proposal stale, so a new one is safe until somebody has thought about it.
 */
export const TASKS_DO_NOT_CARE = [
  "models.limitWarnings", "models.limitWarningPct", "models.newModelNotices",
  "privacy.excludeApps", "privacy.excludeNotificationApps", "privacy.excludeNotificationKeywords", "privacy.skipSecureFields", "privacy.scrubCaptures",
  "privacy.keepSentText", "privacy.sentRetentionDays", "privacy.telemetryAsked", "privacy.agentAskWait",
  "usage.showCompactIndicator", "usage.showEstimatedBadges", "usage.quotaWarningThresholdPct",
] as const;
const SETTINGS = `((key LIKE 'models.%' OR key LIKE 'privacy.%' OR key LIKE 'usage.%') AND key NOT IN (${TASKS_DO_NOT_CARE.map((key) => `'${key}'`).join(",")}))`;
/** Whether Solum ended in the middle of this run. Older versions wrote 'uncertain' for it, and for a run that the user had cancelled: ask for that first. */
export const wasCutOff = ({ state, cut_off }: Record<string, unknown>): boolean => state === "uncertain" || cut_off === 1;
/** What a proposal was made under. With another one it needs a new yes, so it can only be proposed again. */
export const taskPolicyRevision = (db: OneDb): string =>
  createHash("sha256").update(JSON.stringify([db.sqlite.prepare("SELECT revision FROM task_api_policy WHERE singleton=1").get()!.revision, isSafeMode(db.workspaceDir)])).digest("hex");
/** Inert schema and policy revision trigger only; never admits or runs a Task. */
export function installTaskLifecycleSchema(db:OneDb):void {
    db.sqlite.exec(SCHEMA);
    // Existing starts have no known finish time; do not manufacture one during migration.
    db.transaction(()=>{
      const columns=new Set(db.sqlite.prepare("PRAGMA table_info(task_api_starts)").all().map(column=>column.name));
      for(const name of ["finished_at","answer_state","answer_digest","answer_owner","answer_why","answer_tokens INTEGER","answer_cost_micros INTEGER"])
        if(!columns.has(name.split(" ")[0]))db.sqlite.exec(`ALTER TABLE task_api_starts ADD COLUMN ${name.includes(" ")?name:name+" TEXT"}`);
    });
    db.transaction(()=>{
      const drawn=new Map(db.sqlite.prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND name LIKE 'task_api_policy_%'").all().map(({name,sql})=>[name,sql]));
      for(const action of ["INSERT","UPDATE","DELETE"]) {
        const condition=action==="INSERT"?SETTINGS.replaceAll("key ","NEW.key "):action==="DELETE"?SETTINGS.replaceAll("key ","OLD.key "):
          "OLD.value<>NEW.value AND "+SETTINGS.replaceAll("key ","NEW.key ");
        const name=`task_api_policy_${action.toLowerCase()}`,sql=`CREATE TRIGGER ${name} AFTER ${action} ON settings WHEN ${condition}
        BEGIN UPDATE task_api_policy SET revision=revision+1 WHERE singleton=1; END`;
        // One from before the list above counted every setting of the three sections.
        if(drawn.get(name)!==sql){db.sqlite.exec(`DROP TRIGGER IF EXISTS ${name}`);db.sqlite.exec(sql);}
      }
      // Whether the run ended because Solum did, in the middle of it. What had not come back can be run again.
      addColumn(db,"task_api_starts","cut_off","INTEGER NOT NULL DEFAULT 0");
      // How often the user has had it run again.
      addColumn(db,"task_api_starts","again","INTEGER NOT NULL DEFAULT 0");
    });
    // Now that a run has a start row, a change of its Task record can tell a run that is over from one that is not.
    installTaskAdmissionTriggers(db);
}
