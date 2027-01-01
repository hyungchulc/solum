import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { McpServers } from "../adapters/mcpServers.js";
import { Calendars } from "../calendar/calendars.js";
import { DEFAULT_EXCLUSION_RULES } from "../security/ingestFilter.js";
import { AgentInbox } from "../adapters/agentInbox.js";
import { LocalAgents } from "../adapters/localAgents.js";
import { Devices } from "../adapters/devices.js";
import { AppPlugins } from "../appPlugins/appPlugins.js";
import { installHomeConversationSchema } from "../db/homeConversationSchema.js";
import { installHomeContinuitySchema } from "../models/homeContinuity.js";
import { Conversations } from "../db/conversations.js";
import { DiskSpace } from "../db/diskSpace.js";
import { OneDb } from "../db/oneDb.js";
import { setPartOf } from "../db/recordLinks.js";
import { RecordSearch } from "../db/recordSearch.js";
import { RecordTrash } from "../db/recordTrash.js";
import { FolderSync } from "../sync/folderSync.js";
import { SavedViews } from "../db/savedViews.js";
import { chooseSpeechProgram } from "../models/speechProgram.js";
import { AUDIO, Recordings } from "../meetings/recordings.js";
import { withSummary, withTranscript } from "../meetings/transcript.js";
import { MemoryHub } from "../memory/memoryHub.js";
import { ForestReadGrants } from "../memory/forestGrants.js";
import { ForestProposals } from "../memory/forestProposals.js";
import { ConnectorStore } from "../connectors/connectorStore.js";
import { PickedDriveFiles } from "../connectors/pickedDriveFiles.js";
import { ConnectionGrants } from "../connectors/connectionGrants.js";
import { CliPermissionStore } from "../models/cliPermissionStore.js";
import { VectorIndex } from "../memory/vectors.js";
import { MeaningIndex } from "../memory/meaningSearch.js";
import { Harness } from "../models/harness.js";
import { ProjectProfileStore } from "../profiles/projectProfiles.js";
import { PermissionStore } from "../security/permissions.js";
import { SentLog } from "../models/sentLog.js";
import { QuickWriteHistory } from "../capture/quickWriteModel.js";
import { UsageLog } from "../models/usage.js";
import { Notices } from "../notices.js";
import { NativeCaptureWriter } from "../reprise/nativeCaptureWriter.js";
import { CapturePictures } from "../timeline/pictureStorage.js";
import { SchedulerEngine } from "../scheduler/scheduler.js";
import { TaskDispatch } from "../scheduler/taskDispatch.js";
import { installTaskLifecycleSchema } from "../scheduler/taskLifecycleSchema.js";
import { TaskAdmissions } from "../scheduler/taskAdmission.js";
import { HomeTaskClosures } from "../scheduler/homeTaskClose.js";
import { TaskRoutingStore } from "../db/taskRoutingStore.js";
import { WorkspaceLayoutStore } from "../settings/layoutStore.js";
import { Extensions } from "../extensions/extensions.js";
import { Skills } from "../extensions/skills.js";
import { SkillSources } from "../extensions/skillSources.js";
import { AnswerEvalCases } from "../models/answerEvalCases.js";
import { AnswerFeedbackStore } from "../models/answerFeedback.js";
import { LimitLog } from "../models/limits.js";
import { ApiKeys } from "../models/apiKeys.js";
import { createBackup } from "../backup/backup.js";
import { encryptBackups } from "../backup/encryption.js";
import { workspaceKey } from "../db/workspaceKey.js";
import { updateSettings } from "../settings/settings.js";
import { Team } from "../team/team.js";
import { exportAll, planExport, type ExportOptions, type ExportSummary } from "./exportAll.js";
import { AgentAsks } from "../security/agentAsks.js";
import { decided, EXPORTED, isInternal, LEFT_SETTINGS, LEFT_TABLES, OTHER_SETTINGS, SETTINGS_TABLE } from "./exportTables.js";
import { previewImport } from "./importNotes.js";
import { MadeWidgets } from "../widgets/store.js";

let base: string, workspace: string, folder: string, db: OneDb, hub: MemoryHub;
beforeEach(async () => {
  // On a Mac the temporary folder is behind a link.
  base = realpathSync(mkdtempSync(join(tmpdir(), "solum 내보내기 ")));
  workspace = join(base, "작업 공간");
  folder = join(base, "외장 disk");
  mkdirSync(folder);
  db = new OneDb({ workspaceDir: workspace });
  hub = new MemoryHub(workspace);
  await hub.init();
});
afterEach(() => {
  try { db.close(); } catch { /* Closed by the test. */ }
  rmSync(base, { recursive: true, force: true });
});

const run = (options: Partial<ExportOptions> = {}) => exportAll(db, { folder, ...options });
const text = (out: ExportSummary, path: string) => readFileSync(join(out.folder, path), "utf8");
const json = <T = any>(out: ExportSummary, path: string) => JSON.parse(text(out, path)) as T;
const files = (root: string, prefix = ""): string[] => readdirSync(join(root, prefix), { withFileTypes: true })
  .flatMap((entry) => (entry.isDirectory() ? files(root, `${prefix}${entry.name}/`) : [prefix + entry.name])).sort();
const note = (id: string, body = "", type: "note" | "event" | "capture" = "note", properties = {}) => db.createRecord({ id, type, title: `Title ${id}`, body, properties, provenance: "user_direct" });
const attach = (recordId: string | undefined, name: string, bytes = name) => db.addAttachment({ name, bytes: Buffer.from(bytes), ...(recordId && { recordId }) });
const put = (path: string, content: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, content); };
/** Makes every table that Solum has. */
async function everything() {
  new ForestReadGrants(db).requestPrompt("pickle");
  void new ForestProposals(db);
  void new ConnectorStore(db);
  void new PickedDriveFiles(db);
  void new ConnectionGrants(db);
  void new CliPermissionStore(db);
  void new TaskRoutingStore(db);
  void new WorkspaceLayoutStore(db);
  void new DiskSpace(db);
  // Its table comes with the first entry.
  const written = new QuickWriteHistory(db); written.add({ kind: "write", app: "Invented", request: "", result: "invented" }); written.clear();
  await new SchedulerEngine(db).init();
  new Notices(db, hub); new VectorIndex(db, async () => []); new MeaningIndex(db, { embed: async () => ({ vectors: [] }) }); new NativeCaptureWriter(db, () => true); new CapturePictures(db);
  new AgentInbox(db); new LocalAgents(db); new Devices(db); new AppPlugins(db); new AnswerFeedbackStore(db); new AnswerEvalCases(db); new LimitLog(db); new ApiKeys(db); new FolderSync(db); new TaskAdmissions(db); new TaskDispatch(db); installTaskLifecycleSchema(db); new HomeTaskClosures(db); new Calendars(db, () => DEFAULT_EXCLUSION_RULES); Team.setUp(db, hub);
  const extensions = new Extensions(db, { home: workspace, env: {} }, () => ({ list: () => [], add: async () => { throw new Error("not used"); }, remove: async () => false }));
  new Skills(db, { home: workspace, env: {} }, new SkillSources(workspace), () => extensions.choices());
  const chats=new Conversations(db); installHomeConversationSchema(db); installHomeContinuitySchema(db);
  return {
    chats, usage: new UsageLog(db), sent: new SentLog(db), rules: new Harness(db), views: new SavedViews(db), search: new RecordSearch(db), servers: new McpServers(db),
    profiles: new ProjectProfileStore(db), permissions: new PermissionStore(db), asks: new AgentAsks(db),
  };
}
const turn = (message: string, reply: string, more = {}) => ({ message, reply, modelUsed: "claude", onDevice: false, context: [], files: [], ...more });

it("has the widgets of the user's own with their wish, version and size", async () => {
  new MadeWidgets(db).add({ wish: "how long to the holidays", widget: { version: 1, title: "Holidays", size: "small", parts: [{ kind: "countdown", to: "2030-07-01" }] } });
  expect(json(await run(), "data/dashboards.json")).toMatchObject([{ title: "Holidays", prompt: "how long to the holidays", version: 1, size: "small", widgets: [{ kind: "countdown", to: "2030-07-01" }] }]);
});

describe("what somebody has decided about", () => {
  it("is every table and every column of the database", async () => {
    await everything();
    const tables = db.sqlite.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(({ name }) => name as string).filter((name) => !isInternal(name));
    const known = [...Object.keys(EXPORTED), ...LEFT_TABLES, SETTINGS_TABLE];
    // A new table or column fails here. Decide whether an export of everything has it: transfer/exportTables.ts.
    expect(tables.sort()).toEqual(known.sort());
    for (const [table, kept] of Object.entries(EXPORTED)) {
      const columns = db.sqlite.prepare("SELECT name FROM pragma_table_info(?)").all(table).map(({ name }) => name as string);
      expect([table, columns.sort()]).toEqual([table, [...decided(kept)].sort()]);
    }
    // Also one that only a part of Solum makes that is not started above.
    const sources = [join(import.meta.dirname, ".."), join(import.meta.dirname, "../../../daemon/src")]
      .flatMap((root) => files(root).filter((path) => path.endsWith(".ts") && !/\.test\.ts$|testVault/.test(path)).map((path) => readFileSync(join(root, path), "utf8")));
    const made = sources.flatMap((source) => [...source.matchAll(/CREATE (?:VIRTUAL )?TABLE (?:IF NOT EXISTS )?([a-z_]+)/g)].map((found) => found[1]!));
    // solum_keyring_lock is in a lock database of its own beside a keyring index, and unfinished_backup and speech_copy each in one in `locks`. None is in One DB.
    expect([...new Set(made)].filter((name) => name !== "solum_keyring_lock" && name !== "unfinished_backup" && name !== "speech_copy").sort()).toEqual(known.sort());
  });

  it("exports completed chats without unsent draft, active admission or regenerated summary", async()=>{
    const {chats}=await everything();
    const chat=chats.add(undefined,turn("completed fixture question","completed fixture answer"))!;
    db.sqlite.prepare("UPDATE home_conversation SET conversation_id=?,draft='UNSENT-FIXTURE-PRIVATE',active_message='ACTIVE-FIXTURE-PRIVATE',active_id='CLAIM-FIXTURE-PRIVATE'").run(chat.id);
    const out=await run();
    expect(out.unknown).toEqual([]);
    const exported=files(out.folder).map(path=>text(out,path)).join("\n");
    expect(exported).toContain("completed fixture question");
    expect(exported).toContain("completed fixture answer");
    for(const omitted of ["UNSENT-FIXTURE-PRIVATE","ACTIVE-FIXTURE-PRIVATE","CLAIM-FIXTURE-PRIVATE"])expect(exported).not.toContain(omitted);
    expect(json(out,"manifest.json").notIncluded).toContain("The unsent assistant draft and active admission state; completed chat turns are included.");
  });

  // A passphrase takes about a second, as in encryption.test.ts, and more when the computer is busy.
  it("is every row of the settings that is no setting", async () => {
    await everything();
    await createBackup(db, join(folder, "backups"));
    await encryptBackups(db, "correct horse battery staple", null);
    workspaceKey(db);
    db.setSetting("memory.disconnected", true); db.setSetting("memory.connectedDirs", {}); db.setSetting("memory.plugins", {}); db.setSetting("memory.forestAgent", null); db.setSetting("memory.forestPassSeen", {}); db.setSetting("capture.skippedSecureFields", 2); db.setSetting("capture.interruptions", []);
    db.setSetting("extensions.choices", { sync: true, out: [] }); db.setSetting("agentInbox.door", { enabled: false, port: 47823, url: "" }); db.setSetting("agentInbox.keptPorts", []); db.setSetting("devices.door", { enabled: false }); db.setSetting("devices.home", { on: false, key: "k", salt: "s", networks: [] }); db.setSetting("sync.folder", null);
    db.setSetting("database.recovery", { at: "2030-01-01T00:00:00.000Z", outcome: "empty" });
    db.setSetting("incognito.session", { id: "s", since: "2030-01-01T00:00:00.000Z", reads: true });
    db.setSetting("auto.listCleared", true); db.setSetting("models.learnsCleared", true); db.setSetting("examples.prompt", true); db.setSetting("settings.firstDayDefaults", { at: "2030-01-01T00:00:00.000Z", adopted: [], offers: [], seen: true });
    db.setSetting("ollama.downloads", []); db.setSetting("models.programs", {});
    db.setSetting("appleNotes.choice", { state: "allowed", at: "2030-01-01T00:00:00.000Z", chosen: [] });
    db.setSetting("appleContacts.connection", { on: true, state: "allowed", at: "2030-01-01T00:00:00.000Z" });
    db.setSetting("appleMail.connection", { on: true, state: "allowed", at: "2030-01-01T00:00:00.000Z", chosen: [] });
    db.setSetting("appleLocation.connection", { on: true, exact: true }); db.setSetting("capture.consent", { workspace: "w", folder: "1", since: "2030-01-01T00:00:00.000Z", paused: false }); db.setSetting("telemetry.consent", { share: true, crash: false, termsVersion: 1, workspace: "w", since: "2030-01-01T00:00:00.000Z" });
    db.setSetting("meetings.watch", { workspace: "w", folder: "1", notice: true, own: ["zoom"], others: true });
    db.setSetting("homeLooks.allowed", ["apple-mail"]);
    chooseSpeechProgram(db, { path: "/made/up/whisper-cli", digest: "0".repeat(64), quiet: true, noGpu: true });
    updateSettings(db, { appearance: { theme: "dark" } });
    const rows = db.sqlite.prepare("SELECT key FROM settings").all().map(({ key }) => key as string).filter((key) => key !== "appearance.theme");
    expect(rows.sort()).toEqual([...OTHER_SETTINGS, ...LEFT_SETTINGS].sort());
    // Whoever adds another one, in any file, comes by here and decides about it in transfer/exportTables.ts.
    const src = join(import.meta.dirname, "../.."), roots = [join(src, "src"), join(src, "../daemon/src")];
    const stored = roots.flatMap((root) => files(root).filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts")).flatMap((path) => [...readFileSync(join(root, path), "utf8").matchAll(/\.setSetting\(([^,]+),/g)].map(([, key]) => key!)));
    expect([...new Set(stored)].sort()).toEqual(['"advanced.backupDir"', '"database.recovery"', '"examples.prompt"', '"memory.disconnected"', '"privacy.meetingAutoSummary"', '"workspace.id"', "APPLE_CONTACTS_KEY", "APPLE_LOCATION_KEY", "APPLE_MAIL_KEY", "APPLE_NOTES_KEY", "CAPTURE_CONSENT_KEY", "CAPTURE_INTERRUPTION_KEY", "CHOICES_KEY", "DEVICE_HOME_KEY", "DOOR_KEY", "ENCRYPTION_KEY", "FIRST_DAY_DEFAULTS_KEY", "FOREST_AGENT_KEY", "HOME_LOOKS_KEY", "INCOGNITO_KEY", "KEPT_KEY", "LEARNS_CLEARED", "LIST_CLEARED", "MEETING_WATCH_KEY", "MEMORY_DIRS_KEY", "MEMORY_PLUGINS_KEY", "MODEL_DOWNLOADS_KEY", "PLUGIN_DIRS_KEY", "PROGRAMS_KEY", "SECURE_SKIPS_KEY", "SEEN_KEY", "SPEECH_PROGRAM_KEY", "SYNC_KEY", "TELEMETRY_CONSENT_KEY", "path"]);
  }, 30_000);

  // A passphrase takes about a second, as in encryption.test.ts, and more when the computer is busy.
  it("does not have the locked key of backups, and says so", async () => {
    await encryptBackups(db, "correct horse battery staple", null);
    const { locked, recipient, sum } = db.getSetting<{ locked: string; recipient: string; sum: string }>("backup.encryption")!, out = await run();
    for (const path of files(out.folder)) for (const secret of [locked, recipient, sum, "correct horse"]) expect(text(out, path).includes(secret), path).toBe(false);
    expect(out.unknown).toEqual([]);
    expect(json(out, "manifest.json").notIncluded).toContain("How new backups are encrypted, and the locked key for it. Each encrypted backup has its own.");
    expect(text(out, "README.md")).toContain("Nor is the locked key of encrypted backups");
  }, 30_000);

  it("has the profiles of projects with their folders, and nothing of what the user has allowed", async () => {
    const { profiles, permissions } = await everything(), work = profiles.createProfile({ name: "Work", overrides: { harness: { global: "Be brief." }, models: { routingMode: "manual" } } });
    profiles.bindFolder("/me/work", work.id);
    const asked = (target: string) => ({ subject: { kind: "agent", id: "ALLOWED-agent" }, capability: "run_commands", target, actor: "ALLOWED-actor" }) as const;
    permissions.decide(asked("deploy --token ALLOWED-key"), "always_allow", { scope: "deploy --token ALLOWED-key" });
    expect(permissions.evaluate(asked("deploy --token ALLOWED-key")).decision).toBe("allow");
    permissions.decide(asked("rm ALLOWED-not"), "deny");
    const out = await run();
    expect(json(out, "data/project-profiles.json")).toMatchObject([{ id: "default", extendsId: null, overrides: {} }, { id: work.id, name: "Work", extendsId: "default", overrides: { harness: { global: "Be brief." }, models: { routingMode: "manual" } } }]);
    expect(json(out, "data/project-profile-folders.json")).toMatchObject([{ folder: "/me/work", profileId: work.id }]);
    for (const path of files(out.folder)) expect(text(out, path), path).not.toContain("ALLOWED-");
    expect(json(out, "manifest.json").notIncluded).toContainEqual(expect.stringMatching(/^What tools, skills, connectors and agents may do without asking, and the log of that\./));
    expect(out.unknown).toEqual([]);
  });

  it("leaves behind and names what it does not know", async () => {
    db.setSetting("later.thing", "KEY-IN-NEW-SETTING"); db.setSetting("privacy.laterField", "KEY-IN-NEW-FIELD");
    db.sqlite.exec("CREATE TABLE new_thing (x TEXT); INSERT INTO new_thing VALUES ('KEY-IN-NEW-TABLE'); ALTER TABLE records ADD COLUMN new_column TEXT");
    note("a");
    db.sqlite.exec("UPDATE records SET new_column = 'KEY-IN-NEW-COLUMN'");
    const out = await run();
    expect([out.unknown, json(out, "manifest.json").unknown]).toEqual([["new_thing", "settings.later.thing", "settings.privacy.laterField", "records.new_column"], ["new_thing", "settings.later.thing", "settings.privacy.laterField", "records.new_column"]]);
    for (const path of files(out.folder)) expect(text(out, path)).not.toContain("KEY-IN-NEW");
  });
});

describe("an export of everything", () => {
  it("has notes, meetings, chats and memory as Markdown, all of it as JSON, and the files as they were", async () => {
    const { chats, usage, sent, rules, views, search } = await everything();
    note("a", "See [the other](solum://record/b).", "note", { mood: "good" });
    note("b", "Hello");
    setPartOf(db, "a", "b", true);
    db.setBookmark("b", true);
    db.updateRecord("a", { tags: ["work"] }, "me");
    attach("a", "plan: v1.pdf", "PDF"); attach("a", "plan: v1.pdf", "PDF 2");
    note("m", withTranscript(withSummary("", "We agreed.", "요약"), [{ ms: 12_000, speaker: "Ana", text: "Hello" }], "대화 내용"), "event", { kind: "meeting" });
    attach("m", "recording.wav", "sound");
    note("c", "on the screen", "capture"); attach("c", "screen.png", "png");
    note("t", "deleted"); attach("t", "old.txt", "old"); new RecordTrash(db).put("t", "me");
    const sentFile = attach(undefined, "photo.jpg", "jpg"); attach(undefined, "never.jpg", "never");
    const chat = chats.add(undefined, { ...turn("Plan the trip", "Sure [1]", { web: { searched: ["trip"], pages: [{ number: 1, cited: true, title: "Trains", url: "https://trains.example/" }] } }), files: [{ id: sentFile.id, name: "photo.jpg" }] })!;
    const id = sent.begin({ usedFor: "chat", name: "claude", place: { at: "provider", name: "Anthropic" }, parts: [{ kind: "message" }], text: { prompt: "not kept" } });
    sent.end(id, "ok");
    rules.save("global", "Be short.");
    views.create("Mine", {});
    await search.search("Hello").then((hits) => search.save("Hello", {}, hits));
    db.recordAudit({ allowed: true, reason: "Requested directly by the user.", provenance: "user_direct", action: "delete_record", target: "t", checkedAt: "2030-01-01T00:00:00.000Z" });
    updateSettings(db, { appearance: { theme: "dark" } });
    put(join(workspace, "memory-forest/02-ltm/메모.md"), "remember");
    void usage;

    const steps: string[] = [], out = await run({ now: new Date(2030, 0, 2, 3, 4, 5), onStep: (step) => steps.push(step) });
    expect(steps).toEqual(["files", "texts", "memory", "finishing"]);
    expect(out).toMatchObject({ folder: join(folder, "solum-export-20300102-030405"), leftOut: [], unknown: [], elsewhere: [], unfinished: [], counts: { records: 3, captures: 1, trash: 1, chats: 1, meetings: 1, files: 7 } });
    expect(readdirSync(folder)).toEqual(["solum-export-20300102-030405"]);

    const all = files(out.folder), day = "\\d{4}-\\d\\d-\\d\\d";
    for (const path of ["README.md", "manifest.json", "notes/solum-export.json", "notes/records/Title a.md", "notes/records/Title b.md", "notes/records/Title m.md", "notes/attachments/Title a/plan- v1.pdf",
      "notes/attachments/Title a/plan- v1 (2).pdf", "notes/attachments/Title m/recording.wav", "files/trash/Title t/old.txt", "memory/memory-forest/02-ltm/메모.md", "data/memory-history/memory-forest/state.json"]) expect(all).toContain(path);
    for (const path of [`files/captures/${day}/screen\\.png`, `files/chats/${day} Plan the trip/photo\\.jpg`, "files/chats/Not sent/never\\.jpg", `chats/${day} Plan the trip\\.md`]) expect(all.filter((name) => new RegExp(`^${path}$`).test(name))).toHaveLength(1);
    expect([text(out, "notes/attachments/Title a/plan- v1.pdf"), text(out, "notes/attachments/Title a/plan- v1 (2).pdf"), text(out, "memory/memory-forest/02-ltm/메모.md")]).toEqual(["PDF", "PDF 2", "remember"]);

    expect(text(out, "notes/records/Title a.md")).toMatch(/title: Title a\n[\s\S]*tags:\n {2}- work\npart_of:\n {2}- b\n[\s\S]*mood: good\n[\s\S]*See \[the other\]\(Title%20b\.md\)\./);
    expect(text(out, "notes/records/Title m.md")).toContain("We agreed.");
    const said = text(out, all.find((path) => path.startsWith("chats/"))!);
    expect(said).toMatch(/title: Plan the trip[\s\S]*## You, .*\n\nPlan the trip\n\nFiles:\n\n- \[photo\.jpg\]\(\.\.\/files\/chats\/[^)]*photo\.jpg\)\n\n## claude\n\nSure \[1\]\n\nSources:\n\n- \[1\] Trains: https:\/\/trains\.example\/\n/);
    const linked = decodeURIComponent(/\]\(\.\.\/(files[^)]*)\)/.exec(said)![1]!);
    expect(text(out, linked)).toBe("jpg");

    expect(json(out, "data/records.json").find((row: any) => row.id === "a")).toMatchObject({ title: "Title a", tags: ["work"], properties: { mood: "good" }, provenance: "user_direct" });
    // The capture is a moment of its own store (#957), in data/moments.json, not a record of One DB.
    expect(json(out, "data/records.json")).toHaveLength(3);
    expect(json(out, "data/moments.json")).toMatchObject([{ id: "c", title: "Title c", body: "on the screen", kind: "frame" }]);
    expect(json(out, "data/record-links.json")).toMatchObject([{ partId: "a", wholeId: "b" }]);
    expect(json(out, "data/record-history.json")).toMatchObject([{ recordId: "b", action: "bookmark", before: {} }, { recordId: "a", action: "edit", before: { tags: [] } }]);
    expect(json(out, "data/trash.json")).toMatchObject([{ deletedBy: "me", record: { id: "t", body: "deleted", tags: [] }, attachments: [{ name: "old.txt", file: "files/trash/Title t/old.txt" }], changes: [{ action: "trash" }] }]);
    expect(json(out, "data/attachments.json").map(({ file }: any) => text(out, file)).sort()).toEqual(["PDF", "PDF 2", "jpg", "never", "png", "sound"]);
    expect(json(out, "data/meetings.json")).toMatchObject([{ recordId: "m", summary: "We agreed.", transcript: [{ ms: 12_000, speaker: "Ana", text: "Hello" }], files: ["notes/attachments/Title m/recording.wav"] }]);
    expect(json(out, "data/chats.json")).toMatchObject([{ id: chat.id, pinned: false }]);
    expect(json(out, "data/chat-messages.json")).toMatchObject([{ conversationId: chat.id, message: "Plan the trip", web: { searched: ["trip"] }, onDevice: false }]);
    expect(json(out, "data/rules.json")).toMatchObject([{ scope: "global", text: "Be short." }]);
    expect(json(out, "data/what-left-this-computer.json")).toMatchObject([{ name: "claude", place: { at: "provider" }, text: null, status: "ok" }]);
    expect(json(out, "data/settings.json").settings.appearance.theme).toBe("dark");
    expect([json(out, "data/saved-views.json").length, json(out, "data/searches.json").length, json(out, "data/jobs.json").length > 3, json(out, "data/job-runs.json"), json(out, "data/usage.json")]).toEqual([1, 1, true, [], []]);
    expect(json(out, "data/audit-log.json")).toMatchObject([{ allowed: true, target: "t" }]);

    // The list of files is right, and it is all of them.
    const manifest = json(out, "manifest.json");
    expect(manifest).toMatchObject({ format: 1, encrypted: false, counts: { records: 3 }, leftOut: [] });
    expect(manifest.files.map(({ path }: any) => path).sort()).toEqual(all.filter((path) => path !== "manifest.json"));
    for (const { path, bytes, sha256 } of manifest.files) {
      const content = readFileSync(join(out.folder, path));
      expect([path, content.length, createHash("sha256").update(content).digest("hex")]).toEqual([path, bytes, sha256]);
    }
    expect([out.files, out.bytes]).toEqual([manifest.files.length, manifest.files.reduce((sum: number, file: any) => sum + file.bytes, 0)]);
    if (process.platform !== "win32") {
      const modes = (path: string): number[] => [statSync(path).mode & 0o777, ...(statSync(path).isDirectory() ? readdirSync(path).flatMap((name) => modes(join(path, name))) : [])];
      expect(new Set(modes(out.folder))).toEqual(new Set([0o700, 0o600]));
    }
  });

  it("gives back its notes to Solum", async () => {
    note("a", "See [b](solum://record/b)"); note("b"); attach("a", "x.txt", "file");
    const out = await run();
    const other = new OneDb({ workspaceDir: join(base, "new") });
    try {
      const preview = await previewImport({ db: other, memory: hub.active, instance: "x" }, { path: join(out.folder, "notes") }, { destination: "records", conflicts: "skip" });
      expect(preview).toMatchObject({ format: "solum", counts: { create: 2 }, notes: [{ title: "Title a", links: 1, files: 1, missing: [] }, { title: "Title b" }] });
    } finally {
      other.close();
    }
  });

  it("has no secret that Solum keeps or was given, wherever it is", async () => {
    const { servers, chats } = await everything();
    // Every place that a key can come to. Each of them has the same word in it.
    put(join(workspace, "credentials/channel"), "SECRET-channel");
    put(join(workspace, "credentials-mcp/tool"), "SECRET-mcp");
    put(join(workspace, "uploads/stray"), "SECRET-stray");
    db.sqlite.prepare("INSERT INTO channel_connections VALUES ('imessage', 'SECRET-id', 'SECRET-consent', 1, 5, 'SECRET-cursor', 'https://me:SECRET-url@bubbles.example/SECRET?password=SECRET', '{\"id\":\"chat\",\"name\":\"Me\",\"joined\":true}', '[\"Me\"]')").run();
    const server = db.sqlite.prepare("INSERT INTO mcp_servers (id, name, url, command, secrets, secret_file, enabled, tools, last_check, offs) VALUES (?, ?, ?, ?, ?, 'SECRET-file', 1, ?, ?, 0)");
    const tools = JSON.stringify([{ name: "find", mode: "ask", description: "SECRET-description", digest: "SECRET-digest" }]);
    server.run("1", "Mail", "https://tools.example/s/SECRET-path/mcp?key=SECRET", null, '["Authorization"]', tools, '{"ok":false,"error":"SECRET-error","checkedAt":""}');
    server.run("2", "Files", null, '["npx","server","--token","SECRET-argument"]', '["TOKEN"]', tools, '{"ok":true,"checkedAt":""}');
    expect(servers.list()).toHaveLength(2);
    put(join(workspace, "credentials-calendar/one"), "SECRET-calendar");
    db.sqlite.exec(`INSERT INTO calendar_accounts VALUES ('c', 'ics', 'Team', 'calendar.example', NULL, 'SECRET-file', 1, '', NULL, 1, NULL, '{"error":"SECRET-problem"}');
      INSERT INTO calendars VALUES ('d', 'c', 'https://calendar.example/SECRET-href', 'Team', 1, 'SECRET-token', NULL, '{"source":"SECRET-source"}');
      INSERT INTO calendar_files VALUES ('d', 'SECRET-href', 'SECRET-etag', NULL, 1, 0, 'SECRET-unread'); INSERT INTO calendar_events VALUES ('d', 'u', '', 'SECRET-href', 'm', 0, 'SECRET-seen', 0);
      INSERT INTO calendar_writes (calendar_id, writes) VALUES ('d', 1); INSERT INTO calendar_event_writes (calendar_id, uid, wish) VALUES ('d', 'SECRET-uid', 'SECRET-wish');
      INSERT INTO calendar_changes (id, calendar_id, uid, day, record_id, title, at, wanted, state, touched, sent) VALUES ('h', 'd', 'SECRET-uid', '', 'm', 'SECRET-title', '2099-01-01', '{}', 'done', '[]', 'SECRET-file-of-an-event'); INSERT INTO calendar_event_facts VALUES ('d', 'SECRET-uid', 1, 1);
      INSERT INTO calendar_task_lists (id, account_id, href, name, chosen, mark) VALUES ('l', 'c', 'https://calendar.example/SECRET-href', 'Errands', 1, 'SECRET-mark');
      INSERT INTO calendar_tasks (list_id, uid, href, etag, record_id, seen) VALUES ('l', 'u', '/SECRET-href', 'SECRET-etag', 'm', 'SECRET-seen');`);
    for (const target of ["add the MCP server Mail: https://tools.example/s/SECRET-path/mcp", "add the MCP server Files: npx server --token SECRET-argument"]) {
      db.recordAudit({ allowed: true, reason: "", provenance: "user_direct", action: "settings_change", target, checkedAt: "" });
    }
    db.sqlite.exec("INSERT INTO model_usage (id, at, model, task, reason, status, error, input_tokens, cached_input_tokens, output_tokens, usage_source, duration_ms) VALUES ('u', '', 'claude', 'chat', '', 'error', 'Authorization: Bearer SECRET-bearer-123', 0, 0, 0, 'unknown', 1)");
    db.sqlite.exec("INSERT INTO scheduler_runs VALUES ('r', 'backup', 'Backup', 'backup', 'solum_daemon', '', '', 'error', 'failed with password=SECRET-in-a-run-1', '{}', NULL, '[\"failed with password=SECRET-in-a-run-1\"]')");
    db.sqlite.prepare("INSERT INTO sent_requests (id, at, used_for, name, place, parts, characters, web, status, text) VALUES ('s', '2999-01-01', 'chat', 'claude', '{\"at\":\"unknown\"}', '[]', 1, 0, 'ok', ?)").run(JSON.stringify({ prompt: "SECRET-not-wanted-any-more" }));
    db.setSetting("workspace.generation", "SECRET-generation"); db.setSetting("a.later.version", "SECRET-setting"); db.setSetting("privacy.laterField", "SECRET-field");
    db.setSetting("memory.forestAgent", { dir: "/forest", real: "/forest", record: "SECRET-record", key: "SECRET-key", id: "solum", name: "Solum", main: true, conversations: "all", keeper: "other", began: 0, after: 0 });
    chats.add(undefined, turn("hello", "there"));
    note("m", "", "event", { kind: "meeting" });
    const { lease } = new Recordings(db).start("Now", undefined, "SECRET-lease-of-a-window-1");
    new Recordings(db).add(lease, 0, new Uint8Array(AUDIO.bytesPerSecond));

    const out = await run();
    for (const path of files(out.folder)) expect([path, /SECRET/.exec(readFileSync(join(out.folder, path), "latin1"))]).toEqual([path, null]);
    expect(json(out, "data/tool-servers.json")).toEqual([
      { name: "Mail", enabled: true, server: "https://tools.example", program: null, namesOfSecrets: ["Authorization"], tools: [{ name: "find", mode: "ask" }], account: null },
      { name: "Files", enabled: true, server: null, program: "npx", namesOfSecrets: ["TOKEN"], tools: [{ name: "find", mode: "ask" }], account: null },
    ]);
    expect(json(out, "data/calendar-writing.json")).toMatchObject([{ calendarId: "d", writes: true, readonly: false, newSince: null }]);
    expect([json(out, "data/calendar-task-lists.json")[0], json(out, "data/calendar-tasks.json")]).toMatchObject([{ name: "Errands", chosen: true, writes: false }, [{ uid: "u", recordId: "m" }]]);
    expect(json(out, "data/messengers.json")).toEqual([{ channel: "imessage", since: 5, enabled: true, chat: { id: "chat", name: "Me", joined: true }, names: ["Me"], server: "https://bubbles.example" }]);
    expect(json(out, "data/audit-log.json").map(({ target }: any) => target)).toEqual(["add the MCP server Mail: …", "add the MCP server Files: …"]);
    expect(json(out, "data/settings.json").memoryForest).toEqual({ folder: "/forest", name: "Solum", main: true, conversations: "all", keeper: "other" });
  });

  it("masks what looks like a secret in the JSON of programs as it was said, on every line and at any depth", async () => {
    await everything();
    // In the text of JSON a line break is two characters, and the second would be the first letter of the label.
    const said = `The service refused.\npassword: SECRETxx22\nghp_SECRET${"a1B2".repeat(8)}\nAKIASECRET1234567890\ntoken=SECRETa1b2c3d4e5f6`, quote = JSON.stringify(said);
    const deep = JSON.stringify({ key: "{name}: {reason}", params: { name: "Words", reason: { key: "{reasons}", params: { reasons: [{ key: "said", params: { said } }] } } } });
    db.sqlite.prepare("INSERT INTO scheduler_runs (id, job_id, job_name, job_type, owner, started_at, finished_at, status, summary, metrics, problems) VALUES (?, 'backup', 'Backup', 'backup', 'solum_daemon', '', '', 'error', ?, '{}', ?)").run("r", said, `[${quote},${deep}]`);
    // One that is cut off is still looked at as text.
    db.sqlite.prepare("INSERT INTO scheduler_runs (id, job_id, job_name, job_type, owner, started_at, finished_at, status, summary, metrics, problems) VALUES ('cut', 'backup', 'Backup', 'backup', 'solum_daemon', '', '', 'error', '', '{}', ?)").run('["failed with password=SECRETxx22');
    db.sqlite.prepare("INSERT INTO scheduler_run_steps (run_id, position, job_id, step_id, step, state, summary, problem, log) VALUES ('r', 0, 'backup', 's', '{}', 'error', ?, ?, ?)").run(said, deep, said);
    db.sqlite.prepare("INSERT INTO model_usage (id, at, model, task, reason, status, error, why, input_tokens, cached_input_tokens, output_tokens, usage_source, duration_ms) VALUES ('u', '', 'claude', 'chat', ?, 'error', ?, ?, 0, 0, 0, 'unknown', 1)").run(said, said, `[${deep}]`);
    new Conversations(db).add(undefined, turn("hello", "there", { routing: { task: "chat", mode: "auto", reason: said, why: [JSON.parse(deep)], skipped: [{ model: "claude", reason: said, asked: true }] } }));
    db.sqlite.prepare("INSERT INTO chat_queue (id, conversation_id, message, model, chosen, web, files, consent, reach, state, reason, created_at) SELECT 1, id, 'later', 'claude', 'claude', 0, '[]', '', '{}', 'held', ?, '' FROM conversations").run(quote);
    db.sqlite.exec("INSERT INTO answer_eval_cases (id, created_at, updated_at, question, cited, model, expectation, source, run_with, on_device) VALUES ('c', '', '', 'q', '{}', 'claude', '{}', '{}', 'claude', 0)");
    db.sqlite.prepare("INSERT INTO answer_eval_results (case_id, at, outcome, model, answer, problem) VALUES ('c', '', 'error', 'claude', ?, ?)").run(said, deep);
    db.sqlite.exec("INSERT INTO app_plugins (id, dir, manifest, digest, granted, enabled) VALUES ('p', '/p', '{}', '', '[]', 0)");
    // Here a name can be the label too.
    db.sqlite.prepare("INSERT INTO app_plugin_storage (plugin_id, key, value) VALUES ('p', 'last', ?)").run(JSON.stringify({ said: [said], login: { password: "SECRETxx22" }, count: 3 }));

    const out = await run();
    for (const path of files(out.folder)) expect([path, /SECRET.*/.exec(readFileSync(join(out.folder, path), "latin1"))?.[0]]).toEqual([path, undefined]);
    const masked = "The service refused.\npassword: [redacted]\n[redacted]\n[redacted]\ntoken=[redacted]";
    const [first, cut] = ["r", "cut"].map((id) => json(out, "data/job-runs.json").find((row: any) => row.id === id));
    expect([first.summary, JSON.parse(first.problems)]).toEqual([masked, [masked, JSON.parse(deep.replace(quote, () => JSON.stringify(masked)))]]);
    expect(cut.problems).toBe('["failed with password=[redacted]');
    expect(JSON.parse(json(out, "data/job-run-steps.json")[0].problem).params.reason.params.reasons[0].params.said).toBe(masked);
    expect(json(out, "data/usage.json")[0]).toMatchObject({ reason: masked, error: masked, why: [{ params: { name: "Words" } }] });
    expect(json(out, "data/chat-messages.json")[0].routing).toMatchObject({ mode: "auto", reason: masked, skipped: [{ model: "claude", reason: masked, asked: true }] });
    expect(JSON.parse(json(out, "data/chat-queue.json")[0].reason)).toBe(masked);
    expect(json(out, "data/answer-test-results.json")[0]).toMatchObject({ answer: masked, problem: { key: "{name}: {reason}" } });
    expect(json(out, "data/app-plugin-storage.json")[0].value).toEqual({ said: [masked], login: { password: "[redacted]" }, count: 3 });
  });

  it("is of one moment, and what is deleted for good while it runs is in none of its files", async () => {
    for (let i = 0; i < 20; i++) { note(`r${i}`, `body ${i}`); attach(`r${i}`, `f${i}.txt`, "x".repeat(300_000)); }
    let asked = 0;
    const out = await run({ onProgress: () => {
      if (asked++ !== 3) return;
      db.deleteRecord("r15");
      note("late");
      db.updateRecord("r0", { body: "changed" });
    } });
    expect([out.leftOut, out.counts.records]).toEqual([[], 20]);
    const all = files(out.folder);
    expect(all.filter((path) => /r15|f15/.test(path))).toEqual([]);
    expect(existsSync(join(out.folder, "notes/attachments/Title r15"))).toBe(false);
    expect(json(out, "data/records.json").map(({ id }: any) => id)).toContain("late");
    // Changed after the last snapshot, it is as it was then, in both forms.
    let once = false;
    const second = await run({ onStep: (step) => { if (step === "texts" && !once) { once = true; db.updateRecord("r1", { title: "Another", body: "changed" }); } } });
    expect(text(second, "notes/records/Title r1.md")).toContain("body 1");
    expect(json(second, "data/records.json").find(({ id }: any) => id === "r1").body).toBe("body 1");
  });

  it("goes on without what is not there, and says so", async () => {
    note("a"); note("b");
    const gone = attach("a", "gone.txt"), link = attach("a", "link.txt"), odd = attach("b", "odd.txt");
    unlinkSync(join(workspace, gone.relativePath)); unlinkSync(join(workspace, link.relativePath));
    put(join(base, "private.txt"), "not Solum's");
    symlinkSync(join(base, "private.txt"), join(workspace, link.relativePath));
    db.sqlite.prepare("UPDATE attachments SET relative_path = 'uploads/../../private.txt' WHERE id = ?").run(odd.id);
    symlinkSync(base, join(workspace, "memory-forest/02-ltm/out"));
    put(join(workspace, "memory-forest/.git/config"), "hidden");
    const out = await run();
    expect(out.leftOut).toEqual([
      { what: "notes/attachments/Title a/gone.txt", reason: "missing" }, { what: "notes/attachments/Title a/link.txt", reason: "link" }, { what: "notes/attachments/Title b/odd.txt", reason: "missing" },
      { what: "memory/memory-forest/.git", reason: "hidden" }, { what: "memory/memory-forest/02-ltm/out", reason: "link" },
    ]);
    expect(json(out, "manifest.json").leftOut).toEqual(out.leftOut);
    expect(json(out, "data/attachments.json").map(({ file }: any) => file)).toEqual([null, null, null]);
    for (const path of files(out.folder)) expect(text(out, path)).not.toContain("not Solum's");
  });

  it("has what a recording has so far", async () => {
    const recordings = new Recordings(db), { lease } = recordings.start("Weekly: now");
    recordings.add(lease, 0, new Uint8Array(AUDIO.bytesPerSecond).fill(7));
    const out = await run(), path = "notes/attachments/Weekly- now/recording, not finished.wav", sound = readFileSync(join(out.folder, path));
    expect([sound.length, sound.readUInt32LE(40), sound.at(-1)]).toEqual([32_044, 32_000, 7]);
    expect(json(out, "data/recording-now.json")).toMatchObject([{ bytes: 32_000 }]);
    expect(text(out, "notes/records/Weekly- now.md")).toContain(path.slice("notes/".length));
    // It can go on.
    recordings.add(lease, 32_000, new Uint8Array(AUDIO.bytesPerSecond));
    expect(recordings.stop(lease)!.attachments).toHaveLength(1);
  });

  it("names memory folders elsewhere, and copies only those that the user chose", async () => {
    const wiki = join(base, "wiki"), forest = join(base, "forest");
    put(join(wiki, "index.md"), "my wiki"); put(join(wiki, ".solum-meta/state.json"), "{}"); put(join(forest, "02-ltm/a.md"), "my forest");
    db.setSetting("memory.connectedDirs", { "llm-wiki": wiki, "memory-forest": forest });
    expect((await planExport(db)).elsewhere).toEqual([{ system: "llm-wiki", dir: wiki }, { system: "memory-forest", dir: forest }]);
    const none = await run();
    expect(files(none.folder).filter((path) => /wiki\/index|02-ltm\/a/.test(path))).toEqual(["memory/llm-wiki/index.md"]);
    expect(text(none, "README.md")).toContain(`- llm-wiki: ${wiki}\n- memory-forest: ${forest}`);
    const out = await run({ copy: [{ system: "llm-wiki", dir: wiki }] });
    expect(out.elsewhere).toEqual([{ system: "llm-wiki", dir: wiki, copied: true }, { system: "memory-forest", dir: forest, copied: false }]);
    expect([text(out, "memory/llm-wiki, wiki/index.md"), text(out, "data/memory-history/llm-wiki, wiki/state.json")]).toEqual(["my wiki", "{}"]);
    expect(text(out, "README.md")).not.toContain(wiki);
    // The yes was for the folder that was shown.
    db.setSetting("memory.connectedDirs", { "llm-wiki": forest });
    await expect(run({ copy: [{ system: "llm-wiki", dir: wiki }] })).rejects.toThrow("Stale choice");
    expect(readdirSync(folder)).toHaveLength(2);
  });

  it("asks a plugin for its pages, and names one that does not answer", async () => {
    put(join(workspace, "memory-plugins/box/data/own.db"), "x"); put(join(workspace, "memory-plugins/box/.solum-meta/state.json"), "{}");
    const page = { path: "02-ltm/a.md", title: "a", layer: "ltm" as const, content: "from the plugin", updatedAt: "" };
    const out = await run({ plugins: [{ id: "box", pages: async () => [page] }, { id: "off" }, { id: "broken", pages: async () => { throw new Error("no"); } }] });
    expect([text(out, "memory/box/02-ltm/a.md"), text(out, "data/memory-history/box/state.json")]).toEqual(["from the plugin", "{}"]);
    expect(out.leftOut).toEqual([{ what: "memory-plugins/box/data", reason: "own_format" }, { what: "memory/off", reason: "unreachable" }, { what: "memory/broken", reason: "unreachable" }]);
  });

  it("goes only into a folder that is there, outside of the workspace and the memories, and never over something", async () => {
    const wiki = join(base, "wiki");
    mkdirSync(join(wiki, "in it"), { recursive: true });
    db.setSetting("memory.connectedDirs", { "llm-wiki": wiki });
    symlinkSync(workspace, join(base, "link"));
    for (const place of ["relative", join(base, "none"), workspace, join(workspace, "uploads"), join(base, "link"), wiki, join(wiki, "in it")]) await expect(run({ folder: place }), place).rejects.toThrow();
    // Also not into the notes of a memory plugin that comes with Solum, whose folder is behind its name.
    mkdirSync(join(base, "notes")); db.setSetting("memory.plugins", { box: `solum:memory-plugin-markdown#${join(base, "notes")}` });
    await expect(run({ folder: join(base, "notes") })).rejects.toThrow("folder of a memory");
    const now = new Date(2030, 0, 1);
    mkdirSync(join(folder, "solum-export-20300101-000000")); put(join(folder, "solum-export-20300101-000000-2"), "a file");
    expect((await run({ now })).folder).toBe(join(folder, "solum-export-20300101-000000-3"));
    expect([readdirSync(join(folder, "solum-export-20300101-000000")), readFileSync(join(folder, "solum-export-20300101-000000-2"), "utf8")]).toEqual([[], "a file"]);
  });

  it("leaves nothing behind when it is stopped or fails, at any step", async () => {
    note("a"); attach("a", "big.bin", "x".repeat(2_000_000));
    for (const at of ["files", "texts", "memory", "finishing"]) {
      const stop = new AbortController();
      await expect(run({ signal: stop.signal, onStep: (step) => { if (step === at) stop.abort(); } }), at).rejects.toThrow(/abort/i);
      expect(readdirSync(folder)).toEqual([]);
    }
    const middle = new AbortController();
    await expect(run({ signal: middle.signal, onProgress: ({ bytes }) => { if (bytes > 500_000) middle.abort(); } })).rejects.toThrow(/abort/i);
    await expect(run({ onProgress: () => { throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); } })).rejects.toThrow("There is not enough free space in this folder.");
    expect(readdirSync(folder)).toEqual([]);
    // The workspace is free again: nothing holds the database or its log.
    expect(db.sqlite.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()).toMatchObject({ busy: 0 });
  });

  it("names what earlier ones have left when they were cut off, and touches none of it", async () => {
    const left = ".solum-export-20300101-000000-0a1b2c3d.partial";
    put(join(folder, left, "x"), "x"); mkdirSync(join(folder, ".solum-export-other")); mkdirSync(join(folder, ".solum-backup-20300101-000000-0a1b2c3d.partial"));
    expect((await run()).unfinished).toEqual([join(folder, left)]);
    expect(existsSync(join(folder, left, "x"))).toBe(true);
  });

  it("is about as large as the plan says, with a README in the language of the app", async () => {
    for (let i = 0; i < 50; i++) note(`r${i}`, "word ".repeat(2000));
    attach("r1", "file", "x".repeat(400_000));
    const plan = await planExport(db), out = await run({ language: "ko" });
    expect(plan.counts).toEqual({ records: 50, captures: 0, trash: 0, chats: 0, meetings: 0, files: 1 });
    expect(out.bytes / plan.bytes).toBeGreaterThan(0.4);
    expect(out.bytes / plan.bytes).toBeLessThan(2.5);
    expect(text(out, "README.md")).toMatch(/^# Solum에서 내보낸 모든 데이터/);
  });
});

it("leaves no row for a setting that was not chosen, before or after an export (#939)", async () => {
  updateSettings(db, { appearance: { theme: "dark" } });
  // A value set back to the default of today leaves no row either.
  updateSettings(db, { general: { defaultLandingView: "Home" } });
  updateSettings(db, { general: { defaultLandingView: "Dashboard" } });
  const rows = () => db.sqlite.prepare("SELECT key, value FROM settings ORDER BY key").all();
  const before = rows();
  expect(before.map((row) => (row as { key: string }).key)).toEqual(["appearance.theme"]);
  await run();
  expect(rows()).toEqual(before);
});
