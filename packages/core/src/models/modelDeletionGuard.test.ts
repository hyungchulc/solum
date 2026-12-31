import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Conversations } from "../db/conversations.js";
import { installHomeConversationSchema } from "../db/homeConversationSchema.js";
import { OneDb } from "../db/oneDb.js";
import { updateSettings } from "../settings/settings.js";
import { findModelReferences } from "./modelDeletionGuard.js";

let root: string, db: OneDb;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "solum-model-references-")); db = new OneDb({ workspaceDir: join(root, "workspace") }); });
afterEach(() => { db.close(); rmSync(root, { recursive: true, force: true }); });

const emptyCounts = { settings: 0, home_conversation: 0, conversations: 0, waiting_messages: 0, scheduled_jobs: 0, tasks: 0 };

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

    // Sent on Home during an answer: it goes out by itself, and a held one does not.
    for (const state of ["waiting", "held"]) db.sqlite.prepare("INSERT INTO home_next (id, message, on_device, chosen, files, help, policy, authorized, state, revision, created_at) VALUES (?, 'PRIVATE NEXT', 1, 'ollama/chat:latest', '[]', '{}', '', 0, ?, 1, '')").run(state, state);

    const refs = findModelReferences(db, "chat:latest");
    expect(refs.complete).toBe(true);
    expect(refs.counts).toEqual({
      settings: 1, home_conversation: 3, conversations: 1, waiting_messages: 1, scheduled_jobs: 2, tasks: 4,
    });
    expect(refs.total).toBe(12);
    expect(refs.locations).toEqual([
      { kind: "settings", location: "models.defaultProvider", count: 1 },
      { kind: "home_conversation", location: "active_turn", count: 1 },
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
    for (const secret of ["PRIVATE CHAT", "PRIVATE SECOND", "PRIVATE DRAFT", "PRIVATE ACTIVE", "PRIVATE NEXT", "PRIVATE WAITING", "PRIVATE HELD", "PRIVATE PROMPT", "PRIVATE TASK"]) {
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
});
