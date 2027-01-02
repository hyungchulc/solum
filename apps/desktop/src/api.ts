import { resumeBootstrap, revisionOf, type ResumeReply } from './bootstrapResume'
import type { InstallBlocker } from '../../../packages/core/src/updates/updateCheck'
import type { ReadyUpdate, UpdateView } from '../../../packages/core/src/updates/updateView'
import type { ProjectRules } from '../../../packages/core/src/profiles/projectRules'
import type { AgentEntryPreview, AgentEntryResult, LocalAgentsState } from '../../../packages/core/src/extensions/agentEntries'
export type { AgentEntryPreview, LocalAgentsState } from '../../../packages/core/src/extensions/agentEntries'
import type { DashboardSummary } from './components/DashboardSummaryCards'
import type { DeletedPage, ForgetPlan, PageVersion, PageVersionList, VersionAuthor } from '../../../packages/core/src/memory/versions'
export type { DeletedPage, PageVersion, VersionAuthor }
import type { KeptProject, ProjectView } from '../../../packages/core/src/db/projects'
import type { HomeConversationState, HomeDraft, HomeActive, HomeLive } from '../../../packages/core/src/db/homeConversationState'
/** A run is what became of a Task of the project. `interrupted` also stands for one that nobody drives any more. */
export type { ProjectRules }
export type ProjectDetail = ProjectView & { runs: { runId:string; recordId:string; workers:number; state:'waiting'|'running'|'finished'|'interrupted'|'cancelled'; at:string }[]; rules:ProjectRules }
export type { HomeConversationState, HomeDraft, HomeActive, HomeNext, HomeLive } from '../../../packages/core/src/db/homeConversationState'
import type { QuotaStatus } from '../../../packages/core/src/models/quotaStatus'
import type { FirstDayDefaultsNotice } from '../../../packages/core/src/settings/settings'
import type { LocalSearchSnapshot } from '../../../packages/core/src/db/localSearchSnapshot'
import type { MeaningEstimate, MeaningProblem, MeaningStatus } from '../../../packages/core/src/memory/meaningSearch'
export type { LocalSearchSnapshot } from '../../../packages/core/src/db/localSearchSnapshot'
/** Settings → Memory → Search by meaning: what is on, how much text would go out, what it costs, and the stored key. */
export interface MeaningReply {
  status: MeaningStatus; choice: 'off' | 'local' | 'openai'; agreed: boolean; model: string; sources: string[]; consent: string; estimate: MeaningEstimate;
  key: { saved: boolean; ready: boolean; label?: string; vendor: string };
  budget: { limitUsd: number; spentUsd: number; usedUp: boolean };
  problemCode?: MeaningProblem;
}
import type { MeetingCompletionStatus, SpeechFailure } from "../../../packages/core/src/meetings/meetingCompletion"
import { initializeI18n, translate } from './i18n'
import type { Mark } from './timelineDraw'
import { isNativeTimelineWindow } from './nativeTimelineWindow'
import { packagedDaemonUnavailable, usesManagedDaemon, managedRequest, managedMediaAddress, managedDaemonGeneration, requireManagedGeneration, type ManagedMethod } from './daemonConnection'
import type {
  AgentServiceInfo, AttachmentMeta, ChannelAdapterInfo, ExclusionRules, ExecutionGateDecision,
  LiveDashboardSpec, MemoryAdapterStatus, MemoryProposal, MemorySearchHit, MemorySystemKind, MemoryTimelineEntry,
  Effort, ModelProviderInfo, OneDbRecord, ExecutionGateRequest, RepriseFramesSize, RepriseImportState, RepriseMigrationReport, RepriseSize,
  SolumSettings, SettingsPatch, SettingsSection, SchedulerJob, SchedulerRunRecord
} from '../../../packages/core/src/types'
import type { WidgetSpec, PictureOutsideChoice } from '../../../packages/core/src/types'
import type { PictureConsentAnswer } from '../../../packages/core/src/capture/annotationCropDelivery'
import type { FreezeAnswer, ScreenPoint } from '../../../packages/core/src/capture/screenFreeze'
import type { WidgetMatch } from '../../../packages/core/src/widgets/match'
import type { WidgetValues } from '../../../packages/core/src/widgets/values'
import type { WidgetAddition } from '../../../packages/core/src/widgets/adds'
import type { MadeWidget } from '../../../packages/core/src/widgets/store'
import type { RecordTaskRoutingDecision } from '../../../packages/core/src/db/taskRoutingStore'
import type { RecordWork, StartModel, StartPlan } from '../../../packages/core/src/scheduler/recordStart'
export type { RecordWork, StartModel, StartPlan }
import type { TaskExecutionTargetSpec } from '../../../packages/core/src/db/taskRouting'
import type { RepeatScope, TaskRepeat } from '../../../packages/core/src/calendar/repeat'
import type { CreateRecordInput, UpdateRecordInput, EvaluatedDashboard, SecurityAuditEntry } from '../../../packages/core/src/db/oneDb'
import type { RecordSearchFilters, RecordSearchHit, SavedSearch } from '../../../packages/core/src/db/recordSearch'
import type { UntouchedRecord as SavedNoteState, PurgeResult, RecordChange, RecordField, TrashItem, TrashList } from '../../../packages/core/src/db/recordTrash'
import type { MeetingSummary } from '../../../packages/core/src/meetings/summary'
import type { TodoDetails } from '../../../packages/core/src/meetings/meetingTasks'
import type { QuickWriteApp, QuickWriteAsk, QuickWriteEntry, QuickWriteKind, QuickWriteState, QuickWritten } from '../../../packages/core/src/capture/quickWrite'
import type { CaptionContext } from '../../../packages/core/src/captions/captions'
import type { TurnAnswer } from '../../../packages/core/src/captions/answer'
import type { TranslatedCaptions } from '../../../packages/core/src/captions/translate'
import type { RecordingState } from '../../../packages/core/src/meetings/recordings'
import type { MeetingChange, MeetingWatchStatus, OthersState } from '../../../packages/core/src/meetings/meetingWatch'
import type { LinePlace, TimelineLines, TimelineOverview, TimelineWindow } from '../../../packages/core/src/timeline/timeline'
import type { RecordAnswer } from '../../../packages/core/src/models/recordAnswers'
import type { SavedView } from '../../../packages/core/src/db/savedViews'
import type { ProgramView } from '../../../packages/core/src/models/programs'
import type { DoctorReport } from '../../../packages/core/src/doctorReport'
import type { PrivacySummary } from '../../../packages/core/src/privacy/privacySummary'
import type { TelemetryPreview } from '../../../packages/core/src/telemetry/payload'
import type { TelemetryChoice } from '../../../packages/core/src/telemetry/consent'
import type { ReportPart } from '../../../packages/core/src/problemReport'
import type { CleanupPlan, CleanupResult, SpaceUse, StorageAudit } from '../../../packages/core/src/db/storage'
import type { BackupSummary, NewBackup } from '../../../packages/core/src/backup/backup'
import type { RestoreStatus } from '../../../packages/core/src/backup/restore'
import type { DatabaseRecovery, DatabaseIntegrityReport } from '../../../packages/core/src/db/recovery'
import type { ModelSwitch } from '../../../packages/core/src/models/modelSwitch'
import type { Notice, NoticeList } from '../../../packages/core/src/notices'
import type { Brief, BriefItem } from '../../../packages/core/src/scheduler/brief'
import type { ErrorPlace, RecoveryStatus } from '../../../packages/core/src/recovery/recovery'
import type { ErrorEntry } from '../../../packages/core/src/recovery/errorLog'
import type { StopNotice, StoppedWork } from '../../../packages/core/src/recovery/stopped'
import type { PipelineView, RunDetail, StepRun, StepState } from '../../../packages/core/src/scheduler/pipeline'
import type { PipelineStep, PromptSettings, StepInfo } from '../../../packages/core/src/scheduler/steps'
import type { OwnJob, OwnJobChat, OwnJobPreview, OwnJobSettings } from '../../../packages/core/src/scheduler/ownJobs'
import type { HarnessVersion } from '../../../packages/core/src/models/harness'
import type { MemoryPageListing, MemoryPageOutline } from '../../../packages/core/src/memory/links'
import type { MemoryBacklink, ResolvedMemoryLink } from '../../../packages/core/src/memory/pages'
import type { McpSignIn } from '../../../packages/core/src/adapters/mcpAccounts'
import type { ApiKeyInfo, ApiVendorId } from '../../../packages/core/src/models/apiVendors'
import type { AppleContactsHits, AppleContactsStatus, FoundAppleContact } from '../../../packages/core/src/connectors/appleContacts'
import type { AppleMailbox, AppleMailHits, AppleMailReply, AppleMailStatus, FoundAppleMail, OpenAppleMail, PutAppleMailDraft } from '../../../packages/core/src/connectors/appleMail'
import type { AppleMailDraft } from '../../../packages/core/src/connectors/appleMailDraft'
import type { AppleHomeLook, GoogleHomeService } from '../../../packages/core/src/connectors/homeLooks'
import type { AppleNotesFolder, AppleNotesHits, AppleNotesPreview, AppleNotesStatus } from '../../../packages/core/src/connectors/appleNotes'
import type { CalendarAccountInfo, CalendarInfo, MacCalendarInfo, NewCalendarAccount } from '../../../packages/core/src/calendar/calendars'
import type { CalendarChangeInfo, CalendarEventFacts } from '../../../packages/core/src/calendar/eventChanges'
import type { CalendarTaskFacts } from '../../../packages/core/src/calendar/taskLists'
import type { Guest, RowScope } from '../../../packages/core/src/calendar/rows'
import type { EventWritingChange } from '../../../packages/core/src/calendar/eventWriting'
import type { TaskListChange, TaskListInfo, TaskPlace } from '../../../packages/core/src/calendar/taskLists'
import type { McpGrants, McpServerInfo, McpToolMode, NewMcpServer } from '../../../packages/core/src/adapters/mcpServers'
import type { ChangeState } from '../../../packages/core/src/db/changeReceipts'
import type { AgentAsk, ExpiredAsk, UnclearAsk } from '../../../packages/core/src/security/agentAsks'
import type { AppPluginInfo, AppPluginOffer, AppPluginPreview, PluginConnectorHits, PluginImportPreview } from '../../../packages/core/src/appPlugins/appPlugins'
import type { PluginBlock, PluginField, PluginGap, PluginPermission, PluginView } from '../../../packages/core/src/appPlugins/sdk'
import type { Permission, PermissionList, TakenBack } from '../../../packages/core/src/security/permissionCenter'
import type { PermissionLogEntry } from '../../../packages/core/src/security/permissions'
import type { SentEntry, SentFilter } from '../../../packages/core/src/models/sentLog'
import type { OutboundKind } from '../../../packages/core/src/privacy/outboundRedaction'
import type { ExtensionChoices, ExtensionPreview, ExtensionRequest as CoreExtensionRequest, ExtensionResult, ExtensionsState, ExtensionTarget, NewExtension, ShownDraft, AddedEntry, TakenEntry } from '../../../packages/core/src/extensions/extensions'
import type { SkillPreview, SkillRequest, SkillResult, SkillsState } from '../../../packages/core/src/extensions/skills'
import type { SkillFinds, SkillSource } from '../../../packages/core/src/extensions/skillSources'
import type { DeviceReads } from '../../../packages/core/src/adapters/deviceRecords'
import type { Device, DeviceDoor, DeviceRight, DeviceWish, WaitingDevice } from '../../../packages/core/src/adapters/devices'
import type { InboxAgent, InboxDoor, InboxKind, InboxTask } from '../../../packages/core/src/adapters/agentInbox'
import type { FunnelLook } from '../../../packages/core/src/adapters/funnel'
import type { TunnelCheck } from '../../../packages/core/src/adapters/tunnels'
import type { ForestAgent, ForestAgentInfo, ForestAnswers, ForestPreview, KeeperPreview } from '../../../packages/core/src/memory/forestAgent'
import type { PageChange, PassOffer, PassSettings } from '../../../packages/core/src/memory/forestPasses'
import type { AppleLocationStatus } from '../../../packages/core/src/connectors/appleLocation'
import type { Nowhere, Position } from '../../../packages/core/src/connectors/position'
import type { ToolCall, ToolStep, ToolYes } from '../../../packages/core/src/models/chatTools'
import type { AnswerEvalExpectation, FeedbackRating, FeedbackReason, RatedAnswer } from '../../../packages/core/src/models/answerFeedback'
import type { NewEvalCase, SavedEvalCase } from '../../../packages/core/src/models/answerEvalCases'
import type { RetrievalQuestion } from '../../../packages/core/src/scheduler/retrievalEval'
import type { ChatPart, Conversation, ConversationTurn } from '../../../packages/core/src/db/conversations'
import type { Discarded, HeldChat, IncognitoEnded, IncognitoState } from '../../../packages/core/src/incognito/chats'
import type { QueuedMessage } from '../../../packages/core/src/models/chatQueue'
import type { ChannelLogin } from '../../../packages/core/src/adapters/channelRuntime'
import type { ChannelChat } from '../../../packages/core/src/adapters/channels'
import type { DatabaseRights } from '../../../packages/core/src/db/oneDb'
import type { ProgramRoom, Routing } from '../../../packages/core/src/models/routing'
import type { SignInCheck } from '../../../packages/core/src/models/providers'
import type { ComputerAbilities } from '../../../packages/core/src/onboarding/computer'
import type { OnboardingConnections } from '../../../packages/core/src/onboarding/connections'
import type { AiInstallState } from '../../../packages/core/src/onboarding/install'
import type { AiAccountsOf, AiOneLogin } from '../../../packages/core/src/models/aiAccounts'
import type { AccountStatus } from '../../../packages/core/src/models/accountStatus'
/** What becomes of a recording by itself. `canAsk` is for one that Solum may still transcribe, while nothing else is transcribed. */
export interface MeetingSpeechState { completion:MeetingCompletionStatus|null; speech:{here:boolean;canAsk:boolean;progress?:{doneMs:number;totalMs:number}} }
/** The words of each piece of what was said, and how many pieces are missing. Or why there are none. */
export type SpokenWords = {lines:string[];gaps:number}|{reason:SpeechFailure|'cancelled'|'timedOut'}
export type { OnboardingConnections }
import type { AgentHistorySource } from '../../../packages/core/src/agentHistory/sources'
import type { HistoryAsk, HistoryMessage, HistoryPagesPreview, HistoryRun, HistoryTakenBack } from '../../../packages/core/src/agentHistory/pages'
export type { AgentHistorySource, HistoryMessage, HistoryPagesPreview, HistoryRun, HistoryTakenBack }
/** The last step of a Task: what would be asked for before the start, and what became of it. */
/** How far the answer to a Task is that goes into its chat. */
export interface TaskAnswerView {state:'due'|'sending'|'model'|'plain'|'none';why?:import('../../../packages/core/src/scheduler/taskAnswer').TaskAnswerWhy}
import type { MemoryFolderLook } from '../../../packages/core/src/memory/memoryHub'
import type { PluginLook } from '../../../packages/core/src/memory/plugin'
import type { MemoryCopyPreview } from '../../../packages/core/src/types'
export type { MemoryCopyPreview, MemoryFolderLook }
export type MemoryPluginLook = PluginLook & {/** The folder of the one with the same name that is there. */ replaces?:string}
import type { ImportOptions, ImportPreview, ImportResult } from '../../../packages/core/src/transfer/importNotes'
import type { ImportSource } from '../../../packages/core/src/transfer/notes'
import type { NotionReadingState } from '../../../packages/core/src/transfer/notionApi'
import type { ExportedNotes } from '../../../packages/core/src/transfer/exportNotes'
import type { ElsewhereMemory, ExportPlan, ExportState, LeftOut } from '../../../packages/core/src/transfer/exportAll'
import type { Place, PlaceKind, PlaceList, RemovalStep } from '../../../packages/core/src/removal/places'
import type { AddedList } from '../../../packages/core/src/removal/added'
import type { SyncChoice, SyncConflict, SyncLook, SyncStart, SyncStatus } from '../../../packages/core/src/sync/folderSync'
import type { SyncKind } from '../../../packages/core/src/sync/contents'
export type { SyncChoice, SyncConflict, SyncKind, SyncLook, SyncStatus }
import type { ChatPreview, PlannedChat } from '../../../packages/core/src/transfer/chats'
export type { Place, PlaceKind, RemovalStep }
/** `mcp` is the address that the user may have given to other programs. */
export type StoredPlaces = PlaceList & {mcp:string; added:AddedList}
export type { AddedEntry, TakenEntry }
export type { ElsewhereMemory, ExportPlan, ExportState, LeftOut }
export type { ChatPreview, PlannedChat, ExportedNotes, ImportOptions, ImportPreview, ImportResult, ImportSource, NotionReadingState }
import type { GoogleStatusView } from './components/GoogleStatusCard'
import type { GoogleSignIn } from '../../../packages/core/src/connectors/google'
export interface GoogleSetupService { serviceId:string; name:string; state:string; available:string[]; enabledRead:boolean; readScopes:string[] }
export interface GoogleSetup { configured:boolean; hasClientSecret:boolean; services:GoogleSetupService[]; accountState?:string }
type GoogleConnectorResponse={connectors?:{id:string;client?:{configured:boolean;hasClientSecret:boolean};services?:{serviceId:string;name:string;state:string;available:string[];enabled?:{read:boolean};capabilityScopes?:{read?:{scope:string}[]}}[];account?:{state?:string}}[]}
export function googleSetupOf(response:GoogleConnectorResponse):GoogleSetup {
  const item=response.connectors?.find(each=>each.id==='google')
  if(!item||typeof item.client?.configured!=='boolean'||typeof item.client.hasClientSecret!=='boolean'||!Array.isArray(item.services))throw new Error('Google Workspace connection setup is unavailable.')
  return {configured:item.client.configured,hasClientSecret:item.client.hasClientSecret,services:item.services.filter(service=>service&&typeof service.serviceId==='string'&&typeof service.name==='string'&&typeof service.state==='string'&&Array.isArray(service.available)&&typeof service.enabled?.read==='boolean').map(service=>({serviceId:service.serviceId,name:service.name,state:service.state,available:service.available,enabledRead:service.enabled!.read,readScopes:Array.isArray(service.capabilityScopes?.read)?service.capabilityScopes.read.map(scope=>scope.scope).filter(scope=>typeof scope==='string'):[]})),...(typeof item.account?.state==='string'&&{accountState:item.account.state})}
}
import type { CliPermissionCli, CliPermissionPreset } from '../../../packages/core/src/models/cliPermissions'
import type { CliProbeStatus } from '../../../packages/core/src/models/cliPermissionProbe'
import type { CliPresetOffer } from '../../../packages/core/src/models/cliStart'
import type { CliBypassAuditEntry, CliProbeHistoryEntry } from '../../../packages/core/src/models/cliPermissionStore'
export interface CliCapabilityResult { agentId:CliPermissionCli; status:CliProbeStatus; version:string|null; capabilities:{flags:string[];accepts:string[]}; invalidated:boolean; previousMode:CliPermissionPreset; currentMode:CliPermissionPreset; reason?:string; offers?:Record<'auto'|'bypass',CliPresetOffer> }
import type { ModelLimit } from '../../../packages/core/src/models/limits'
import type { BudgetStatus, ModelCall, ModelUsageTotal } from '../../../packages/core/src/models/usage'
import type { Language } from '../../../packages/core/src/languages'
import type { ModelReferenceSummary } from '../../../packages/core/src/models/modelDeletionGuard'
import type { LocalModel, LocalModels, ModelDownload } from '../../../packages/core/src/models/localModels'
import type { SpeechSetup } from '../../../packages/core/src/models/speechModels'
import type { ModelDefaultComparison, ModelSuggestionStateView, ModelUpdateState, ModelUpdateSuggestion, ModelUpdateSummary } from '../../../packages/core/src/models/modelUpdates'
import type { FileState, FileWords } from '../../../packages/core/src/files/state'
import type { LiveActivity } from '../../../packages/core/src/activity/liveActivity'
import type { CaptureStatus } from '../../../packages/core/src/capture/captureConsent'
import type { McpServerCheck } from '../../../packages/core/src/adapters/mcpClient'
import type { SolumText } from '../../../packages/core/src/texts'

export type * from '../../../packages/core/src/types'
/** What the user said about an answer. `id` is of the rating. */
export type Rated = {id:string; rating:FeedbackRating; reason?:FeedbackReason}
export type { AnswerEvalExpectation, FeedbackRating, FeedbackReason, NewEvalCase, RatedAnswer, RetrievalQuestion, SavedEvalCase }
export type HiddenKind = OutboundKind
export type { AppleContactsHits, AppleContactsStatus, AppleLocationStatus, FoundAppleContact, AppleMailbox, AppleMailHits, AppleMailReply, AppleMailStatus, FoundAppleMail, OpenAppleMail, PutAppleMailDraft, AppleNotesFolder, AppleNotesHits, AppleNotesPreview, AppleNotesStatus, TaskListChange, TaskListInfo, CalendarAccountInfo, MacCalendarInfo, CalendarInfo, EventWritingChange, Conversation, ConversationTurn, McpServerInfo, NewMcpServer, QueuedMessage, SentEntry, SentFilter, ToolCall, ToolStep }
export type { LiveActivity } from '../../../packages/core/src/activity/liveActivity'
export type { ForestAnswers, ForestPreview, KeeperPreview, PageChange, PassOffer, PassSettings }
export interface PluginExportFile { name: string; contentBase64: string; records: number; keptBack: number }
export type { AppPluginInfo, AppPluginOffer, AppPluginPreview, PluginConnectorHits, PluginImportPreview, PluginBlock, PluginField, PluginGap, PluginPermission, PluginView }
export type { Permission, PermissionList, PermissionLogEntry }
export type { Discarded, HeldChat, IncognitoEnded, IncognitoState }
export type { PipelineStep, PromptSettings, RunDetail, StepInfo, StepRun, StepState }
/** The steps of a job, and what there is to know about each kind. */
export interface PipelineReply {pipeline:PipelineView; catalog:StepInfo[]}
/** solumd gives a new one its id. */
export type NewStep = Omit<PipelineStep,'id'>&{id?:string}
export type { InboxKind, InboxTask, TunnelCheck }
/** `next` when there are older ones. */
export interface InboxTasks { tasks:InboxTask[]; next?:number }
/** The inbox for agents in the cloud. */
export interface InboxState {
  door:InboxDoor & {/** Whether it takes requests now. */ open:boolean; /** Every agent is switched off in the settings. */ agentsOff:boolean; problem?:{error:string; text?:SolumText}; refused:number; /** A port that it only keeps, because something public may lead there. */ held?:number; /** Whether the address leads here, when it was last tried. */ check?:{result:'reaches'|'other'|'not_public'|'no_answer'|'certificate'|'no_dns'; at:string}}
  /** What solumd last saw of Tailscale Funnel. */
  tailscale?:FunnelLook
  agents:(InboxAgent & InboxTasks)[]
}
/** A network in which this computer is, by its numbers. `sure`: its router can be told from another one with the same ones. */
export interface HomeNetworkShown { id:string;subnet:string;router:string;address:string;sure:boolean;yes:boolean }
/** The user's own phones and other devices. */
export interface DevicesState {
  door:DeviceDoor & {/** Whether it takes requests now. */ open:boolean; problem?:{error:string; text?:SolumText}; refused:number; /** Questions in the last 24 hours. */ asked:number; /** Whether it is kept awake now. Missing where that cannot be done. */ keepsAwake?:boolean
    /** The way in from the network at home. Missing while it is switched off. */ home?:{/** Whether it takes requests now, and where. */ open:boolean;at:string[];networks:HomeNetworkShown[];problem?:{error:string;text?:SolumText}}}
  /** Until when the code for pairing is good. The code itself is only in the answer that made it. */
  codeUntil?:string
  waiting:WaitingDevice[]
  /** What devices that are let in ask for. */
  wishes:DeviceWish[]
  devices:Device[]
}
export type ForestReport = Awaited<ReturnType<ForestAgent['doctor']>>
export type { ExtensionPreview, ExtensionResult, ExtensionsState, ExtensionTarget, ShownDraft }
export type { SkillFinds, SkillPreview, SkillRequest, SkillResult, SkillSource, SkillsState }
/** The command goes as one writes it. solumd takes it apart. */
export type ExtensionRequest = Exclude<CoreExtensionRequest,{action:'install'}> | {action:'install'; server:Omit<NewExtension,'command'>&{command?:string}; targets:ExtensionTarget[]}
/** `version` is null while the forest program is not installed. `unfinished` is the forest in which a pass was cut off whose pages could not go back yet, and `kept` the folder with what would have been lost otherwise. */
export interface ForestStatus {version:string|null; agent?:ForestAgentInfo; waiting?:number; keeper?:PassOffer['keeper']; unfinished?:string; kept?:string; problem?:{error:string; text?:SolumText}}
export type { McpSignIn }
export type { ChannelChat, ChannelLogin, CleanupPlan, CleanupResult, HarnessVersion, SpaceUse, StorageAudit }
export type { Brief, BriefItem }
export type { OwnJob, OwnJobChat, OwnJobPreview, OwnJobSettings }
export type { AgentAsk, BackupSummary, ErrorPlace, ChangeState, Notice, NoticeList, SavedView, DoctorReport, ExpiredAsk, RestoreStatus, StoppedWork, UnclearAsk }
export interface AgentMade extends Pick<AgentAsk, "at" | "way" | "agent" | "known"> { receiptId: string; recordId: string; title: string; changed?: true }
/** `expired` are the newest that nobody answered in time, and `moreExpired` says how many there are besides. */
export interface AgentAskList {asks:AgentAsk[]; unclear:UnclearAsk[]; expired?:ExpiredAsk[]; moreExpired?:number; made?:AgentMade[]}
/** Safe mode, the last stop that was not a clean one, and the logs of that and of errors. */
export type RecoveryState = RecoveryStatus & { restartRequired:boolean; errors:ErrorEntry[]; stop?:StopNotice }
export type { SavedNoteState, RecordAnswer, RecordChange, RecordField, TrashItem, TrashList, RecordSearchFilters, RecordSearchHit, SavedSearch }
export type { TaskPlace }
export type { CalendarChangeInfo, CalendarEventFacts, CalendarTaskFacts, RowScope }
export interface CalendarGuests {guests:Guest[];digest:string}
export type { MadeWidget, WidgetAddition, WidgetSpec, WidgetValues }
export type SavedWidget = MadeWidget & { values?: WidgetValues }
export type { BudgetStatus, EvaluatedDashboard, McpServerCheck, ModelCall, ModelLimit, ModelUsageTotal, SignInCheck, UpdateRecordInput, RepeatScope, TaskRepeat }
export type { ModelSwitch }
export type { ModelChangedField, ModelDefaultComparison, ModelFacts, ModelSuggestionStateView, ModelUpdateState, ModelUpdateSuggestion, ModelUpdateSummary } from '../../../packages/core/src/models/modelUpdates'

/** A new-model suggestion with its verified comparison against the current default model (#527, Slice 4). */
export interface ModelSuggestion extends ModelUpdateSuggestion { comparison: ModelDefaultComparison }
/** `GET /api/models/suggestions`: what the check announced and whether this call recorded the snapshot. Nothing is switched. */
export interface ModelSuggestionsAnswer {
  suggestions: ModelSuggestion[]
  /** True when this check only recorded the models that are already there. */
  baseline: boolean
  checkedAt: string
  /** False when Settings → Models ("Tell me about new models") switched detection off. */
  enabled: boolean
  /** True when this call recorded the snapshot, so the same models are not announced again. */
  stored: boolean
  mutedProviders: string[]
  /** Companies of the user's API keys that did not answer now. What they listed last counts. */
  unanswered?: string[]
}
/** `GET /api/models/suggestions/summary`: a non-consuming count for a badge. */
export interface ModelSuggestionSummaryAnswer extends ModelUpdateSummary {
  baseline: boolean
  checkedAt: string
  enabled: boolean
  mutedProviders: string[]
}
/** The three fields every decision route needs, exactly as the suggestion carried them. */
export type ModelSuggestionDecision = Pick<ModelUpdateSuggestion, 'provider' | 'modelId' | 'fingerprint'>

export interface Backups {
  workspace: string
  folder: string
  restore: RestoreStatus | null
  /** Stands for the passphrase that new backups are encrypted with. Missing when they are not. */
  encryption?: string
  /** Newest first. */
  backups: (BackupSummary | {name:string; problem:string; text?:SolumText})[]
  /** Hidden folders of backups that were cut off, and that this workspace knows nothing about. */
  unfinished?: string[]
}

/** Recovery-only bootstrap deliberately has no settings or writable DB. */
export interface WaitingRecovery {
  recoveryOnly:true
  readOnly?:true
  recoveryJournal?:string
  restartRequired?:true
  workspaceKey:string
  workspaceDir:string
  databaseRecovery?:DatabaseRecovery
  databaseIntegrity?:DatabaseIntegrityReport
  backupFolder?:string
}
export interface RecoveryBackups {
  recoveryOnly:true
  workspaceKey?:string
  recoveryJournal?:string
  restartRequired?:true
  workspace:string
  folder:string|null
  workspaceId?:string
  restore:RestoreStatus|null
  backups:Backups['backups']
}
export const verifiedRecoveryJournal=(value:unknown):value is string=>typeof value==='string'&&/^sha256:[0-9a-f]{64}$/.test(value)
export type RecoveryRestoreChoice={workspace:string;folder:string;name:string;digest:string;recoveryJournal:string;passphrase?:string}
export class RecoveryNeeded extends Error {
  constructor(readonly waiting:WaitingRecovery){
    super(translate(initializeI18n().getSnapshot().locale,'The workspace database needs recovery. Open the main Solum window.'))
  }
}
/** Treat an incomplete recovery-only reply as a status, never as a workspace. */
function waitingRecovery(value:WaitingRecovery):WaitingRecovery{
  const text=(input:unknown)=>typeof input==='string'?input:''
  const candidate=value.databaseRecovery
  const reason=candidate&&['restored','empty','awaiting-choice'].includes(candidate.outcome)&&typeof candidate.at==='string'?candidate:undefined
  return {recoveryOnly:true,workspaceKey:text(value.workspaceKey),workspaceDir:text(value.workspaceDir),
    ...(value.readOnly===true&&{readOnly:true as const}),...(verifiedRecoveryJournal(value.recoveryJournal)&&{recoveryJournal:value.recoveryJournal}),...(value.restartRequired===true&&{restartRequired:true as const}),
    ...(reason&&{databaseRecovery:reason}),...(value.databaseIntegrity&&{databaseIntegrity:value.databaseIntegrity}),
    ...(typeof value.backupFolder==='string'&&{backupFolder:value.backupFolder})}
}
/** Today and the days before it. The budget has a period of its own. */
export interface UsageReport {
  days: number
  totals: ModelUsageTotal[]
  /** Only days with a request. */
  daily: (ModelUsageTotal & {date:string})[]
  budget: BudgetStatus
  /** Newest first. */
  calls: ModelCall[]
  /** What the program of each model last reported about its limits. */
  limits: ModelLimit[]
  /** How Quota would go through the programs now. */
  quota?: ProgramRoom[]
}

export interface Bootstrap {
  settings: SolumSettings
  /** Defaults of today that an older workspace just took over, or still asks about, said once (#939). Missing when there is nothing to say. */
  defaultsNotice?: FirstDayDefaultsNotice
  budget: BudgetStatus
  /** Last provider quota reports, optionally absent on older daemons. No provider is asked for this snapshot. */
  limits?: ModelLimit[]
  /** Last locally recorded successful answer or limit response, not a live sign-in status. */
  providerActivity?: {model: string; at: string}[]
  databaseRights: DatabaseRights
  databaseRecovery?:DatabaseRecovery
  databaseIntegrity?:DatabaseIntegrityReport
  /** Whether the workspace folder is on a local, synced or network filesystem (#242). Missing from older daemons. */
  workspaceFilesystem?: {kind: 'local' | 'network' | 'synced' | 'unknown'; reason: string; warning?: string; override?: boolean}
  workspaceDir: string
  /** Goes back with every request. Another one after a restore, too. */
  workspaceKey: string
  models: ModelProviderInfo[]
  /** Verified exact answer choices for Home/Timeline; provider-only inventory remains above. */
  homeModels?: ModelProviderInfo[]
  /** All but older captures. See `captures`, and `recordsOf` for one that is not here. */
  records: OneDbRecord[]
  recordsRevision?:string
  resumeRevision?:string
  /** The examples of a new workspace that nobody has changed yet. Missing from older daemons. */
  examples?: {count:number;ask:boolean}
  captures: {total:number;listed:number}
  savedViews: SavedView[]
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
  /** Which chats go to the forest that Solum is an agent of, if there is one. */
  forestTakes?: ForestAgentInfo['conversations']
  /** Those that are on, with their commands and panels. */
  appPlugins?: AppPluginInfo[]
  grokBotBridge: { command: string; /** When an agent last asked through it, since solumd started. */ seenAt?: string }
  grokBotMcpConfig: { mcpServers: { solum: { type: string; url: string } } }
  exclusionRules: ExclusionRules
  /** Of the screen. */
  capture: CaptureStatus
  incognito: IncognitoState
  /** What this computer can do. Missing from older daemons, and then nothing is hidden. */
  computer?: ComputerAbilities
  /** The helper of the Mac app can write down a spoken message. Missing from older daemons. */
  speaksHere?: boolean
  /** Running chats, jobs and agent tasks. Missing from older daemons. */
  activity?: LiveActivity
  audit: SecurityAuditEntry[]
}

interface Reply {
  /** Only when Solum picked the model. */
  routing?:Routing
  reply:string
  modelUsed:string
  contextSnippets:string[]
  memoryContext?:ConversationTurn['memoryContext']
  rules?:number[]
  web?:ConversationTurn['web']
  /** The number of the answer in its chat, and the memory pages that it had. */
  turnId?:number
  pages?:string[]
  tools?:ToolStep[]
  taskProposal?:ToolStep["taskProposal"]
  waiting?:undefined
  queued?:undefined
  conversation:Conversation
  generatedDashboard?:LiveDashboardSpec
  evaluatedDashboard?:EvaluatedDashboard | null
}

/** Nothing is answered yet, because the user has to decide about a call of a tool. */
/** A yes for good. `covers` is missing for a tool that only reads. */
export interface AlwaysAllow { warned:boolean; covers?:ToolYes }
interface Waiting { waiting:ToolCall; tools:ToolStep[]; queued?:undefined }
/** The service was not reached, and the message waits, as the user has chosen in Settings. */
interface Queued { queued:QueuedMessage; conversation:Conversation; waiting?:undefined }
/** It was sent while an answer is being made, so it is one of `next` now. */
interface Next { next:{id:string}; queued?:undefined; waiting?:undefined }
interface TurnReply { help:TurnAnswer; waiting?:undefined }

/** Newest first. `truncated` when there are more than were asked for. */
export interface RecentMemory {
  system:MemorySystemKind; instance:string; revision:string; readAt:string
  changed:boolean; incomplete:boolean; truncated:boolean; entries:MemoryTimelineEntry[]; /** Of all entries that were looked at. */ authors:string[]
}

/** What is imported, exactly as the preview was made for it. */
export interface ChatsToImport { workspace:string; source:ImportSource }
/** `notion` is what solumd has read from there, by its id. */
export interface NotesToImport { workspace:string; source:Pick<ImportSource,'path'|'files'>&{notion?:string}; options:ImportOptions }

const sentQuery = ({left,...filter}:SentFilter,more:Record<string,string>|false) => new URLSearchParams({...filter,...(left&&{left:'true'}),...more})

export const endpoint = 'http://127.0.0.1:47821'
/** No packaged fixed-port adoption. Development and browser calls remain same-origin. */
function requireDaemonConnection() {
  if (packagedDaemonUnavailable()) {
    throw new Error(translate(initializeI18n().getSnapshot().locale,'Packaged workspace connection unavailable'))
  }
}

/** solumd wants it for requests that start programs or load code, because another website cannot send it. */
const ASKED = {'X-Solum-Request':'1'}

/** The key of the workspace that the app shows. */
let shown: string|undefined
/** Told at once when another one is shown, for what must not wait until its next request. */
const watchers = new Set<(key?:string)=>void>()
export const watchWorkspace = (watcher:(key?:string)=>void) => { watchers.add(watcher); return () => { watchers.delete(watcher) } }
export const showWorkspace = (key?:string) => {
  if (key === shown) return
  shown = key
  for (const watcher of [...watchers]) watcher(key)
}
/** Read-only snapshot for direct native links; never accepts a caller workspace. */
export const currentDesktopWorkspace=()=>shown
/** The one that the call which is being made right now is for. See `apiOf`. */
let acting: string|undefined

/** The app shows another workspace by now. `done` when solumd had already done what was asked, in the one from before. */
export class WorkspaceGone extends Error {
  readonly status = 409
  constructor(readonly done:boolean) {
    super(translate(initializeI18n().getSnapshot().locale,done?'This was done in the workspace that was open before.':'Solum shows another workspace by now. Nothing was done.'))
  }
}

async function request<T>(path:string, method:ManagedMethod='GET', body?:unknown, signal?:AbortSignal, headers?:Record<string,string>):Promise<T> {
  requireDaemonConnection()
  // Before anything is waited for, because the next call may be for another one. These ask which workspace is open, or are about none.
  const context = path === 'bootstrap' || path.startsWith('bootstrap?') || path === 'timeline/context' || path === 'quick-write' && method === 'GET' || path === 'recovery/errors'
  const workspace = context ? undefined : acting
  if (!context) {
    if (workspace === undefined) throw new Error('This request is for no workspace. Use useApi() or apiOf().')
    if (workspace !== shown) throw new WorkspaceGone(false)
  }
  const all = {...(body !== undefined && {'Content-Type':'application/json'}),...(workspace !== undefined && {'X-Solum-Workspace':workspace}),...headers}
  const encoded=body!==undefined?JSON.stringify(body):undefined
  const generation=usesManagedDaemon()?managedDaemonGeneration():undefined
  const response = generation!==undefined
    ? await managedRequest({method,path:'/api/'+path,...(encoded!==undefined&&{body:encoded}),...(workspace!==undefined&&{workspace}),...(headers?.['X-Solum-Request']==='1'&&{confirmed:true})},signal,()=>{if(workspace!==undefined&&workspace!==shown)throw new WorkspaceGone(false)}).then(reply=>({ok:reply.status>=200&&reply.status<300,status:reply.status,text:async()=>reply.body}))
    : await fetch('/api/'+path, {method,signal,cache:'no-store',...(Object.keys(all).length>0&&{headers:all}),...(encoded!==undefined&&{body:encoded})})
  const text = await response.text()
  if(generation!==undefined)requireManagedGeneration(generation)
  // Neither an answer nor an error of the one before gets into what is shown now.
  if (workspace !== undefined && workspace !== shown) throw new WorkspaceGone(response.ok && method !== 'GET')
  let result
  try { result = text ? JSON.parse(text) : null }
  catch { throw new Error('Unexpected response from solumd ('+response.status+').') }
  if (!response.ok) throw Object.assign(new Error(result?.error?.message || result?.error || result?.message || 'Request failed ('+response.status+').'),{status:response.status,text:result?.text as SolumText|undefined,record:result?.record as OneDbRecord|undefined,page:result?.page as {content:string|null;seen:string|null}|undefined})
  return result
}
/** Dedicated native-only IPC. The retained apiOf proxy captures the active
 * workspace/generation before Blob encoding or any async native review. */
/** A file that was exported for the packaged app and that solumd holds for a few minutes. */
export interface HeldFile {id:string;bytes:number}

async function desktopAction<T>(command:'desktop_open_link'|'desktop_save_file'|'desktop_save_held',args:Record<string,unknown>|(()=>Promise<Record<string,unknown>>)):Promise<T>{
  if(!usesManagedDaemon())throw new Error('Packaged workspace connection unavailable')
  requireDaemonConnection()
  const workspace=acting,generation=managedDaemonGeneration()
  if(!workspace||workspace!==shown)throw new WorkspaceGone(false)
  const {invoke}=await import('@tauri-apps/api/core')
  const input=typeof args==='function'?await args():args
  requireManagedGeneration(generation)
  if(workspace!==shown)throw new WorkspaceGone(false)
  let value:T
  try{value=await invoke<T>(command,{...input,workspace})}
  catch(error){
    const message=typeof error==='string'?error:error instanceof Error?error.message:''
    const locale=initializeI18n().getSnapshot().locale
    if(message.includes('Download outcome uncertain'))throw new Error(translate(locale,'The download may have been saved. Check Downloads before trying again.'))
    if(message.includes('Unsafe Downloads'))throw new Error(translate(locale,'Solum could not safely save in Downloads. Use the export folder or copy the text instead.'))
    throw new Error(translate(locale,'Desktop action could not be completed.'))
  }
  requireManagedGeneration(generation)
  if(workspace!==shown)throw new WorkspaceGone(!!value)
  if(command==='desktop_open_link'?typeof value!=='boolean':value!==null&&(typeof value!=='string'||!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,240}$/.test(value)))throw new Error(translate(initializeI18n().getSnapshot().locale,'Desktop action could not be completed.'))
  return value
}
/** The address of a file for an `<audio>`, which loads only the parts that it plays. First it makes sure that the file is there. */
async function fileAddress(attachment:string, signal?:AbortSignal):Promise<string> {
  requireDaemonConnection()
  const workspace = acting
  if (workspace === undefined) throw new Error('This request is for no workspace. Use useApi() or apiOf().')
  if (workspace !== shown) throw new WorkspaceGone(false)
  if(usesManagedDaemon()) {
    const generation=managedDaemonGeneration()
    const address=await managedMediaAddress(attachment,workspace,signal,()=>{if(workspace!==shown)throw new WorkspaceGone(false)})
    requireManagedGeneration(generation)
    if(workspace!==shown)throw new WorkspaceGone(false)
    return address
  }
  const path='attachments/'+encodeURIComponent(attachment)+'/audio'
  const response = await fetch('/api/'+path, {signal,cache:'no-store',headers:{'X-Solum-Workspace':workspace,Range:'bytes=0-0'}})
  const problem = response.ok ? void await response.arrayBuffer() : await response.json().catch(()=>null) as {error?:string;text?:SolumText}|null
  if (workspace !== shown) throw new WorkspaceGone(false)
  if (!response.ok) throw Object.assign(new Error(problem?.error || 'Request failed ('+response.status+').'),{status:response.status,text:problem?.text})
  return '/api/'+path+'?'+new URLSearchParams({workspace})
}
const post = <T = unknown>(path:string, body:unknown={}) => request<T>(path,'POST',body)
const id = encodeURIComponent
/** The body that every suggestion decision route reads: the provider, the model id and the fingerprint the suggestion carried. */
const modelDecision = ({provider,modelId,fingerprint}:ModelSuggestionDecision) => ({provider,modelId,fingerprint})

export interface MemoryPageList {
  instance:string; readOnly:boolean
  /** False when the memory does not give out its list. */
  listed:boolean
  pages:MemoryPageListing['pages']
  /** Directed pairs of indices into this list only, once titles are ready. */
  graph?:{edges:[number,number][]; truncated:boolean}
  /** So many pages were not read yet, and go by the name of their file. Whoever asks again gets more titles. */
  reading?:number
  /** Pages and folders that are left out, because they cannot be read at the moment. */
  unreadable?:string[]
  dailyNotes:{date:string;path:string;title:string}[]
  /** Where a new note of a day goes. */
  dailyFolder:string
  /** Whether Solum keeps earlier versions of these pages, or who looks after them instead. */
  versions?:'kept'|'plugin'|'elsewhere'
}
export interface MemoryPage {
  instance:string; path:string; title:string; layer:MemoryPageOutline['layer']; content:string; readOnly:boolean; listed:boolean
  /** Goes back with a change, so that it reaches only this text. */
  seen:string
  /** Not a page of a memory that is looked after elsewhere, and none that Solum writes itself. */
  mayDelete?:boolean
  links:ResolvedMemoryLink[]; backlinks:MemoryBacklink[]; backlinkCount:number
}
export interface MemoryPageVersion {
  instance:string; path:string; revision:string
  /** Null stands for no page. */
  before:string|null; now:string|null
  /** Goes back with `putPageBack` once the user has looked at both texts. */
  seen:string|null
  isNow:boolean
  /** Missing when nobody has the text after this change. */
  diff?:string
}
export type MemoryForgetPlan = ForgetPlan&{instance:string;path?:string;setAside:string[]}

type MemorySelection = {active:MemorySystemKind; status:MemoryAdapterStatus}

/** Owner-only multi-account connection response. Account selection is always an explicit opaque local ID. */
export interface GoogleAccountServiceDto {
  serviceId:string; name:string; state:string; available:string[]; scopes:string[];
  enabled:{read:boolean;write:boolean;send:boolean}; capabilityScopes:{read?:Array<{scope:string;advanced?:boolean}>};
  /** Whether Home may look there. Only for a service where it can. */
  home?:boolean;
}
export interface GoogleAccountDto {
  accountId:string; identityVerified:boolean; account?:{account?:string;state:string};
  client:{configured:boolean;hasClientSecret:boolean}; services:GoogleAccountServiceDto[];
}
export interface GoogleAccountSignInDto {address?:string;scopes:string[];until?:string;}
export interface GoogleAccountGrantDto {
  id:string;accountId:string;agentId:string;agentName?:string;connectorId:string;connectorName:string;serviceId:string;serviceName:string;
  account?:string;capabilities:string[];scopes:string[];scopesInWords:string[];enabled:boolean;revoked:boolean;expired:boolean;active:boolean;
  status:string;createdAt:string;updatedAt:string;expiresAt?:string;revokedAt?:string;
}
export interface GoogleAccountGrantInput {agentId:string;serviceId:string;scopes:string[];ttlMs:number}

const googleAccountsPath='connectors/google/accounts'
const googleAccountPath=(accountId:string)=>{
  if(accountId!=='legacy'&&!/^acct_[a-f0-9]{32}$/.test(accountId))throw new Error('Invalid Google account selection.')
  return googleAccountsPath+'/'+id(accountId)
}
/** No browser fallback for account data or a consent-changing request. The bound managed transport supplies the current workspace. */
function googleAccountRequest<T>(path:string,method:ManagedMethod='GET',body?:unknown,signal?:AbortSignal):Promise<T>{
  if(!usesManagedDaemon())return Promise.reject(new Error('Packaged workspace connection unavailable'))
  return request<T>(path,method,body,signal,ASKED)
}

export const api = {
  sidebarLayout: (signal?:AbortSignal) => request<unknown>('layouts/sidebar','GET',undefined,signal),
  saveSidebarLayout: (layout:import('../../../packages/core/src/settings/sidebarLayout').SidebarLayout,signal?:AbortSignal) => request<unknown>('layouts/sidebar','PUT',layout,signal,ASKED),
  exportSidebarLayout: (signal?:AbortSignal) => request<unknown>('layouts/sidebar/export','GET',undefined,signal),
  importSidebarLayout: (document:import('../../../packages/core/src/settings/layoutPresets').LayoutExportDocument<unknown>,signal?:AbortSignal) => request<unknown>('layouts/sidebar/import','POST',document,signal,ASKED),
  saveDashboardLayout: (layout:import('../../../packages/core/src/settings/dashboardLayout').DashboardLayout,signal?:AbortSignal) => request<{layout:unknown}>('layouts/dashboard','PUT',layout,signal,ASKED),
  resetDashboardLayout: (signal?:AbortSignal) => request<{layout:unknown}>('layouts/dashboard/reset','POST',{presetId:'default'},signal,ASKED),
  resetSidebarPreset: (presetId:import('../../../packages/core/src/settings/layoutPresets').LayoutPresetId,signal?:AbortSignal) => request<unknown>('layouts/sidebar/reset','POST',{presetId},signal,ASKED),
  dashboardSummary: (signal?:AbortSignal) => request<DashboardSummary>('dashboard/summary','GET',undefined,signal),
  previewNotes: ({workspace,source,options}:NotesToImport,signal?:AbortSignal) => request<{preview:ImportPreview}>('notes/preview','POST',{workspace,...source,...options},signal),
  previewChats: ({workspace,source}:ChatsToImport) => request<{preview:ChatPreview}>('chats/preview','POST',{workspace,...source}),
  importChats: ({workspace,source}:ChatsToImport,receipt:string) => post<{result:{created:number; grown:number}}>('chats/import',{workspace,...source,receipt}),
  dashboardLayout: (signal?:AbortSignal) => request<{layout:unknown}>('layouts/dashboard','GET',undefined,signal),
  /** Those that are hidden come without what they show. */
  widgets: async(hidden:string[]=[]) => (await request<{widgets:SavedWidget[]}>('widgets'+(hidden.length?'?hidden='+hidden.map(id).join(','):''))).widgets,
  /** Saves nothing. With `before`, it also says in what the first goes beyond that. */
  lookAtWidget: (widget:WidgetSpec,before?:WidgetSpec,about?:string) => post<{values:WidgetValues;adds?:WidgetAddition[];match?:WidgetMatch}>('widgets/look',{widget,...(before&&{before}),...(about&&{about})}),
  showWidgetCard: (card:string,widget:WidgetSpec,saved?:MadeWidget) => request<{layout:unknown}>('layouts/dashboard?show='+id(card),'PUT',{widget,...(saved&&{widgetId:saved.id,seen:saved.updatedAt})},undefined,ASKED),
  addWidget: (made:{widget:WidgetSpec;id?:string;wish?:string;createdAt?:string;chat?:boolean}) => post<SavedWidget>('widgets',made),
  /** `seen` is when it was changed last. `agreed`: the user has seen what it shows or does more. */
  changeWidget: (made:string,change:{widget:WidgetSpec;wish?:string;seen:string;agreed?:boolean;chat?:boolean}) => request<SavedWidget>('widgets/'+id(made),'PUT',change),
  removeWidget: async(made:string,seen:string) => (await request<{removed:MadeWidget}>('widgets/'+id(made),'DELETE',{seen})).removed,
  checkOffInWidget: async(task:string) => (await post<{change:{recordId:string;receiptId:string;title:string}}>('widgets/check',{id:task})).change,
  /** Does what the preview with this receipt showed, or nothing. */
  historyRuns: async() => (await request<{runs:HistoryRun[]}>('agent-history','GET',undefined,undefined,ASKED)).runs,
  lookForHistories: async(path?:string) => (await request<{sources:AgentHistorySource[]}>('agent-history/look','POST',{...(path&&{path})},undefined,ASKED)).sources,
  previewHistories: async(ask:HistoryAsk&{language:string}) => (await request<{preview:HistoryPagesPreview}>('agent-history/preview','POST',ask,undefined,ASKED)).preview,
  historyMessages: (ask:HistoryAsk&{receipt:string;folder:string;from:number}) => request<{messages:HistoryMessage[];total:number}>('agent-history/messages','POST',ask,undefined,ASKED),
  /** Without a model for a connected Agent Memory Forest. */
  startHistories: async(ask:HistoryAsk&{language:string;receipt:string;modelId?:string;onDevice?:boolean}) => (await request<{runs:HistoryRun[]}>('agent-history/start','POST',ask,undefined,ASKED)).runs,
  stopHistories: async(receipt:string) => (await request<{runs:HistoryRun[]}>('agent-history/'+id(receipt)+'/stop','POST',{},undefined,ASKED)).runs,
  goOnWithHistories: async(receipt:string,maker:{modelId?:string;onDevice?:boolean}) => (await request<{runs:HistoryRun[]}>('agent-history/'+id(receipt)+'/go-on','POST',maker,undefined,ASKED)).runs,
  takeBackHistories: (receipt:string) => request<{runs:HistoryRun[];result:HistoryTakenBack}>('agent-history/'+id(receipt),'DELETE',undefined,undefined,ASKED),
  /** `views` are those of the preview that the user wants. */
  importNotes: ({workspace,source,options}:NotesToImport,receipt:string,views:string[]) => post<{result:ImportResult}>('notes/import',{workspace,...source,...options,receipt,views}),
  /** What solumd reads from Notion itself. The token goes along once, and no answer has it. */
  notionReading: async() => (await request<{reading:NotionReadingState|null}>('notes/notion')).reading,
  readNotion: async(workspace:string,token:string,everyComment:boolean) => (await post<{reading:NotionReadingState}>('notes/notion',{workspace,token,everyComment})).reading,
  /** Stops it, or throws away what it has read. */
  stopNotion: async(which:string) => (await request<{reading:NotionReadingState|null}>('notes/notion/'+id(which),'DELETE')).reading,
  /** Into a new folder on this computer, or as a zip. */
  exportNotes: (workspace:string,what:{ids?:string[]; records:boolean; memory:boolean; folder?:string}) =>
    post<Omit<ExportedNotes,'files'>&{folder?:string; zipBase64?:string; download?:HeldFile}>('notes/export',{workspace,...what,...(usesManagedDaemon()&&{hold:true})}),
  /** What an export of everything would have now. */
  exportPlan: async() => (await request<{plan:ExportPlan}>('export/plan')).plan,
  /** The one that runs, or the last one since solumd started. */
  exportState: async() => (await request<{export:ExportState|null}>('export')).export,
  /** `copy` has the folders elsewhere that the user has ticked, exactly as the plan named them. */
  startExport: async(what:{workspace:string; folder:string; language:Language; copy:ElsewhereMemory[]}) => (await post<{export:ExportState}>('export',what)).export,
  stopExport: async(which:string) => (await request<{export:ExportState|null}>('export/'+id(which),'DELETE')).export,
  places: () => request<StoredPlaces>('removal'),
  /** Steps for the user. solumd does none of them, and refuses when something is in another place than the list says. */
  planRemoval: async(workspace:string,digest:string,ids:string[]) => (await post<{steps:RemovalStep[]}>('removal/plan',{workspace,digest,ids})).steps,
  /** Takes out exactly what goes in the list with this digest, or nothing. It can start the commands of other programs. */
  takeOutAdded: async(workspace:string,digest:string) => (await request<{taken:TakenEntry[]}>('removal/added','POST',{workspace,digest},undefined,ASKED)).taken,
  backups: () => request<Backups>('backups'),
  recoveryBackups:(signal?:AbortSignal)=>request<RecoveryBackups>('backups','GET',undefined,signal),
  /** The recovery-only choices are intentionally separate from regular
   * BackupPanel; they require a current managed workspace and exact journal
   * seen by the owner. No fallback to browser/local header-only HTTP. */
  recoveryRestore:(choice:RecoveryRestoreChoice)=>{
    if(!usesManagedDaemon()||!verifiedRecoveryJournal(choice.recoveryJournal))return Promise.reject(new Error(translate(initializeI18n().getSnapshot().locale,'Recovery choices are unavailable until the current recovery is verified.')))
    return request<{restore:RestoreStatus;restartRequired:true}>('backups/restore','POST',{workspace:choice.workspace,folder:choice.folder,name:choice.name,digest:choice.digest,recoveryJournal:choice.recoveryJournal,...(choice.passphrase!==undefined&&{passphrase:choice.passphrase}),confirm:true},undefined,ASKED)
  },
  recoveryEmpty:(recoveryJournal:string)=>{
    if(!usesManagedDaemon()||!verifiedRecoveryJournal(recoveryJournal))return Promise.reject(new Error(translate(initializeI18n().getSnapshot().locale,'Recovery choices are unavailable until the current recovery is verified.')))
    return request<{recovery:DatabaseRecovery;restartRequired:true}>('recovery/continue-empty','POST',{recoveryJournal,confirm:true},undefined,ASKED)
  },
  /** Only as the user saw it: encrypted with the passphrase that was set then, or without encryption. */
  createBackup: (encryption?:string) => post<{backup:NewBackup}>('backups',{encryption:encryption??''}),
  sync: () => request<{sync:SyncStatus}>('sync'),
  /** What a yes would mean, without writing anything. Without a folder it is about other kinds in the one where sync is on. */
  lookAtSync: (kinds:SyncKind[],dir?:string) => request<{look:SyncLook}>('sync/look','POST',{kinds,...(dir!==undefined&&{dir})},undefined,ASKED),
  startSync: (wanted:SyncStart) => request<{sync:SyncStatus}>('sync','POST',wanted,undefined,ASKED),
  /** More than before needs `seen` of what was shown. */
  changeSync: (kinds:SyncKind[],seen?:string) => request<{sync:SyncStatus}>('sync','PATCH',{kinds,...(seen&&{seen})},undefined,ASKED),
  syncNow: () => request<{sync:SyncStatus}>('sync/now','POST',{},undefined,ASKED),
  stopSync: (remove:boolean) => request<{sync:SyncStatus}>('sync','DELETE',{remove},undefined,ASKED),
  forgetSyncDevice: (device:string) => request<{sync:SyncStatus}>('sync/devices/'+id(device),'DELETE',undefined,undefined,ASKED),
  /** Only for the two versions that were shown. */
  settleSync: (conflict:number,keep:SyncChoice,seen:string) => request<{sync:SyncStatus}>('sync/conflicts/'+conflict,'POST',{keep,seen},undefined,ASKED),
  /** From now on, for new backups. `seen` is what `Backups` said before. */
  encryptBackups: (passphrase:string,seen?:string) => request<{encryption:string}>('backups/encryption','PUT',{passphrase,seen}),
  stopEncryptingBackups: (seen:string) => request<{encryption:null}>('backups/encryption/'+id(seen),'DELETE'),
  verifyBackup: (name:string) => post<{backup:BackupSummary}>('backups/verify',{name}),
  /** Only the backup that was shown, from the folder and for the workspace that were shown with it. */
  restoreBackup: ({workspace,folder}:Backups,{name,digest}:BackupSummary,passphrase?:string) => post<{restore:RestoreStatus}>('backups/restore',{workspace,folder,name,digest,passphrase,confirm:true}),
  /** Also forgets the note about the last one. */
  cancelRestore: (restore:string) => request<{restore:null}>('backups/restore/'+id(restore),'DELETE'),
  doctor: (signal?:AbortSignal) => request<{report:DoctorReport;programs?:ProgramView[]}>('doctor','GET',undefined,signal,ASKED),
  /** What is on this computer and what can leave it, in counts and switches. It looks for the commands of models. */
  privacyOverview: (signal?:AbortSignal) => request<{summary:PrivacySummary}>('privacy-overview','GET',undefined,signal,ASKED),
  /** The exact allowlisted telemetry preview and gate. Local only: this build sends nothing. */
  telemetry: (signal?:AbortSignal) => request<TelemetryPreview>('telemetry','GET',undefined,signal),
  /** Gives or revokes the explicit local consent to the field list; a yes needs its version. */
  saveTelemetryConsent: (choice:TelemetryChoice,signal?:AbortSignal) => request<TelemetryPreview>('telemetry/consent','PUT',choice,signal,ASKED),
  /** Replaces the random install ID while sharing is on. */
  resetTelemetryInstallId: (signal?:AbortSignal) => request<TelemetryPreview>('telemetry/install-id/reset','POST',{},signal,ASKED),
  /** A text with these parts, made for the user to read. Nothing of it is kept or sent. It starts programs, as `doctor` does. */
  /** That something in the window failed: the class of the error and its place in the code. Never the message, and of no workspace. */
  noteFault: (kind:string,place:string) => request<unknown>('recovery/errors','POST',{kind,place},undefined,ASKED),
  problemReport: (description:string,parts:readonly ReportPart[],signal?:AbortSignal) => request<{report:string}>('problem-report','POST',{description,parts},signal,ASKED),
  googleAccounts:(signal?:AbortSignal)=>googleAccountRequest<{accounts:GoogleAccountDto[]}>(googleAccountsPath,'GET',undefined,signal),
  createGoogleAccount:(clientId:string,clientSecret?:string,signal?:AbortSignal)=>googleAccountRequest<{account:GoogleAccountDto}>(googleAccountsPath,'POST',{clientId,...(clientSecret&&{clientSecret})},signal),
  saveGoogleAccountClient:(accountId:string,clientId:string,clientSecret?:string,signal?:AbortSignal)=>googleAccountRequest<{account:GoogleAccountDto}>(googleAccountPath(accountId)+'/client','PUT',{clientId,...(clientSecret&&{clientSecret})},signal),
  connectGoogleAccountRead:(accountId:string,serviceId:string,signal?:AbortSignal)=>googleAccountRequest<{account:GoogleAccountDto;signIn:GoogleAccountSignInDto}>(googleAccountPath(accountId)+'/connect','POST',{serviceId,capabilities:['read']},signal),
  disableGoogleAccountRead:(accountId:string,serviceId:string,signal?:AbortSignal)=>googleAccountRequest<{account:GoogleAccountDto}>(googleAccountPath(accountId)+'/services/'+id(serviceId)+'/capabilities','POST',{capability:'read',enabled:false},signal),
  letHomeLookInGoogle:(accountId:string,service:GoogleHomeService,on:boolean,signal?:AbortSignal)=>googleAccountRequest<{account:GoogleAccountDto}>(googleAccountPath(accountId)+'/services/'+id(service)+'/home','POST',{on},signal),
  googleDriveFiles:(accountId:string,signal?:AbortSignal)=>googleAccountRequest<unknown>(googleAccountPath(accountId)+'/drive/picked','GET',undefined,signal),
  pickInGoogleDrive:(accountId:string,signal?:AbortSignal)=>googleAccountRequest<{accountId:string;address:string;until:string}>(googleAccountPath(accountId)+'/drive/pick','POST',{},signal),
  forgetGoogleDriveFile:(accountId:string,fileId:string,signal?:AbortSignal)=>googleAccountRequest<unknown>(googleAccountPath(accountId)+'/drive/picked/'+id(fileId),'DELETE',undefined,signal),
  /** That Solum itself may change events or tasks there. Google asks for it by itself, and no agent gets it. */
  askGoogleForChanges:(accountId:string,serviceId:'calendar'|'tasks',signal?:AbortSignal)=>googleAccountRequest<{account:GoogleAccountDto;signIn:GoogleAccountSignInDto}>(googleAccountPath(accountId)+'/connect','POST',{serviceId,capabilities:['write']},signal),
  endGoogleChanges:(accountId:string,serviceId:'calendar'|'tasks',signal?:AbortSignal)=>googleAccountRequest<{account:GoogleAccountDto}>(googleAccountPath(accountId)+'/services/'+id(serviceId)+'/capabilities','POST',{capability:'write',enabled:false},signal),
  disconnectGoogleAccount:(accountId:string,signal?:AbortSignal)=>googleAccountRequest<{account:GoogleAccountDto;revoked:boolean}>(googleAccountPath(accountId)+'/disconnect','POST',{},signal),
  googleAccountGrants:(accountId:string,signal?:AbortSignal)=>googleAccountRequest<{grants:GoogleAccountGrantDto[]}>(googleAccountPath(accountId)+'/grants','GET',undefined,signal),
  grantGoogleAccountRead:(accountId:string,input:GoogleAccountGrantInput,signal?:AbortSignal)=>googleAccountRequest<{grant:GoogleAccountGrantDto;grants:GoogleAccountGrantDto[]}>(googleAccountPath(accountId)+'/grants','POST',{connectorId:'google',capabilities:['read'],agentId:input.agentId,serviceId:input.serviceId,scopes:input.scopes,ttlMs:input.ttlMs},signal),
  changeGoogleAccountGrant:(accountId:string,grantId:string,action:'enable'|'disable'|'revoke',signal?:AbortSignal)=>googleAccountRequest<{changed:boolean;grants:GoogleAccountGrantDto[]}>(googleAccountPath(accountId)+'/grants/'+id(grantId),'POST',{action},signal),

  openDesktopLink:(address:string,language:string)=>desktopAction<boolean>('desktop_open_link',{address,language}),
  saveDesktopFile:(name:string,contentBase64:()=>Promise<string>,language:string)=>desktopAction<string|null>('desktop_save_file',async()=>({name,contentBase64:await contentBase64(),language})),
  /** One that solumd holds. The app takes it from there, so nothing of it comes through here. */
  saveHeldFile:(name:string,download:string,language:string)=>desktopAction<string|null>('desktop_save_held',{name,download,language}),
  /** The brief of this morning as things are now. Null when there is none for today. */
  brief: async () => (await request<{brief:Brief|null}>('brief')).brief,
  dropFromBrief: (item:string) => post<{dropped:true}>('brief/drop',{item}),
  notices: () => request<NoticeList>('notices'),
  seeNotices: (ids:string[]) => post<NoticeList>('notices/seen',{ids}),
  /** Answers when the keychain has, which can take as long as the person needs to unlock it. */
  askKeychainAgain: () => request<NoticeList&{answered:boolean}>('passwords/try-again','POST',{},undefined,ASKED),
  recovery: () => request<{recovery:RecoveryState}>('recovery'),
  setSafeMode: (on:boolean) => request<{recovery:RecoveryState}>('recovery/safe-mode','PUT',{on}),
  seeStop: (id:string,as:'told'|'closed') => request<{recovery:RecoveryState}>('recovery/stop','PUT',{id,as}),
  clearCrashLog: () => request<{recovery:RecoveryState}>('recovery/crashes','DELETE'),
  usage: (signal?: AbortSignal) => request<UsageReport>('usage', 'GET', undefined, signal),
  subscriptionQuotas: (signal?:AbortSignal, automatic=false) => request<QuotaStatus[]>('usage/subscription-quotas','POST',automatic?{automatic:true}:{},signal,ASKED),
  sent: (filter:SentFilter,before?:number) => request<{entries:SentEntry[];next?:number;names:string[]}>('sent?'+sentQuery(filter,before!==undefined&&{before:String(before)})),
  /** Nothing is sent or kept. */
  tryPrivateMode: (text:string) => request<{text:string;counts:Partial<Record<HiddenKind,number>>}>('private-mode/try','POST',{text}),
  sentText: (entry:string) => request<{text:Record<string,unknown>|null}>('sent/'+id(entry)+'/text'),
  exportSent: (format:'json'|'csv',filter:SentFilter) => request<{content?:string;download?:HeldFile}>('sent/export?'+sentQuery(filter,{format,...(usesManagedDaemon()&&{hold:'1'})})),
  deleteSent: () => request<{removed:number}>('sent','DELETE'),
  googleStatus: (signal?:AbortSignal)=>request<GoogleStatusView>('connectors/google/status','GET',undefined,signal),
  googleSetup: async (signal?:AbortSignal)=>googleSetupOf(await request<GoogleConnectorResponse>('connectors','GET',undefined,signal)),
  saveInitialGoogleClient: async (clientId:string,clientSecret?:string)=>googleSetupOf(await request<GoogleConnectorResponse>('connectors/google/client','PUT',{clientId,...(clientSecret&&{clientSecret}),initialOnly:true},undefined,ASKED)),
  connectGoogleRead: async (serviceId:string)=> (await request<{signIn:GoogleSignIn}>('connectors/google/connect','POST',{serviceId,capabilities:['read']},undefined,ASKED)).signIn,
  disableGoogleRead: async (serviceId:string)=>googleSetupOf(await request<GoogleConnectorResponse>('connectors/google/services/'+id(serviceId)+'/capabilities','POST',{capability:'read',enabled:false},undefined,ASKED)),
  disconnectGoogle: ()=>request<{revoked:boolean}>('connectors/google/disconnect','POST',{},undefined,ASKED),
  cliProbeHistory: (signal?:AbortSignal) => request<{entries:CliProbeHistoryEntry[];limit:number}>('cli-permissions/probes','GET',undefined,signal),
  probeCliCapability: (agentId:CliPermissionCli,signal?:AbortSignal) => request<{results:CliCapabilityResult[]}>('cli-permissions/probe','POST',{agentId},signal,ASKED),
  /** Each run with Bypass permissions, newest first. Only its beginning, its end and how it ended. */
  cliBypassRuns: (cli:CliPermissionCli,before?:number) => request<{entries:CliBypassAuditEntry[];nextBefore?:number}>('cli-permissions/audit?limit=10&cli='+cli+(before===undefined?'':'&before='+before)),
  cliPermissions: (signal?:AbortSignal) => request<{clis:{cli:CliPermissionCli;preset:CliPermissionPreset}[]}>('cli-permissions','GET',undefined,signal),
  setCliPreset: (cli:CliPermissionCli,preset:'manual'|'auto') => request<{preset:CliPermissionPreset}>('cli-permissions/'+cli+'/preset','PUT',{preset},undefined,ASKED),
  /** With exactly what the warning has shown. */
  acceptCliBypass: (cli:CliPermissionCli,yes:{cliVersion:string;capabilityFingerprint:string;termsVersion:number;affirmative:true}) => request<{consent:object}>('cli-permissions/'+cli+'/accept-bypass','POST',yes,undefined,ASKED),
  localModels: () => request<{local:LocalModels;downloads:ModelDownload[]}>('local-models'),
  /** What a computer without a speech recognition of its own needs for a transcript. `null` where the system does it. */
  speechSetup: async() => (await request<{setup:SpeechSetup|null}>('speech/setup','GET',undefined,undefined,ASKED)).setup,
  /** The path and the file that are shown beside the button. */
  useSpeechProgram: async(path:string,digest:string) => (await request<{setup:SpeechSetup}>('speech/program','POST',{path,digest},undefined,ASKED)).setup,
  forgetSpeechProgram: async() => (await request<{setup:SpeechSetup}>('speech/program','DELETE',undefined,undefined,ASKED)).setup,
  /** `bytes` is the size on the button. */
  getSpeechModel: async(model:string,bytes:number) => (await request<{setup:SpeechSetup}>('speech/models','POST',{model,bytes},undefined,ASKED)).setup,
  stopSpeechModel: async() => (await request<{setup:SpeechSetup}>('speech/models/stop','POST',{},undefined,ASKED)).setup,
  removeSpeechModel: async(model:string) => (await request<{setup:SpeechSetup}>('speech/models/'+id(model),'DELETE',undefined,undefined,ASKED)).setup,
  localModelReferences: async (model: string) => (await request<{ references: ModelReferenceSummary }>('models/local/'+id(model)+'/references')).references,
  /** What solumd knows of newer versions of Solum. Asks nobody. */
  updates: () => request<UpdateView>('updates'),
  /** Asks the place for updates that is part of this build. */
  checkUpdates: () => request<UpdateView>('updates/check','POST',{},undefined,ASKED),
  getUpdate: (version:string) => request<UpdateView>('updates/download','POST',{version},undefined,ASKED),
  stopUpdate: () => request<UpdateView>('updates/download','DELETE',undefined,undefined,ASKED),
  /** The slow part before an install, with a backup. `waits` when something is running. */
  prepareUpdate: (version:string,microphone:boolean,withoutBackup:boolean) => request<{waits:InstallBlocker[]}|{needsBackupFolder:true}|{ready:ReadyUpdate}>('updates/prepare','POST',{version,microphone,withoutBackup},undefined,ASKED),
  /** The last question before Solum closes. */
  goUpdate: async(version:string,microphone:boolean) => (await request<{waits:InstallBlocker[]}>('updates/go','POST',{version,microphone},undefined,ASKED)).waits,
  /** What is running now, before the way back to an earlier version. */
  updateWaits: async(microphone:boolean) => (await request<{waits:InstallBlocker[]}>('updates/waits','POST',{microphone})).waits,
  seenUpdate: () => request<UpdateView>('updates/seen','POST',{},undefined,ASKED),
  modelDownloads: async() => (await request<{downloads:ModelDownload[]}>('local-models/downloads')).downloads,
  /** `host` is the other server that the user has allowed for this name. */
  getModel: async(model:string,host:string|undefined,preview:{endpoint:string;generation:string;allowInitialPull:true}) => (await request<{download:ModelDownload}>('local-models/downloads','POST',{model,host,...preview},undefined,ASKED)).download,
  goOnWithModel: async(which:string,bytes:number|null|undefined,revision:string) => (await request<{download:ModelDownload}>('local-models/downloads/'+id(which)+'/go-on','POST',{bytes,revision},undefined,ASKED)).download,
  stopModel: async(which:string,revision:string) => (await request<{download:ModelDownload}>('local-models/downloads/'+id(which)+'/stop','POST',{revision},undefined,ASKED)).download,
  forgetModel: async(which:string,revision:string) => (await request<{downloads:ModelDownload[]}>('local-models/downloads/'+id(which),'DELETE',{revision},undefined,ASKED)).downloads,
  /** With what the user has seen of it, so that nothing else is removed. */
  removeModel: async({name,digest,sizeBytes}:LocalModel,preview:{endpoint:string;generation:string}) => (await request<{local:LocalModels}>('local-models/remove','POST',{model:name,digest,sizeBytes,...preview},undefined,ASKED)).local,
  /** The user's own keys for the APIs of model companies. A key goes out once with `saveModelKey`, and no answer ever has one. */
  /** It starts each AI program on this computer for its version. */
  programs: async(signal?:AbortSignal) => (await request<{programs:ProgramView[]}>('programs','GET',undefined,signal,ASKED)).programs,
  /** One of the found paths, or null for the first one that is found. */
  chooseProgram: async(command:string,path:string|null) => (await request<{programs:ProgramView[]}>('programs/'+id(command),'PUT',{path},undefined,ASKED)).programs,
  modelKeys: async() => (await request<{keys:ApiKeyInfo[]}>('model-keys')).keys,
  addModelKey: async(vendor:ApiVendorId,name:string,key:string,agreed:string) => (await request<{keys:ApiKeyInfo[]}>('model-keys','POST',{vendor,name,key,agreed},undefined,ASKED)).keys,
  saveModelKey: async(slot:string,key:string,agreed:string) => (await request<{keys:ApiKeyInfo[]}>('model-keys/'+id(slot),'PUT',{key,agreed},undefined,ASKED)).keys,
  removeModelKey: async(slot:string) => (await request<{keys:ApiKeyInfo[]}>('model-keys/'+id(slot),'DELETE',undefined,undefined,ASKED)).keys,
  checkModelKey: async(slot:string) => (await request<{keys:ApiKeyInfo[]}>('model-keys/'+id(slot)+'/check','POST',{},undefined,ASKED)).keys,
  chooseKeyModels: async(slot:string,models:string[]) => (await request<{keys:ApiKeyInfo[]}>('model-keys/'+id(slot)+'/models','PUT',{models},undefined,ASKED)).keys,
  signIn: (model: string) => request<SignInCheck>('models/'+id(model)+'/sign-in','GET',undefined,undefined,ASKED),
  /** New-model suggestions (#527). The summary is a non-consuming count for a badge: a poll never swallows a notice. */
  modelSuggestionsSummary: (signal?:AbortSignal) => request<ModelSuggestionSummaryAnswer>('models/suggestions/summary','GET',undefined,signal),
  /** Runs a check and records the snapshot of this workspace, so what it announces is not announced again. Nothing is switched. */
  modelSuggestions: (signal?:AbortSignal) => request<ModelSuggestionsAnswer>('models/suggestions','GET',undefined,signal,ASKED),
  /** What the user ignored, dismissed or snoozed. A plain store read: no provider is checked and nothing is written. */
  modelSuggestionState: (signal?:AbortSignal) => request<ModelSuggestionStateView>('models/suggestions/state','GET',undefined,signal),
  /** Ignore this model: never ask about the same provider, model and version/capability again. */
  /** Puts the model where `change` says, which is what the user has seen. Refused when something else stands there by now. */
  /** Makes it one that Home may ask, and changes no setting. */
  tryModelSuggestion: (suggestion: ModelSuggestionDecision) => request<{modelId:string}>('models/suggestions/try','POST',modelDecision(suggestion),undefined,ASKED),
  useModelSuggestion: (suggestion: ModelSuggestionDecision, change: ModelSwitch) => request<{settings:SolumSettings}>('models/suggestions/use','POST',{...modelDecision(suggestion),...change},undefined,ASKED),
  ignoreModelSuggestion: (suggestion: ModelSuggestionDecision) => request<{state:ModelUpdateState}>('models/suggestions/ignore','POST',modelDecision(suggestion),undefined,ASKED),
  /** Dismiss this notice; the same version/capability stays quiet. */
  dismissModelSuggestion: (suggestion: ModelSuggestionDecision) => request<{state:ModelUpdateState}>('models/suggestions/dismiss','POST',modelDecision(suggestion),undefined,ASKED),
  /** Dismiss exactly the suggestions listed (at most 200), in one atomic write. */
  dismissAllModelSuggestions: (suggestions: readonly ModelSuggestionDecision[]) => request<{dismissed:number;state:ModelUpdateState}>('models/suggestions/dismiss-all','POST',{suggestions:suggestions.map(modelDecision)},undefined,ASKED),
  /** Ask again after `until` (ISO time); without it solumd snoozes for 7 days. */
  snoozeModelSuggestion: (suggestion: ModelSuggestionDecision, until?:string) => request<{state:ModelUpdateState}>('models/suggestions/snooze','POST',{...modelDecision(suggestion),...(until!==undefined&&{until})},undefined,ASKED),
  /** Show again: clears the ignore, dismiss or snooze decision for this provider and model. */
  unignoreModelSuggestion: (model: {provider:string;modelId:string}) => request<{reopened:boolean;state:ModelUpdateState}>('models/suggestions/unignore','POST',{provider:model.provider,modelId:model.modelId},undefined,ASKED),
  /** Suppresses only new-model notices for this provider. Does not disable the provider or change routing. */
  muteModelNotices: (provider:string, signal?:AbortSignal) => request<{state:ModelUpdateState}>('models/providers/'+id(provider)+'/mute','POST',undefined,signal,ASKED),
  /** Resumes noticing future model changes; the previously recorded models remain quiet. */
  resumeModelNotices: (provider:string, signal?:AbortSignal) => request<{state:ModelUpdateState}>('models/providers/'+id(provider)+'/mute','DELETE',undefined,signal,ASKED),
  /** Looks for installed CLIs. Does not ask whether they are signed in. */
  onboarding: (signal?:AbortSignal) => request<{connections:OnboardingConnections}>('onboarding','GET',undefined,signal),
  aiAccounts: (signal?:AbortSignal) => request<{programs:AiAccountsOf[];oneLogin:AiOneLogin[]}>('ai-accounts','GET',undefined,signal,ASKED),
  addAiAccount: (program:string,name:string) => request<{added:string;programs:AiAccountsOf[]}>('ai-accounts','POST',{program,name},undefined,ASKED),
  renameAiAccount: async (account:string,name:string) => (await request<{programs:AiAccountsOf[]}>('ai-accounts/'+id(account),'PATCH',{name},undefined,ASKED)).programs,
  chooseAiAccount: async (account:string) => (await request<{programs:AiAccountsOf[]}>('ai-accounts/choice','POST',{account},undefined,ASKED)).programs,
  aiAccountStatus: async (account:string,signal?:AbortSignal) => (await request<{status:AccountStatus}>('ai-accounts/'+id(account)+'/status','POST',{},signal,ASKED)).status,
  signInAiAccount: (account:string) => request<{install:AiInstallState}>('ai-accounts/'+id(account)+'/sign-in','POST',{},undefined,ASKED),
  removeAiAccount: (account:string) => request<{signedOut:boolean;programs:AiAccountsOf[]}>('ai-accounts/'+id(account),'DELETE',undefined,undefined,ASKED),
  installState: (signal?:AbortSignal) => request<{install:AiInstallState|null}>('onboarding/install','GET',undefined,signal,ASKED),
  installAi: (ai:string) => request<{install:AiInstallState}>('onboarding/install','POST',{id:ai},undefined,ASKED),
  /** Opens the maker's page in the browser, through the program itself. */
  signInAi: (ai:string,after?:string) => request<{install:AiInstallState}>('onboarding/install/sign-in','POST',{id:ai,...(after&&{after})},undefined,ASKED),
  stopInstall: () => request<{install:AiInstallState|null}>('onboarding/install/stop','POST',{},undefined,ASKED),
  onboardingSignIn: (signal?:AbortSignal) => request<{connections:OnboardingConnections}>('onboarding/sign-in','GET',undefined,signal,ASKED),
  checkMcp: (endpoint: string) => post<{check: McpServerCheck}>('agents/check', {endpoint}),
  updateSettings: (patch: SettingsPatch) => request<{settings: SolumSettings}>('settings', 'PATCH', patch),
  /** Answers the line about the defaults of today: take one over, keep the old one, or close it (#939). */
  answerFirstDayDefaults: (body: {accept?: string; keep?: string; close?: boolean}) => post<{settings: SolumSettings; defaultsNotice?: FirstDayDefaultsNotice}>('settings/first-day-defaults', body),
  resetSettings: (section?: SettingsSection, keys?: string[]) => post<{settings: SolumSettings}>('settings/reset', section ? {section,keys} : {}),
  bootstrap: async(previous?:Bootstrap,resume=false):Promise<Bootstrap>=>{
    type PartialRecords=Omit<Bootstrap,'records'|'captures'>&{recordsUnchanged:true}
    const validSlice=(value:unknown):value is Pick<Bootstrap,'workspaceKey'|'records'|'captures'>=>{
      if(!value||typeof value!=='object')return false
      const {workspaceKey,records,captures}=value as Partial<Bootstrap>
      return typeof workspaceKey==='string'&&workspaceKey.length>0&&Array.isArray(records)&&!!captures
        &&Number.isSafeInteger(captures.total)&&Number.isSafeInteger(captures.listed)&&captures.total>=0&&captures.listed>=0&&captures.listed<=captures.total
    }
    const offered=validSlice(previous)?revisionOf(previous.recordsRevision):undefined
    const resumeRevision=resume&&offered?revisionOf(previous?.resumeRevision):undefined
    const generation=usesManagedDaemon()?managedDaemonGeneration():undefined
    const load=async(path:string)=>{
      const found=await request<Bootstrap|WaitingRecovery|PartialRecords>(path,'GET',undefined,AbortSignal.timeout(12000))
      if(found&&typeof found==='object'&&'recoveryOnly' in found&&found.recoveryOnly===true)throw new RecoveryNeeded(waitingRecovery(found))
      if(!found||typeof found!=='object'||Array.isArray(found))throw new Error('Unexpected workspace response')
      return found as Bootstrap|PartialRecords|ResumeReply
    }
    const params=offered?new URLSearchParams({recordsRevision:offered,...(resumeRevision&&{resumeRevision})}):undefined
    let found=await load(params?'bootstrap?'+params:'bootstrap')
    if('resumeFrom' in found){
      if(generation!==undefined)requireManagedGeneration(generation)
      const next=resumeRevision&&previous&&resumeBootstrap(previous,found)
      if(next)return next
      found=await load('bootstrap')
      if('resumeFrom' in found||'recordsUnchanged' in found)throw new Error('Unexpected conditional workspace response')
    }
    if('recordsUnchanged' in found){
      if(offered&&previous&&found.workspaceKey===previous.workspaceKey&&found.recordsRevision===offered&&found.recordsUnchanged===true&&!Object.hasOwn(found,'records')&&!Object.hasOwn(found,'captures')){
        const {recordsUnchanged:_,...fresh}=found
        return {...fresh,records:previous.records,captures:previous.captures}
      }
      // A missing/mismatched cache must never render an empty or foreign list.
      if(generation!==undefined)requireManagedGeneration(generation)
      found=await load('bootstrap')
      if('resumeFrom' in found||'recordsUnchanged' in found)throw new Error('Unexpected conditional workspace response')
    }
    if(!validSlice(found))throw new Error('Unexpected workspace record response')
    return found
  },
  timelineContext:(signal?:AbortSignal)=>request<{workspaceKey:string;appearance:SolumSettings['appearance'];language:SolumSettings['general']['language'];shortcut:string;identity:Pick<SolumSettings['general'],'assistantName'|'assistantIcon'>;homeLocalOnly:boolean;defaultModel:string;pictureOutside:PictureOutsideChoice;/** What speaking a question about the screen needs (#954), and nothing else of the settings. */voice:{language:SolumSettings['general']['voiceLanguage'];elsewhere:boolean;sendOnRelease:boolean;privateMode:boolean;speaksHere:boolean;incognito:boolean}}>('timeline/context','GET',undefined,signal),
  activity: (signal?:AbortSignal) => request<LiveActivity>('activity','GET',undefined,signal),
  security: (signal:AbortSignal) => request<Pick<Bootstrap,'audit'|'exclusionRules'>>('security','GET',undefined,signal),
  homeModelChoices: (signal?:AbortSignal) => request<{workspaceKey:string;defaultModel:string;defaultEffort?:Effort|'auto';models:Bootstrap['models']}>('home/models','GET',undefined,signal,ASKED),
  /** Without a part, all of it, which can be years. */
  homeConversation: (part?:ChatPart,signal?:AbortSignal) => request<HomeConversationState>('home/conversation'+(part?'?'+new URLSearchParams(Object.entries(part).flatMap(([name,value]):[string,string][]=>value===undefined?[]:[[name,String(value)]])):''),'GET',undefined,signal,ASKED),
  saveHomeDraft: (value:string,onDevice:boolean,attachmentIds:string[],expectedRevision:number,selection?:{modelId?:string;effort?:Effort},/** Left out, it stays as it is. */ privateMode?:boolean) => request<{draft:HomeDraft}>('home/draft','PATCH',{value,onDevice,attachmentIds,expectedRevision,privateMode,...(selection&&Object.hasOwn(selection,"modelId")&&{modelId:selection.modelId??null}),...(selection&&Object.hasOwn(selection,"effort")&&{effort:selection.effort??null})},undefined,ASKED),
  setHomePrivateMode: (on:boolean) => request<{privateMode:boolean}>('home/private-mode','PUT',{on},undefined,ASKED),
  previewTaskAccess: (signal?:AbortSignal) => request<{available:false}|{available:true;scopeDigest:string;maxWorkers:number;/** The programs and accounts that a Task can go to, by name. */recipients:string[]}>('task-runs/access','GET',undefined,signal,ASKED),
  askHome: (body:{message:string;taskAccess?:{scopeDigest:string};modelId?:string;effort?:Effort;attachmentIds:string[];onDevice?:boolean;privateMode?:boolean;web?:string;tools?:string;toolsGrant?:string;/** The widget that the message changes. */widget?:string;localSearchSessionId?:string;/** Asked from the small Quick Ask window: its answer gets no personal touch (#952). */quick?:boolean;expectedRevision:number}) => request<Reply|Waiting|Queued|Next>('home/ask','POST',body,undefined,ASKED),
  /** All three are refused with 409 once the message has gone out. */
  changeHomeNext: (next:string,message:string,expectedRevision:number) => request<unknown>('home/next/'+id(next),'PUT',{message,expectedRevision},undefined,ASKED),
  takeBackHomeNext: (next:string) => request<unknown>('home/next/'+id(next),'DELETE',undefined,undefined,ASKED),
  sendHomeNext: (next:string) => request<unknown>('home/next/'+id(next)+'/send','POST',{},undefined,ASKED),
  /** Waits until there is more than `after`, for 20 seconds at most. */
  homeLive: (turn:string,after:number,signal?:AbortSignal) => request<HomeLive>('home/live?'+new URLSearchParams({turn,after:String(after)}),'GET',undefined,signal,ASKED),
  taskRun: (runId:string,signal?:AbortSignal) => request<{run:import('../../../packages/core/src/scheduler/taskAdmission').TaskAdmission;dispatch:import('../../../packages/core/src/scheduler/taskDispatch').DispatchSnapshot;start:'not_started'|'running'|'finished';/** Solum stopped while it ran. */interrupted?:true;/** A part of it did not come back, and the user can have that run again. */again?:true;/** While it runs. */startedAt?:string;answer?:TaskAnswerView;/** Why it cannot start now. */startBlocker?:SolumText;/** What the message and the projects of the Task say. */limits:ProjectRules&{projects:string[]};workerSummary:{planned:number;notStarted:number;queued:number;claimed:number;sending:number;succeeded:number;failed:number;held:number;cancelled:number}}>('task-runs/'+id(runId),'GET',undefined,signal,ASKED),
  recordWork: async (key:string,signal?:AbortSignal) => (await request<{work:RecordWork}>('task-runs/for/'+id(key),'GET',undefined,signal,ASKED)).work,
  /** Who could do it. Looking starts nothing. */
  recordPlan: async (key:string,signal?:AbortSignal) => (await request<{plan:StartPlan}>('task-runs/for/'+id(key)+'/plan','GET',undefined,signal,ASKED)).plan,
  /** Without a choice it goes to the first one of the plan. */
  startRecord: async (key:string,to:{model?:string;agent?:string}={}) => (await request<{work:RecordWork}>('task-runs/for/'+id(key)+'/start','POST',to,undefined,ASKED)).work,
  /** One that waits: put down by a job, or what stood in its way is over. */
  startTaskRun: (runId:string) => request<unknown>('task-runs/'+id(runId)+'/start','POST',{},undefined,ASKED),
  /** Only what has not come back. Who has returned a result is not asked again. */
  runTaskAgain: (runId:string) => request<unknown>('task-runs/'+id(runId)+'/again','POST',{},undefined,ASKED),
  cancelTaskRun: (runId:string) => request<unknown>('task-runs/'+id(runId)+'/cancel','POST',{},undefined,ASKED),
  /** `where` belongs to a question about where the user is, or about a picture of the screen going to a model elsewhere (#520). */
  decideHomeCall: (call:string,approved:boolean,always?:AlwaysAllow,where?:{position:Position;text:string}|{nowhere:Nowhere}|{pictureChoice:PictureConsentAnswer}) => request<Reply|Waiting>('home/calls/'+id(call),'POST',{approved,...(always&&{always:true,...always}),...where},undefined,ASKED),
  dropHomeCall: (call:string) => request<{dropped:boolean}>('home/calls/'+id(call),'DELETE',undefined,undefined,ASKED),
  /** One picture of the screen as it is, to draw on, also while recording is off (#954). `at` is a point on the display that is meant. Nothing is stored; the id names it in memory. */
  freezeScreen: (ask:boolean,at?:ScreenPoint) => request<{freeze:FreezeAnswer}>('capture/freeze','POST',{ask,...(at&&{at})},undefined,ASKED),
  /** Forgets it at once when it was closed without a question. */
  releaseFreeze: (frozenId:string) => request<{released:boolean}>('capture/freeze/'+id(frozenId),'DELETE',undefined,undefined,ASKED),
  /** The text of a moment of the timeline as a file for the shared draft. With a mark, the text says where it is and the part of the picture comes too, with the whole screen beside it when it could be cut out (#954). */
  homeMoment: (captureId:string,mark?:Mark) => request<{attachment:AttachmentMeta;picture?:AttachmentMeta;whole?:AttachmentMeta}>('home/moment','POST',{id:captureId,...mark},undefined,ASKED),
  cancelHome: (activeId:string) => request<{active?:HomeActive}>('home/cancel','POST',{id:activeId},undefined,ASKED),
  previewHomeReset: () => request<{token:string;conversations:number;imported:number;turns:number;queued:number;files:number}>('home/reset','POST',{},undefined,ASKED),
  confirmHomeReset: (confirmToken:string) => request<{cleared:boolean;state:HomeConversationState}>('home/reset','POST',{confirmToken},undefined,ASKED),
  /** Without a model, solumd uses the default of the workspace as it is at that moment. */
  /** Without a conversation, solumd starts one. Otherwise its earlier messages go along. */
  chat: (message:string,modelId:string|undefined,attachmentIds:string[],onDevice=false,conversationId?:string,/** The models that may search the web for it, and use the tools of the user. */ web?:string,tools?:string,/** The tools that were on when the user said so. */ toolsGrant?:string,localSearchSessionId?:string,effort?:Effort) =>
    localSearchSessionId!==undefined ? request<Reply|Waiting|Queued>('chat','POST',{message,modelId,attachmentIds,onDevice,conversationId,web,tools,toolsGrant,localSearchSessionId,effort},undefined,ASKED)
      : post<Reply|Waiting|Queued>('chat',{message,modelId,attachmentIds,onDevice,conversationId,web,tools,toolsGrant,effort}),
  /** A "Use once" for a model whose terms say that what is sent to it may learn: the next request to it may go out without a stored yes. Kept in memory of solumd only. */
  allowLearnOnce: (modelId:string) => post<{allowed:boolean}>('models/learn-once',{modelId}),
  /** With `always`, the tool of this call needs no question from now on. `warned` says that the user has read what that means for one that acts, and `covers` what they chose there. */
  decideCall: (call:string,approved:boolean,always?:AlwaysAllow) => post<Reply|Waiting>('chat/calls/'+id(call),{approved,...(always&&{always:true,...always})}),
  decideTurnCall: (call:string,approved:boolean,signal?:AbortSignal,always?:AlwaysAllow) => request<TurnReply|Waiting>('chat/calls/'+id(call),'POST',{approved,...(always&&{always:true,...always})},signal),
  permissions: () => request<PermissionList>('permissions'),
  permissionLog: (before?:number) => request<{entries:PermissionLogEntry[]; next?:number}>('permissions/log'+(before===undefined?'':'?before='+before)),
  /** Exactly these, as they were shown with their revision. One that has changed since, or could not be taken back, is in `failed`. */
  takeBackPermissions: (items:{id:string;revision:string}[]) => request<TakenBack>('permissions/revoke','POST',{items},undefined,ASKED),
  agentAsks: () => request<AgentAskList>('agent-asks'),
  /** Counts only for exactly what was shown. A yes does it at once. */
  answerAgentAsk: ({id:ask,digest}:AgentAsk,answer:'once'|'refuse') => request<{done:boolean}&AgentAskList>('agent-asks/'+id(ask),'POST',{answer,digest},undefined,ASKED),
  /** The user has looked at what a stop left unclear, or lets the agent ask again for what nobody answered. */
  clearAgentAsk: (ask:string) => request<AgentAskList>('agent-asks/'+id(ask),'DELETE'),
  dropCall: (call:string) => request<{dropped:boolean}>('chat/calls/'+id(call),'DELETE'),
  extensions: () => request<{state:ExtensionsState}>('extensions'),
  chooseClis: (change:Partial<ExtensionChoices>) => request<{state:ExtensionsState}>('extensions','PATCH',change),
  searchServers: (words:string,signal?:AbortSignal) => request<{drafts:ShownDraft[]}>('extensions/search?'+new URLSearchParams({q:words}),'GET',undefined,signal,ASKED),
  resolveServer: (text:string,signal?:AbortSignal) => request<{draft:ShownDraft}>('extensions/resolve','POST',{text},signal,ASKED),
  previewExtension: (wanted:ExtensionRequest) => request<{preview:ExtensionPreview}>('extensions/preview','POST',{request:wanted},undefined,ASKED),
  /** Only in the memory of solumd. `reads` is whether memory and records may go along. */
  chatIncognito: (ask:{message:string;modelId?:string;attachmentIds:string[];onDevice:boolean;conversationId?:string;web?:string;reads:boolean;effort?:Effort}) => post<Reply>('chat',{...ask,incognito:true}),
  incognito: () => request<{incognito:IncognitoState}>('incognito'),
  /** Also changes `reads` in a session that is on. */
  enterIncognito: (reads:boolean) => request<{incognito:IncognitoState;ended:IncognitoEnded}>('incognito','PUT',{reads}),
  /** `mark` comes with what the user has seen and wants to discard. */
  leaveIncognito: (mark:string) => request<{incognito:IncognitoState;discarded:Discarded}>('incognito','DELETE',{mark}),
  /** `values` are the secrets for the chat of Solum, by name. */
  applyExtension: (wanted:ExtensionRequest,digest:string,values:Record<string,string>) => request<{results:ExtensionResult[]; state:ExtensionsState}>('extensions/apply','POST',{request:wanted,digest,values},undefined,ASKED),
  takeServer: (cli:string,name:string,as:string) => request<{id:string; state:ExtensionsState}>('extensions/take','POST',{cli,name,as},undefined,ASKED),
  releaseExtension: (key:string,target:ExtensionTarget) => request<{state:ExtensionsState}>('extensions/'+id(key)+'/places/'+target,'DELETE'),
  skills: () => request<{state:SkillsState}>('skills'),
  findSkills: (text:string,signal?:AbortSignal) => request<{found:SkillFinds}>('skills/find','POST',{text},signal,ASKED),
  /** Fetches one, for a preview. The answer stands for exactly what was fetched. */
  lookAtSkill: (source:SkillSource) => request<{skill:string}>('skills/look','POST',{source},undefined,ASKED),
  previewSkill: (wanted:SkillRequest) => request<{preview:SkillPreview}>('skills/preview','POST',{request:wanted},undefined,ASKED),
  applySkill: (wanted:SkillRequest,digest:string) => request<{results:SkillResult[]; state:SkillsState}>('skills/apply','POST',{request:wanted,digest},undefined,ASKED),
  /** `null` when there is nothing newer. */
  checkSkill: (key:string) => request<{skill:string|null}>('skills/'+id(key)+'/check','POST',{},undefined,ASKED),
  takeSkill: (path:string) => request<{state:SkillsState}>('skills/take','POST',{path},undefined,ASKED),
  releaseSkill: (key:string,folder:SkillsState['folders'][number]['id']) => request<{state:SkillsState}>('skills/'+id(key)+'/places/'+folder,'DELETE'),
  /** Of an event in a calendar: what there is to know before it is changed. Null for every other record. */
  calendarEvent: (key:string) => request<{event:CalendarEventFacts|null;task?:CalendarTaskFacts|null}>('records/'+id(key)+'/calendar'),
  /** Who may get a message about a change. The calendar is asked at this moment, and a yes sends back `digest`. */
  calendarEventGuests: (key:string) => request<CalendarGuests>('records/'+id(key)+'/calendar/guests','POST',{},undefined,ASKED),
  /** Changes or deletes it here and in its calendar. It answers once the calendar has, or after a while without that. */
  changeCalendarEvent: (key:string,change:{op:'edit'|'delete';scope:RowScope;changes?:UpdateRecordInput;seen?:UpdateRecordInput;guests?:string}) => request<{record:OneDbRecord|null;change:CalendarChangeInfo|null}>('records/'+id(key)+'/calendar','POST',change,undefined,ASKED),
  calendarChangeGuests: (key:string) => request<CalendarGuests>('calendar-changes/'+id(key)+'/guests','POST',{},undefined,ASKED),
  undoCalendarChange: (key:string,guests?:string) => request<{undone:boolean;change:CalendarChangeInfo|null}>('calendar-changes/'+id(key)+'/undo','POST',{...(guests&&{guests})},undefined,ASKED),
  /** `places` are the projects and saved views whose new tasks can have a list of their own. */
  calendars: () => request<{accounts:CalendarAccountInfo[];places?:TaskPlace[];/** Whether Calendar and Reminders of this Mac can be asked. */ mac?:boolean}>('calendars'),
  addCalendar: (account:NewCalendarAccount|{kind:'google';accountId:string}|{kind:'mac'}) => request<{account:CalendarAccountInfo}>('calendars','POST',account,undefined,ASKED),
  changeCalendar: (key:string,change:{enabled:boolean}|({calendar:string}&({chosen:boolean}|{tells:boolean}|EventWritingChange))|({taskList:string}&(TaskListChange|{tells:boolean}))|{address:string}|{password:string}) => request<{account:CalendarAccountInfo}>('calendars/'+id(key),'PATCH',change,undefined,ASKED),
  removeCalendar: (key:string,records:'keep'|'trash') => request<{removed:boolean}>('calendars/'+id(key)+'?records='+records,'DELETE',undefined,undefined,ASKED),
  lookForCalendars: (key:string) => request<{account:CalendarAccountInfo}>('calendars/'+id(key)+'/look','POST',{},undefined,ASKED),
  /** Answers at once, while it reads. */
  syncCalendar: (key:string) => request<{account:CalendarAccountInfo}>('calendars/'+id(key)+'/sync','POST',{},undefined,ASKED),
  /** Where Home may look among the three below. Each has a yes of its own. */
  appleHomeLooks: () => request<{looks:AppleHomeLook[]}>('apple-home'),
  changeAppleHomeLook: (look:AppleHomeLook,on:boolean) => request<{looks:AppleHomeLook[]}>('apple-home','PUT',{look,on},undefined,ASKED),
  /** What Solum knows of the connection to Apple Notes. Notes is asked only by the ones below, each after a press. */
  appleNotes: () => request<{status:AppleNotesStatus}>('apple-notes'),
  appleNotesFolders: (signal?:AbortSignal) => request<{folders:AppleNotesFolder[];status:AppleNotesStatus}>('apple-notes/folders','POST',{},signal,ASKED),
  chooseAppleNotesFolders: (folders:string[]) => request<{status:AppleNotesStatus}>('apple-notes/folders','PUT',{folders},undefined,ASKED),
  searchAppleNotes: (query:string,signal?:AbortSignal) => request<{hits:AppleNotesHits}>('apple-notes/search','POST',{query},signal,ASKED),
  previewAppleNotes: (notes:string[],conflicts:ImportOptions['conflicts'],signal?:AbortSignal) => request<AppleNotesPreview>('apple-notes/preview','POST',{notes,conflicts},signal,ASKED),
  copyAppleNotes: (notes:string[],conflicts:ImportOptions['conflicts'],receipt:string,signal?:AbortSignal) => request<{result:{created:number;updated:number;made:string[]}}>('apple-notes/copy','POST',{notes,conflicts,receipt},signal,ASKED),
  stopAppleNotes: () => request<{status:AppleNotesStatus}>('apple-notes/stop','POST',{},undefined,ASKED),
  disconnectAppleNotes: () => request<{status:AppleNotesStatus}>('apple-notes','DELETE',undefined,undefined,ASKED),
  /** The same for Apple Contacts. What a lookup finds is only in its answer. */
  appleContacts: () => request<{status:AppleContactsStatus}>('apple-contacts'),
  connectAppleContacts: (signal?:AbortSignal) => request<{all:number;status:AppleContactsStatus}>('apple-contacts/connect','POST',{},signal,ASKED),
  searchAppleContacts: (query:string,signal?:AbortSignal) => request<{hits:AppleContactsHits}>('apple-contacts/search','POST',{query},signal,ASKED),
  stopAppleContacts: () => request<{status:AppleContactsStatus}>('apple-contacts/stop','POST',{},undefined,ASKED),
  disconnectAppleContacts: () => request<{status:AppleContactsStatus}>('apple-contacts','DELETE',undefined,undefined,ASKED),
  /** And for Apple Mail. `draftInAppleMail` opens a draft there. Nothing here sends one. */
  appleMail: () => request<{status:AppleMailStatus}>('apple-mail'),
  appleMailboxes: (signal?:AbortSignal) => request<{mailboxes:AppleMailbox[];status:AppleMailStatus}>('apple-mail/mailboxes','POST',{},signal,ASKED),
  chooseAppleMailboxes: (mailboxes:string[]) => request<{status:AppleMailStatus}>('apple-mail/mailboxes','PUT',{mailboxes},undefined,ASKED),
  searchAppleMail: (query:string,signal?:AbortSignal) => request<{hits:AppleMailHits}>('apple-mail/search','POST',{query},signal,ASKED),
  openAppleMail: (mail:number,signal?:AbortSignal) => request<{mail:OpenAppleMail}>('apple-mail/open','POST',{id:mail},signal,ASKED),
  draftInAppleMail: (draft:AppleMailDraft,signal?:AbortSignal) => request<{draft:PutAppleMailDraft}>('apple-mail/draft','POST',draft,signal,ASKED),
  replyInAppleMail: (mail:number,signal?:AbortSignal) => request<{reply:AppleMailReply}>('apple-mail/reply','POST',{id:mail},signal,ASKED),
  stopAppleMail: () => request<{status:AppleMailStatus}>('apple-mail/stop','POST',{},undefined,ASKED),
  disconnectAppleMail: () => request<{status:AppleMailStatus}>('apple-mail','DELETE',undefined,undefined,ASKED),
  /** Whether a model may ask where the user is. Only the window can find that out, see appleLocation.ts. */
  appleLocation: () => request<{status:AppleLocationStatus}>('apple-location'),
  setAppleLocation: (on:boolean,exact:boolean) => request<{status:AppleLocationStatus}>('apple-location','PUT',{on,exact},undefined,ASKED),
  mcpServers: () => request<{servers:McpServerInfo[]; grants:McpGrants}>('mcp/servers'),
  addMcpServer: (server:NewMcpServer) => request<{server:McpServerInfo}>('mcp/servers','POST',server,undefined,ASKED),
  refreshMcpServer: (key:string) => request<{server:McpServerInfo}>('mcp/servers/'+id(key)+'/refresh','POST',{},undefined,ASKED),
  renameMcpServer: (key:string,name:string) => request<{server:McpServerInfo}>('mcp/servers/'+id(key),'PATCH',{name}),
  switchMcpServer: (key:string,enabled:boolean) => request<{server:McpServerInfo}>('mcp/servers/'+id(key),'PATCH',{enabled}),
  allowMcpTool: (key:string,{name,digest}:{name:string;digest:string},mode:McpToolMode) => request<{server:McpServerInfo}>('mcp/servers/'+id(key),'PATCH',{tool:name,digest,mode}),
  /** `included` is what comes with Solum and is not added. */
  appPlugins: () => request<{plugins:AppPluginInfo[]; included?:AppPluginOffer[]; safeMode:boolean}>('app-plugins'),
  /** Reads the folder and runs nothing. */
  previewAppPlugin: (dir:string) => post<{preview:AppPluginPreview}>('app-plugins/preview',{dir}),
  /** Only as it was shown. solumd refuses when a file is another one by now. */
  addAppPlugin: ({dir,digest,look}:AppPluginPreview) => request<{plugin:AppPluginInfo}>('app-plugins','POST',{dir,digest,look},undefined,ASKED),
  switchAppPlugin: (key:string,enabled:boolean) => request<{plugin:AppPluginInfo}>('app-plugins/'+id(key),'PATCH',{enabled},undefined,ASKED),
  allowAppPlugin: (key:string,permission:PluginPermission,allowed:boolean) => request<{plugin:AppPluginInfo}>('app-plugins/'+id(key),'PATCH',{permission,allowed},undefined,ASKED),
  removeAppPlugin: (key:string) => request<{removed:boolean}>('app-plugins/'+id(key),'DELETE'),
  /** The content and the name of the file. The app does not know where it is, and nobody else does. */
  previewPluginImport: (key:string,importer:string,name:string,contentBase64:string) => request<{preview:PluginImportPreview}>('app-plugins/'+id(key)+'/importers/'+id(importer),'POST',{name,contentBase64},undefined,ASKED),
  writePluginImport: (key:string,receipt:string) => request<{plugin:AppPluginInfo}>('app-plugins/'+id(key)+'/import','POST',{receipt},undefined,ASKED),
  undoPluginImport: (key:string) => request<{undone:number;kept:number;plugin:AppPluginInfo}>('app-plugins/'+id(key)+'/import/undo','POST',{},undefined,ASKED),
  exportWithPlugin: (key:string,exporter:string,ids:string[]) => request<{file:PluginExportFile}>('app-plugins/'+id(key)+'/exporters/'+id(exporter),'POST',{ids},undefined,ASKED),
  searchPluginConnector: (key:string,connector:string,query:string) => request<{hits:PluginConnectorHits}>('app-plugins/'+id(key)+'/connectors/'+id(connector)+'/search','POST',{query},undefined,ASKED),
  readPluginConnector: (key:string,connector:string,item:string) => request<{read:{text:string;more:boolean}}>('app-plugins/'+id(key)+'/connectors/'+id(connector)+'/read','POST',{item},undefined,ASKED),
  letHomeLookInPlugin: (key:string,connector:string,on:boolean) => request<{plugin:AppPluginInfo}>('app-plugins/'+id(key)+'/connectors/'+id(connector)+'/home','PUT',{on},undefined,ASKED),
  runPluginCommand: (key:string,command:string) => request<{outcome:{message:string}|{panel:string}|null}>('app-plugins/'+id(key)+'/commands/'+id(command),'POST',{},undefined,ASKED),
  /** With an action, what was pressed or sent in it. */
  openPluginPanel: (key:string,panel:string,action?:{id:string; values:Record<string,string|number|boolean>}) =>
    request<{view:PluginView}>('app-plugins/'+id(key)+'/panels/'+id(panel),'POST',action?{action:action.id,values:action.values}:{},undefined,ASKED),
  removeMcpServer: (key:string) => request<{removed:boolean}>('mcp/servers/'+id(key),'DELETE',undefined,undefined,ASKED),
  /** Gives the address to open. Whether it worked is in the server, once the browser is back at solumd. */
  signInMcpServer: (key:string,client:{clientId?:string; clientSecret?:string}) => request<{signIn:McpSignIn; server:McpServerInfo}>('mcp/servers/'+id(key)+'/sign-in','POST',client,undefined,ASKED),
  cancelMcpSignIn: (key:string) => request<{server:McpServerInfo}>('mcp/servers/'+id(key)+'/sign-in','DELETE'),
  signOutMcpServer: (key:string) => request<{server:McpServerInfo; revoked:boolean}>('mcp/servers/'+id(key)+'/account','DELETE',undefined,undefined,ASKED),
  devices: () => request<DevicesState>('devices'),
  changeDevices: (change:Partial<DeviceDoor>) => request<DevicesState>('devices','PATCH',change),
  homeNetworks: async() => (await request<{networks:HomeNetworkShown[]}>('devices/home','GET',undefined,undefined,ASKED)).networks,
  /** A yes to exactly the network that was shown. */
  letHomeIn: (network:string) => post<DevicesState>('devices/home',{network}),
  closeHome: () => request<DevicesState>('devices/home','DELETE'),
  newDeviceCode: () => post<DevicesState&{code:string}>('devices/code'),
  /** A yes to exactly the device that was shown, for what is switched on. */
  allowDevice: (device:string,may:DeviceRight[]) => post<DevicesState>('devices/waiting/'+id(device),{may}),
  refuseDevice: (device:string) => request<DevicesState>('devices/waiting/'+id(device),'DELETE'),
  /** The same for exactly the question that was shown, of a device that is let in. */
  allowDeviceWish: (wish:string,may:DeviceRight[]) => post<DevicesState>('devices/wishes/'+id(wish),{may}),
  refuseDeviceWish: (wish:string) => request<DevicesState>('devices/wishes/'+id(wish),'DELETE'),
  setDeviceRight: (device:string,right:DeviceRight,allowed:boolean) => request<DevicesState>('devices/'+id(device),'PATCH',{right,allowed}),
  /** Which records it may see, once it has that right. */
  setDeviceReads: (device:string,reads:DeviceReads) => request<DevicesState>('devices/'+id(device),'PATCH',{reads}),
  endDevice: (device:string) => request<DevicesState>('devices/'+id(device),'DELETE'),
  inbox: () => request<InboxState>('inbox'),
  /** Closing it or another port can start Tailscale, for the address that Solum has opened. */
  changeInbox: (change:Partial<Pick<InboxDoor,'enabled'|'port'|'url'>>) => request<InboxState>('inbox','PATCH',change,undefined,ASKED),
  /** Only looks. */
  lookAtFunnel: () => request<InboxState>('inbox/funnel','GET',undefined,undefined,ASKED),
  /** Makes the inbox public at the address that the user has said yes to. */
  openFunnel: (address:string) => request<InboxState>('inbox/funnel','POST',{address},undefined,ASKED),
  closeFunnel: () => request<InboxState>('inbox/funnel','DELETE',undefined,undefined,ASKED),
  checkInbox: () => request<InboxState>('inbox/check','POST',{},undefined,ASKED),
  /** Starts the programs that are installed, only to ask whether they are signed in. */
  inboxTunnels: () => request<{tunnels:TunnelCheck[]}>('inbox/tunnels','GET',undefined,undefined,ASKED),
  /** The token is in this answer only. */
  /** `days` is for how long the token is good, 0 for one without an end. */
  addInboxAgent: (kind:InboxKind,name:string,more:{days:number;icon?:string}) => post<InboxState&{id:string;token:string}>('inbox/agents',{kind,name,...more}),
  /** The user's own note about the agent. Empty takes it away. */
  noteInboxAgent: (agent:string,note:string) => request<InboxState>('inbox/agents/'+id(agent),'PATCH',{note}),
  /** One of Solum's own, a small picture as a data address, or empty for the usual one. */
  iconOfInboxAgent: (agent:string,icon:string) => request<InboxState>('inbox/agents/'+id(agent),'PATCH',{icon}),
  /** Without `days`, the new token is good for as long as the one before was made for. */
  renewInboxToken: (agent:string,days?:number) => post<InboxState&{id:string;token:string}>('inbox/agents/'+id(agent)+'/token',{days}),
  /** Makes a record of a file that an agent has sent. */
  saveInboxFile: (file:string) => post<InboxState&{record:string}>('inbox/files/'+id(file)+'/save',{}),
  revokeInboxToken: (agent:string) => post<InboxState>('inbox/agents/'+id(agent)+'/revoke'),
  removeInboxAgent: (agent:string) => request<InboxState>('inbox/agents/'+id(agent),'DELETE'),
  finishedActivity: (before?:string) => request<import('../../../packages/core/src/activity/finishedWork').FinishedPage>('activity/finished'+(before?'?before='+encodeURIComponent(before):'')),
  inboxTask: (task:string,signal?:AbortSignal) => request<{task:import('../../../packages/core/src/adapters/agentInbox').InboxTask}>('inbox/tasks/'+id(task),'GET',undefined,signal,ASKED),
  inboxTasks: (agent:string,before:number) => request<InboxTasks>('inbox/agents/'+id(agent)+'/tasks?before='+before),
  /** The same `key` again leaves one task. */
  postInboxTask: (agent:string,text:string,key:string) => post<InboxState>('inbox/agents/'+id(agent)+'/tasks',{text,key}),
  giveInboxTaskAgain: (task:string) => post<InboxState&{again:boolean}>('inbox/tasks/'+id(task)+'/again'),
  cancelInboxTask: (task:string) => post<InboxState&{cancelled:boolean}>('inbox/tasks/'+id(task)+'/cancel'),
  deleteInboxTask: (task:string) => request<InboxState>('inbox/tasks/'+id(task),'DELETE'),
  conversations: (q:string,signal?:AbortSignal) => request<{conversations:Conversation[]; /** The one that Home shows. */ shared?:string}>('conversations?q='+id(q),'GET',undefined,signal),
  rateAnswer: (chat:string,turn:number,rating:FeedbackRating,reason?:FeedbackReason) => request<{rated:Rated}>(`conversations/${id(chat)}/answers/${turn}/rating`,'PUT',{rating,reason}),
  unrateAnswer: (chat:string,turn:number) => request<{removed:boolean}>(`conversations/${id(chat)}/answers/${turn}/rating`,'DELETE'),
  ratedAnswers: (rating:FeedbackRating) => request<{answers:RatedAnswer[]}>('rated-answers?rating='+rating),
  /** The text of a file. The exact words are in it only while the user has them kept. */
  exportRated: (ids:string[]) => post<{jsonl?:string;download?:HeldFile}>('rated-answers/export',{ids,...(usesManagedDaemon()&&{hold:true})}),
  answerSources: (rating:string) => request<{model:string;records:Record<string,string>}>('rated-answers/'+id(rating)+'/sources'),
  retrievalQuestions: () => request<{questions:RetrievalQuestion[]}>('retrieval-questions'),
  deleteRetrievalQuestion: (key:string) => request<{deleted:boolean}>('retrieval-questions/'+id(key),'DELETE'),
  evalCases: () => request<{cases:SavedEvalCase[];records:Record<string,string>}>('eval-cases'),
  addEvalCase: (ratingId:string,made:NewEvalCase) => post<{case:SavedEvalCase}>('eval-cases',{ratingId,...made}),
  changeEvalCase: (key:string,change:Partial<NewEvalCase>) => request<{case:SavedEvalCase}>('eval-cases/'+id(key),'PATCH',change),
  deleteEvalCase: (key:string) => request<{deleted:boolean}>('eval-cases/'+id(key),'DELETE'),
  conversation: (key:string) => request<{conversation:Conversation; turns:(ConversationTurn & {rated?:Rated})[]; /** What was not sent yet. */ queue?:QueuedMessage[]}>('conversations/'+id(key)),
  /** Takes back a message that waits. `late` means that it may have arrived already. The chat is gone when it was all of it. */
  takeBack: (queued:number) => request<{message:string; files:AttachmentMeta[]; late:boolean; conversation:Conversation|null}>('chat/queue/'+queued,'DELETE'),
  /** Nothing of the chat that waits leaves this computer any more. */
  holdChat: (key:string) => post<{queue:QueuedMessage[]}>('conversations/'+id(key)+'/hold'),
  /** Tells solumd that this window sees a connection again. */
  cameOnline: () => post('online'),
  updateConversation: (key:string,patch:{title?:string; pinned?:boolean; forest?:boolean}) => request<{conversation:Conversation}>('conversations/'+id(key),'PATCH',patch),
  /** `discarded` for an incognito one. */
  deleteConversation: (key:string) => request<{deleted:boolean;discarded?:Discarded}>('conversations/'+id(key),'DELETE'),
  /** A file that is larger than a request. Its pieces follow, and then something is made of it by this id. */
  beginFile: (name:string,bytes:number,incognito?:boolean,signal?:AbortSignal) => request<{id:string}>('upload/pieces','POST',{name,bytes,...(incognito&&{incognito})},signal),
  addToFile: (file:string,offset:number,contentBase64:string,signal?:AbortSignal) => request<unknown>('upload/pieces/'+id(file),'POST',{offset,contentBase64},signal),
  dropFile: (file:string) => request<unknown>('upload/pieces/'+id(file),'DELETE'),
  upload: (file:Pick<AttachmentMeta,'kind'|'mimeType'|'name'> & {contentBase64?:string;/** What is called so has come in pieces. */pieces?:string}, recordId?:string, incognito?:boolean) =>
    post<{attachment:AttachmentMeta}>('upload',{...file,recordId,...(incognito&&{incognito})}),
  /** One that was attached for an incognito chat and not sent. */
  dropUpload: (key:string) => request<{removed:boolean}>('upload/'+id(key),'DELETE'),
  /** With a workspace, only there: solumd refuses when it has another one open by now. */
  recordsOf: (ids:string[]) => request<{records:OneDbRecord[]}>('records?'+new URLSearchParams({ids:JSON.stringify(ids)})),
  create: (input:CreateRecordInput,workspace?:string) => post<{record:OneDbRecord}>('records',{...input,...(workspace!==undefined&&{workspace})}),
  /** Puts the examples of a new workspace in, only when it has no record at all. */
  seedExamples: () => post<{seeded:boolean;count:number;ask:boolean}>('examples',{}),
  /** Removes every untouched example together, for good, and answers the token that undoes it. */
  removeExamples: () => post<{removed:number;undo:string|null;count:number;ask:boolean}>('examples/remove',{}),
  undoExamples: (token:string) => post<{restored:number;count:number;ask:boolean}>('examples/undo',{token}),
  /** Keeps the examples; the question about them is not asked again. */
  keepExamples: () => post<{count:number;ask:boolean}>('examples/keep',{}),
  /** With `seen`, what the changed fields were for the user. solumd saves nothing (409) when one is something else by now. */
  update: (key:string,patch:UpdateRecordInput,seen?:UpdateRecordInput,scope?:RepeatScope) => request<{record:OneDbRecord}>('records/'+id(key),'PATCH',{...patch,...(seen&&{seen}),...(scope&&{scope})}),
  /** Leaves this one time of a task out. `next` is the one after it, when there is one. */
  skipTask: (key:string) => post<{record:OneDbRecord;next:OneDbRecord|null}>('records/'+id(key)+'/skip'),
  /** `part` is or is no longer part of `whole`. */
  taskRouting: async (key:string, signal?:AbortSignal) => (await request<{routing:RecordTaskRoutingDecision}>('tasks/'+id(key)+'/routing','GET',undefined,signal)).routing,
  saveTaskRouting: async (key:string, target:TaskExecutionTargetSpec|null, expectedRouting:TaskExecutionTargetSpec|null) => (await request<{routing:RecordTaskRoutingDecision}>('tasks/'+id(key)+'/routing',target?'PUT':'DELETE',{...target,expectedRouting},undefined,ASKED)).routing,
  linkRecord: (part:string,whole:string,on:boolean) => request<{record:OneDbRecord}>('records/'+id(part)+'/part-of/'+id(whole),on?'PUT':'DELETE'),
  /** A part of what was captured: around a moment, next to a frame that is known, or the newest. */
  timeline: (place:{around?:number;before?:{at:number;id:string};after?:{at:number;id:string}}) => {
    const near = place.before ?? place.after
    const query = new URLSearchParams(near ? {[place.before?'before':'after']:new Date(near.at).toISOString(),id:near.id} : place.around===undefined ? {} : {around:new Date(place.around).toISOString()})
    return request<TimelineWindow>('timeline'+(query.size?'?'+query:''))
  },
  /** What the rail shows `span` milliseconds to either side of a moment, without texts and pictures. */
  timelineOverview: ({around,span}:{around:number;span:number}) => request<TimelineOverview>('timeline/overview?'+new URLSearchParams({around:new Date(around).toISOString(),span:String(Math.round(span))})),
  /** Of the transcript in exactly this text. The model has to be named, so nobody else gets it. */
  /** Nothing of it is kept. The model has to be named, so nobody else gets it. */
  translateCaptions: (ask:CaptionContext&{lines:string[];to:string;modelId:string;onDevice:boolean},signal?:AbortSignal) => request<TranslatedCaptions>('captions/translate','POST',ask,signal),
  answerTurn: (ask:CaptionContext&{lines:string[];modelId:string;onDevice:boolean;records?:boolean;web?:boolean;tools?:boolean;toolsGrant?:string},signal?:AbortSignal) => request<TurnReply|Waiting>('captions/answer','POST',ask,signal),
  autoSummary: (record:string,signal?:AbortSignal)=>request<MeetingSpeechState>('records/'+id(record)+'/auto-summary','GET',undefined,signal),
  /** Of this one recording, after a press. */
  retryAutoSummary: (record:string,language:string)=>request<MeetingSpeechState>('records/'+id(record)+'/auto-summary/retry','POST',{language},undefined,ASKED),
  cancelAutoSummary: (record:string)=>post<MeetingSpeechState>('records/'+id(record)+'/auto-summary/cancel'),
  /** Whether this window is the one that shows a message about what is due. */
  claimNotice: (notice:string)=>post<{claimed:boolean}>('notices/claim',{id:notice}),
  /** Whether this Mac recognizes the language by itself, or why not. No sound is needed for that. */
  checkSpoken: (language:string)=>request<{reason?:SpeechFailure;languages?:string[]}>('speech/language','POST',{language},undefined,ASKED),
  /** What was said into a message, recognized on this Mac. solumd keeps nothing of the sound. */
  recognizeSpoken: (language:string,wavBase64:string,signal:AbortSignal)=>request<SpokenWords>('speech','POST',{language,wavBase64},signal,ASKED),
  /** Quick write (#185): what its window needs to know at a press, the texts that a model writes for it, and the list of what was inserted. */
  quickWriteState: (signal?:AbortSignal)=>request<QuickWriteState>('quick-write','GET',undefined,signal,ASKED),
  quickWrite: (ask:QuickWriteAsk,signal?:AbortSignal)=>request<QuickWritten>('quick-write','POST',ask,signal,ASKED),
  cleanUpDictation: (words:string,app:QuickWriteApp,signal?:AbortSignal)=>request<QuickWritten>('quick-write/clean-up','POST',{words,app},signal,ASKED),
  keepQuickWrite: (entry:{kind:QuickWriteKind;app:QuickWriteApp;request:string;result:string})=>request<{kept:boolean}>('quick-write/history','POST',entry,undefined,ASKED),
  quickWrites: ()=>request<{entries:QuickWriteEntry[]}>('quick-write/history','GET',undefined,undefined,ASKED),
  forgetQuickWrites: ()=>request<{removed:number}>('quick-write/history','DELETE',undefined,undefined,ASKED),
  claimMeetingNotice: (record:string)=>post<{claimed:boolean}>('records/'+id(record)+'/auto-summary/notice'),
  makeMeetingTasks: (key:string,todos:string[],details?:TodoDetails[]) => post<{made:{id:string;updatedAt:string}[];there:number}>('records/'+id(key)+'/todos',{todos,...(details&&{details})}),
  undoMeetingTasks: (key:string,made:{id:string;updatedAt:string}[]) => post<{undone:number;kept:number}>('records/'+id(key)+'/todos/undo',{ids:made.map(task=>task.id),updatedAt:made.map(task=>task.updatedAt)}),
  summarize: (key:string,ask:{seen:{title:string;body:string};modelId:string;onDevice:boolean},signal?:AbortSignal) => request<{summary:MeetingSummary}>('records/'+id(key)+'/summary','POST',ask,signal),
  audio: (attachment:string,signal?:AbortSignal) => fileAddress(attachment,signal),
  /** The recording that is being made, here or in another window. */
  recording: () => request<{recording:RecordingState|null}>('recording'),
  /** The window chooses the lease, so that it can ask again, or end what it started without having heard of it. */
  /** `own` is the call for one that begins by itself. `others` when solumd puts the sound of the call app under it. */
  startRecording: (title:string,lease:string,signal?:AbortSignal,own?:string) => request<{record:OneDbRecord;lease:string;others?:boolean}>('recording','POST',{title,lease,...(own&&{own})},signal),
  /** `behind` is how much sound fits between the end of this piece and now, so that solumd knows when it was heard. `resumed` when there was a pause before it. */
  addRecording: (lease:string,offset:number,contentBase64:string,signal?:AbortSignal,mixed?:{others:true;behind:number;resumed?:boolean}) => request<{bytes:number;/** Only while the disk is almost full. */freeBytes?:number;others?:OthersState}>('recording/audio','POST',{lease,offset,contentBase64,...mixed},signal),
  /** Of this window by its lease, or that of another one by its record. */
  endRecording: (which:{lease:string;completed?:boolean;language?:string}|{recordId:string},signal?:AbortSignal) => request<{record:OneDbRecord|null}>('recording/end','POST',which,signal,'completed' in which && which.completed===true?ASKED:undefined),
  /** A meeting of a sound or film that was recorded elsewhere. `changedAt` is when its file was changed last. */
  addRecordedFile: (file:{pieces:string;title:string;changedAt:number;language?:string},signal?:AbortSignal) => request<{record:OneDbRecord}>('recording/file','POST',file,signal,ASKED),
  /** What was said around a moment, or on one side of a line. */
  timelineLines: (place:{at:number}|{until:LinePlace}|{from:LinePlace}) => {
    const line = 'until' in place ? place.until : 'from' in place ? place.from : undefined
    const time = new Date(line?.at ?? (place as {at:number}).at).toISOString()
    return request<TimelineLines>('timeline/lines?'+new URLSearchParams(line ? {['until' in place?'until':'from']:time,id:line.id} : {at:time}))
  },
  picture: (attachment:string,signal?:AbortSignal) => request<{dataUrl:string}>(isNativeTimelineWindow()?'timeline/picture/'+id(attachment):'attachments/'+id(attachment)+'/image','GET',undefined,signal),
  /** The picture of a file of a message, in every window (the one above reads capture pictures in the timeline window). */
  attachedPicture: (attachment:string,signal?:AbortSignal) => request<{dataUrl:string}>('attachments/'+id(attachment)+'/image','GET',undefined,signal),
  /** How far Solum is with a file of a message. Whoever asks wants it read, so that begins it. */
  fileReading: (attachment:string,signal?:AbortSignal) => request<FileState>('attachments/'+id(attachment)+'/reading','GET',undefined,signal),
  /** Once more, such as after the yes of macOS, or because something else is spoken in it than was heard. */
  readFileAgain: (attachment:string,language?:string,signal?:AbortSignal) => request<FileState>('attachments/'+id(attachment)+'/reading','POST',language?{language}:{},signal),
  stopFileReading: (attachment:string) => request<{stopped:true}>('attachments/'+id(attachment)+'/reading','DELETE'),
  fileText: (attachment:string,signal?:AbortSignal) => request<FileWords>('attachments/'+id(attachment)+'/text','GET',undefined,signal),
  /** The pictures of the open question about sending a picture of the screen to a model outside this computer (#520): only while that question waits. The whole screen comes too when it goes out beside the marked part (#954). */
  pictureQuestion: (call:string,signal?:AbortSignal) => request<{dataUrl:string;wholeDataUrl?:string}>('home/calls/'+id(call)+'/picture','GET',undefined,signal,ASKED),
  createView: (name:string,view:SavedView['view']) => post<{view:SavedView}>('views',{name,view}),
  updateView: (key:string,patch:Partial<Omit<SavedView,'id'>>) => request<{view:SavedView}>('views/'+id(key),'PATCH',patch),
  deleteView: (key:string) => request<{deleted:boolean}>('views/'+id(key),'DELETE'),
  remove: (key:string) => request<{deleted:boolean}>('records/'+id(key),'DELETE'),
  /** What has become of a note that the chat saved, and taking it back while nobody has changed it (409 otherwise). */
  project: (key:string) => request<ProjectDetail>('projects/'+id(key)),
  /** `seen` is what the user saw before that. When it is something else by now, nothing is saved (409). */
  setProjectRules: (key:string,rules:ProjectRules,seen?:ProjectRules) => request<{rules:ProjectRules}>('projects/'+id(key)+'/rules','PUT',{...rules,...(seen&&{seen})},undefined,ASKED),
  projectRulesFile: (key:string) => request<{content:string}>('projects/'+id(key)+'/rules/file'),
  readProjectRules: (content:string) => post<{name:string;rules:ProjectRules;more:boolean}>('projects/rules/read',{content}),
  placeInProject: (receipt:string,projectId:string|null) => request<{project:KeptProject;removed:boolean}>('project-receipts/'+id(receipt),'PUT',{projectId}),
  savedNote: (key:string,receipt:string) => request<SavedNoteState>('records/'+id(key)+'/saved-note?'+new URLSearchParams({receipt})),
  undoSavedNote: (key:string,receipt:string) => post<SavedNoteState>('records/'+id(key)+'/saved-note/undo',{receipt}),
  /** The same for any change of the assistant or an agent. */
  recordChange: (key:string,receipt:string) => request<ChangeState>('records/'+id(key)+'/changes/'+id(receipt)),
  undoRecordChange: (key:string,receipt:string) => post<ChangeState>('records/'+id(key)+'/changes/'+id(receipt)+'/undo',{}),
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
  createLocalSearch: (workspaceKey:string,query:string,filters:RecordSearchFilters,signal?:AbortSignal,memoryInstance?:string,includeMemory?:boolean) => request<LocalSearchSnapshot>('search/session','POST',{workspaceKey,query,...filters,memoryInstance,includeMemory},signal,ASKED),
  rememberLocalSearch: (workspaceKey:string,sessionId:string,signal?:AbortSignal) => request<{search:SavedSearch}>('search/session/'+id(sessionId)+'/remember','POST',{workspaceKey},signal,ASKED),
  searchWords: (query:string,filters:RecordSearchFilters,signal?:AbortSignal) =>
    request<{hits:RecordSearchHit[];indexing?:number}>('search/words','POST',{...filters,query,save:false},signal),
  searchRecords: (query:string,filters:RecordSearchFilters,signal?:AbortSignal,save=true) =>
    request<{hits:RecordSearchHit[];/** Records that are not indexed yet, so they are missing. */ indexing?:number; meaningProblem?:MeaningProblem}>('search','POST',{...filters,query,save},signal),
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
  /** Those that an answer was written with. */
  usedRules: (ids:number[]) => request<{versions:HarnessVersion[]}>('harness/versions?ids='+ids.join()),
  previewRules: (model:string,draft:Record<string,string>,task?:string) =>
    post<{prompt:string}>('harness/preview',{model,draft,...(task==='local_private'?{onDevice:true}:{task})}),
  storage: () => request<StorageAudit>('storage'),
  spaceUse: () => request<SpaceUse>('storage/use'),
  planCleanup: (olderThanDays:number) => post<CleanupPlan>('storage/clean',{olderThanDays}),
  /** Removes what the plan showed. solumd removes nothing when that has changed. */
  cleanStorage: ({before,receipt}:CleanupPlan) => post<CleanupResult>('storage/clean',{before,receipt,confirm:true}),
  /** Newest first. */
  ownJobs: async () => (await request<{jobs:OwnJob[]}>('scheduler/own')).jobs,
  /** The chats that an answer can go to, and whether this program has Tasks. */
  ownJobPlaces: async () => (await request<{places:{chats:OwnJobChat[];pages:boolean;tasks:boolean}}>('scheduler/own')).places,
  /** Saves nothing. `yes` of it goes back with the job when the user agrees. */
  previewOwnJob: async (job:OwnJobSettings) => (await request<{preview:OwnJobPreview}>('scheduler/own/preview','POST',{job})).preview,
  saveOwnJob: ({job,yes}:OwnJobPreview,as:{of?:OwnJob;proposalId?:string}={}) => as.of
    ? request<{job:SchedulerJob}>('scheduler/own/'+id(as.of.id),'PUT',{job,yes,version:as.of.version},undefined,ASKED)
    : request<{job:SchedulerJob}>('scheduler/own','POST',{job,yes,proposalId:as.proposalId},undefined,ASKED),
  deleteOwnJob: (job:OwnJob) => request<{deleted:true}>('scheduler/own/'+id(job.id)+'?version='+job.version,'DELETE'),
  jobRuns: (key:string,limit:number) => request<{runs:SchedulerRunRecord[]}>('scheduler/'+id(key)+'/runs?limit='+limit),
  /** With what each step did. `run` is missing while it goes on. */
  jobRun: (key:string,run:string,signal?:AbortSignal) => request<{detail:RunDetail}>('scheduler/'+id(key)+'/runs/'+id(run),'GET',undefined,signal),
  stopExactRun: (key:string,run:string) => post<{stopping:boolean}>('scheduler/'+id(key)+'/runs/'+id(run)+'/stop'),
  pipeline: (key:string) => request<PipelineReply>('scheduler/'+id(key)+'/pipeline'),
  /** All of the steps, for the version that was on the screen. solumd refuses when they were changed since. */
  savePipeline: (key:string,version:number,steps:NewStep[]) => request<PipelineReply>('scheduler/'+id(key)+'/pipeline','PUT',{version,steps}),
  resetPipeline: (key:string,version:number) => post<PipelineReply>('scheduler/'+id(key)+'/pipeline/reset',{version}),
  stopRun: (key:string) => post<{stopping:boolean}>('scheduler/'+id(key)+'/stop'),
  schedule: (key:string,schedule:string) => post<{job:SchedulerJob}>('scheduler/'+id(key)+'/schedule',{schedule}),
  /** With `instance`, of that connection of a memory only. solumd refuses when another one is in use by then. */
  async search(q:string,signal:AbortSignal,instance?:string) {
    const {hits} = await request<{hits:MemorySearchHit[]}>('memory/search?'+new URLSearchParams({q,...(instance&&{instance})}),'GET',undefined,signal,ASKED)
    return hits
  },
  /** The pages with these words in their text, without the model that compares by meaning. */
  async pagesWith(q:string,instance:string,signal:AbortSignal) {
    const {hits} = await request<{hits:MemorySearchHit[]}>('memory/search?'+new URLSearchParams({q,instance,words:'true',limit:'200'}),'GET',undefined,signal,ASKED)
    return hits
  },
  /** Settings → Memory → Search by meaning: the state, and the estimate for the model and places asked about (or the stored ones). */
  meaning: (model:string|undefined,sources?:string[]) => request<MeaningReply>('memory/meaning?'+new URLSearchParams({...(model&&{model}),...(sources?.length?{sources:sources.join(',')}:{})}),'GET'),
  channelChats:(channel:ChannelAdapterInfo['id'],login:ChannelLogin) => post<{chats:ChannelChat[]}>('channels/'+channel+'/chats',login),
  /** `people` are the ones on the screen. solumd refuses when others are in the chat by now. */
  connectChannel:(channel:ChannelAdapterInfo['id'],login:ChannelLogin,{id:chat,people}:ChannelChat,names:string[]) =>
    // The question on the card says that answers may come from the records.
    post<{channel:ChannelAdapterInfo}>('channels/'+channel,{...login,chat,people,names,records:true}),
  /** `chat` is the ID of a connected chat, not the one that the messenger has for it. */
  switchChannel:(channel:ChannelAdapterInfo['id'],enabled:boolean,chat:string) => request<{channel:ChannelAdapterInfo}>('channels/'+channel+'/chats/'+id(chat),'PATCH',{enabled}),
  /** `together` are all chats that were named on the screen, when this one shares its switch with them. */
  letChannelRead:(channel:ChannelAdapterInfo['id'],records:boolean,chat:string,together?:string[]) => request<{channel:ChannelAdapterInfo}>('channels/'+channel+'/chats/'+id(chat),'PATCH',{records,...(together&&{with:together})}),
  /** The user is the one person in all of these, also of different messengers. `chats` are all that were shown to them. */
  joinChats:(chats:string[],records:boolean) => post<{channels:ChannelAdapterInfo[]}>('channels/together',{chats,records}),
  partChat:(chat:string) => request<{channels:ChannelAdapterInfo[]}>('channels/together/'+id(chat),'DELETE'),
  disconnectChannel:(channel:ChannelAdapterInfo['id'],chat:string) => request<{disconnected:string}>('channels/'+channel+'/chats/'+id(chat),'DELETE'),
  /** A no to somebody who has written in a chat where Solum does not answer. */
  leaveOtherChat:(channel:ChannelAdapterInfo['id'],other:string) => request<{channel:ChannelAdapterInfo}>('channels/'+channel+'/others/'+id(other),'DELETE'),
  /** Of one connection of a memory only. `author` is one of `authors` in an answer. Both days are part of it. It can start the program of a connected memory. */
  recentMemory: (range:{instance:string;since:string;until:string;author?:string},signal?:AbortSignal) =>
    request<RecentMemory>('memory/recent?'+new URLSearchParams(range),'GET',undefined,signal,ASKED),
  /** The pages of one connection of a memory. It can start the program of a connected memory. */
  /** With `soon` it does not wait until each page of a large memory was read for its title, see `reading`. */
  memoryPages: (instance:string,soon=false) => request<MemoryPageList>('memory/pages?'+new URLSearchParams({instance,...(soon&&{soon:'true'})}),'GET',undefined,undefined,ASKED),
  memoryPage: (instance:string,path:string) => request<MemoryPage>('memory/page?'+new URLSearchParams({instance,path}),'GET',undefined,undefined,ASKED),
  /** `seen` comes from the page as it was read, or is null for a new one, and the answer has that of the new text. When another text is there by now, the error has it in `page`. */
  saveMemoryPage: (input:{instance:string;path:string;content:string;seen:string|null}) => post<{path:string;seen:string}>('memory/page',input),
  /** It gets a place by its heading, or by what it says first. `layer` is where it goes in a Memory Forest. */
  addMemoryPage: (input:{instance:string;content:string;layer?:MemorySearchHit['layer']}) => post<{path:string;seen:string}>('memory/page',input),
  pageVersions: (instance:string,path:string,limit:number) => request<PageVersionList&{instance:string}>('memory/versions?'+new URLSearchParams({instance,path,limit:String(limit)}),'GET',undefined,undefined,ASKED),
  pageVersion: (instance:string,path:string,revision:string) => request<MemoryPageVersion>('memory/versions/one?'+new URLSearchParams({instance,path,revision}),'GET',undefined,undefined,ASKED),
  /** Without `seen` only when the page is still as that change left it. Otherwise the error has the page as it is now in `page`. */
  putPageBack: (input:{instance:string;path:string;revision:string;seen?:string|null}) => post<{path:string;revision:string}>('memory/versions/put-back',input),
  deleteMemoryPage: (input:{instance:string;path:string;seen:string}) => post<{path:string;revision:string}>('memory/pages/delete',input),
  deletedMemoryPages: (instance:string) => request<{instance:string;pages:DeletedPage[]}>('memory/pages/deleted?'+new URLSearchParams({instance}),'GET',undefined,undefined,ASKED),
  /** What `forgetPageVersions` would remove for good, of one page or of all. */
  planForget: (instance:string,path?:string) => request<MemoryForgetPlan>('memory/versions/forget?'+new URLSearchParams({instance,...(path!==undefined&&{path})}),'GET',undefined,undefined,ASKED),
  forgetPageVersions: (input:{instance:string;path?:string;digest:string}) => post<{versions:number;proposals:number;filesLeft:number}>('memory/versions/forget',input),
  /** With `instance`, only to that connection of the memory. */
  switchMemory:(kind:MemorySystemKind,instance?:string|{instance?:string;replace:string},replace?:string) => request<MemorySelection>('memory/switch','POST',{kind,...(typeof instance==='object'?instance:{instance,replace})},undefined,ASKED),
  forest:() => request<ForestStatus>('forest','GET',undefined,undefined,ASKED),
  previewForest:(answers:ForestAnswers) => request<{preview:ForestPreview}>('forest/preview','POST',answers,undefined,ASKED),
  setUpForest:(answers:ForestAnswers,digest:string,replace?:string) => request<ForestStatus>('forest/setup','POST',{...answers,digest,replace},undefined,ASKED),
  /** What a yes to a pass in the forest would be to, and which models can do one. */
  forestPasses:() => request<{offer:PassOffer}>('forest/passes'),
  previewKeeper:() => request<{preview:KeeperPreview}>('forest/keeper/preview','POST',{},undefined,ASKED),
  /** `takeOver` is the ID of the agent that keeps it now, as a yes to exactly that. */
  keepForest:(digest:string,takeOver?:string) => request<ForestStatus>('forest/keeper','POST',{digest,takeOver},undefined,ASKED),
  checkForest:(phrase:boolean) => request<{report:ForestReport}>('forest/doctor','POST',{phrase},undefined,ASKED),
  bringToForest:() => request<{brought:number}>('forest/bring','POST',{},undefined,ASKED),
  leaveForest:() => request<ForestStatus>('forest','DELETE',undefined,undefined,ASKED),
  localAgents:() => request<LocalAgentsState>('local-agents'),
  addLocalAgent:(name:string) => request<{id:string;state:LocalAgentsState}>('local-agents','POST',{name},undefined,ASKED),
  removeLocalAgent:(agent:string) => request<{state:LocalAgentsState}>('local-agents/'+id(agent),'DELETE',undefined,undefined,ASKED),
  previewAgentEntry:(action:AgentEntryPreview['action'],cli:AgentEntryPreview['cli']) => request<{preview:AgentEntryPreview}>('local-agents/entries/preview','POST',{action,cli},undefined,ASKED),
  /** What the user has seen, and nothing else. */
  applyAgentEntry:({action,cli,id:agent,digest}:AgentEntryPreview) => request<{result:AgentEntryResult;state:LocalAgentsState}>('local-agents/entries/apply','POST',{action,cli,id:agent,digest},undefined,ASKED),
  /** The folders, tags and layers that the memory has now. */
  forestChoices:(signal?:AbortSignal) => request<unknown>('forest-grants/choices','GET',undefined,signal),
  /** Off keeps what was chosen. On counts only for the permission as it was `seen`, by its last change. A permission that was revoked or has ended is not switched on again. */
  switchForestAgent:(agentId:string,on:boolean,seen:string) => request<unknown>('forest-grants/'+id(agentId)+(on?'/enable':'/disable'),'POST',on?{seen}:{},undefined,ASKED),
  /** Which agent may read which pages. The card looks at every row of an answer itself before it shows one. */
  forestGrants:(signal?:AbortSignal) => request<unknown>('forest-grants','GET',undefined,signal),
  allowForestAgent:(agentId:string,wanted:object) => request<unknown>('forest-grants/'+id(agentId),'PUT',wanted,undefined,ASKED),
  revokeForestAgent:(agentId:string) => request<unknown>('forest-grants/'+id(agentId)+'/revoke','POST',{},undefined,ASKED),
  declineForestAgent:(agentId:string) => request<unknown>('forest-grants/'+id(agentId)+'/decline','POST',{},undefined,ASKED),
  connect:(kind:MemorySystemKind,dirPath:string,replace?:string) => request<MemorySelection>('memory/connect','POST',{kind,dirPath,replace},undefined,ASKED),
  /** Those that come with Solum. Each needs the folder of the user behind its `source`, with a #. */
  includedMemoryPlugins:async() => (await request<{included?:{source:string;id:string;name:string}[]}>('memory/plugins')).included??[],
  /** Runs the code of the plugin. `reload` names one that was added before, and solumd refuses if it now comes from another folder. */
  addMemoryPlugin:(dirPath:string,reload?:MemorySystemKind,digest?:string,replace?:string) => request<{kind:MemorySystemKind;status:MemoryAdapterStatus}>('memory/plugins','POST',{dirPath,reload,digest,replace},undefined,ASKED),
  connectMem0:(server:{address:string;user:string;key?:string;consent:true},replace?:string) => request<{kind:MemorySystemKind;status:MemoryAdapterStatus}>('memory/mem0','POST',{...server,replace},undefined,ASKED),
  /** What it says of itself. None of its code runs. */
  lookAtMemoryPlugin:async(dirPath:string) => (await request<{plugin:MemoryPluginLook}>('memory/plugins/look','POST',{dirPath},undefined,ASKED)).plugin,
  lookAtMemoryFolder:async(dirPath:string) => (await request<{folder:MemoryFolderLook}>('memory/folder/look','POST',{dirPath},undefined,ASKED)).folder,
  previewMigration:async(from:MemorySystemKind,to:MemorySystemKind) => (await request<{preview:MemoryCopyPreview}>('memory/migrate/preview','POST',{from,to},undefined,ASKED)).preview,
  removeMemoryPlugin:(kind:MemorySystemKind) => request<{removed:string}>('memory/plugins/'+id(kind.replace('custom:','')),'DELETE'),
  migrate:(from:MemorySystemKind,to:MemorySystemKind,digest?:string) =>
    request<{migrated:number;from:MemorySystemKind;to:MemorySystemKind}>('memory/migrate','POST',{from,to,digest},undefined,ASKED),
  commit:(proposalId:string) => post<{revisionId:string;path:string}>('memory/commit',{proposalId}),
  reject:(proposalId:string) => post<{proposal:MemoryProposal}>('memory/reject',{proposalId}),
  toggleJob:(key:string,enabled:boolean) => post<{job:SchedulerJob}>('scheduler/'+id(key)+'/toggle',{enabled}),
  run:(key:string) => request<{run:SchedulerRunRecord;job:SchedulerJob}>('scheduler/'+id(key)+'/run','POST',{},undefined,ASKED),
  saveRules:(rules:ExclusionRules) => request<{exclusionRules:ExclusionRules}>('security/exclusions','PUT',rules),
  async testGate(input:Omit<ExecutionGateRequest,'actor'|'summary'>) {
    return (await post<{decision:ExecutionGateDecision}>('security/test-gate',input)).decision
  },
  capture:async() => (await request<{capture:CaptureStatus}>('capture')).capture,
  changeCapture:async(change:{on:boolean}|{paused:boolean}) => (await request<{capture:CaptureStatus}>('capture','PATCH',change,undefined,ASKED)).capture,
  /** What macOS allows now. With `ask` it asks the user first, if it has not done that yet. */
  capturePermission:async(ask:boolean) => (await request<{capture:CaptureStatus}>('capture/permission','POST',{ask},undefined,ASKED)).capture,
  meetingWatch:async() => (await request<{meetings:MeetingWatchStatus}>('meetings/watch')).meetings,
  changeMeetings:async(change:MeetingChange) => (await request<{meetings:MeetingWatchStatus}>('meetings/watch','PATCH',change,undefined,ASKED)).meetings,
  meetingPermission:async(ask:boolean) => (await request<{meetings:MeetingWatchStatus}>('meetings/watch/permission','POST',{ask},undefined,ASKED)).meetings,
  /** What becomes of a call, once. Refused when it is over or was decided in another window. */
  decideMeeting:async(id:string,what:'record'|'own'|'no') => (await request<{meetings:MeetingWatchStatus}>('meetings/watch/call','POST',{id,what},undefined,ASKED)).meetings,
  importSample:async(sampleJsonl:string) => (await post<{report:RepriseMigrationReport}>('reprise/migrate',{sampleJsonl})).report,
  /** The one that solumd is doing, or the last one since it has started. */
  repriseImport:async() => (await request<{import:RepriseImportState|null}>('reprise/import')).import,
  /** How much an import would bring. No key goes along. */
  repriseSize:async(sourcePath:string) => (await post<{size:RepriseSize}>('reprise/size',{sourcePath})).size,
  startRepriseImport:async(input:{sourcePath:string;recoveryKey?:string;withFiles:boolean;language:Language}) => (await post<{import:RepriseImportState}>('reprise/import',input)).import,
  /** Whether old screens may have only a small picture, and whether this solumd can read the movies with the large ones. */
  repriseFrames:async() => (await request<{frames:{left:boolean;here:boolean}}>('reprise/frames')).frames,
  repriseFramesSize:async(input:{sourcePath:string;recoveryKey?:string}) => (await request<{size:RepriseFramesSize}>('reprise/frames/size','POST',input,undefined,ASKED)).size,
  startRepriseFrames:async(input:{sourcePath:string;recoveryKey?:string;atMost:number}) => (await request<{import:RepriseImportState}>('reprise/frames','POST',input,undefined,ASKED)).import,
  stopRepriseImport:async(which:string) => (await request<{import:RepriseImportState|null}>('reprise/import/'+id(which),'DELETE')).import,
}

export type Api = typeof api
const known = new Map<string,Api>()
/** The api for one workspace, for good. Every method makes its request at once, so this holds whatever the caller waited for before. */
export function apiOf(workspace:string):Api {
  const generation=usesManagedDaemon()?managedDaemonGeneration():undefined
  const key=JSON.stringify([workspace,generation])
  let bound = known.get(key)
  if (!bound) known.set(key,bound = new Proxy(api,{get(target,name) {
    const method = Reflect.get(target,name) as unknown
    return typeof method !== 'function' ? method : (...args:unknown[]) => {
      // A remounted app can show the same workspace key after a connection
      // loss. A handler retained by its previous window must still stay old.
      if(generation!==undefined&&generation!==managedDaemonGeneration())return Promise.reject(new WorkspaceGone(false))
      const before = acting
      acting = workspace
      try { return method(...args) as unknown } finally { acting = before }
    }
  }}))
  return bound
}
