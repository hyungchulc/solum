import type { MemorySystemKind, RecordSearchFilters } from './api'

/** Local lookup handoff. Source identifiers are references, never excerpt text or a model payload. */
export interface HomeSearchInput {
  query:string
  filters?:RecordSearchFilters
  recordIds?:string[]
  memorySources?:{system:MemorySystemKind;instance:string;path:string;line?:number}[]
}
export interface HomeSearchIntent extends HomeSearchInput {
  workspaceKey:string
  requestId:number
}
