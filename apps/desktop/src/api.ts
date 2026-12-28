import type {
  SystemHarnessState, SystemHarnessOverlay, ComposedHarnessPrompt,
  CompactUsageSummary, UsageDashboardSnapshot, RoutingDecisionRecord, RetrievalConfig,
  AgentServiceInfo, AttachmentMeta, ChannelAdapterInfo, ExclusionRules, ExecutionGateDecision,
  MemoryBackendSummary, CustomMemoryBackendManifest, LiveDashboardSpec, MemoryAdapterStatus, MemoryProposal, MemorySearchHit, MemorySystemKind,
  ModelProviderInfo, OneDbRecord, ExecutionGateRequest, RepriseMigrationReport,
  SolumSettings, SettingsPatch, SettingsSection, SchedulerJob, SchedulerRunRecord
} from '../../../packages/core/src/types'
import type { CreateRecordInput, UpdateRecordInput, EvaluatedDashboard, SecurityAuditEntry } from '../../../packages/core/src/db/oneDb'
import type { RepriseCaptureStatus } from '../../../packages/core/src/reprise/repriseCapture'

export type * from '../../../packages/core/src/types'
export type { EvaluatedDashboard, UpdateRecordInput }

export interface Bootstrap {
  harness?: SystemHarnessState
  settings: SolumSettings
  /** Optional for compatibility with an older running daemon during app updates. */
  usageSummary?: CompactUsageSummary
  workspaceDir: string
  models: ModelProviderInfo[]
  records: OneDbRecord[]
  dashboards: LiveDashboardSpec[]
  evaluatedDashboards: EvaluatedDashboard[]
  activeMemorySystem: MemorySystemKind
  memoryBackends: MemoryBackendSummary[]
  memoryStatuses: MemoryAdapterStatus[]
  memoryProposals: MemoryProposal[]
  jobs: SchedulerJob[]
  runs: SchedulerRunRecord[]
  overlaps: {schedule:string; jobIds:string[]}[]
  channels: ChannelAdapterInfo[]
  agentServices: AgentServiceInfo[]
  grokBotMcpConfig: { mcpServers: { solum: { type: string; url: string } } }
  exclusionRules: ExclusionRules
  repriseStatus: RepriseCaptureStatus
  audit: SecurityAuditEntry[]
}

interface Reply {
  harnessVersion?: number
  routingDecision?: RoutingDecisionRecord
  usageSummary?: CompactUsageSummary
  reply:string
  modelUsed:string
  contextSnippets:string[]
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

type MemorySelection = {active:MemorySystemKind; status:MemoryAdapterStatus}

export type RegisterMemoryBackendInput = Pick<CustomMemoryBackendManifest, 'id' | 'name' | 'rootDir'> &
  Partial<Pick<CustomMemoryBackendManifest, 'description' | 'version' | 'templateKind' | 'defaultLayer'>> & { createStarter?: boolean }

export const api = {
  getHarness: () => request<SystemHarnessState>('harness'),
  saveHarness: (input: { globalContent?: string; overlays?: SystemHarnessOverlay[]; note?: string }) => request<SystemHarnessState>('harness', 'PUT', input),
  rollbackHarness: (version: number) => post<SystemHarnessState>('harness/rollback', { version }),
  previewHarness: (input: { providerId: string; agentId?: string; globalContent?: string; overlays?: SystemHarnessOverlay[] }) => post<ComposedHarnessPrompt>('harness/preview', input),
  listMemoryBackends: () => request<{active: MemorySystemKind; backends: MemoryBackendSummary[]}>('memory/backends'),
  registerMemoryBackend: (input: RegisterMemoryBackendInput) => post<{backend: MemoryBackendSummary; backends: MemoryBackendSummary[]}>('memory/backends', input),
  removeMemoryBackend: (key: string) => request<{deleted: boolean; active: MemorySystemKind; backends: MemoryBackendSummary[]}>('memory/backends/'+id(key), 'DELETE'),
  usage: (signal?: AbortSignal) => request<UsageDashboardSnapshot>('usage', 'GET', undefined, signal),
  getSettings: () => request<{settings: SolumSettings}>('settings'),
  updateSettings: (patch: SettingsPatch) => request<{settings: SolumSettings; applied: string[]}>('settings', 'PATCH', patch),
  resetSettings: (section?: SettingsSection) => post<{settings: SolumSettings}>('settings/reset', section ? {section} : {}),
  bootstrap: () => request<Bootstrap>('bootstrap','GET',undefined,AbortSignal.timeout(12000)),
  security: (signal:AbortSignal) => request<Pick<Bootstrap,'audit'|'exclusionRules'>>('security','GET',undefined,signal),
  chat: (message:string,modelId:string,attachmentIds:string[],agentId?:string) => post<Reply>('chat',{message,modelId,attachmentIds,agentId}),
  upload: (file:Pick<AttachmentMeta,'kind'|'mimeType'|'name'> & {contentBase64:string}, recordId?:string) =>
    post<{attachment:AttachmentMeta}>('upload',{...file,recordId}),
  create: (input:CreateRecordInput) => post<{record:OneDbRecord}>('records',input),
  update: (key:string,patch:UpdateRecordInput) => request<{record:OneDbRecord}>('records/'+id(key),'PATCH',patch),
  remove: (key:string) => request<{deleted:boolean}>('records/'+id(key),'DELETE'),
  search: (q:string,signal:AbortSignal) =>
    request<{hits:MemorySearchHit[];retrieval?:RetrievalConfig}>('memory/search?q='+id(q),'GET',undefined,signal),
  switchMemory:(kind:MemorySystemKind) => post<MemorySelection>('memory/switch',{kind}),
  connect:(kind:MemorySystemKind,dirPath:string) => post<MemorySelection>('memory/connect',{kind,dirPath}),
  migrate:(from:MemorySystemKind,to:MemorySystemKind) =>
    post<{migrated:number;from:MemorySystemKind;to:MemorySystemKind}>('memory/migrate',{from,to}),
  commit:(proposalId:string) => post<{revisionId:string;path:string}>('memory/commit',{proposalId}),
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
