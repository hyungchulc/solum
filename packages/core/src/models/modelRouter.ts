import { executeCliModel, type CliMetrics, type CliRunner } from "./cliExecutor.js";
import { composeSystemHarness, createDefaultSystemHarness } from "../harness/systemHarness.js";
import { randomUUID } from "node:crypto";
import { access, constants, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";
import type { ComposedHarnessPrompt, LiveDashboardSpec, ModelProviderInfo } from "../types.js";

async function executable(command: string) {
  const extensions = process.platform === "win32"
    ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const ext of extensions) {
      const path = join(dir, command + ext);
      try {
        await access(path, constants.X_OK);
        if ((await stat(path)).isFile()) return true;
      } catch {
        // Continue to later PATH entries.
      }
    }
  }
  return false;
}

export async function detectAvailableModels(): Promise<ModelProviderInfo[]> {
  const names = { claude: "Claude", codex: "Codex", grok: "Grok", agy: "Gemini", "cursor-agent": "Cursor", ollama: "Ollama" };
  const providers = await Promise.all(Object.entries(names).map(async ([command, name]): Promise<ModelProviderInfo> => {
    const available = await executable(command);
    return {
      id: command, name, kind: command === "ollama" ? "local" : "cli", command, available,
      note: available ? "Found on PATH. Authentication and models are unchecked." : "Command unavailable on PATH.",
    };
  }));
  return [
    { id: "solum-local", name: "Solum Local", kind: "builtin", available: true,
      note: "Offline workspace search and live dashboards." },
    ...providers,
  ];
}

function dashboard(prompt: string): LiveDashboardSpec {
  const timestamp = new Date().toISOString();
  const tag = prompt.match(/(?:^|\s)#([\p{L}\p{N}_-]+)/u)?.[1];
  const scope = tag ? { tag } : {};
  const tasks = { type: "task", ...scope } as const;
  return {
    id: randomUUID(), title: tag ? "#" + tag + " overview" : "Workspace overview",
    description: "Track task progress, projects and events in One DB.",
    prompt, createdAt: timestamp, updatedAt: timestamp,
    widgets: [
      { id: "tasks", kind: "kpi", title: "Tasks", metric: "count", query: tasks },
      { id: "overdue", kind: "kpi", title: "Overdue tasks", metric: "overdue", query: tasks },
      { id: "completion", kind: "kpi", title: "Completed tasks", metric: "completed_pct", query: tasks },
      { id: "progress", kind: "status_bar", title: "Tasks by status", query: tasks },
      { id: "projects", kind: "record_list", title: "Projects", query: { ...scope, type: "project", limit: 8 } },
      { id: "events", kind: "timeline", title: "Events", query: { ...scope, type: "event", limit: 10 } },
    ],
  };
}

export async function generateAssistantReply(input: {
  message: string;
  modelId: string;
  cwd?: string;
  contextSnippets: string[];
  systemHarness?: ComposedHarnessPrompt | string;
  recordStats: { total: number; tasks: number; projects: number; events: number };
}, runner?: CliRunner): Promise<{ reply: string; modelUsed: string; generatedDashboard?: LiveDashboardSpec; metrics?: CliMetrics; harnessVersion?: number; systemHarness?: ComposedHarnessPrompt | string }> {
  const systemHarness = input.systemHarness ?? composeSystemHarness({ state: createDefaultSystemHarness(), providerId: input.modelId });
  if (input.modelId !== "solum-local") return executeCliModel({ providerId: input.modelId, message: input.message, contextSnippets: input.contextSnippets, cwd: input.cwd, systemHarness }, runner);
  // The local responder is deterministic retrieval, not an instruction-following LLM.
  // Preserve the applied policy snapshot; reference text is never executed or promoted to instructions.
  const harnessMetadata = { systemHarness, harnessVersion: typeof systemHarness === "string" ? undefined : systemHarness.version };
  const { message, contextSnippets, recordStats } = input;
  const modelUsed = "solum-local";
  if (/dashboard|대시보드|overview|tracker/i.test(message)) {
    const generatedDashboard = dashboard(message);
    return { reply: "Created “" + generatedDashboard.title + "” with live One DB queries.", modelUsed, generatedDashboard, ...harnessMetadata };
  }
  const words = new Set(message.toLowerCase().match(/[\p{L}\p{N}]+/gu));
  const snippets = [...new Set(contextSnippets.map(value => value.trim()).filter(Boolean))]
    .map(text => ({ text, score: [...words].filter(word => text.toLowerCase().includes(word)).length }))
    .sort((a, b) => b.score - a.score).slice(0, 4);
  const { total, tasks, projects, events } = recordStats;
  const counts = `One DB has ${total} records, including ${tasks} tasks, ${projects} projects and ${events} events.`;
  const reply = snippets.length
    ? "From your workspace\n\n" + snippets.map(item => "- " + item.text).join("\n")
    : "I couldn’t find supporting notes for that question. " + counts + " Try a project name or a tag.";
  return { reply, modelUsed, ...harnessMetadata };
}
