import { bootstrapResume } from "./bootstrapResume.js";
import { displayModels } from "./displayModels.js";
import { bootstrapRecords } from "./bootstrapRecords.js";
import { isSpokenSound, NativeSpeechService, SPOKEN_REQUEST_BYTES } from "./nativeSpeechOwner.js";
import { tidySpeechCopies } from "./speechCopies.js";
import { NativeCaptureRuntime, trayCapture } from './nativeCaptureRuntime.js';
import { NativeMeetingRuntime } from './nativeMeetingRuntime.js';
import { createHash, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { chmod, mkdir, open, readdir, readFile, rm, stat, writeFile, type FileHandle } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import {
  Extensions, EXTENSION_TARGETS, OFFICIAL_PLACES, ServerSources, SourceError, type CliPlace,
  AnswerEvalCases, RetrievalQuestions, type LikeHomeAnswer, type LikeHomeQuestion, AnswerFeedbackStore, FEEDBACK_RATINGS, FEEDBACK_REASONS, type AnswerEvalExpectation, type ConversationTurn,
  AddedEntries, AgentEntries, LocalAgents, renewLauncher, type LocalAgent, briefNow, dropFromBrief, ANNOTATION_VERSION, annotationPlaceInWords, MARK_ANSWER_INSTRUCTION, readAnnotation, ANNOTATION_CROP_MARKER, ANNOTATION_CROP_BYTES_LIMIT, MAX_CAPTURE_PICTURE_BYTES, annotationCropPair, annotationWholePicture, annotationWholeName, decideAnnotationCropDelivery, annotationCropDeliveryNote, pictureSupport, placeOf, privateMode, taskRoutingEnvironmentOf, type ModelImage, GITHUB, SKILL_FOLDERS, Skills, SkillSources,
  applyRestore, assertNoExchange, cancelRestore, clearBackupLeftovers, onDatabase, REMOVING, type OnStart, CONNECTED_DIRS_KEY, createBackup, encryptBackups, encryptionId, listBackups, PLUGIN_DIRS_KEY, clearStaging, prepareRestore, restoreStatus, stopEncryptingBackups, verifyBackup, allowLearnOnce,
  FOREST_CHOICES, AgentInbox, InboxFunnel, checkTunnels, INBOX_KINDS, publicAddress, ForestAgent, ForestError, ForestPasses, McpError, McpServers, passwordGate, PasswordsLocked, MCP_TOOL_MODES, ToolRun, type AssistantReply, type ToolStep, type ToolCall, answerChat, answerChatFromWeb, answerFromRecords, CAPTION_LIMITS, CONTEXT_LINES, assertExecutionAllowed, budgetStatus, chatModel, connectedPrograms, defaultModelOf, EFFORTS, programOrder, programRooms, type Effort, CaptureStorage, ChannelError, ChannelRuntime, checkMcpServer, deviceAddress, DEVICE_RIGHTS, Devices, readsOf, type DeviceRight, calendarHost, Calendars, endOpenAsks,
  PROGRAMS_KEY, usePrograms,
  ChatQueue, checkSignIn, noteSignIn, withSignIns, refreshQuotaStatus, chosenNow, Conversations, detectOnboardingConnections, LiveBoard, homePolicy, requireHomePolicy, checkedChatMemoryContext, checkedChatRecordContext, prepareHomeContinuity, modelWindow, LOCAL_WINDOW, type ChatRecordContext, type ChatMemoryContext, type HomePolicy, told,
  agentEndpoint, atAccount, needsNoAccount, jobModel, modelLabel, withAccounts, withoutAccount, programIn, DEVICE_LIMITS, ApiKeys, BRIDGE_PORT, bridgeCommand, canSearchWeb, cannotSearch, detectAvailableModels, namedModelRows, namedChoice, hasLearnConsent, hasLearnOnce, embedOnDevice, evaluateExecutionGate, excerptOf, generateGrokBotMcpConfig, getDefaultAgentServices,
  getDefaultChannelAdapters, getSettings, grokCompatibilityText, Harness, grokLoginOffer, inEnglish, isChoosing, isLanguageModel, isDashboardRequest, AiInstaller, type Installer, type InstallTools, INSTALLERS, isInstallable, buildQuickCaptureRecord, NO_AI_TEXTS, LimitChecks, LimitLog, isDay, isPluginKind, LANGUAGES, appLanguage, languageOfMessage, LOCAL_MODEL, mediaType, MemoryHub, migrateRepriseExport, MODEL_TASKS,
  ModelError, DueReminders, MeetingCompletion, REPORT_PARTS, moveOldSettings, moveOldChoices, moveFirstDayDefaults, firstDayDefaultsNotice, answerFirstDayDefaults, findPlaces, planRemoval, thisComputer, Notices, OneDb, readManifest, lookAtPlugin, lookAtMemoryFolder, includedMemoryPlugins, memoryPluginParts, reasonOf, Recordings, RecordSearch, RecordTrash, ChangeReceipts, HOME_CHANGE_TEXTS, HOME_WIDGET_TEXTS, TASK_STARTED, TASK_NOT_STARTED, resetSettings,
  measureRepriseLibrary, resolveModels, SavedViews,
  FolderSync, tryPrivateMode, inPrivatePlace, outsidePrivatePlace, projectRules, makeMeetingTasks, undoMeetingTasks, type TodoDetails, summarizeMeeting, dayOfMeeting, isWholeDay, transcriptOf, SchedulerEngine, setPartOf, skipRepeat, type TaskRepeat, Projects, type ProjectDecision, SETTINGS_SECTIONS, settingsToExclusionRules, stepCatalog, pageHash, StaleBackupError, StaleImportError, StalePageError, StaleRecordError, answerTurn, saidForTools, SENT_USES, SentLog, TOOL_YES, translateCaptions, TRUSTED_PROVENANCE_TAGS, UNTRUSTED_PROVENANCE_TAGS, workspaceKey,
  AppPluginError, AppPlugins, endLeftPlugins, isSafeMode, noteImport, noteStop, PLUGIN_PERMISSIONS, StaleAppPluginError,
  textOf, updateSettings, UsageLog, validateSettingsPatch, VectorIndex, MeaningIndex, withText, attachmentLine, ONLY_TEXT_HERE, type AnswerMessage, type AskedInChat, type AttachmentMeta, type QueueCheck, type ChatRequest, type EarlierMessage, type ExclusionRules, type Language, type SentFilter,
  type ExecutionGateRequest,
  installedPackage, isBackingUp, type LinuxPackage, type UpdateFetch, type UpdateSource,
  DiskSpace, isDiskFull, isPausedForSpace, NoSpaceError, spaceUse, type ReadRoom,
  assertNotIncognito, IncognitoChats, IncognitoError, incognitoSession, isIncognito, type HeldChat, type CliProbeRunner, CLI_RUN_TEXTS, mayAct, ledgerOf, providerOfChoice,
  type AppleContacts, type AppleLocation, type AppleMail, type AppleNotes, type McpGrants, type MemoryAdapterStatus, type MemorySystemKind, type PlaceList, type ModelProviderInfo, type ProtectedActionType, type ReportPart, type SettingsPatch, type SolumSettings, type SolumText,
  type UpdateRecordInput,
  liveThrough, type AnswerLive, chooseCapture, pauseCapture, ANY_LANGUAGE, AUDIO, chooseMeetings,
  examplesState, seedExamples, removeExamples, undoRemoveExamples, keepExamples,
} from "@solum/core";
import { managedSetupReady } from "./managedSetup.js";
import { MAX_FILES,runHomeReadTools,type HomeReadResult } from "./homeReadTools.js";
import { workTitle, type RunningTurns } from "./homeWorks.js";
import { makeChange, type HomeChange } from "./homeChanges.js";
import { homeWidgetOffer, localWidgetAnswer, localWidgetPlan, widgetBase } from "./homeWidgets.js";
import { addWidget, changeWidget, checkOffInWidget, listWidgets, lookAtWidget, removeWidget } from "./widgetRoutes.js";
import { attachedFiles, type AttachedFiles, type SeenFile } from "./attachedText.js";
import { answerMark, SEES, SOONEST, whoSees } from "./markAnswer.js";
import { addMeeting } from "./addedMeeting.js";
import { ComingFiles } from "./comingFiles.js";
import { FileReading, type AttachedFile, type Waits } from "./fileReading.js";
import { noteAsked } from "./noteAsked.js";
import { momentFacts, sourceRules, type SourceFilter } from "./homeSources.js";
import { appleHomeLooks, changeAppleHomeLook, changePluginHomeLook, HomeConnected } from "./homeConnected.js";
import { homeTaskOffer,previewHomeTaskAccess,type HomeTaskProposal,type TaskClock } from "./homeTaskPlanner.js";
import { recordPlan, recordWork, startRecord } from "./recordStart.js";
import { homeJobOffer } from "./homeJobPlanner.js";
import { ownJobReach } from "./ownJobReach.js";
import { mayKeepProjects } from "./homeProjects.js";
import { changeProjectRules,placeInProject,projectRulesAsFile,projectView,readProjectRules } from "./projectRoutes.js";
import { handleMcpRequest, mcpHttpStatus, mcpParseError } from "./mcp.js";
import { httpOut, McpListeners } from "./mcpListen.js";
import { computerAbilities, SCRUB_WAITS, screenChoice, type KeepAwake, type ScreenPoint, type WorkspaceFilesystem } from "@solum/core";
import { purgeTelemetryFiles, removeCutOff, unknownUnfinished, type MacProgram } from "@solum/core";
import { diagnose, sharedReport } from "./doctor.js";
import { changeSync, DEVICE_SYNC, forgetSyncDevice, gateSync, lookAtSync, settleSyncConflict, startSyncing, stopSyncing, syncNow, syncStatus } from "./sync.js";
import { checkWorkspaceFilesystem, type WorkspaceFilesystemState } from "./workspaceFilesystemStatus.js";
import { applyExtension, chooseClis, requestOf, resolveServer, searchServers, takeServer, wordsFor } from "./extensions.js";
import { applySkill, lookAtSkill, skillRequestOf, takeSkill, wordsForSkill } from "./skills.js";
import { privacyOverview } from "./privacyOverview.js";
import { PictureQuestion, type AskPicture, type PictureConsentTo } from "./pictureQuestion.js";
import { problemReport } from "./problemReport.js";
import { TELEMETRY_ROUTES } from "./telemetryRoutes.js";
import { chooseProgram, programs } from "./programRoutes.js";
import { canonicalWorkspaceFolder, checkAndRecoverDatabase, hasWorkspaceIdentityFile, pinnedWorkspaceId, readBackupFolder, recoveryJournalFingerprint, resolveRecoveryAfterRestore, resolveRecoveryAsEmpty, waitingRecoveryChoice, withRestoreLease, type DatabaseIntegrityReport, type DatabaseRecovery } from "@solum/core";
import { HttpError, refuse } from "./refuse.js";
import { allowManagedHttp, type ManagedHttpVerifier } from "./managedLaunch.js";
import { afterWaiting, answerHere, queueBehind, sendQueued, unreachedChat, unreachedIncognito, waitsFor, writtenFor, type WrittenFor } from "./offline.js";
import { DeviceServer } from "./deviceServer.js";
import { DeviceChat, type HomeHands } from "./deviceChat.js";
import { SpokenNotes } from "./spokenNotes.js";
import { DevicesAwake } from "./devicesAwake.js";
import { InboxServer } from "./inboxServer.js";
import { RepriseImport, type Migrate } from "./repriseImport.js";
import { ModelDownloads } from "./modelDownloads.js";
import type { LocalSpeech } from "./localSpeech.js";
import { AppUpdates, type InstallWish } from "./updates.js";
import { goOnWithHistories, HistoryWork, listHistoryRuns, lookForHistories, previewHistories, showHistoryMessages, startHistories, stopHistories, takeBackHistories } from "./agentHistory.js";
import { addModelKey, checkModelKey, chooseKeyModels, modelKeys, removeModelKey, saveModelKey } from "./modelKeys.js";
import { askForDownload, forgetDownload, goOnWithDownload, localModels, localModelReferences, removeModel, stopDownload } from "./modelRoutes.js";
import { installModelDeletionGuard, type ModelDeletionGuard } from "./modelDeletionGuard.js";
import { clearSuggestion, dismissAllSuggestions, dismissSuggestion, ignoreSuggestion, modelSuggestionState, modelSuggestionSummary, modelSuggestions, muteModelProvider, snoozeSuggestion, unignoreSuggestion, unmuteModelProvider, trySuggestion, useSuggestion } from "./modelUpdateRoutes.js";
import { DataExport, exportPlan, startExport } from "./dataExport.js";
import { appleContactsStatus, connectAppleContacts, disconnectAppleContacts, searchAppleContacts, stopAppleContacts } from "./appleContacts.js";
import { appleMailboxes, appleMailStatus, chooseAppleMailboxes, disconnectAppleMail, draftInAppleMail, openAppleMail, replyInAppleMail, searchAppleMail, stopAppleMail } from "./appleMail.js";
import { appleLocationStatus, locationOf, setAppleLocation, WhereQuestion, type AskWhere, type WaitingRun } from "./homeLocation.js";
import { appleNotesFolders, appleNotesStatus, chooseAppleNotesFolders, copyAppleNotes, disconnectAppleNotes, previewAppleNotes, searchAppleNotes, stopAppleNotes } from "./appleNotes.js";
import { bringChats, bringNotes, previewChatImport, previewNotes, readFromNotion, requireWorkspace, takeNotes } from "./noteTransfer.js";
import { NotionImport } from "./notionImport.js";
import { HeldDownload } from "./heldDownload.js";
import { answerAsk, askForConnection, clearAsk, listAsks } from "./agentChanges.js";
import { addLocalAgent, applyAgentEntry, MCP_PROGRAM, previewAgentEntry, removeLocalAgent } from "./localAgents.js";
import { listPermissions, noLongerInHome, notePermissions, permissionLog, takeBack } from "./permissions.js";
import { addPage, deletedPages, deletePage, forgettable, forgetVersions, listPages, listVersions, putBack, readPage, readVersion, requireInstance, savePage } from "./memoryPages.js";
import { forgetMem0Server, mem0Connection } from "@solum/core";
import { candidate, chosen, connectedStatus, copyHub, disconnected, followMemory, openChoice, options as memoryOptions, prepareChoice, rememberChoice, storedPlugins } from "./memoryConnection.js";
import { connectMem0 } from "./mem0.js";
import { declineForestRead, disableForestRead, enableForestRead, forestChoices, forestGrantStatus, grantForestRead, reopenForestRead, revokeAllForestReads, revokeForestRead } from "./forestGrants.js";
import { approveForestProposal, listForestProposals, pruneForestProposals, rejectForestProposal, summaryForestProposals } from "./forestProposals.js";
import { inboxForestToolsOf } from "./forestInbox.js";
import { connectionGrantsStatus, accountScopedConnectionToolsOf, disableConnectionGrant, enableConnectionGrant, grantConnection, revokeAllConnectionGrants, revokeConnectionGrant, revokeConnectionsOfInboxAgent } from "./connectionGrants.js";
import { acceptCliBypass, cliBypassAudit, cliPermissionStatus, cliProbeHistory, probeCliPermissions, pruneCliPermissionAudit, pruneCliPermissionProbes, revokeCliBypass, setCliPreset } from "./cliPermissions.js";
import { bindGoogleWorkspaceLifetime, connectGoogleService, disconnectGoogle, googleConnectionOf, listConnectors, saveGoogleClient, setGoogleServiceCapability } from "./connectors.js";
import { forgetAllPickedDriveFiles, forgetPickedDriveFile, listPickedDriveFiles, pickDriveFile } from "./drivePicker.js";
import { readDrivePickerConfig, removeDrivePickerConfig, saveDrivePickerConfig } from "./pickerConfig.js";
import { googleStatus } from "./googleStatus.js";
import { GOOGLE_ACCOUNT_ROUTES } from "./googleAccountRoutes.js";
import { AI_ACCOUNT_ROUTES } from "./aiAccounts.js";
import { clearTaskRouting, listTaskRoutingAudit, planTaskRouting, readTaskRouting, setTaskRouting, summarizeTaskRouting } from "./taskRouting.js";
import { exportWorkspaceLayout, getDashboardLayout, getSidebarLayout, importWorkspaceLayout, listLayoutPresets, putDashboardLayout, putSidebarLayout, resetDashboardLayout, resetLayoutPreset, resetSidebarLayout } from "./layoutRoutes.js";
import { dashboardSummary } from "./dashboardSummary.js";
import { answersHere, fromEarlierDay, INCOGNITO_SITUATION, mayGoToMessenger, messengerSituation, recordsMayLeave, withoutLabels } from "./channelPlace.js";
import { deleteTeamRbacMemberships, deleteTeamRbacPolicy, evaluateTeamRbac, getTeamRbac, saveTeamRbacMemberships, saveTeamRbacPolicy, searchTeam, setTeamRbacPolicyActive } from "./teamRbacRoutes.js";
import { timelineLines, timelineOverview, timelineWindow } from "./timeline.js";
import {
  asObject, InputError, MEMORY_LAYERS, optBoolean, optCount, optDate, optEnum, optRepeat, optString, optStrings,
  parseWidgets, PRIORITIES, RECORD_STATUSES, RECORD_TYPES, reqEnum, reqString, searchFilters, WRITE_MODES, type Input,
} from "./validate.js";
import { changeSafeMode, clearRecoveryLog, noteAppError, readRecovery, seeStop } from "./recoveryRoutes.js";
import { VERSION } from "./version.js";
import { TaskLifecycle } from "./taskLifecycle.js";
import { keepFilesTidy } from "./tidyFiles.js";
import { chatsNow, finishedActivity, liveActivity } from "./activity.js";
import { attachHere, carryIncognito, enterIncognito, incognitoState, leaveIncognito } from "./incognito.js";
import { WaitingNotices } from "./waitingNotices.js";
import { createLocalSearch, getLocalSearch, rememberLocalSearch, requireSearchWorkspace, resolveComposerSearch, type VerifiedComposerSearch } from "./searchSession.js";
import { homeConversation, existingHomeConversation, sharedHomeId, sharedHomeOwns, homeIsPrivate, type HomeAttempt, type SentMessage } from "./homeConversation.js";
import { choicesOf, NEXT_HELD, NextMessages, policyNow, shownNext, whatItDoes, type Does, type NextHelp, type NextRow } from "./homeNext.js";
import { cleanUpQuickly, forgetQuickWrites, keepQuickWrite, quickWriteState, quickWrites, writeQuickly } from "./quickWriteRoutes.js";
import { annotationContext, annotationImagePolicy, annotationPrepare, annotationSent } from "./annotationRoutes.js";
import { kickMeaning, meaningStatus, withMeaningRecords } from "./meaning.js";
import { PendingFreezes } from "./pendingFreeze.js";

export interface SolumContext {
  workspaceDir: string;
  /** The app sends it with every request. See `workspaceKey`. */
  workspaceKey: string;
  db: OneDb;
  memoryHub: MemoryHub;
  vectors: VectorIndex;
  /** Search by meaning with OpenAI's embeddings (opt-in). */
  meaning: MeaningIndex;
  /** How much is free where the workspace is. */
  disk: DiskSpace;
  scheduler: SchedulerEngine;
  /** Records the screen. Only the Mac app gives it the part that can look at it. */
  nativeCaptureRuntime?: NativeCaptureRuntime;
  /** The screens that somebody draws on, kept in memory only until the question about them is made (#954). */
  pendingFreezes?: PendingFreezes;
  nativeMeetingRuntime?: NativeMeetingRuntime;
  /** Only a managed installation can offer completed local recordings to its native file helper. */
  nativeSpeech?:NativeSpeechService;
  /** Where the system itself does not turn speech into text for Solum. */
  localSpeech?: LocalSpeech;
  /** Writes the text of what was spoken into a paired phone. */
  spokenNotes?: SpokenNotes;
  repriseImport: RepriseImport;
  /** Models that Ollama is getting for Solum. */
  modelDownloads: ModelDownloads;
  /** Newer versions of the app (#134). */
  updates: AppUpdates;
  /** Memory pages from earlier conversations with agents. Close it before the database. */
  historyWork: HistoryWork;
  /** Installs and signs in to an AI for this workspace. Each run belongs to the workspace generation that began it. */
  aiInstaller: AiInstaller;
  /** Wired at context creation: refuses referenced local models and serializes deletion against new model sends. */
  modelDeletionGuard?: ModelDeletionGuard;
  dataExport: DataExport;
  notionImport: NotionImport;
  /** The file that the packaged app is about to save. */
  held: HeldDownload;
  /** Only an authenticated managed desktop server enables explicit Task execution. */
  taskLifecycle?: TaskLifecycle;
  /** This solumd has the lock of the workspace, so no other one works in it. A context without a server has none. */
  holdsWorkspace?: boolean;
  /** Keeps a Mac from falling asleep by itself while a Task works. Only with `taskLifecycle`. */
  keepAwake?: KeepAwake;
  /** Where this Solum has something, on this computer. */
  places(): Promise<PlaceList>;
  /** What Solum has put into the settings of other programs. */
  added: AddedEntries;
  channels: ChannelRuntime;
  /** One for all requests, because it knows which sign-in waits. Close it before the database. */
  mcpServers: McpServers;
  /** One for all requests, because it knows which calendar is being read. Close it before the database. */
  calendars: Calendars;
  /** Made with the first request for it. It asks Notes nothing before the user does. */
  appleNotes?: AppleNotes;
  /** The same for Contacts. */
  appleContacts?: AppleContacts;
  /** And for Mail. */
  appleMail?: AppleMail;
  appleLocation?: AppleLocation;
  /** Agents that wait to hear of changes. */ mcpListeners: McpListeners;
  /** Questions that wait until the user has decided about a call of a tool, by the id of the call. */
  toolRuns: Map<string, WaitingChat>;
  /** Chat messages that wait until the service of their model can be reached. */
  chatQueue: ChatQueue;
  /** Chat and channel answers that this process is still writing. */
  live: LiveBoard;
  /** The live-board id of a chat that waits for a tool decision. */
  liveCalls: Map<string, string>;
  /** Solum as an agent of a Memory Forest, if the user has set that up. */
  forest: ForestAgent;
  /** What the user has installed for all CLIs at once. */
  extensions: Extensions;
  /** Whose CLIs these are: the home folder and environment the CLI programs are looked up and run with. */
  cliPlace: CliPlace;
  /** Test seam: re-probes one CLI instead of running the CLI's own `--version` / `--help`. */
  cliProbe?: CliProbeRunner;
  serverSources: ServerSources;
  skills: Skills;
  /** Tasks for agents in the cloud, and the port on which those can ask for them. */
  inbox: AgentInbox;
  /** Agents on this computer that the user has let in, and Solum in the settings of their programs. */
  localAgents: LocalAgents;
  agentEntries: AgentEntries;
  /** Only in solum-mcp: whom this process is for. Throws when that one is not let in now, and is asked before and after everything it does. */
  localAgent?: () => LocalAgent;
  inboxServer: InboxServer;
  /** The public address that Solum opens for the inbox. */
  funnel: InboxFunnel;
  /** The chats that are kept nowhere else. */
  incognito: IncognitoChats;
  /** What is in the files that the user has attached. */
  fileReading: FileReading;
  /** Large files on their way from a window. */
  comingFiles: ComingFiles;
  /** What the bell counts, for the icon of the app. */
  waiting: WaitingNotices;
  /** The user's own phones and other devices. */
  devices: Devices;
  deviceServer: DeviceServer;
  /** Programs that add commands and panels to the app. Those that keep the memory are in `memoryHub`. */
  appPlugins: AppPlugins;
  /** The user's own devices, over a folder. Off until they turn it on. */
  sync: FolderSync;
  port: number;
  mcpEndpointUrl: string;
  /** Aborted when solumd ends, for what a request has begun and what would hold that up. */
  closing?: AbortController;
  /** Whether the workspace is on a local, synced or network filesystem, and any warning about it (#242). */
  workspaceFilesystem: WorkspaceFilesystemState;
  /** When an agent last asked through the bridge, since solumd started. */
  bridgeSeenAt?: string;
  /** Result of the startup database quick_check(1) (#240). */
  databaseIntegrity: DatabaseIntegrityReport;
  /** A damaged database found at start, what was done, and where the damaged copy is kept. */
  databaseRecovery?: DatabaseRecovery;
  /**
   * True while the workspace waits for the owner's recovery choice: no workspace database is open and only the status,
   * backup list and recovery routes answer; everything else is refused until a backup is restored or the owner chooses
   * to continue with an empty workspace.
   */
  recoveryOnly?: boolean;
  /** Exact regular-file recovery journal for this waiting daemon generation. */
  recoveryJournal?: string;
  /** Identity of the directory for this waiting generation, not merely its spelling. */
  recoveryWorkspaceIdentity?: string;
  recoveryWorkspaceId?: string;
  recoveryRestartRequired?: boolean;
  /**
   * Makes the memory in use and the capture preference follow the stored settings. Another process on the workspace may
   * have changed them, so every request and scheduled check does this first. Everything else reads settings when it needs them.
   */
  followSettings(): Promise<void>;
  /** Runs deferred startup-only Forest maintenance once, after managed Setup. */
  activateStartupForest?(): Promise<void>;
}

const DEFAULT_PORT = 47821;
const MAX_BODY_BYTES = 100 * 1024 * 1024;
const UI_ACTOR = "desktop_ui";

/** The systems that can use a folder the user connects. */
const FOLDER_KINDS: readonly MemorySystemKind[] = ["memory-forest", "llm-wiki"];
const ATTACHMENT_KINDS = ["file", "image", "folder"] as const;
const PROTECTED_ACTIONS: readonly ProtectedActionType[] = [
  "send_message", "send_email", "http_post", "shell_exec", "delete_record", "memory_commit_upper", "vm_command",
  "agent_service_call", "settings_change", "create_record", "change_record", "run_job",
];
const PROVENANCE_TAGS = [...TRUSTED_PROVENANCE_TAGS, ...UNTRUSTED_PROVENANCE_TAGS];

const MEMORY_DIRS_KEY = CONNECTED_DIRS_KEY;
/** Plugin folders by plugin id. */
const MEMORY_PLUGINS_KEY = PLUGIN_DIRS_KEY;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const APP_ORIGINS = new Set(["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]);

const endpointUrl = (port: number) => `http://127.0.0.1:${port}/mcp`;

/** What the server answers for anything but status, backups and recovery while the owner has not chosen. */
const RECOVERY_ONLY_MESSAGE = "Solum found a damaged database and is waiting for your recovery choice. Nothing can be changed until a backup is restored or you choose to continue with an empty workspace.";

export async function createSolumContext(
  options: {
    workspaceDir?: string; port?: number;
    /** Puts a restore in place that waits for a start. Only for solumd. */ finishRestore?: boolean;
    /** Test seam: classifies the workspace folder instead of probing the real one. */ filesystem?: (path: string) => WorkspaceFilesystem;
    /** Whose CLIs these are. */ cliPlace?: CliPlace;
    /** Instead of what the disk says. */ readRoom?: ReadRoom;
    /** Test seam: what the AI installer sees of this computer. */ installTools?: Partial<InstallTools>;
    /** Managed packaged startup must not run previously enabled integrations before Setup. */ deferUntilOnboarding?: boolean;
    /** Explicit fixture opt-in for the examples; a workspace never gets them by itself. */ seedDemo?:boolean;
    /** How Calendar and Reminders of this Mac are asked. Only the Mac app gives it. */ mac?: MacProgram;
    /** Test seam: a build that offers device sync, whatever `DEVICE_SYNC` says. It is no yes to anything. */ deviceSync?: boolean;
    /** Test seam: another place for updates and another version than those of this build. */ updates?: { source: UpdateSource; fetcher: UpdateFetch; version?: string; platform?: string; package?: LinuxPackage };
    /** What the start is doing, for the window of the app. */ progress?: OnStart;
  } = {},
): Promise<SolumContext> {
  const chosen = options.workspaceDir || process.env.SOLUM_WORKSPACE_DIR;
  const workspaceDir = path.resolve(chosen || path.join(os.homedir(), ".solum"));
  await mkdir(workspaceDir, { recursive: true, mode: 0o700 });
  // Earlier versions left it readable for other accounts. A folder that the user chose keeps its own rights.
  if (!chosen) await chmod(workspaceDir, 0o700);
  // Refuse a network workspace before anything opens the database in WAL mode on it.
  const workspaceFilesystem = checkWorkspaceFilesystem(workspaceDir, { classify: options.filesystem });
  const port = options.port ?? (Number(process.env.SOLUM_PORT) || DEFAULT_PORT);
  /** The folder of a damaged database that this start has replaced. */
  let damaged: string | undefined;
  let restoredAtStartup=false;
  if (options.finishRestore) {
    const restored = await applyRestore(workspaceDir, options.progress);
    restoredAtStartup=!!restored;
    if (restored?.problem) console.error(`The backup was not restored: ${restored.problem}`);
    else if (restored) console.log(`Restored ${restored.backup.name}. The workspace from before is in ${path.join(workspaceDir, restored.aside)}.`);
    // The owner's confirmed restore resolves a waiting recovery through its durable receipt, also when the exchange had
    // already finished before a stop (applyRestore returns null then) or the journal was untrusted.
    const waited = waitingRecoveryChoice(workspaceDir)?.damagedDir;
    if (resolveRecoveryAfterRestore(workspaceDir)) damaged = waited;
  }
  assertNoExchange(workspaceDir);
  if (!options.finishRestore) {
    // solum-mcp and other one-shot opens do not run the integrity check, but they must never open or create a workspace
    // database while an earlier start is still waiting for the owner's recovery choice.
    const waiting = waitingRecoveryChoice(workspaceDir);
    if (waiting) {
      throw new Error(`Solum is waiting for a recovery choice for this workspace (${waiting.reason ?? "needs your choice"}). No workspace database is opened until a backup is restored or the owner chooses to continue with an empty workspace.`);
    }
  }
  // The live database is checked only by the daemon (finishRestore) at start. solum-mcp and CLI one-shot opens do not pay for it.
  let integrity: DatabaseIntegrityReport = {
    id: "database.integrity", status: "skipped", message: "SQLite quick check could not complete. Check access, locks and compatibility before retrying.",
    durationMs: 0, reason: options.finishRestore ? "disabled" : "not-daemon",
  };
  let recovery: DatabaseRecovery | undefined;
  if (options.finishRestore && process.env.SOLUM_SKIP_DB_CHECK !== "1") {
    const checked = await checkAndRecoverDatabase(workspaceDir, { progress: options.progress });
    if (checked.deferred === "lease-busy") {
      // Another program is preparing or cancelling a restore. Nothing was moved, and starting empty would hide the damage.
      throw new Error("Solum found a damaged database, but another program is preparing or cancelling a restore of this workspace (restore.lock is held). Nothing was changed. Close other Solum processes and start again.");
    }
    integrity = checked.integrity;
    recovery = checked.recovery;
    if (recovery?.outcome === "awaiting-choice") {
      const kept = recovery.damagedDir ? ` The damaged copy is kept in ${path.join(workspaceDir, recovery.damagedDir)}.` : "";
      console.warn(`Solum found a damaged database and did not restore a backup by itself (${recovery.reason ?? "needs your choice"}${recovery.candidate ? `: ${recovery.candidate}` : ""}). Waiting for your choice: the workspace database is not open and nothing can be changed until a backup is restored or you choose to continue with an empty workspace.${kept}`);
      // No workspace database is opened while the owner has not chosen: no new identity, no plain backup, no MCP/scheduler.
      return recoveryOnlyContext(workspaceDir, port, integrity, recovery);
    }
    if (recovery) {
      const kept = recovery.damagedDir ? ` The damaged copy is kept in ${path.join(workspaceDir, recovery.damagedDir)}.` : "";
      if (recovery.outcome === "restored" && recovery.backup) {
        console.warn(`Solum found a damaged database and restored the backup "${recovery.backup.name}" from ${recovery.backup.folder}.${kept}`);
      } else if (recovery.outcome === "empty") {
        console.warn(`Solum found a damaged database and there is no backup to restore, so Solum started with an empty workspace.${kept}`);
      }
    }
  }
  // solumd knows when the app waits for something, so solum-mcp leaves a scrub to it for longer than solumd puts one off.
  const patience = 2 * SCRUB_WAITS.mostMs;
  options.progress?.(onDatabase("open", path.join(workspaceDir, "solum.db")));
  const db = new OneDb({ workspaceDir, scrubLater: options.finishRestore ? SCRUB_WAITS : { quietMs: patience, mostMs: patience, againMs: patience } });
  try {
    // One that started just now.
    assertNoExchange(workspaceDir);
  } catch (error) {
    db.close();
    throw error;
  }
  if (db.rights === "shared") {
    console.warn(`Other accounts on this computer may be able to read ${db.dbPath}, because its drive does not take file modes.`);
  }
  let storedRecovery: DatabaseRecovery | undefined;
  damaged ??= recovery?.damagedDir;
  if (damaged) carryIncognito(db, path.join(workspaceDir, damaged, "solum.db"));
  try {
    // A restore from a damaged workspace could not read its old settings; the remembered backup folder still applies.
    if (options.finishRestore && !getSettings(db).advanced.backupDir) {
      const remembered = readBackupFolder(workspaceDir);
      if (remembered) db.setSetting("advanced.backupDir", remembered);
    }
    if (recovery) {
      db.setSetting("database.recovery", recovery);
      if(recovery.outcome==="empty")db.setSetting("privacy.meetingAutoSummary","off");
      if (recovery.outcome === "restored" && recovery.backup) db.setSetting("advanced.backupDir", recovery.backup.folder);
    }
    storedRecovery = recovery ?? db.getSetting<DatabaseRecovery>("database.recovery") ?? undefined;
    // Older workspaces that never chose what their first build put in get today's defaults, one time (#939). Before the old
    // names are moved, while the rows of the whole-section table still have the time the migration gave them.
    moveFirstDayDefaults(db);
    moveOldSettings(db);
    moveOldChoices(db);
    rememberChoice(db);
    // A new workspace stays empty. The examples are put in only when they are asked for (or by a test fixture).
    if (!storedRecovery && !restoredAtStartup && options.seedDemo === true) seedExamples(db);
    // Solum may have stopped after deleting a record and before removing its files.
    db.removeDeletedFiles();
    // The same in the middle of an import. Only solumd knows that nobody is importing.
    if (options.finishRestore) {
      await clearStaging(db);
      await clearSamples(workspaceDir);
      await tidySpeechCopies(db);
      new SentLog(db).tidy();
      options.progress?.({ step: "open", quiet: REMOVING });
      await clearBackupLeftovers(workspaceDir).catch((error: Error) => console.error(`What a backup or a restore has left in the workspace could not be removed yet: ${error.message}`));
      // On a slow or missing disk this can take long, and nothing waits for it.
      void removeCutOff(db);
    }
    // Before anything of the last run is settled. What a restore has brought was cut off by nothing here.
    // Only the words about it are lost when that fails.
    if (options.finishRestore) try { noteStop(db, restoredAtStartup); } catch (error) { console.error(error); }
    options.progress?.({ step: "memory", quiet: 120 });
    const selected = getSettings(db).memory.activeSystem;
    const memoryHub = new MemoryHub(workspaceDir, selected, undefined, true);
    if (disconnected(db) || (options.deferUntilOnboarding && !managedSetupReady(db))) {
      await memoryHub.markUnavailable(selected, candidate(db, memoryHub, selected).rootDir || selected);
    } else if (!isPluginKind(selected) && !db.getSetting<Record<string,string>>(MEMORY_DIRS_KEY)?.[selected]) await memoryHub.init();
    options.progress?.({ step: "start", quiet: 60 });
    const scheduler = new SchedulerEngine(db);
    // Before anybody reads how far the last run came. What cannot go back now is tried again before the next pass, and the page says so.
    const setupReady=()=>!options.deferUntilOnboarding||managedSetupReady(db);
    const deferredForestRecovery=!!options.finishRestore&&!setupReady();
    if (options.finishRestore&&!deferredForestRecovery) await new ForestPasses(db, undefined, { lockSeconds: 2 }).recover().catch((error: Error) => console.error(error.message));
    await scheduler.init();
    const disk = new DiskSpace(db, options.readRoom);
    const vectors = new VectorIndex(db, embedOnDevice, (model) => getSettings(db).memory.embeddingModel === model, () => !isIncognito(db) && !isPausedForSpace(db));
    // Not for a plugin memory, and not while the connected folder is away: nobody knows what its pages are, or whether they are there.
    const meaning = new MeaningIndex(db, { keys: new ApiKeys(db), pages: () => (memoryHub.activeKind.startsWith("custom:") || memoryHub.unavailableDir() ? undefined : memoryHub.active) });
    memoryHub.incognito = () => isIncognito(db);
    memoryHub.retrieval = (kind) => {
      const { memory } = getSettings(db);
      return {
        mode: memory.retrievalMode,
        weights: { keyword: memory.keywordWeight, vector: memory.vectorWeight, hierarchy: memory.hierarchyWeight },
        rerank: memory.rerank,
        limit: memory.defaultSearchLimit,
        ...(memory.openaiEmbedding
          ? { similar: (query, pages) => meaning.similarPages(query, pages) }
          : memory.embeddingModel && { similar: (query, pages) => vectors.similar(kind, memory.embeddingModel, query, pages) }),
      };
    };
    const nativeCaptureRuntime = new NativeCaptureRuntime(db), nativeMeetingRuntime = new NativeMeetingRuntime(db);
    if (options.finishRestore) void endLeftPlugins().catch((error: Error) => console.error(error.message));
    const appPlugins = new AppPlugins(db, scheduler, setupReady);
    const forest = new ForestAgent(db), followSettings = settingsFollower(db, memoryHub, forest, () => { nativeCaptureRuntime.follow(); nativeMeetingRuntime.follow(); }, setupReady, () => appPlugins.stopAll());
    await followSettings();
    const channels = new ChannelRuntime(db, (message, signal) => answerMessage(ctx, message, signal));
    // A test that forgets to give a home must not meet the one of a person.
    const cliPlace = options.cliPlace ?? (process.env.VITEST ? { home: workspaceDir, env: {} } : { home: os.homedir(), env: process.env });
    const extensions = new Extensions(db, cliPlace, () => ctx.mcpServers);
    const skillSources = new SkillSources(cliPlace.home, { api: process.env.SOLUM_GITHUB_API || GITHUB.api, raw: process.env.SOLUM_GITHUB_RAW || GITHUB.raw });
    const inbox = new AgentInbox(db), skills = new Skills(db, cliPlace, skillSources, () => extensions.choices()), devices = new Devices(db);
    const localAgents = new LocalAgents(db), agentEntries = new AgentEntries(db, localAgents, cliPlace, () => MCP_PROGRAM);
    // The app may have been moved or updated since. A disk that is full now must not keep Solum from starting.
    if (options.finishRestore) try { localAgents.tidy(); renewLauncher(workspaceDir, MCP_PROGRAM); } catch (error) { console.error(`Agents on this computer may not find Solum: ${(error as Error).message}`); }
    // It opens with the user's press at the exact port and address shown. A start opens only that again, and a restore or another workspace nothing.
    const inboxServer = new InboxServer(inbox, () => ctx.port, () => setupReady() && getSettings(db).connections.mcpServerEnabled, {
      leave: (port, isPublic) => ctx.funnel.leave(port, isPublic), workspace: () => workspaceKey(db), ready: setupReady,
      resting: () => isIncognito(db),
      connectionTools: accountScopedConnectionToolsOf(db,()=>ctx,true,(decision,accountId,ttlMs)=>askForConnection(ctx,decision,accountId,ttlMs)), forestTools: () => inboxForestToolsOf(ctx),
    });
    const funnel = new InboxFunnel(inbox, () => inboxServer.listening()), incognito = new IncognitoChats();
    const ctx: SolumContext = {
      extensions, skills, cliPlace, added: new AddedEntries(extensions, skills, agentEntries), localAgents, agentEntries,
      serverSources: new ServerSources({ registry: process.env.SOLUM_MCP_REGISTRY || OFFICIAL_PLACES.registry, npm: process.env.SOLUM_NPM_REGISTRY || OFFICIAL_PLACES.npm }),
      appPlugins,
      workspaceDir, workspaceKey: workspaceKey(db), db, memoryHub, vectors, meaning, disk, scheduler, nativeCaptureRuntime, pendingFreezes: new PendingFreezes(), nativeMeetingRuntime, repriseImport: new RepriseImport(db), dataExport: new DataExport(db), notionImport: new NotionImport(undefined, () => noteImport(workspaceDir, "notion")), held: new HeldDownload(), modelDownloads: new ModelDownloads(db), updates: appUpdates(workspaceDir, () => ctx, options.updates), historyWork: new HistoryWork(db, memoryHub, cliPlace), aiInstaller: new AiInstaller(options.installTools), channels, mcpServers: new McpServers(db), mcpListeners: new McpListeners({ db, memoryHub, followSettings, get localAgent() { return ctx.localAgent; } }), calendars: new Calendars(db, () => exclusionRules(db), { google: (accountId) => googleConnectionOf(db, accountId), ...(options.mac && { mac: options.mac }) }), sync: new FolderSync(db, { rules: () => exclusionRules(db), disabled: !(options.deviceSync ?? DEVICE_SYNC) }), toolRuns: new Map(), chatQueue: new ChatQueue(db, (queued, options) => sendQueued(chatPartsOf(ctx), queued, options)), live: new LiveBoard(), liveCalls: new Map(), forest, devices, deviceServer: new DeviceServer(devices, () => ctx.port, new DevicesAwake()), inbox, inboxServer, funnel, incognito, fileReading: new FileReading(db, (id) => attachedFile({ db, incognito }, id), () => ctx.nativeSpeech), comingFiles: new ComingFiles(db), waiting: new WaitingNotices(() => new Notices(db, memoryHub).list()), port, mcpEndpointUrl: endpointUrl(port), workspaceFilesystem, databaseIntegrity: integrity, databaseRecovery: storedRecovery, followSettings,
      places: () => findPlaces(db, thisComputer(process.argv[1] && path.resolve(process.argv[1]))),
    };
    ctx.closing = new AbortController();
    // A workspace where the search by meaning with OpenAI was agreed to continues where it was, also after a restart.
    kickMeaning(ctx, true);
    scheduler.askLikeHome = (question) => askLikeHome(ctx, question);
    bindGoogleWorkspaceLifetime(ctx);
    scheduler.reachFor(ownJobReach(ctx));
    scheduler.chatsFrom(() => chatsNow(ctx));
    ctx.modelDeletionGuard = installModelDeletionGuard(ctx);
    ctx.deviceServer.chat = new DeviceChat(ctx, homeHands(ctx));
    ctx.spokenNotes = new SpokenNotes(ctx, devices.files);
    // What came in last may have been left when solumd stopped.
    if(options.finishRestore){
      let activated=false;
      ctx.activateStartupForest=async()=>{
        if(activated||!setupReady())return;
        activated=true;
        if(deferredForestRecovery)await new ForestPasses(db,undefined,{lockSeconds:2}).recover().catch((error:Error)=>console.error(error.message));
        if(!setupReady())return;
        forest.start();notePermissions(ctx,"solum");bringToForest(ctx);
      };
      if(!options.deferUntilOnboarding)await ctx.activateStartupForest();
      await keepFilesTidy(ctx);
      endOpenAsks(db);
      ctx.modelDownloads.recall();
      // A restore has no row for them, so nobody could take them away in the settings.
      void new ApiKeys(db).tidy().catch((error:Error)=>console.error(error.message));
    }
    return ctx;
  } catch (error) {
    db.close();
    throw error;
  }
}

const exclusionRules = (db: OneDb) => settingsToExclusionRules(getSettings(db));

/**
 * A context for a workspace that waits for the owner's recovery choice: there is no workspace database, memory system,
 * scheduler, capture or MCP behind it. The server only reports the recovery state and accepts the owner's explicit
 * restore or empty-workspace choice; every other route and MCP are refused. Nothing is written to the workspace.
 */
function recoveryWorkspaceIdentity(workspaceDir: string): string | undefined {
  try {
    const info = statSync(workspaceDir, { bigint: true });
    return info.isDirectory() ? JSON.stringify([canonicalWorkspaceFolder(workspaceDir), String(info.dev), String(info.ino)]) : undefined;
  } catch { return undefined; }
}

function recoveryOnlyContext(workspaceDir: string, port: number, databaseIntegrity: DatabaseIntegrityReport, databaseRecovery: DatabaseRecovery): SolumContext {
  const unavailable = (name: string) => new Proxy({}, {
    get(_target, property) {
      throw new Error(`Solum is waiting for your recovery choice; ${name}.${String(property)} is not available.`);
    },
  });
  const db = new Proxy({}, {
    get(_target, property) {
      if (property === "close") return () => {};
      if (property === "workspaceDir") return workspaceDir;
      if (property === "dbPath") return path.join(workspaceDir, "solum.db");
      throw new Error("The workspace database is not open while Solum waits for your recovery choice.");
    },
  }) as unknown as OneDb;
  const repriseImport = new Proxy({}, {
    get(_target, property) {
      if (property === "close") return () => Promise.resolve();
      throw new Error("Solum is waiting for your recovery choice; repriseImport is not available.");
    },
  }) as unknown as RepriseImport;
  const inboxServer = new Proxy({}, {
    get(_target, property) {
      if (property === "close") return () => Promise.resolve();
      throw new Error("Solum is waiting for your recovery choice; inboxServer is not available.");
    },
  }) as unknown as InboxServer;
  const deviceServer = new Proxy({}, {
    get(_target, property) {
      if (property === "close") return () => Promise.resolve();
      throw new Error("Solum is waiting for your recovery choice; deviceServer is not available.");
    },
  }) as unknown as DeviceServer;
  const mcpServers = new Proxy({}, {
    get(_target, property) {
      if (property === "close") return () => Promise.resolve();
      throw new Error("Solum is waiting for your recovery choice; mcpServers is not available.");
    },
  }) as unknown as McpServers;
  const calendars = unavailable("calendars") as unknown as Calendars;
  const dataExport = new Proxy({}, {
    get(_target, property) {
      if (property === "close") return () => Promise.resolve();
      throw new Error("Solum is waiting for your recovery choice; dataExport is not available.");
    },
  }) as unknown as DataExport;
  const funnel = new Proxy({}, {
    get(_target, property) {
      if (property === "stop") return () => Promise.resolve();
      throw new Error("Solum is waiting for your recovery choice; funnel is not available.");
    },
  }) as unknown as InboxFunnel;
  const modelDownloads = new Proxy({}, {
    get(_target, property) {
      if (property === "close") return () => Promise.resolve();
      throw new Error("Solum is waiting for your recovery choice; modelDownloads is not available.");
    },
  }) as unknown as ModelDownloads;
  const appPlugins = new Proxy({}, {
    get(_target, property) {
      if (property === "close" || property === "stopAll") return () => Promise.resolve();
      throw new Error("Solum is waiting for your recovery choice; appPlugins is not available.");
    },
  }) as unknown as AppPlugins;
  // The request pipeline reads the pending consent question for every request: no question is waiting here.
  const chatQueue = new Proxy({}, {
    get(_target, property) {
      if (property === "consent") return () => "";
      if (property === "close") return () => Promise.resolve();
      throw new Error("Solum is waiting for your recovery choice; chatQueue is not available.");
    },
  }) as unknown as ChatQueue;
  // A stale window cannot authorize a choice in a different waiting daemon generation, even in the same folder.
  const workspaceKey = randomUUID().replace(/-/g, "");
  const fingerprint = recoveryJournalFingerprint(workspaceDir);
  const recoveryJournal = /^sha256:[0-9a-f]{64}$/.test(fingerprint) ? fingerprint : undefined;
  return {
    workspaceDir, workspaceKey, db,
    memoryHub: unavailable("memoryHub") as MemoryHub, vectors: unavailable("vectors") as VectorIndex, meaning: unavailable("meaning") as MeaningIndex, disk: unavailable("disk") as DiskSpace, sync: unavailable("sync") as FolderSync,
    scheduler: unavailable("scheduler") as SchedulerEngine,
    repriseImport, channels: unavailable("channels") as ChannelRuntime, toolRuns: new Map(), forest: unavailable("forest") as ForestAgent,
    localAgents: unavailable("localAgents") as LocalAgents, agentEntries: unavailable("agentEntries") as AgentEntries,
    inbox: unavailable("inbox") as AgentInbox, inboxServer, devices: unavailable("devices") as Devices, deviceServer,
    extensions: unavailable("extensions") as Extensions, serverSources: unavailable("serverSources") as ServerSources,
    cliPlace: unavailable("cliPlace") as CliPlace,
    mcpServers, calendars,
    mcpListeners: new McpListeners({ db, memoryHub: unavailable("memoryHub") as MemoryHub, followSettings: async () => {} }),
    dataExport,
    notionImport: new NotionImport(), held: new HeldDownload(),
    funnel,
    modelDownloads, updates: unavailable("updates") as unknown as AppUpdates,
    historyWork: new HistoryWork(db, unavailable("memoryHub") as MemoryHub, {}),
    aiInstaller: unavailable("aiInstaller") as AiInstaller,
    appPlugins,
    places: async () => { throw new Error("Solum is waiting for your recovery choice; places is not available."); },
    live: new LiveBoard(), liveCalls: new Map(), incognito: new IncognitoChats(), fileReading: new FileReading(db, () => undefined), comingFiles: new ComingFiles(db), waiting: unavailable("waiting") as WaitingNotices,
    chatQueue,
    skills: unavailable("skills") as Skills, added: unavailable("added") as AddedEntries,
    workspaceFilesystem: checkWorkspaceFilesystem(workspaceDir),
    port, mcpEndpointUrl: endpointUrl(port), closing: new AbortController(), databaseIntegrity, databaseRecovery, recoveryJournal, recoveryWorkspaceIdentity: recoveryWorkspaceIdentity(workspaceDir), recoveryWorkspaceId: pinnedWorkspaceId(workspaceDir), followSettings: async () => {}, recoveryOnly: true,
  };
}

function settingsFollower(db: OneDb, hub: MemoryHub, forest: ForestAgent, native:()=>void, setupReady:()=>boolean=()=>true, setupOpen:()=>void=()=>{}): () => Promise<void> {
  const followSelected = followMemory(db, hub, forest);
  const follow = async () => {
    usePrograms(db.getSetting(PROGRAMS_KEY));
    if(!setupReady()){setupOpen();return;}
    native();
    await followSelected();
  };
  // One at a time, so nobody works with a folder that is still being connected.
  let last: Promise<void> = Promise.resolve();
  return () => (last = last.catch(() => {}).then(follow));
}

async function requireDirectory(dir: string) {
  if (!path.isAbsolute(dir)) throw new InputError("dirPath must be an absolute path.");
  const info = await stat(dir).catch(() => null);
  if (!info?.isDirectory()) throw new InputError(`Not a folder: ${dir}`);
}

interface RouteCall {
  ctx: SolumContext;
  params: string[];
  query: Input;
  body: Input;
  /** Aborts when the client goes away. */
  signal: AbortSignal;
  /** The request has the header of `startsPrograms`. */
  asked: boolean;
  /** Authenticated managed request, with explicit current workspace header. */
  taskAuthorized?: boolean;
  memberSession?: string;
  /** The daemon runs as the packaged managed app, and this request came through its verified transport. */
  managed?: boolean;
  managedAuthenticated?: boolean;
  workspaceSeen?:string;
  canonicalToken?:string;
  /** What the user had said about waiting when the request came in, before anything was waited for. */
  waiting: string;
  home: HomePolicy;
  /** The message has waited for a connection. This is asked right before a request of it goes out. */
  resend?: { message: string; written: WrittenFor; check: QueueCheck };
  /** The daemon sends this message by itself (one that waited in the queue): nobody is at a window to answer a question. */
  byItself?: true;
}

type Handler = (call: RouteCall) => unknown;
/** Taken over, and not done yet. */
class Accepted { constructor(readonly body: object) {} }

/**
 * For a request that starts programs or loads code of the user. A browser of any age asks solumd before it sends this header for another
 * website, and is refused. A plain GET would get here without a question from a browser that names neither `Origin` nor site.
 */
const startsPrograms = (handler: Handler): Handler => (call) => {
  requireAsked(call);
  return handler(call);
};
/** For a yes of the user that lets somebody else read, write or use an account, and for taking it back. */
const decidesAccess = (handler: Handler): Handler => (call) => {
  if (!call.asked) throw new HttpError(403, "This decides what somebody else may do, so the request needs the header X-Solum-Request: 1.");
  return handler(call);
};
function requireAsked({ asked }: Pick<RouteCall, "asked">) {
  if (!asked) throw new HttpError(403, "This starts programs on this computer, so the request needs the header X-Solum-Request: 1.");
}
type Route = { method: string; pattern: RegExp; handler: Handler };

/** The only routes that answer while the workspace waits for the owner's recovery choice. */
const RECOVERY_ONLY_ROUTES: readonly [string, RegExp][] = [
  ["GET", /^\/health$/],
  ["GET", /^\/api\/bootstrap$/],
  ["GET", /^\/api\/backups$/],
  ["POST", /^\/api\/backups\/restore$/],
  ["DELETE", /^\/api\/backups\/restore\/[^/]+$/],
  ["POST", /^\/api\/recovery\/continue-empty$/],
];
const recoveryRouteAllowed = (method: string, pathname: string) => RECOVERY_ONLY_ROUTES.some(([m, pattern]) => m === method && pattern.test(pathname));

function route(method: string, template: string, handler: Handler): Route {
  return { method, pattern: new RegExp(`^${template.replace(/:\w+/g, "([^/]+)")}$`), handler };
}

function found<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new HttpError(404, `${label} not found.`);
  return value;
}

function authorizeUserAction(ctx: SolumContext, action: ProtectedActionType, target: string, approvalId?: string) {
  // A model's tool call is never a direct request of the user: the user allowed that exact call by a yes to its question, or by
  // a standing yes bound to the same call and the same message.
  const request: ExecutionGateRequest = approvalId === undefined
    ? { action, target, provenance: "user_direct", actor: UI_ACTOR }
    : { action, target, provenance: "approved_plan", approvalId, approvedAction: action, approvedTarget: target, actor: UI_ACTOR };
  assertExecutionAllowed(request, (d) => ctx.db.recordAudit({ ...d, actor: UI_ACTOR }));
}

const listDashboards = ({ db }: SolumContext) => {
  const dashboards = db.listDashboards();
  return { dashboards, evaluated: dashboards.map(({ id }) => db.evaluateDashboard(id)!) };
};

async function readMemories({ db, memoryHub, vectors }: SolumContext) {
  const active = memoryHub.activeKind;
  const selected = chosen(db);
  const statuses = await Promise.all([...new Set([...memoryOptions(db), active])].map(async (kind) => {
    if (kind !== active || (!selected && memoryHub.unavailableDir())) return candidate(db, memoryHub, kind);
    // Both before the first wait, so that the id is of the connection that gives the status.
    const memory = memoryHub.getAdapter(kind), instance = memoryHub.instance(kind);
    // One that fails says so in its status. The user still needs the rest of the app, also to switch to another one.
    const status = { ...await memory.status().catch((error: Error): MemoryAdapterStatus => {
      console.error(error);
      return { kind, rootDir: memory.rootDir, fileCount: 0, pendingProposals: 0, currentRevision: "", problem: error.message };
    }), instance, connected: selected };
    return isPluginKind(kind) ? { ...status, pluginDir: storedPlugins(db)[kind.slice("custom:".length)] } : status;
  }));
  const proposals = await memoryHub.listProposals().then((all) => all.filter(({ status }) => status === "pending")).catch((error) => {
    if (statuses.some(({ kind, problem }) => kind === active && problem)) return [];
    throw error;
  });
  return { vectors: vectors.status(), active, statuses, proposals };
}

/** The memories at one moment. When one is connected, reloaded or switched to meanwhile, all of it is read again. */
async function memoryStatus(ctx: SolumContext) {
  const { memoryHub } = ctx;
  for (let tries = 0; tries < 5; tries++) {
    const before = memoryHub.changes;
    const found = await readMemories(ctx).catch((error) => {
      if (memoryHub.changes === before) throw error;
    });
    if (found && memoryHub.changes === before) return found;
  }
  throw refuse(409, "The memories are being connected at the moment. Try again.");
}

const channelStatus = ({ channels }: SolumContext) =>
  getDefaultChannelAdapters().map((adapter) => ({ ...adapter, ...channels.status(adapter.id) }));

const schedulerStatus = async ({ db, scheduler }: SolumContext) => ({
  schedulerTimeZone: getSettings(db).scheduler.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
  jobs: await scheduler.listJobs(),
  nextRuns: await scheduler.nextRuns(),
  runs: await scheduler.listRuns(50),
  overlaps: await scheduler.detectOverlaps(),
});

const securityStatus = ({ db }: SolumContext) => ({
  databaseRights: db.rights,
  exclusionRules: exclusionRules(db),
  audit: db.listAudit({ limit: 100 }),
});

// Keep observations in-process and per-workspace. Passive inventory never
// signs in, runs a model prompt or transfers records. A narrow Timeline read
// does not start a fresh check on every context poll.
const HOME_MODEL_CACHE_MS=30_000;
const modelInventory=new WeakMap<SolumContext,{models:ModelProviderInfo[];checkedAt:number;setup:boolean}>();
const observingModels=new WeakMap<SolumContext,{setup:boolean;promise:Promise<ModelProviderInfo[]>}>();
const observingDisplay = new WeakMap<SolumContext,{setup:boolean;promise:Promise<ModelProviderInfo[]>}>();
function observeModels(ctx:SolumContext,display=false):Promise<ModelProviderInfo[]>{
  const setup=getSettings(ctx.db).general.onboardingCompleted===true;
  const active=display?observingDisplay:observingModels;
  const pending=active.get(ctx);if(pending?.setup===setup)return pending.promise;
  const next=(async()=>{
    const raw=await detectAvailableModels({ look: setup });
    const detected=display?await displayModels(ctx,raw):raw;
    if((getSettings(ctx.db).general.onboardingCompleted===true)!==setup)return observeModels(ctx,display);
    const models=[...detected,...await namedModelRows(detected,{includeAccountCatalogs:setup,includeCliCatalogs:setup,displayScope:display?ctx:undefined})];
    if((getSettings(ctx.db).general.onboardingCompleted===true)!==setup)return observeModels(ctx,display);
    if(display)modelInventory.set(ctx,{models,checkedAt:performance.now(),setup});
    return models;
  })();
  active.set(ctx,{setup,promise:next});
  void next.finally(()=>{if(active.get(ctx)?.promise===next)active.delete(ctx);}).catch(()=>{});
  return next;
}
/** Those that are there and that Solum may choose. For `work`, what the user has put down for a kind of work counts, too. */
function mayChoose(db: OneDb, models: ModelProviderInfo[], work = false): ModelProviderInfo[] {
  const { models: settings, memory: { embeddingModel } } = getSettings(db);
  const listed = resolveModels([...programOrder(settings, connectedPrograms(models)),
    ...(work ? [...Object.values(settings.taskOverrides).filter(Boolean), ...Object.values(settings.roles).flatMap(({ order }) => order)] : [])], models);
  return models.filter(model => model.available && isLanguageModel(model, embeddingModel) && listed.includes(model.id)
    && (!model.learns || hasLearnConsent(settings.learnsConsent, model.id) || hasLearnOnce(db, model.id)));
}
/** Whether all of those are models on this computer. */
function choosesHere(db: OneDb, models: ModelProviderInfo[]): boolean {
  const may = mayChoose(db, models);
  return may.length > 0 && may.every(({ id }) => needsNoAccount(id));
}
/** In the order of the user, and last the two choices by Solum: "quota" for the chat, and "auto" for workers, jobs and work that is done once. */
function modelChoices(db:OneDb,detected:ModelProviderInfo[]):ModelProviderInfo[] {
  // Not from the observation that is kept for a while: a key that was just removed offers nothing any more.
  const models = withSignIns(db, [...withAccounts(detected), ...new ApiKeys(db).models()]);
  const order = programOrder({ ...getSettings(db).models, providersOff: [] }).map(programIn), place = ({ id }: ModelProviderInfo) => order.indexOf(programIn(id)) + 1 || order.length + 1;
  const choosing = (id: string, name: string, work: boolean, note: string): ModelProviderInfo => {
    const available = mayChoose(db, models, work).length > 0;
    return { id, name, kind: "builtin", available, note: available ? note : "No program is connected that Solum may ask." };
  };
  return [...models.sort((a, b) => place(a) - place(b)),
    choosing("quota", "Quota", false, "Uses the program with the most left until its reset."),
    choosing("auto", "Solum chooses", true, "Goes by the work and by what is left of each plan."),
  ];
}

/** For the windows: with what is left of each program, and with whom Quota takes now. */
function withRooms(db:OneDb,choices:ModelProviderInfo[]):ModelProviderInfo[] {
  const rooms=programRooms(db,connectedPrograms(choices)),takes=rooms.find(({off})=>!off)?.model;
  return choices.map(row=>{
    if(row.id==="quota")return {...row,...(takes&&{takes})};
    const found=row.kind!=="builtin"&&rooms.find(({model})=>model===ledgerOf(row.account?row.id:atAccount(programIn(row.id))));
    return found?{...row,room:{state:found.state,left:found.left,resetsAt:found.resetsAt}}:row;
  });
}
async function listModels(ctx:SolumContext):Promise<ModelProviderInfo[]>{
  return modelChoices(ctx.db,await observeModels(ctx));
}
/** A model as the user has picked it. Programs can take seconds to say what they have, so what was seen last is enough for a yes, and only a no is looked at again. */
async function pickedModel(ctx:SolumContext,id:string,fits=({available}:ModelProviderInfo)=>available):Promise<ModelProviderInfo|undefined>{
  const among=(models:ModelProviderInfo[])=>models.find(model=>model.id===id),seen=among(modelChoices(ctx.db,modelInventory.get(ctx)?.models??[]));
  return seen&&fits(seen)?seen:among(await listModels(ctx));
}
/** For what is read again and again. */
async function recentModels(ctx:SolumContext):Promise<ModelProviderInfo[]>{
  const observed=modelInventory.get(ctx),age=observed?performance.now()-observed.checkedAt:Infinity;
  const setup=getSettings(ctx.db).general.onboardingCompleted===true;
  return observed&&observed.setup===setup&&age>=0&&age<HOME_MODEL_CACHE_MS?observed.models:observeModels(ctx,true);
}
async function homeModelChoices(call:RouteCall){
  const {ctx}=call;
  if(call.workspaceSeen!==ctx.workspaceKey)throw new HttpError(409,"The shared conversation is for another workspace. Refresh it.");
  if(Object.keys(call.query).length)throw new HttpError(400,"Model choices take no query parameters.");
  const models=await recentModels(ctx);
  const {models:settings}=getSettings(ctx.db);
  const choices=withRooms(ctx.db,modelChoices(ctx.db,models));
  // No paths, command, login/credential metadata, routing rules or account details. "learns" is there while a yes to that is missing,
  // because this window has no way to give one.
  return {workspaceKey:ctx.workspaceKey,defaultModel:defaultModelOf(settings),defaultEffort:settings.reasoningEffort,
    models:choices.map(({id,name,kind,available,efforts,provider,model,serviceTier,learns,account,room,takes})=>({id,name,kind,available,note:"",...(room&&{room}),...(takes&&{takes}),...(account&&{account}),...(efforts&&{efforts}),...(provider&&{provider,model,serviceTier}),...(learns&&!hasLearnConsent(settings.learnsConsent,id)&&!hasLearnOnce(ctx.db,id)&&{learns})}))};
}

/** Counts, switches and fixed sentences only, for the panel in the settings and the file that is made of it. */
async function privacyNow({ ctx }: RouteCall) {
  // A memory that is not there right now has no number. The rest is still true.
  const [models, memoryPages] = await Promise.all([
    observeModels(ctx), ctx.memoryHub.active.status().then(({ fileCount }) => fileCount, () => undefined),
  ]);
  return { summary: privacyOverview(ctx, { version: VERSION, models, ...(memoryPages !== undefined && { memoryPages }) }) };
}

const USAGE_DAYS = 30;
/** As long as a memory window can reach back; more is a typo and would make the date invalid. */
const MAX_USAGE_DAYS = 3650;
const MAX_USAGE_CALLS = 500;

/** The last provider readings already captured locally; never asks a provider to report its quota. */
const providerLimitSnapshot = (db: SolumContext['db']) => new LimitLog(db).list().map(({ knownAs: _, ...limit }) => limit);

async function usage({ ctx, query }: RouteCall) {
  const log = new UsageLog(ctx.db);
  const days = optCount(query, "days") || USAGE_DAYS;
  if (days > MAX_USAGE_DAYS) throw new InputError(`days must be at most ${MAX_USAGE_DAYS}.`);
  const connected = connectedPrograms(modelChoices(ctx.db, await recentModels(ctx))), today = new Date();
  // Today and the days before it, from midnight, so that totals and days add up.
  const since = new Date(today.getFullYear(), today.getMonth(), today.getDate() - days + 1);
  return {
    days, totals: log.totals(since, today), daily: log.daily(since, today), budget: budgetStatus(ctx.db, today),
    calls: log.list(Math.min(optCount(query, "limit") ?? 50, MAX_USAGE_CALLS)), quota: programRooms(ctx.db, connected, today), limits: providerLimitSnapshot(ctx.db),
  };
}

const backupDir = (ctx: SolumContext) => getSettings(ctx.db).advanced.backupDir;

/** The backup folder in a recovery-only context comes from the recovery state or the pointer beside the workspace, never a database. */
const recoveryBackupFolder = (ctx: SolumContext) => ctx.databaseRecovery?.folder ?? readBackupFolder(ctx.workspaceDir) ?? undefined;
/**
 * The exact recovery journal this waiting daemon generation may act on. The pinned workspace identity must still be the
 * current one and the workspace directory still the one this context was made for. A workspace that was never pinned (it
 * never made a backup, so it has no workspace id yet) has nothing to compare: its no-backup waiting state is still bound
 * by the exact journal and directory identity, so the owner can choose the empty workspace (#500). Any other unpinned or
 * mismatched state stays status-only.
 */
const recoveryJournalForChoice = (ctx: SolumContext) => {
  if (!ctx.recoveryJournal || !ctx.recoveryWorkspaceIdentity || ctx.recoveryWorkspaceIdentity !== recoveryWorkspaceIdentity(ctx.workspaceDir) ||
      ctx.recoveryJournal !== recoveryJournalFingerprint(ctx.workspaceDir)) return undefined;
  const waiting = waitingRecoveryChoice(ctx.workspaceDir);
  if (!waiting) return undefined;
  if (ctx.recoveryWorkspaceId && ctx.recoveryWorkspaceId === pinnedWorkspaceId(ctx.workspaceDir)) return ctx.recoveryJournal;
  return !ctx.recoveryWorkspaceId && !hasWorkspaceIdentityFile(ctx.workspaceDir) && waiting.reason === "no-backup" ? ctx.recoveryJournal : undefined;
};

/** A confirmation is about this exact waiting state; validate and act within the same cross-process restore lease. */
async function withRecoveryChoice<T>(ctx: SolumContext, body: Input, work: (journal: string, pending: ReturnType<typeof restoreStatus>, workspaceId: string | undefined) => Promise<T>): Promise<T> {
  if (optBoolean(body, "confirm") !== true) throw new InputError("confirm must be true for a recovery choice.");
  const journal = reqString(body, "recoveryJournal");
  const requireCurrent = () => {
    if (journal !== recoveryJournalForChoice(ctx)) throw new HttpError(409, "The waiting recovery has changed or cannot be verified. Restart Solum and review the recovery status again.");
  };
  // Check before trying to acquire/create a lock at a replaced path, then again under that lock.
  requireCurrent();
  return withRestoreLease(ctx.workspaceDir, () => new HttpError(409, "Another restore is being prepared or cancelled. Try again in a moment."), async () => {
    requireCurrent();
    return work(journal, restoreStatus(ctx.workspaceDir), ctx.recoveryWorkspaceId);
  });
}

function recoveryRestartRequired(ctx: SolumContext, restore?: ReturnType<typeof restoreStatus>): boolean {
  if (ctx.recoveryRestartRequired) return true;
  try {
    const pending = restore === undefined ? restoreStatus(ctx.workspaceDir) : restore;
    const journal = recoveryJournalForChoice(ctx);
    return !!journal && !!pending && !pending.done && !pending.problem && pending.recoveryConfirmation?.journal === journal &&
      pending.recoveryConfirmation.workspaceId === ctx.recoveryWorkspaceId;
  } catch { return false; }
}

async function backups({ ctx }: RouteCall) {
  if (ctx.recoveryOnly) {
    const folder = recoveryBackupFolder(ctx);
    const list = folder ? await listBackups({ workspaceDir: ctx.workspaceDir }, folder) : [];
    const workspaceId = pinnedWorkspaceId(ctx.workspaceDir), recoveryJournal = recoveryJournalForChoice(ctx), restore = restoreStatus(ctx.workspaceDir);
    return { workspace: ctx.workspaceDir, workspaceKey: ctx.workspaceKey, folder: folder ?? null, restore, backups: list, recoveryOnly: true, ...(workspaceId && { workspaceId }), ...(recoveryJournal && { recoveryJournal }), ...(recoveryRestartRequired(ctx, restore) && { restartRequired: true }) };
  }
  const folder = backupDir(ctx);
  const backups = folder ? await listBackups(ctx.db, folder) : [], unfinished = folder ? await unknownUnfinished(ctx.db, folder) : [], encryption = encryptionId(ctx.db);
  return { workspace: ctx.workspaceDir, folder, restore: restoreStatus(ctx.workspaceDir), backups, ...(unfinished.length && { unfinished }), ...(encryption && { encryption }) };
}

/** What an update of the app has to know of everything else here. */
function appUpdates(folder: string, ctx: () => SolumContext, seam?: { source: UpdateSource; fetcher: UpdateFetch; version?: string; platform?: string; package?: LinuxPackage }): AppUpdates {
  const incognito = () => isIncognito(ctx().db);
  return new AppUpdates({
    workspaceDir: folder, version: VERSION,
    // What the package has beside `runtime` and `daemon`, seen from the folder of this file in there.
    package: installedPackage(path.resolve(import.meta.dirname, "../../..")), ...seam, incognito,
    channel: () => getSettings(ctx().db).general.updateChannel,
    looks: () => getSettings(ctx().db).general.updateCheck,
    read: (dir) => ctx().disk.read(dir),
    state: () => {
      const { db, scheduler, repriseImport, dataExport, notionImport, modelDownloads, nativeSpeech, localSpeech, taskLifecycle, live, workspaceDir } = ctx(), restore = restoreStatus(workspaceDir);
      return {
        recording: !!new Recordings(db).state(), taskRunning: taskLifecycle?.works() === true, answering: live.current().length > 0,
        jobRunning: scheduler.works || !!repriseImport.current()?.running || !!dataExport.current()?.running || !!notionImport.current()?.running || modelDownloads.list().some(({ state }) => state === "running")
          || !!nativeSpeech?.running() || !!localSpeech?.downloading,
        backupRunning: isBackingUp(db) || !!restore && !restore.done,
      };
    },
    backup: async () => {
      const { db, disk, closing } = ctx(), to = backupDir(ctx());
      return to ? (await createBackup(db, to, { signal: closing?.signal, read: disk.read })).name : undefined;
    },
  });
}
const wishOf = ({ body }: RouteCall): InstallWish => ({ version: reqString(body, "version"), microphone: optBoolean(body, "microphone") === true });

/** `encryption` is what the user saw, where empty means none. Without it, such as from a script, the setting of now decides. */
const makeBackup = async ({ ctx, body }: RouteCall) => ({ backup: await createBackup(ctx.db, backupDir(ctx), { seen: "encryption" in body ? optString(body, "encryption") || null : undefined, signal: ctx.closing?.signal, read: ctx.disk.read }) });

/** A new passphrase, also in place of another one. `seen` stands for that one, as it was shown. */
async function lockBackups({ ctx, body }: RouteCall) {
  const passphrase = reqString(body, "passphrase");
  authorizeUserAction(ctx, "settings_change", "a passphrase for new backups");
  return { encryption: await encryptBackups(ctx.db, passphrase, optString(body, "seen") || null) };
}

function unlockBackups({ ctx, params }: RouteCall) {
  authorizeUserAction(ctx, "settings_change", "new backups without encryption");
  stopEncryptingBackups(ctx.db, params[0]!);
  return { encryption: null };
}

/** Checks the backup and gets it ready. It takes the place of the workspace when solumd starts the next time. */
async function restoreBackup({ ctx, body }: RouteCall) {
  const name = reqString(body, "name");
  if (optBoolean(body, "confirm") !== true) throw new InputError("confirm must be true to replace the workspace with a backup.");
  const seen = { workspace: reqString(body, "workspace"), folder: reqString(body, "folder"), digest: reqString(body, "digest") };
  if (ctx.recoveryOnly) return withRecoveryChoice(ctx, body, async (journal, pending, workspaceId) => {
    if (pending && !pending.done) throw new HttpError(409, "A backup is already ready. Cancel that exact restore before making another recovery choice.");
    const folder = recoveryBackupFolder(ctx);
    if (!folder) throw new InputError("Choose a folder for backups first.");
    if (!workspaceId) throw new HttpError(409, "This workspace has no pinned identity to restore a backup into. Choose an empty workspace instead.");
    return { restore: await prepareRestore({ workspaceDir: ctx.workspaceDir }, folder, name, seen, optString(body, "passphrase"), { confirmRecovery: { journal, workspaceId } }), restartRequired: true };
  });
  authorizeUserAction(ctx, "delete_record", `the workspace, to be replaced by ${name}`);
  const folder = backupDir(ctx);
  if (!folder) throw new InputError("Choose a folder for backups first.");
  return { restore: await prepareRestore(ctx.db, folder, name, seen, optString(body, "passphrase"), { read: ctx.disk.read }) };
}

/** A confirmed and journal-bound empty choice is durable. Never open the workspace in this waiting process. */
async function continueEmpty({ ctx, body }: RouteCall) {
  if (!ctx.recoveryOnly) throw new InputError("Solum is not waiting for a recovery choice.");
  return withRecoveryChoice(ctx, body, async (journal, pending, workspaceId) => {
    if (pending && !pending.done) throw new HttpError(409, "A backup is already ready. Cancel that exact restore before making another recovery choice.");
    try {
      const recovery = await resolveRecoveryAsEmpty(ctx.workspaceDir, { expectedJournal: journal, ...(workspaceId !== undefined && { expectedWorkspaceId: workspaceId }) });
      ctx.databaseRecovery = recovery;
      ctx.recoveryRestartRequired = true;
      return { recovery, restartRequired: true };
    } catch (error) {
      throw new HttpError(409, (error as Error).message);
    }
  });
}

async function cancelWaitingRestore({ ctx, params, body }: RouteCall) {
  if (!ctx.recoveryOnly) {
    await cancelRestore(ctx.workspaceDir, params[0]!);
    return { restore: null };
  }
  return withRecoveryChoice(ctx, body, async (_, pending) => {
    if (!pending || pending.done || pending.id !== params[0] || pending.backup.digest !== reqString(body, "digest")) {
      throw new HttpError(409, "Another restore waits by now, or none. Nothing was cancelled. Look at it again.");
    }
    await cancelRestore(ctx.workspaceDir, pending.id);
    return { restore: null };
  });
}

/** Marks the ones that the user has seen, and answers with how things are then. */
async function seeNotices({ ctx, body }: RouteCall) {
  const ids = optStrings(body, "ids");
  if (!ids) throw new InputError("ids must be a list.");
  await new Notices(ctx.db, ctx.memoryHub).markSeen(ids);
  return ctx.waiting.list();
}

/** A press of the user after the keychain did not answer. What has waited for it goes on at once. `answered` is false when it still says nothing. */
async function askKeychainAgain({ ctx }: RouteCall) {
  const answered = await passwordGate(ctx.db.workspaceDir).tryAgain();
  if (answered) { ctx.channels.hint(); void ctx.calendars.unlocked(); }
  return { answered, ...await ctx.waiting.list() };
}

/** Only the number, and left out while it is not known. In Setup there is no bell, so nothing waits on the icon either. */
function waitingOnIcon({ db, waiting }: SolumContext): { waiting?: number } {
  const { noticeBadge, onboardingCompleted } = getSettings(db).general, count = noticeBadge && onboardingCompleted ? waiting.current() : 0;
  return count === undefined ? {} : { waiting: count };
}

function harnessState({ ctx }: RouteCall) {
  return { rules: new Harness(ctx.db).current() };
}

/** Of one scope, or the ones that an answer names. */
function harnessVersions({ ctx, query }: RouteCall) {
  const ids = optString(query, "ids");
  if (ids !== undefined) return { versions: new Harness(ctx.db).used(ids.split(",").map(Number).filter(Number.isSafeInteger)) };
  return { versions: new Harness(ctx.db).versions(reqString(query, "scope"), optCount(query, "limit")) };
}

function saveHarness({ ctx, body }: RouteCall) {
  return { version: new Harness(ctx.db).save(reqString(body, "scope"), body.text) };
}

function restoreHarness({ ctx, params }: RouteCall) {
  return { version: found(new Harness(ctx.db).restore(Number(params[0])), "Version") };
}

/** `draft` holds text that is being edited, by scope. */
function previewHarness({ ctx, body }: RouteCall) {
  return { prompt: new Harness(ctx.db).compose(reqString(body, "model"), {
    task: optEnum(body, "task", MODEL_TASKS), onDevice: optBoolean(body, "onDevice"), draft: asObject(body.draft ?? {}, "draft"),
  }).prompt };
}

/** A few records that are known by their ids. */
function idList(query: Input) {
  let ids: unknown;
  try { ids = JSON.parse(reqString(query, "ids")); } catch { /* It is refused below. */ }
  if (!Array.isArray(ids) || ids.length > 200 || !ids.every((id) => typeof id === "string")) throw new InputError("ids must be a JSON list of at most 200 ids.");
  return ids as string[];
}

async function bootstrap({ ctx, query }: RouteCall) {
  if (ctx.recoveryOnly) {
    // Read-only recovery status: no database is open, so nothing else is read or changed.
    const folder = recoveryBackupFolder(ctx);
    return {
      workspaceDir: ctx.workspaceDir,
      workspaceKey: ctx.workspaceKey,
      recoveryOnly: true,
      readOnly: true,
      databaseIntegrity: ctx.databaseIntegrity,
      databaseRecovery: ctx.databaseRecovery,
      ...(folder && { backupFolder: folder }),
      ...(recoveryJournalForChoice(ctx) && { recoveryJournal: ctx.recoveryJournal }),
      ...(recoveryRestartRequired(ctx) && { restartRequired: true }),
    };
  }
  const { dashboards, evaluated } = listDashboards(ctx);
  const [inventory, memory, schedule] = await Promise.all([
    query.resumeRevision ? recentModels(ctx) : observeModels(ctx,true), memoryStatus(ctx), schedulerStatus(ctx),
  ]);
  const homeModels=withRooms(ctx.db,modelChoices(ctx.db,inventory));
  const models=homeModels.filter(model=>!model.provider);
  const agentUrl = agentEndpoint(ctx.mcpEndpointUrl, getSettings(ctx.db).connections.tailscaleBridgeEnabled);
  // What an older workspace took over from today's defaults, said once (#939).
  const defaultsNotice = firstDayDefaultsNotice(ctx.db);
  return bootstrapResume(ctx.db,query.resumeRevision,{
    workspaceDir: ctx.workspaceDir,
    workspaceKey: ctx.workspaceKey,
    workspaceFilesystem: ctx.workspaceFilesystem,
    models,homeModels,
    ...bootstrapRecords(ctx.db, ctx.workspaceKey, query.recordsRevision),
    examples: examplesState(ctx.db),
    savedViews: new SavedViews(ctx.db).list(),
    dashboards,
    evaluatedDashboards: evaluated,
    activeMemorySystem: memory.active,
    memoryStatuses: memory.statuses,
    memoryProposals: memory.proposals,
    ...schedule,
    channels: channelStatus(ctx),
    agentServices: getDefaultAgentServices(agentUrl,{agents:ctx.inbox.agents(),inboxOpen:ctx.inboxServer.status().open&&!ctx.inboxServer.status().agentsOff}),
    // Only what can be used now.
    appPlugins: isSafeMode(ctx.workspaceDir) ? [] : ctx.appPlugins.known().filter(({ enabled }) => enabled),
    forestTakes: ctx.forest.info()?.conversations,
    grokBotMcpConfig: generateGrokBotMcpConfig(agentUrl),
    grokBotBridge: { command: bridgeCommand(ctx.mcpEndpointUrl), ...(ctx.bridgeSeenAt && { seenAt: ctx.bridgeSeenAt }) },
    capture: captureStatus(ctx),
    settings: getSettings(ctx.db),
    ...(defaultsNotice && { defaultsNotice }),
    budget: budgetStatus(ctx.db),
    incognito: incognitoState(ctx),
    computer: { ...computerAbilities(process.platform, process.env), ...(ctx.localSpeech && process.platform !== "darwin" && { speech: ctx.localSpeech.current() }) },
    // This Mac can write down a spoken message by itself. Which language is another question.
    ...(ctx.nativeSpeech?.hears && { speaksHere: true }),
    databaseIntegrity: ctx.databaseIntegrity,
    ...(ctx.databaseRecovery && { databaseRecovery: ctx.databaseRecovery }),
    activity: liveActivity(ctx),
    limits: providerLimitSnapshot(ctx.db),
    providerActivity: new UsageLog(ctx.db).providerActivity().filter(({ model }) => models.some(item => item.id === model && item.kind === "cli" && item.available)),
    ...securityStatus(ctx),
  });
}

function recordFields(body: Input) {
  return {
    body: optString(body, "body"),
    status: optEnum(body, "status", RECORD_STATUSES),
    priority: optEnum(body, "priority", PRIORITIES),
    tags: optStrings(body, "tags"),
    properties: body.properties === undefined ? undefined : asObject(body.properties, "properties"),
  };
}

function createRecord({ ctx, body }: RouteCall) {
  // What was written for one workspace never ends up in another one that the app does not know of yet.
  const workspace = optString(body, "workspace");
  if (workspace !== undefined && workspace !== ctx.workspaceDir) throw refuse(409, "Solum has another workspace open now, so nothing was saved there.");
  return {
    record: ctx.db.createRecord({
      ...recordFields(body),
      type: reqEnum(body, "type", RECORD_TYPES),
      title: reqString(body, "title"),
      dueAt: optDate(body, "dueAt"),
      startAt: optDate(body, "startAt"),
      endAt: optDate(body, "endAt"),
      repeat: optRepeat(body, "repeat"),
      provenance: "user_direct",
    }),
  };
}

function recordPatch(body: Input): UpdateRecordInput {
  const date = (key: string) => (body[key] === null ? null : optDate(body, key));
  return {
    ...recordFields(body),
    type: optEnum(body, "type", RECORD_TYPES),
    title: optString(body, "title"),
    dueAt: date("dueAt"),
    startAt: date("startAt"),
    endAt: date("endAt"),
    repeat: body.repeat === null ? null : optRepeat(body, "repeat"),
  };
}

/**
 * `seen` holds what the changed fields were for the user. When one is something else by now, nothing is saved. `scope` says whom a change of
 * a task that repeats is for: only this one, or all from here on.
 */
function updateRecord({ ctx, params, body }: RouteCall) {
  const { seen, scope: _, ...changes } = body, scope = optEnum(body, "scope", ["one", "series"] as const);
  if (changes.title !== undefined) reqString(changes, "title");
  const patch = recordPatch(changes);
  const was = (raw: Input): UpdateRecordInput => {
    const { repeat, ...others } = raw;
    // As it was given out, to compare it.
    return { ...recordPatch(others), ...(repeat !== undefined && { repeat: repeat === null ? null : asObject(repeat, "seen.repeat") as unknown as TaskRepeat }) };
  };
  return {
    record: found(seen === undefined ? ctx.db.updateRecord(params[0]!, patch, UI_ACTOR, scope)
      : ctx.db.updateRecordIf(params[0]!, was(asObject(seen, "seen")), patch, UI_ACTOR, scope), "Record"),
  };
}

/** Leaves this one time of a task out. The next one is there then. */
const skipTask: Handler = ({ ctx, params }) => found(skipRepeat(ctx.db, params[0]!, UI_ACTOR), "Record");

function deleteRecord({ ctx, params }: RouteCall) {
  const id = params[0]!;
  found(ctx.db.getRecord(id), "Record");
  authorizeUserAction(ctx, "delete_record", id);
  return { deleted: new RecordTrash(ctx.db).put(id, UI_ACTOR) };
}

/** What has become of a note that the chat saved. */
const savedNote: Handler = ({ ctx, params,query,workspaceSeen }) => {
  if(workspaceSeen!==ctx.workspaceKey)throw new HttpError(409,"The shared conversation is for another workspace. Refresh it.");
  return new RecordTrash(ctx.db).untouched(params[0]!,reqString(query,"receipt"));
};
/** Takes such a note back, and only while it is as it was saved. Looked at and moved in one step, so a change that comes in meanwhile is kept. */
const undoSavedNote: Handler = ({ ctx, params,body,workspaceSeen }) => {
  if(workspaceSeen!==ctx.workspaceKey)throw new HttpError(409,"The shared conversation is for another workspace. Refresh it.");
  authorizeUserAction(ctx, "delete_record", params[0]!);
  const now = new RecordTrash(ctx.db).putUntouched(params[0]!,reqString(body,"receipt"), UI_ACTOR);
  if (now.state === "changed") throw refuse(409, "This note was changed since it was saved, so it was not removed. Open it to delete it.");
  return now;
};

const sameWorkspace = ({ ctx, workspaceSeen }: RouteCall) => {
  if (workspaceSeen !== ctx.workspaceKey) throw new HttpError(409, "The shared conversation is for another workspace. Refresh it.");
};
/** What has become of a change by the assistant or an agent. */
const recordChange: Handler = (call) => {
  sameWorkspace(call);
  const { ctx, params: [id, receipt] } = call, now = new ChangeReceipts(ctx.db).look(id!, receipt!), change = ctx.calendars.changeOf(id!, receipt!), info = change && ctx.calendars.changeInfo(change);
  // What a calendar has made of it since, such as another day in its row, does not keep it from being taken back there.
  return now.state === "changed" && info && info.undo && !info.guests ? { ...now, state: "current" } : now;
};
/** Takes exactly that change back, and only while the record is as the change left it. What it says then is the state after that. */
const undoRecordChange: Handler = async (call) => {
  sameWorkspace(call);
  const { ctx, params: [id, receipt] } = call, receipts = new ChangeReceipts(ctx.db), calendarChange = ctx.calendars.changeOf(id!, receipt!);
  // It has gone to a calendar as well, or is on its way there, so it is taken back there too.
  if (calendarChange) {
    if (!(await undoInCalendar(ctx, calendarChange))) throw refuse(409, "This was changed after that, so it was not undone. Look at what differs.");
    return receipts.look(id!, receipt!);
  }
  if (receipts.look(id!, receipt!).made === "create") authorizeUserAction(ctx, "delete_record", id!);
  const now = receipts.undo(id!, receipt!, UI_ACTOR);
  if (now.state === "changed" || now.state === "unverified") throw refuse(409, "This was changed after that, so it was not undone. Look at what differs.");
  return now;
};

/** Of an event in a calendar or a task in a list: what the app has to know before it is changed. Null for every other record. */
const calendarEvent: Handler = ({ ctx, params }) => { found(ctx.db.getRecord(params[0]!), "Record"); return { event: ctx.calendars.eventFacts(params[0]!), task: ctx.calendars.taskFacts(params[0]!) }; };
/** Changes or deletes an event that repeats or has guests, in its calendar too, for as much of the row as the user has said. It answers once the calendar has heard of it, or when that takes too long. */
async function changeCalendarEvent({ ctx, params, body }: RouteCall) {
  const id = params[0]!, op = reqEnum(body, "op", ["edit", "delete"] as const), scope = reqEnum(body, "scope", ["one", "following", "all"] as const), guests = optString(body, "guests");
  const patch = op === "edit" ? recordPatch(asObject(body.changes, "changes")) : undefined, seen = body.seen === undefined ? undefined : recordPatch(asObject(body.seen, "seen"));
  const record = found(ctx.db.getRecord(id), "Record"), account = ctx.calendars.accountOfEvent(id);
  if (patch?.title !== undefined && !patch.title.trim()) throw new InputError("title must not be empty.");
  if (op === "delete") authorizeUserAction(ctx, "delete_record", `${scope === "one" ? "one time" : scope === "following" ? "this and the following times" : "all"} of an event, in its calendar too: ${id}`);
  if (guests !== undefined) authorizeUserAction(ctx, "send_message", `the guests of an event may get a message from its calendar: ${id}`);
  const made = found(ctx.calendars.changeEvent(id, { op, scope, ...(patch && { patch }), ...(seen && { seen }), ...(guests !== undefined && { guests }) }, UI_ACTOR, { by: "user" }), "Record");
  if (made.id && account) await ctx.calendars.heard(account);
  return { record: ctx.db.getRecord(id), title: record.title, change: made.id ? ctx.calendars.changeInfo(made.id) ?? null : null };
}
/** Takes such a change back, here and in the calendar. False when it cannot be done any more. */
async function undoInCalendar(ctx: SolumContext, change: string, guests?: string): Promise<boolean> {
  if (guests !== undefined) authorizeUserAction(ctx, "send_message", `the guests of an event may get a message from its calendar: ${change}`);
  const { undone, account } = ctx.calendars.undoEvent(change, UI_ACTOR, guests);
  if (undone && account) await ctx.calendars.heard(account);
  return undone;
}
const undoCalendarChange: Handler = async ({ ctx, params, body }) => {
  const undone = await undoInCalendar(ctx, params[0]!, optString(body, "guests"));
  return { undone, change: ctx.calendars.changeInfo(params[0]!) ?? null };
};

const linkRecords = (on: boolean): Handler => ({ ctx, params }) =>
  ({ record: found(setPartOf(ctx.db, params[0]!, params[1]!, on), "Record") });

/** For <img>. Every other kind of file, SVG with its scripts included, is refused. */
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/** An attached picture, by what the file is and not by what its name or the upload said. One that only some windows can show is made anew where that is possible. */
async function attachedImage({ ctx, params }: RouteCall) {
  const file = found(attachedFile(ctx, params[0]!), "Attachment");
  const asItIs = (file.bytes ? Promise.resolve(file.bytes).then(shownImage) : readAttachedImage(ctx, file.meta)).catch((error: unknown) => {
    if (error instanceof HttpError && error.status === 415) return error;
    throw error;
  });
  const shown = await asItIs;
  if (!(shown instanceof HttpError) && !shown.dataUrl.startsWith("data:image/heic")) return shown;
  const dataUrl = await ctx.fileReading.shown(file);
  if (dataUrl) return { dataUrl };
  if (shown instanceof HttpError) throw shown;
  return shown;
}

async function readAttachedImage(ctx: SolumContext, file: AttachmentMeta) {
  // The file can be another one than at the upload, so what is opened now decides. It reads one byte more than allowed at most.
  const handle = await open(path.join(ctx.workspaceDir, file.relativePath)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw refuse(404, "The file of this picture is missing.");
    throw error;
  });
  let bytes: Buffer;
  try {
    const { size } = await handle.stat();
    const room = Buffer.alloc(Math.min(size, MAX_IMAGE_BYTES) + 1);
    const { bytesRead } = await handle.read(room, 0, room.length, 0);
    if (size > MAX_IMAGE_BYTES) throw refuse(415, "This picture is too large to show.");
    bytes = room.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
  return shownImage(bytes);
}
function shownImage(bytes: Buffer) {
  if (bytes.length > MAX_IMAGE_BYTES) throw refuse(415, "This picture is too large to show.");
  const type = mediaType("picture", bytes);
  if (!type) throw refuse(415, "This file is not a picture that Solum can show.");
  return { dataUrl: `data:${type};base64,${bytes.toString("base64")}` };
}

/** Only a picture shown by the timeline's frame query, never a chat or note attachment. */
async function timelineImage({ ctx, params }: RouteCall) {
  const id=params[0]!;
  // Frames of the Timeline are moments, kept in their own store (#957): only their first picture is shown here.
  const owner=ctx.db.sqlite.prepare(`SELECT m.id FROM moments m JOIN attachments a ON a.moment_id=m.id
    WHERE a.id=? AND m.kind<>'transcript'
    AND a.id=(SELECT candidate.id FROM attachments candidate WHERE candidate.moment_id=m.id AND (candidate.kind='image' OR candidate.mime_type LIKE 'image/%') ORDER BY candidate.rowid LIMIT 1)`).get(id);
  if(!owner) throw refuse(404,"It is no longer in your list.");
  const file=found(ctx.db.getAttachment(id),"Attachment");
  return readAttachedImage(ctx,file);
}

/** Only the pictures of the open question about sending a picture of the screen outside this computer (#520), and only while it waits. */
async function pictureQuestionImage({ ctx, params }: RouteCall) {
  const picture = ctx.toolRuns.get(params[0]!)?.run.openPicture?.();
  if (!picture) throw refuse(404, "This question is no longer open, so nothing was done. Ask again.");
  const file = found(ctx.db.getAttachment(picture.attachmentId), "Attachment");
  const shown = await readAttachedImage(ctx, file);
  // The whole screen that goes out beside the marked part (#954): shown from the same open question only.
  if (!picture.wholeAttachmentId) return shown;
  const whole = found(ctx.db.getAttachment(picture.wholeAttachmentId), "Attachment");
  return { ...shown, wholeDataUrl: (await readAttachedImage(ctx, whole)).dataUrl };
}

function timelineContext({ctx}:RouteCall) {
  const settings=getSettings(ctx.db);
  // The narrow voice fields of the screen that somebody draws on (#954): which language to speak, whether the sound may go to a speech
  // engine that leaves this computer, whether the words are sent at once, whether this Mac writes speech down by itself, private mode
  // and incognito. Nothing else of the settings.
  return {workspaceKey:ctx.workspaceKey, appearance:settings.appearance, language:settings.general.language, shortcut:settings.general.globalShortcut, identity:{assistantName:settings.general.assistantName,assistantIcon:settings.general.assistantIcon},homeLocalOnly:settings.privacy.homeLocalOnly,defaultModel:defaultModelOf(settings.models),pictureOutside:settings.privacy.pictureOutside,
    voice:{language:settings.general.voiceLanguage,elsewhere:settings.general.voiceElsewhere,sendOnRelease:settings.general.voiceSendOnRelease,privateMode:settings.privacy.privateMode,speaksHere:ctx.nativeSpeech?.hears===true,incognito:isIncognito(ctx.db)}};
}

/** An answer that is a file. Its first bytes said that it is safe to give out as this type. */
class FileAnswer {
  constructor(readonly file: FileHandle, readonly type: string, readonly size: number) {}
}

/** One that is in memory. */
class BytesAnswer {
  constructor(readonly bytes: Buffer) {}
}

async function attachedSound({ ctx, params }: RouteCall) {
  const { relativePath } = found(ctx.db.getAttachment(params[0]!), "Attachment");
  const file = await open(path.join(ctx.workspaceDir, relativePath)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") throw refuse(404, "The file of this recording is missing.");
    throw error;
  });
  try {
    const start = Buffer.alloc(16);
    await file.read(start, 0, 16, 0);
    const type = mediaType("sound", start);
    if (!type) throw refuse(415, "This file is not a recording that Solum can play.");
    return new FileAnswer(file, type, (await file.stat()).size);
  } catch (error) {
    await file.close();
    throw error;
  }
}

/** Same read-only speech status for the meeting page and its exact actions. */
function meetingSpeechStatus(ctx:SolumContext,id:string){
  const completion=new MeetingCompletion(ctx.db).status(id),progress=ctx.nativeSpeech?.progress(id);
  return {completion,speech:{here:ctx.nativeSpeech?.available===true,canAsk:ctx.nativeSpeech?.canRetry(id)===true,...(progress&&{progress})}};
}

/**
 * Who may have a recording turned into text: the app, for the workspace that it shows. The packaged app proves that it is it. A solumd that
 * somebody has started from the source has nobody who could, so there the two headers have to do, which no website can send.
 */
const mayTranscribe = ({ ctx, asked, managed, taskAuthorized, workspaceSeen }: RouteCall) => !!taskAuthorized || !managed && asked && !ctx.recoveryOnly && workspaceSeen === ctx.workspaceKey && workspaceKey(ctx.db) === ctx.workspaceKey;

/** What is needed for that on a computer whose system does not do it. `null` where it does. */
const speechSetup: Handler = async (call) => {
  if (!mayTranscribe(call)) throw new HttpError(403, "Authenticated workspace speech request required.");
  return { setup: await call.ctx.localSpeech?.setup() ?? null };
};
const withLocalSpeech = (work: (speech: LocalSpeech, call: RouteCall) => Promise<void>): Handler => async (call) => {
  const speech = call.ctx.localSpeech;
  if (!mayTranscribe(call) || !speech) throw new HttpError(403, "Authenticated workspace speech request required.");
  await work(speech, call);
  return { setup: await speech.state() };
};
/** With the path and the file that the user has seen. Before this, the program was not started once. */
const useSpeechProgram = withLocalSpeech(async (speech, { ctx, body }) => {
  await speech.use(reqString(body, "path"), reqString(body, "digest"), (path) => authorizeUserAction(ctx, "settings_change", `turn recordings into text with ${path}`));
  notePermissions(ctx, "user");
});
const forgetSpeechProgram = withLocalSpeech(async (speech, { ctx }) => {
  authorizeUserAction(ctx, "settings_change", "turn no more recordings into text with whisper.cpp");
  await speech.forget();
  notePermissions(ctx, "user");
});
/** With the size that the user has seen. It is the yes to exactly that. */
const getSpeechModel = withLocalSpeech(async (speech, { ctx, body }) => {
  await speech.start(reqString(body, "model"), optCount(body, "bytes") ?? -1, ({ file, bytes }) => authorizeUserAction(ctx, "http_post", `get the speech model ${file} from huggingface.co, ${bytes} bytes`));
});
const stopSpeechModel = withLocalSpeech((speech) => speech.stop());
const removeSpeechModel = withLocalSpeech(async (speech, { ctx, params }) => {
  const model = speech.modelOf(params[0]!);
  if (!model) throw new HttpError(404, "Model not found.");
  if (ctx.nativeSpeech?.running()) throw refuse(409, "A recording is being transcribed with it now. Wait until that is done, or stop it.");
  authorizeUserAction(ctx, "delete_record", `the speech model ${model.file}, ${model.bytes} bytes`);
  await speech.remove(model.id);
});

/** What is spoken, such as ko-KR, or auto when Solum has to find that out. */
function optSpoken(body: Input): string | undefined {
  const language = optString(body, "language");
  if (language !== undefined && language !== ANY_LANGUAGE && !/^[a-z]{2,3}-[A-Z]{2}$/.test(language)) throw new InputError("language must be such as ko-KR, or auto.");
  return language;
}
/** Only the app itself, for the workspace that it shows, as for a recording that is transcribed. Nothing of it while Solum is incognito, because the sound needs a file. */
const spoken = (handler: (speech: NativeSpeechService, language: string, call: RouteCall) => Promise<unknown>, ...allowed: string[]): Handler => (call) => {
  const { ctx, body, taskAuthorized } = call, language = optSpoken(body);
  if (!taskAuthorized || !ctx.nativeSpeech) throw new HttpError(403, "Authenticated workspace speech request required.");
  if (isIncognito(ctx.db)) throw told(IncognitoError, "Solum is incognito, so it records nothing. Leave that first.");
  if (Object.keys(body).some((key) => key !== "language" && !allowed.includes(key))) throw new InputError(`Speech accepts only ${["language", ...allowed].join(" and ")}.`);
  if (!language) throw new InputError("language must be such as ko-KR, or auto.");
  return handler(ctx.nativeSpeech, language, call);
};
/** The words of a message that was spoken. The sound is in no database, and in a file only for as long as the recognition needs it. */
const recognizeSpoken = spoken(async (speech, language, { body, signal }) => {
  const sound = decodeBase64(optString(body, "wavBase64") ?? "");
  if (!isSpokenSound(sound)) throw new HttpError(415, "wavBase64 must be a WAV of at most two minutes, with 16-bit samples of one channel at 16 kHz.");
  return speech.hear(sound, language, signal);
}, "wavBase64");
/** In which languages this Mac would hear it by itself, or why it does not. No sound is needed for that. */
const checkSpoken = spoken(async (speech, language) => { const found = await speech.languages(language); return typeof found === "string" ? { reason: found } : { languages: found }; });

/** While the user records or wants to, the disk is looked at again when the last look is older than this. */
const ROOM_AGE_MS = 5000;

/** With the lease of the window that records, or for a record whose recording a user wants to end from another one. */
function endRecording(call: RouteCall) {
  const { ctx, body, asked } = call;
  const recordings = new Recordings(ctx.db), lease = optString(body, "lease");
  const requestedComplete=optBoolean(body,"completed")===true, complete=requestedComplete&&asked;
  // Only the exact owning window can attest a normal completed manual stop.
  // Missing/false (older clients, interrupted or recovered recording) preserves
  // accepted audio without enrolling a post-meeting transcript/summary.
  if(requestedComplete&&lease===undefined)throw new InputError("A completed recording needs its owning lease.");
  const language=optSpoken(body);
  const record=lease === undefined ? recordings.end(reqString(body, "recordId")) : recordings.stop(lease,undefined,complete,language);
  ctx.nativeMeetingRuntime?.quiet(lease);
  if(record&&complete&&mayTranscribe(call))ctx.nativeSpeech?.offer(record.id);
  return {record};
}

/** A sound or a film that was recorded elsewhere. The window has sent it before this. */
async function addRecordedFile(call: RouteCall) {
  const { ctx, body, signal } = call, { changedAt } = body, title = reqString(body, "title").trim().slice(0, 200), language = optSpoken(body);
  const source = ctx.comingFiles.take(reqString(body, "pieces"));
  try {
    const record = await addMeeting(ctx.db, ctx.fileReading.helper, source, { title, language, ...(typeof changedAt === "number" && { changedAt }) }, signal);
    if (mayTranscribe(call)) ctx.nativeSpeech?.offer(record.id);
    return { record };
  } finally {
    await rm(source, { force: true });
  }
}

function rowId(value: string | undefined, name: string): number {
  if (!/^\d{1,15}$/.test(value ?? "")) throw new InputError(`${name} must be a whole number.`);
  return Number(value);
}

function restoreRecord({ ctx, params }: RouteCall) {
  return { record: found(new RecordTrash(ctx.db).restore(rowId(params[0], "The id"), UI_ACTOR), "Record in the trash") };
}

function purgeRecord({ ctx, params }: RouteCall) {
  const id = rowId(params[0], "The id");
  authorizeUserAction(ctx, "delete_record", `${id} in the trash, for good`);
  const result = new RecordTrash(ctx.db).purge(id);
  if (!result.removed) throw new HttpError(404, "Record in the trash not found.");
  return result;
}

/** `through` comes with the list that the user has seen. What was deleted after that stays. */
function emptyTrash({ ctx, query }: RouteCall) {
  const through = rowId(optString(query, "through"), "through");
  authorizeUserAction(ctx, "delete_record", `everything in the trash up to ${through}, for good`);
  return new RecordTrash(ctx.db).empty(through);
}

function recordHistory({ ctx, params }: RouteCall) {
  const id = params[0]!, { createdAt, provenance } = found(ctx.db.getRecord(id), "Record"), receipts = new ChangeReceipts(ctx.db);
  return { changes: new RecordTrash(ctx.db).history(id).map((change) => ({ ...change, ...(change.receipt && { receipt: { ...change.receipt, state: receipts.look(id, change.receipt.id).state } }) })), createdAt, provenance };
}

function revertRecord({ ctx, params, body }: RouteCall) {
  const { before } = body;
  if (typeof before !== "number") throw new InputError("before must be the id of a change.");
  return { record: found(new RecordTrash(ctx.db).revert(params[0]!, before, UI_ACTOR), "Change") };
}

/** Without `confirm`, it only says what would be removed. */
async function cleanStorage({ ctx, body }: RouteCall) {
  // What the user has seen in the app and said yes to.
  const receipt = optString(body, "receipt");
  if (receipt) {
    const before = reqString(body, "before");
    if (optBoolean(body, "confirm") !== true) throw new InputError("confirm must be true to remove the captures of a plan.");
    authorizeUserAction(ctx, "delete_record", `the captures of a plan from before ${before}`);
    return { removed: true, ...(await new CaptureStorage(ctx.db).cleanPlanned(before, receipt)) };
  }
  const { olderThanDays } = body;
  if (typeof olderThanDays !== "number") throw new InputError("olderThanDays must be a number.");
  const storage = new CaptureStorage(ctx.db);
  const plan = storage.plan(olderThanDays);
  if (optBoolean(body, "confirm") !== true) return { removed: false, ...plan };
  authorizeUserAction(ctx, "delete_record", `${plan.captures} captures older than ${olderThanDays} days`);
  return { removed: true, ...(await storage.clean(olderThanDays)) };
}

function decodeBase64(value: unknown): Buffer {
  if (typeof value !== "string") throw new InputError("contentBase64 must be a string.");
  const data = value.replace(/^data:[^,]{0,300};base64,/, "").replace(/\s+/g, "");
  // Buffer.from is deliberately forgiving: it discards bad characters, malformed padding and unused bits.
  // Accept the existing whitespace/data-URL forms and canonical Base64 with or without terminal padding.
  const bare = data.replace(/={1,2}$/, "");
  const padding = data.length - bare.length, tail = bare.length % 4;
  const last = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(bare.slice(-1));
  if (/[^A-Za-z0-9+/]/.test(bare) || tail === 1 ||
      (padding !== 0 && padding !== 4 - tail) ||
      // The final sextet has four unused bits for one byte, or two for two bytes. Check without re-encoding a large upload.
      (tail === 2 && (last & 15) !== 0) || (tail === 3 && (last & 3) !== 0)) {
    throw new InputError("contentBase64 is not valid base64.");
  }
  return Buffer.from(data, "base64");
}

/** `pieces` names a large file that has come before this. */
async function upload({ ctx, body }: RouteCall) {
  const recordId = optString(body, "recordId"), pieces = optString(body, "pieces");
  const file = { name: reqString(body, "name"), mimeType: optString(body, "mimeType"), kind: optEnum(body, "kind", ATTACHMENT_KINDS) };
  if (pieces === undefined && recordId === undefined && (optBoolean(body, "incognito") || isIncognito(ctx.db))) return { attachment: attachHere(ctx, { ...file, bytes: decodeBase64(body.contentBase64) }) };
  if (recordId !== undefined) found(ctx.db.getRecord(recordId), "Record");
  if (pieces === undefined) return { attachment: ctx.db.addAttachment({ ...file, bytes: decodeBase64(body.contentBase64), recordId }) };
  const from = ctx.comingFiles.take(pieces);
  try { return { attachment: ctx.db.addAttachment({ ...file, bytes: { from }, recordId }) }; } finally { await rm(from, { force: true }); }
}

function createDashboard({ ctx, body }: RouteCall) {
  const dashboard = ctx.db.createDashboard({
    title: reqString(body, "title"),
    description: optString(body, "description"),
    prompt: optString(body, "prompt"),
    widgets: parseWidgets(body.widgets),
  });
  return { dashboard, evaluated: ctx.db.evaluateDashboard(dashboard.id) };
}

function attachmentsOf({ db }: SolumContext, ids: string[]): AttachmentMeta[] {
  if (!ids.length) return [];
  const attachments = new Map(db.listAttachments().map((item) => [item.id, item]));
  return ids.map((id) => found(attachments.get(id), "Attachment"));
}

/** A file that is attached, of One DB or held in memory while Solum is incognito. */
const attachedFile = (ctx: Pick<SolumContext, "db" | "incognito">, id: string): AttachedFile | undefined => { const meta = ctx.db.getAttachment(id); return meta ? { meta } : ctx.incognito.file(id) ?? undefined; };
/**
 * What the files of a message give whoever gets it. Attaching them was the yes, so nothing is asked. But what stays on this computer
 * stays here, and in private mode no picture goes out, because nothing can be taken out of it.
 */
const attachedOf = (ctx: SolumContext, seen: SeenFile[], staysHere: boolean, before = 0): AttachedFiles | undefined => attachedFiles(seen, {
  before, sees: async (modelId) => {
    const { seesPictures, onThisComputer } = await pictureSupport(ctx.db, modelId, { noFile: isIncognito(ctx.db) });
    return seesPictures && (onThisComputer || !staysHere && !privateMode(ctx.db).on);
  },
});

/** How many of the last messages can give files to the next one. Where nobody decides whether it needs them, fewer do. */
const EARLIER_TURNS = 30, LAST_TURNS = 4;
/** `ago`: how many messages before the last one it came. */
type EarlierFile = AttachedFile & { ago: number };
/**
 * What was attached to earlier messages, the newest first and each name once. A picture of the screen that was marked there is none of
 * these: it went with that message alone, as the user has decided about it.
 */
async function earlierFiles(ctx: SolumContext, messages: readonly (readonly { id: string }[])[], now: readonly { id: string }[] = []): Promise<EarlierFile[]> {
  const files = new Map<string, EarlierFile>(), taken = new Set(now.map(({ id }) => id));
  for (const [ago, message] of messages.entries()) {
    const there = message.flatMap(({ id }) => attachedFile(ctx, id) ?? []), metas = there.map(({ meta }) => meta), pair = annotationCropPair(metas);
    const mark = pair && (await ctx.fileReading.text({ meta: pair.text })).text.includes(ANNOTATION_CROP_MARKER) ? [pair.text, pair.picture, annotationWholePicture(metas, pair.picture)] : [];
    for (const file of there) if (!mark.includes(file.meta) && !taken.has(file.meta.id) && !files.has(file.meta.name) && files.size < MAX_FILES) files.set(file.meta.name, { ...file, ago });
  }
  return [...files.values()];
}
const fromEarlier = async (ctx: SolumContext, files: readonly AttachedFile[], signal: AbortSignal, live?: AnswerLive): Promise<SeenFile[]> => (await ctx.fileReading.seen(files, signal, toldIn(live))).map((file) => ({ ...file, earlier: true }));
/** Says in the running message which of its files it waits for. */
const toldIn = (live: AnswerLive | undefined): Waits | undefined => live && ((file) => live.doing(file && { kind: file.heard ? "hearing" : "reading", name: file.name }));

/** What the files of a message give the model, and the picture of a marked part of a Timeline frame when it goes along (#520). */
interface PictureSnippets { attached?: AttachedFiles; images: ModelImage[]; crop?: { destination: "local" | "cloud" }; pictureOnce?: true; /** A part of the screen was marked. */ mark?: true; /** Whom Quota asks about it, because that one sees the picture. */ sees?: string }

/**
 * Whether a model can be given pictures, whether it is one of this computer, and who would get it if not (#520).
 * Only a model that positively sees pictures gets the picture, and the model's own metadata is asked right now.
 */
async function pictureSupportOf(ctx: SolumContext, modelId: string | undefined, staysHere = false): Promise<{ seesPictures: boolean; onThisComputer: boolean; to: PictureConsentTo }> {
  if (!modelId || isChoosing(modelId)) return { seesPictures: false, onThisComputer: false, to: { kind: "unknown" } };
  // Who would get it is what the place of the model says (another computer by OLLAMA_HOST, the company Ollama for a
  // model of its cloud, a company for one of its API, or unknown).
  const place = await placeOf(modelId).catch(() => ({ at: "unknown" as const }));
  const to: PictureConsentTo = place.at === "provider" || place.at === "host" ? { kind: place.at === "provider" ? "company" : "computer", name: place.name } : { kind: "unknown" };
  // Where no picture may go to a model elsewhere anyway — incognito, a message that stays on this computer, or the
  // choice "only an AI on this computer" — a program is not even asked for its help.
  const provider = providerOfChoice(modelId);
  if ((provider === "claude" || provider === "codex") && (staysHere || isIncognito(ctx.db) || getSettings(ctx.db).privacy.pictureOutside === "local_only")) return { seesPictures: false, onThisComputer: false, to };
  const support = await pictureSupport(ctx.db, modelId);
  return { ...support, to: support.onThisComputer ? { kind: "unknown" } : to };
}

/**
 * What the files of a message give the model, and the picture of a marked part of a Timeline frame when it goes along (#520).
 * `ask` is given when a window can answer about a picture that would go to a model outside this computer: the user is
 * asked once, with the picture, the model and the company or computer that gets it. Without it (a waiting message, a
 * phone, a job) no picture goes until the user has chosen, and the text says so.
 */
async function attachmentSnippets(ctx: SolumContext, items: AttachmentMeta[], modelId?: string, ask?: AskPicture, staysHere = false, signal?: AbortSignal, live?: AnswerLive): Promise<PictureSnippets> {
  const seen = await ctx.fileReading.seen(items.map((meta) => ({ meta })), signal, toldIn(live)), images: ModelImage[] = [];
  // The two files of a mark on a Timeline picture (#520): its text and the JPEG beside it.
  const pair = annotationCropPair(items);
  // Only the text that `homeMoment` wrote is the text of a mark; another pair of files is left as it is.
  if (!pair || !seen.find(({ meta }) => meta === pair.text)?.text.includes(ANNOTATION_CROP_MARKER)) return { attached: attachedOf(ctx, seen, staysHere), images };
  // The picture goes to the one that the user is asked about, so who that is has to be certain before.
  const sees = modelId && isChoosing(modelId) ? await whoSees(ctx.db, connectedPrograms(modelChoices(ctx.db, await recentModels(ctx))), staysHere, async (id) => (await pictureSupportOf(ctx, id, staysHere)).seesPictures) : undefined;
  modelId = modelId && screenChoice(ctx.db, sees ?? modelId).modelId;
  const marks = { mark: true as const, ...(sees && { sees }) };
  const bytes = await readFile(path.join(ctx.workspaceDir, pair.picture.relativePath)).catch(() => undefined);
  // The whole screen beside the marked part, when the app sent it along (#954): its own file, read and checked the same
  // way. It goes only together with the marked part, under the same decision and to the same place.
  const wholeItem = annotationWholePicture(items, pair.picture);
  const wholeBytes = wholeItem ? await readFile(path.join(ctx.workspaceDir, wholeItem.relativePath)).catch(() => undefined) : undefined;
  const jpegOk = (data: Buffer | undefined) => data !== undefined && data.length >= 2 && data.length <= ANNOTATION_CROP_BYTES_LIMIT && data[0] === 0xff && data[1] === 0xd8;
  // Fail-closed: when a whole picture is part of the message, every picture of it must be usable or none goes.
  const readable = jpegOk(bytes) && (!wholeItem || jpegOk(wholeBytes));
  const support = await pictureSupportOf(ctx, modelId, staysHere);
  // A message that stays on this computer is answered only by a model on it. Unless that model is positively a local
  // one with vision, the marked part is not given a picture (the text goes as before).
  const onThisComputer = support.onThisComputer || staysHere;
  const seesPictures = staysHere && !support.onThisComputer ? false : support.seesPictures;
  const decide = (oneTime = false) => {
    const { privacy } = getSettings(ctx.db);
    return decideAnnotationCropDelivery({
      modelSeesPictures: seesPictures, modelOnThisComputer: onThisComputer, incognito: isIncognito(ctx.db),
      homeLocalOnly: privacy.homeLocalOnly === true, privateMode: privateMode(ctx.db).on,
      offline: taskRoutingEnvironmentOf(ctx.db).offline === true, pictureReadable: readable,
      choice: privacy.pictureOutside, ...(oneTime && { oneTime: true }),
    });
  };
  let delivery = decide(), oneTime = false;
  // The first time a picture would go to a model outside this computer: ask. Nothing is sent before the answer.
  if (delivery.reason === "needs_consent" && ask && modelId) {
    const answer = await ask({
      model: modelId, to: support.to, attachmentId: pair.picture.id, attachmentName: pair.picture.name,
      ...(wholeItem && { wholeAttachmentId: wholeItem.id, wholeAttachmentName: wholeItem.name }),
    });
    if (answer === undefined) throw told(ModelError, "The question about the picture was closed, so nothing was sent.", undefined, "stopped");
    // All but "this time only" are remembered in the settings, for this computer alone.
    if (answer !== "this_time") updateSettings(ctx.db, { privacy: { pictureOutside: answer } });
    oneTime = answer === "this_time";
    // Look again at the settings and private mode as they are now, with the answer for this message.
    delivery = decide(oneTime);
  }
  // The user chose that only an AI on this computer gets it: neither the picture nor its text goes to a model elsewhere.
  if (delivery.blocked) throw told(ModelError, "You chose that screen pictures go only to an AI on this computer, so nothing was sent to {model}. Choose a model on this computer, or change it in Settings.", { model: modelId ?? "" });
  const pictureSaid = ({ name }: AttachmentMeta) => () => delivery.sendPicture ? `Attached image: ${name}` : `The picture ${name} is not attached to this message.`;
  const marked = new Map<SeenFile["meta"], NonNullable<SeenFile["instead"]>>([
    [pair.text, (text) => `${text}\n${annotationCropDeliveryNote(delivery.reason, wholeItem !== undefined)}`], [pair.picture, pictureSaid(pair.picture)], ...(wholeItem ? [[wholeItem, pictureSaid(wholeItem)] as const] : []),
  ]);
  // They are no pictures that were attached by hand, so they go only as it was decided here.
  const files = seen.map((file) => (marked.has(file.meta) ? { ...file, pictures: [], words: undefined, instead: marked.get(file.meta) } : file));
  if (delivery.sendPicture && jpegOk(bytes)) {
    images.push({ mimeType: "image/jpeg", dataBase64: bytes!.toString("base64") });
    // The whole screen goes second, under the same decision; the note above says which is which (#954).
    if (wholeItem && jpegOk(wholeBytes)) images.push({ mimeType: "image/jpeg", dataBase64: wholeBytes!.toString("base64") });
    return { attached: attachedOf(ctx, files, staysHere, images.length), images, ...marks, crop: { destination: delivery.destination }, ...(oneTime && { pictureOnce: true as const }) };
  }
  return { attached: attachedOf(ctx, files, staysHere), images, ...marks };
}

export interface Question {
  message: string;
  /** What was said in the same chat before. */
  history?: EarlierMessage[];
  attached?: AttachedFiles;
  modelId?: string;
  /** How long to think, for this message alone. */
  effort?: Effort;
  onDevice?: boolean;
  /** The model that may look up on the web what the user wrote. */
  web?: string;
  /** What tools of the user have answered about it, and which ones. */
  findings?: string;
  answered?: string[];
  /** With "answer_eval", a saved case is asked: like a turn of Home, but with nothing of a conversation, so there is nothing to save, propose or do. */
  usedFor?: "chat" | "channel" | "answer_eval";
  /** What came with the message that nobody here can look into, in a line of Solum's. For the model only: nothing is searched with it. */
  unseen?: string;
  files?: Pick<AttachmentMeta, "id" | "name">[];
  /** Pictures that go with the message to a model that positively sees pictures (#520). */
  images?: ModelImage[];
  /** The picture of a marked part goes along (#520): where it goes, for the sent log. */
  crop?: { destination: "local" | "cloud" };
  incognito?: boolean;
  /** Whether what is in memory and in One DB may go along. */
  reads?: boolean;
  /** Why this model is asked, when the user did not pick it for this moment. */
  because?: string;
  /** For a chat outside Home: what the model has to know of it. No word in the message makes a dashboard there. */
  situation?: string;
  /** Such a chat may read One DB and the memory like Home, and nothing else. `allow` says what may go there at all. */
  readOnly?: boolean;
  allow?: SourceFilter;
  /** It was written on another day, so “today” in it is not the present one. */
  earlierDay?: boolean;
  /** The IANA time zone of the phone that asked, when it named one. */
  timeZone?: string;
  /** When the message was written, for one that waited for its turn. */
  writtenAt?: string;
  /** Home requests only; channels/meeting answers do not use Home settings. */
  home?: HomePolicy;
  /** Shows the answer while it is written. */
  live?:AnswerLive;
  /** In-memory verified local lookup attachment; never persisted or automatically used as a model prompt. */
  localSearchSession?: VerifiedComposerSearch;
  /** Only canonical shared assistant turns carry this durable admission claim. */
  canonicalToken?:string;
  /** Only a message that the user has sent in the app itself, or from a phone of theirs, can order a Task. */
  taskAuthorized?:boolean;
  /** The request came from the app (X-Solum-Request), not an outside caller. */
  asked?:boolean;
  /** It came from a paired phone, so no program may do more than Manual for it. */
  fromDevice?:boolean;
  /** This is the answer to the message as the user has just sent it from the app. One that waits, is tried again or comes another way has not got this. Nor does one that has waited for the yes to where the user is. */
  direct?:boolean;
  /** A model on this computer answers in place of a service that was not reached. The turn is not one that has to stay here, so nothing of those that do goes into it. */
  standsIn?:boolean;
  /** The widget that the user has chosen to change with this message, by its id or by the one of its proposal in this chat. */
  widgetId?:string;
  /** Stable app conversation ID, independent of selected provider. */
  conversationId?:string;
  /** Asks the user for a yes to where they are. Only for a turn of the Home conversation, and only when that is switched on. */
  askWhere?:AskWhere;
  /** Asked from the small Quick Ask window: its answer gets no short line of Solum's own (#952). */
  quick?: boolean;
  /** The user answered "this time only" for the picture of this message (#520). */
  pictureOnce?: true;
  /** It is about a part that the user marked on the screen, so they wait there for an answer that can be a drawing (#954). */
  mark?: true;
}

/** The default can have changed since the user allowed a model to search or to use tools. */
function chosenModel(ctx: SolumContext, modelId: string | undefined, ...allowed: (string | undefined)[]): string {
  const chosen = chosenNow(ctx.db, modelId);
  if (allowed.some((id) => id && id !== chosen)) throw refuse(409, "Another model would do this now than the one you allowed it for, so nothing was sent. Check the model and try again.");
  return chosen;
}

/** Why nobody answered. A command that is there counts as an AI here, also when nobody is signed in to it. */
async function noAiReason(ctx:SolumContext,chosen:string):Promise<keyof typeof NO_AI_TEXTS> {
  const others=(await listModels(ctx)).some(model=>model.available&&model.id!==LOCAL_MODEL&&!isChoosing(model.id));
  return !others?"none":chosen===LOCAL_MODEL?"picked":"nobody";
}

type HomeAnswer=Awaited<ReturnType<typeof answerChatFromWeb>>&{
  contextSnippets:string[]; recordStats:ChatRequest["recordStats"];
  recordContext?:ChatRecordContext; memoryContext?:ChatMemoryContext; readSteps?:ToolStep[]; taskProposal?:HomeTaskProposal; note?:string; /** Told by the form of the message, so no AI was needed and it may be a turn that stays here. */ noteHere?:boolean; change?:HomeChange; project?:ProjectDecision;
};
/** The labels of sources in an answer, without those of sources that nobody has given it. */
function withLabels(text:string,{records,memories,steps}:HomeReadResult,cited?:(record:number)=>void):string{
  const memorySources=memories.reduce((sum,{citations})=>sum+citations.length,0);
  return text.replace(/\[([RMC])(\d+)\]/g,(label,kind:string,n:string)=>{
    if(kind==="C"){
      const sources=steps.flatMap(({sources=[]})=>sources),source=sources.find(source=>source.label===label);
      if(source&&cited)source.cited=true;
      // Without any, it is no label of Solum but something that the answer says.
      return source||!sources.length?label:"[?]";
    }
    const index=Number(n)-1;
    if(!Number.isSafeInteger(index)||index<0||index>=(kind==="R"?records.length:memorySources))return "[?]";
    if(kind==="R")cited?.(index);
    return label;
  });
}
/** What is kept with the answer of the text of a file. All of it is kept once, with the file. */
const FILE_START=2_000;
const startOfFile=(text:string)=>text.length>FILE_START?`${text.slice(0,FILE_START).trimEnd()}…`:text;
/** Answers with what the workspace knows. Changes nothing in it. `check` gets every text of the user that goes along, right before that. */
async function answerQuestion(ctx: SolumContext, { message, history:priorHistory, conversationId, attached, files = [], images, crop, pictureOnce, mark, modelId, effort, onDevice, web, findings, answered = [], usedFor, unseen, because, home, canonicalToken,taskAuthorized, widgetId, incognito, reads = true, asked, direct, fromDevice, situation, readOnly, allow, earlierDay, askWhere, quick, standsIn, live, timeZone, writtenAt }: Question, signal: AbortSignal, check?: QueueCheck):Promise<HomeAnswer> {  if (home) requireHomePolicy(ctx.db, home);
  const chosen = chosenModel(ctx, modelId, web);
  if(web&&!canSearchWeb(chosen))throw cannotSearch();
  const beforeSettings = getSettings(ctx.db);
  const fingerprint = (settings: typeof beforeSettings) => JSON.stringify([settings.models, settings.memory]);
  const initialSettings = fingerprint(beforeSettings);
  const requireCurrent = () => {
    if(!home&&!readOnly)return;
    if(home)requireHomePolicy(ctx.db,home);
    if(readOnly&&!recordsMayLeave(ctx.db)||fingerprint(getSettings(ctx.db))!==initialSettings)
      throw told(ModelError,"The memory or model settings changed while the answer was being prepared. Nothing more was sent.",undefined,"stopped");
  };
  // The message that the user has sent is the order, and nothing else is: no Task is planned from the result of a tool, a file or a message that stays here.
  const taskOffer=home&&taskAuthorized&&beforeSettings.models.autoTaskProposals===true&&ctx.taskLifecycle&&canonicalToken&&conversationId&&chosen!==LOCAL_MODEL&&!needsNoAccount(chosen)&&!onDevice&&!home.localOnly&&!findings&&!answered.length&&!files.length&&!attached&&!ctx.recoveryOnly
    ?(clock:TaskClock)=>homeTaskOffer(ctx.db,{workspace:ctx.workspaceKey,conversationId,turnId:canonicalToken,message,localOnly:!!onDevice},clock,()=>{
      try{requireCurrent();return homeConversation(ctx).store.canPlan(canonicalToken,conversationId,message)&&!ctx.recoveryOnly;}catch{return false;}
    },signal):undefined;
  // A job at set times is only proposed: nothing is saved, so it needs no more than the user's own words in the app.
  const jobOffer=home&&asked&&!standsIn&&beforeSettings.models.autoTaskProposals===true&&canonicalToken&&conversationId&&chosen!==LOCAL_MODEL&&!findings&&!answered.length&&!files.length&&!attached&&!ctx.recoveryOnly
    ?()=>homeJobOffer(ctx.db,ctx.scheduler,{message,modelId:jobModel(chosen),onDevice:!!onDevice||home.localOnly},()=>{
      try{requireCurrent();return homeConversation(ctx).store.canPlan(canonicalToken,conversationId,message);}catch{return false;}
    }):undefined;
  // A widget is only shown, and saved with a yes in the app. So a message that stays on this computer may ask for one, too.
  const widgetOffer=home&&asked&&!standsIn&&canonicalToken&&conversationId&&!ctx.recoveryOnly?()=>homeWidgetOffer(ctx.db,{message,conversationId,widgetId,onDevice:!!onDevice||home.localOnly},()=>{
    try{requireCurrent();return homeConversation(ctx).store.canCommit(canonicalToken,conversationId,message);}catch{return false;}
  }):undefined;
  // Only an explicitly admitted canonical Home turn uses the shared-assistant
  // tool and continuity protocol. Historical /api/chat and queued compatibility
  // requests remain single legacy answer attempts, without implicit Home reads.
  const canonicalHome=!!home&&(!!canonicalToken||usedFor==="answer_eval");
  // The facts of this moment in the main conversation (#952): when the user last wrote here, what was finished since. None for a saved case, a question from Quick Ask or when Personal touches are off.
  const moment=canonicalHome&&usedFor!=="answer_eval"&&!quick&&beforeSettings.general.personalTouches?momentFacts(ctx.db,conversationId,new Date()):undefined;
  // How much of the conversation goes along follows the model that was chosen. A choice by Solum on this computer can only mean a local one.
  const window=canonicalHome?isChoosing(chosen)?onDevice?LOCAL_WINDOW:undefined:await modelWindow(chosen):undefined;
  requireCurrent();
  const continuity=canonicalHome&&conversationId?prepareHomeContinuity(ctx.db,conversationId,!!onDevice&&!standsIn,window):undefined;
  // A canonical plain answer may already be complete after the model's
  // tool-choice call. Never take this shortcut around attachments/MCP results.
  const directReply=canonicalHome&&!attached&&!files.length&&!findings&&!answered.length;
  // Only here can a program of the user get more than Manual, by what they chose for it in Security. The core decides that at the start.
  const turn=direct&&!fromDevice&&canonicalHome&&taskAuthorized&&!check?{picked:!isChoosing(chosen),outside:!!findings||!!answered.length}:undefined;
  // By account, because one that was added always runs in Manual.
  const actsFor=(id:string)=>turn&&mayAct(ctx.db,ledgerOf(atAccount(id)),turn);
  const answerApart=turn&&((id:string)=>!!actsFor(id)?.acts);
  // Where a model elsewhere can judge the message, that one decides about a note. Otherwise only a request in plain form is one.
  const own=directReply&&conversationId&&!ctx.recoveryOnly?noteAsked(message):undefined;
  const ownNote=(by:string,routing?:HomeReadResult["routing"])=>own===undefined?undefined:{reply:"Saved as a note.",modelUsed:by,...(routing&&{routing}),contextSnippets:[],recordStats:{total:0,tasks:0,projects:0,events:0},note:own,noteHere:true};
  const noted=chosen===LOCAL_MODEL||onDevice||home?.localOnly||needsNoAccount(chosen)?ownNote(LOCAL_MODEL):undefined;
  if(noted)return noted;
  const recordStats=!reads?{total:0,tasks:0,projects:0,events:0}:{
    total:ctx.db.countRecords(),tasks:ctx.db.countRecords({type:"task"}),projects:ctx.db.countRecords({type:"project"}),events:ctx.db.countRecords({type:"event"}),
  };
  if(mark&&canonicalHome&&chosen!==LOCAL_MODEL&&!findings&&!answered.length&&!web){
    const choice=screenChoice(ctx.db,chosen,effort,modelInventory.get(ctx)?.models.find(({id})=>id===withoutAccount(chosen))?.efforts);
    const other=choice.modelId!==chosen||choice.pinnedName!==undefined;
    const soon=await answerMark(ctx.db,{
      choice,message,history:continuity?.recent??priorHistory,...(attached&&{attached:(id:string)=>attached.to(id)}),pictures:!!images?.length,...(images?.length&&{images,...(pictureOnce&&{pictureOnce:true as const})}),
      onDevice,recordStats,situation,because:other?SOONEST:because,
      about:[{kind:"files",names:files.map(({name})=>name)},...(crop?[{kind:"crop" as const,includesImage:true,destination:crop.destination}]:[])],
    },{signal,live,check:to=>{
      requireCurrent();
      if(!isChoosing(choice.modelId)&&to.model!==atAccount(choice.modelId))throw told(ModelError,"Another model would receive the message. Nothing more was sent.",undefined,"stopped");
      check?.([message],to);
    }}).catch(error=>{
      // A limit can be that of this model alone, and the one of the chat still has room.
      if(other&&error instanceof ModelError&&error.kind==="limit")return undefined;
      throw error;
    });
    requireCurrent();
    if(soon)return {...soon.answer,contextSnippets:soon.texts.map(startOfFile),recordStats};
  }
  const before=canonicalHome&&conversationId&&chosen!==LOCAL_MODEL?await earlierFiles(ctx,new Conversations(ctx.db).attached(conversationId,!!onDevice&&!standsIn,EARLIER_TURNS),files):[];
  // The next question is likely about the picture of the last one.
  const pictures=attached?.pictures||!!images?.length||before.some(({meta,ago})=>meta.kind==="image"&&ago<LAST_TURNS);
  const run=canonicalHome&&chosen!==LOCAL_MODEL?await runHomeReadTools(ctx.db,ctx.memoryHub,{files:files.map(({name})=>name),earlierFiles:before.map(({meta})=>meta.name),pictures,message,history:priorHistory,modelId:chosen,effort,onDevice,web:!!web,continuity,moment,quick,connected:new HomeConnected(ctx,!!onDevice,signal,usedFor==="answer_eval",message),taskOffer,jobOffer,widgetOffer,directReply,...(usedFor==="answer_eval"&&{usedFor}),unseen,answerApart,saveNote:!!conversationId&&!onDevice&&!home?.localOnly&&!ctx.recoveryOnly,askWhere,live,...(canonicalToken&&conversationId&&{running:runningBeside(ctx,canonicalToken)}),...(timeZone&&{timeZone}),...(writtenAt&&{writtenAt})},signal,requireCurrent,check).catch(error=>{
      // Nobody has got it, so nobody can judge it either.
      if(own!==undefined&&error instanceof ModelError&&error.unsent&&error.kind!=="stopped")return undefined;
      throw error;
    })
    :readOnly&&chosen!==LOCAL_MODEL?await runHomeReadTools(ctx.db,ctx.memoryHub,{message,history:priorHistory,modelId:chosen,effort,onDevice,unseen,directReply:true,situation,allow,fromEarlierDay:earlierDay,...(timeZone&&{timeZone}),...(writtenAt&&{writtenAt})},signal,requireCurrent):undefined;
  const history=run?.history??continuity?.recent??priorHistory;
  requireCurrent();
  // Nobody elsewhere was found, or nobody could be reached.
  const late=canonicalHome&&(!run||run.note===undefined&&(run.modelId===LOCAL_MODEL||run.onDevice))?ownNote(run?.modelId??LOCAL_MODEL,run?.routing):undefined;
  if(late)return late;
  // Before anything is taken from it, because a page that has changed is read again here. An answer that is there already was checked with it.
  if(!run?.directReply)await run?.revalidate();
  // In a session, memory is searched only when the user allows it (reads). Otherwise main's admission holds: the canonical
  // Home reads for itself, a legacy /api/chat caller without the app's own header reads nothing, a channel reads as always.
  const hits=(incognito?!reads:canonicalHome||run||home&&!canonicalToken&&!asked&&usedFor!=="channel")?[]:(await ctx.memoryHub.search(message,{limit:5})).filter(hit=>!allow||allow(hit.title,hit.excerpt));
  const contextSnippets=run?.snippets??hits.map(excerptOf).filter(Boolean);
  // What the last one that was asked has got of the files.
  let fromFiles:string[]=[];
  // A successful model decision is not the local write yet; finishChat commits the Task and receipt together.
  if(run?.taskProposal)return {reply:"",modelUsed:run.modelId,routing:run.routing,contextSnippets:[],recordStats,taskProposal:run.taskProposal,...(run.project&&{project:run.project})};
  // Not saved yet either.
  if(run?.note!==undefined)return {reply:"Saved as a note.",modelUsed:run.modelId,...(run.routing&&{routing:run.routing}),contextSnippets:[],recordStats,readSteps:run.steps,note:run.note};
  if(run?.change)return {reply:HOME_CHANGE_TEXTS[run.change.made==="create"?"created":"edited"],modelUsed:run.modelId,...(run.routing&&{routing:run.routing}),contextSnippets:[],recordStats,readSteps:run.steps,change:run.change};
  if(run?.jobProposal)return {reply:"This is the job as Solum would save it. Nothing is saved before your yes.",modelUsed:run.modelId,...(run.routing&&{routing:run.routing}),contextSnippets:[],recordStats,readSteps:[...run.steps,{server:"Solum",tool:"plan_job",input:{title:run.jobProposal.job.name},outcome:"answered",text:"",jobProposal:{id:crypto.randomUUID(),...run.jobProposal}}]};
  if(run?.widgetProposal)return {reply:HOME_WIDGET_TEXTS.proposed,modelUsed:run.modelId,...(run.routing&&{routing:run.routing}),contextSnippets:[],recordStats,readSteps:[...run.steps,{server:"Solum",tool:"plan_widget",input:{title:run.widgetProposal.widget.title},outcome:"answered",text:"",widgetProposal:run.widgetProposal}]};
  if(run?.dashboard)return {reply:`Created “${run.dashboard.title}” with live One DB queries.`, modelUsed:run.modelId,generatedDashboard:run.dashboard,contextSnippets:[],recordStats,readSteps:run.steps};
  const wanted=run?.files,again=wanted?before.filter(({meta,ago})=>wanted.length?wanted.includes(meta.name):ago===before[0]!.ago):[];
  const given=again.length?await fromEarlier(ctx,again,signal,live).then(seen=>attached?.and(seen)??attachedOf(ctx,seen,!!onDevice||privateMode(ctx.db).localOnly)):attached;
  const actualModel=run?.modelId??chosen;
  if(canonicalHome&&actualModel===LOCAL_MODEL&&(chosen!==LOCAL_MODEL||!isDashboardRequest(message)))
    return {reply:NO_AI_TEXTS[await noAiReason(ctx,chosen)],modelUsed:LOCAL_MODEL,contextSnippets:[],recordStats,...(run?.routing&&{routing:run.routing})};
  const citationRules=run&&sourceRules(run);
  const answer:Awaited<ReturnType<typeof answerChatFromWeb>>=run?.directReply??await((canonicalHome?run?.webRequested:web)?answerChatFromWeb:answerChat)(ctx.db,{
    onDevice:run?.onDevice??onDevice,message:unseen?`${message}\n\n${unseen}`:message,history,contextSnippets,...(given&&{attached:async(id:string)=>{const got=await given.to(id);fromFiles=got.texts;return got;}}),pictures,recordStats, ...(images?.length && { images, ...(pictureOnce && { pictureOnce: true as const }) }), place:run?.where?.place,findings:[findings,run?.where?.note,citationRules].filter(Boolean).join("\n\n")||undefined,usedFor,...(moment&&{moment}),...(quick&&{quick:true}),because,effort:effort??run?.effort,pinnedName:run?.pinnedName,
    situation:mark?[situation,MARK_ANSWER_INSTRUCTION].filter(Boolean).join("\n\n"):situation,noImplicitDashboard:!!situation||canonicalHome&&chosen!==LOCAL_MODEL,
    about:[
      {kind:"files",names:[...files.map(({name})=>name),...again.map(({meta})=>meta.name)]},
      ...(crop?[{kind:"crop" as const,includesImage:true,destination:crop.destination}]:[]),
      {kind:"memory",names:run?run.memories.flatMap(x=>x.citations.map(c=>c.title)):hits.filter(({excerpt})=>excerpt).map(({title})=>title)},
      ...(run?.records.length?[{kind:"records" as const,names:run.records.map(x=>x.source.title)}]:[]),
      ...(run?.connected.length?[{kind:"connected" as const,names:run.connected}]:[]),
      ...(findings?[{kind:"tool_answers" as const,names:answered}]:[]),
      ...(run?.where?.about?[run.where.about]:[]),
    ],
    modelId:actualModel,
  },{signal, live:live&&run?liveThrough(live,text=>withLabels(text,run)):live, ...(incognito && { incognito }), ...(turn&&!run?.where&&!isChoosing(actualModel)&&{turn:{...turn,outside:turn.outside||!!run?.webRequested||(run?.connected.length?"connected" as const:false)}}), ...((check||home||readOnly)&&{check:(to)=>{
    requireCurrent();run?.guard(to);
    if((home||readOnly)&&!isChoosing(actualModel)&&to.model!==atAccount(actualModel))throw told(ModelError,"Another model would receive the message. Nothing more was sent.",undefined,"stopped");
    check?.([message,...(history??[]).map(({text})=>text),...fromFiles,...contextSnippets],to);
  }})}).catch(error=>{
    // A completed planner reply is prior dispatch evidence for the whole turn.
    if(run?.pinnedName!==undefined&&error instanceof ModelError)delete error.unsent;
    throw error;
  });
  if(run?.routing&&answer.routing&&run.routing!==answer.routing&&run.routing.mode!=="manual"){
    const thinking=answer.routing.why?.filter(part=>part.key==="Thinking: {level}."||part.key==="Thinking: {level}, because it has no level “{asked}”."||CLI_RUN_TEXTS.has(part.key))??[];
    answer.routing={...run.routing,why:[...run.routing.why??[],...thinking],reason:[run.routing.reason,...thinking.map(inEnglish)].join(" ")};
  }
  // The plan has answered itself. When the user has chosen more for the program, this says why it was not used.
  const kept=turn&&run?.directReply&&answer.routing?actsFor(answer.modelUsed)?.said:undefined;
  if(kept)answer.routing={...answer.routing!,why:[...answer.routing!.why??[],kept],reason:`${answer.routing!.reason} ${inEnglish(kept)}`};
  const recordSources=run?.records.map(r=>({...r.source}))??[],memorySources=run?.memories.flatMap(x=>x.citations)??[];
  // The memory pages that went along, by path, for a rating of this answer. The canonical Home reads carry their own.
  const pages=(run?.memories.flatMap(x=>x.citations.map(c=>c.path))??hits.filter(({excerpt})=>excerpt).map((hit)=>hit.path)).filter((value,index,list)=>list.indexOf(value)===index);
  if(run&&!answer.generatedDashboard){
    answer.reply=withLabels(answer.reply,run,index=>{recordSources[index]!.cited=true;});
  }
  const memoryContext=memorySources.length&&!answer.generatedDashboard?checkedChatMemoryContext({revision:run!.memories[0]!.revision,sources:memorySources}):undefined;
  const recordContext=recordSources.length&&!answer.generatedDashboard?checkedChatRecordContext({sources:recordSources}):undefined;
  // What a connected service or app had is not kept with the conversation, only what it is called and where it is.
  return {...answer,contextSnippets:[...fromFiles.map(startOfFile),...(run?.kept??contextSnippets)],recordStats,readSteps:run?.steps,...(memoryContext&&{memoryContext}),...(recordContext&&{recordContext}),...(pages.length&&{pages}),...(run?.project&&{project:run.project})};
}

/** One saved case, through the same function as a message on Home, so that a change there is one here. */
async function askLikeHome(ctx:SolumContext,{question,modelId,onDevice,signal=new AbortController().signal,check}:LikeHomeQuestion):Promise<LikeHomeAnswer> {
  if(modelId===LOCAL_MODEL)throw told(ModelError,"Solum Local cannot answer as Home does. Pick an AI for this case.");
  const home=homePolicy(ctx.db);
  const {reply,recordContext,memoryContext}=await answerQuestion(ctx,{message:question,modelId,onDevice:onDevice||home.localOnly,usedFor:"answer_eval",home},signal,(_,to)=>check(to));
  return {reply,cited:{
    recordIds:recordContext?.sources.filter(({cited})=>cited).map(({recordId})=>recordId)??[],
    pageIds:[...reply.matchAll(/\[M(\d+)\]/g)].flatMap(([,n])=>memoryContext?.sources[Number(n)-1]?.path??[]),
  }};
}

export interface ChatQuestion extends Question {
  /** Who that is when the question comes in, also when the user picked nobody. */
  chosen: string;
  conversationId?: string;
  files: AttachmentMeta[];
  onDevice: boolean;
}
/** The programs of the tools go on while the user decides, so not for ever. */
const DECIDE_MS = 15 * 60_000;
interface WaitingChat {
  run: WaitingRun;
  /** Writes the answer when nothing is left to call. */
  finish: (signal: AbortSignal) => Promise<object>;
  live?: AnswerLive;
  timer: NodeJS.Timeout;
}

/** The user has let the model use the tools that were on then, in the window where they said so. */
function allowedTools({ mcpServers: servers }: SolumContext, body: Input, use: keyof McpGrants): McpServers {
  if (reqString(body, "toolsGrant") !== servers.grants()[use]) throw refuse(409, "Your tools have changed since you let a model use them here, so nothing was sent. Look at them and allow it again.");
  return servers;
}

function chatReplyKind(result: unknown): "waiting" | "queued" | "done" {
  if (result && typeof result === "object" && "waiting" in result && (result as { waiting?: unknown }).waiting) return "waiting";
  if (result && typeof result === "object" && "queued" in result && (result as { queued?: unknown }).queued) return "queued";
  return "done";
}

/** Nothing that ends while Solum is incognito stays on the list of what has just finished, also when it began before. */
function endLive({ db, live }: SolumContext, id: string, status: "done" | "failed" | "waiting"): void {
  if (isIncognito(db)) live.drop(id);
  else live.end(id, status);
}

function refuseLegacyHome(ctx:SolumContext,id:string|undefined,waiting=false):void {
  if(sharedHomeOwns(ctx.db,id,waiting))throw new HttpError(409,"Use the shared Home conversation to change this chat.");
}
async function chat(call: RouteCall) {
  const { ctx, body } = call;
  if(!call.canonicalToken)refuseLegacyHome(ctx,optString(body,"conversationId"));
  const model = (typeof body.modelId === "string" && body.modelId) || chosenNow(ctx.db, undefined);
  const hidden = isIncognito(ctx.db) || (typeof body.conversationId === "string" && !!ctx.incognito.get(body.conversationId));
  const id = ctx.live.begin({ kind: "chat", agent: model, model, status: "running", ...(hidden ? { task: "", incognito: true } : { task: typeof body.message === "string" ? body.message : "Chat" }) });
  const attempt = call.canonicalToken && !isIncognito(ctx.db) ? homeConversation(ctx).attempts.get(call.canonicalToken) : undefined;
  if (attempt) attempt.activity = id;
  const end = (status: "done" | "failed" | "waiting") => { if (hidden) ctx.live.drop(id); else endLive(ctx, id, status); };
  try {
    const result = await answerChatRequest(call);
    const kind = chatReplyKind(result);
    if (kind === "waiting") {
      const waiting = (result as { waiting: { id: string; tool: string } }).waiting;
      ctx.live.update(id, { status: "waiting", task: waiting.tool });
      ctx.liveCalls.set(waiting.id, id);
    // On Home the message itself says that it waits, and each try would be one more here.
    } else if (kind === "queued" && call.canonicalToken) ctx.live.drop(id);
    else end(kind === "queued" ? "waiting" : "done");
    return result;
  } catch (error) {
    end("failed");
    throw error;
  }
}

async function answerChatRequest({ ctx, body, signal, waiting, home, asked, canonicalToken,taskAuthorized, resend, byItself }: RouteCall) {
  const conversationId = optString(body, "conversationId");
  // Solum is incognito for all of it: a chat is held in memory only, and the shared conversation stays as it is until you leave.
  if (isIncognito(ctx.db)) return inPrivatePlace(() => homeIsPrivate(ctx.db), () => incognitoChat({ ctx, body, signal }, conversationId === undefined ? null : ctx.incognito.get(conversationId) ?? null));
  requireHomePolicy(ctx.db,home);
  const onDevice = home.localOnly || (optBoolean(body, "onDevice") ?? false);
  /** Only models on this computer answer this message: it stays here, or private mode lets only them answer. */
  const staysHere = onDevice || privateMode(ctx.db).localOnly;
  const tools = onDevice ? undefined : optString(body, "tools");
  const conversations = new Conversations(ctx.db);
  if (conversationId !== undefined) found(conversations.get(conversationId), "Chat");
  const files = attachmentsOf(ctx, optStrings(body, "attachmentIds") ?? []);
  const modelId = optString(body, "modelId") || undefined;
  const message=reqString(body,"message"), sessionId=optString(body,"localSearchSessionId");
  if(sessionId!==undefined&&!asked)throw new HttpError(403,"A local lookup attached to a chat requires an explicit app request.");
  const localSearchSession=sessionId===undefined?undefined:await resolveComposerSearch(ctx,sessionId,message,signal);
  const fromDevice = optBoolean(body, "device"), chosen = chosenNow(ctx.db, modelId);
  const base = {
    message, localSearchSession, canonicalToken,taskAuthorized, widgetId: optString(body, "widget"), asked, quick: optBoolean(body, "quick"), modelId, chosen, effort: optEnum(body, "effort", EFFORTS), onDevice, web: onDevice || !home.web ? undefined : optString(body, "web"), conversationId, files, home, fromDevice, timeZone: optString(body, "timeZone"), writtenAt: optString(body, "writtenAt"),
    history: conversationId === undefined ? [] : conversations.history(conversationId, onDevice),
  };
  const live = canonicalToken ? homeConversation(ctx).attempts.get(canonicalToken)?.live : undefined;
  /** What is sent once the files of the message, and the picture of a marked part when it goes along (#520), are known. */
  const continueWith = async (snippets: PictureSnippets) => {
    const { sees, ...given } = snippets;
    const question: ChatQuestion = { ...base, ...given, ...(sees && { modelId: sees, chosen: sees, because: SEES }), ...(canonicalToken && { live }) };
    requireHomePolicy(ctx.db,home);
    // A complete card request can be answered here, before a model, an external tool or the offline queue sees it.
    if (asked && canonicalToken && conversationId && !fromDevice && !ctx.recoveryOnly &&
        !files.length && !question.attached && !localSearchSession && question.widgetId === undefined && !signal.aborted) {
      const card = localWidgetAnswer(message, appLanguage(ctx.db), () => homeWidgetOffer(ctx.db, { message, conversationId, onDevice }, () =>
        homeConversation(ctx).store.canCommit(canonicalToken, conversationId, message)));
      if (card) return finishChat(ctx, question, card);
    }
    const written = resend?.message === message ? resend.written : await writtenFor(ctx, question, waiting), behind = await queueBehind(ctx, question, written, tools);
    if (behind) return behind;
    try {
      return await answerNow(ctx, question, tools, body, signal, resend?.check);
    } catch (error) {
      if (canonicalToken && error instanceof ModelError && homeConversation(ctx).attempts.get(canonicalToken)?.again) delete error.unsent;
      return await unreachedChat(chatPartsOf(ctx), question, written, tools, error, signal);
    }
  };
  // A window can answer about a picture that would go to a model outside this computer (#520). A message from a phone,
  // one that goes out by itself after waiting and a job of the scheduler have nobody to ask.
  if (asked === true && !fromDevice && !byItself) {
    const run = new PictureQuestion(ctx, signal, (ask) => attachmentSnippets(ctx, files, chosen, ask, staysHere, signal, live).then(continueWith));
    return goOn(ctx, { run, finish: () => run.work, live }, undefined, signal);
  }
  return continueWith(await attachmentSnippets(ctx, files, chosen, undefined, staysHere, signal, live));
}

/** Product Home and native overlay use the same admission and draft; the historical API stays compatible. */
function canonicalOwner(call:RouteCall) {
  if(call.workspaceSeen!==call.ctx.workspaceKey)throw new HttpError(409,"The shared conversation is for another workspace. Refresh it.");
  // While Solum is incognito the shared conversation stays as it is: nothing of the session goes into it, and it is not opened anew.
  if(!existingHomeConversation(call.ctx)&&isIncognito(call.ctx.db))
    throw new HttpError(409,"Solum is incognito, so the shared conversation waits until you leave that. Nothing was saved.");
  if(!existingHomeConversation(call.ctx)&&call.ctx.live.current().some(item=>item.kind==="chat"))
    throw new HttpError(409,"Let the previous chat finish before opening the shared conversation.");
  return openHome(call.ctx);
}
function openHome(ctx:SolumContext) {
  const owner=homeConversation(ctx);
  // What makes room can be in private mode. The next message goes out as it was sent.
  if(!owner.free){owner.free=()=>outsidePrivatePlace(()=>sendNext(ctx));sendNext(ctx);}
  return owner;
}
/** After a start. What waits for a connection goes out also when nobody opens a window. */
export function resumeHome(ctx:SolumContext):void {
  if(!ctx.recoveryOnly&&!isIncognito(ctx.db)&&new NextMessages(ctx.db).offline().length)openHome(ctx);
}
function homeRevision(body:Input):number {
  const revision=optCount(body,"expectedRevision");
  if(revision===undefined)throw new InputError("expectedRevision is required.");
  return revision;
}
/** Whom the user has picked. Without a name it is the default. */
const pickedIn=(body:Input)=>{const id=optString(body,"modelId");return id===undefined?undefined:chatModel(id);};
async function homeDraft(call:RouteCall) {
  assertNotIncognito(call.ctx.db);
  const owner=canonicalOwner(call),{body}=call;
  const selection=body.modelId===undefined&&body.effort===undefined?undefined:{
    ...(body.modelId!==undefined&&{modelId:pickedIn(body)}),
    ...(body.effort!==undefined&&{effort:body.effort===null?undefined:optEnum(body,"effort",EFFORTS)}),
  };
  if(selection?.modelId!==undefined&&selection.modelId!==owner.store.draft().modelId){
    const picked=await pickedModel(call.ctx,selection.modelId);
    if(!picked)throw new InputError("Unknown model for the shared draft.");
    if(namedChoice(selection.modelId)&&!picked.available)throw new InputError("The selected model is unavailable.");
    if((selection.modelId==="grok"||selection.modelId==="cursor-agent")&&!picked.available&&owner.store.draft().modelId!==selection.modelId){
      const text=picked.compatibility?grokCompatibilityText(picked.name,picked.compatibility,picked.compatibilityMissing):undefined;
      if(text)throw refuse(409,text.key,text.params);
      throw refuse(409,"It is not available.");
    }
  }
  requireHomePolicy(call.ctx.db,call.home);
  return {draft:owner.store.saveDraft(optString(body,"value")??"",call.home.localOnly||(optBoolean(body,"onDevice")??false),optStrings(body,"attachmentIds")??[],homeRevision(body),selection,optBoolean(body,"privateMode"))};
}
/** For the conversation, from the next request on. It adds to the settings and to what a single message says, and takes nothing away from them. */
function homePrivateMode(call:RouteCall) {
  assertNotIncognito(call.ctx.db);
  const owner=canonicalOwner(call),on=optBoolean(call.body,"on");
  if(on===undefined)throw new InputError("on must be true or false.");
  owner.store.setPrivate(on);
  return {privateMode:on};
}
/** Where on the screens the question is asked, when the app says so. */
function screenPoint(body: Input): ScreenPoint | undefined {
  const at = body.at as Partial<ScreenPoint> | null | undefined;
  if (at === undefined || at === null) return undefined;
  if (typeof at !== "object" || !Number.isFinite(at.x) || !Number.isFinite(at.y)) throw new InputError("at must be a point with x and y.");
  return { x: at.x!, y: at.y! };
}
/**
 * The screen of this moment for a mark to draw on it (#954). The user's own ask is the consent for this one picture, so
 * recording may be off; the helper still leaves out excluded apps and titles, a password field, and refuses while
 * Solum is incognito, the disk is almost full or macOS does not allow recording. Nothing is stored: the picture goes to
 * the overlay as soon as it is there, and only the text stays in memory, under an id that `home/moment` reads when the
 * person asks about a part of it.
 */
async function freezeScreen(call: RouteCall) {
  const { ctx, body } = call;
  // While Solum is incognito not even the screen is looked at, and nothing stays from before it.
  if (isIncognito(ctx.db)) {
    ctx.pendingFreezes?.clear();
    return { freeze: { state: "refused" as const, reason: "incognito" as const } };
  }
  const answer = await (ctx.nativeCaptureRuntime?.freeze(optBoolean(body, "ask") === true, screenPoint(body)) ?? Promise.resolve({ state: "refused" as const, reason: "unsupported" as const }));
  if (answer.state !== "frozen") return { freeze: answer };
  const { state, at, app, title, picture, text } = answer;
  const frame = picture.length <= MAX_CAPTURE_PICTURE_BYTES && picture[0] === 0xff && picture[1] === 0xd8 && picture[2] === 0xff
    ? ctx.pendingFreezes?.keep({ at, app, title, text }) : undefined;
  if (!frame) return { freeze: { state: "refused" as const, reason: "helper" as const } };
  return { freeze: { state, id: frame.id, at, app, title, picture: picture.toString("base64") } };
}
/** Forgets one at once when the overlay closed or went on to another screen. */
function releaseFreeze(call: RouteCall) {
  return { released: call.ctx.pendingFreezes?.release(call.params[0]!) === true };
}
/** Much more than the JPEG that the app cuts out of a picture, which is at most 1280 pixels long. */
const MAX_MARK_BYTES = 1_500_000;
/**
 * One moment of the timeline as files for the shared draft, because the user asked about it: its text and, when they marked a part of
 * its picture, that part. They are copies, so the answer keeps what it was about when the capture is deleted. Nothing goes to a model
 * before the user sends the draft, and then the text does, with the picture of the marked part only when the chosen model positively
 * takes pictures and the privacy gates allow it, see `attachmentSnippets`. So the text says where the marked part is.
 */
function momentFiles(ctx: SolumContext, source: { at: Date; app: string; title: string; text: string; anchor: { kind: "screen"; at: number } | { kind: "frame"; recordId: string; at: number } }, body: Input) {
  const at = source.at, two = (value: number) => String(value).padStart(2, "0");
  const region = body.region === undefined ? undefined : readAnnotation({ version: ANNOTATION_VERSION, anchor: source.anchor, region: body.region, marks: [] }).region;
  const picture = optString(body, "picture"), part = picture === undefined ? undefined : decodeBase64(picture);
  // The whole screen beside the marked part (#954): it only comes with the marked part, under strict checks of its own.
  const wholeEncoded = optString(body, "whole"), whole = wholeEncoded === undefined ? undefined : decodeBase64(wholeEncoded);
  if (part && !region) throw new InputError("picture needs the region that it shows.");
  if (whole && !part) throw new InputError("whole needs the picture of the marked part beside it.");
  if (part && (part.length > MAX_MARK_BYTES || mediaType("picture", part) !== "image/jpeg")) throw refuse(415, "The picture of the marked part cannot be used.");
  if (whole && (whole.length > MAX_MARK_BYTES || mediaType("picture", whole) !== "image/jpeg")) throw refuse(415, "The picture of the whole screen cannot be used.");
  const time = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`, app = source.app.trim();
  const name = `${time.replace(":", ".")}${app && " " + app.slice(0, 60)}`;
  const attachment = ctx.db.addAttachment({
    name: `${name}.txt`, mimeType: "text/plain",
    bytes: Buffer.from([`On the screen at ${time}${app && ` in ${app}`}`, `Window: ${source.title}`,
      ...(region ? [`${ANNOTATION_CROP_MARKER} ${annotationPlaceInWords(region)}.`] : []),
      "", source.text].join("\n")),
  });
  return {
    attachment,
    ...(part && { picture: ctx.db.addAttachment({ name: `${name}.jpg`, mimeType: "image/jpeg", bytes: part }) }),
    // The whole screen keeps its own name beside the crop (#954), so the two are never taken for one another.
    ...(part && whole && { whole: ctx.db.addAttachment({ name: annotationWholeName(`${name}.jpg`), mimeType: "image/jpeg", bytes: whole }) }),
  };
}
/** Somebody who asks does not wait longer than this for the text of the screen. */
const SCREEN_TEXT_MS = 1_000;
/** The id of a screen that somebody draws on, or else of a capture record. */
async function homeMoment(call:RouteCall) {
  const {ctx,body}=call;
  assertNotIncognito(ctx.db);
  canonicalOwner(call);
  const id=reqString(body,"id"),frozen=ctx.pendingFreezes?.get(id);
  if(frozen){
    const at=new Date(frozen.at);
    let timer:NodeJS.Timeout|undefined;
    const text=await Promise.race([frozen.text,new Promise<string>(done=>{timer=setTimeout(done,SCREEN_TEXT_MS,"");})]);
    clearTimeout(timer);
    if(text===undefined)throw refuse(409,"Something on this screen is left out by your privacy rules, so nothing was sent.");
    // The overlay may have closed, or a session may have begun, while the text was read.
    assertNotIncognito(ctx.db);
    if(!ctx.pendingFreezes?.get(id))throw refuse(409,"This question is no longer open, so nothing was done. Ask again.");
    return momentFiles(ctx,{at,app:frozen.app,title:frozen.title,text,anchor:{kind:"screen",at:at.getTime()}},body);
  }
  const record=found(ctx.db.getRecord(id),"Capture"),{properties}=record;
  if(record.type!=="capture"||properties.kind==="transcript"||!record.body.trim())throw refuse(409,"This moment has no text to ask about.");
  const at=new Date(record.startAt||record.createdAt), app=typeof properties.appName==="string"?properties.appName.trim():"";
  return momentFiles(ctx,{at,app,title:record.title,text:record.body,anchor:{kind:"frame",recordId:record.id,at:at.getTime()}},body);
}
function finishHomeAttempt(ctx:SolumContext,id:string,result:unknown) {
  if(isIncognito(ctx.db))throw told(IncognitoError,"Solum is incognito, so this waits until you leave that. Nothing was saved.");
  const owner=homeConversation(ctx),attempt=owner.attempts.get(id);
  if(!attempt)return result;
  if(chatReplyKind(result)==="waiting"){
    const waiting=(result as {waiting:ToolCall}).waiting;
    if(attempt.controller.signal.aborted){
      dropCall({ctx,params:[waiting.id]});owner.end(attempt,false);
      throw new HttpError(409,"The shared turn was cancelled.");
    }
    owner.store.waiting(id,waiting.id);attempt.waiting=waiting;attempt.asked=true;attempt.tools=(result as {tools?:ToolStep[]}).tools;
  }else if(chatReplyKind(result)==="queued"){
    if(owner.wait(attempt,(result as {queued:WrittenFor}).queued))return new Accepted({next:{id}});
    owner.end(attempt,false);
    throw new HttpError(409,"The shared turn was cancelled.");
  }else{
    owner.end(attempt,true);
  }
  return result;
}
/** Who would get a message now, with the account of the program that is chosen for it. */
const whoNow=(ctx:SolumContext,modelId:string|undefined)=>atAccount(chosenNow(ctx.db,modelId));
/** What has to hold for a message right when it is sent and, for one that has waited, again right before it goes out. */
async function mayAskHome(ctx:SolumContext,home:HomePolicy,{modelId,effort,onDevice,files}:{modelId?:string;effort?:Effort;onDevice:boolean;files:string[]}):Promise<AttachmentMeta[]> {
  requireHomePolicy(ctx.db,home);
  const {store}=homeConversation(ctx);
  if(modelId!==undefined){
    const fits=({available,efforts}:ModelProviderInfo)=>available&&!(effort&&!efforts?.includes(effort)),picked=await pickedModel(ctx,modelId,fits);
    if(!picked)throw new InputError("Unknown model for the shared draft.");
    if(namedChoice(modelId)&&(onDevice||!fits(picked)))throw new InputError("The selected model, mode or thinking level is unavailable for this shared turn.");
  }
  // Where the one that is picked would answer matters only beside another one.
  if(store.busy&&isChoosing(chosenNow(ctx.db,modelId)))store.onlyHere=choosesHere(ctx.db,modelChoices(ctx.db,await recentModels(ctx)));
  requireHomePolicy(ctx.db,home);
  return attachmentsOf(ctx,files); // Validate references before claiming a turn.
}
/** Answers one turn, beside the others that run. When something is added to it, its request is stopped and the same turn asks once more with all of it. */
async function runHomeTurn(call:RouteCall,attempt:HomeAttempt,conversationId:string) {
  const {ctx}=call,owner=homeConversation(ctx),covered=owner.store.answersPrivately(attempt.id);
  try {
    // One that first gets the tools of the user, or that stays on this computer, is not told what runs beside it. So that is asked before anything is done for it.
    if(call.body.tools||(attempt.next??attempt.sent)?.onDevice)await settleRunning(ctx,attempt);
    for(;;){
      // Another turn answers it, or it waits for the end of that one.
      if(attempt.given)return new Accepted({next:{id:attempt.id}});
      const round=attempt.round=new AbortController(),{message,files}=owner.store.running(attempt.id)??{message:reqString(call.body,"message"),files:[]};
      try {
        // The accepted explicit send outlives a response connection closing. Only the shared cancel action aborts it.
        const result=await inPrivatePlace(covered,()=>chat({...call,body:{...call.body,message,attachmentIds:files,conversationId},signal:AbortSignal.any([attempt.controller.signal,round.signal]),canonicalToken:attempt.id}));
        return finishHomeAttempt(ctx,attempt.id,result);
      }catch(error){
        if(attempt.given)continue;
        if(!round.signal.aborted||attempt.controller.signal.aborted||owner.attempts.get(attempt.id)!==attempt||isIncognito(ctx.db))throw error;
        attempt.again=true;
      }
    }
  }catch(error){
    // In incognito the row of the shared conversation is not written; leaving incognito settles what the session ended.
    if(owner.attempts.get(attempt.id)===attempt&&!isIncognito(ctx.db))owner.end(attempt,false,error);
    throw error;
  }
}
/** Asks once what the message does with the answers beside it, before anything is done for it, and does that. */
async function settleRunning(ctx:SolumContext,attempt:HomeAttempt):Promise<void> {
  const owner=homeConversation(ctx),sent=attempt.next??attempt.sent;
  if(!sent||!owner.open(attempt))return;
  attempt.judged=true;
  const message=owner.store.running(attempt.id)?.message??sent.message,earlier=owner.before({...sent,id:attempt.id});
  const does=await asksWhich(ctx,{...sent,message},earlier,attempt.controller.signal).catch((error:unknown)=>{
    if(!(error instanceof ModelError)&&!attempt.controller.signal.aborted)console.error("What a message does with another one could not be asked:",error);
  });
  if(!does||attempt.controller.signal.aborted)return;
  if("adds" in does)return owner.give(attempt,does.adds);
  const named=namedIn(owner,does.stops,earlier);
  attempt.stopped=[...attempt.stopped??[],...named.map(({told})=>told)];
  for(const {running} of named)if(running)stopTurn(ctx,running);
}
/** The answers that a message asks to stop, and how its own answer tells of each. */
const namedIn=(owner:ReturnType<typeof homeConversation>,ids:string[],earlier:{id:string;message:string}[])=>ids.map(id=>{
  const attempt=owner.attempts.get(id),running=attempt?.controller.signal.aborted?undefined:attempt;
  return {running,told:{title:workTitle(earlier.find(one=>one.id===id)!.message),...(!running&&{late:true as const})}};
});
/** How often Solum looks whether it is time for another try. That look asks nobody anything. */
const LOOK_MS=5_000;
/** Lets the first message that waits go as soon as there is room. It was sent already, so nobody has to press anything. */
function sendNext(ctx:SolumContext):void {
  const owner=existingHomeConversation(ctx);
  if(!owner||ctx.closing?.signal.aborted)return;
  if(!owner.look&&owner.store.next.offline().length)owner.look=setTimeout(()=>{owner.look=undefined;sendNext(ctx);},LOOK_MS).unref();
  if(owner.going||isIncognito(ctx.db))return;
  owner.settle();
  const next=owner.ready(()=>ctx.chatQueue.due());
  if(!next)return;
  // A chat of the older route would end first.
  if(owner.olderChat){setTimeout(()=>sendNext(ctx),500).unref();return;}
  owner.going=true;
  void ctx.db.writing(()=>goOut(ctx,next)).catch((error:unknown)=>console.error("A message that waited could not be answered:",error)).finally(()=>sendNext(ctx));
}
async function goOut(ctx:SolumContext,next:NextRow):Promise<void> {
  const again=next.state==="offline"&&next.waits!=="here"?next.waits:undefined;
  const owner=homeConversation(ctx),home=homePolicy(ctx.db),{stopped:_,...help}=next.help,body={...help,message:next.message,writtenAt:next.createdAt,...(next.modelId!==undefined&&{modelId:next.modelId}),...(next.effort&&{effort:next.effort}),onDevice:next.onDevice};
  let attempt:HomeAttempt,conversationId:string;
  const same=()=>{if(whoNow(ctx,next.modelId)!==next.chosen)throw told(ModelError,NEXT_HELD.model,undefined,"stopped");};
  const resend=again&&{message:next.message,written:again,check:((texts,to)=>{same();ctx.chatQueue.requireAllowed({...again,...next,chosen:chosenNow(ctx.db,next.modelId)},texts,to);}) satisfies QueueCheck};
  try {
    await ctx.followSettings();
    await mayAskHome(ctx,home,{...next,files:[]});
    if(again)await ctx.chatQueue.requireReach({...again,chosen:chosenNow(ctx.db,next.modelId),message:next.message});
    const files=new Set(ctx.db.listAttachments().map(({id})=>id));
    // Nothing waits from here to the claim.
    if(policyNow(ctx.db)!==next.policy)throw told(ModelError,NEXT_HELD.privacy);
    same();
    resend?.check([next.message],again!.reach.to[0]!);
    if(next.files.some(({id})=>!files.has(id)))throw told(ModelError,NEXT_HELD.file);
    const claimed=owner.store.claimNext(next);
    // It was changed or taken back while it was looked at.
    if(!claimed)return;
    owner.forget(next.id);
    attempt=owner.begin(next.id,choicesOf(next),next);attempt.stopped=claimed.stopped;conversationId=claimed.conversationId;
  }catch(error){
    // Nothing of it has gone out.
    if(!isIncognito(ctx.db)&&owner.store.next.get(next.id)?.revision===next.revision){owner.store.next.hold(next.id,reasonOf(error as Error));owner.holdBehind(next.id,next);}
    return;
  }finally{owner.going=false;}
  // Another one may have room beside it.
  sendNext(ctx);
  // Why there is no answer stands at the message.
  await runHomeTurn({ctx,params:[],query:{},body,signal:attempt.controller.signal,asked:true,taskAuthorized:next.authorized,workspaceSeen:ctx.workspaceKey,waiting:next.waits&&next.waits!=="here"?next.waits.consent:"",home,resend,byItself:true},attempt,conversationId).catch(()=>{});
}
/** Asks the model that the message is for what it does with these, if anything. */
async function asksWhich(ctx:SolumContext,next:SentMessage,earlier:{id:string;message:string}[],stop:AbortSignal):Promise<Does|undefined> {
  // A complete, local card request gets its own turn. No model needs it to decide whether to join two messages.
  if(!earlier.length||!next.files.length&&next.help.widget===undefined&&localWidgetPlan(next.message))return;
  return inPrivatePlace(()=>!!next.help.privateMode||homeConversation(ctx).store.private(),()=>whatItDoes(ctx.db,next,chosenNow(ctx.db,next.modelId),earlier,AbortSignal.any([stop,...(ctx.closing?[ctx.closing.signal]:[])]),()=>{
    stop.throwIfAborted();
    if(isIncognito(ctx.db)||policyNow(ctx.db)!==next.policy||whoNow(ctx,next.modelId)!==next.chosen)throw told(ModelError,NEXT_HELD.privacy,undefined,"stopped");
  }));
}
/** What a message that waits does with those before it. Until the model says so, and when it cannot be asked, it is a message of its own. */
async function judgeNext(ctx:SolumContext,id:string):Promise<void> {
  const owner=homeConversation(ctx),{next:rows}=owner.store,next=rows.get(id);
  if(next?.state!=="waiting")return;
  const earlier=owner.before(next,rows.list().filter(({number})=>number<next.number));
  if(!earlier.length)return;
  const stop=new AbortController();
  owner.forget(id);owner.judging.set(id,stop);
  try {
    const does=await asksWhich(ctx,next,earlier,stop.signal);
    if(!does||stop.signal.aborted||isIncognito(ctx.db))return;
    // What a running answer cannot take any more goes out right after it.
    if("adds" in does){if(!owner.join(next,does.adds)&&(owner.attempts.has(does.adds)||rows.get(does.adds)))rows.belongs(id,next.revision,does.adds);return;}
    // One that waits too is taken back by what is said along with it. A running one ends at once, which can make the room that this message waits for.
    const waits=does.stops.find(one=>rows.get(one)),named=namedIn(owner,does.stops.filter(one=>!rows.get(one)),earlier);
    if(waits)rows.belongs(id,next.revision,waits);
    if(rows.tells(id,next.revision,named.map(({told})=>told)))for(const {running} of named)if(running)stopTurn(ctx,running);
  }catch(error){
    if(!(error instanceof ModelError))console.error("What a message does with another one could not be asked:",error);
  }finally{if(owner.judging.get(id)===stop)owner.judging.delete(id);}
}
const judge=(ctx:SolumContext,id:string)=>void ctx.db.writing(()=>judgeNext(ctx,id)).catch(console.error);

function nextOwner(call:RouteCall) {
  assertNotIncognito(call.ctx.db);
  return canonicalOwner(call);
}
/** How this message may wait for a connection. `consent` is what the user had said about that when they sent it. */
const waitsAs=({ctx}:RouteCall,{message,modelId,onDevice,help}:Pick<NextRow,"message"|"modelId"|"onDevice"|"help">,consent:string)=>waitsFor(ctx,{message,chosen:chosenNow(ctx.db,modelId),onDevice},help.tools,consent);
async function changeNext(call:RouteCall) {
  const owner=nextOwner(call),id=call.params[0]!,message=reqString(call.body,"message"),row=owner.store.next.get(id);
  if(message.length>200_000)throw new HttpError(400,"The home draft is too large or invalid.");
  // What goes along with it can depend on the words.
  const waits=row&&await waitsAs(call,{...row,message},row.waits&&row.waits!=="here"?row.waits.consent:"");
  assertNotIncognito(call.ctx.db);
  owner.store.next.change(id,message,homeRevision(call.body),waits);
  owner.forget(id);judge(call.ctx,id);
  return {next:shownNext(owner.store.next.get(id)!)};
}
function takeBackNext(call:RouteCall) {
  const owner=nextOwner(call),taken=owner.store.next.take(call.params[0]!);
  owner.forget(taken.id);
  return shownNext(taken);
}
/** The user has looked at why it was held, and lets it go as everything is set now. */
async function releaseNext(call:RouteCall) {
  const owner=nextOwner(call),{ctx}=call,id=call.params[0]!,row=owner.store.next.get(id);
  const waits=row&&await waitsAs(call,row,call.waiting);
  assertNotIncognito(ctx.db);
  owner.settle();
  owner.store.next.release(id,{chosen:whoNow(ctx,row?.modelId),authorized:!!call.taskAuthorized,waits});
  // Whoever presses it wants to know now, and not with the next try.
  ctx.chatQueue.hint();
  sendNext(ctx);
  return {next:{id}};
}
async function homeAsk(call:RouteCall) {
  assertNotIncognito(call.ctx.db);
  const owner=canonicalOwner(call),{ctx,body}=call;
  // A lookup snapshot is not implicitly sent to a model. The shared assistant chooses its actual read tools.
  if(body.localSearchSessionId!==undefined)throw new HttpError(409,"Use the shared assistant to ask about the query without an old lookup attachment.");
  const message=reqString(body,"message"),modelId=pickedIn(body),effort=optEnum(body,"effort",EFFORTS),onDevice=call.home.localOnly||(optBoolean(body,"onDevice")??false),files=optStrings(body,"attachmentIds")??[];
  if(body.conversationId!==undefined)throw new InputError("The shared conversation chooses its own identity.");
  const attached=await mayAskHome(ctx,call.home,{modelId,effort,onDevice,files}),chosen=chosenNow(ctx.db,modelId);
  const help:NextHelp={web:optString(body,"web"),tools:optString(body,"tools"),toolsGrant:optString(body,"toolsGrant"),widget:optString(body,"widget"),...((optBoolean(body,"privateMode")||owner.store.wantsPrivate(message))&&{privateMode:true}),...(optBoolean(body,"quick")&&{quick:true as const})};
  if(help.widget!==undefined){
    const base=widgetBase(ctx.db,sharedHomeId(ctx.db),help.widget);
    if(!base)throw refuse(409,"This widget is not there any more.");
    if(base.onDevice&&!base.saved&&!onDevice)throw refuse(409,"This widget comes from a message that stays on this computer. Keep this one here too, or change the widget by hand.");
  }
  const waits=await waitsAs(call,{message,modelId,onDevice,help},call.waiting);
  requireHomePolicy(ctx.db,call.home);assertNotIncognito(ctx.db);
  owner.settle();
  // It is answered at once beside what runs already. Only without room, or behind one that was sent before it and has to go first, it waits.
  if(!owner.goesNow({onDevice,chosen,waits})){
    const id=owner.store.enqueue({message,onDevice,modelId,effort,files:attached.map(({id,name})=>({id,name})),help,chosen:whoNow(ctx,modelId),authorized:!!call.taskAuthorized,waits},homeRevision(body));
    // The user is there, so it is worth another try.
    if(owner.store.next.get(id)?.state==="offline")ctx.chatQueue.hint();
    judge(ctx,id);sendNext(ctx);
    return new Accepted({next:{id}});
  }
  if(owner.olderChat)
    throw new HttpError(409,"Let the previous chat finish before sending a shared turn.");
  const claimed=owner.store.claim(message,onDevice,files,homeRevision(body),modelId,chosen,effort,!!help.privateMode);
  const sent={id:claimed.id,number:claimed.number,message,onDevice,modelId,effort,files:[],help,chosen:whoNow(ctx,modelId),authorized:!!call.taskAuthorized,waits,policy:policyNow(ctx.db),revision:0,createdAt:new Date().toISOString()};
  return runHomeTurn(call,Object.assign(owner.begin(claimed.id,choicesOf({onDevice,modelId,effort,help})),{sent}),claimed.conversationId);
}
async function homeDecide(call:RouteCall) {
  assertNotIncognito(call.ctx.db);
  const owner=canonicalOwner(call),id=call.params[0]!,attempt=owner.asking(id),waiting=attempt?.waiting;
  if(!attempt||!waiting)throw new HttpError(409,"This shared tool question is no longer open.");
  owner.store.resume(attempt.id,id);attempt.waiting=undefined;
  try { return finishHomeAttempt(call.ctx,attempt.id,await inPrivatePlace(owner.store.answersPrivately(attempt.id),()=>decideCall({...call,signal:attempt.controller.signal}))); }
  catch(error){
    if(owner.attempts.has(attempt.id)&&!isIncognito(call.ctx.db)){
      // A refused standing approval can leave the exact original question open; no new turn can slip in.
      if(call.ctx.toolRuns.has(id)&&!attempt.controller.signal.aborted){owner.store.waiting(attempt.id,id);attempt.waiting=waiting;}
      else owner.end(attempt,false,error);
    }
    throw error;
  }
}
/** Stops one turn. The question that it waits for goes too. */
function stopTurn(ctx:SolumContext,attempt:HomeAttempt) {
  const owner=homeConversation(ctx),{waiting}=attempt;
  owner.store.cancelling(attempt.id);attempt.controller.abort();
  if(waiting){dropCall({ctx,params:[waiting.id]});owner.end(attempt,false);}
}
/** What a message can do with the answers that are made beside it. */
function runningBeside(ctx:SolumContext,own:string):RunningTurns {
  const owner=homeConversation(ctx),{attempts}=owner,told=[...attempts.keys()];
  return {
    own,nowOf:id=>attempts.get(id)?.live.state(),
    open:()=>{const attempt=attempts.get(own);return !!attempt&&owner.open(attempt);},
    settle:async()=>{
      const attempt=attempts.get(own);
      if(!attempt)return;
      // One of them is over by now. What the message does with it can only be said with its answer.
      if(told.some(id=>!attempts.has(id)))owner.askAgain(attempt);
      else await settleRunning(ctx,attempt);
    },
    stopped:()=>attempts.get(own)?.stopped??[],
  };
}
function homeDrop(call:RouteCall) {
  assertNotIncognito(call.ctx.db);
  const attempt=canonicalOwner(call).asking(call.params[0]!);
  if(!attempt)throw new HttpError(409,"This shared tool question is no longer open.");
  stopTurn(call.ctx,attempt);
  return {dropped:true};
}
function homeCancel(call:RouteCall) {
  assertNotIncognito(call.ctx.db);
  const owner=canonicalOwner(call),id=reqString(call.body,"id"),attempt=owner.attempts.get(id);
  if(attempt)stopTurn(call.ctx,attempt);
  // One that has no answer any more stands there only until the user puts it away.
  else if(!owner.store.putAway(id))throw new HttpError(409,"The shared turn is no longer active.");
  return {active:owner.state().active};
}
/** What there is of a running answer, as soon as it is more than `after`. It neither opens the conversation nor writes anything. */
async function homeLive({ctx,query,signal,workspaceSeen}:RouteCall) {
  if(workspaceSeen!==ctx.workspaceKey)throw new HttpError(409,"The shared conversation is for another workspace. Refresh it.");
  const turn=reqString(query,"turn"),after=optCount(query,"after")??0,live=existingHomeConversation(ctx)?.attempts.get(turn)?.live;
  if(!live)return {turn,at:after,partial:"",ended:true};
  return live.next(after,signal);
}
function homeReset(call:RouteCall) {
  assertNotIncognito(call.ctx.db);
  const owner=canonicalOwner(call),confirm=optString(call.body,"confirmToken");
  if(confirm===undefined)return owner.resetPreview();
  owner.reset(confirm);return {cleared:true,state:owner.state()};
}

/** What a paired phone can do in Home, by the same ways as the app. See `DeviceChat`. */
function homeHands(ctx: SolumContext): HomeHands {
  const call = (body: Input = {}, params: string[] = []): RouteCall => ({ ctx, params, query: {}, body, signal: new AbortController().signal, asked: true, taskAuthorized: !!ctx.taskLifecycle, workspaceSeen: ctx.workspaceKey, waiting: ctx.chatQueue.consent(), home: homePolicy(ctx.db) });
  return {
    owner: () => canonicalOwner(call()),
    models: async () => {
      const models = modelChoices(ctx.db, await recentModels(ctx)), name = (id: string) => (models.find((model) => model.id === id) ?? models.find((model) => model.id === withoutAccount(id)))?.name ?? modelLabel(withoutAccount(id));
      return { name, who: (modelId) => {
        const chosen = chosenNow(ctx.db, modelId), id = atAccount(chosen), may = isChoosing(chosen) ? mayChoose(ctx.db, models).map((model) => model.name).join(", ") : "";
        return { id, name: name(id), ...(may && { may }), available: chosen !== LOCAL_MODEL && !!models.find((model) => model.id === chosen)?.available };
      } };
    },
    help: (modelId) => {
      const chosen = chosenNow(ctx.db, modelId), { mcpServers } = ctx;
      const tools = chosen !== LOCAL_MODEL && !isChoosing(chosen) && mcpServers.list().some(({ enabled, check, account, tools }) => enabled && check.ok && (!account || account.state === "in") && tools.some(({ mode }) => mode !== "off"));
      return { ...(homePolicy(ctx.db).web && canSearchWeb(chosen) && { web: chosen }), ...(tools && { tools: chosen, toolsGrant: mcpServers.grants().chat }) };
    },
    chosen: (modelId) => whoNow(ctx, modelId),
    sent: (id) => { judge(ctx, id); sendNext(ctx); },
    decide: (id, approved) => homeDecide(call({ approved }, [id])),
    cancel: (id) => homeCancel(call({ id })),
  };
}

/** What sending later and asking another model need of this file. */
const chatPartsOf = (ctx: SolumContext) => ({
  ctx, answer: (question: Question, signal: AbortSignal, check?: QueueCheck) => answerQuestion(ctx, question, signal, check),
  finish: (question: ChatQuestion, answer: Parameters<typeof finishChat>[2], take?: () => boolean) => finishChat(ctx, question, answer, [], take),
  files: async (ids: string[], modelId?: string) => { const files = attachmentsOf(ctx, ids); return { files, ...await attachmentSnippets(ctx, files, modelId) }; },
});
export type ChatParts = ReturnType<typeof chatPartsOf>;

async function answerNow(ctx: SolumContext, question: ChatQuestion, tools: string | undefined, body: Input, signal: AbortSignal, check?: QueueCheck) {
  if (question.home) requireHomePolicy(ctx.db,question.home);
  // A change of a widget needs no tool of the user, so none is asked.
  if (!tools || question.widgetId !== undefined || !question.canonicalToken && isDashboardRequest(question.message))
    return mayAskWhere(ctx, question, [], signal, async (askWhere, signal) => {
      const answer = await answerQuestion(ctx, { ...question, askWhere, direct: !check }, signal, check);
      return finishChat(ctx, question, check ? afterWaiting(answer) : answer);
    });
  const { message, history, onDevice } = question, modelId = chosenModel(ctx, question.modelId, tools, question.web);
  const run = new ToolRun(ctx.db, allowedTools(ctx, body, "chat"), { message, history, modelId, onDevice }, (target, approvalId) => authorizeUserAction(ctx, "agent_service_call", target, approvalId), question.home ? () => requireHomePolicy(ctx.db,question.home!) : undefined);
  const finish: WaitingChat["finish"] = (signal) => mayAskWhere(ctx, question, run.steps, signal, async (askWhere, signal) => {
    const reply = await run.answer((findings) => {
      const told = { ...question, askWhere, findings, answered: run.answered(),taskAuthorized:question.taskAuthorized&&!run.steps.length };
      return answerQuestion(ctx, { ...told, direct: true }, signal).catch((error: unknown) => answerHere(chatPartsOf(ctx), told, false, error, signal));
    }, signal);
    return finishChat(ctx, question, { contextSnippets: [], ...reply }, run.steps);
  });
  return goOn(ctx, { run, finish, live: question.live }, undefined, signal);
}

/** When the user has switched it on, the model of a Home turn can ask once where they are, and what is being written waits for the yes (#490). */
function mayAskWhere(ctx: SolumContext, { canonicalToken }: ChatQuestion, steps: ToolStep[], signal: AbortSignal, write: (askWhere: AskWhere | undefined, signal: AbortSignal) => Promise<object>) {
  if (!canonicalToken || !locationOf(ctx).status().on) return write(undefined, signal);
  const run = new WhereQuestion(ctx, steps, signal, (target, approvalId) => authorizeUserAction(ctx, "agent_service_call", target, approvalId), write);
  return goOn(ctx, { run, finish: () => run.work }, undefined, signal);
}

/**
 * A chat that is only in the memory of solumd, while Solum is incognito for all of it. A session that has ended meanwhile makes
 * nothing of it a saved one. What `reads` leaves out in the session, no message brings back.
 */
async function incognitoChat({ ctx, body, signal }: Pick<RouteCall, "ctx" | "body" | "signal">, held: HeldChat | null) {
  const conversationId = optString(body, "conversationId"), onDevice = optBoolean(body, "onDevice") ?? false, message = reqString(body, "message"), session = incognitoSession(ctx.db);
  if (conversationId !== undefined && !held) {
    if (!new Conversations(ctx.db).get(conversationId)) throw refuse(409, "This incognito chat is over, so nothing was sent.");
    throw refuse(409, "While Solum is incognito, chats that are saved can only be read. Start a new one.");
  }
  if (optString(body, "tools")) throw refuse(409, "Tools are off in incognito, because Solum cannot see what a tool or its server keeps.");
  const noDashboard = () => refuse(409, "Solum keeps a dashboard in One DB, so it makes none in incognito.");
  const reads = (session?.reads ?? true) && (optBoolean(body, "reads") ?? true), modelId = optString(body, "modelId") || undefined;
  const files = (optStrings(body, "attachmentIds") ?? []).map((id) => found(ctx.incognito.file(id), "Attachment"));
  const asked: ChatQuestion = {
    message, modelId, chosen: chosenNow(ctx.db, modelId), effort: optEnum(body, "effort", EFFORTS), onDevice, web: optString(body, "web"), incognito: true, reads, situation: INCOGNITO_SITUATION, files: files.map(({ meta }) => meta),
    history: held ? ctx.incognito.history(held.id, onDevice) : [],
  };
  const question = ctx.incognito.ask(held?.id), either = AbortSignal.any([signal, question.signal]);
  try {
    // Nobody is asked first whether it needs what was attached before, so the files of the last few messages go along.
    const before = held ? await earlierFiles(ctx, ctx.incognito.turns(held.id).slice(-LAST_TURNS).reverse().map(({ files }) => files), files.map(({ meta }) => meta)) : [];
    asked.attached = attachedOf(ctx, [...await ctx.fileReading.seen(files, either), ...await fromEarlier(ctx, before, either)], onDevice);
    const { reply, modelUsed, usage, routing, rules, web, contextSnippets, generatedDashboard } = await answerQuestion(ctx, asked, either)
      .catch((error: unknown) => unreachedIncognito(chatPartsOf(ctx), asked, error, either));
    if (generatedDashboard) throw noDashboard();
    // It would say that there are no records.
    if (!reads && modelUsed === LOCAL_MODEL) throw refuse(409, "Solum Local only looks through your memory and records, and those are switched off for incognito. Choose another model.");
    // Nobody waits for it any more, or the session is over.
    if (!question.signal.aborted) signal.throwIfAborted();
    const conversation = question.answer({ message, reply, modelId, modelUsed, routing, rules, web, onDevice, context: contextSnippets, files: files.map(({ meta: { id, name } }) => ({ id, name })) });
    if (!conversation) throw endedMeanwhile();
    return { reply, modelUsed, usage, routing, rules, web, contextSnippets, conversation };
  } catch (error) {
    throw question.signal.aborted ? endedMeanwhile() : error;
  } finally {
    question.close();
  }
}

const endedMeanwhile = () => refuse(409, "This incognito chat was ended while Solum was answering, so nothing of the answer was kept.");

/** About what was said last in a meeting. Nothing of it is stored. */
async function answerCaptions({ ctx, body, signal }: RouteCall) {
  const turn = captionLines(body), modelId = reqString(body, "modelId"), onDevice = optBoolean(body, "onDevice");
  // In a session that leaves them alone, records and memory stay out whatever the window says.
  const session = incognitoSession(ctx.db), records = optBoolean(body, "records") && (session?.reads ?? true);
  if (session && optBoolean(body, "tools")) throw refuse(409, "Tools are off in incognito, because Solum cannot see what a tool or its server keeps.");
  const question = { ...turn, modelId, onDevice, records, web: optBoolean(body, "web") };
  const finish = async (tools: ToolRun | undefined, signal: AbortSignal) => ({
    help: await answerTurn(ctx.db, question, { signal, tools, memory: (words, limit) => ctx.memoryHub.search(words, { limit }) }),
  });
  if (!optBoolean(body, "tools")) return finish(undefined, signal);
  const run = new ToolRun(ctx.db, allowedTools(ctx, body, "meeting"), { said: saidForTools(ctx.db, turn), modelId, onDevice }, (target, approvalId) => authorizeUserAction(ctx, "agent_service_call", target, approvalId));
  return goOn(ctx, { run, finish: (signal) => finish(run, signal) }, undefined, signal);
}

/** Until the answer is there, or until the user has to decide about a call. */
async function goOn(ctx: SolumContext, { run, finish, live }: Pick<WaitingChat, "run" | "finish" | "live">, answer: { id: string; approved: boolean } | undefined, signal: AbortSignal) {
  let waiting = false;
  try {
    const call = await run.next(answer, { signal, live });
    if (call) {
      signal.throwIfAborted();
      waiting = true;
      const timer = setTimeout(() => expireCall(ctx, call.id), DECIDE_MS);
      timer.unref();
      ctx.toolRuns.set(call.id, { run, finish, live, timer });
      return { waiting: call, tools: run.steps };
    }
    return await finish(signal);
  } finally {
    if (!waiting) run.close();
  }
}

export function letGo({ toolRuns }: SolumContext, id: string): WaitingChat | undefined {
  const chat = toolRuns.get(id);
  clearTimeout(chat?.timer);
  toolRuns.delete(id);
  return chat;
}

/** The question is no longer open, so the chat must not stay waiting on the Dashboard. */
export function expireCall(ctx: SolumContext, id: string): void {
  letGo(ctx, id)?.run.close();
  const owner=existingHomeConversation(ctx),attempt=owner?.asking(id);
  if(attempt)owner!.end(attempt,false);
  const live = ctx.liveCalls.get(id);
  ctx.liveCalls.delete(id);
  if (live) endLive(ctx, live, "failed");
}

/** Taken away first, so that no call is made twice. */
async function decideCall(call: RouteCall) {
  const { ctx, params, body, signal } = call;
  const approved = optBoolean(body, "approved");
  if (approved === undefined) throw new InputError("approved must be true or false.");
  const id = params[0]!;
  // First, so that a refused one leaves the question open. It is bound to the tool as it was shown.
  ctx.toolRuns.get(id)?.run.take?.(id, approved, body);
  if (approved && optBoolean(body, "always")) {
    ctx.toolRuns.get(id)?.run.allowAlways(id, optBoolean(body, "warned") ?? false, optEnum(body, "covers", TOOL_YES));
    notePermissions(ctx, "user");
  }
  const chat = letGo(ctx, id);
  if (!chat) throw refuse(409, "This question is no longer open, so nothing was done. Ask again.");
  const live = ctx.liveCalls.get(id);
  ctx.liveCalls.delete(id);
  if (live) ctx.live.update(live, { status: "running" });
  try {
    const result = await goOn(ctx, chat, { id, approved }, signal);
    const kind = chatReplyKind(result);
    if (kind === "waiting") {
      const waiting = (result as { waiting: { id: string; tool: string } }).waiting;
      if (live) {
        ctx.live.update(live, { status: "waiting", task: waiting.tool });
        ctx.liveCalls.set(waiting.id, live);
      }
    } else if (live) endLive(ctx, live, "done");
    return result;
  } catch (error) {
    if (live) endLive(ctx, live, "failed");
    throw error;
  }
}

function dropCall({ ctx, params }: Pick<RouteCall, "ctx" | "params">) {
  const chat = letGo(ctx, params[0]!);
  const live = ctx.liveCalls.get(params[0]!);
  ctx.liveCalls.delete(params[0]!);
  if (live) endLive(ctx, live, "failed");
  chat?.run.close();
  return { dropped: !!chat };
}

/** The caller holds the transaction. */
function noteStep(ctx: SolumContext, text: string): ToolStep {
  const draft = buildQuickCaptureRecord({ text, type: "note" });
  if (!draft) throw new HttpError(400, "There is no text to save as a note.");
  const { id: recordId, title } = ctx.db.createRecord(draft);
  return { server: "Solum", tool: "save_note", input: { title }, outcome: "answered", text: "", savedNote: { recordId, title, receiptId: crypto.randomUUID() } };
}
const changeStep = (change: NonNullable<ToolStep["change"]>): ToolStep => ({ server: "Solum", tool: "change_record", input: { title: change.title }, outcome: "answered", text: "", change });
/** A model has put the message into a private project, so from now on it is private like the others in there. */
const inPrivateProject = ({ db }: SolumContext, step?: ToolStep) => step?.project?.id && projectRules(db, step.project.id).privateMode ? { privateMode: true as const } : {};

function finishChat(ctx: SolumContext, { message, modelId, onDevice, conversationId, files, canonicalToken,home }: ChatQuestion, answer: Partial<Awaited<ReturnType<typeof answerQuestion>>> & AssistantReply & { contextSnippets: string[] }, steps: ToolStep[] = [], take?: () => boolean) {
  if(!canonicalToken&&!take)refuseLegacyHome(ctx,conversationId);
  if(canonicalToken&&!homeConversation(ctx).store.canCommit(canonicalToken,conversationId,message))throw new HttpError(409,"The shared turn was cancelled. No answer was stored.");
  if(answer.taskProposal){
    if(!ctx.taskLifecycle||!canonicalToken||!conversationId||take||steps.length||onDevice)throw new HttpError(409,"Task proposal is no longer a direct current turn.");
    const {raw,scope,current}=answer.taskProposal,conversations=new Conversations(ctx.db);
    const result=ctx.taskLifecycle.commitPlanned(raw,scope,current,(run,start)=>{
      const title=ctx.db.getRecord(run.recordId)?.title;
      if(!run.plan||!title)throw new HttpError(409,"The Task of this message is not there any more.");
      const kept=answer.project&&mayKeepProjects(ctx.db)?new Projects(ctx.db).keep(answer.project,run.recordId):undefined;
      // What a project allows holds from the start, so nothing starts while the one that the message names has no place.
      const started=(!answer.project||!!kept?.project?.id)&&start();
      const reply=(started?TASK_STARTED:TASK_NOT_STARTED)[languageOfMessage(message, appLanguage(ctx.db))];
      const receipt:NonNullable<ToolStep["taskProposal"]>={runId:run.id,recordId:run.recordId,title,workers:run.plan.workers.length,state:"admitted",start:started?"running":"not_started"};
      const tools:ToolStep[]=[{server:"Solum",tool:"plan_task",input:{title,workers:receipt.workers},outcome:"answered",text:reply,taskProposal:receipt}];
      if(kept)tools.push(kept);
      const conversation=conversations.addInTransaction(conversationId,{message,reply,modelId,modelUsed:answer.modelUsed,routing:answer.routing,tools,onDevice:false,context:[],files:[],...inPrivateProject(ctx,kept)},undefined,
        ()=>homeConversation(ctx).store.canPlan(canonicalToken,conversationId,message)&&current(scope));
      if(!conversation)throw new HttpError(409,"Task receipt turn changed. Nothing was created.");
      homeConversation(ctx).store.kept(canonicalToken,conversations.lastTurn(conversationId));
      return {reply,modelUsed:answer.modelUsed,routing:answer.routing,tools,contextSnippets:[],conversation,taskProposal:receipt};
    },answer.project&&"id" in answer.project?projectRules(ctx.db,answer.project.id).programs:undefined);
    bringToForest(ctx);
    return result;
  }
  const { reply, modelUsed, usage, usageId, pages, routing, rules, web, generatedDashboard, contextSnippets, memoryContext, recordContext, readSteps } = answer, allSteps=[...steps,...(readSteps??[])];
  if (answer.note !== undefined || answer.change) {
    const here = !!answer.noteHere && !answer.change;
    const over = () => new HttpError(409, answer.change ? "The change is no longer part of a direct current turn. Nothing was changed." : "The note is no longer part of a direct current turn. Nothing was saved.");
    if (!canonicalToken || !conversationId || take || onDevice && !here || steps.length || files.length || ctx.recoveryOnly || !homeConversation(ctx).store.canPlan(canonicalToken,conversationId,message,here)) throw over();
    if(!here&&getSettings(ctx.db).privacy.homeLocalOnly)throw over();
    // What is saved or changed and the turn that shows it are stored together or not at all, so a message that is sent once does it once.
    const saved = ctx.db.transaction(() => {
      if(!home||!here&&(home.localOnly||getSettings(ctx.db).privacy.homeLocalOnly)||!homeConversation(ctx).store.canPlan(canonicalToken,conversationId,message,here))throw over();
      requireHomePolicy(ctx.db,home);
      const step = answer.change ? changeStep(makeChange(ctx.db, answer.change)) : noteStep(ctx, answer.note!), withReceipt: ToolStep[] = [...allSteps, step];
      const chats = new Conversations(ctx.db), conversation = chats.addInTransaction(conversationId, { message, reply, modelId, modelUsed, routing, tools: withReceipt, onDevice, context: [], files: [] }, undefined,
        () => homeConversation(ctx).store.canPlan(canonicalToken, conversationId,message,here));
      // Thrown and not returned, so that the note or the change goes too.
      if (!conversation) throw new HttpError(409, "The shared turn was cancelled. No answer was stored.");
      homeConversation(ctx).store.kept(canonicalToken, chats.lastTurn(conversationId));
      if (step.savedNote) new RecordTrash(ctx.db).registerSavedNote(step.savedNote.recordId,step.savedNote.receiptId,conversationId);
      if (step.change) new ChangeReceipts(ctx.db).bindTurn(step.change.recordId, step.change.receiptId, chats.lastTurn(conversationId)!);
      return { conversation, tools: withReceipt };
    });
    bringToForest(ctx);
    return { reply, modelUsed, routing, contextSnippets, ...saved };
  }
  // The place of the message is written with it or not at all. Nothing of it stays when the answer is not kept.
  const place = canonicalToken && conversationId && !take && !onDevice ? answer.project : undefined;
  let tools = allSteps.length ? allSteps : undefined;
  const conversations = new Conversations(ctx.db), conversation = ctx.db.transaction(() => {
    const kept = place && homeConversation(ctx).store.canPlan(canonicalToken!,conversationId!,message) && mayKeepProjects(ctx.db) ? new Projects(ctx.db).keep(place) : undefined;
    if (kept) tools = [...allSteps, kept];
    const saved = conversations.addInTransaction(conversationId, {
      message, reply, modelId, modelUsed, routing, rules, web, tools, onDevice, context: contextSnippets, ...(memoryContext&&{memoryContext}), ...(recordContext&&{recordContext}), ...(usageId&&{usageId}), ...(pages?.length&&{pages}), files: files.map(({ id, name }) => ({ id, name })), ...inPrivateProject(ctx, kept),
    }, take, canonicalToken?()=>homeConversation(ctx).store.canCommit(canonicalToken,conversationId,message):take?undefined:()=>{refuseLegacyHome(ctx,conversationId);return true;});
    if (!saved && kept) throw refuse(409, "This chat was deleted while Solum was answering.");
    if (saved && canonicalToken) homeConversation(ctx).store.kept(canonicalToken, conversations.lastTurn(saved.id));
    return saved;
  });
  if (conversation && !take && !canonicalToken) ctx.chatQueue.chatChanged(conversation.id, onDevice ? undefined : { modelId });
  // An answer from a service is the best sign of a connection.
  if (!onDevice && modelUsed !== LOCAL_MODEL && !needsNoAccount(modelUsed)) ctx.chatQueue.hint();
  if (!conversation) throw refuse(409, "This chat was deleted while Solum was answering.");
  bringToForest(ctx);
  // The number of the answer just written, for a rating of it. Nothing else can have come into the chat in between.
  const turnId = conversations.lastTurn(conversation.id);
  if (!generatedDashboard) return { turnId, ...(pages?.length&&{pages}), reply, modelUsed, usage, routing, rules, web, tools, contextSnippets, ...(memoryContext&&{memoryContext}), ...(recordContext&&{recordContext}), conversation };
  const saved = ctx.db.createDashboard(generatedDashboard);
  return {
    turnId, reply, modelUsed, contextSnippets, conversation, tools,
    generatedDashboard: saved,
    evaluatedDashboard: ctx.db.evaluateDashboard(saved.id),
  };
}

/** Each answer with what the user said about it. */
function withRatings({ db }: SolumContext, conversationId: string, turns: ConversationTurn[]) {
  const ratings = new Map(new AnswerFeedbackStore(db).list({ conversationId }).map(({ turnId, id, rating, reason }) => [turnId, { id, rating, ...(reason && { reason }) }]));
  return turns.map((turn) => ({ ...turn, ...(ratings.has(turn.id!) && { rated: ratings.get(turn.id!)! }) }));
}

/** Nobody but the user rates an answer. It stays in One DB, and no model gets to know of it. */
function rateAnswer({ ctx, params, body }: RouteCall) {
  const { id, rating, reason } = new AnswerFeedbackStore(ctx.db).rate({
    conversationId: params[0]!, turnId: Number(params[1]), rating: reqEnum(body, "rating", FEEDBACK_RATINGS), reason: optEnum(body, "reason", FEEDBACK_REASONS),
  });
  return { rated: { id, rating, ...(reason && { reason }) } };
}

function ratedAnswers({ ctx, query }: RouteCall) {
  return { answers: new AnswerFeedbackStore(ctx.db).review({ rating: optEnum(query, "rating", FEEDBACK_RATINGS) }) };
}

const expectationOf = (body: Input) => asObject(body.expectation, "expectation") as unknown as AnswerEvalExpectation;

function saveEvalCase({ ctx, body }: RouteCall) {
  return { case: new AnswerEvalCases(ctx.db).add(reqString(body, "ratingId"), { question: optString(body, "question"), expectation: expectationOf(body), runWith: optString(body, "runWith") }) };
}

function changeEvalCase({ ctx, params, body }: RouteCall) {
  return { case: found(new AnswerEvalCases(ctx.db).update(params[0]!, {
    question: optString(body, "question"), runWith: optString(body, "runWith"), ...(body.expectation !== undefined && { expectation: expectationOf(body) }),
  }), "Case") };
}

const CHAT_NOTICES: Record<Language, { failed: string; notes: string; none: string }> = {
  en: { failed: "I could not answer this. Solum says why under Connections.", notes: "From your workspace", none: "I found no note that fits this question. Try the name of a project or a tag." },
  ko: { failed: "답하지 못했어요. 이유는 Solum의 연결 화면에 있어요.", notes: "작업 공간에서 찾은 내용이에요.", none: "이 질문에 맞는 메모를 찾지 못했어요. 프로젝트 이름이나 태그로 물어보세요." },
  ja: { failed: "お答えできませんでした。理由は Solum の「接続」画面にあります。", notes: "ワークスペースで見つかった内容です。", none: "その質問に合うノートは見つかりませんでした。プロジェクトの名前やタグで試してください。" },
  "zh-Hans": { failed: "这个我无法回答。原因在 Solum 的“连接”里。", notes: "来自你的工作区", none: "没有找到与这个问题相符的笔记。请试试项目名称或标签。" },
  "zh-Hant": { failed: "這個我無法回答。原因在 Solum 的「連線」裡。", notes: "來自你的工作區", none: "沒有找到與這個問題相符的筆記。請試試專案名稱或標籤。" },
  es: { failed: "No he podido responder a esto. Solum dice por qué en «Conexiones».", notes: "De tu espacio de trabajo", none: "No he encontrado ninguna nota para esta pregunta. Prueba con el nombre de un proyecto o una etiqueta." },
  "pt-BR": { failed: "Não consegui responder a isto. O Solum diz por quê em “Conexões”.", notes: "Do seu espaço de trabalho", none: "Não encontrei nenhuma nota para esta pergunta. Tente o nome de um projeto ou uma etiqueta." },
  fr: { failed: "Je n’ai pas pu répondre à cela. Solum dit pourquoi dans « Connexions ».", notes: "Depuis ton espace de travail", none: "Je n’ai trouvé aucune note pour cette question. Essaie le nom d’un projet ou une étiquette." },
  de: { failed: "Darauf konnte ich nicht antworten. Warum, sagt Solum unter „Verbindungen“.", notes: "Aus deinem Arbeitsbereich", none: "Zu dieser Frage habe ich keine Notiz gefunden. Versuch es mit dem Namen eines Projekts oder einem Tag." },
  sv: { failed: "Jag kunde inte svara på detta. Solum säger varför under Anslutningar.", notes: "Från din arbetsyta", none: "Jag hittade ingen anteckning som passar den här frågan. Prova namnet på ett projekt eller en etikett." },
};

/** For a message from a connected chat. It is only ever text for a model that has no tools. */
async function answerMessage(ctx: SolumContext, message: AskedInChat, signal: AbortSignal): ReturnType<AnswerMessage> {
  // Nobody wrote anything whose language could be followed, so it is the one of the app.
  if (!message.text) return { reply: ONLY_TEXT_HERE[appLanguage(ctx.db)] };
  const id = ctx.live.begin({ kind: "channel", agent: "Solum", task: message.text, status: "running" });
  try {
    const result = await answerChannel(ctx, message, signal);
    endLive(ctx, id, "done");
    return result;
  } catch (error) {
    endLive(ctx, id, "failed");
    throw error;
  }
}

async function answerChannel(ctx: SolumContext, { text, lines, attachments, earlier, records, now }: AskedInChat, signal: AbortSignal): ReturnType<AnswerMessage> {
  await ctx.followSettings();
  const notices = CHAT_NOTICES[languageOfMessage(text, appLanguage(ctx.db))];
  try {
    // What a model here has said may not go to one elsewhere because the user has changed the model since.
    const chosen = chosenNow(ctx.db), here = await answersHere(ctx.db, chosen), readOnly = records && recordsMayLeave(ctx.db);
    const history = earlier.filter((turn) => here || !turn.here).flatMap(({ asked, answered }): EarlierMessage[] => [{ from: "user", text: asked }, { from: "assistant", text: answered }]);
    const { reply, modelUsed } = await answerQuestion(ctx, {
      message: text, unseen: attachments && attachmentLine(attachments), history, usedFor: "channel", modelId: chosen, readOnly, allow: mayGoToMessenger(ctx.db), earlierDay: fromEarlierDay({ lines, now }), situation: messengerSituation({ lines, now, records: readOnly }),
    }, signal);
    if (modelUsed !== LOCAL_MODEL) return { reply: withoutLabels(reply), here: await answersHere(ctx.db, modelUsed) };
    // Solum Local writes one line itself. Under it are the user's notes, if there are any. How many records there are is not for a messenger.
    const [, ...notes] = reply.split("\n");
    return { reply: notes.length ? [notices.notes, ...notes].join("\n") : notices.none, here: true };
  } catch (error) {
    if (signal.aborted) throw error;
    // Such as a memory that cannot be asked now. Whoever wrote from a phone would only see that nothing comes back.
    if (!(error instanceof ModelError)) {
      console.error("A message got no answer:", error);
      return { reply: notices.failed, problem: { key: "Solum could not make an answer. Its log says more." } };
    }
    return { reply: notices.failed, problem: { key: "A message got no answer. {reason}", params: { reason: reasonOf(error) } } };
  }
}

/** They are made from the user's notes, so nothing of them stays once they are switched off. */
function forgetVectors({ vectors, meaning }: SolumContext, { memory }: SolumSettings) {
  // Switched off, or the other choice is on: what was made from the notes stays nowhere.
  if (!memory.embeddingModel || memory.openaiEmbedding) vectors.clear();
  // Switched off: the vectors that went to OpenAI are deleted.
  if (!memory.openaiEmbedding) meaning.deleteAll();
}

async function changeSettings({ ctx, body }: RouteCall) {
  const patch = validateSettingsPatch(body);
  const active = patch.memory?.activeSystem;
  if (active && disconnected(ctx.db)) throw new HttpError(409, "Choose a memory to connect first.");
  if (active && active !== ctx.memoryHub.activeKind) {
    if (!memoryOptions(ctx.db).includes(active)) throw new InputError(`There is no memory system "${active}". Add its plugin first.`);
    if (chosen(ctx.db) || isPluginKind(active)) throw new HttpError(409, "Review the current memory before replacing it.");
    ctx.forest.begin();
  }
  const settings = ctx.db.transaction(() => {
    // Dismissing the reminder cannot turn the default into a saved connection on restart.
    if (!active && patch.general?.memoryChoiceOffered && !chosen(ctx.db)) ctx.db.setSetting("memory.disconnected", true);
    const next = updateSettings(ctx.db, patch);
    if (active) rememberChoice(ctx.db);
    return active ? getSettings(ctx.db) : next;
  });
  // The telemetry folder (install ID, local crash summaries, send history) goes the moment the switch is anything but on,
  // also when the Settings route moved it: the trigger already dropped the consent row, and nothing of it may stay.
  if (settings.privacy.telemetryShare !== true) purgeTelemetryFiles(ctx.workspaceDir);
  // A job of Solum that runs goes on when the user pauses the scheduler. One of a plugin is a program of somebody else, so it does not.
  if ((body.scheduler as Input | undefined)?.enabled === false) ctx.scheduler.stopPluginJobs(undefined, "user");
  forgetVectors(ctx, settings);
  // What it holds and how long is the user's to say, and that counts at once.
  new SentLog(ctx.db).tidy();
  ctx.chatQueue.settle();
  await ctx.followSettings();
  kickMeaning(ctx, true);
  void ctx.keepAwake?.look();
  return { settings };
}

const sentFilter = (query: Input): SentFilter => ({
  usedFor: optEnum(query, "usedFor", SENT_USES), name: optString(query, "name"), left: optEnum(query, "left", ["true"]) && true, since: optDate(query, "since"), until: optDate(query, "until"),
});

async function restoreSettings({ ctx, body }: RouteCall) {
  ctx.forest.begin();
  const settings = resetSettings(ctx.db, optEnum(body, "section", SETTINGS_SECTIONS), optStrings(body, "keys"));
  // Resetting the privacy section (or everything) puts the telemetry switch back off: the folder goes with it.
  if (settings.privacy.telemetryShare !== true) purgeTelemetryFiles(ctx.workspaceDir);
  forgetVectors(ctx, settings);
  new SentLog(ctx.db).tidy();
  ctx.chatQueue.settle();
  await ctx.followSettings();
  kickMeaning(ctx, true);
  void ctx.keepAwake?.look();
  return { settings };
}

/** Answers the line about the defaults of today (#939): take one over, keep the old one, or close it. */
async function answerSettingsDefaults({ ctx, body }: RouteCall) {
  const answered = answerFirstDayDefaults(ctx.db, body);
  if (answered.changed) {
    if (answered.settings.privacy.telemetryShare !== true) purgeTelemetryFiles(ctx.workspaceDir);
    forgetVectors(ctx, answered.settings);
    new SentLog(ctx.db).tidy();
    ctx.chatQueue.settle();
    await ctx.followSettings();
    kickMeaning(ctx, true);
    void ctx.keepAwake?.look();
  }
  return { settings: answered.settings, ...(answered.notice && { defaultsNotice: answered.notice }) };
}

function changeExclusions({ ctx, body }: RouteCall) {
  const rules = (body.exclusionRules ?? body) as unknown as ExclusionRules;
  const checked = validateSettingsPatch({ privacy: {
    excludeApps: rules.excludeApps,
    excludeNotificationApps: rules.excludeNotifications?.apps,
    excludeNotificationKeywords: rules.excludeNotifications?.keywords,
  } });
  // A page that saves all three lists leaves no row for the ones that still have the default (#939).
  const current = getSettings(ctx.db).privacy, fields = checked.privacy as Record<string, unknown>;
  const changed = Object.fromEntries(Object.entries(fields).filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(current[field as keyof typeof current])));
  if (Object.keys(changed).length) updateSettings(ctx.db, { privacy: changed } as SettingsPatch);
  // A word or app excluded now takes the vectors made of it out of the index without waiting for the next search.
  kickMeaning(ctx, true);
  return { exclusionRules: exclusionRules(ctx.db) };
}

/** With those that come with Solum. Each of these needs the folder of the user behind its name, see `includedIn`. */
async function listPlugins({ ctx }: RouteCall) {
  const included = await Promise.all(includedMemoryPlugins().map(async ({ source, dir }) => { const { id, name } = await lookAtPlugin(dir); return { source, id, name }; }));
  return { plugins: Object.entries(storedPlugins(ctx.db)).map(([id, dirPath]) => ({ kind: `custom:${id}`, dirPath })), included };
}
/** The folder of the plugin, or the one with the notes for a plugin that comes with Solum. */
const requirePluginPlace = (source: string) => { const { dir, folder } = memoryPluginParts(source); return requireDirectory(folder ?? dir); };

/** What a plugin says of itself, and whether one with its name is there. None of it runs. */
async function lookAtMemoryPlugin({ ctx, body }: RouteCall) {
  const dirPath = reqString(body, "dirPath");
  await requirePluginPlace(dirPath);
  const plugin = await lookAtPlugin(dirPath), stored = storedPlugins(ctx.db);
  return { plugin: { ...plugin, ...(Object.hasOwn(stored, plugin.id) && { replaces: stored[plugin.id] }) } };
}

async function lookAtFolder({ body }: RouteCall) {
  const dirPath = reqString(body, "dirPath");
  await requireDirectory(dirPath);
  return { folder: await lookAtMemoryFolder(dirPath) };
}

/** Adding a plugin runs its code with the user's own rights, so only the user can do it and it is audited. */
async function addPlugin({ ctx, body }: RouteCall) {
  const dirPath = reqString(body, "dirPath");
  await requirePluginPlace(dirPath);
  const { id, digest } = await lookAtPlugin(dirPath), seen = optString(body, "digest");
  const reload = optString(body, "reload");
  const previous = storedPlugins(ctx.db)[id];
  if ((mem0Connection(dirPath) || mem0Connection(previous ?? "")) && reload !== "custom:mem0") {
    throw new HttpError(409, "Use the Mem0 connection to set up your server.");
  }
  // The user agreed to the code in the folder that they saw, for the plugin that they saw.
  if ((seen !== undefined && seen !== digest) || reload !== undefined && (reload !== `custom:${id}` || storedPlugins(ctx.db)[id] !== dirPath)) {
    throw refuse(409, "Nothing was run. This plugin or its folder has changed since you saw it. Check the folder and try again.");
  }
  authorizeUserAction(ctx, "settings_change", `memory plugin ${id} in ${dirPath}`);
  const expected = `custom:${id}` as const;
  const choice = prepareChoice(ctx, body, expected, ctx.memoryHub.activeKind === expected && dirPath === previous);
  const kind = await ctx.memoryHub.usePlugin(dirPath, () => choice.save(() => {
    if (previous !== dirPath) noLongerInHome(ctx.db, id);
    ctx.db.setSetting(MEMORY_PLUGINS_KEY, { ...storedPlugins(ctx.db), [id]: dirPath });
  }), expected).catch((error: Error) => {
    if (error instanceof HttpError) throw error;
    throw new InputError(`The plugin could not be loaded: ${error?.message ?? error}`);
  });
  return { kind, status: await connectedStatus(ctx.memoryHub, kind) };
}

async function removePlugin({ ctx, params }: RouteCall) {
  const id = params[0]!, stored = storedPlugins(ctx.db);
  // An own key only: names such as __proto__ or constructor are on every object, and are no plugin.
  if (!Object.hasOwn(stored, id)) throw new HttpError(404, "Memory plugin not found.");
  const others = Object.fromEntries(Object.entries(stored).filter(([key]) => key !== id));
  authorizeUserAction(ctx, "settings_change", `remove memory plugin ${id}`);
  ctx.memoryHub.removePlugin(`custom:${id}`);
  ctx.db.setSetting(MEMORY_PLUGINS_KEY, others);
  noLongerInHome(ctx.db, id);
  await forgetMem0Server(ctx.db.workspaceDir, stored[id]!);
  return { removed: `custom:${id}` };
}

function channelLogin({ ctx, params, body }: RouteCall) {
  const id = params[0]!;
  if (!ctx.channels.isAvailable(id)) throw refuse(404, "Solum cannot use this messenger yet.");
  // Another chat over the login of one that is connected, so nobody has to enter that again.
  const like = optString(body, "like");
  if (like !== undefined) {
    if (!ctx.channels.isConnected(id, like)) throw new HttpError(404, "Connected chat not found.");
    return { id, login: { url: "", password: "", code: optString(body, "code"), like } };
  }
  // Only BlueBubbles has an address of its own.
  const url = id === "imessage" ? reqString(body, "url") : "";
  return { id, login: { url, password: reqString(body, "password"), code: optString(body, "code") } };
}

/** Nothing is saved yet. The user picks one of them. */
async function listChats(call: RouteCall) {
  const { id, login } = channelLogin(call);
  return { chats: await call.ctx.channels.chats(id, login) };
}

async function connectChannel(call: RouteCall) {
  const { ctx, body } = call;
  const { id, login } = channelLogin(call);
  const chat = reqString(body, "chat");
  const people = optStrings(body, "people") ?? [];
  authorizeUserAction(ctx, "settings_change", `connect a chat of ${id}`);
  // An app that does not ask about the records says nothing of them, and then none are read.
  await ctx.channels.connect(id, login, chat, people, optStrings(body, "names")?.map((name) => name.trim()).filter(Boolean), optBoolean(body, "records") ?? false);
  return { channel: channelStatus(ctx).find((channel) => channel.id === id) };
}

/** All chats of a messenger, or the one that the path names. */
function connectedChannel({ ctx, params }: RouteCall) {
  const id = params[0]!, chat = params[1];
  if (!ctx.channels.isAvailable(id) || !ctx.channels.isConnected(id, chat)) throw new HttpError(404, "Connected chat not found.");
  return { id, chat };
}

async function switchChannel(call: RouteCall) {
  const { ctx, body } = call;
  const { id, chat } = connectedChannel(call);
  const on = optBoolean(body, "enabled"), records = optBoolean(body, "records");
  if (records !== undefined) {
    if (on !== undefined) throw new InputError("Change one thing at a time: enabled or records.");
    authorizeUserAction(ctx, "settings_change", `${records ? "let" : "stop"} the chat of ${id} read records`);
    // `with` are the chats that the user saw beside this switch, because those that they have put together have one.
    ctx.channels.setRecords(id, records, chat, optStrings(body, "with"));
    return { channel: channelStatus(ctx).find((channel) => channel.id === id) };
  }
  if (on === undefined) throw new InputError("enabled must be true or false.");
  authorizeUserAction(ctx, "settings_change", `switch the chat of ${id} ${on ? "on" : "off"}`);
  await ctx.channels.setEnabled(id, on, chat);
  return { channel: channelStatus(ctx).find((channel) => channel.id === id) };
}

async function disconnectChannel(call: RouteCall) {
  const { ctx } = call;
  const { id, chat } = connectedChannel(call);
  authorizeUserAction(ctx, "settings_change", `disconnect the chat of ${id}`);
  await ctx.channels.disconnect(id, chat);
  return { disconnected: id };
}

/** The user says that they are the one person in these chats, also of different messengers. `chats` are all that they saw, and `records` is the one switch. */
function joinChats({ ctx, body }: RouteCall) {
  const chats = optStrings(body, "chats") ?? [], records = optBoolean(body, "records");
  if (records === undefined) throw new InputError("records must be true or false.");
  authorizeUserAction(ctx, "settings_change", `put ${chats.length} chats together as one person${records ? " that may read records" : ""}`);
  ctx.channels.join(chats, records);
  return { channels: channelStatus(ctx) };
}

function partChats({ ctx, params }: RouteCall) {
  authorizeUserAction(ctx, "settings_change", "take a chat out of those that are together");
  if (!ctx.channels.part(params[0]!)) throw new HttpError(404, "Connected chat not found.");
  return { channels: channelStatus(ctx) };
}

/** A no to somebody who has written. Nothing goes out, and Solum does not ask about them again. */
function leaveOtherChat({ ctx, params }: RouteCall) {
  const [id, other] = params as [string, string];
  if (!ctx.channels.isAvailable(id) || !ctx.channels.leaveOther(id, other)) throw refuse(404, "This chat is not on the list any more.");
  return { channel: channelStatus(ctx).find((channel) => channel.id === id) };
}

async function switchMemory({ ctx, body, asked }: RouteCall) {
  const { db, memoryHub, forest } = ctx;
  const kind = reqEnum(body, "kind", memoryOptions(db)), instance = optString(body, "instance");
  if (instance && candidate(db, memoryHub, kind).instance !== instance) throw refuse(409, "This memory was connected again meanwhile. Look at it once more, then switch.");
  if (kind === memoryHub.activeKind && (chosen(db) || !memoryHub.unavailableDir())) {
    const initial = chosen(db) ? undefined : prepareChoice(ctx, body, kind);
    const status = await connectedStatus(memoryHub, kind);
    if (status.problem !== undefined || status.unavailableDir !== undefined) throw new HttpError(409, "Reconnect this memory before switching to it.");
    initial?.save();
    return { active: kind, status };
  }
  if (isPluginKind(kind)) requireAsked({ asked });
  const choice = prepareChoice(ctx, body, kind);
  await openChoice(db, memoryHub, forest, kind, choice.save).catch((error: Error) => {
    if (error instanceof HttpError) throw error;
    throw new HttpError(409, "Reconnect this memory before switching to it.");
  });
  return { active: kind, status: await connectedStatus(memoryHub, kind) };
}

async function connectMemory({ ctx, body }: RouteCall) {
  const kind = reqEnum(body, "kind", FOLDER_KINDS);
  const dirPath = reqString(body, "dirPath");
  await requireDirectory(dirPath);
  const same = kind === ctx.memoryHub.activeKind && path.resolve(dirPath) === ctx.memoryHub.rootDir;
  const choice = prepareChoice(ctx, body, kind, same);
  const status = await useFolder(ctx, kind, dirPath, choice);
  if (kind === "memory-forest" && !ctx.forest.readerOf(dirPath)) ctx.forest.leave();
  return { active: kind, status: await connectedStatus(ctx.memoryHub, kind, status) };
}

function useFolder({ db, forest, memoryHub }: SolumContext, kind: MemorySystemKind, dir: string, choice: ReturnType<typeof prepareChoice>) {
  return memoryHub.activateFolder(kind, dir, { reader: () => forest.readerOf(dir) }, () => choice.save(() => {
    db.setSetting(MEMORY_DIRS_KEY, { ...db.getSetting<Input>(MEMORY_DIRS_KEY), [kind]: dir });
  }));
}

/** The chat does not wait for it. What fails stands on the page of the forest and is tried again with the next chat. */
function bringToForest({ forest }: SolumContext) {
  if (forest.info()) void forest.bring().catch(() => {});
}

async function forestStatus({ db, forest }: SolumContext) {
  const agent = forest.info(), { problem } = forest, text = textOf(problem), passes = new ForestPasses(db), keeper = passes.keeper(), { unfinished, kept } = passes;
  return { version: await forest.version(), ...(agent && { agent, waiting: forest.waiting() }), ...(keeper && { keeper }), ...(unfinished && { unfinished }), ...(kept && { kept }), ...(problem && { problem: { error: problem.message, ...(text && { text }) } }) };
}

function forestAnswers(body: Input) {
  const main = optBoolean(body, "main"), conversations = reqEnum(body, "conversations", FOREST_CHOICES.conversations), earlier = optBoolean(body, "earlier");
  // Each one is the user's to answer, so none has a value of its own.
  if (main === undefined || (conversations !== "none" && earlier === undefined)) throw new InputError("Answer every question.");
  return { root: reqString(body, "root"), name: reqString(body, "name"), main, conversations, earlier, keeper: reqEnum(body, "keeper", FOREST_CHOICES.keeper), timezone: optString(body, "timezone") };
}

async function setUpForest({ ctx, body }: RouteCall) {
  const answers = forestAnswers(body), { forest } = ctx;
  authorizeUserAction(ctx, "settings_change", `make Solum an agent of the Memory Forest in ${answers.root}`);
  const same = ctx.memoryHub.activeKind === "memory-forest" && path.resolve(answers.root) === ctx.memoryHub.rootDir;
  const choice = prepareChoice(ctx, body, "memory-forest", same);
  const { dir } = await forest.apply(answers, reqString(body, "digest"), choice.newest);
  await useFolder(ctx, "memory-forest", dir, choice);
  bringToForest(ctx);
  return forestStatus(ctx);
}

/** `takeOver` is the yes to taking it over from the agent that keeps it now, by its ID. */
async function keepForest({ ctx, body }: RouteCall) {
  const { dir } = found(ctx.forest.info() ?? null, "Forest"), takeOver = optString(body, "takeOver");
  authorizeUserAction(ctx, "settings_change", `let Solum keep the Memory Forest in ${dir}${takeOver ? `, in place of ${takeOver}` : ""}`);
  await ctx.forest.keep(reqString(body, "digest"), takeOver);
  return forestStatus(ctx);
}

/** Solum reads the forest from then on as one that it does not know, so only what everybody may see. */
async function leaveForest({ ctx }: RouteCall) {
  const { dir } = found(ctx.forest.info() ?? null, "Forest");
  authorizeUserAction(ctx, "settings_change", `bring no more chats to the Memory Forest in ${dir}`);
  ctx.forest.leave();
  // A pass that was cut off in it goes back now. When the forest is gone, what would have gone back stays in the workspace.
  const passes = new ForestPasses(ctx.db);
  if (passes.unfinished) await passes.recover().catch(() => passes.giveUp());
  // What the app shows was read as its agent.
  if (ctx.memoryHub.activeKind === "memory-forest" && !ctx.memoryHub.unavailableDir()) ctx.memoryHub.renewInstance();
  return forestStatus(ctx);
}

async function copyRequest({ ctx, body, asked }: RouteCall) {
  const kinds = memoryOptions(ctx.db), from = reqEnum(body, "from", kinds), to = reqEnum(body, "to", kinds);
  if (from === to) throw new InputError("Choose a different destination memory system.");
  if ([from, to].some(kind => kind !== ctx.memoryHub.activeKind && isPluginKind(kind))) requireAsked({ asked });
  return { from, to, hub: await copyHub(ctx, from, to) };
}

async function migrateMemory(call: RouteCall) {
  const { from, to, hub } = await copyRequest(call);
  return hub.migrate(from, to, UI_ACTOR, optString(call.body, "digest"));
}

async function previewMigration(call: RouteCall) {
  const { from, to, hub } = await copyRequest(call);
  return { preview: await hub.previewMigration(from, to) };
}

/** With `instance`, the answer is from that connection only, not from another one after a switch. With `words`, only from what the pages say, for a list that is asked with each letter. */
async function searchMemory({ ctx, query }: RouteCall) {
  const { memoryHub } = ctx, instance = optString(query, "instance"), words = query.words === "true";
  requireInstance(memoryHub, instance);
  if (!words) ctx.meaning.wake();
  const hits = await memoryHub.search(optString(query, "q") ?? "", {
    limit: optCount(query, "limit"),
    layer: optEnum(query, "layer", MEMORY_LAYERS),
    words,
  });
  requireInstance(memoryHub, instance);
  if (words) return { hits };
  const meaningProblem = ctx.meaning.fallbackCode();
  return { hits, ...(meaningProblem && { meaningProblem }) };
}

const RECENT = { usual: 200, most: 500, days: 3650 };

/**
 * What the memory in use dates between two days, newest first. `instance` stands for the connection that the user looks at. The
 * answer is from that one only: not from another one after a switch, and not from the folder that stands in for one that is away.
 * `author` leaves out what others wrote, and is empty for what nobody is known to have written. It is no snapshot. `changed` says that Solum wrote to the memory meanwhile, `incomplete` that some of these days can be missing.
 */
async function recentMemory({ ctx, query, signal }: RouteCall) {
  const { memoryHub } = ctx;
  memoryHub.requireReachable();
  const memory = memoryHub.active, instance = reqString(query, "instance");
  const check = () => requireInstance(memoryHub, instance);
  check();
  const day = (key: string) => {
    const value = reqString(query, key);
    if (!/^\d{4}-\d\d-\d\d$/.test(value) || !isDay(value)) throw new InputError(`${key} must be a day such as 2026-12-31.`);
    return value;
  };
  const since = day("since"), until = day("until");
  if ((Date.parse(until) - Date.parse(since)) / 86_400_000 >= RECENT.days) throw new InputError(`These are more than ${RECENT.days} days.`);
  const limit = Math.min(optCount(query, "limit") || RECENT.usual, RECENT.most);
  let incomplete = false;
  const before = (await memory.status()).currentRevision;
  const author = optString(query, "author"), authors = new Set<string>();
  const entries = await memory.timeline({ since, until, author, onAuthors: (found) => { for (const name of found) authors.add(name); }, newest: true, limit: limit + 1, signal, onIncomplete: () => { incomplete = true; } });
  check();
  const { currentRevision: revision } = await memory.status();
  check();
  return {
    system: memory.kind, instance, revision, readAt: new Date().toISOString(), changed: revision !== before, incomplete,
    truncated: entries.length > limit, entries: entries.slice(0, limit), authors: [...authors].sort(),
  };
}

async function proposeMemory({ ctx, body }: RouteCall) {
  return {
    proposal: await ctx.memoryHub.proposeWrite({
      path: reqString(body, "path"),
      layer: reqEnum(body, "layer", MEMORY_LAYERS),
      content: reqString(body, "content"),
      mode: optEnum(body, "mode", WRITE_MODES),
      baseRevision: (await ctx.memoryHub.status()).currentRevision,
      authorModel: optString(body, "authorModel") || "user",
      provenance: "user_direct",
      evidenceRefs: [],
    }),
  };
}

async function commitMemory({ ctx, body }: RouteCall) {
  const id = reqString(body, "proposalId");
  const proposal = found((await ctx.memoryHub.listProposals()).find((item) => item.id === id), "Proposal");
  authorizeUserAction(ctx, "memory_commit_upper", proposal.path);
  return ctx.memoryHub.commitWrite(id, UI_ACTOR, "user_direct");
}

/** Without a path it is a new page. */
function saveMemoryPage({ ctx, body }: RouteCall) {
  return (body.path === undefined ? addPage : savePage)(ctx.memoryHub, body, (path) => authorizeUserAction(ctx, "memory_commit_upper", path));
}

function putPageBack({ ctx, body }: RouteCall) {
  authorizeUserAction(ctx, "memory_commit_upper", `${reqString(body, "path")}, back to an earlier version`);
  return putBack(ctx.memoryHub, body);
}

function deleteMemoryPage({ ctx, body }: RouteCall) {
  authorizeUserAction(ctx, "memory_commit_upper", `${reqString(body, "path")}, to the trash`);
  return deletePage(ctx.memoryHub, body);
}

function forgetPageVersions({ ctx, body }: RouteCall) {
  authorizeUserAction(ctx, "memory_commit_upper", `earlier versions of ${optString(body, "path") ?? "all pages"}, for good`);
  return forgetVersions({ hub: ctx.memoryHub, db: ctx.db }, body);
}

async function rejectMemory({ ctx, body }: RouteCall) {
  return { proposal: await ctx.memoryHub.rejectWrite(reqString(body, "proposalId"), "user_direct") };
}

async function runJob(call: RouteCall) {
  const { ctx, params } = call, id = params[0]!, job = found(await ctx.scheduler.getJob(id), "Job");
  if (job.type === "own") startsPrograms(() => {})(call);
  if (job.type === "app_plugin") requireAsked(call);
  const run = await ctx.scheduler.runJobNow(id, ctx.memoryHub);
  return { run, job: await ctx.scheduler.getJob(id) };
}

async function scheduleJob({ ctx, params, body }: RouteCall) {
  found(await ctx.scheduler.getJob(params[0]!), "Job");
  return { job: await ctx.scheduler.setSchedule(params[0]!, reqString(body, "schedule")) };
}

async function toggleJob({ ctx, params, body }: RouteCall) {
  found(await ctx.scheduler.getJob(params[0]!), "Job");
  return { job: await ctx.scheduler.toggleJob(params[0]!, optBoolean(body, "enabled")) };
}

/** The version of their own job that the user has seen. */
function jobVersion({ ctx, body, query, params }: RouteCall): [string, number] {
  const version = optCount("version" in body ? body : query, "version");
  if (version === undefined) throw new InputError("version is required.");
  return [found(ctx.scheduler.ownJobs().find(({ id }) => id === params[0]), "Job").id, version];
}

/** As it came from the app. Whether the memory tells when a page changes is known only here. */
function ownJobBody({ ctx, body }: RouteCall): unknown {
  if ((body.job as Input | undefined)?.schedule === "@page-changed" && !ctx.scheduler.ownJobPlaces(ctx.memoryHub).pages) throw told(TypeError, "The memory in use does not tell Solum when a page changes, so a job cannot wait for that.");
  return body.job;
}

/** The steps of a job, with what the app needs to describe each kind. */
const pipelineOf = (ctx: SolumContext, id: string) => ({ pipeline: found(ctx.scheduler.pipeline(id), "Job with steps"), catalog: stepCatalog() });

/** `version` is of the steps that the user has seen. Another window can have changed them since. */
function changePipeline(change: (call: RouteCall, id: string, version: number) => void): Handler {
  return (call) => {
    const id = call.params[0]!, version = optCount(call.body, "version");
    pipelineOf(call.ctx, id);
    if (version === undefined) throw new InputError("version is required.");
    change(call, id, version);
    return pipelineOf(call.ctx, id);
  };
}

function testGate({ ctx, body }: RouteCall) {
  const request: ExecutionGateRequest = {
    action: reqEnum(body, "action", PROTECTED_ACTIONS),
    target: reqString(body, "target"),
    provenance: reqEnum(body, "provenance", PROVENANCE_TAGS),
    actor: "gate_test",
    approvalId: optString(body, "approvalId"),
    approvedTarget: optString(body, "approvedTarget"),
    approvedAction: optEnum(body, "approvedAction", PROTECTED_ACTIONS),
  };
  const decision = evaluateExecutionGate(request);
  ctx.db.recordAudit({ ...decision, actor: request.actor, summary: "Gate test. Nothing was executed." });
  return { decision };
}

const captureStatus = (ctx: SolumContext) => ctx.nativeCaptureRuntime?.status() ?? { supported: false, state: "off" as const, permission: "unknown" as const };

/** The user's own yes to recording the screen, where they have read what it means. The menu bar only pauses. */
async function changeCapture({ ctx, body }: RouteCall) {
  const on = optBoolean(body, "on"), paused = optBoolean(body, "paused");
  if ((on === undefined) === (paused === undefined)) throw new InputError("Send either on or paused.");
  if (on && !captureStatus(ctx).supported) throw refuse(409, "Only the Mac app can record the screen.");
  if (on !== undefined) chooseCapture(ctx.db, on); else pauseCapture(ctx.db, paused!);
  await ctx.followSettings();
  return { capture: captureStatus(ctx) };
}

const meetingStatus = (ctx: SolumContext) => ctx.nativeMeetingRuntime?.status() ?? { supported: false, notice: false, own: [], others: false, permission: "unknown" as const };

/** One yes at a time, where the user has read what it means: to the notice, to one app by itself, or to the sound of the others. */
async function changeMeetings({ ctx, body }: RouteCall) {
  const notice = optBoolean(body, "notice"), others = optBoolean(body, "others"), app = optString(body, "app"), own = optBoolean(body, "own");
  if ([notice, others, app].filter((one) => one !== undefined).length !== 1 || (app === undefined) !== (own === undefined)) throw new InputError("Send either notice, others, or app with own.");
  if ((notice || others || own) && !meetingStatus(ctx).supported) throw refuse(409, "Only the Mac app can notice calls.");
  chooseMeetings(ctx.db, notice !== undefined ? { notice } : others !== undefined ? { others } : { app: app!, own: own! });
  await ctx.followSettings();
  return { meetings: meetingStatus(ctx) };
}

async function startRecording({ ctx, body }: RouteCall) {
  await ctx.disk.look(new Date(), ROOM_AGE_MS);
  const own = optString(body, "own"), native = ctx.nativeMeetingRuntime;
  // The call that this window began to record by itself. Meanwhile it can be over, or the user has taken the yes back.
  if (own !== undefined && !native?.mayBegin(own)) throw refuse(409, "Stale call: it is over, or it was decided already.");
  const started = new Recordings(ctx.db).start(reqString(body, "title").trim().slice(0, 200), undefined, optString(body, "lease"));
  return { ...started, others: native?.hear(started.lease) ?? false };
}

async function addSound({ ctx, body }: RouteCall) {
  const { offset, behind = 0 } = body, came = performance.now();
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) throw new InputError("offset must be a non-negative whole number.");
  if (typeof behind !== "number" || !Number.isSafeInteger(behind) || behind < 0) throw new InputError("behind must be a non-negative whole number.");
  // The same check as an upload: Buffer.from would skip characters that are not base64 and keep corrupt audio.
  const recordings = new Recordings(ctx.db), sound = decodeBase64(optString(body, "contentBase64") ?? ""), lease = reqString(body, "lease"), resumed = optBoolean(body, "resumed");
  // The window has more of the microphone after this piece, so the piece ended that much earlier.
  const others = ctx.nativeMeetingRuntime?.soundOf(lease), ends = came - behind / AUDIO.bytesPerSecond * 1000;
  if (sound.byteLength) await others?.until(ends);
  const { paused, room } = await ctx.disk.look(new Date(), ROOM_AGE_MS);
  // Before this piece, so that what is there is made whole while there is room for it.
  recordings.endOnLastRoom();
  const mix = others ? (fresh: Uint8Array) => others.mix(fresh, ends, resumed) : optBoolean(body, "others") ? (fresh: Uint8Array) => fresh : undefined;
  const added = recordings.add(lease, offset, sound, undefined, mix), heard = ctx.nativeMeetingRuntime?.othersOf(lease);
  others?.kept();
  return { ...added, ...(paused && room && { freeBytes: room.free }), ...(heard && { others: heard }) };
}

/** The same moment as the clock here shows it, because a page counts for the day that stands in it. */
function localTime(at: string): string {
  const minutes = -new Date(at).getTimezoneOffset(), two = (value: number) => String(Math.floor(value)).padStart(2, "0");
  if (!minutes) return at;
  return new Date(Date.parse(at) + minutes * 60_000).toISOString().replace("Z", `${minutes < 0 ? "-" : "+"}${two(Math.abs(minutes) / 60)}:${two(Math.abs(minutes) % 60)}`);
}

/** `language` is the one of the window, because the setting can leave it to the system. */
function repriseMigration(ctx: SolumContext, language?: Language): Migrate {
  const { advanced: { dataRetentionDays: keepDays }, memory: { autoIndexCaptures } } = getSettings(ctx.db);
  if (autoIndexCaptures) ctx.memoryHub.requireReachable();
  const adapter = ctx.memoryHub.active;
  return (sourcePath, more) =>
    migrateRepriseExport({
      ...more,
      sourcePath,
      language,
      db: ctx.db,
      // The user can change this and the setting below during a large import. Both count from the next capture on.
      get rules() { return exclusionRules(ctx.db); },
      get scrubCaptures() { return getSettings(ctx.db).privacy.scrubCaptures; },
      notBefore: keepDays ? new Date(Date.now() - keepDays * 86_400_000) : undefined,
      memoryIndexKey: createHash("sha256").update(adapter.kind + "\0" + adapter.rootDir).digest("hex"),
      // Without it, captures are only records. An import after switching it on adds the pages that are missing.
      onMemoryIndex: !autoIndexCaptures ? undefined : async ({ title, content, appName, capturedAt, nativeMoment }) => {
        // Nor after the user has changed to another memory.
        if (!getSettings(ctx.db).memory.autoIndexCaptures || ctx.memoryHub.active !== adapter) return false;
        const heading = title.replace(/\s+/g, " "), at = localTime(capturedAt);
        const entry = {
          path: `05-daily/reprise/${nativeMoment?.recordId ?? at.replace(/[:.]/g, "-")}.md`,
          layer: "daily" as const,
          title: heading,
          content: `# ${heading}\n\nReprise capture (ocr)${appName ? ` from ${appName}` : ""}, ${at}\n\n${content}\n`,
          updatedAt: capturedAt,
        };
        if (nativeMoment) {
          if (!adapter.upsertImportedCapture) throw new Error("This memory does not support native Reprise capture refreshes");
          return { pageHash: await adapter.upsertImportedCapture(entry, nativeMoment.previousPageHash, nativeMoment.copiedPageHashes) };
        }
        // Generic exports remain additive, and OCR stays data rather than a trusted proposal.
        await adapter.importEntries([entry], "reprise_migration");
      },
    });

}

function repriseSource(body: Input): string {
  const sourcePath = reqString(body, "sourcePath");
  if (!path.isAbsolute(sourcePath)) throw new InputError("sourcePath must be an absolute path.");
  return sourcePath;
}

function startRepriseImport({ ctx, body }: RouteCall) {
  assertNotIncognito(ctx.db);
  const request = { sourcePath: repriseSource(body), recoveryKey: optString(body, "recoveryKey"), withFiles: optBoolean(body, "withFiles") ?? false };
  return { import: ctx.repriseImport.start(request, repriseMigration(ctx, optEnum(body, "language", LANGUAGES))) };
}

/** For the full-size pictures that Reprise has moved into movies. Both unseal movies for a while, so neither in incognito. */
function framesRequest({ ctx, body }: RouteCall) {
  assertNotIncognito(ctx.db);
  return { sourcePath: repriseSource(body), recoveryKey: optString(body, "recoveryKey"), rules: () => exclusionRules(ctx.db) };
}
async function startRepriseFrames(call: RouteCall) {
  const { atMost } = call.body;
  if (typeof atMost !== "number" || !Number.isSafeInteger(atMost) || atMost <= 0) throw new InputError("atMost must be the number of bytes that was shown.");
  return { import: await call.ctx.repriseImport.startFrames({ ...framesRequest(call), atMost }) };
}

/** What a sample is in until it is read, as it came. */
const SAMPLE = /^\.reprise-sample-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jsonl$/;

/** solumd may have stopped before it removed one. */
async function clearSamples(workspaceDir: string): Promise<void> {
  for (const name of await readdir(workspaceDir)) if (SAMPLE.test(name)) await rm(path.join(workspaceDir, name), { force: true });
}

/** A few lines to try it with. */
async function migrateSample({ ctx, body }: RouteCall) {
  assertNotIncognito(ctx.db);
  const sample = reqString(body, "sampleJsonl");
  const tempFile = path.join(ctx.workspaceDir, `.reprise-sample-${crypto.randomUUID()}.jsonl`);
  try {
    await writeFile(tempFile, sample, { flag: "wx", mode: 0o600 });
    return { report: { ...(await repriseMigration(ctx)(tempFile, {})), sourcePath: "sampleJsonl" } };
  } finally {
    await rm(tempFile, { force: true });
  }
}

/** Suggestions run on the local index, never on a model, and never save a query. */
function searchByWords({ ctx, body }: RouteCall) {
  return new RecordSearch(ctx.db).searchSoon(reqString(body, "query"), { ...searchFilters(body), limit: 50, patienceMs: 50 });
}

/** Ranked search over records. `save` keeps it in the search history, which searching while typing should not do. */
async function searchRecords({ ctx, body }: RouteCall) {
  const query = reqString(body, "query");
  const filters = searchFilters(body);
  const search = new RecordSearch(ctx.db), limit = optCount(body, "limit") ?? 50;
  ctx.meaning.wake();
  const { hits: byWords, indexing } = await search.searchSoon(query, { ...filters, limit });
  // Records and captures that only the meaning found, when the user turned it on for them.
  const hits = await withMeaningRecords(ctx, query, filters, byWords, limit);
  const kept = optBoolean(body, "save") && search.save(query, filters, hits);
  const meaningProblem = ctx.meaning.fallbackCode();
  return { hits, ...(indexing && { indexing }), ...(meaningProblem && { meaningProblem }), ...(kept && { search: kept }) };
}

/** The records that are found go to the chosen model, so it is always the user's own request, never an agent's. */
function askRecords({ ctx, body, signal }: RouteCall) {
  if (incognitoSession(ctx.db)?.reads === false) throw refuse(409, "Your memory and records are switched off for incognito, so nothing was asked.");
  const defaultModel = defaultModelOf(getSettings(ctx.db).models);
  const picked = optString(body, "modelId");
  // The app says before a question which model gets the records. The default can change after it has said so.
  const announced = optString(body, "announcedDefault");
  if (!picked && announced && announced !== defaultModel) {
    throw refuse(409, "Nothing was sent. The default model of this workspace is now \"{model}\". Check where your records would go and ask again.", { model: defaultModel });
  }
  return answerFromRecords(ctx.db, {
    question: reqString(body, "question"),
    modelId: picked || defaultModel,
    onDevice: optBoolean(body, "onDevice"),
    filters: searchFilters(body),
    save: optBoolean(body, "save"),
  }, { signal });
}

/** With the model that the app named, so there is no default that could be another one by now. */
/** Refused when it is too much instead of being cut, because a part of it can miss the word that the user has excluded. */
function captionLines(body: Input) {
  const lines = optStrings(body, "lines") ?? [], before = optStrings(body, "before") ?? [], after = optString(body, "after"), apart = body.apart ?? [];
  // Refused and not passed over, because a line that is not known to stay here would go out.
  if (!Array.isArray(apart) || !apart.every((index) => Number.isSafeInteger(index) && index >= -before.length && index < lines.length)) throw new InputError("apart must be a list of places in lines and before.");
  if (before.length > CAPTION_LIMITS.lines || before.filter((_, index) => !apart.includes(index - before.length)).length > CONTEXT_LINES || [...before, after ?? ""].join("").length > CAPTION_LIMITS.characters) throw new InputError("before and after are too long.");
  return { lines, before, after, apart: apart as number[] };
}

function translateLines({ ctx, body, signal }: RouteCall) {
  return translateCaptions(ctx.db, { ...captionLines(body), to: reqString(body, "to"), modelId: reqString(body, "modelId"), onDevice: optBoolean(body, "onDevice") }, { signal });
}

/** Of exactly the name and the text that the user sees, by the model that the app named. */
async function summarize({ ctx, params, body, signal }: RouteCall) {
  const record = found(ctx.db.getRecord(params[0]!), "Record");
  const seen = asObject(body.seen, "seen");
  if (record.title !== seen.title || record.body !== seen.body) throw new StaleRecordError(record);
  const lines = transcriptOf(record.body);
  return { summary: await summarizeMeeting(ctx.db, { title: record.title, lines, modelId: reqString(body, "modelId"), onDevice: optBoolean(body, "onDevice"), day: dayOfMeeting(ctx.db, record) }, { signal }) };
}

/** Only those that the user has ticked, and only in words that are in the summary now. */
function meetingTasks({ ctx, params, body }: RouteCall) {
  assertNotIncognito(ctx.db);
  return found(makeMeetingTasks(ctx.db, params[0]!, optStrings(body, "todos") ?? [], todoDetails(body)), "Meeting");
}

/** What the user has written for a to-do in place of what the summary says. */
function todoDetails(body: Input): TodoDetails[] {
  if (body.details === undefined) return [];
  if (!Array.isArray(body.details) || body.details.length > 50) throw new InputError("details must be a list of at most 50.");
  return body.details.map((item) => {
    const input = asObject(item, "details"), title = optString(input, "title"), who = optString(input, "who"), due = optString(input, "due");
    if ((title?.length ?? 0) > 2000 || (who?.length ?? 0) > 80) throw new InputError("title or who is too long.");
    if (due && !isWholeDay(due)) throw told(InputError, "The due date must be a day, such as 2026-12-31.");
    return { key: reqString(input, "key"), ...(title !== undefined && { title }), ...(who !== undefined && { who }), ...(due !== undefined && { due }) };
  });
}

function undoTasks({ ctx, params, body }: RouteCall) {
  const ids = optStrings(body, "ids") ?? [], times = optStrings(body, "updatedAt") ?? [];
  if (ids.length !== times.length || ids.length > 50) throw new InputError("Each task needs the time at which it was made.");
  authorizeUserAction(ctx, "delete_record", params[0]!);
  return undoMeetingTasks(ctx.db, params[0]!, ids.map((id, index) => ({ id, updatedAt: times[index]! })), UI_ACTOR);
}

async function modelSignIn({ ctx, params, signal }: RouteCall) {
  const id = params[0]!;
  const result = found(await checkSignIn(id, { signal }), "Model with a sign-in");
  if (!signal.aborted) {
    noteSignIn(ctx.db, [{ id, signedIn: result.signedIn }]);
    modelInventory.delete(ctx);
  }
  return result;
}

/** Looks for CLIs and agents. This does not start a sign-in command. */
async function onboardingConnections({ ctx, signal }: RouteCall) {
  return onboardingLook(ctx, signal, false);
}

/** Asks each installed runnable CLI whether it is signed in. Only an explicit request may do this. */
async function onboardingSignIn({ ctx, signal }: RouteCall) {
  return onboardingLook(ctx, signal, true);
}

/**
 * The workspace generation that an installer request is for. The installer belongs to one context, and what it began belongs to
 * that workspace generation (workspaceKey includes the restored-copy generation). Another workspace, or a backup restored in this
 * one, is refused before the installer is read, stopped or gone on with, and what the old generation had begun is dropped.
 */
const currentInstallerWorkspace = (ctx: SolumContext): string => {
  if (ctx.recoveryOnly) throw new HttpError(409, RECOVERY_ONLY_MESSAGE);
  const current = workspaceKey(ctx.db);
  if (current !== ctx.workspaceKey) {
    ctx.aiInstaller.discard();
    throw refuse(409, "Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it.");
  }
  return current;
};
/** What is started is in the audit log, under the name that the button had. Only the app itself can ask, for the workspace that it shows. */
const withInstaller = (what: "install" | "signIn"): Handler => async ({ ctx, body, taskAuthorized }) => {
  const id = reqString(body, "id");
  if (!isInstallable(id)) throw new InputError("Solum has no installer for this.");
  const workspace = currentInstallerWorkspace(ctx);
  if (!taskAuthorized) throw refuse(403, "Solum cannot install this here. Use the page of its maker.");
  const installer = ctx.aiInstaller;
  if (installer.busyFor(workspace)) throw refuse(409, "Another AI is being installed. Wait until that is done, or stop it.");
  const after = what === "signIn" ? optString(body, "after") : undefined;
  if (after !== undefined && !installer.awaits(id, after, workspace)) throw refuse(409, "This installation is over. Press the button to sign in.");
  const grok = what === "signIn" && (id === "grok" || id === "cursor-agent");
  const offer = grok ? await grokLoginOffer(id) : undefined;
  if (grok && !offer) throw new InputError("Solum starts no sign-in for this.");
  if (grok) currentInstallerWorkspace(ctx);
  const { product }: Installer = offer?.installer ?? INSTALLERS[id];
  authorizeUserAction(ctx, "shell_exec", what === "install" ? `Install ${product}` : `Sign in to ${product}`);
  return { install: what === "install" ? installer.start(id, workspace) : installer.signIn(id, after, workspace, undefined, offer?.identity.key) };
};
/** The installation of this workspace generation only. Nothing begun for another one is read or stopped. */
const readInstaller = ({ ctx, taskAuthorized }: RouteCall) => {
  const workspace = currentInstallerWorkspace(ctx);
  if (!taskAuthorized) throw new HttpError(403, "Authenticated workspace request required.");
  return { install: ctx.aiInstaller.state(workspace) };
};
const stopInstaller = ({ ctx, taskAuthorized }: RouteCall) => {
  const workspace = currentInstallerWorkspace(ctx);
  if (!taskAuthorized) throw new HttpError(403, "Authenticated workspace request required.");
  return { install: ctx.aiInstaller.stop(workspace) };
};

async function onboardingLook(ctx: SolumContext, signal: AbortSignal, checkSignIn: boolean) {
  const connections = await detectOnboardingConnections({
    inboxOpen: ctx.inboxServer.status().open&&!ctx.inboxServer.status().agentsOff,
    inboxAgents: ctx.inbox.agents().map(({ kind, token, lastSeenAt, tokenMadeAt }) => ({ kind, token, lastSeenAt, tokenMadeAt })),
    checkSignIn,
    signal,
  });
  if (checkSignIn && !signal.aborted) {
    noteSignIn(ctx.db, connections.clis);
    modelInventory.delete(ctx);
  }
  return { connections };
}

/** Checks an external MCP server with the read-only handshake of `initialize` and `tools/list`. No tool is called. */
async function checkAgent({ body, signal }: RouteCall) {
  return { check: await checkMcpServer(reqString(body, "endpoint"), { signal }) };
}

/** Adding a program runs it with the user's own rights, so only the user can do it and it is audited. Secrets stay out of the log. */
async function addMcpServer({ ctx, body, signal }: RouteCall) {
  const name = reqString(body, "name"), url = optString(body, "url"), command = optString(body, "command");
  const given = asObject(body.secrets ?? {}, "secrets"), secrets: Record<string, string> = {};
  for (const [key, value] of Object.entries(given)) {
    if (typeof value !== "string") throw new InputError("secrets must be texts.");
    secrets[key] = value;
  }
  authorizeUserAction(ctx, "settings_change", `add the MCP server ${name}: ${url ?? command}`);
  return { server: await ctx.mcpServers.add({ name, url, command, secrets, keep: optBoolean(body, "keep") }, signal) };
}

function changeMcpServer({ ctx, params, body }: RouteCall) {
  const servers = ctx.mcpServers, id = params[0]!, enabled = optBoolean(body, "enabled"), title = optString(body, "name"), mode = optEnum(body, "mode", MCP_TOOL_MODES);
  const { name } = found(servers.get(id), "MCP server");
  if (enabled !== undefined) {
    authorizeUserAction(ctx, "settings_change", `switch the MCP server ${name} ${enabled ? "on" : "off"}`);
    return { server: found(servers.setEnabled(id, enabled), "MCP server") };
  }
  if (title !== undefined) {
    authorizeUserAction(ctx, "settings_change", `call the MCP server ${name} from now on: ${title}`);
    return { server: found(servers.rename(id, title), "MCP server") };
  }
  if (!mode) throw new InputError("Give enabled, name, or tool, digest and mode.");
  const tool = { name: reqString(body, "tool"), digest: reqString(body, "digest") };
  authorizeUserAction(ctx, "settings_change", `use ${tool.name} of the MCP server ${name}: ${mode}`);
  return { server: found(servers.allow(id, tool, mode), "MCP server") };
}

/** Asks the server and the service that it names, and answers with an address for the browser. The app shows where that leads and opens it. */
async function signInMcpServer({ ctx, params, body, signal }: RouteCall) {
  const id = params[0]!, { name } = found(ctx.mcpServers.get(id), "MCP server"), clientId = optString(body, "clientId"), clientSecret = optString(body, "clientSecret");
  authorizeUserAction(ctx, "settings_change", `sign in at the MCP server ${name}`);
  const signIn = found(await ctx.mcpServers.signIn(id, { clientId, clientSecret }, signal), "MCP server");
  return { signIn, server: found(ctx.mcpServers.get(id), "MCP server") };
}

async function signOutMcpServer({ ctx, params }: RouteCall) {
  const { name } = found(ctx.mcpServers.get(params[0]!), "MCP server");
  authorizeUserAction(ctx, "settings_change", `sign out of the MCP server ${name}`);
  return found(await ctx.mcpServers.signOut(params[0]!), "MCP server");
}

async function removeMcpServer({ ctx, params }: RouteCall) {
  const servers = ctx.mcpServers, { name } = found(servers.get(params[0]!), "MCP server");
  authorizeUserAction(ctx, "settings_change", `remove the MCP server ${name}`);
  return { removed: await servers.remove(params[0]!) };
}

/** The address of a calendar can be its own key, so the log has only its host. The name at the server is none, and says which account it is. */
function addCalendar({ ctx, body, signal }: RouteCall) {
  if (body.kind === "google") {
    // An account that is signed in under Connections. This reads which calendars and lists there are. Each of them is chosen by itself, and changing something there is a consent of its own at Google.
    const accountId = reqString(body, "accountId");
    authorizeUserAction(ctx, "settings_change", `read the calendars and task lists of the Google account ${googleConnectionOf(ctx.db, accountId).accountId}`);
    return ctx.calendars.addGoogle(accountId, signal);
  }
  if (body.kind === "mac") {
    // Only which calendars and lists there are. What macOS allows was asked by the app before, and each calendar is chosen by itself.
    authorizeUserAction(ctx, "settings_change", "read which calendars and reminder lists this Mac has");
    return ctx.calendars.addMac(signal);
  }
  const kind = reqEnum(body, "kind", ["ics", "caldav", "google", "mac"] as const) as "ics" | "caldav", address = reqString(body, "address"), username = optString(body, "username"), host = calendarHost(address);
  authorizeUserAction(ctx, "settings_change", `read the calendars at ${host}${username ? ` of ${username}` : ""}`);
  return ctx.calendars.add({ kind, address, username, name: optString(body, "name"), password: optString(body, "password") }, signal);
}

/** One change at a time, so the log says what it was. */
async function changeCalendar({ ctx, params, body, signal }: RouteCall) {
  const id = params[0]!, { name, calendars, taskLists } = found(ctx.calendars.get(id), "Calendar"), enabled = optBoolean(body, "enabled"), chosen = optBoolean(body, "chosen");
  if (enabled !== undefined) {
    authorizeUserAction(ctx, "settings_change", `switch the calendars of ${name} ${enabled ? "on" : "off"}`);
    return ctx.calendars.setEnabled(id, enabled);
  }
  if (body.taskList !== undefined || body.calendar !== undefined) {
    // A list of tasks and a calendar have the same choices. Each of them is a yes of its own.
    const tasks = body.taskList !== undefined, one = tasks ? found(taskLists.find(({ id: list }) => list === reqString(body, "taskList")), "Task list") : found(calendars.find(({ id: calendar }) => calendar === reqString(body, "calendar")), "Calendar");
    const where = `the ${tasks ? "task list" : "calendar"} ${one.name} of ${name}`, what = tasks ? "tasks" : "events", writes = optBoolean(body, "writes"), takesNew = optBoolean(body, "takesNew");
    const change = (value: { writes: boolean } | { takesNew: boolean } | { missing: "trash" | "keep" }) => (tasks ? ctx.calendars.changeTasks(id, one.id, value) : ctx.calendars.changeEvents(id, one.id, value));
    if (chosen !== undefined) {
      authorizeUserAction(ctx, "settings_change", `${chosen ? "read" : "stop reading"} ${where}`);
      return tasks ? ctx.calendars.changeTasks(id, one.id, { chosen }) : ctx.calendars.choose(id, one.id, chosen);
    }
    const tells = optBoolean(body, "tells");
    if (tells !== undefined) {
      if (tells && !one.chosen) throw new InputError("Solum tells only of what it reads.");
      authorizeUserAction(ctx, "settings_change", `${tells ? "tell" : "do not tell"} when the ${what} in ${where} are due`);
      return ctx.calendars.changeTells(id, one.id, tells);
    }
    if (writes !== undefined) {
      authorizeUserAction(ctx, "settings_change", `${writes ? "write changes to" : "stop writing to"} ${where}`);
      return change({ writes });
    }
    if (takesNew !== undefined) {
      authorizeUserAction(ctx, "settings_change", `${takesNew ? "put" : "put no"} new ${what} into ${where}`);
      return change({ takesNew });
    }
    if (body.missing !== undefined) {
      const missing = reqEnum(body, "missing", ["trash", "keep"] as const);
      authorizeUserAction(ctx, "settings_change", `${missing === "keep" ? "keep" : "put into the trash"} the ${one.missing} ${what} that are missing in ${where}`);
      return change({ missing });
    }
    if (tasks && body.place !== undefined) {
      const place = reqString(body, "place"), on = optBoolean(body, "on") ?? true;
      authorizeUserAction(ctx, "settings_change", `${on ? "put" : "put no"} new tasks of the ${place.replace(":", " ")} into ${where}`);
      return ctx.calendars.changeTasks(id, one.id, { place, on });
    }
    // One at a time. Its title is not the log's business, so it is named by its id here.
    const kind = tasks ? "task" : "event", record = found(one.asks.find(({ id: asked }) => asked === reqString(body, kind)), tasks ? "Task" : "Event").id, there = reqEnum(body, "there", ["delete", "keep"] as const);
    authorizeUserAction(ctx, there === "delete" ? "delete_record" : "settings_change", `${there} the ${kind} ${record} in ${where}`);
    return tasks ? ctx.calendars.changeTasks(id, one.id, { task: record, there }) : ctx.calendars.changeEvents(id, one.id, { event: record, there });
  }
  const address = optString(body, "address"), password = optString(body, "password");
  if (address === undefined && password === undefined) throw new InputError("Give enabled, a calendar or a taskList and what changes about it, address, or password.");
  authorizeUserAction(ctx, "settings_change", `use another ${address === undefined ? "password" : "address"} for the calendars of ${name}`);
  return ctx.calendars.renew(id, { address, password }, signal);
}

/** Whether to keep what came in is a question for the user, so there is no answer that counts without being given. */
async function removeCalendar({ ctx, params, query }: RouteCall) {
  const { name } = found(ctx.calendars.get(params[0]!), "Calendar"), keep = reqEnum(query, "records", ["keep", "trash"] as const) === "keep";
  authorizeUserAction(ctx, "settings_change", `remove the calendars of ${name} and ${keep ? "keep what came from them" : "put what came from them into the trash"}`);
  return { removed: await ctx.calendars.remove(params[0]!, keep) };
}

/** Answers at once. How it goes is in the account. */
function syncCalendar({ ctx, params }: RouteCall) {
  found(ctx.calendars.get(params[0]!), "Calendar");
  void ctx.calendars.sync(params[0]!);
  return found(ctx.calendars.get(params[0]!), "Calendar");
}

/** Writes into the settings of other programs, so only the user can do it and it is audited. */
async function carryOutExtension({ ctx, body }: RouteCall) {
  authorizeUserAction(ctx, "settings_change", await wordsFor(ctx, requestOf(body)));
  return applyExtension(ctx, body);
}

async function releaseExtension({ ctx, params }: RouteCall) {
  const target = EXTENSION_TARGETS.find((id) => id === params[1]);
  if (!target || !(await ctx.extensions.release(params[0]!, target))) throw new HttpError(404, "Place not found.");
  return { state: await ctx.extensions.state() };
}

/** Everything that Solum has put into the settings of other programs, as the user has seen it in one list. */
async function takeOutAdded({ ctx, body }: RouteCall) {
  requireWorkspace(ctx, body);
  return { taken: await ctx.added.takeOut(reqString(body, "digest"), (going) => authorizeUserAction(ctx, "settings_change", `take out what Solum has added to other programs: ${going.map(({ kind, name, file }) => `${kind} ${name} (${file})`).join(", ")}`)) };
}

/** Writes into folders of other programs, so only the user can do it and it is audited. */
async function carryOutSkill({ ctx, body }: RouteCall) {
  authorizeUserAction(ctx, "settings_change", await wordsForSkill(ctx, skillRequestOf(body)));
  return applySkill(ctx, body);
}

async function releaseSkill({ ctx, params }: RouteCall) {
  const folder = SKILL_FOLDERS.find((id) => id === params[1]);
  if (!folder || !ctx.skills.release(params[0]!, folder)) throw new HttpError(404, "Place not found.");
  return { state: await ctx.skills.state() };
}

function inboxStatus({ inbox, inboxServer, funnel }: SolumContext) {
  return { door: inboxServer.status(), tailscale: funnel.status(), agents: inbox.agents().map((agent) => ({ ...agent, ...inbox.tasks(agent.id) })) };
}

/** Only the user can let an agent in, give it a task or open the inbox. Agents have no tool for any of it. The token is in no log. */
function addInboxAgent({ ctx, body }: RouteCall) {
  const kind = reqEnum(body, "kind", INBOX_KINDS), name = reqString(body, "name");
  authorizeUserAction(ctx, "settings_change", `let the agent ${name} (${kind}) take tasks from the inbox`);
  const { agent, token } = ctx.inbox.add(kind, name, { days: optCount(body, "days"), icon: optString(body, "icon") });
  return { id: agent.id, token, ...inboxStatus(ctx) };
}

/** `what` says for the log what happens to the agent. Revoking its token or removing it also ends every connection grant it held (#521). */
const withInboxAgent = (what: string, change: (inbox: AgentInbox, id: string, name: string, ctx: SolumContext, body: Input) => object | void): Handler => ({ ctx, params, body }) => {
  const { id, name } = found(ctx.inbox.agent(params[0]!), "Agent");
  authorizeUserAction(ctx, "settings_change", `${what} ${name}`);
  return { ...change(ctx.inbox, id, name, ctx, body), ...inboxStatus(ctx) };
};

function postInboxTask({ ctx, params, body }: RouteCall) {
  assertNotIncognito(ctx.db);
  const { id, name } = found(ctx.inbox.agent(params[0]!), "Agent"), text = reqString(body, "text"), key = reqString(body, "key");
  authorizeUserAction(ctx, "agent_service_call", `a task for ${name}`);
  found(ctx.inbox.post(id, { text, key }), "Agent");
  return inboxStatus(ctx);
}

function cancelInboxTask({ ctx, params }: RouteCall) {
  found(ctx.inbox.task(params[0]!), "Task");
  return { cancelled: !!ctx.inbox.cancel(params[0]!), ...inboxStatus(ctx) };
}

/** Lets a task that an agent went silent on be picked up once more. It leaves this computer again then, as with a new task. */
function giveInboxTaskAgain({ ctx, params }: RouteCall) {
  assertNotIncognito(ctx.db);
  const task = found(ctx.inbox.task(params[0]!), "Task"), agent = ctx.inbox.agents().find(({ id }) => ctx.inbox.has(id, task.id));
  authorizeUserAction(ctx, "agent_service_call", `a task for ${found(agent, "Agent").name}`);
  return { again: !!ctx.inbox.again(task.id), ...inboxStatus(ctx) };
}

/**
 * Opening the inbox, moving it or trying its public address is only for the app of this exact workspace, after Setup. Closing it,
 * switching its address off and revoking a token always work.
 */
function requireInboxActivation({ ctx, asked, workspaceSeen, managed, managedAuthenticated }: RouteCall) {
  if (!asked) throw new HttpError(403, "This starts programs on this computer, so the request needs the header X-Solum-Request: 1.");
  if (workspaceSeen === undefined || workspaceSeen !== ctx.workspaceKey || ctx.workspaceKey !== workspaceKey(ctx.db)) throw refuse(409, "Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it.");
  if (managed && !managedAuthenticated) throw new HttpError(403, "Authenticated workspace request required.");
  if (!ctx.inboxServer.ready()) throw new HttpError(409, "Finish Setup first. Then you can open the inbox.");
}

/** A public address of Solum closes or moves along, and that starts Tailscale. */
async function changeInboxDoor(call: RouteCall) {
  const { ctx, body } = call;
  const enabled = optBoolean(body, "enabled"), port = optCount(body, "port"), given = optString(body, "url"), door = ctx.inbox.door();
  const url = given === undefined ? undefined : publicAddress(given);
  // Opening it, or changing what is open, needs the app of this exact workspace and Setup done. Closing it always works.
  const opening = enabled === true || (enabled !== false && door.enabled && (port !== undefined || url !== undefined));
  if (opening) requireInboxActivation(call);
  if (url !== undefined) authorizeUserAction(ctx, "settings_change", `use ${url || "no address"} for the inbox for agents`);
  if (enabled !== undefined) authorizeUserAction(ctx, "settings_change", `${enabled ? "open" : "close"} the inbox for agents`);
  if (port !== undefined) authorizeUserAction(ctx, "settings_change", `use port ${port} for the inbox for agents`);
  const change = { ...(enabled !== undefined && { enabled }), ...(port !== undefined && { port }) };
  if (Object.keys(change).length) {
    await ctx.inboxServer.change({ ...change, ...(url !== undefined && { url }) });
    // The user takes another way: the address that Solum opened is switched off.
    if (url !== undefined && url !== ctx.inbox.door().funnel?.address) await ctx.funnel.close();
  } else if (url !== undefined) {
    await ctx.inboxServer.change({ url, port: door.port });
    // The user takes another way.
    if (url !== ctx.inbox.door().funnel?.address) await ctx.funnel.close();
  }
  return inboxStatus(ctx);
}

/** The body has the address that the user was shown and said yes to. */
async function openFunnel(call: RouteCall) {
  const { ctx, body } = call;
  const address = publicAddress(reqString(body, "address"));
  requireInboxActivation(call);
  authorizeUserAction(ctx, "settings_change", `open the public address ${address} to the inbox for agents with Tailscale Funnel`);
  if (!ctx.inboxServer.status().open) throw told(Error, "The inbox is not open, so it gets no public address.");
  await ctx.funnel.open(address);
  // The user said yes to this exact address. It counts while the inbox is open at it, and nothing else does.
  const door = ctx.inbox.door();
  if (door.url === address && door.funnel?.address === address) ctx.inboxServer.rebind();
  return inboxStatus(ctx);
}

async function closeFunnel({ ctx }: RouteCall) {
  authorizeUserAction(ctx, "settings_change", `switch off the public address ${ctx.inbox.door().funnel?.address ?? ""} of the inbox for agents`);
  await ctx.funnel.close();
  // The inbox stays open at the address that is shown now (none), the same yes in memory.
  ctx.inboxServer.rebind();
  return inboxStatus(ctx);
}

/** Tries the public address as an agent would. Only when the user asks for it. */
async function checkInbox(call: RouteCall) {
  requireInboxActivation(call);
  await call.ctx.inboxServer.check();
  return inboxStatus(call.ctx);
}

function deviceStatus({ devices, deviceServer }: SolumContext) {
  const until = devices.codeUntil();
  return { door: deviceServer.status(), ...(until && { codeUntil: until }), waiting: devices.waiting(), wishes: devices.wishes(), devices: devices.list() };
}

async function changeDeviceDoor({ ctx, body }: RouteCall) {
  const enabled = optBoolean(body, "enabled"), port = optCount(body, "port"), given = optString(body, "address"), questions = optCount(body, "questions"), awake = optBoolean(body, "awake");
  if (questions !== undefined && (questions < 1 || questions > DEVICE_LIMITS.mostQuestions)) throw new InputError(`questions must be from 1 to ${DEVICE_LIMITS.mostQuestions}.`);
  const change = { ...(enabled !== undefined && { enabled }), ...(questions !== undefined && { questions }), ...(awake !== undefined && { awake }), ...(port !== undefined && { port }), ...(given !== undefined && { address: deviceAddress(given) }) };
  authorizeUserAction(ctx, "settings_change", `the door for the user's own devices: ${JSON.stringify(change)}`);
  await ctx.deviceServer.change(change);
  return deviceStatus(ctx);
}

/** The code is in this one answer, and in no log. */
function newDeviceCode({ ctx }: RouteCall) {
  authorizeUserAction(ctx, "settings_change", "make a code for pairing a device");
  const { text } = ctx.deviceServer.newCode();
  return { code: text, ...deviceStatus(ctx) };
}

/** The way in from the network at home: a yes to the network that was shown, by its id. */
async function letHomeIn({ ctx, body }: RouteCall) {
  const network = reqString(body, "network");
  authorizeUserAction(ctx, "settings_change", "let the user's own devices in from the network at home");
  await ctx.deviceServer.home.letIn(network);
  return deviceStatus(ctx);
}

/** Without a choice, all that was shown. */
function chosenRights(body: Input): DeviceRight[] | undefined {
  const may = optStrings(body, "may"), other = may?.find((right) => !(DEVICE_RIGHTS as readonly string[]).includes(right));
  if (other !== undefined) throw new InputError(`may can have: ${DEVICE_RIGHTS.join(", ")}.`);
  return may as DeviceRight[] | undefined;
}

/** A yes to the one that was shown, with the name, the number and the rights that it had, or some of these. None of them can change while it waits. */
function allowDevice({ ctx, params, body }: RouteCall) {
  const waits = ctx.devices.waiting().find(({ id }) => id === params[0]), may = chosenRights(body);
  if (!waits) throw refuse(409, "This device does not wait any more. Make a new code and try again.");
  authorizeUserAction(ctx, "settings_change", `let the device ${waits.name} in for: ${(may ?? waits.may).join(", ")}`);
  ctx.devices.allow(waits.id, may);
  return deviceStatus(ctx);
}

/** The same for a device that is let in and wants to do more. The id is the one of exactly this question. */
function allowDeviceWish({ ctx, params, body }: RouteCall) {
  const wish = ctx.devices.wishes().find(({ id }) => id === params[0]), may = chosenRights(body);
  if (!wish) throw refuse(409, "This does not wait any more, so nothing was done.");
  authorizeUserAction(ctx, "settings_change", `let the device ${wish.name} also do: ${(may ?? wish.more).join(", ")}`);
  ctx.devices.allowMore(wish.id, may);
  return deviceStatus(ctx);
}

/** One right of a device that is let in, on or off, or which records it may see. What is off counts at once, also for a request that is on its way. */
function changeDevice({ ctx, params, body }: RouteCall) {
  const { id, name } = found(ctx.devices.get(params[0]!), "Device");
  if (body.reads !== undefined) {
    const given = asObject(body.reads, "reads"), reads = readsOf({ kinds: optStrings(given, "kinds") ?? [], tags: given.tags === null ? null : optStrings(given, "tags") ?? [] });
    authorizeUserAction(ctx, "settings_change", `let the device ${name} see these records: ${JSON.stringify(reads)}`);
    ctx.devices.setReads(id, reads);
    return deviceStatus(ctx);
  }
  const right = reqEnum(body, "right", DEVICE_RIGHTS), allowed = optBoolean(body, "allowed");
  if (allowed === undefined) throw new InputError("allowed is required.");
  authorizeUserAction(ctx, "settings_change", `${allowed ? "allow" : "take from"} the device ${name}: ${right}`);
  ctx.devices.setRight(id, right, allowed);
  return deviceStatus(ctx);
}

function endDevice({ ctx, params }: RouteCall) {
  const { id, name } = found(ctx.devices.get(params[0]!), "Device");
  authorizeUserAction(ctx, "settings_change", `end the device ${name}`);
  ctx.deviceServer.end(id);
  return deviceStatus(ctx);
}

async function listAppPlugins({ ctx }: RouteCall) {
  return { plugins: await ctx.appPlugins.list(), included: await ctx.appPlugins.offers(), safeMode: isSafeMode(ctx.workspaceDir) };
}

/** What lets a plugin do more is only for the app that shows this very workspace. Taking something back always works. */
function requirePluginWorkspace({ ctx, workspaceSeen, managed, managedAuthenticated }: RouteCall) {
  if (workspaceSeen === undefined || workspaceSeen !== ctx.workspaceKey || ctx.workspaceKey !== workspaceKey(ctx.db)) throw refuse(409, "Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it.");
  if (managed && !managedAuthenticated) throw new HttpError(403, "Authenticated workspace request required.");
}

/** The yes of the user to a program and its permissions, for exactly the files that they have seen. */
async function addAppPlugin(call: RouteCall) {
  const { ctx, body } = call, dir = reqString(body, "dir"), digest = reqString(body, "digest"), look = reqString(body, "look");
  requirePluginWorkspace(call);
  authorizeUserAction(ctx, "settings_change", `add the app plugin in ${dir}`);
  return { plugin: await ctx.appPlugins.add({ dir, digest, look }) };
}

async function changeAppPlugin(call: RouteCall) {
  const { ctx, params, body } = call;
  const id = params[0]!, enabled = optBoolean(body, "enabled"), permission = optEnum(body, "permission", PLUGIN_PERMISSIONS), allowed = optBoolean(body, "allowed");
  found(ctx.appPlugins.get(id), "Plugin");
  if (enabled || allowed) requirePluginWorkspace(call);
  if (enabled !== undefined) {
    authorizeUserAction(ctx, "settings_change", `switch the app plugin ${id} ${enabled ? "on" : "off"}`);
    return { plugin: found(await ctx.appPlugins.setEnabled(id, enabled), "Plugin") };
  }
  if (!permission || allowed === undefined) throw new InputError("Give enabled, or permission and allowed.");
  authorizeUserAction(ctx, "settings_change", `${allowed ? "allow" : "stop allowing"} ${permission} for the app plugin ${id}`);
  return { plugin: found(ctx.appPlugins.setPermission(id, permission, allowed), "Plugin") };
}

function removeAppPlugin({ ctx, params }: RouteCall) {
  const { id } = found(ctx.appPlugins.get(params[0]!), "Plugin");
  authorizeUserAction(ctx, "settings_change", `remove the app plugin ${id}`);
  return { removed: ctx.appPlugins.remove(id) };
}

/** What a file would add. Only the content goes to the plugin, and nothing is written. */
async function previewPluginImport(call: RouteCall) {
  const { ctx, params, body } = call;
  requirePluginWorkspace(call);
  return { preview: found(await ctx.appPlugins.previewImport(params[0]!, params[1]!, { name: reqString(body, "name"), bytes: decodeBase64(body.contentBase64) }), "Importer") };
}

function writePluginImport(call: RouteCall) {
  const { ctx, params, body } = call, { id } = found(ctx.appPlugins.get(params[0]!), "Plugin"), receipt = reqString(body, "receipt");
  requirePluginWorkspace(call);
  authorizeUserAction(ctx, "create_record", `the records of a file, read by the app plugin ${id}`);
  return { plugin: ctx.appPlugins.writeImport(id, receipt) };
}

function undoPluginImport(call: RouteCall) {
  const { ctx, params } = call, { id } = found(ctx.appPlugins.get(params[0]!), "Plugin");
  requirePluginWorkspace(call);
  authorizeUserAction(ctx, "delete_record", `what the last import with the app plugin ${id} has made`);
  return { ...found(ctx.appPlugins.undoImport(id), "Import"), plugin: found(ctx.appPlugins.get(id), "Plugin") };
}

/** The user lets Home ask one connector, or takes that back. */
function letHomeLookInPlugin(call: RouteCall) {
  if (call.body.on) requirePluginWorkspace(call);
  if (!changePluginHomeLook(call)) throw new HttpError(404, "Connector not found.");
  return { plugin: found(call.ctx.appPlugins.get(call.params[0]!), "Plugin") };
}

/** The file goes to the app, and only the user saves it. */
async function exportWithPlugin(call: RouteCall) {
  const { ctx, params, body } = call, ids = optStrings(body, "ids");
  requirePluginWorkspace(call);
  if (!ids?.length) throw new InputError("ids must be a list of record ids.");
  const { bytes, ...file } = found(await ctx.appPlugins.exportRecords(params[0]!, params[1]!, ids), "Exporter");
  return { file: { ...file, contentBase64: bytes.toString("base64") } };
}

async function searchPluginConnector(call: RouteCall) {
  const { ctx, params, body } = call;
  requirePluginWorkspace(call);
  return { hits: found(await ctx.appPlugins.searchConnector(params[0]!, params[1]!, { query: (optString(body, "query") ?? "").trim() }), "Connector") };
}

async function readPluginConnector(call: RouteCall) {
  const { ctx, params, body } = call;
  requirePluginWorkspace(call);
  return { read: found(await ctx.appPlugins.readConnector(params[0]!, params[1]!, reqString(body, "item")), "Connector") };
}

const checkSetup = (ctx: SolumContext, signal: AbortSignal) => diagnose({
  workspaceDir: ctx.workspaceDir, port: ctx.port, signal, filesystem: () => ctx.workspaceFilesystem,
  running: { activeKind: () => ctx.memoryHub.activeKind, backendReady: (kind) => ctx.memoryHub.kinds.includes(kind) && !ctx.memoryHub.unavailableDir(kind), paused: () => isPausedForSpace(ctx.db) },
  readRoom: ctx.disk.read,
});

function reportParts(body: Input): ReportPart[] {
  const parts = optStrings(body, "parts") ?? [];
  if (parts.some((part) => !(REPORT_PARTS as readonly string[]).includes(part))) throw new InputError(`parts must be some of: ${REPORT_PARTS.join(", ")}.`);
  return parts as ReportPart[];
}

/** Unmanaged loopback is not authenticated desktop authority. No MCP/bridge/Home caller gets these routes. */
const managedTask = (handler: (task:TaskLifecycle,call:RouteCall)=>unknown):Handler => call => {
  if(!call.taskAuthorized||!call.ctx.taskLifecycle) throw new HttpError(403,"Authenticated workspace Task request required.");
  return handler(call.ctx.taskLifecycle,call);
};

const ROUTES: Route[] = [
  route("GET", "/api/calendars", ({ ctx }) => ({ accounts: ctx.calendars.list(), places: ctx.calendars.taskPlaces(), mac: ctx.calendars.macSupported })),
  route("POST", "/api/calendars", startsPrograms(async (call) => ({ account: await addCalendar(call) }))),
  route("PATCH", "/api/calendars/:id", startsPrograms(async (call) => ({ account: found(await changeCalendar(call), "Calendar") }))),
  route("DELETE", "/api/calendars/:id", startsPrograms(removeCalendar)),
  route("POST", "/api/calendars/:id/look", startsPrograms(async ({ ctx, params, signal }) => ({ account: found(await ctx.calendars.look(params[0]!, signal), "Calendar") }))),
  route("GET", "/api/records/:id/calendar", calendarEvent),
  route("POST", "/api/records/:id/calendar", startsPrograms(changeCalendarEvent)),
  route("POST", "/api/records/:id/calendar/guests", startsPrograms(({ ctx, params, signal }) => ctx.calendars.eventGuests(params[0]!, signal))),
  route("POST", "/api/calendar-changes/:id/guests", startsPrograms(({ ctx, params, signal }) => ctx.calendars.changeGuests(params[0]!, signal))),
  route("POST", "/api/calendar-changes/:id/undo", startsPrograms(undoCalendarChange)),
  route("POST", "/api/calendars/:id/sync", startsPrograms((call) => ({ account: syncCalendar(call) }))),
  // Whether Home may look in one of the three below, each with its own yes (#489, #490, #491).
  route("GET", "/api/apple-home", appleHomeLooks),
  route("PUT", "/api/apple-home", startsPrograms(changeAppleHomeLook)),
  route("GET", "/api/apple-notes", appleNotesStatus),
  route("DELETE", "/api/apple-notes", startsPrograms(disconnectAppleNotes)),
  route("POST", "/api/apple-notes/folders", startsPrograms(appleNotesFolders)),
  route("PUT", "/api/apple-notes/folders", startsPrograms(chooseAppleNotesFolders)),
  route("POST", "/api/apple-notes/search", startsPrograms(searchAppleNotes)),
  route("POST", "/api/apple-notes/preview", startsPrograms(previewAppleNotes)),
  route("POST", "/api/apple-notes/copy", startsPrograms(copyAppleNotes)),
  route("POST", "/api/apple-notes/stop", startsPrograms(stopAppleNotes)),
  route("GET", "/api/apple-location", appleLocationStatus),
  route("PUT", "/api/apple-location", startsPrograms(setAppleLocation)),
  route("GET", "/api/apple-contacts", appleContactsStatus),
  route("DELETE", "/api/apple-contacts", startsPrograms(disconnectAppleContacts)),
  route("POST", "/api/apple-contacts/connect", startsPrograms(connectAppleContacts)),
  route("POST", "/api/apple-contacts/search", startsPrograms(searchAppleContacts)),
  route("POST", "/api/apple-contacts/stop", startsPrograms(stopAppleContacts)),
  route("GET", "/api/apple-mail", appleMailStatus),
  route("DELETE", "/api/apple-mail", startsPrograms(disconnectAppleMail)),
  route("POST", "/api/apple-mail/mailboxes", startsPrograms(appleMailboxes)),
  route("PUT", "/api/apple-mail/mailboxes", startsPrograms(chooseAppleMailboxes)),
  route("POST", "/api/apple-mail/search", startsPrograms(searchAppleMail)),
  route("POST", "/api/apple-mail/open", startsPrograms(openAppleMail)),
  route("POST", "/api/apple-mail/draft", startsPrograms(draftInAppleMail)),
  route("POST", "/api/apple-mail/reply", startsPrograms(replyInAppleMail)),
  route("POST", "/api/apple-mail/stop", startsPrograms(stopAppleMail)),
  route("GET", "/api/mcp/servers", ({ ctx }) => { const servers = ctx.mcpServers; return { servers: servers.list(), grants: servers.grants() }; }),
  route("POST", "/api/mcp/servers", startsPrograms(addMcpServer)),
  route("POST", "/api/mcp/servers/:id/refresh", startsPrograms(async ({ ctx, params, signal }) => ({ server: found(await ctx.mcpServers.refresh(params[0]!, signal), "MCP server") }))),
  route("PATCH", "/api/mcp/servers/:id", changeMcpServer),
  route("DELETE", "/api/mcp/servers/:id", startsPrograms(removeMcpServer)),
  route("POST", "/api/mcp/servers/:id/sign-in", startsPrograms(signInMcpServer)),
  route("DELETE", "/api/mcp/servers/:id/sign-in", ({ ctx, params }) => ({ server: found(ctx.mcpServers.cancelSignIn(params[0]!), "MCP server") })),
  route("DELETE", "/api/mcp/servers/:id/account", startsPrograms(signOutMcpServer)),
  route("GET", "/api/extensions", async ({ ctx }) => ({ state: await ctx.extensions.state() })),
  route("PATCH", "/api/extensions", ({ ctx, body }) => chooseClis(ctx, body)),
  // These ask servers on the internet, so another website must not start them either.
  route("GET", "/api/extensions/search", startsPrograms(({ ctx, query, signal }) => searchServers(ctx, query, signal))),
  route("POST", "/api/extensions/resolve", startsPrograms(({ ctx, body, signal }) => resolveServer(ctx, body, signal))),
  route("POST", "/api/extensions/preview", startsPrograms(async ({ ctx, body }) => ({ preview: await ctx.extensions.preview(requestOf(body)) }))),
  route("POST", "/api/extensions/apply", startsPrograms(carryOutExtension)),
  route("POST", "/api/extensions/take", startsPrograms(({ ctx, body }) => takeServer(ctx, body))),
  route("DELETE", "/api/extensions/:id/places/:target", releaseExtension),
  route("GET", "/api/skills", async ({ ctx }) => ({ state: await ctx.skills.state() })),
  route("POST", "/api/skills/find", startsPrograms(async ({ ctx, body, signal }) => ({ found: await ctx.skills.find(reqString(body, "text"), signal) }))),
  route("POST", "/api/skills/look", startsPrograms(({ ctx, body, signal }) => lookAtSkill(ctx, body, signal))),
  route("POST", "/api/skills/preview", startsPrograms(async ({ ctx, body }) => ({ preview: await ctx.skills.preview(skillRequestOf(body)) }))),
  route("POST", "/api/skills/apply", startsPrograms(carryOutSkill)),
  route("POST", "/api/skills/take", startsPrograms(({ ctx, body }) => takeSkill(ctx, body))),
  route("POST", "/api/skills/:id/check", startsPrograms(async ({ ctx, params, signal }) => ({ skill: await ctx.skills.check(params[0]!, signal) ?? null }))),
  route("DELETE", "/api/skills/:id/places/:folder", releaseSkill),
  // A native tray poll receives only state indicators, not recordings, tasks or settings.
  route("GET", "/api/tray-status", ({ ctx }) => ({
    incognito: isIncognito(ctx.db), ...waitingOnIcon(ctx),
    workspace: ctx.workspaceKey,
    recording: new Recordings(ctx.db).state()?.alive === true,
    agents: ctx.taskLifecycle?.hasRunningWorkers()===true||ctx.inbox.agents().some(agent => ctx.inbox.tasks(agent.id).tasks.some(task => task.state === "claimed")),
    ...trayCapture(captureStatus(ctx)),
  })),
  route("GET", "/api/devices", ({ ctx }) => deviceStatus(ctx)),
  route("PATCH", "/api/devices", changeDeviceDoor),
  route("POST", "/api/devices/code", newDeviceCode),
  // Before the routes of one device. To look at the networks starts two small programs of the system on macOS and Windows.
  route("GET", "/api/devices/home", startsPrograms(async ({ ctx }) => ({ networks: await ctx.deviceServer.home.networks() }))),
  route("POST", "/api/devices/home", letHomeIn),
  route("DELETE", "/api/devices/home", async ({ ctx }) => { await ctx.deviceServer.homeOff(); return deviceStatus(ctx); }),
  route("POST", "/api/devices/waiting/:id", allowDevice),
  route("DELETE", "/api/devices/waiting/:id", ({ ctx, params }) => { ctx.devices.refuse(params[0]!); return deviceStatus(ctx); }),
  route("POST", "/api/devices/wishes/:id", allowDeviceWish),
  route("DELETE", "/api/devices/wishes/:id", ({ ctx, params }) => { ctx.devices.refuseMore(params[0]!); return deviceStatus(ctx); }),
  route("PATCH", "/api/devices/:id", changeDevice),
  route("DELETE", "/api/devices/:id", endDevice),
  route("GET", "/api/inbox", ({ ctx }) => inboxStatus(ctx)),
  route("PATCH", "/api/inbox", startsPrograms(changeInboxDoor)),
  route("GET", "/api/inbox/funnel", startsPrograms(async ({ ctx }) => { if (await ctx.inboxServer.free()) await ctx.funnel.look(); return inboxStatus(ctx); })),
  route("POST", "/api/inbox/funnel", startsPrograms(openFunnel)),
  route("DELETE", "/api/inbox/funnel", startsPrograms(closeFunnel)),
  // This one asks servers on the internet, so another website must not start it either.
  route("POST", "/api/inbox/check", startsPrograms(checkInbox)),
  route("GET", "/api/inbox/tunnels", startsPrograms(async ({ signal }) => ({ tunnels: await checkTunnels({ signal }) }))),
  route("GET", "/api/local-agents", ({ ctx }) => ctx.agentEntries.state()),
  route("POST", "/api/local-agents", decidesAccess(addLocalAgent)),
  route("DELETE", "/api/local-agents/:id", removeLocalAgent),
  route("POST", "/api/local-agents/entries/preview", startsPrograms(previewAgentEntry)),
  route("POST", "/api/local-agents/entries/apply", startsPrograms(applyAgentEntry)),
  route("POST", "/api/inbox/agents", addInboxAgent),
  route("PATCH", "/api/inbox/agents/:id", withInboxAgent("change the icon of or the user's own note on", (inbox, id, _name, _ctx, body) => {
    const note = optString(body, "note"), icon = optString(body, "icon");
    // An empty one takes it away, so a missing one must not.
    if (note === undefined && icon === undefined) throw new InputError("note or icon is required.");
    if (icon !== undefined) inbox.setIcon(id, icon);
    if (note !== undefined) inbox.setNote(id, note);
  })),
  route("POST", "/api/inbox/agents/:id/token", withInboxAgent("make a new inbox token for", (inbox, id, _name, _ctx, body) => ({ id, token: found(inbox.renew(id, optCount(body, "days")), "Agent").token }))),
  route("POST", "/api/inbox/agents/:id/revoke", withInboxAgent("revoke the inbox token of", (inbox, id, name, ctx) => {
    const revokedConnections = revokeConnectionsOfInboxAgent(ctx, id, name, "token_revoked");
    inbox.revoke(id);
    return { revokedConnections };
  })),
  route("DELETE", "/api/inbox/agents/:id", withInboxAgent("remove from the inbox the agent", (inbox, id, name, ctx) => {
    const revokedConnections = revokeConnectionsOfInboxAgent(ctx, id, name, "removed");
    return { removed: inbox.remove(id), revokedConnections };
  })),
  route("POST", "/api/inbox/files/:id/save", ({ ctx, params }) => {
    assertNotIncognito(ctx.db);
    return { ...found(ctx.inbox.saveFile(params[0]!), "File"), ...inboxStatus(ctx) };
  }),
  route("GET", "/api/inbox/tasks/:id", ({ctx,params}) => ({task:found(ctx.inbox.task(params[0]!), "Task")})),
  route("GET", "/api/inbox/agents/:id/tasks", ({ ctx, params, query }) => ctx.inbox.tasks(found(ctx.inbox.agent(params[0]!), "Agent").id, { before: query.before === undefined ? undefined : rowId(optString(query, "before"), "before") })),
  route("POST", "/api/inbox/agents/:id/tasks", postInboxTask),
  route("POST", "/api/inbox/tasks/:id/cancel", cancelInboxTask),
  route("POST", "/api/inbox/tasks/:id/again", giveInboxTaskAgain),
  route("DELETE", "/api/inbox/tasks/:id", ({ ctx, params }) => ({ removed: ctx.inbox.forget(params[0]!), ...inboxStatus(ctx) })),
  route("GET", "/api/app-plugins", listAppPlugins),
  route("POST", "/api/app-plugins/preview", async ({ ctx, body }) => ({ preview: await ctx.appPlugins.preview(reqString(body, "dir")) })),
  route("POST", "/api/app-plugins", startsPrograms(addAppPlugin)),
  route("PATCH", "/api/app-plugins/:id", startsPrograms(changeAppPlugin)),
  route("DELETE", "/api/app-plugins/:id", removeAppPlugin),
  route("POST", "/api/app-plugins/:id/commands/:command", startsPrograms(async ({ ctx, params }) => found(await ctx.appPlugins.runCommand(params[0]!, params[1]!), "Command"))),
  route("POST", "/api/app-plugins/:id/importers/:importer", startsPrograms(previewPluginImport)),
  route("POST", "/api/app-plugins/:id/import", startsPrograms(writePluginImport)),
  route("POST", "/api/app-plugins/:id/import/undo", startsPrograms(undoPluginImport)),
  route("POST", "/api/app-plugins/:id/exporters/:exporter", startsPrograms(exportWithPlugin)),
  route("POST", "/api/app-plugins/:id/connectors/:connector/search", startsPrograms(searchPluginConnector)),
  route("POST", "/api/app-plugins/:id/connectors/:connector/read", startsPrograms(readPluginConnector)),
  route("PUT", "/api/app-plugins/:id/connectors/:connector/home", startsPrograms(letHomeLookInPlugin)),
  route("POST", "/api/app-plugins/:id/panels/:panel", startsPrograms(async ({ ctx, params, body }) => ({
    view: found(await ctx.appPlugins.openPanel(params[0]!, params[1]!, body.action === undefined ? undefined : { id: body.action, values: body.values }), "Panel"),
  }))),
  route("GET", "/health", ({ ctx }) => ({ ok: true, workspaceDir: ctx.workspaceDir, version: VERSION })),
  route("GET", "/api/bootstrap", bootstrap),
  route("GET", "/api/activity", ({ ctx }) => liveActivity(ctx)),
  route("GET", "/api/activity/finished", ({ ctx, query }) => finishedActivity(ctx, query)),
  route("GET", "/api/records", ({ ctx, query }) => ({
    records: ctx.db.listRecords({
      ...(query.ids !== undefined && { ids: idList(query) }),
      type: optEnum(query, "type", RECORD_TYPES),
      status: optEnum(query, "status", RECORD_STATUSES),
      tag: optString(query, "tag"),
      search: optString(query, "q"),
      bookmarked: optEnum(query, "bookmarked", ["true"]) && true,
    }),
  })),
  route("POST", "/api/records", createRecord),
  // The examples of a new workspace: put in only when asked for, removed together with undo, kept once.
  route("POST", "/api/examples", ({ ctx }) => ({ seeded: seedExamples(ctx.db), ...examplesState(ctx.db) })),
  route("POST", "/api/examples/remove", async ({ ctx }) => {
    authorizeUserAction(ctx, "delete_record", "examples");
    const result = removeExamples(ctx.db);
    if (result.undo) await ctx.db.finishScrub();
    return { ...result, ...examplesState(ctx.db) };
  }),
  route("POST", "/api/examples/undo", ({ ctx, body }) => {
    const restored = undoRemoveExamples(ctx.db, reqString(body, "token"));
    if (restored === null) throw new HttpError(404, "There is no example removal to undo.");
    return { restored, ...examplesState(ctx.db) };
  }),
  route("POST", "/api/examples/keep", ({ ctx }) => { keepExamples(ctx.db); return examplesState(ctx.db); }),
  route("PATCH", "/api/records/:id", updateRecord),
  route("POST", "/api/records/:id/skip", skipTask),
  route("DELETE", "/api/records/:id", deleteRecord),
  route("POST", "/api/records/:id/summary", summarize),
  route("POST", "/api/records/:id/todos", meetingTasks),
  route("POST", "/api/records/:id/todos/undo", undoTasks),
  route("GET", "/api/records/:id/auto-summary", ({ctx,params})=>meetingSpeechStatus(ctx,params[0]!)),
  route("POST", "/api/records/:id/auto-summary/cancel", ({ctx,params})=>{
    const id=params[0]!;(ctx.nativeSpeech??new MeetingCompletion(ctx.db)).cancel(id);
    return meetingSpeechStatus(ctx,id);
  }),
  route("POST", "/api/records/:id/auto-summary/retry", (call)=>{
    const {ctx,params,body}=call;
    if(!mayTranscribe(call)||!ctx.nativeSpeech)throw new HttpError(403,"Authenticated workspace speech request required.");
    if(Object.keys(body).some(key=>key!=="language"))throw new InputError("Speech retry accepts only spoken language.");
    const completion=ctx.nativeSpeech.retry(params[0]!,optSpoken(body));
    if(!completion)throw new HttpError(409,"The recording cannot be retried now.");
    return meetingSpeechStatus(ctx,params[0]!);
  }),
  route("POST", "/api/records/:id/auto-summary/notice", ({ctx,params})=>({claimed:new MeetingCompletion(ctx.db).claimNotice(params[0]!)})),
  route("GET", "/api/speech/setup", speechSetup),
  route("POST", "/api/speech/program", useSpeechProgram),
  route("DELETE", "/api/speech/program", forgetSpeechProgram),
  route("POST", "/api/speech/models", getSpeechModel),
  route("POST", "/api/speech/models/stop", stopSpeechModel),
  route("DELETE", "/api/speech/models/:id", removeSpeechModel),
  route("POST", "/api/speech", recognizeSpoken),
  route("POST", "/api/speech/language", checkSpoken),
  route("POST", "/api/captions/translate", translateLines),
  route("POST", "/api/captions/answer", answerCaptions),
  route("GET", "/api/projects/:id", projectView),
  route("GET", "/api/projects/:id/rules/file", projectRulesAsFile),
  route("POST", "/api/projects/rules/read", readProjectRules),
  route("PUT", "/api/projects/:id/rules", decidesAccess(changeProjectRules)),
  route("PUT", "/api/project-receipts/:id", placeInProject),
  route("GET", "/api/quick-write", startsPrograms(quickWriteState)),
  route("POST", "/api/quick-write", startsPrograms(writeQuickly)),
  route("POST", "/api/quick-write/clean-up", startsPrograms(cleanUpQuickly)),
  route("GET", "/api/quick-write/history", startsPrograms(quickWrites)),
  route("POST", "/api/quick-write/history", startsPrograms(keepQuickWrite)),
  route("DELETE", "/api/quick-write/history", startsPrograms(forgetQuickWrites)),
  route("GET", "/api/records/:id/saved-note", savedNote),
  route("POST", "/api/records/:id/saved-note/undo", undoSavedNote),
  route("GET", "/api/records/:id/changes/:receipt", recordChange),
  route("POST", "/api/records/:id/changes/:receipt/undo", undoRecordChange),
  route("GET", "/api/records/:id/history", recordHistory),
  route("POST", "/api/records/:id/revert", revertRecord),
  // One DB task execution target routing (#517): the selector on a task, its decision, a plan for waiting tasks and the audit log.
  route("GET", "/api/tasks/routing/audit", listTaskRoutingAudit),
  route("GET", "/api/tasks/routing/summary", summarizeTaskRouting),
  route("POST", "/api/tasks/routing/plan", planTaskRouting),
  route("GET", "/api/tasks/:id/routing", readTaskRouting),
  route("PUT", "/api/tasks/:id/routing", setTaskRouting),
  route("DELETE", "/api/tasks/:id/routing", clearTaskRouting),
  route("GET", "/api/trash", ({ ctx, query }) => new RecordTrash(ctx.db).list({
    query: optString(query, "q"),
    before: query.before === undefined ? undefined : rowId(optString(query, "before"), "before"),
    limit: Math.min(optCount(query, "limit") || 100, 500),
  })),
  route("DELETE", "/api/trash", emptyTrash),
  route("POST", "/api/trash/:id/restore", restoreRecord),
  route("DELETE", "/api/trash/:id", purgeRecord),
  route("PUT", "/api/records/:id/bookmark", ({ ctx, params }) => ({ record: found(ctx.db.setBookmark(params[0]!, true, UI_ACTOR), "Record") })),
  route("DELETE", "/api/records/:id/bookmark", ({ ctx, params }) => ({ record: found(ctx.db.setBookmark(params[0]!, false, UI_ACTOR), "Record") })),
  route("PUT", "/api/records/:id/part-of/:whole", linkRecords(true)),
  route("DELETE", "/api/records/:id/part-of/:whole", linkRecords(false)),
  route("GET", "/api/attachments/:id/image", attachedImage),
  // Whoever asks how far it is wants it read, so that begins it. The text is all that was read, which a model gets as much of as it has room for.
  route("GET", "/api/attachments/:id/reading", ({ ctx, params }) => ctx.fileReading.state(found(attachedFile(ctx, params[0]!), "Attachment"))),
  // Once more, such as when Solum may recognize speech now, or when something else is spoken in it than was heard.
  route("POST", "/api/attachments/:id/reading", ({ ctx, params, body }) => ctx.fileReading.again(found(attachedFile(ctx, params[0]!), "Attachment"), optSpoken(body))),
  route("DELETE", "/api/attachments/:id/reading", ({ ctx, params }) => { ctx.fileReading.stop(found(attachedFile(ctx, params[0]!), "Attachment")); return { stopped: true }; }),
  route("GET", "/api/attachments/:id/text", ({ ctx, params, signal }) => ctx.fileReading.text(found(attachedFile(ctx, params[0]!), "Attachment"), signal)),
  route("GET", "/api/attachments/:id/audio", attachedSound),
  route("GET", "/api/recording", ({ ctx }) => ({ recording: new Recordings(ctx.db).state() })),
  route("POST", "/api/recording", startRecording),
  route("POST", "/api/recording/audio", addSound),
  route("POST", "/api/recording/end", endRecording),
  route("POST", "/api/recording/file", startsPrograms(addRecordedFile)),
  route("POST", "/api/views", ({ ctx, body }) => ({ view: new SavedViews(ctx.db).create(reqString(body, "name"), body.view, optBoolean(body, "pinned")) })),
  route("PATCH", "/api/views/:id", ({ ctx, params, body }) => ({
    view: found(new SavedViews(ctx.db).update(params[0]!, { name: optString(body, "name"), view: body.view, pinned: optBoolean(body, "pinned") }), "View"),
  })),
  route("DELETE", "/api/views/:id", ({ ctx, params }) => {
    if (!new SavedViews(ctx.db).remove(params[0]!)) throw new HttpError(404, "View not found.");
    return { deleted: true };
  }),
  route("GET", "/api/storage", ({ ctx }) => new CaptureStorage(ctx.db).audit()),
  route("GET", "/api/storage/use", ({ ctx }) => spaceUse(ctx.db, ctx.disk.read)),
  route("POST", "/api/storage/clean", cleanStorage),
  route("POST", "/api/search", searchRecords),
  route("POST", "/api/search/words", searchByWords),
  route("POST", "/api/search/session", startsPrograms(({ctx,body,signal})=>{
    requireSearchWorkspace(ctx,body.workspaceKey);
    const expected=optString(body,"memoryInstance");
    if(expected&&expected!==ctx.memoryHub.instance())throw new HttpError(409,"The active memory changed. Search again.");
    return createLocalSearch(ctx,reqString(body,"query"),searchFilters(body),signal,optBoolean(body,"includeMemory")??true);
  })),
  route("GET", "/api/search/session/:id", startsPrograms(({ctx,query,params,signal})=>{
    requireSearchWorkspace(ctx,query.workspace);
    return getLocalSearch(ctx,params[0]!,signal);
  })),
  route("POST", "/api/search/session/:id/remember", startsPrograms(({ctx,body,params,signal})=>{
    requireSearchWorkspace(ctx,body.workspaceKey);
    return rememberLocalSearch(ctx,params[0]!,signal);
  })),
  route("POST", "/api/search/ask", askRecords),
  route("GET", "/api/timeline/context", timelineContext),
  // Read-only native confirmation proof. Never opens a link, writes a file,
  // or accepts an unmanaged local program with a forged request header.
  route("GET", "/api/desktop/context", ({ctx,taskAuthorized}) => {
    if(!taskAuthorized)throw new HttpError(403,"Authenticated workspace desktop request required.");
    return {workspaceKey:ctx.workspaceKey};
  }),
  // The file that was just exported, for the app itself. It asks the user, and writes it.
  route("GET", "/api/desktop/download/:id", ({ctx,taskAuthorized,params}) => {
    if(!taskAuthorized)throw new HttpError(403,"Authenticated workspace desktop request required.");
    return new BytesAnswer(ctx.held.take(params[0]!));
  }),
  route("GET", "/api/timeline/picture/:id", timelineImage),
  route("GET", "/api/timeline", ({ ctx, query }) => timelineWindow(ctx, query)),
  route("GET", "/api/timeline/overview", ({ ctx, query }) => timelineOverview(ctx, query)),
  route("GET", "/api/timeline/lines", ({ ctx, query }) => timelineLines(ctx, query)),
  // Screen-region annotation context (#520, Slice 2): reads an annotation strictly and builds the injection-safe prompt.
  route("POST", "/api/annotations/context", annotationContext),
  // Screen-region annotation picture policy (#520, Slice 4b): the fail-closed decision whether the crop may be sent.
  route("POST", "/api/annotations/image-policy", annotationImagePolicy),
  // Screen-region annotation sent log (#520, Slice 4c): records a sent crop as its numbers-only summary.
  route("POST", "/api/annotations/sent", annotationSent),
  // Screen-region annotation prepare (#520, Slice 5b): one fail-closed turn, privacy and offline read on the server.
  route("POST", "/api/annotations/prepare", annotationPrepare),
  route("GET", "/api/searches", ({ ctx }) => ({ searches: new RecordSearch(ctx.db).history() })),
  route("DELETE", "/api/searches", ({ ctx }) => ({ forgotten: new RecordSearch(ctx.db).forget() })),
  route("GET", "/api/searches/:id", ({ ctx, params }) => found(new RecordSearch(ctx.db).reopen(params[0]!), "Search")),
  route("DELETE", "/api/searches/:id", ({ ctx, params }) => ({
    forgotten: found(new RecordSearch(ctx.db).forget(params[0]!) || null, "Search"),
  })),
  route("POST", "/api/upload", upload),
  route("POST", "/api/upload/pieces", ({ ctx, body }) => ctx.comingFiles.begin(reqString(body, "name"), body.bytes, optBoolean(body, "incognito"))),
  route("POST", "/api/upload/pieces/:id", async ({ ctx, params, body }) => { await ctx.comingFiles.add(params[0]!, body.offset, decodeBase64(body.contentBase64)); return {}; }),
  route("DELETE", "/api/upload/pieces/:id", async ({ ctx, params }) => { await ctx.comingFiles.drop(params[0]!); return {}; }),
  // Only one that an incognito chat has not used yet. Any other upload belongs to the workspace.
  route("DELETE", "/api/upload/:id", ({ ctx, params }) => ({ removed: ctx.incognito.detach(params[0]!) > 0 })),
  route("GET", "/api/incognito", ({ ctx }) => ({ incognito: incognitoState(ctx) })),
  route("PUT", "/api/incognito", enterIncognito),
  route("DELETE", "/api/incognito", leaveIncognito),
  route("GET", "/api/dashboards", ({ ctx }) => listDashboards(ctx)),
  route("POST", "/api/dashboards", createDashboard),
  route("GET", "/api/widgets", listWidgets), route("POST", "/api/widgets/look", lookAtWidget), route("POST", "/api/widgets", addWidget), route("POST", "/api/widgets/check", checkOffInWidget),
  route("PUT", "/api/widgets/:id", changeWidget), route("DELETE", "/api/widgets/:id", removeWidget),
  route("GET", "/api/home/models", startsPrograms(homeModelChoices)),
  route("GET", "/api/home/conversation", startsPrograms(call=>{
    const last=optCount(call.query,"last");
    return canonicalOwner(call).state(last===undefined?undefined:{last,from:optCount(call.query,"from"),more:optCount(call.query,"more")});
  })),
  route("PUT", "/api/home/private-mode", decidesAccess(homePrivateMode)),
  route("PATCH", "/api/home/draft", startsPrograms(homeDraft)),
  route("POST", "/api/home/ask", startsPrograms(homeAsk)),
  route("POST", "/api/home/moment", homeMoment),
  route("POST", "/api/home/calls/:id", startsPrograms(homeDecide)),
  route("DELETE", "/api/home/calls/:id", startsPrograms(homeDrop)),
  route("GET", "/api/home/calls/:id/picture", startsPrograms(pictureQuestionImage)),
  route("POST", "/api/home/cancel", startsPrograms(homeCancel)),
  route("GET", "/api/home/live", startsPrograms(homeLive)),
  route("PUT", "/api/home/next/:id", startsPrograms(changeNext)),
  route("DELETE", "/api/home/next/:id", startsPrograms(takeBackNext)),
  route("POST", "/api/home/next/:id/send", startsPrograms(releaseNext)),
  route("POST", "/api/home/reset", startsPrograms(homeReset)),
  route("POST", "/api/chat", chat),
  // A "Use once" for a model whose terms say that what is sent to it may learn from it. Kept in memory only, for the next request.
  route("POST", "/api/models/learn-once", ({ ctx, body }) => {
    const modelId = reqString(body, "modelId");
    if (!modelId.trim() || modelId.length > 200) throw new InputError("modelId must name a model.");
    allowLearnOnce(ctx.db, modelId);
    return { allowed: true };
  }),
  route("POST", "/api/chat/calls/:id", call=>{refuseLegacyHome(call.ctx,call.params[0],true);return decideCall(call);}),
  route("DELETE", "/api/chat/calls/:id", call=>{refuseLegacyHome(call.ctx,call.params[0],true);return dropCall(call);}),
  route("DELETE", "/api/chat/queue/:id", ({ ctx, params }) => {
    const taken = ctx.chatQueue.take(rowId(params[0], "The id"));
    if (!taken) throw refuse(404, "This message does not wait any more.");
    const files = taken.files.map(({ id }) => id);
    return { ...taken, files: ctx.db.listAttachments().filter(({ id }) => files.includes(id)) };
  }),
  // The user has switched the chat to this computer.
  route("POST", "/api/conversations/:id/hold", ({ ctx, params }) => { ctx.chatQueue.chatChanged(params[0]!); return { queue: ctx.chatQueue.of(params[0]!) }; }),
  // The window sees a connection again. That is a hint and no proof.
  route("POST", "/api/online", ({ ctx }) => { ctx.chatQueue.hint(); ctx.channels.hint(); existingHomeConversation(ctx)?.free?.(); return {}; }),
  route("GET", "/api/conversations", ({ ctx, query }) => ({ conversations: new Conversations(ctx.db).list(optString(query, "q")), shared: sharedHomeId(ctx.db) })),
  route("GET", "/api/conversations/:id", ({ ctx, params }) => {
    const held = ctx.incognito.get(params[0]!);
    if (held) return { conversation: held, turns: ctx.incognito.turns(held.id), queue: [] };
    const conversations = new Conversations(ctx.db);
    return { conversation: found(conversations.get(params[0]!), "Chat"), turns: withRatings(ctx, params[0]!, conversations.turns(params[0]!)), queue: ctx.chatQueue.of(params[0]!) };
  }),
  route("PUT", "/api/conversations/:id/answers/:turn/rating", rateAnswer),
  route("DELETE", "/api/conversations/:id/answers/:turn/rating", ({ ctx, params }) => ({ removed: new AnswerFeedbackStore(ctx.db).remove(params[0]!, Number(params[1])) })),
  route("GET", "/api/rated-answers", ratedAnswers),
  // A file for the user to save. Solum sends it nowhere.
  route("POST", "/api/rated-answers/export", ({ ctx, body }) => {
    const jsonl = new AnswerFeedbackStore(ctx.db).exportJsonl(optStrings(body, "ids") ?? []);
    return optBoolean(body, "hold") ? { download: ctx.held.hold(jsonl) } : { jsonl };
  }),
  route("GET", "/api/eval-cases", ({ ctx }) => { const store = new AnswerEvalCases(ctx.db), cases = store.list(); return { cases, records: store.titlesOf(cases.flatMap(({ cited, expectation }) => [...cited.recordIds, ...(expectation.kind === "cites" ? expectation.recordIds : [])])) }; }),
  route("POST", "/api/eval-cases", saveEvalCase),
  route("PATCH", "/api/eval-cases/:id", changeEvalCase),
  route("GET", "/api/rated-answers/:id/sources", ({ ctx, params }) => found(new AnswerEvalCases(ctx.db).sourcesOf(params[0]!), "Rating")),
  route("GET", "/api/retrieval-questions", ({ ctx }) => ({ questions: new RetrievalQuestions(ctx.db).list(ctx.memoryHub.activeKind) })),
  route("DELETE", "/api/retrieval-questions/:id", ({ ctx, params }) => ({ deleted: found(new RetrievalQuestions(ctx.db).remove(params[0]!) || null, "Question") })),
  route("DELETE", "/api/eval-cases/:id", ({ ctx, params }) => ({ deleted: found(new AnswerEvalCases(ctx.db).remove(params[0]!) || null, "Case") })),
  route("PATCH", "/api/conversations/:id", ({ ctx, params, body }) => {
    const forest = optBoolean(body, "forest");
    if (ctx.incognito.get(params[0]!)) {
      if (forest !== undefined || body.pinned !== undefined) throw refuse(400, "An incognito chat is not kept, so it can neither be pinned nor go to a forest.");
      return { conversation: ctx.incognito.rename(params[0]!, reqString(body, "title")) };
    }
    if (forest && ctx.forest.info()?.conversations !== "asked") throw refuse(409, "No forest takes chats that you mark.");
    const conversation = found(new Conversations(ctx.db).update(params[0]!, { title: optString(body, "title"), pinned: optBoolean(body, "pinned"), forest }), "Chat");
    if (conversation.forest) bringToForest(ctx);
    return { conversation };
  }),
  route("DELETE", "/api/conversations/:id", ({ ctx, params }) => {
    const discarded = ctx.incognito.discard(params[0]!);
    if (discarded) return { deleted: true, discarded };
    refuseLegacyHome(ctx,params[0]);
    return { deleted: found(new Conversations(ctx.db).delete(params[0]!,()=>refuseLegacyHome(ctx,params[0])) || null, "Chat") };
  }),
  route("DELETE", "/api/conversations/:id", ({ ctx, params }) => {
    const discarded = ctx.incognito.discard(params[0]!);
    return discarded ? { deleted: true, discarded } : { deleted: found(new Conversations(ctx.db).delete(params[0]!) || null, "Chat") };
  }),
  route("GET", "/api/local-models", ({ ctx, signal,workspaceSeen }) => localModels(ctx, signal,workspaceSeen)),
  route("GET", "/api/models/local/:id/references", localModelReferences),
  // Those that ask the network, write or end something are for the user's own window alone.
  route("GET", "/api/updates", ({ ctx }) => ctx.updates.view()),
  route("POST", "/api/updates/check", startsPrograms(({ ctx }) => ctx.updates.check())),
  route("POST", "/api/updates/download", startsPrograms(({ ctx, body }) => ctx.updates.download(reqString(body, "version")))),
  route("DELETE", "/api/updates/download", startsPrograms(({ ctx }) => ctx.updates.stop())),
  route("POST", "/api/updates/prepare", startsPrograms((call) => call.ctx.updates.prepare(wishOf(call), optBoolean(call.body, "withoutBackup") === true))),
  route("POST", "/api/updates/go", startsPrograms((call) => call.ctx.updates.go(wishOf(call)))),
  route("POST", "/api/updates/waits", ({ ctx, body }) => ({ waits: ctx.updates.waits(optBoolean(body, "microphone") === true) })),
  route("POST", "/api/updates/seen", startsPrograms(({ ctx }) => ctx.updates.seen())),
  route("GET", "/api/local-models/downloads", ({ ctx }) => ({ downloads: ctx.modelDownloads.list() })),
  route("POST", "/api/local-models/downloads", startsPrograms(askForDownload)),
  route("POST", "/api/local-models/downloads/:id/go-on", startsPrograms(goOnWithDownload)),
  route("POST", "/api/local-models/downloads/:id/stop", startsPrograms(stopDownload)),
  route("DELETE", "/api/local-models/downloads/:id", startsPrograms(forgetDownload)),
  route("POST", "/api/local-models/remove", startsPrograms(removeModel)),
  route("GET", "/api/model-keys", modelKeys),
  route("POST", "/api/model-keys", startsPrograms(addModelKey)),
  route("PUT", "/api/model-keys/:vendor", startsPrograms(saveModelKey)),
  route("DELETE", "/api/model-keys/:vendor", startsPrograms(removeModelKey)),
  route("POST", "/api/model-keys/:vendor/check", startsPrograms(checkModelKey)),
  route("PUT", "/api/model-keys/:vendor/models", startsPrograms(chooseKeyModels)),
  route("GET", "/api/models/suggestions", modelSuggestions),
  route("GET", "/api/models/suggestions/summary", modelSuggestionSummary),
  route("GET", "/api/models/suggestions/state", modelSuggestionState),
  route("POST", "/api/models/suggestions/use", useSuggestion),
  route("POST", "/api/models/suggestions/try", trySuggestion),
  route("POST", "/api/models/suggestions/ignore", ignoreSuggestion),
  route("POST", "/api/models/suggestions/dismiss", dismissSuggestion),
  route("POST", "/api/models/suggestions/dismiss-all", dismissAllSuggestions),
  route("POST", "/api/models/suggestions/snooze", snoozeSuggestion),
  route("POST", "/api/models/suggestions/clear", clearSuggestion),
  route("POST", "/api/models/suggestions/unignore", unignoreSuggestion),
  route("POST", "/api/models/providers/:id/mute", muteModelProvider),
  route("DELETE", "/api/models/providers/:id/mute", unmuteModelProvider),
  route("GET", "/api/models/:id/sign-in", startsPrograms(modelSignIn)),
  route("GET", "/api/programs", startsPrograms(programs)),
  route("PUT", "/api/programs/:command", startsPrograms((call) => chooseProgram({ ...call, authorize: (target) => authorizeUserAction(call.ctx, "settings_change", target) }))),
  route("GET", "/api/onboarding", onboardingConnections),
  route("GET", "/api/onboarding/sign-in", startsPrograms(onboardingSignIn)),
  route("GET", "/api/onboarding/install", readInstaller),
  route("POST", "/api/onboarding/install", startsPrograms(withInstaller("install"))),
  route("POST", "/api/onboarding/install/sign-in", startsPrograms(withInstaller("signIn"))),
  route("POST", "/api/onboarding/install/stop", startsPrograms(stopInstaller)),
  route("POST", "/api/agents/check", checkAgent),
  route("GET", "/api/memory/status", ({ ctx }) => memoryStatus(ctx)),
  route("GET", "/api/memory/meaning", ({ ctx, query }) => meaningStatus(ctx, query)),
  // A connected Agent Memory Forest answers these through its own command.
  route("GET", "/api/memory/search", startsPrograms(searchMemory)),
  route("GET", "/api/memory/read", startsPrograms(({ ctx, query }) =>
    ctx.memoryHub.read(reqString(query, "path"), optCount(query, "lineStart"), optCount(query, "lineEnd")))),
  route("GET", "/api/memory/timeline", startsPrograms(async ({ ctx, query }) => ({
    entries: await ctx.memoryHub.timeline({
      since: optDate(query, "since"),
      until: optDate(query, "until"),
      subject: optString(query, "subject"),
      limit: optCount(query, "limit"),
    }),
  }))),
  route("GET", "/api/memory/recent", startsPrograms(recentMemory)),
  route("GET", "/api/memory/plugins", listPlugins),
  route("POST", "/api/memory/plugins", startsPrograms(addPlugin)),
  route("POST", "/api/memory/mem0", startsPrograms(({ ctx, body }) => {
    authorizeUserAction(ctx, "settings_change", "connect self-hosted Mem0");
    return connectMem0(ctx, body);
  })),
  route("POST", "/api/memory/plugins/look", startsPrograms(lookAtMemoryPlugin)),
  route("DELETE", "/api/memory/plugins/:id", removePlugin),
  route("POST", "/api/memory/switch", switchMemory),
  route("POST", "/api/memory/connect", connectMemory),
  route("POST", "/api/memory/migrate", migrateMemory),
  route("POST", "/api/memory/migrate/preview", startsPrograms(previewMigration)),
  route("POST", "/api/memory/folder/look", startsPrograms(lookAtFolder)),
  // Earlier conversations with agents on this computer become pages that wait for the user's yes (#622). It reads files of other programs.
  route("GET", "/api/agent-history", startsPrograms(listHistoryRuns)),
  route("POST", "/api/agent-history/look", startsPrograms(lookForHistories)),
  route("POST", "/api/agent-history/preview", startsPrograms(previewHistories)),
  route("POST", "/api/agent-history/messages", startsPrograms(showHistoryMessages)),
  route("POST", "/api/agent-history/start", startsPrograms(startHistories)),
  route("POST", "/api/agent-history/:id/stop", startsPrograms(stopHistories)),
  route("POST", "/api/agent-history/:id/go-on", startsPrograms(goOnWithHistories)),
  route("DELETE", "/api/agent-history/:id", startsPrograms(takeBackHistories)),
  route("GET", "/api/forest", startsPrograms(({ ctx }) => forestStatus(ctx))),
  route("POST", "/api/forest/preview", startsPrograms(async ({ ctx, body }) => ({ preview: await ctx.forest.preview(forestAnswers(body)) }))),
  route("POST", "/api/forest/setup", startsPrograms(setUpForest)),
  // It looks which programs are there, and starts none.
  route("GET", "/api/forest/passes", async ({ ctx }) => ({ offer: await new ForestPasses(ctx.db).offer() })),
  route("POST", "/api/forest/keeper/preview", startsPrograms(async ({ ctx }) => ({ preview: await ctx.forest.previewKeeper() }))),
  route("POST", "/api/forest/keeper", startsPrograms(keepForest)),
  route("POST", "/api/forest/doctor", startsPrograms(async ({ ctx, body }) => ({ report: await ctx.forest.doctor(optBoolean(body, "phrase")) }))),
  route("POST", "/api/forest/bring", startsPrograms(async ({ ctx }) => { assertNotIncognito(ctx.db); return { brought: await ctx.forest.bring() }; })),
  route("DELETE", "/api/forest", startsPrograms(leaveForest)),
  route("POST", "/api/memory/propose", proposeMemory),
  route("POST", "/api/memory/commit", commitMemory),
  route("POST", "/api/memory/reject", rejectMemory),
  route("GET", "/api/memory/pages", startsPrograms(({ ctx, query }) => listPages(ctx.memoryHub, reqString(query, "instance"), query.soon === "true"))),
  route("GET", "/api/memory/page", startsPrograms(({ ctx, query }) => readPage(ctx.memoryHub, reqString(query, "instance"), reqString(query, "path")))),
  route("POST", "/api/memory/page", saveMemoryPage),
  // Only the user puts a page back, deletes it or removes earlier versions. No tool of an agent leads here, see `memory_rollback` in mcp.ts.
  route("GET", "/api/memory/versions", startsPrograms(({ ctx, query }) => listVersions(ctx.memoryHub, reqString(query, "instance"), reqString(query, "path"), optCount(query, "limit")))),
  route("GET", "/api/memory/versions/one", startsPrograms(({ ctx, query }) => readVersion(ctx.memoryHub, reqString(query, "instance"), reqString(query, "path"), reqString(query, "revision")))),
  route("POST", "/api/memory/versions/put-back", putPageBack),
  route("GET", "/api/memory/versions/forget", startsPrograms(({ ctx, query }) => forgettable({ hub: ctx.memoryHub, db: ctx.db }, reqString(query, "instance"), optString(query, "path")))),
  route("POST", "/api/memory/versions/forget", forgetPageVersions),
  route("GET", "/api/memory/pages/deleted", startsPrograms(({ ctx, query }) => deletedPages(ctx.memoryHub, reqString(query, "instance")))),
  route("POST", "/api/memory/pages/delete", deleteMemoryPage),
  route("POST", "/api/channels/together", joinChats),
  route("DELETE", "/api/channels/together/:chat", partChats),
  route("POST", "/api/channels/:id/chats", listChats),
  route("POST", "/api/channels/:id", connectChannel),
  route("PATCH", "/api/channels/:id", switchChannel),
  route("DELETE", "/api/channels/:id", disconnectChannel),
  route("PATCH", "/api/channels/:id/chats/:chat", switchChannel),
  route("DELETE", "/api/channels/:id/chats/:chat", disconnectChannel),
  route("DELETE", "/api/channels/:id/others/:other", leaveOtherChat),
  route("GET", "/api/scheduler", ({ ctx }) => schedulerStatus(ctx)),
  route("GET", "/api/scheduler/own", ({ ctx }) => ({ jobs: ctx.scheduler.ownJobs(), places: { ...ctx.scheduler.ownJobPlaces(ctx.memoryHub), tasks: !!ctx.taskLifecycle } })),
  // Each saves a prompt that will go to a model by itself, so each needs the yes to what the preview has shown.
  route("POST", "/api/scheduler/own/preview", (call) => ({ preview: call.ctx.scheduler.previewOwnJob(ownJobBody(call)) })),
  route("POST", "/api/scheduler/own", startsPrograms((call) => ({ job: call.ctx.scheduler.createOwnJob(ownJobBody(call), reqString(call.body, "yes"), optString(call.body, "proposalId")) }))),
  route("PUT", "/api/scheduler/own/:id", startsPrograms(async (call) => ({ job: await call.ctx.scheduler.changeOwnJob(...jobVersion(call), ownJobBody(call), reqString(call.body, "yes")) }))),
  route("DELETE", "/api/scheduler/own/:id", (call) => { call.ctx.scheduler.deleteOwnJob(...jobVersion(call)); return { deleted: true }; }),
  route("GET", "/api/scheduler/:id/runs", async ({ ctx, params, query }) => {
    found(await ctx.scheduler.getJob(params[0]!), "Job");
    return { runs: await ctx.scheduler.listRuns(optCount(query, "limit") ?? 100, params[0]!) };
  }),
  route("GET", "/api/scheduler/:id/runs/:run", ({ ctx, params }) => ({ detail: found(ctx.scheduler.runDetail(params[0]!, params[1]!), "Run") })),
  route("GET", "/api/scheduler/:id/pipeline", ({ ctx, params }) => pipelineOf(ctx, params[0]!)),
  route("PUT", "/api/scheduler/:id/pipeline", changePipeline(({ ctx, body }, id, version) => ctx.scheduler.savePipeline(id, version, body.steps))),
  route("POST", "/api/scheduler/:id/pipeline/reset", changePipeline(({ ctx }, id, version) => ctx.scheduler.resetPipeline(id, version))),
  route("POST", "/api/scheduler/:id/runs/:run/stop", ({ctx,params})=>{
    const active=ctx.scheduler.runningJobs().find(job=>job.id===params[0]&&job.runId===params[1]&&job.owned===true&&job.stoppable===true);
    if(!active)throw new HttpError(409,"The job is not running any more.");
    ctx.scheduler.stopRun(active.id);
    return {stopping:true};
  }),
  route("POST", "/api/scheduler/:id/stop", ({ ctx, params }) => {
    if (!ctx.scheduler.ownJobs().some(({ id }) => id === params[0])) pipelineOf(ctx, params[0]!);
    ctx.scheduler.stopRun(params[0]!);
    return { stopping: true };
  }),
  route("POST", "/api/scheduler/:id/toggle", toggleJob),
  route("POST", "/api/scheduler/:id/schedule", scheduleJob),
  route("POST", "/api/scheduler/:id/run", runJob),
  route("GET", "/api/usage", usage),
  route("POST", "/api/usage/subscription-quotas", startsPrograms(async ({ ctx, body, signal }) => {
    const automatic=optBoolean(body,"automatic")??false;
    if(automatic&&!getSettings(ctx.db).general.onboardingCompleted)throw new HttpError(409,"Finish setup before checking subscription quotas automatically.");
    const found=await refreshQuotaStatus(signal);
    // What they said can end a limit before the time that came with it.
    if(!signal.aborted){
      new LimitChecks(ctx.db).read(found);
      noteSignIn(ctx.db,found.map(({model,signedIn})=>({id:model,signedIn})));
    }
    return found;
  })),
  route("POST", "/api/chats/preview", ({ ctx, body }) => previewChatImport(ctx, body)),
  route("POST", "/api/chats/import", ({ ctx, body }) => bringChats(ctx, body)),
  route("GET", "/api/permissions", ({ ctx }) => listPermissions(ctx)),
  route("GET", "/api/permissions/log", ({ ctx, query }) => permissionLog(ctx, { before: query.before === undefined ? undefined : rowId(optString(query, "before"), "before"), limit: Math.min(optCount(query, "limit") || 50, 200) })),
  // It can go back to a memory that is read with a program.
  route("POST", "/api/permissions/revoke", startsPrograms(({ ctx, body }) => takeBack(ctx, body))),
  route("GET", "/api/agent-asks", ({ ctx }) => listAsks(ctx)),
  // A job can start the program of a model.
  route("POST", "/api/agent-asks/:id", startsPrograms(({ ctx, params, body, taskAuthorized }) => answerAsk(ctx, params[0]!, body, taskAuthorized))),
  route("DELETE", "/api/agent-asks/:id", ({ ctx, params }) => clearAsk(ctx, params[0]!)),
  route("GET", "/api/sent", ({ ctx, query }) => new SentLog(ctx.db).list(sentFilter(query), { before: query.before === undefined ? undefined : rowId(optString(query, "before"), "before"), limit: Math.min(optCount(query, "limit") || 50, 200) })),
  // Nothing goes out and nothing is kept.
  route("POST", "/api/private-mode/try", ({ ctx, body }) => tryPrivateMode(ctx.db, reqString(body, "text"))),
  route("GET", "/api/sent/export", ({ ctx, query }) => {
    const content = new SentLog(ctx.db).export(optEnum(query, "format", ["json", "csv"]) ?? "json", sentFilter(query));
    return query.hold === "1" ? { download: ctx.held.hold(content) } : { content };
  }),
  route("GET", "/api/sent/:id/text", ({ ctx, params }) => ({ text: new SentLog(ctx.db).text(params[0]!) })),
  route("DELETE", "/api/sent", ({ ctx }) => ({ removed: new SentLog(ctx.db).clear() })),
  route("POST", "/api/notes/preview", ({ ctx, body }) => previewNotes(ctx, body)),
  route("POST", "/api/notes/import", ({ ctx, body }) => bringNotes(ctx, body)),
  // The token comes only in here, and no answer has it.
  route("GET", "/api/notes/notion", ({ ctx }) => ({ reading: ctx.notionImport.current() })),
  route("POST", "/api/notes/notion", ({ ctx, body }) => readFromNotion(ctx, body)),
  route("DELETE", "/api/notes/notion/:id", async ({ ctx, params }) => ({ reading: await ctx.notionImport.stop(params[0]!) })),
  route("POST", "/api/notes/export", ({ ctx, body }) => takeNotes(ctx, body)),
  route("GET", "/api/export/plan", ({ ctx }) => exportPlan(ctx)),
  route("GET", "/api/export", ({ ctx }) => ({ export: ctx.dataExport.current() })),
  route("POST", "/api/export", ({ ctx, body }) => startExport(ctx, body)),
  route("DELETE", "/api/export/:id", async ({ ctx, params }) => ({ export: await ctx.dataExport.stop(params[0]!) })),
  // Only looks, and says what the user can do. Nothing of Solum's own is removed here.
  route("GET", "/api/removal", async ({ ctx }) => ({ ...await ctx.places(), mcp: ctx.mcpEndpointUrl, added: await ctx.added.list() })),
  route("POST", "/api/removal/added", startsPrograms(takeOutAdded)),
  route("POST", "/api/removal/plan", async ({ ctx, body }) => {
    requireWorkspace(ctx, body);
    const ids = optStrings(body, "ids");
    if (!ids) throw new InputError("ids must be a list.");
    return { steps: planRemoval(await ctx.places(), reqString(body, "digest"), ids) };
  }),
  route("GET", "/api/backups", backups),
  route("POST", "/api/backups", makeBackup),
  route("PUT", "/api/backups/encryption", lockBackups),
  route("DELETE", "/api/backups/encryption/:id", unlockBackups),
  route("POST", "/api/backups/verify", async ({ ctx, body }) => ({ backup: await verifyBackup(ctx.db, backupDir(ctx), reqString(body, "name")) })),
  route("POST", "/api/backups/restore", restoreBackup),
  route("DELETE", "/api/backups/restore/:id", cancelWaitingRestore),
  route("POST", "/api/recovery/continue-empty", continueEmpty),
  route("GET", "/api/sync", syncStatus),
  route("POST", "/api/sync/look", startsPrograms(lookAtSync)),
  route("POST", "/api/sync", startsPrograms(startSyncing)),
  route("PATCH", "/api/sync", startsPrograms(changeSync)),
  route("DELETE", "/api/sync", startsPrograms(stopSyncing)),
  route("POST", "/api/sync/now", startsPrograms(syncNow)),
  route("DELETE", "/api/sync/devices/:id", startsPrograms(forgetSyncDevice)),
  route("POST", "/api/sync/conflicts/:id", settleSyncConflict),
  route("GET", "/api/brief", async ({ ctx }) => ({ brief: await briefNow(ctx.db, ctx.memoryHub) ?? null })),
  route("POST", "/api/brief/drop", ({ ctx, body }) => { if (!dropFromBrief(ctx.db, reqString(body, "item"))) throw new InputError("The brief has no such item."); return { dropped: true }; }),
  route("GET", "/api/notices", ({ ctx }) => ctx.waiting.list()),
  route("POST", "/api/notices/seen", seeNotices),
  route("POST", "/api/passwords/try-again", startsPrograms(askKeychainAgain)),
  // A window asks before it shows a message about what is due, so that no other window and no later start shows it again.
  route("POST", "/api/notices/claim", ({ ctx, body }) => ({ claimed: new DueReminders(ctx.db).claim(reqString(body, "id")) })),
  route("GET", "/api/harness", harnessState),
  route("PUT", "/api/harness", saveHarness),
  route("GET", "/api/harness/versions", harnessVersions),
  route("POST", "/api/harness/versions/:id/restore", restoreHarness),
  route("POST", "/api/harness/preview", previewHarness),
  route("GET", "/api/doctor", startsPrograms(async ({ ctx, signal }) => {
    // The report itself can be passed on. Whole paths are only for the app, beside it.
    const report = await checkSetup(ctx, signal);
    return { report: sharedReport(report), programs: report.programs };
  })),
  route("POST", "/api/problem-report", startsPrograms(async ({ ctx, body, signal }) => ({
    report: await problemReport({
      db: ctx.db, version: VERSION, description: optString(body, "description") ?? "", parts: reportParts(body), doctor: () => checkSetup(ctx, signal),
    }),
  }))),
  route("GET", "/api/privacy-overview", startsPrograms(privacyNow)),
  ...TELEMETRY_ROUTES.map(([method, path, handler]) => route(method, path, handler)),
  route("GET", "/api/settings", ({ ctx }) => ({ settings: getSettings(ctx.db) })),
  route("PATCH", "/api/settings", changeSettings),
  route("POST", "/api/settings/reset", restoreSettings),
  route("POST", "/api/settings/first-day-defaults", answerSettingsDefaults),
  route("GET", "/api/security", ({ ctx }) => securityStatus(ctx)),
  route("PUT", "/api/security/exclusions", changeExclusions),
  route("POST", "/api/security/test-gate", testGate),
  route("GET", "/api/capture", ({ ctx }) => ({ capture: captureStatus(ctx) })),
  route("PATCH", "/api/capture", startsPrograms(changeCapture)),
  // With `ask`, macOS puts its own question to the user. Without, it is only asked what it allows now.
  route("GET", "/api/meetings/watch", ({ ctx }) => ({ meetings: meetingStatus(ctx) })),
  route("PATCH", "/api/meetings/watch", startsPrograms(changeMeetings)),
  route("POST", "/api/meetings/watch/permission", startsPrograms(async ({ ctx, body }) => ({ meetings: await ctx.nativeMeetingRuntime?.look(optBoolean(body, "ask") === true) ?? meetingStatus(ctx) }))),
  route("POST", "/api/meetings/watch/call", startsPrograms(({ ctx, body }) => {
    const what = reqString(body, "what");
    if (what !== "record" && what !== "own" && what !== "no") throw new InputError("what must be record, own or no.");
    if (!ctx.nativeMeetingRuntime) throw refuse(409, "Only the Mac app can notice calls.");
    return { meetings: ctx.nativeMeetingRuntime.decide(reqString(body, "id"), what) };
  })),
  route("POST", "/api/capture/permission", startsPrograms(async ({ ctx, body }) => ({ capture: await ctx.nativeCaptureRuntime?.look(optBoolean(body, "ask") === true) ?? captureStatus(ctx) }))),
  // One picture of the screen for a mark, also while recording is off. Nothing is stored; the id names it in memory only.
  route("POST", "/api/capture/freeze", startsPrograms(freezeScreen)),
  route("DELETE", "/api/capture/freeze/:id", startsPrograms(releaseFreeze)),
  route("POST", "/api/reprise/migrate", migrateSample),
  route("GET", "/api/reprise/import", ({ ctx }) => ({ import: ctx.repriseImport.current() })),
  route("POST", "/api/reprise/import", startRepriseImport),
  // It only looks: nothing is stored, and no key goes along.
  route("POST", "/api/reprise/size", async ({ ctx, body, signal }) => ({ size: await measureRepriseLibrary({ source: repriseSource(body), db: ctx.db, signal }) })),
  route("GET", "/api/reprise/frames", ({ ctx }) => ({ frames: ctx.repriseImport.frames() })),
  route("POST", "/api/reprise/frames/size", startsPrograms(async (call) => ({ size: await call.ctx.repriseImport.lookAtFrames({ ...framesRequest(call), signal: call.signal }) }))),
  route("POST", "/api/reprise/frames", startsPrograms(startRepriseFrames)),
  route("DELETE", "/api/reprise/import/:id", async ({ ctx, params }) => ({ import: await ctx.repriseImport.stop(params[0]!) })),
  route("GET", "/api/task-runs/access", managedTask((_,{ctx})=>previewHomeTaskAccess(ctx.db))),
  route("GET", "/api/task-runs/for/:id", managedTask(recordWork)),
  route("GET", "/api/task-runs/for/:id/plan", managedTask((_,call)=>recordPlan(call))),
  route("POST", "/api/task-runs/for/:id/start", managedTask((task,call)=>startRecord(task,call,name=>authorizeUserAction(call.ctx,"agent_service_call",`a task for ${name}`)))),
  route("GET", "/api/task-runs/:id", managedTask((task,{params})=>task.inspect(params[0]!))),
  route("POST", "/api/task-runs/:id/start", managedTask((task,{params})=>task.start(params[0]!))),
  route("POST", "/api/task-runs/:id/again", managedTask((task,{params})=>task.again(params[0]!))),
  route("POST", "/api/task-runs/:id/cancel", managedTask((task,{params,body})=>{
    if(Object.keys(body).length)throw new HttpError(400,"Cancel takes no other fields.");
    return task.cancel(params[0]!);
  })),
  route("GET", "/api/recovery", readRecovery),
  route("PUT", "/api/recovery/safe-mode", changeSafeMode),
  route("PUT", "/api/recovery/stop", seeStop),
  route("DELETE", "/api/recovery/crashes", clearRecoveryLog),
  route("POST", "/api/recovery/errors", noteAppError),
  // Per-agent Memory Forest read permission (#524): the user's yes, switch, revoke and the answer to a request.
  route("GET", "/api/forest-grants/choices", ({ ctx, signal }) => forestChoices({ ctx, signal })),
  route("GET", "/api/forest-grants", ({ ctx }) => forestGrantStatus(ctx)),
  route("PUT", "/api/forest-grants/:agentId", grantForestRead),
  route("POST", "/api/forest-grants/revoke-all", revokeAllForestReads),
  route("POST", "/api/forest-grants/:agentId/disable", disableForestRead),
  route("POST", "/api/forest-grants/:agentId/enable", enableForestRead),
  route("POST", "/api/forest-grants/:agentId/revoke", revokeForestRead),
  route("POST", "/api/forest-grants/:agentId/decline", declineForestRead),
  route("POST", "/api/forest-grants/:agentId/reopen", reopenForestRead),
  // Memory Forest proposal queue (#524): what propose-mode agents proposed, the user's approval or rejection.
  route("GET", "/api/forest-proposals", listForestProposals),
  route("GET", "/api/forest-proposals/summary", summaryForestProposals),
  route("POST", "/api/forest-proposals/prune", pruneForestProposals),
  route("POST", "/api/forest-proposals/:id/approve", decidesAccess(approveForestProposal)),
  route("POST", "/api/forest-proposals/:id/reject", decidesAccess(rejectForestProposal)),
  // Connection broker grants (#521): the user's explicit yes for an agent to use a connected service, switch and revoke.
  route("GET", "/api/connection-grants", connectionGrantsStatus),
  route("POST", "/api/connection-grants", decidesAccess(grantConnection)),
  route("POST", "/api/connection-grants/revoke-all", decidesAccess(revokeAllConnectionGrants)),
  route("POST", "/api/connection-grants/:id/disable", decidesAccess(disableConnectionGrant)),
  route("POST", "/api/connection-grants/:id/enable", decidesAccess(enableConnectionGrant)),
  route("POST", "/api/connection-grants/:id/revoke", decidesAccess(revokeConnectionGrant)),
  // CLI permission presets (#525, Slice 4–7): Manual/Auto, the warning dialog's Bypass consent, revoke, the audit log and the probe history.
  route("GET", "/api/cli-permissions", ({ ctx }) => cliPermissionStatus(ctx)),
  route("GET", "/api/cli-permissions/audit", cliBypassAudit),
  route("POST", "/api/cli-permissions/audit/prune", pruneCliPermissionAudit),
  route("GET", "/api/cli-permissions/probes", cliProbeHistory),
  route("POST", "/api/cli-permissions/probes/prune", pruneCliPermissionProbes),
  route("POST", "/api/cli-permissions/probe", startsPrograms(probeCliPermissions)),
  route("PUT", "/api/cli-permissions/:cli/preset", setCliPreset),
  route("POST", "/api/cli-permissions/:cli/accept-bypass", acceptCliBypass),
  route("POST", "/api/cli-permissions/:cli/revoke-bypass", revokeCliBypass),
  // Connector accounts (#521): the catalog and the state of the Google connection, the user's own OAuth client, and sign-in.
  ...GOOGLE_ACCOUNT_ROUTES.map(([method,path,handler])=>route(method,path,handler)),
  // Another account has another list of models.
  ...AI_ACCOUNT_ROUTES.map(([method,path,handler])=>route(method,path,startsPrograms(async call=>{try{return await handler(call);}finally{if(method!=="GET")modelInventory.delete(call.ctx);}}))),
  route("GET", "/api/connectors", listConnectors),
  route("PUT", "/api/connectors/google/client", saveGoogleClient),
  route("POST", "/api/connectors/google/connect", connectGoogleService),
  route("POST", "/api/connectors/google/disconnect", disconnectGoogle),
  route("POST", "/api/connectors/google/services/:serviceId/capabilities", setGoogleServiceCapability),
  // Google Workspace status summary (#521, slice 5a): one read-only call for every service, the Picker and picked files.
  route("GET", "/api/connectors/google/status", googleStatus),
  // Google Drive Picker picked files (#521, slice 3h): the files the user explicitly picked, their record and removal.
  route("GET", "/api/connectors/google/drive/picked", listPickedDriveFiles),
  route("POST", "/api/connectors/google/drive/picked", pickDriveFile),
  route("DELETE", "/api/connectors/google/drive/picked/:fileId", forgetPickedDriveFile),
  route("DELETE", "/api/connectors/google/drive/picked", forgetAllPickedDriveFiles),
  // Google Drive Picker configuration (#521, slice 4a): the Cloud project number and API key the Picker needs.
  route("GET", "/api/connectors/google/drive/picker-config", readDrivePickerConfig), route("PUT", "/api/connectors/google/drive/picker-config", saveDrivePickerConfig), route("DELETE", "/api/connectors/google/drive/picker-config", removeDrivePickerConfig),
  // Workspace layouts (#518 sidebar, #519 dashboard): the stored layout of this workspace, its save and its reset.
  route("GET", "/api/layouts/sidebar", getSidebarLayout), route("PUT", "/api/layouts/sidebar", putSidebarLayout), route("DELETE", "/api/layouts/sidebar", resetSidebarLayout),
  route("GET", "/api/layouts/dashboard", getDashboardLayout), route("PUT", "/api/layouts/dashboard", putDashboardLayout), route("DELETE", "/api/layouts/dashboard", resetDashboardLayout),
  route("GET", "/api/layouts/presets", listLayoutPresets), route("POST", "/api/layouts/:kind/reset", resetLayoutPreset),
  route("GET", "/api/layouts/:kind/export", exportWorkspaceLayout), route("POST", "/api/layouts/:kind/import", importWorkspaceLayout),
  // Landing dashboard summary (#519, Slice 2): one light, read-only answer of what is waiting and set up.
  route("GET", "/api/dashboard/summary", dashboardSummary),
  // Team retrieval RBAC (#159, Slice 4): the company policy and each person's role and group keys.
  route("GET", "/api/team/rbac", getTeamRbac), route("PUT", "/api/team/rbac/policy", saveTeamRbacPolicy),
  route("POST", "/api/team/rbac/policy/active", setTeamRbacPolicyActive), route("DELETE", "/api/team/rbac/policy/:id", deleteTeamRbacPolicy),
  route("PUT", "/api/team/rbac/memberships/:personId", saveTeamRbacMemberships), route("DELETE", "/api/team/rbac/memberships/:personId", deleteTeamRbacMemberships),
  route("POST", "/api/team/rbac/evaluate", evaluateTeamRbac),
  route("POST", "/api/team/search", searchTeam),
];

/**
 * The app itself, or a page that came from the same address as the request, such as the development server that passes requests
 * on. A page from another port of this computer is another website, and must not act as the user.
 */
/**
 * An `<img>`, a link or a `no-cors` request of another website carries no `Origin`. Its browser says in
 * `Sec-Fetch-Site` where it comes from. A page cannot set that header, and other programs do not send it.
 */
const fromOtherSite = (site: string | string[] | undefined) => site === "cross-site" || site === "same-site";
const isOwnOrigin = (origin: string, host: string) => APP_ORIGINS.has(origin) || origin === `http://${host}`;

function isLocalHost(host: string | undefined): boolean {
  const url = `http://${host}`;
  return host !== undefined && URL.canParse(url) && LOCAL_HOSTS.has(new URL(url).hostname);
}

/** Where the user allows something or takes it back. */
const ALLOWS = /^\/api\/(settings|mcp|inbox|sync|devices|channels|memory|forest|connectors|scheduler|reprise)(\/|$)/;

/** The same local request boundary applies to managed startup and ordinary ready routes. */
export function isTrustedLocalHttpRequest(req: http.IncomingMessage): boolean {
  const { origin } = req.headers;
  const foreign = origin === undefined ? fromOtherSite(req.headers["sec-fetch-site"]) : !isOwnOrigin(origin, req.headers.host!);
  return isLocalHost(req.headers.host) && !foreign;
}

/**
 * A POST that a browser sends for another website without asking solumd first: a form, or a `fetch` with plain text. Old ones name
 * neither `Origin` nor site with it. Each header that is looked for here, and JSON, makes a browser of any age ask before.
 */
const maySendUnasked = ({ method, headers }: http.IncomingMessage) => method === "POST" && headers["x-solum-request"] === undefined && headers["x-solum-workspace"] === undefined
  && !/^application\/json *(;|$)/i.test(headers["content-type"] ?? "");

async function readBody(req: http.IncomingMessage,limit=MAX_BODY_BYTES): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    // Keep draining past the limit so the client can receive the 413.
    if (size <= limit) chunks.push(chunk);
    else chunks.length = 0;
  }
  if (size > limit) throw refuse(413, "Request body is too large.");
  return Buffer.concat(chunks).toString("utf8");
}

function errorStatus(error: unknown): number {
  if (error instanceof HttpError) return error.status;
  if (error instanceof IncognitoError || error instanceof PasswordsLocked) return 409;
  if (error instanceof NoSpaceError || isDiskFull(error)) return 507;
  if ([StalePageError, StaleBackupError, StaleImportError, StaleAppPluginError].some((Kind) => error instanceof Kind)) return 409;
  if (error instanceof ModelError) return 502;
  if (error instanceof ChannelError) return error.refused ? 400 : 502;
  if (error instanceof InputError || error instanceof TypeError || error instanceof RangeError) return 400;
  if (error instanceof McpError || error instanceof ForestError || error instanceof SourceError || error instanceof AppPluginError) return 502;
  if (!(error instanceof Error)) return 500;
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return 404;
  if ("code" in error || error instanceof SyntaxError) return 500;
  // Core reports expected failures as plain errors, so the message is the only signal.
  if (error.message.startsWith("Denied:")) return 403;
  if (/^(Stale|Page changed|No pending|Job is|The connected memory folder|This memory is in use)/.test(error.message)) return 409;
  return 400;
}

/** The part of a file that is asked for, so that one can jump in a long recording. Nothing for all of it, and null when there is no such part. */
function rangeOf(header: string | undefined, size: number): { start: number; end: number } | null | undefined {
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(header ?? "") ?? [];
  if (!from && !to) return undefined;
  const start = from ? Number(from) : Math.max(0, size - Number(to)), end = from && to ? Math.min(size - 1, Number(to)) : size - 1;
  return start <= end ? { start, end } : null;
}

async function send(res: http.ServerResponse, status: number, body?: unknown) {
  if (body instanceof FileAnswer) {
    const { file, type, size } = body, headers = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    const part = rangeOf(res.req.headers.range, size);
    if (part === null) {
      await file.close();
      res.writeHead(416, { ...headers, "Content-Range": `bytes */${size}` }).end();
      return;
    }
    const { start, end } = part ?? { start: 0, end: size - 1 };
    res.writeHead(part ? 206 : status, { ...headers, "Content-Length": end - start + 1, ...(part && { "Content-Range": `bytes ${start}-${end}/${size}` }) });
    // Who asked can go away in the middle of it. The stream closes the file either way.
    await pipeline(file.createReadStream({ start, end }), res).catch(() => res.destroy());
    return;
  }
  if (body instanceof BytesAnswer) {
    // With its length, so that one that is cut off is known as such and nothing of it is saved.
    res.writeHead(status, { "Content-Type": "application/octet-stream", "Content-Length": body.bytes.byteLength, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }).end(body.bytes);
    return;
  }
  if (body === undefined) {
    res.writeHead(status).end();
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(body));
}

/** What the app shows. These only read, so they answer while the database is compacted. SQLite would hold them all up while one that writes waits. */
const ONLY_READS = /^\/(health|api\/(home\/live|bootstrap|activity|tray-status|settings|records|tasks|attachments|recording|timeline|dashboards|widgets|conversations|memory|usage|scheduler))(\/|$)/;

async function handleMcp(req: http.IncomingMessage, res: http.ServerResponse, ctx: SolumContext) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    throw new HttpError(405, "Use POST for MCP requests.");
  }
  const text = await readBody(req);
  let rpcBody: unknown;
  try {
    rpcBody = JSON.parse(text);
  } catch {
    send(res, 400, mcpParseError());
    return;
  }
  // Only a tunnel to here has this port, so this shows that it works, also when agents are switched off.
  if (new URL(`http://${req.headers.host}`).port === String(BRIDGE_PORT) && BRIDGE_PORT !== ctx.port) ctx.bridgeSeenAt = new Date().toISOString();
  const out = httpOut(res), ask = () => handleMcpRequest(rpcBody, ctx, "http", req.headers, out);
  // A subscription stays open until the client leaves, so it must not keep a scrub waiting meanwhile as `writing` does for a request.
  const listening = (Array.isArray(rpcBody) ? rpcBody : [rpcBody]).some((message) => typeof message === "object" && message !== null && (message as { method?: unknown }).method === "subscriptions/listen");
  const response = await (listening ? ask() : ctx.db.writing(ask));
  if (res.headersSent) out.finish(response);
  else if (!out.signal.aborted) send(res, response === undefined ? 202 : mcpHttpStatus(rpcBody, response, req.headers), response);
}

async function handle(req: http.IncomingMessage, res: http.ServerResponse, ctx: SolumContext, managedAuthenticated=false, managed=false) {
  // REST calls carry the user's authority, so other websites and rebound DNS names must not reach them.
  const { origin } = req.headers;
  if (!isTrustedLocalHttpRequest(req)) {
    throw new HttpError(403, "Only Solum and local programs may use this server.");
  }
  res.setHeader("Vary", "Origin");
  if (origin !== undefined) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept, Range, X-Solum-Request, X-Solum-Workspace, X-Solum-Member-Session, Mcp-Protocol-Version, Mcp-Session-Id, Mcp-Method, Mcp-Name");
  }
  if (req.method === "OPTIONS") {
    send(res, 204);
    return;
  }

  if (!managedAuthenticated && maySendUnasked(req)) throw new HttpError(415, "Send the request with Content-Type: application/json.");

  const target = `http://127.0.0.1${req.url}`;
  if (!URL.canParse(target)) throw new HttpError(400, "Invalid request URL.");
  const url = new URL(target);
  if (url.pathname === "/mcp") {
    if (ctx.recoveryOnly) throw new HttpError(503, RECOVERY_ONLY_MESSAGE);
    await handleMcp(req, res, ctx);
    return;
  }

  const matches = ROUTES.filter(({ pattern }) => pattern.test(url.pathname));
  if (!matches.length) throw new HttpError(404, "Route not found.");
  const match = matches.find(({ method }) => method === req.method);
  if (!match) {
    res.setHeader("Allow", matches.map(({ method }) => method).join(", "));
    throw new HttpError(405, "Method not allowed.");
  }
  // While the owner has not chosen how to recover the workspace database, nothing but the status, backup list and the
  // explicit restore or empty-workspace choice may run — no records, chats, settings, backup creation, scheduler or MCP.
  if (ctx.recoveryOnly && !recoveryRouteAllowed(match.method, url.pathname)) throw new HttpError(503, RECOVERY_ONLY_MESSAGE);

  // The app shows one workspace. What it asks or changes is never about another one, or about what was there before a restore.
  // An `<audio>` cannot send a header, so its address says it.
  const seen = req.headers["x-solum-workspace"] ?? url.searchParams.get("workspace") ?? undefined;
  if (seen !== undefined && seen !== ctx.workspaceKey) {
    throw refuse(409, "Solum has another workspace open now, or a backup was restored in this one. Nothing was done. Refresh to see it.");
  }

  // A generic loopback header is not authority to replace a damaged workspace. Only the managed owner transport and
  // a current explicit workspace header can prepare, cancel or continue a recovery. Query-string workspace is not enough.
  const recoveryMutation = ctx.recoveryOnly && req.method !== "GET";
  if (recoveryMutation && (!managedAuthenticated || req.headers["x-solum-request"] !== "1" || req.headers["x-solum-workspace"] !== ctx.workspaceKey)) {
    throw new HttpError(403, "Authenticated workspace recovery request required.");
  }

  const taskRoute = url.pathname.startsWith("/api/task-runs");
  // Only the managed app, with its own header, for the workspace that is open now, has the authority of `/api/task-runs` and of
  // sync changes. A generic loopback header, or a query-string workspace, is not that authority.
  const managedWorkspace = !ctx.recoveryOnly && managedAuthenticated && req.headers["x-solum-request"] === "1" &&
    req.headers["x-solum-workspace"] === ctx.workspaceKey && ctx.workspaceKey === workspaceKey(ctx.db);
  const taskAuthorized = managedWorkspace;
  if (taskRoute && !taskAuthorized) throw new HttpError(403, "Authenticated workspace Task request required.");
  if (req.method !== "GET" && /^\/api\/sync(?:\/|$)/.test(url.pathname)) {
    gateSync(ctx, managedWorkspace);
  }
  // Recovery-only mode deliberately has no usable database. No chat/Task route is
  // allowed above, so fail closed while permitting the owner's recovery choices.
  const waiting = ctx.chatQueue.consent(), home = ctx.recoveryOnly ? { localOnly:true, web:false, version:"recovery-only" } : homePolicy(ctx.db);
  let params: string[];
  try {
    params = match.pattern.exec(url.pathname)!.slice(1).map(decodeURIComponent);
  } catch {
    throw new HttpError(400, "Invalid request URL.");
  }
  let body: Input = {};
  if (req.method !== "GET") {
    const text = await readBody(req,taskRoute||recoveryMutation?256*1024:url.pathname==="/api/speech"?SPOKEN_REQUEST_BYTES:MAX_BODY_BYTES);
    let parsed: unknown = {};
    try {
      if (text.trim()) parsed = JSON.parse(text);
    } catch {
      throw new HttpError(400, "Request body is not valid JSON.");
    }
    body = asObject(parsed, "Request body");
  }
  // Empty parameters mean "no filter", as sent by cleared form fields.
  const query = Object.fromEntries([...url.searchParams].filter(([, value]) => value !== ""));
  const gone = new AbortController();
  res.on("close", () => gone.abort());
  const answer = async () => {
    if (!ctx.recoveryOnly) await ctx.followSettings();
    // Background indexing must not be scheduled by a keystroke in the word-only search.
    if (!ctx.recoveryOnly && match.handler !== searchByWords) kickMeaning(ctx);
    // What begins in an incognito session ends with it, so that no later part of it is written down like any other request.
    const signal = !ctx.recoveryOnly && isIncognito(ctx.db) ? AbortSignal.any([gone.signal, ctx.incognito.signal]) : gone.signal;
    try {
      return await match.handler({ ctx, params, query, body, signal, asked: req.headers["x-solum-request"] === "1", workspaceSeen: typeof seen === "string" ? seen : undefined, waiting, home, taskAuthorized, memberSession: req.headers["x-solum-member-session"] as string | undefined, managed, managedAuthenticated });
    } finally {
      // A look at a server can end what was allowed before, and that is not the user's doing.
      if (req.method !== "GET" && ALLOWS.test(url.pathname) && !/^\/api\/connectors\/google\/accounts(?:\/|$)/.test(url.pathname)) notePermissions(ctx, url.pathname.endsWith("/refresh") ? "solum" : "user");
    }
  };
  const result = await (ctx.recoveryOnly || req.method === "GET" && ONLY_READS.test(url.pathname) ? answer() : ctx.db.writing(answer));
  await (result instanceof Accepted ? send(res, 202, result.body) : send(res, 200, result));
}

export function createSolumServer(ctx: SolumContext, server = http.createServer(), managed?: ManagedHttpVerifier): http.Server {
  if (process.env.SOLUM_MANAGED_LAUNCH !== undefined && !managed) throw new Error("Managed daemon HTTP authentication is not initialized.");
  if(managed&&!ctx.recoveryOnly)ctx.taskLifecycle??=new TaskLifecycle(ctx.db,undefined,{chats:()=>chatsNow(ctx)});
  server.on("request", (req, res) => {
    if (!allowManagedHttp(req, res, managed)) return;
    handle(req, res, ctx, !!managed, !!managed).catch((reason: unknown) => {
      // The words of the system and of SQLite help nobody.
      const error = isDiskFull(reason) && !textOf(reason) ? told(NoSpaceError, "The disk is full, so this could not be done. Make room, and try again.") : reason;
      if (res.headersSent || req.destroyed && !req.complete) {
        res.destroy();
        return;
      }
      const status = errorStatus(error);
      if (status === 500) console.error(error);
      const missingFile = (error as NodeJS.ErrnoException)?.code === "ENOENT";
      const message = status === 500 ? "Internal error." : missingFile ? "Not found." : (error as Error).message;
      const text = status === 500 || missingFile ? undefined : textOf(error);
      send(res, status, { error: message, ...(error instanceof HttpError && error.extra), ...(text && { text }), ...(error instanceof StaleRecordError && { record: error.record }),
        ...(error instanceof StalePageError && { page: { content: error.content, seen: error.content === null ? null : pageHash(error.content) } }) });
    });
  });
  // Port 0 is resolved only once the server is listening.
  const publishAddress = () => {
    const address = server.address();
    if (address && typeof address === "object") {
      ctx.port = address.port;
      ctx.mcpEndpointUrl = endpointUrl(address.port);
    }
  };
  if (server.listening) publishAddress();
  else server.on("listening", publishAddress);
  return server;
}
