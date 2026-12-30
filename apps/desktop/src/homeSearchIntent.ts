import type { LocalSearchSnapshot, MemorySystemKind, RecordSearchFilters } from './api'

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


/** Only opaque IDs and counts live in the composer; source bodies remain local until an authorized tool requests them. */
export interface ComposerSearchAttachment {
  sessionId:string
  workspaceKey:string
  query:string
  requestId:number
  recordCount:number
  memoryCount:number
}
export function makeComposerSearchAttachment(intent:HomeSearchIntent,snapshot:LocalSearchSnapshot,workspaceKey:string):ComposerSearchAttachment|undefined {
  const query=snapshot.query.trim()
  const requested=(intent.draftQuery??intent.query).trim()
  if(!intent.continueInChat||!intent.sessionId||intent.sessionId!==snapshot.sessionId||
    intent.workspaceKey!==workspaceKey||snapshot.workspaceKey!==workspaceKey||!query||requested&&requested!==query||
    intent.resultQuery!==undefined&&intent.resultQuery.trim()!==query)return
  return {sessionId:snapshot.sessionId,workspaceKey,query,requestId:intent.requestId,recordCount:snapshot.records.length,memoryCount:snapshot.memory.hits.length}
}
/** Called on every edit: changing away and back must not silently resurrect an old attachment. */
export function keepComposerSearchAttachment(attachment:ComposerSearchAttachment|undefined,nextDraft:string,workspaceKey:string):ComposerSearchAttachment|undefined {
  return attachment&&attachment.workspaceKey===workspaceKey&&attachment.query===nextDraft.trim()?attachment:undefined
}
