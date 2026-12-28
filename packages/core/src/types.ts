// Shared contracts for @solum/core, @solum/daemon, and @solum/desktop.

export type ProvenanceTag =
  | "user_direct"
  | "approved_plan"
  | "web"
  | "mail"
  | "message"
  | "notification"
  | "ocr"
  | "file"
  | "tool_output"
  | "agent_service";

export type ProtectedActionType =
  | "send_message"
  | "send_email"
  | "http_post"
  | "shell_exec"
  | "delete_record"
  | "memory_commit_upper"
  | "vm_command"
  | "agent_service_call";

export interface ExecutionGateRequest {
  action: ProtectedActionType;
  target: string;
  provenance: ProvenanceTag;
  actor: string;
  approvalId?: string;
  approvedTarget?: string;
  approvedAction?: ProtectedActionType;
  summary?: string;
}

export interface ExecutionGateDecision {
  allowed: boolean;
  reason: string;
  provenance: ProvenanceTag;
  action: ProtectedActionType;
  target: string;
  checkedAt: string;
}

export interface ExclusionRules {
  excludeApps: string[];
  excludeNotifications: {
    apps: string[];
    keywords: string[];
  };
}

export interface IngestCandidate {
  kind: "capture" | "notification" | "file" | "message";
  appName?: string;
  bundleId?: string;
  title?: string;
  body?: string;
}

export interface IngestFilterResult {
  allowed: boolean;
  matchedRule?: string;
}

export type RecordType =
  | "task"
  | "event"
  | "note"
  | "project"
  | "artifact"
  | "capture"
  | "dashboard";

export type RecordStatus = "inbox" | "todo" | "in_progress" | "done" | "archived";

export interface AttachmentMeta {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  relativePath: string;
  kind: "file" | "image" | "folder";
  uploadedAt: string;
}

export interface OneDbRecord {
  id: string;
  type: RecordType;
  title: string;
  body: string;
  status: RecordStatus;
  priority: "low" | "medium" | "high";
  dueAt?: string;
  startAt?: string;
  endAt?: string;
  tags: string[];
  properties: Record<string, unknown>;
  provenance: ProvenanceTag;
  attachments: AttachmentMeta[];
  createdAt: string;
  updatedAt: string;
}

export interface DashboardWidgetSpec {
  id: string;
  kind: "kpi" | "status_bar" | "record_list" | "timeline";
  title: string;
  query: {
    type?: RecordType;
    status?: RecordStatus;
    tag?: string;
    limit?: number;
  };
  metric?: "count" | "overdue" | "completed_pct";
}

export interface LiveDashboardSpec {
  id: string;
  title: string;
  description: string;
  prompt?: string;
  widgets: DashboardWidgetSpec[];
  createdAt: string;
  updatedAt: string;
}

export type BuiltInMemorySystemKind = "memory-forest" | "llm-wiki";
export type MemorySystemKind = BuiltInMemorySystemKind | (string & {});
export type MemoryBackendTemplateKind = "markdown-folder" | "flat-notes";
export interface MemoryBackendSchema {
  id: string; name: string; description: string; version: string; builtIn: boolean;
  supportedLayers: MemoryLayer[]; supportsHierarchy: boolean; supportsBacklinks: boolean;
  supportsMigration: boolean; templateKind?: MemoryBackendTemplateKind; author?: string;
}
export interface MemoryBackendHealth {
  status: "healthy" | "degraded" | "error"; rootDir: string; fileCount: number;
  pendingProposals: number; currentRevision: string; writable: boolean; lastCheckedAt: string; message?: string;
}
export interface CustomMemoryBackendManifest {
  id: string; name: string; description: string; version: string; rootDir: string;
  templateKind: MemoryBackendTemplateKind; defaultLayer?: MemoryLayer; createdAt: string;
}
export interface MemoryBackendSummary {
  id: string; schema: MemoryBackendSchema; status: MemoryAdapterStatus; health: MemoryBackendHealth;
}
export type MemoryLayer = "xltm" | "ltm" | "mtm" | "stm" | "daily" | "wiki";

export type RetrievalMode = "hybrid" | "keyword" | "vector" | "hierarchy";
export type RetrievalWeights = { keyword: number; vector: number; hierarchy: number };
export type RetrievalConfig = { mode: RetrievalMode; weights: RetrievalWeights; topK: number; rerank: boolean };
export type MemoryScoreBreakdown = {
  mode: RetrievalMode; keyword: number; vector: number; hierarchy: number;
  rerank: number; final: number; matchedTerms: string[]; reranked: boolean;
};

export interface MemorySearchHit {
  path: string;
  title: string;
  layer: MemoryLayer;
  line: number;
  excerpt: string;
  score: number;
  system: MemorySystemKind;
  scoreBreakdown?: MemoryScoreBreakdown;
}

export interface MemoryTimelineEntry {
  date: string;
  path: string;
  title: string;
  layer: MemoryLayer;
  excerpt: string;
}

export interface MemoryProposal {
  id: string;
  system: MemorySystemKind;
  path: string;
  layer: MemoryLayer;
  content: string;
  mode: "append" | "replace";
  baseRevision: string;
  authorModel: string;
  provenance: ProvenanceTag;
  evidenceRefs: string[];
  status: "pending" | "committed" | "rejected";
  createdAt: string;
  committedAt?: string;
  revisionId?: string;
}

export interface MemoryExportEntry {
  path: string;
  title: string;
  layer: MemoryLayer;
  content: string;
  updatedAt: string;
}

export interface MemoryAdapterStatus {
  kind: MemorySystemKind;
  rootDir: string;
  fileCount: number;
  pendingProposals: number;
  currentRevision: string;
}

export type MemoryBackendPlugin = MemoryAdapter;

export interface MemoryAdapter {
  readonly schema: MemoryBackendSchema;
  /** Optional factory for reconnecting programmatically registered backends. */
  connectExisting?(rootDir: string): Promise<MemoryBackendPlugin>;
  health(): Promise<MemoryBackendHealth>;
  listPages(): Promise<MemoryExportEntry[]>;
  readonly kind: MemorySystemKind;
  readonly rootDir: string;
  init(): Promise<void>;
  status(): Promise<MemoryAdapterStatus>;
  search(query: string, options?: { limit?: number; layer?: MemoryLayer }): Promise<MemorySearchHit[]>;
  read(relPath: string, lineStart?: number, lineEnd?: number): Promise<{ path: string; content: string; totalLines: number; revision: string }>;
  timeline(options?: { since?: string; until?: string; subject?: string; limit?: number }): Promise<MemoryTimelineEntry[]>;
  proposeWrite(input: {
    path: string;
    layer: MemoryLayer;
    content: string;
    mode?: "append" | "replace";
    baseRevision: string;
    authorModel: string;
    provenance: ProvenanceTag;
    evidenceRefs: string[];
  }): Promise<MemoryProposal>;
  commitWrite(proposalId: string, actor: string, provenance: ProvenanceTag): Promise<{ revisionId: string; path: string }>;
  rollback(revisionId: string, actor: string, provenance: ProvenanceTag): Promise<{ restoredRevision: string }>;
  listProposals(): Promise<MemoryProposal[]>;
  exportEntries(): Promise<MemoryExportEntry[]>;
  importEntries(entries: MemoryExportEntry[], actor: string): Promise<{ imported: number }>;
}

export type SchedulerJobType =
  | "brief"
  | "nightly_maintenance"
  | "retrieval_eval"
  | "answer_eval"
  | "reprise_sync"
  | "custom";

export type SchedulerOwner = "solum_daemon" | "external_mcp" | "disabled";

export interface SchedulerJob {
  id: string;
  name: string;
  type: SchedulerJobType;
  schedule: string;
  owner: SchedulerOwner;
  enabled: boolean;
  description: string;
  lastRunAt?: string;
  lastStatus?: "ok" | "error";
  lastSummary?: string;
}

export interface SchedulerRunRecord {
  id: string;
  jobId: string;
  jobName: string;
  jobType: SchedulerJobType;
  owner: SchedulerOwner;
  startedAt: string;
  finishedAt: string;
  status: "ok" | "error";
  summary: string;
  metrics: Record<string, number | string>;
}

export interface ModelProviderInfo {
  id: string;
  name: string;
  kind: "cli" | "local" | "api" | "builtin";
  available: boolean;
  command?: string;
  model?: string;
  note: string;
}

export interface ChannelAdapterInfo {
  id: "telegram" | "slack" | "whatsapp" | "imessage";
  name: string;
  protocol: string;
  configured: boolean;
  enabled: boolean;
  docsUrl: string;
  requiredConfig: string[];
  statusNote: string;
}

export interface AgentServiceInfo {
  id: "grok-bot" | "meta-muse" | "pickle" | "generic-mcp";
  name: string;
  kind: "mcp-client" | "webhook" | "phone-agent" | "generic";
  connected: boolean;
  enabled: boolean;
  provenanceRequired: boolean;
  description: string;
  configHint: string;
}

export interface RepriseMigrationReport {
  sourcePath: string;
  scanned: number;
  imported: number;
  filteredByExcludeApps: number;
  indexedInMemory: number;
  errors: string[];
}

export type ThemePreference = "light" | "dark" | "system";
export type AccentPreference = "blue" | "purple" | "pink" | "orange" | "green" | "graphite";
export type DensityMode = "compact" | "comfortable" | "spacious";
export type LanguagePreference = "system" | "en" | "ko";
export type ModelRoutingMode = "auto" | "manual";
export type OpenAiAuthMode = "codex-cli" | "chatgpt-oauth";
export type ReasoningEffort = "low" | "medium" | "high";
export type TaskCategory = "chat" | "coding" | "analysis" | "quick_lookup" | "local_private";
export type GateStrictness = "strict" | "standard";
export type SettingsSection = "general" | "appearance" | "models" | "memory" | "connections" | "scheduler" | "privacy" | "usage" | "advanced";

export interface SolumSettings {
  general: {
    launchAtLogin: boolean;
    defaultLandingView: "Home" | "One DB" | "Memory" | "Scheduler" | "Connections" | "Security";
    globalShortcut: string;
    quickCaptureShortcut: string;
    language: LanguagePreference;
  };
  appearance: {
    theme: ThemePreference; accent: AccentPreference; density: DensityMode;
    sidebarDefaultOpen: boolean; inspectorDefaultOpen: boolean; reducedMotion: boolean;
  };
  models: {
    routingMode: ModelRoutingMode; defaultProvider: string; openaiAuthMode: OpenAiAuthMode;
    reasoningEffort: ReasoningEffort; providerPriority: string[];
    taskOverrides: Record<TaskCategory, string>; monthlyBudgetUsd: number; autoFallbackOnRateLimit: boolean;
  };
  memory: {
    activeSystem: MemorySystemKind; autoIndexCaptures: boolean; requireApprovalForUpperLayers: boolean;
    defaultSearchLimit: number; timelineWindowDays: number;
    retrieval: RetrievalConfig;
  };
  connections: {
    mcpServerEnabled: boolean; mcpHttpEnabled: boolean; repriseCaptureEnabled: boolean;
    captureIntervalSec: number; tailscaleBridgeEnabled: boolean; enabledChannels: string[];
  };
  scheduler: {
    enabled: boolean; singleOwnerEnforcement: boolean; nightlyMaintenanceHour: number;
    runRetrievalEval: boolean; runAnswerEval: boolean;
  };
  privacy: {
    gateStrictness: GateStrictness; flagSuspiciousDirectives: boolean; auditAllDecisions: boolean;
    excludeApps: string[]; excludeNotificationApps: string[]; excludeNotificationKeywords: string[];
  };
  usage: {
    trackUsage: boolean; showCompactIndicator: boolean; showEstimatedBadges: boolean;
    quotaWarningThresholdPct: number; resetDayOfMonth: number;
  };
  advanced: {
    daemonPort: number; logLevel: "error" | "warn" | "info" | "debug";
    dataRetentionDays: number; developerMode: boolean;
  };
}

type DeepPartial<T> = T extends string | number | boolean ? T : T extends unknown[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T;
export type SettingsPatch = DeepPartial<SolumSettings>;

export type UsageProvenance = "measured" | "estimated";
export interface ModelUsageEntry {
  id: string; providerId: string; modelName: string; taskCategory: TaskCategory;
  inputTokens: number; outputTokens: number; costUsd: number; provenance: UsageProvenance;
  latencyMs: number; status: "ok" | "rate_limited" | "error"; errorNote?: string; createdAt: string;
}
export interface RoutingCandidateStatus {
  providerId: string; available: boolean; score: number; remainingPct: number;
  inCooldown: boolean; overBudget: boolean; skippedReason?: string;
}
export interface RoutingDecisionRecord {
  id: string; taskCategory: TaskCategory; routingMode: ModelRoutingMode; requestedProvider?: string;
  selectedProvider: string; fallbackFrom?: string; reason: string;
  candidates: RoutingCandidateStatus[]; createdAt: string;
}
export interface ProviderQuotaSnapshot {
  providerId: string; name: string; kind: "builtin" | "cli" | "local"; command?: string;
  available: boolean; health: "ready" | "warning" | "cooldown" | "exhausted" | "unavailable";
  requestsToday: number; requestsMonth: number; inputTokensMonth: number; outputTokensMonth: number;
  costUsdMonth: number; monthlyLimitRequests: number; remainingPct: number; resetAt: string;
  cooldownUntil?: string; provenance: UsageProvenance;
}
export interface UsageTimePoint {
  date: string; requests: number; tokens: number; costUsd: number; byProvider: Record<string, number>;
}
export interface UsageDashboardSnapshot {
  totalRequestsMonth: number; totalTokensMonth: number; totalCostUsdMonth: number;
  monthlyBudgetUsd: number; budgetUsedPct: number; autoFallbackCount: number;
  overallProvenance: UsageProvenance; quotaWarningThresholdPct: number; warningTriggered: boolean;
  providers: ProviderQuotaSnapshot[]; dailySeries: UsageTimePoint[];
  recentDecisions: RoutingDecisionRecord[]; resetAt: string;
}
export interface CompactUsageSummary {
  totalRequestsMonth: number; totalTokensMonth: number; totalCostUsdMonth: number;
  monthlyBudgetUsd: number; budgetUsedPct: number; warningTriggered: boolean;
  overallProvenance: UsageProvenance; activeRoutingMode: ModelRoutingMode;
  activeProvider?: string; cooldownProviders: string[];
}
export type HarnessOverlayScope = "model" | "agent";
export interface SystemHarnessOverlay {
  id: string;
  scope: HarnessOverlayScope;
  target: string;
  label: string;
  content: string;
  enabled: boolean;
  updatedAt: string;
}
export interface SystemHarnessVersion {
  version: number;
  globalContent: string;
  overlays: SystemHarnessOverlay[];
  note: string;
  createdAt: string;
  restoredFromVersion?: number;
}
export interface SystemHarnessState {
  currentVersion: number;
  globalContent: string;
  overlays: SystemHarnessOverlay[];
  updatedAt: string;
  versions: SystemHarnessVersion[];
}
export interface ComposedHarnessPrompt {
  providerId: string;
  agentId?: string;
  version: number;
  sections: {
    id: "global" | "model_overlay" | "agent_overlay" | "provenance_boundary";
    title: string;
    target?: string;
    content: string;
  }[];
  finalPrompt: string;
  provenanceProtected: boolean;
}
