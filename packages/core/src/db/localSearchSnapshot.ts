import type { RecordSearchFilters, RecordSearchHit } from "./recordSearch.js";
import type { MemorySearchHit, MemorySystemKind } from "../types.js";
import type { MeaningProblem } from "../memory/meaningOptions.js";

/** Local-only opaque snapshot shared by desktop and daemon; no dependency on daemon runtime. */
export interface LocalSearchSnapshot {
  sessionId:string;
  workspaceKey:string;
  query:string;
  filters:RecordSearchFilters;
  /** One DB records. Captures of the screen are not among them. */
  records:RecordSearchHit[];
  /** Moments of the Timeline found by the same words, a group of their own so that they push no record out (#957). */
  moments?:RecordSearchHit[];
  memory:{system?:MemorySystemKind;instance?:string;hits:MemorySearchHit[];skipped:boolean;problem?:boolean};
  recordProblem?:boolean;
  /** Why the search by meaning answered by words only, when the user turned it on. */
  meaningProblem?:MeaningProblem;
  /** Records that were not indexed yet, such as after a large import, so they are missing here. */
  indexing?:number;
  createdAt:string;
}
