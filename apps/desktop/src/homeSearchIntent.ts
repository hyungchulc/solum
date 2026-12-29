import type { MemorySystemKind, RecordSearchFilters } from './api'

export type HomeSearchSelection = {kind:'record';id:string}|{kind:'memory';instance:string;path:string;line?:number}

/** Local lookup handoff. Source identifiers are references, never excerpt text or a model payload. */
export interface HomeSearchInput {
  query:string
  /** Draft text preserved independently from the verified result query. */
  draftQuery?:string
  /** Opaque daemon-owned exact snapshot, never excerpts over native IPC. */
  sessionId?:string
  selected?:HomeSearchSelection
  scrollTop?:number
  resultQuery?:string
  appliedFilters?:RecordSearchFilters
  filters?:RecordSearchFilters
  recordIds?:string[]
  memorySources?:{system:MemorySystemKind;instance:string;path:string;line?:number}[]
}
export interface HomeSearchIntent extends HomeSearchInput {
  workspaceKey:string
  requestId:number
  /** Only the explicit Continue in Home chat button activates the composer. */
  continueInChat?:boolean
}
