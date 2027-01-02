import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RESTORED } from "../backup/restoredSettings.js";
import { Conversations } from "../db/conversations.js";
import { installHomeConversationSchema } from "../db/homeConversationSchema.js";
import { OneDb } from "../db/oneDb.js";
import { ProjectProfileStore } from "../profiles/projectProfiles.js";
import { DEFAULT_SOLUM_SETTINGS, updateSettings } from "../settings/settings.js";
import { findModelReferences } from "./modelDeletionGuard.js";

let root: string, db: OneDb;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "solum-model-references-")); db = new OneDb({ workspaceDir: join(root, "workspace") }); });
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

const emptyCounts = { settings: 0, home_conversation: 0, conversations: 0, waiting_messages: 0, scheduled_jobs: 0, tasks: 0, answer_cases: 0, earlier_conversations: 0 };

describe("references to a local Ollama model", () => {
  it("reports nothing for an unreferenced model", () => {
    expect(findModelReferences(db, "chat:latest")).toEqual({
      model: "chat:latest", total: 0, counts: emptyCounts, locations: [], complete: true, unread: [],
    });
  });

  it("counts default, role, fallback-list and embedding settings without counting the general Ollama entry", () => {
    updateSettings(db, {
      models: {
        defaultProvider: "ollama/chat:latest",
        providerPriority: ["ollama", "ollama/chat", "claude"],
        taskOverrides: { coding: "ollama/chat:latest", chat: "ollama/other:latest" },
        roles: { writing: { order: ["ollama/Chat", "claude"] }, summary: { order: [] } },
      },
      memory: { embeddingModel: "chat:latest" },
    });
    const refs = findModelReferences(db, "chat");
    expect(refs.complete).toBe(true);
    expect(refs.model).toBe("chat:latest");
    expect(refs.total).toBe(5);
    expect(refs.counts.settings).toBe(5);
    expect(refs.locations).toEqual([
      { kind: "settings", location: "memory.embeddingModel", count: 1 },
      { kind: "settings", location: "models.defaultProvider", count: 1 },
      { kind: "settings", location: "models.providerPriority", count: 1 },
      { kind: "settings", location: "models.roles.writing.order", count: 1 },
      { kind: "settings", location: "models.taskOverrides.coding", count: 1 },
    ]);
  });

  it("counts Home, chats, waiting messages, scheduled steps and Tasks with safe locations only", () => {
    updateSettings(db, { models: { defaultProvider: "ollama/chat:latest" } });
    const chats = new Conversations(db);
    installHomeConversationSchema(db);
    chats.touch(undefined, "PRIVATE CHAT MESSAGE", "ollama/chat:latest", false);
    const idle = chats.touch(undefined, "PRIVATE SECOND MESSAGE", undefined, false)!;
    db.sqlite.prepare(
      "UPDATE home_conversation SET draft='PRIVATE DRAFT', draft_model='ollama/chat:latest', active_id='turn-1', active_phase='waiting', active_message='PRIVATE ACTIVE', active_model='ollama/chat:latest' WHERE singleton=1",
    ).run();
    db.sqlite.prepare(`INSERT INTO chat_queue (conversation_id, message, model, chosen, web, files, consent, reach, state, created_at)
      VALUES (?, 'PRIVATE WAITING', NULL, 'auto', 0, '[]', 'fixture', ?, 'waiting', '2026-12-30T00:00:00.000Z')`)
      .run(idle, JSON.stringify({ to: [{ model: "ollama/chat:latest", place: { at: "here" } }] }));
    db.sqlite.prepare(`INSERT INTO chat_queue (conversation_id, message, model, chosen, web, files, consent, reach, state, created_at)
      VALUES (?, 'PRIVATE HELD', 'ollama/chat:latest', 'ollama/chat:latest', 0, '[]', 'fixture', ?, 'held', '2026-12-30T00:00:00.000Z')`)
      .run(idle, JSON.stringify({ to: [{ model: "ollama/chat:latest", place: { at: "here" } }] }));

    db.sqlite.exec("CREATE TABLE scheduler_pipelines(job_id TEXT PRIMARY KEY, version INTEGER NOT NULL, steps TEXT NOT NULL)");
    db.sqlite.prepare("INSERT INTO scheduler_pipelines VALUES(?,?,?)").run("nightly", 1, JSON.stringify([
      { id: "p1", kind: "prompt", enabled: true, onFailure: "stop", prompt: { name: "PRIVATE PROMPT NAME", prompt: "PRIVATE PROMPT", modelId: "ollama/chat:latest", onDevice: false } },
      { id: "p2", kind: "prompt", enabled: false, onFailure: "stop", prompt: { name: "OFF", prompt: "OFF", modelId: "ollama/chat:latest", onDevice: false } },
      { id: "f1", kind: "forest_filing", enabled: true, onFailure: "stop", pass: { modelId: "claude", yes: "x" } },
    ]));
    db.sqlite.exec("CREATE TABLE scheduler_run_steps(step TEXT NOT NULL, state TEXT NOT NULL)");
    db.sqlite.prepare("INSERT INTO scheduler_run_steps VALUES(?, 'running')").run(JSON.stringify({
      id: "p1", kind: "prompt", enabled: true, onFailure: "stop", prompt: { name: "RUN", prompt: "PRIVATE", modelId: "ollama/chat:latest", onDevice: false },
    }));

    db.sqlite.exec("CREATE TABLE task_admissions(id TEXT PRIMARY KEY, state TEXT NOT NULL, plan TEXT NOT NULL)");
    db.sqlite.exec("CREATE TABLE task_api_starts(run_id TEXT PRIMARY KEY, state TEXT NOT NULL)");
    const here = (model: string) => ({ model, place: { at: "here" } });
    const plan = (main: string, workers: { model: string; place: object }[] = []) => JSON.stringify({
      main: { destination: here(main), fallback: [], inputs: [], budget: { maxTokens: 1, maxCostMicros: 1 } },
      workers: workers.map(({ model, place }, index) => ({
        id: `w${index}`, role: "worker", instruction: "PRIVATE TASK INSTRUCTION", dependsOn: [], deadlineMs: 1000,
        destination: { model, place }, fallback: [], inputs: [], budget: { maxTokens: 1, maxCostMicros: 1 },
      })),
      maxConcurrent: 1, budget: { maxTokens: 2, maxCostMicros: 2 }, localOnly: false,
    });
    const insertTask = db.sqlite.prepare("INSERT INTO task_admissions VALUES(?,?,?)");
    // Admitted, not started: main + main fallback + one local worker; the provider worker is not local.
    insertTask.run("t1", "admitted", JSON.stringify({
      ...JSON.parse(plan("ollama/chat:latest", [{ model: "ollama/chat:latest", place: { at: "here" } }, { model: "ollama/chat:latest", place: { at: "provider", name: "Ollama" } }])),
      main: {
        destination: here("ollama/chat:latest"),
        fallback: [here("ollama/chat")],
        inputs: [], budget: { maxTokens: 1, maxCostMicros: 1 },
      },
    }));
    // A finished start cannot run again and does not count.
    insertTask.run("t2", "admitted", plan("ollama/chat:latest"));
    db.sqlite.prepare("INSERT INTO task_api_starts VALUES(?, 'finished')").run("t2");
    // A held admission with an active start still counts while that start is live.
    insertTask.run("t3", "held", plan("ollama/chat:latest"));
    db.sqlite.prepare("INSERT INTO task_api_starts VALUES(?, 'running')").run("t3");

    // Two that go on beside it, one of them with this model, and one that is over.
    for (const [id, phase, model] of [["aside-1", "running", "ollama/chat:latest"], ["aside-2", "running", "claude"], ["aside-3", "interrupted", "ollama/chat:latest"]])
      db.sqlite.prepare("INSERT INTO home_aside (active_id, active_message, active_phase, active_model, active_started) VALUES (?, 'PRIVATE ASIDE', ?, ?, '2026-12-30T00:00:00.000Z')").run(id!, phase!, model!);

    // Sent on Home during an answer: it goes out by itself, and a held one does not.
    for (const state of ["waiting", "held"]) db.sqlite.prepare("INSERT INTO home_next (id, message, on_device, chosen, files, help, policy, authorized, state, revision, created_at) VALUES (?, 'PRIVATE NEXT', 1, 'ollama/chat:latest', '[]', '{}', '', 0, ?, 1, '')").run(state, state);

    const refs = findModelReferences(db, "chat:latest");
    expect(refs.complete).toBe(true);
    expect(refs.counts).toEqual({
      settings: 1, home_conversation: 4, conversations: 1, waiting_messages: 1, scheduled_jobs: 2, tasks: 4, answer_cases: 0, earlier_conversations: 0,
    });
    expect(refs.total).toBe(13);
    expect(refs.locations).toEqual([
      { kind: "settings", location: "models.defaultProvider", count: 1 },
      { kind: "home_conversation", location: "active_turn", count: 2 },
      { kind: "home_conversation", location: "draft", count: 1 },
      { kind: "home_conversation", location: "next_message", count: 1 },
      { kind: "conversations", location: "selected_chat", count: 1 },
      { kind: "waiting_messages", location: "queued_message", count: 1 },
      { kind: "scheduled_jobs", location: "active_run", count: 1 },
      { kind: "scheduled_jobs", location: "enabled_step", count: 1 },
      { kind: "tasks", location: "main", count: 2 },
      { kind: "tasks", location: "main.fallback", count: 1 },
      { kind: "tasks", location: "worker", count: 1 },
    ]);
    const text = JSON.stringify(refs);
    for (const secret of ["PRIVATE CHAT", "PRIVATE SECOND", "PRIVATE DRAFT", "PRIVATE ACTIVE", "PRIVATE ASIDE", "PRIVATE NEXT", "PRIVATE WAITING", "PRIVATE HELD", "PRIVATE PROMPT", "PRIVATE TASK"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("keeps other providers, remote Ollama destinations and general Ollama entries outside the local boundary", () => {
    const chats = new Conversations(db);
    chats.touch(undefined, "cloud chat", "claude/chat:latest", false);
    chats.touch(undefined, "cloud tagged chat", "ollama/chat:cloud", false);
    updateSettings(db, { models: { providerPriority: ["ollama", "openai/chat:latest"] } });
    db.sqlite.exec("CREATE TABLE task_admissions(id TEXT PRIMARY KEY, state TEXT NOT NULL, plan TEXT NOT NULL)");
    const destination = { model: "ollama/chat:latest", place: { at: "provider", name: "Ollama" } };
    db.sqlite.prepare("INSERT INTO task_admissions VALUES(?,?,?)").run("remote", "admitted", JSON.stringify({
      main: { destination, fallback: [], inputs: [], budget: { maxTokens: 1, maxCostMicros: 1 } },
      workers: [], maxConcurrent: 1, budget: { maxTokens: 1, maxCostMicros: 1 }, localOnly: false,
    }));
    expect(findModelReferences(db, "chat:latest")).toMatchObject({ total: 0, complete: true });
  });

  it("fails closed when relevant stored data cannot be read", () => {
    db.sqlite.prepare("INSERT INTO settings(key, value, updated_at) VALUES('models.defaultProvider', 'not-json', '2026-12-30T00:00:00Z')").run();
    db.sqlite.exec("CREATE TABLE scheduler_pipelines(job_id TEXT PRIMARY KEY, version INTEGER NOT NULL, steps TEXT NOT NULL)");
    db.sqlite.prepare("INSERT INTO scheduler_pipelines VALUES('nightly', 1, '{')").run();
    db.sqlite.exec("CREATE TABLE task_admissions(id TEXT PRIMARY KEY, state TEXT NOT NULL, plan TEXT NOT NULL)");
    db.sqlite.prepare("INSERT INTO task_admissions VALUES('t1', 'admitted', '{')").run();
    const refs = findModelReferences(db, "chat:latest");
    expect(refs.total).toBe(0);
    expect(refs.complete).toBe(false);
    expect(refs.unread).toEqual([
      "scheduler_pipelines.steps", "settings.models.defaultProvider", "task_admissions.plan",
    ]);
  });

  it("counts the saved cases of Answer Eval and a reading of earlier conversations that is not at its end", () => {
    db.sqlite.exec("CREATE TABLE answer_eval_cases(id TEXT PRIMARY KEY, question TEXT NOT NULL, model TEXT NOT NULL, run_with TEXT NOT NULL)");
    const keep = db.sqlite.prepare("INSERT INTO answer_eval_cases VALUES(?, 'PRIVATE QUESTION', ?, ?)");
    keep.run("c1", "claude", "ollama/chat:latest");
    // It only answered first. Another one is asked at every run.
    keep.run("c2", "ollama/chat:latest", "claude");
    const run = db.sqlite.prepare("INSERT INTO agent_history_runs VALUES(?, ?, ?)"), by = (modelId: string) => JSON.stringify({ maker: { modelId, onDevice: true, language: "en" }, pages: [{ name: "PRIVATE PROJECT" }] });
    db.sqlite.exec("PRAGMA foreign_keys = OFF");
    run.run("r1", "working", by("ollama/chat"));
    run.run("r2", "failed", by("ollama/chat"));
    run.run("r3", "done", by("ollama/chat"));
    const refs = findModelReferences(db, "chat:latest");
    expect(refs).toMatchObject({ total: 2, complete: true, locations: [
      { kind: "answer_cases", location: "run_with", count: 1 }, { kind: "earlier_conversations", location: "unfinished_run", count: 1 },
    ] });
    expect(JSON.stringify(refs)).not.toContain("PRIVATE");
    db.sqlite.exec("UPDATE agent_history_runs SET run = 'broken'");
    expect(findModelReferences(db, "chat:latest")).toMatchObject({ complete: false, unread: ["agent_history_runs.run"] });
  });

  it("counts the models of a project profile", () => {
    const profiles = new ProjectProfileStore(db);
    profiles.createProfile({ name: "Garden", overrides: { models: { defaultProvider: "ollama/chat:latest", taskOverrides: { coding: "ollama/chat", chat: "claude" } } } });
    expect(findModelReferences(db, "chat:latest").locations).toEqual([{ kind: "settings", location: "project_profiles", count: 2 }]);
  });
});

/** These two find a place that is new. Whoever adds one reads it in `findModelReferences`, or says here why no request goes to the model because of it. */
describe("every place that can name a model", () => {
  const guard = readFileSync(new URL("./modelDeletionGuard.ts", import.meta.url), "utf8");

  it("is counted when it is a setting", () => {
    const model = "ollama/chat:latest";
    // Any text will do for these, and none is a model.
    const text = new Set(["general.assistantName", "general.voiceAnswerVoice", "advanced.backupDir", "memory.homePlugin",
      "privacy.excludeApps", "privacy.excludeNotificationApps", "privacy.excludeNotificationKeywords", "privacy.privateNames",
      // Limits and agreements by model. They ask nobody.
      "models.tokenLimits", "models.dailyTokenLimits", "models.reserves", "models.learnsConsent", "memory.openaiEmbeddingAgreed",
      // Whom Solum does not ask by itself.
      "models.providersOff",
      // Names that a CLI gets for its own models, and no CLI runs one of Ollama.
      "models.tierModels"]);
    const forgotten = Object.entries(DEFAULT_SOLUM_SETTINGS).flatMap(([section, fields]) => Object.entries(fields as object).flatMap(([field, standard]) => {
      const path = `${section}.${field}`;
      if (text.has(path) || typeof standard === "boolean" || typeof standard === "number") return [];
      const shapes = (id: string): unknown[] => typeof standard === "string" ? [id] : Array.isArray(standard) ? [[id]]
        : [...Object.keys(standard as object), "claude"].flatMap((key) => [{ [key]: id }, { [key]: { order: [id] } }, { [key]: { top: id } }, { [key]: [id] }]);
      // Most name it as Solum does, and some as Ollama does.
      const taken = [model, "chat:latest"].flatMap(shapes).flatMap((to) => {
        try { updateSettings(db, { [section]: { [field]: to } }); } catch { return []; }
        const seen = findModelReferences(db, model).total > 0;
        db.sqlite.prepare("DELETE FROM settings WHERE key = ?").run(path);
        return [seen];
      });
      return taken.length && !taken.includes(true) ? [path] : [];
    }));
    expect(forgotten).toEqual([]);
  });

  it("is read when it is a column of One DB", () => {
    const dirs = ["../", "../../../daemon/src/"].map((dir) => new URL(dir, import.meta.url));
    const sources = dirs.flatMap((dir) => readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((file) => /\.ts$/.test(file) && !/(\.(test|d)|testVault)\.ts$/.test(file)).map((file) => readFileSync(new URL(file, dir), "utf8")));
    const columns = sources.flatMap((source) => [
      ...[...source.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?([a-z_]+)\s*\(([\s\S]*?)\n?\)(?: STRICT| WITHOUT ROWID)*\s*[;`"']/g)].flatMap(([, table, body]) =>
        body!.replace(/--.*$/gm, "").split(/[,\n]/).map((part) => `${table}.${part.trim().split(/\s/)[0]}`)),
      ...[...source.matchAll(/ALTER TABLE ([a-z_]+) ADD COLUMN ([a-z_]+)/g)].map(([, table, column]) => `${table}.${column}`),
    ]);
    // By their names: a model, or JSON that says how something will be done.
    const found = [...new Set(columns)].filter((column) => /\.(\w*model\w*|\w*run_with\w*|\w*chosen\w*|\w*runner\w*|\w*reach|\w*plan\w*|\w*steps?|run|\w*override\w*|\w*maker\w*|\w*config\w*|\w*options?|\w*choices?|\w*spec|\w*providers?)$/.test(column));
    // What has happened, what is counted, and what is chosen among other things than models.
    const uses = new Set([
      "answer_eval_cases.model", "answer_eval_results.model", "answer_feedback.model", "conversation_turns.model_used", "home_conversation_summaries.model", "model_usage.model", "team_log.model",
      "forest_proposals.author_model", "memory_vectors.model", "model_limits.model", "task_api_tokens.model", "calendars.chosen", "calendar_task_lists.chosen", "extensions.spec", "agent_history_records.provider",
      // Models of companies, and beside `reach`, which says where a waiting message may go.
      "model_api_keys.chosen", "model_api_keys.models", "chat_queue.chosen",
      // The index of the search by meaning with OpenAI: it names its OpenAI embedding model, which no CLI or Ollama runs.
      "meaning_embeddings.model", "meaning_items.model", "meaning_builds.model",
    ]);
    const read = (column: string) => { const [table, name] = column.split(".") as [string, string]; return guard.includes(table) && new RegExp(`\\b${name}\\b`).test(guard); };
    expect(found.length).toBeGreaterThan(20);
    expect(found.filter((column) => !uses.has(column) && !read(column))).toEqual([]);
    expect([...uses].filter((column) => !found.includes(column))).toEqual([]);
  });

  it("is no note of Solum among the settings", () => {
    const about = Object.keys(RESTORED.keys).filter((key) => /model|auto|ollama|answer|summar|caption|voice/i.test(key));
    // Files of programs, what is being downloaded, which has a look of its own, and cleanups that were done once.
    expect(about.sort()).toEqual(["auto.listCleared", "models.learnsCleared", "models.programs", "ollama.downloads"]);
  });
});
