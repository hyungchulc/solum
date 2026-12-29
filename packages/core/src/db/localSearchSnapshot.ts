import type { RecordSearchFilters, RecordSearchHit } from "./recordSearch.js";
import type { MemorySearchHit, MemorySystemKind } from "../types.js";

/** Ephemeral local lookup wire response shared by daemon, desktop, and native overlay. */
export interface LocalSearchSnapshot {
  sessionId:string;
  workspaceKey:string;
  query:string;
  filters:RecordSearchFilters;
  records:RecordSearchHit[];
  memory:{system?:MemorySystemKind;instance?:string;hits:MemorySearchHit[];skipped:boolean;problem?:boolean};
  recordProblem?:boolean;
  createdAt:string;
}
