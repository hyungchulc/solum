import type { RecordSearchFilters, RecordSearchHit } from "./recordSearch.js";
import type { MemorySearchHit, MemorySystemKind } from "../types.js";

/** Local-only opaque snapshot shared by desktop and daemon; no dependency on daemon runtime. */
export interface LocalSearchSnapshot {
  sessionId:string;
  workspaceKey:string;
  query:string;
  filters:RecordSearchFilters;
  records:RecordSearchHit[];
  memory:{system?:MemorySystemKind;instance?:string;hits:MemorySearchHit[];skipped:boolean;problem?:boolean};
  recordProblem?:boolean;
  /** Records that were not indexed yet, such as after a large import, so they are missing here. */
  indexing?:number;
  createdAt:string;
}
