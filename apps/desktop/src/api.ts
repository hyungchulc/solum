import type {
  AgentServiceInfo, AttachmentMeta, ChannelAdapterInfo, ExclusionRules, ExecutionGateDecision,
  LiveDashboardSpec, MemoryAdapterStatus, MemoryProposal, MemorySearchHit, MemorySystemKind,
  ModelProviderInfo, OneDbRecord, ExecutionGateRequest, RepriseMigrationReport,
  SolumSettings, SettingsPatch, SettingsSection, SchedulerJob, SchedulerRunRecord
} from '../../../packages/core/src/types'
import type { CreateRecordInput, UpdateRecordInput, EvaluatedDashboard, SecurityAuditEntry } from '../../../packages/core/src/db/oneDb'
import type { RecordSearchFilters, RecordSearchHit, SavedSearch } from '../../../packages/core/src/db/recordSearch'
import type { PurgeResult, RecordChange, RecordField, TrashItem, TrashList } from '../../../packages/core/src/db/recordTrash'
import type { RecordAnswer } from '../../../packages/core/src/models/recordAnswers'
import type { CleanupPlan, CleanupResult, StorageAudit } from '../../../packages/core/src/db/storage'
import type { HarnessVersion } from '../../../packages/core/src/models/harness'
import type { Conversation, ConversationTurn } from '../../../packages/core/src/db/conversations'
import type { ChannelChat } from '../../../packages/core/src/adapters/channels'
import type { DatabaseRights } from '../../../packages/core/src/db/oneDb'
import type { Routing } from '../../../packages/core/src/models/routing'
import type { SignInCheck } from '../../../packages/core/src/models/providers'
import type { BudgetStatus, ModelCall, ModelUsageTotal } from '../../../packages/core/src/models/usage'
import type { RepriseCaptureStatus } from '../../../packages/core/src/reprise/repriseCapture'
import type { McpServerCheck } from '../../../packages/core/src/adapters/mcpClient'

export type * from '../../../packages/core/src/types'
export type { Conversation, ConversationTurn }
export type { ChannelChat, CleanupPlan, CleanupResult, HarnessVersion, StorageAudit }
export type { RecordAnswer, RecordChange, RecordField, TrashItem, TrashList, RecordSearchFilters, RecordSearchHit, SavedSearch }
export type { BudgetStatus, EvaluatedDashboard, McpServerCheck, ModelCall, ModelUsageTotal, SignInCheck, UpdateRecordInput }

/** Today and the days before it. The budget has a period of its own. */
export interface UsageReport {
  days: number
  totals: ModelUsageTotal[]
  /** Only days with a request. */
  daily: (ModelUsageTotal & {date:string})[]
  budget: BudgetStatus
  /** Newest first. */
  calls: ModelCall[]
}

export interface Bootstrap {
  settings: SolumSettings
  budget: BudgetStatus
  databaseRights: DatabaseRights
  workspaceDir: string
  models: ModelProviderInfo[]
  records: OneDbRecord[]
  dashboards: LiveDashboardSpec[]
  evaluatedDashboards: EvaluatedDashboard[]
  activeMemorySystem: MemorySystemKind
  memoryStatuses: MemoryAdapterStatus[]
  memoryProposals: MemoryProposal[]
  jobs: SchedulerJob[]
  runs: SchedulerRunRecord[]
  nextRuns: Record<string,string>
  schedulerTimeZone: string
  overlaps: {schedule:string; jobIds:string[]}[]
  channels: ChannelAdapterInfo[]
  agentServices: AgentServiceInfo[]
  grokBotMcpConfig: { mcpServers: { solum: { type: string; url: string } } }
  exclusionRules: ExclusionRules
  repriseStatus: RepriseCaptureStatus
  audit: SecurityAuditEntry[]
}

interface Reply {
  /** Only when Auto picked the model. */
  routing?:Routing
  reply:string
  modelUsed:string
  contextSnippets:string[]
  conversation:Conversation
  generatedDashboard?:LiveDashboardSpec
  evaluatedDashboard?:EvaluatedDashboard | null
}

export const endpoint = 'http://127.0.0.1:47821'
const base = '__TAURI_INTERNALS__' in window && location.port !== '1420' ? endpoint : ''

async function request<T>(path:string, method='GET', body?:unknown, signal?:AbortSignal):Promise<T> {
  const response = await fetch(base+'/api/'+path, {
    method, signal, cache:'no-store',
    ...(body !== undefined && {headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)})
  })
  const text = await response.text()
  let result
  try { result = text ? JSON.parse(text) : null }
  catch { throw new Error('Unexpected response from solumd ('+response.status+').') }
  if (!response.ok) throw new Error(result?.error?.message || result?.error || result?.message || 'Request failed ('+response.status+').')
  return result
}
const post = <T = unknown>(path:string, body:unknown={}) => request<T>(path,'POST',body)
const id = encodeURIComponent

export interface MemoryPageSummary { path:string; title:string; layer:MemorySearchHit['layer']; updatedAt?:string }
export interface MemoryDailyNote { date:string; path:string; title:string }
export interface MemoryPageList {
  system: MemorySystemKind
  readOnly: boolean
  listed: boolean
  revision: string
  pages: MemoryPageSummary[]
  dailyNotes: MemoryDailyNote[]
}
export interface MemoryPageLink {
  kind: 'wiki' | 'markdown'
  raw: string
  target: string
  label: string
  line: number
  path: string | null
  suggestedPath: string
}
export interface MemoryBacklink { path:string; title:string; layer:MemorySearchHit['layer']; line:number; excerpt:string }
export interface MemoryPage {
  path: string
  content: string
  title: string
  layer: MemorySearchHit['layer']
  revision: string
  totalLines: number
  system: MemorySystemKind
  readOnly: boolean
  listed: boolean
  links: MemoryPageLink[]
  backlinks: MemoryBacklink[]
}
export interface MemorySaveResult {
  saved: boolean
  unchanged: boolean
  path: string
  revision?: string
  created?: boolean
  proposal?: MemoryProposal
}

type MemorySelection = {active:MemorySystemKind; status:MemoryAdapterStatus}

export const api = {
  usage: (signal?: AbortSignal) => request<UsageReport>('usage', 'GET', undefined, signal),
  signIn: (model: string) => request<SignInCheck>('models/'+id(model)+'/sign-in'),
  checkMcp: (endpoint: string) => post<{check: McpServerCheck}>('agents/check', {endpoint}),
  updateSettings: (patch: SettingsPatch) => request<{settings: SolumSettings}>('settings', 'PATCH', patch),
  resetSettings: (section?: SettingsSection) => post<{settings: SolumSettings}>('settings/reset', section ? {section} : {}),
  bootstrap: () => request<Bootstrap>('bootstrap','GET',undefined,AbortSignal.timeout(12000)),
  security: (signal:AbortSignal) => request<Pick<Bootstrap,'audit'|'exclusionRules'>>('security','GET',undefined,signal),
  /** Without a model, solumd uses the default of the workspace as it is at that moment. */
  /** Without a conversation, solumd starts one. Otherwise its earlier messages go along. */
  chat: (message:string,modelId:string|undefined,attachmentIds:string[],onDevice=false,conversationId?:string) =>
    post<Reply>('chat',{message,modelId,attachmentIds,onDevice,conversationId}),
  conversations: (q:string,signal?:AbortSignal) => request<{conversations:Conversation[]}>('conversations?q='+id(q),'GET',undefined,signal),
  conversation: (key:string) => request<{conversation:Conversation; turns:ConversationTurn[]}>('conversations/'+id(key)),
  updateConversation: (key:string,patch:{title?:string; pinned?:boolean}) => request<{conversation:Conversation}>('conversations/'+id(key),'PATCH',patch),
  deleteConversation: (key:string) => request<{deleted:boolean}>('conversations/'+id(key),'DELETE'),
  upload: (file:Pick<AttachmentMeta,'kind'|'mimeType'|'name'> & {contentBase64:string}, recordId?:string) =>
    post<{attachment:AttachmentMeta}>('upload',{...file,recordId}),
  create: (input:CreateRecordInput) => post<{record:OneDbRecord}>('records',input),
  update: (key:string,patch:UpdateRecordInput) => request<{record:OneDbRecord}>('records/'+id(key),'PATCH',patch),
  remove: (key:string) => request<{deleted:boolean}>('records/'+id(key),'DELETE'),
  recordHistory: (key:string) => request<{changes:RecordChange[];createdAt:string}>('records/'+id(key)+'/history'),
  revertRecord: (key:string,before:number) => post<{record:OneDbRecord}>('records/'+id(key)+'/revert',{before}),
  /** `before` is the last id of the page before. */
  trash: ({query='',before,limit}:{query?:string;before?:number;limit?:number}={}) =>
    request<TrashList>('trash?'+new URLSearchParams({...(query.trim()&&{q:query.trim()}),...(before!==undefined&&{before:String(before)}),...(limit!==undefined&&{limit:String(limit)})})),
  restore: (item:number) => post<{record:OneDbRecord}>('trash/'+item+'/restore'),
  purge: (item:number) => request<PurgeResult>('trash/'+item,'DELETE'),
  /** `through` comes with the list that the user has seen. */
  emptyTrash: (through:number) => request<PurgeResult>('trash?through='+through,'DELETE'),
  bookmark: (key:string,on:boolean) => request<{record:OneDbRecord}>('records/'+id(key)+'/bookmark',on?'PUT':'DELETE'),
  /** Runs on this computer only. Both keep the search in the history. */
  searchRecords: (query:string,filters:RecordSearchFilters,signal?:AbortSignal) =>
    request<{hits:RecordSearchHit[]}>('search','POST',{...filters,query,save:true},signal),
  /** `announcedDefault` is the default that the user was told about. solumd sends nothing when it has changed since. */
  ask: (question:string,{filters,...to}:{modelId?:string;announcedDefault?:string;onDevice:boolean;filters:RecordSearchFilters},signal?:AbortSignal) =>
    request<RecordAnswer>('search/ask','POST',{...filters,...to,question,save:true},signal),
  searches: () => request<{searches:SavedSearch[]}>('searches'),
  reopenSearch: (key:string) => request<{search:SavedSearch;hits:RecordSearchHit[]}>('searches/'+id(key)),
  forgetSearches: (key?:string) => request<{forgotten:number|boolean}>('searches'+(key?'/'+id(key):''),'DELETE'),
  rules: () => request<{rules:HarnessVersion[]}>('harness'),
  saveStandingRules: (scope:string,text:string) => request<{version:HarnessVersion}>('harness','PUT',{scope,text}),
  ruleVersions: (scope:string) => request<{versions:HarnessVersion[]}>('harness/versions?scope='+id(scope)),
  restoreRules: (version:number) => post<{version:HarnessVersion}>('harness/versions/'+version+'/restore'),
  /** The exact instructions of a model. `draft` holds text that is not saved yet, by scope. */
  previewRules: (model:string,draft:Record<string,string>) => post<{prompt:string}>('harness/preview',{model,draft}),
  storage: () => request<StorageAudit>('storage'),
  planCleanup: (olderThanDays:number) => post<CleanupPlan>('storage/clean',{olderThanDays}),
  /** Removes what the plan showed. solumd removes nothing when that has changed. */
  cleanStorage: ({before,receipt}:CleanupPlan) => post<CleanupResult>('storage/clean',{before,receipt,confirm:true}),
  schedule: (key:string,schedule:string) => post<{job:SchedulerJob}>('scheduler/'+id(key)+'/schedule',{schedule}),
  async search(q:string,signal:AbortSignal) {
    const {hits} = await request<{hits:MemorySearchHit[]}>('memory/search?q='+id(q),'GET',undefined,signal)
    return hits
  },
  channelChats:(channel:ChannelAdapterInfo['id'],login:{url:string;password:string}) => post<{chats:ChannelChat[]}>('channels/'+channel+'/chats',login),
  /** `people` are the ones on the screen. solumd refuses when others are in the chat by now. */
  connectChannel:(channel:ChannelAdapterInfo['id'],login:{url:string;password:string},{id:chat,people}:ChannelChat,names:string[]) =>
    post<{channel:ChannelAdapterInfo}>('channels/'+channel,{...login,chat,people,names}),
  switchChannel:(channel:ChannelAdapterInfo['id'],enabled:boolean) => request<{channel:ChannelAdapterInfo}>('channels/'+channel,'PATCH',{enabled}),
  disconnectChannel:(channel:ChannelAdapterInfo['id']) => request<{disconnected:string}>('channels/'+channel,'DELETE'),
  memoryPages: () => request<MemoryPageList>('memory/pages'),
  memoryPage: (path:string) => request<MemoryPage>('memory/page?path='+id(path)),
  saveMemoryPage: (input:{path:string;content:string;baseRevision?:string;createOnly?:boolean}) => post<MemorySaveResult>('memory/page',input),
  dailyNote: (date:string,create=true) => post<MemorySaveResult & {date:string;previous:string;next:string;dailyNotes:MemoryDailyNote[]}>('memory/daily',{date,create}),
  switchMemory:(kind:MemorySystemKind) => post<MemorySelection>('memory/switch',{kind}),
  connect:(kind:MemorySystemKind,dirPath:string) => post<MemorySelection>('memory/connect',{kind,dirPath}),
  /** Runs the code of the plugin. `reload` names one that was added before, and solumd refuses if it now comes from another folder. */
  addMemoryPlugin:(dirPath:string,reload?:MemorySystemKind) => post<{kind:MemorySystemKind;status:MemoryAdapterStatus}>('memory/plugins',{dirPath,reload}),
  removeMemoryPlugin:(kind:MemorySystemKind) => request<{removed:string}>('memory/plugins/'+id(kind.replace('custom:','')),'DELETE'),
  migrate:(from:MemorySystemKind,to:MemorySystemKind) =>
    post<{migrated:number;from:MemorySystemKind;to:MemorySystemKind}>('memory/migrate',{from,to}),
  commit:(proposalId:string) => post<{revisionId:string;path:string}>('memory/commit',{proposalId}),
  reject:(proposalId:string) => post<{proposal:MemoryProposal}>('memory/reject',{proposalId}),
  toggleJob:(key:string,enabled:boolean) => post<{job:SchedulerJob}>('scheduler/'+id(key)+'/toggle',{enabled}),
  run:(key:string) => post<{run:SchedulerRunRecord;job:SchedulerJob}>('scheduler/'+id(key)+'/run'),
  saveRules:(rules:ExclusionRules) => request<{exclusionRules:ExclusionRules}>('security/exclusions','PUT',rules),
  async testGate(input:Omit<ExecutionGateRequest,'actor'|'summary'>) {
    return (await post<{decision:ExecutionGateDecision}>('security/test-gate',input)).decision
  },
  capture:(enabled:boolean) => post<{status:RepriseCaptureStatus}>('reprise/toggle',{enabled}),
  async importReprise(input:{sourcePath:string}|{sampleJsonl:string}) {
    return (await post<{report:RepriseMigrationReport}>('reprise/migrate',input)).report
  },
}
