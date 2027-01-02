import type { OneDb } from "../db/oneDb.js";
import { inPrivatePlace } from "../privacy/privatePlace.js";
import { rulesForTask } from "../profiles/projectRules.js";
import type { TaskAdmission } from "./taskAdmission.js";

/** By the message that it came of, or by a project that it is part of now. */
export const isPrivateTask = (db: OneDb, run: Pick<TaskAdmission, "privateMode" | "recordId">): boolean => !!run.privateMode || rulesForTask(db, run.recordId).privateMode;

/** All that is asked for a Task. Whether it is private is asked again for each request. */
export const forTask = <T>(db: OneDb, run: Pick<TaskAdmission, "privateMode" | "recordId">, work: () => T): T => inPrivatePlace(() => isPrivateTask(db, run), work);
