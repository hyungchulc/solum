import { existsSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { McpAccount } from "../adapters/mcpAccounts.js";
import { MCP_TOOL_MODES, type McpToolChoice, type McpToolMode } from "../adapters/mcpServers.js";
import { MODEL_TASKS } from "../models/routing.js";
import { APPLE_MODEL } from "../models/modelsHere.js";
import { PROGRAMS } from "../models/programNames.js";
import { programOrder } from "../models/programOrder.js";
import { DEFAULT_PROFILE_ID } from "../profiles/projectProfiles.js";
import { AGENT_ASK_WAITS, DEFAULT_RESERVE, DEFAULT_SOLUM_SETTINGS, isDefaultSetting, MODEL_ROLES, OLD_SETTINGS, settingsIn, TIERS, validateSettingsPatch } from "../settings/settings.js";
import type { ModelRole, RoleSettings, SettingsSection, SolumSettings, Tier } from "../types.js";

/** Of what this workspace has now and what the backup has, the one that allows less. */
interface Narrower<T> {
  /** `chosen` says whether the value of now was ever saved here. The value of a workspace where nobody chose is the default. `list` is the order of the programs here. */
  pick(now: T, backup: T, chosen: boolean, list: string[]): T;
  /** What one that cannot be read counts as. */
  narrowest: T;
}
/** "back" comes back as it was in the backup, "now" stays as this workspace has it. */
type Decision<T> = "back" | "now" | Narrower<T>;

const offWins: Narrower<boolean> = { pick: (now, backup) => now && backup, narrowest: false };
/** It acts in other apps, so the user turns it on again after every restore. */
const offAgain: Narrower<boolean> = { pick: () => false, narrowest: false };
const onWins: Narrower<boolean> = { pick: (now, backup) => now || backup, narrowest: true };
const { privacy, models } = DEFAULT_SOLUM_SETTINGS;
const idsOf = (...maps: object[]) => [...new Set(maps.flatMap(Object.keys))];
/** An amount to spend. 0 is no limit. */
const least = (a: number, b: number) => a && b ? Math.min(a, b) : a || b;
/** Limits by model. */
const leastEach: Narrower<Record<string, number>> = {
  pick: (now, backup) => Object.fromEntries(idsOf(now, backup).map((id) => [id, least(now[id] ?? 0, backup[id] ?? 0)])),
  narrowest: Object.fromEntries(models.providerPriority.map((id) => [id, 1])),
};
/** Two choices of which neither is less: the one that the user has here. Unlike "now", the user is told. */
const ofNow = <T>(narrowest: T): Narrower<T> => ({ pick: (now) => now, narrowest });
/** Days until something is deleted. 0 is never. */
const keepsLonger: Narrower<number> = { pick: (a, b) => a && b && Math.max(a, b), narrowest: 0 };
/** Nobody can say what was in a list that cannot be read, so at least what Solum starts with is excluded. */
const both = (start: string[]): Narrower<string[]> => ({ pick: (now, backup) => [...new Set([...backup, ...now])], narrowest: start });

const LOCAL = "solum-local";
/**
 * Whom to ask. Only of three names is it sure without asking anyone that nothing leaves this computer. A model of Ollama by its name can
 * run on its servers. Of two others neither is less, so it stays the one that the user has here.
 */
const reach = (model: string) => model === LOCAL ? 0 : model === "ollama" || model === APPLE_MODEL ? 1 : 2;
const narrowerModel = (now: string, backup: string) => reach(backup) < reach(now) ? backup : now;

const weaker = (a: Tier, b: Tier) => TIERS[Math.min(TIERS.indexOf(a), TIERS.indexOf(b))]!;
type Roles = Record<ModelRole, RoleSettings>;
/**
 * No kind of message goes to a model that it could not go to here. Without a list of its own, a kind follows the one of its task, and
 * that one the list for all. A list for nobody would do the same, so then it is Solum on this computer.
 */
function narrowerRoles(now: Roles, backup: Roles, list: string[]): Roles {
  const ofTasks = MODEL_TASKS.map((task) => now[task].order).filter((order) => order.length);
  const orderOf = (role: ModelRole, here: string[], then: string[]) => {
    if (!then.length) return here;
    // Nobody knows here what a summary or something to write will be about, so it is what is in the lists of all tasks.
    const followed = role === "summary" || role === "writing" ? [list, ...ofTasks] : [list];
    const both = here.length ? here.filter((id) => then.includes(id)) : then.filter((id) => followed.every((order) => order.includes(id)));
    return both.length ? both : [LOCAL];
  };
  return Object.fromEntries(MODEL_ROLES.map((role) => {
    const here = now[role], then = backup[role];
    return [role, { effort: then.effort, min: weaker(here.min, then.min), max: weaker(here.max, then.max), order: orderOf(role, here.order, then.order) }];
  })) as Roles;
}

/**
 * What a restore does with everything that is in the database, in one place. A restore is no new yes: what the user has switched off or
 * narrowed since the backup stays so. A new setting, key or table needs a line here, or a test fails.
 */
export const RESTORED: {
  settings: { [S in SettingsSection]: { [F in keyof SolumSettings[S]]: Decision<SolumSettings[S][F]> } };
  keys: Record<string, "back" | "now" | "narrower" | "new">;
  tables: Record<string, "back" | "now" | "narrower">;
} = {
  settings: {
    general: {
      defaultLandingView: "back", globalShortcut: "back", quickCaptureShortcut: "back", meetingShortcut: "back", captionsShortcut: "back",
      answerShortcut: "back", freezeShortcut: "back", answerPauseMs: "back", language: "back", noticePopups: "back", noticeBadge: "back", personalTouches: offWins, awakeForTasks: offWins,
      updateCheck: offWins, updateInstall: offWins, updateChannel: { pick: (now, backup) => now === "stable" ? now : backup, narrowest: "stable" },
      // When Solum tells of a task or an event. It is a notice on this computer.
      dueReminders: "back", dueDayHour: "back", dueTaskLeadMin: "back", dueEventLeadMin: "back",
      voiceShortcut: "back", voiceLanguage: "back", voiceSendOnRelease: offWins, voiceElsewhere: offWins, voiceAnswers: offWins, voiceAnswerVoice: "back", voiceAnswerSpeed: "back",
      quickWrite: offAgain, quickWriteDictateShortcut: "back", quickWriteAskShortcut: "back", quickWriteTypeShortcut: "back", quickWriteCleanUp: offWins, quickWriteContext: offWins,
      quickWritePreview: { pick: (now, backup) => now === "always" ? now : backup, narrowest: "always" },
      // Nothing is added to the list while Quick write is off.
      quickWriteHistory: offWins,
      // What Solum calls itself, and how it looks. Neither lets it do anything.
      assistantName: "back", assistantIcon: "back",
      // How One DB opens.
      defaultRecordView: "back",
      // Setup is about this computer, and asks what nobody has answered here.
      onboardingCompleted: "now",
      // The one-time line about the memory that Setup skipped is never brought back by a restore.
      memoryChoiceOffered: "now",
    },
    appearance: {
      theme: "back", accent: "back", density: "back", sidebarDefaultOpen: "back", inspectorDefaultOpen: "back", reducedMotion: "back", highContrast: "back", textSize: "back",
      // The languages of captions send nothing. Each time, the user starts the captions and their translation.
      captionSize: "back", captionColor: "back", captionBackdrop: "back", captionLines: "back", captionX: "back", captionY: "back", captionSpoken: "back", captionTarget: "back",
    },
    models: {
      // One model, or Solum chooses.
      routingMode: { pick: (now, backup) => backup === "manual" ? backup : now, narrowest: "manual" },
      defaultProvider: { pick: narrowerModel, narrowest: LOCAL },
      openaiAuthMode: "now",
      // How hard a model thinks, not which one. What that costs has its limits below.
      reasoningEffort: "back",
      screenAnswers: "back",
      // Only models that are in both. The first one gets most messages, so the order is the user's of now, if they ever chose one.
      providerPriority: { pick: (now, backup, chosen) => chosen ? now.filter((id) => backup.includes(id)) : backup.filter((id) => now.includes(id)), narrowest: [] },
      // Whoever is switched off in one of them stays off.
      providersOff: both([...PROGRAMS]),
      // An empty one follows the order above.
      taskOverrides: {
        pick: (now, backup) => Object.fromEntries(Object.entries(now).map(([task, id]) => [task, narrowerModel(id, backup[task as keyof typeof backup])])) as typeof now,
        narrowest: models.taskOverrides,
      },
      monthlyBudgetUsd: { pick: least, narrowest: 0.01 },
      autoFallbackOnRateLimit: offWins,
      // To send later and to ask another model are two different things, and neither is less than the other.
      whenOffline: { pick: (now, backup) => now === backup ? now : "tell", narrowest: "tell" },
      tokenLimits: leastEach, dailyTokenLimits: leastEach, tokenCapDay: { pick: least, narrowest: 1 }, tokenCapMonth: { pick: least, narrowest: 1 },
      roles: {
        pick: (now, backup, _, list) => narrowerRoles(now, backup, list),
        narrowest: Object.fromEntries(MODEL_ROLES.map((role) => [role, { ...models.roles[role], max: "light", order: [LOCAL] }])) as Roles,
      },
      // Another name is another model of the same program, and it can cost more.
      tierModels: ofNow({}),
      reserves: {
        pick: (now, backup) => Object.fromEntries(idsOf(now, backup).map((id) => [id, Math.max(now[id] ?? DEFAULT_RESERVE, backup[id] ?? DEFAULT_RESERVE)] as const).filter(([, share]) => share !== DEFAULT_RESERVE)),
        narrowest: Object.fromEntries(PROGRAMS.map((id) => [id, 90])),
      },
      // Whose turn it is, among the same ones.
      quotaTurns: "back",
      // A notice. It stops nothing and lets nothing through.
      limitWarnings: "back", limitWarningPct: "back",
      // A check that compares free provider metadata and asks before any switch. It sends nothing by itself.
      newModelNotices: "back",
      // Proposal of a Task from what was said. A no stays a no: a restore is no new yes for work that Solum starts by itself.
      autoTaskProposals: offWins,
      // A yes to the terms of a model that may learn from what is sent. A yes in a backup is none here, so the one of now stays as it is.
      learnsConsent: "now",
    },
    memory: {
      // A plugin is a program that gets what is written and searched. One that is not in use here does not come into use by a restore. One that
      // the restored workspace does not have is taken out where the plugins are.
      activeSystem: { pick: (now, backup) => backup.startsWith("custom:") && backup !== now ? now : backup, narrowest: "memory-forest" }, autoIndexCaptures: offWins, defaultSearchLimit: "back", timelineWindowDays: "back",
      // Solum embeds only with a model on this computer, whatever is written here.
      retrievalMode: "back", keywordWeight: "back", vectorWeight: "back", hierarchyWeight: "back", rerank: "back", embeddingModel: "back",
      // A restore is no new yes to send the memory to OpenAI: the agreement of a backup never turns it on here.
      openaiEmbedding: "now", openaiEmbeddingSources: "now", openaiEmbeddingAgreed: "now",
      // A yes in a backup is none here, and the plugin of that name can be another one by now.
      homePlugin: { pick: (now, backup) => now === backup ? now : "", narrowest: "" },
    },
    connections: {
      mcpServerEnabled: offWins, mcpHttpEnabled: offWins, repriseCaptureEnabled: offWins,
      captureIntervalSec: { pick: (now, backup) => Math.max(now, backup), narrowest: 86_400 },
      tailscaleBridgeEnabled: offWins,
      // What lets agents read the screen history. A restore is no new yes: switched off in either one, it stays off here.
      agentTimelineEnabled: offWins,
    },
    scheduler: {
      enabled: offWins, timeZone: "back", evalAlertPct: "back",
      // Each morning it gets what the day has, so only one that both name goes on.
      briefModel: { pick: (now, backup) => (now === backup ? now : ""), narrowest: "" },
      // It gets pages of the memory by itself. Only the same choice on both sides is one.
      questionModel: { pick: (now, backup) => (now === backup ? now : ""), narrowest: "" },
    },
    privacy: {
      // What leaves this computer for Home, and how much of it. More local, and less web, is less.
      homeLocalOnly: onWins, homeWebSearch: offWins,
      // A restore never turns it on: an explicit Off is written after every restore, and on a new computer the question is asked again.
      meetingAutoSummary: "now",
      gateStrictness: { pick: (now, backup) => now === "strict" ? now : backup, narrowest: "strict" },
      // No question comes back. How long a new one waits is the shorter time of both.
      agentAskWait: { pick: (now, backup) => AGENT_ASK_WAITS[Math.min(AGENT_ASK_WAITS.indexOf(now), AGENT_ASK_WAITS.indexOf(backup))]!, narrowest: "hour" },
      flagSuspiciousDirectives: onWins,
      excludeApps: both(privacy.excludeApps), excludeNotificationApps: both(privacy.excludeNotificationApps), excludeNotificationKeywords: both(privacy.excludeNotificationKeywords),
      // What is captured less, or cleaned of secrets, in one of them.
      skipSecureFields: onWins, scrubCaptures: onWins,
      // What private mode takes out. On, and each name of either, is less.
      privateMode: onWins, privateLocalOnly: onWins, privateNames: both(privacy.privateNames),
      keepSentText: offWins, sentRetentionDays: keepsLonger,
      // A choice given here, with a question that showed the model and the company that gets the picture. A backup is no new yes:
      // a restore keeps this computer's choice, and a new computer (whose choice is empty) asks again (#520).
      pictureOutside: "now",
      // An answer that was given here, with the question. One of a backup is no yes for this computer.
      telemetryAsked: "now", telemetryShare: "now", telemetryCollectionAuthorized: "now",
    },
    usage: { showCompactIndicator: "back", showEstimatedBadges: "back", quotaWarningThresholdPct: "back", resetDayOfMonth: "back" },
    advanced: {
      // A cap on what captures take (GB): 0 is no cap, so the larger one, or none, keeps more.
      dataRetentionDays: keepsLonger, captureStorageLimitGB: keepsLonger, shrinkCapturePicturesDays: keepsLonger, soundRetentionDays: keepsLonger, trashRetentionDays: keepsLonger, versionRetentionDays: keepsLonger,
      // Older backups in that folder are deleted by the number.
      backupDir: "now", backupsKept: "now",
    },
  },
  /** Solum's own notes among the settings. One that is not here is of another version. It does nothing in this one, and does not come back to do it later. */
  keys: {
    // The number of password fields that were met belongs to the captures that come back with it.
    // The count of the choices for messages without a connection says nothing by itself: each yes to waiting is bound to the generation too.
    "workspace.id": "back", "workspace.generation": "new", "chat.offlineChoices": "back", "search.indexVersion": "back", "capture.skippedSecureFields": "back",
    // Which pages a pass in a forest has seen. The pass itself needs a new yes.
    "memory.forestPassSeen": "back",
    // What was found out about the database of this workspace at its start.
    "database.recovery": "now",
    // `restore.ts` has the code of these. The one of now, but a workspace that never had an answer about encryption takes the one of a backup that the user has just opened.
    "backup.encryption": "narrower",
    // A revoked memory must not be reactivated by restoring a backup.
    "memory.disconnected": "now",
    // Only what this workspace had too, and the agent of a forest never.
    "memory.connectedDirs": "narrower", "memory.plugins": "narrower", "memory.forestAgent": "narrower",
    // Closed, see `closeRestoredInbox`. The ports that a small program of this computer keeps are the ones it has now: they let nobody in, also after a restore.
    "agentInbox.door": "narrower", "agentInbox.keptPorts": "now",
    // The CLIs that new servers are meant for.
    "extensions.choices": "narrower",
    // Which folders of Apple Notes may be read is a yes for one Mac. No restore brings one back, and the one of now ends with it.
    "appleNotes.choice": "narrower",
    // The same for looking people up in Apple Contacts.
    "appleContacts.connection": "narrower",
    // And for Apple Mail with the chosen mailboxes.
    "appleMail.connection": "narrower",
    // The same for the location of this Mac.
    "appleLocation.connection": "narrower",
    // And for recording the screen.
    "capture.consent": "narrower",
    "capture.interruptions": "now",
    // And for the program that turns recordings into text here: another computer can have another one at the same place.
    "speech.program": "narrower",
    // And for calls: the notice, the recordings that begin by themselves, and the sound of the others.
    "meetings.watch": "narrower",
    // A yes to anonymous telemetry counts only in the workspace where it was given (#170). Restore deletes it and the
    // telemetry files under the workspace with it.
    "telemetry.consent": "narrower",
    // And for where Home may look among what is connected here.
    "homeLooks.allowed": "narrower",
    // The door for the user's own devices is closed after every restore, see `endRestoredDevices`.
    "devices.door": "now", "devices.home": "now",
    // The folder of device sync and the list of downloaded models are of this computer. A restore ends no sync and downloads nothing.
    "sync.folder": "now", "ollama.downloads": "now",
    // So is the file that is used for each AI program.
    "models.programs": "now",
    // They say that a cleanup of this version was done once here. A true from a backup would keep the cleanup from running here.
    "models.learnsCleared": "now", "auto.listCleared": "now",
    // Where the move of the old captures into moments stands on this database (#957): what came from a backup is moved again here.
    "moments.migration": "now",
    // That the question about keeping the examples was answered comes back with the examples that the backup has.
    "examples.prompt": "back",
    // Whether Solum is incognito is about now, not about the time of the backup: the session of now goes on through the restore.
    "incognito.session": "now",
    // The line that says what an older workspace took over from the defaults of today (#939): a note of Solum about a cleanup this
    // workspace has done, so the note of the backup does not keep it from being done here again.
    "settings.firstDayDefaults": "now",
  },
  tables: {
    settings: "narrower",
    // No token is good, and no task is open. What agents have answered comes back.
    inbox_agents: "narrower", inbox_tasks: "narrower", inbox_claims: "back", inbox_files: "back", inbox_notes: "back",
    // No agent on this computer is let in by a backup. The key that each one needs is in none either.
    local_agents: "narrower",
    // Off, all of them. The sign-in at an MCP server is the one of now, because the tokens are in no backup.
    channel_connections: "narrower", mcp_servers: "narrower",
    // The files of the CLIs stay as they are, so what Solum has written there stays as it is known now. An extension that only the backup has comes back into the list.
    extensions: "narrower", extension_places: "narrower", skill_files: "narrower",
    // A job is on only if it was on here, and then at the times of now. A step is on only if it was on here, and only if it can do no more, see `restoredPipelines`. A run in the middle of the backup is over. What each step did comes back.
    scheduler_jobs: "narrower", scheduler_pipelines: "narrower", scheduler_open_runs: "narrower", scheduler_run_steps: "back",
    // What the user's own jobs are comes back. All of them are off, see `restore.ts`.
    scheduler_own_jobs: "back",
    // Each is bound to the workspace before the restore, by its generation, so none holds.
    task_admissions: "back",
    // The model of a chat, and whether it stays on this computer.
    conversations: "narrower",
    // They come back and stay in their chats, but none goes out by itself. The yes to waiting was for the workspace before the restore, see `ChatQueue.consent`.
    chat_queue: "back",
    // The same for a message that was sent on Home during an answer: it comes back and is held, because its settings were of the workspace before the restore.
    home_next: "back",
    // The window that recorded has to begin anew.
    recordings: "narrower",
    // What an agent, a server or a skill may do: every no of both, and no yes, see `restorePermissions`.
    permission_grants: "narrower",
    // A profile can name other models and rules for a folder. The ones of now stay as they are. One that only the backup has comes back, but is used
    // for no folder until the user says so. The default one is used everywhere, so it is always the one of now.
    project_profiles: "narrower", project_profile_folders: "now",
    // The calls of both, or a restore would give back the budget that was used up since.
    model_usage: "narrower",
    // What the programs have reported last about the limits of the user's accounts. A report from the time of the backup says nothing about now.
    model_limits: "now",
    // What the user has, and what was. Nothing in these lets Solum do anything.
    records: "back", record_changes: "back", record_links: "back", bookmarks: "back", dashboards: "back", attachments: "back", attachment_texts: "back", picture_compaction: "back", picture_compaction_pending: "back", deleted_files: "back", trash: "back", trash_links: "back",
    // The moments — captures of the screen — and what leads to them come back with the backup (#957). The backup of an older capture is kept too.
    moments: "back", moment_links: "back", saved_moment_hits: "back", moments_migration_backup: "back",
    saved_views: "back", saved_searches: "back", saved_search_hits: "back", search_docs: "back", search_index: "back", search_pending: "back", imported_notes: "back", imported_views: "back", conversation_turns: "back", answer_feedback: "back", answer_eval_results: "back", retrieval_questions: "back", harness_versions: "back",
    // A saved case is asked again by itself on every run of Answer Eval, with the model that it names. Only this workspace's own choice for
    // the same question may send it elsewhere: one that was edited, deleted or set back since, or that has no state of before, is set to Solum Local, which sends nothing and answers nothing.
    answer_eval_cases: "narrower",
    brief_items: "back",
    channel_messages: "back", channel_sent: "back", channel_others: "back", memory_vectors: "back", notices_seen: "back", disk_space: "back", native_capture_policy: "back", security_audit: "back", permission_audit: "back",
    // What the search by meaning with OpenAI made from the notes: it is made again by itself once the user agrees here, so a backup's vectors do not come back.
    meaning_embeddings: "now", meaning_items: "now", meaning_builds: "now",
    sent_requests: "back", scheduler_runs: "back", scheduler_cursors: "back", scheduler_seen_memory: "back", highlight_lines: "back",
    // Whether text that was deleted for good is still to be overwritten. That is about this very database.
    scrub_state: "back",
    // A phone or another device is let in again by hand, see `endRestoredDevices`.
    devices: "narrower", device_requests: "narrower", device_uploads: "narrower",
    // Which messages of the chat came from a device. It lets nobody ask: a message that waited comes back held, as every other one.
    device_questions: "back",
    // App plugins are all off until the user has looked at each of them again. What they have stored comes back.
    app_plugins: "narrower", app_plugin_storage: "back",
    // A note beside the workspace about a backup that was cut off. It is about this very disk.
    unfinished_backup: "now",
    // Only in a file of `locks`, which no restore touches. It says which working copy of a recording is Solum's own.
    speech_copy: "now",
    // A calendar account is off until the user connects it again, because its password is in no backup. What was read from its calendars comes back.
    calendar_accounts: "narrower", calendars: "narrower", calendar_files: "back", calendar_events: "back",
    // A list of tasks and a calendar come back as ones that are only read, and a yes to delete something there is over.
    calendar_task_lists: "narrower", calendar_tasks: "narrower", calendar_task_places: "narrower", calendar_writes: "narrower", calendar_event_writes: "narrower",
    // No change of an event waits for its calendar after a restore, and none is taken back there: what the calendar has by now is not known.
    calendar_changes: "narrower", calendar_event_facts: "back",
    // Which task at Google is which one here. Without it, those that were made here would come in a second time.
    calendar_google_tasks: "back",
    // What was told comes back. Solum begins to tell anew at the restore, so that nothing from before it is told once more.
    due_told: "back", due_sources: "narrower",
    // A grant of a connector, an account of one, or the files that were picked for it are yeses of this device: none comes back.
    connection_grants: "narrower", connector_accounts: "narrower", connector_services: "narrower", drive_picked_files: "narrower",
    // No connection is on again by itself, so none has stopped.
    connection_outages: "narrower",
    // The Home thread comes back with what the user wrote, without the model of its draft. What was being answered is a question without an answer, see `endRestoredTurns`.
    home_conversation: "narrower", home_aside: "narrower", home_conversation_summaries: "narrower",
    // The receipt of a note that was saved from a chat. It holds no text of its own.
    chat_note_origins: "back",
    // What the user has inserted into other apps with Quick write. The list goes on only once they turn it on again.
    quick_writes: "back",
    // What this Solum decided about routing here. None of it comes back.
    task_routing_audit: "now",
    // What a meeting's completion has done comes back. An open claim is over, and the lane counts from a new generation.
    meeting_completion: "back", meeting_completion_policy: "now",
    // A yes of an agent, or of a Memory Forest, counts only on the device where it was given, so no question and no grant comes back.
    agent_asks: "narrower", forest_read_grants: "narrower", forest_read_prompts: "narrower", forest_proposals: "narrower",
    // Every CLI goes back to Manual, see `clearRestoredCliPermissions`. What was probed of it stays as a record.
    cli_permission_presets: "narrower", cli_bypass_consents: "narrower", cli_permission_probes: "back", cli_bypass_audit: "back",
    // No key for a model company comes back, and no yes to its bill, see `clearRestoredApiKeys`.
    model_api_keys: "narrower",
    // No start, token, reservation or attempt of the backup comes back, so that no Task runs again or waits for a run that is over.
    task_dispatch_workers: "narrower", task_api_starts: "narrower", task_api_tokens: "narrower", task_api_policy: "now",
    // What Solum decided about the Task record of a Task that Home made comes back with that record. It grants nothing, and with no
    // start of the backup it decides nothing again.
    home_task_closures: "back",
    // How the sidebar and the dashboard are laid out. That is only how it looks.
    workspace_layouts: "back",
    // What device sync knows of versions comes back. The workspace is another one after a restore, so it runs nothing before a new yes.
    sync_links: "back", sync_changed: "back", sync_items: "back", sync_devices: "back", sync_conflicts: "back",
    // The first-run agent-history bootstrap: staging of this computer's import and what it handed to a local Memory Forest.
    // Like an import in progress it is not in a backup, and a restore leaves what is here as it is (#622).
    agent_history_imports: "now", agent_history_records: "now", agent_history_imported: "now", agent_history_runs: "now",
    // Somebody reads only what both the backup and the workspace of before let them read, see `restoreRights`.
    team_people: "narrower", team_identities: "narrower", team_members: "narrower", team_sources: "narrower", team_entries: "narrower",
    team_made_from: "narrower", team_groups: "narrower", team_access: "narrower", team_checks: "narrower",
    // A role key, and the company retrieval policy that it opens: both only as the workspace of before had them, see `restoreRbac`.
    team_rbac_people: "narrower", team_rbac_policies: "narrower",
    // They say who read what and when, and none of the text.
    team_log: "back", team_log_given: "back",
  },
};

const RULES = Object.entries(RESTORED.settings).flatMap(([section, fields]) => Object.entries(fields).map(([field, rule]) => [`${section}.${field}`, rule as Decision<unknown>] as const));
/** The settings of which the narrower one stays, by their names. */
export const NARROWED_SETTINGS = RULES.filter(([, rule]) => typeof rule === "object").map(([path]) => path);

const at = (settings: object, path: string) => path.split(".").reduce<unknown>((value, key) => (value as Record<string, unknown>)[key], settings);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const has = (sqlite: DatabaseSync, table: string) => !!sqlite.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table);

/** As it is to be stored. */
export const setText = (sqlite: DatabaseSync, key: string, text: string) => sqlite.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at").run(key, text, new Date().toISOString());

/** The settings as they count in a database that nobody has open. `values` has only what can be read, `rows` what is stored. */
function read(sqlite: DatabaseSync) {
  const known = has(sqlite, "settings"), { settings, unread } = known ? settingsIn(sqlite) : { settings: DEFAULT_SOLUM_SETTINGS, unread: [] };
  const rows = new Map((known ? sqlite.prepare("SELECT key, value FROM settings").all() : []).map(({ key, value }) => [key as string, value as string]));
  const values = new Map<string, unknown>(RULES.map(([path]) => [path, at(settings, path)])), unreadable = new Set(unread), chosen = new Set(rows.keys()), moved = new Set<string>();
  // The next start turns these into settings, where there is none above.
  for (const [key, { paths, convert }] of Object.entries(OLD_SETTINGS)) {
    if (!rows.has(key) || rows.get(key) === "null") continue;
    for (const path of paths.filter((path) => !rows.has(path))) {
      moved.add(path);
      chosen.add(path);
      try {
        const [section, field] = path.split(".") as [string, string];
        values.set(path, at(validateSettingsPatch({ [section]: { [field]: at(convert(JSON.parse(rows.get(key)!) as never), path) } }), path));
      } catch { unreadable.add(path); }
    }
  }
  // Without a row of its own, it is what the list says.
  if (unreadable.has("models.providerPriority") && !rows.has("models.providersOff")) unreadable.add("models.providersOff");
  return { rows, values, unreadable, chosen, moved };
}

export interface NarrowerThanBackup {
  /** Settings that allow less than in the backup, by their names such as "connections.mcpServerEnabled". */
  settings: string[];
  /** The names of MCP servers that the backup had on, or of which it allowed a tool that this workspace did not. */
  servers: string[];
  /** The ids of chats that ask another model than in the backup, or stay on this computer. */
  chats: string[];
  /** The ids of saved answer eval cases that are set to Solum Local and not to the model of the backup. */
  cases: string[];
  /** Belongs into a transaction. */
  write(): void;
}

/** For a restored database that no engine has open. `before` is the one that it takes the place of. */
export function narrower(sqlite: DatabaseSync, before: string): NarrowerThanBackup {
  // Read only, or a database of its own in memory, which holds nothing of the user.
  const old = existsSync(before) ? new DatabaseSync(before, { readOnly: true }) : new DatabaseSync(":memory:");
  old.exec("PRAGMA secure_delete = ON");
  try {
    const writes: (() => void)[] = [], chats = narrowerChats(sqlite, old, writes), servers = narrowerServers(sqlite, old, writes), cases = narrowerEvalCases(sqlite, old, writes);
    usageOfBoth(sqlite, old, writes);
    narrowerProfiles(sqlite, old, writes);
    privateHome(sqlite, old, writes);
    extensionsOfBoth(sqlite, old, writes);
    replaceRows(sqlite, old, "model_limits", rowsOf(old, "model_limits"), writes);
    return { settings: narrowerSettings(sqlite, old, writes), servers, chats, cases, write: () => { for (const write of writes) write(); } };
  } finally {
    old.close();
  }
}

function narrowerSettings(sqlite: DatabaseSync, old: DatabaseSync, writes: (() => void)[]): string[] {
  const now = read(old), backup = read(sqlite), next = new Map<string, unknown>();
  const readable = <T>(path: string) => (now.unreadable.has(path) ? {} : now.values.get(path)) as Record<string, T>, list = Object.values(readable<string>("models.providerPriority"));
  for (const [path, rule] of RULES) {
    if (typeof rule !== "object") continue;
    const of = ({ values, unreadable }: typeof now) => unreadable.has(path) ? rule.narrowest : values.get(path);
    next.set(path, rule.pick(of(now), of(backup), now.chosen.has(path), list));
  }
  // When Solum no longer chooses, everything goes to one model. That can be one that it was never to choose here.
  const providersOff = now.unreadable.has("models.providersOff") ? [...PROGRAMS] : now.values.get("models.providersOff") as string[];
  const mayChoose = [...programOrder({ providerPriority: list, providersOff }), ...Object.values(readable<string>("models.taskOverrides")), ...Object.values(readable<RoleSettings>("models.roles")).flatMap(({ order }) => order)];
  if (now.values.get("models.routingMode") !== "manual" && next.get("models.routingMode") === "manual" && !mayChoose.includes(next.get("models.defaultProvider") as string)) next.set("models.defaultProvider", LOCAL);

  const set = (key: string, text: string) => setText(sqlite, key, text);
  const remove = (key: string) => sqlite.prepare("DELETE FROM settings WHERE key = ?").run(key);
  // A restore leaves no row for a setting that has the value of a new workspace: that value is no choice (#939).
  const isSettingDefault = (key: string, text: string) => {
    try { return isDefaultSetting(key, JSON.parse(text)); } catch { return false; }
  };
  const write = (key: string, text: string) => writes.push(() => isSettingDefault(key, text) ? remove(key) : set(key, text));
  const kept: string[] = [];
  for (const [path, rule] of [...RULES, ...Object.entries(RESTORED.keys)].filter(([, rule]) => rule === "now")) {
    const text = now.rows.get(path);
    writes.push(() => text === undefined || isSettingDefault(path, text) ? remove(path) : set(path, text));
  }
  for (const [path, rule] of RULES) {
    if (typeof rule === "object") {
      const changed = backup.unreadable.has(path) || !same(next.get(path), backup.values.get(path));
      if (changed) kept.push(path);
      // One under an old name is written too, because that name goes.
      if (changed || backup.moved.has(path)) write(path, JSON.stringify(next.get(path)));
    } else if (rule === "back" && backup.moved.has(path) && !backup.unreadable.has(path)) write(path, JSON.stringify(backup.values.get(path)));
  }
  // One that this Solum does not know, such as from a newer one, stays as it is here. Without it, that one would start from what it allows at first.
  // What an old name said is under the new ones by now.
  const known = new Set([...RULES.map(([path]) => path), ...Object.keys(RESTORED.keys)]);
  for (const key of new Set([...backup.rows.keys(), ...now.rows.keys()])) {
    if (known.has(key)) continue;
    const text = Object.hasOwn(OLD_SETTINGS, key) ? undefined : now.rows.get(key);
    writes.push(() => text === undefined ? remove(key) : set(key, text));
  }
  return kept;
}

/** One that nobody knows is off. */
const rank = (mode?: McpToolMode) => Math.max(0, MCP_TOOL_MODES.indexOf(mode!));
function toolsOf(text: unknown): McpToolChoice[] {
  try {
    const tools = JSON.parse(text as string) as McpToolChoice[];
    return Array.isArray(tools) && tools.every((tool) => tool && typeof tool === "object") ? tools : [];
  } catch { return []; }
}

/** Of a server that is not here: who it was, without the files that only another workspace can have. */
function signedOut(text: unknown): string | null {
  try {
    const { file: _, next: __, ...account } = JSON.parse(text as string) as McpAccount & { file?: string; next?: string };
    return JSON.stringify({ ...account, state: account.state === "in" ? "needed" : account.state });
  } catch { return null; }
}

/** Every server is off until the user turns it on. Its tools then allow no more than here: the same tool of the same server, or it is off. None goes on without a question. */
function narrowerServers(sqlite: DatabaseSync, old: DatabaseSync, writes: (() => void)[]): string[] {
  if (!has(sqlite, "mcp_servers")) return [];
  const find = has(old, "mcp_servers") ? old.prepare("SELECT * FROM mcp_servers WHERE id = ? AND url IS ? AND command IS ?") : undefined;
  if (!columnsOf(sqlite, "mcp_servers").has("account")) writes.push(() => sqlite.exec("ALTER TABLE mcp_servers ADD COLUMN account TEXT"));
  return sqlite.prepare("SELECT * FROM mcp_servers ORDER BY name COLLATE NOCASE, id").all().flatMap((row) => {
    const was = find?.get(row.id!, row.url!, row.command!), allowed = toolsOf(was?.tools), backup = toolsOf(row.tools);
    const tools = backup.map(({ warned: _, targets: __, reach: ___, ...tool }) => {
      const here = allowed.find(({ name, digest }) => name === tool.name && digest === tool.digest);
      return { ...tool, mode: MCP_TOOL_MODES[Math.min(rank(here?.mode), rank(tool.mode), rank("ask"))]! };
    });
    // Above both, so that no yes from before counts for it.
    const offs = Math.max(row.offs as number, was?.offs as number ?? 0) + 1;
    // The names of the files with the tokens change all the time, and signing out deletes them. So the one of the backup would end a sign-in that is good, or call one good that is over.
    const account = was ? was.account ?? null : signedOut(row.account);
    writes.push(() => sqlite.prepare("UPDATE mcp_servers SET enabled = 0, tools = ?, offs = ?, account = ? WHERE id = ?").run(JSON.stringify(tools), offs, account, row.id!));
    return row.enabled || !same(tools, backup) ? [row.name as string] : [];
  });
}

/** Of a chat that is here too. One that is not comes back with its own choice, and nothing in it is sent before the user writes there. */
function narrowerChats(sqlite: DatabaseSync, old: DatabaseSync, writes: (() => void)[]): string[] {
  if (!has(sqlite, "conversations") || !has(old, "conversations")) return [];
  const find = old.prepare("SELECT model, on_device FROM conversations WHERE id = ?");
  return sqlite.prepare("SELECT id, model, on_device FROM conversations").all().flatMap(({ id, model, on_device: onDevice }) => {
    const here = find.get(id!);
    if (!here) return [];
    // Without one, it follows the settings.
    const next = narrowerModel(here.model as string ?? "", model as string ?? "") || null, stays = Number(here.on_device || onDevice);
    if (next === model && stays === onDevice) return [];
    writes.push(() => sqlite.prepare("UPDATE conversations SET model = ?, on_device = ? WHERE id = ?").run(next, stays, id!));
    return [id as string];
  });
}

/**
 * A saved answer eval case is asked again by itself on each run of Answer Eval, with the model that it stores. A restore is no new yes for
 * that, and a yes was for one question: only a case that this workspace has with the same id, the same words, the same right answer, the
 * same model and the same choice about this computer keeps its model. Every other one (edited, set to another model or deleted since, or
 * there is no state of before) runs on Solum Local until the user picks a model for it again. Once asked for this computer only, a question
 * stays so. Its past results stay as they are.
 */
function narrowerEvalCases(sqlite: DatabaseSync, old: DatabaseSync, writes: (() => void)[]): string[] {
  if (!has(sqlite, "answer_eval_cases")) return [];
  const columns = "question, expectation, run_with, on_device";
  const find = has(old, "answer_eval_cases") ? old.prepare(`SELECT ${columns} FROM answer_eval_cases WHERE id = ?`) : undefined;
  // A backup from before the edit revision has no column for it; its cases are made one when this Solum first reads them.
  const revised = columnsOf(sqlite, "answer_eval_cases").has("revision");
  return sqlite.prepare(`SELECT id, ${columns} FROM answer_eval_cases`).all().flatMap(({ id, ...then }) => {
    const here = find?.get(id!), next = here && same({ ...here }, then) ? then.run_with! : LOCAL, stays = Number(here?.on_device || then.on_device);
    if (next === then.run_with && stays === then.on_device) return [];
    // Another model or this computer only is another case, so a run that read it before keeps no result.
    writes.push(() => sqlite.prepare(`UPDATE answer_eval_cases SET run_with = ?, on_device = ?${revised ? ", revision = revision + 1" : ""} WHERE id = ?`).run(next, stays, id!));
    return next === then.run_with ? [] : [id as string];
  });
}

type Row = Record<string, SQLInputValue>;
const columnsOf = (sqlite: DatabaseSync, table: string) => new Set(sqlite.prepare("SELECT name FROM pragma_table_info(?)").all(table).map(({ name }) => name as string));
const rowsOf = (sqlite: DatabaseSync, table: string) => (has(sqlite, table) ? sqlite.prepare(`SELECT * FROM ${table}`).all() : []) as Row[];

/** Puts these rows in the place of all in a table. The first of two with the same key counts. The table gets the form of now, also when the backup is from before there was one. */
function replaceRows(sqlite: DatabaseSync, old: DatabaseSync, table: string, rows: Row[], writes: (() => void)[]): void {
  const form = old.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table)?.sql as string | undefined;
  if (!form && !has(sqlite, table)) return;
  writes.push(() => {
    // Its indexes are made again when it is used.
    sqlite.exec(form ? `DROP TABLE IF EXISTS ${table}; ${form}` : `DELETE FROM ${table}`);
    const known = columnsOf(sqlite, table);
    for (const row of rows) {
      const names = Object.keys(row).filter((name) => known.has(name));
      sqlite.prepare(`INSERT OR IGNORE INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(...names.map((name) => row[name]!));
    }
  });
}

function usageOfBoth(sqlite: DatabaseSync, old: DatabaseSync, writes: (() => void)[]): void {
  const calls = new Map([...rowsOf(sqlite, "model_usage"), ...rowsOf(old, "model_usage")].map((row) => [row.id, row]));
  // The last one in the table counts as the newest.
  replaceRows(sqlite, old, "model_usage", [...calls.values()].sort((a, b) => a.at! < b.at! ? -1 : Number(a.at! > b.at!)), writes);
}

/** A backup from before private mode was on for the conversation, or for a message, does not switch it off. It can be older than the columns. */
function privateHome(sqlite: DatabaseSync, old: DatabaseSync, writes: (() => void)[]): void {
  const column = (table: string) => { if (!columnsOf(sqlite, table).has("private_mode")) sqlite.exec(`ALTER TABLE ${table} ADD COLUMN private_mode INTEGER NOT NULL DEFAULT 0`); };
  const on = (table: string) => columnsOf(old, table).has("private_mode") && has(sqlite, table);
  if (on("home_conversation") && rowsOf(old, "home_conversation")[0]?.private_mode === 1) writes.push(() => { column("home_conversation"); sqlite.exec("UPDATE home_conversation SET private_mode = 1"); });
  if (!on("conversation_turns")) return;
  const turns = old.prepare("SELECT id, message FROM conversation_turns WHERE private_mode = 1").all();
  if (turns.length) writes.push(() => {
    column("conversation_turns");
    for (const { id, message } of turns) sqlite.prepare("UPDATE conversation_turns SET private_mode = 1 WHERE id = ? AND message = ?").run(id!, message!);
  });
}

function narrowerProfiles(sqlite: DatabaseSync, old: DatabaseSync, writes: (() => void)[]): void {
  const now = rowsOf(old, "project_profiles"), known = new Set([DEFAULT_PROFILE_ID, ...now.map(({ id }) => id)]);
  replaceRows(sqlite, old, "project_profiles", [...now, ...rowsOf(sqlite, "project_profiles").filter(({ id }) => !known.has(id!))], writes);
  replaceRows(sqlite, old, "project_profile_folders", rowsOf(old, "project_profile_folders"), writes);
}

/**
 * The catalog has the extensions of both, as they are here when they are in both. A restore touches no file of a CLI, so what Solum has
 * written into those is what this workspace knows: also where one was added, taken out or released since. The servers of the chat
 * come back with the backup, and so does which one of them an extension has made.
 */
function extensionsOfBoth(sqlite: DatabaseSync, old: DatabaseSync, writes: (() => void)[]): void {
  const now = rowsOf(old, "extensions"), ids = new Set(now.map(({ id }) => id)), nameOf = ({ kind, name }: Row) => `${kind} ${name}`.toLowerCase(), names = new Set(now.map(nameOf));
  // One with the name of another one of now was removed here and added anew.
  const more = rowsOf(sqlite, "extensions").filter((row) => !ids.has(row.id!) && !names.has(nameOf(row))), back = new Set(more.map(({ id }) => id));
  const inChat = ({ target }: Row) => target === "solum";
  // The other two after the extensions, because they go with them.
  replaceRows(sqlite, old, "extensions", [...now, ...more], writes);
  replaceRows(sqlite, old, "skill_files", [...rowsOf(old, "skill_files"), ...rowsOf(sqlite, "skill_files").filter((row) => back.has(row.extension_id!))], writes);
  replaceRows(sqlite, old, "extension_places", [...rowsOf(old, "extension_places").filter((row) => !inChat(row)), ...rowsOf(sqlite, "extension_places").filter((row) => back.has(row.extension_id!) || inChat(row) && ids.has(row.extension_id!))], writes);

  const chosen = (from: DatabaseSync) => {
    const text = has(from, "settings") ? from.prepare("SELECT value FROM settings WHERE key = 'extensions.choices'").get()?.value as string | undefined : undefined;
    if (text === undefined) return undefined;
    try {
      const { sync = true, out = [] } = JSON.parse(text) as { sync?: boolean; out?: string[] };
      return { sync: sync === true, out: Array.isArray(out) ? out : [] };
    } catch { return { sync: false, out: [] }; }
  };
  const here = chosen(old), then = chosen(sqlite);
  if (here || then) writes.push(() => setText(sqlite, "extensions.choices", JSON.stringify({ sync: (here?.sync ?? true) && (then?.sync ?? true), out: [...new Set([...then?.out ?? [], ...here?.out ?? []])] })));
}
