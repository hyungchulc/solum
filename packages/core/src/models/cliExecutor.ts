import { execFile } from "node:child_process";
import type { ComposedHarnessPrompt, UsageProvenance } from "../types.js";
import { buildHarnessCliPrompt } from "../harness/systemHarness.js";
import { OFFICIAL_CLI_COMMANDS, isLocalProvider } from "./autoRouter.js";

export interface CliMetrics { inputTokens: number; outputTokens: number; costUsd: number; provenance: UsageProvenance }
export type CliRunner = (command: string, args: string[], cwd?: string) => Promise<string>;
export class ModelExecutionError extends Error {
  constructor(message: string, readonly rateLimited = false) { super(message); }
}

/** No shell, login flow, credential reads, API client, or permission bypass. The CLI owns its session. */
const runCli: CliRunner = (command, args, cwd) => new Promise((resolve, reject) => {
  const child = execFile(command, args, { cwd, timeout: 120_000, maxBuffer: 4 * 1024 * 1024,
    windowsHide: true, ...(command === "ollama" ? { env: { ...process.env, OLLAMA_HOST: "127.0.0.1:11434" } } : {}),
  }, (error, stdout, stderr) => {
    if (error) {
      // Persist a safe diagnostic, never arbitrary CLI stderr that could contain account details.
      const rateLimited = /rate.?limit|too many requests|quota.?exceeded|\b429\b/i.test(stderr + stdout);
      reject(new ModelExecutionError(rateLimited ? `${command} reported a rate limit.` : `${command} failed. Check its installation and existing CLI login.`, rateLimited));
    } else resolve(stdout);
  });
  child.stdin?.end();
});

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Parse only CLI-owned result/event schemas; text containing JSON is not itself usage evidence. */
export function parseCliOutput(providerId: string, stdout: string, prompt: string): { reply: string; metrics: CliMetrics } {
  let events: Record<string, unknown>[];
  try { events = [object(JSON.parse(stdout))]; }
  catch { events = stdout.split("\n").flatMap(line => { try { return [object(JSON.parse(line))]; } catch { return []; } }); }
  let reply = "", inputTokens: number | undefined, outputTokens: number | undefined, costUsd: number | undefined;
  for (const event of events) {
    if (event.is_error === true || event.type === "error" || event.type === "turn.failed" || event.status === "ERROR") {
      const rateLimited = /rate.?limit|too many requests|quota.?exceeded|\b429\b/i.test(JSON.stringify(event));
      throw new ModelExecutionError(rateLimited ? `${providerId} reported a rate limit.` : `${providerId} returned an error. Check its CLI login.`, rateLimited);
    }
    const item = object(event.item);
    if (event.type === "item.completed" && item.type === "agent_message" && typeof item.text === "string") reply += (reply ? "\n" : "") + item.text;
    for (const key of ["result", "response", "text"] as const) if (typeof event[key] === "string") reply = event[key] as string;
    const usage = object(event.usage);
    if (finite(usage.input_tokens) && finite(usage.output_tokens)) {
      const cached = ["claude", "grok"].includes(providerId)
        ? [usage.cache_read_input_tokens, usage.cache_creation_input_tokens].filter(finite).reduce((sum, count) => sum + count, 0) : 0;
      inputTokens = usage.input_tokens + cached; outputTokens = usage.output_tokens;
    }
    if (finite(event.total_cost_usd)) costUsd = event.total_cost_usd;
    else if (finite(usage.cost_usd)) costUsd = usage.cost_usd;
  }
  if (!events.length) reply = stdout.trim();
  if (!reply.trim()) throw new ModelExecutionError(`${providerId} returned no assistant text.`);
  const measuredTokens = inputTokens !== undefined && outputTokens !== undefined;
  inputTokens ??= Math.ceil(prompt.length / 4);
  outputTokens ??= Math.ceil(reply.length / 4);
  const measuredCost = costUsd !== undefined || isLocalProvider(providerId);
  // A conservative planning estimate, not a subscription bill or provider price quote.
  costUsd ??= isLocalProvider(providerId) ? 0 : (inputTokens * 3 + outputTokens * 15) / 1_000_000;
  return { reply, metrics: { inputTokens, outputTokens, costUsd,
    provenance: measuredTokens && measuredCost ? "measured" : "estimated" } };
}

export async function executeCliModel(input: { providerId: string; message: string; contextSnippets: string[]; cwd?: string; systemHarness?: ComposedHarnessPrompt | string }, runner: CliRunner = runCli) {
  const { providerId } = input;
  if (!OFFICIAL_CLI_COMMANDS.some(command => command === providerId)) throw new ModelExecutionError("Only official installed CLI providers can execute.");
  const { prompt, harnessVersion } = buildHarnessCliPrompt(input);
  let args: string[];
  switch (providerId) {
    case "codex": args = ["exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check", prompt]; break;
    case "claude": args = ["-p", prompt, "--output-format", "json", "--tools", ""]; break;
    case "cursor-agent": args = ["--print", "--mode", "ask", "--output-format", "json", prompt]; break;
    case "ollama": {
      const listing = await runner("ollama", ["list"], input.cwd);
      const model = listing.split("\n").slice(1).map(line => line.trim().split(/\s+/)[0]).find(name => name && !name.includes("cloud") && !name.startsWith("-"));
      if (!model) throw new ModelExecutionError("Ollama has no installed local model. Install one with its CLI first.");
      args = ["run", model, prompt]; break;
    }
    case "grok": args = ["-p", prompt, "--output-format", "json", "--tools", "", "--deny", "MCPTool", "--disallowed-tools", "Agent"]; break;
    case "agy": args = ["-p", prompt, "--output-format", "json", "--settings", '{"agentMode":"","toolPermission":"strict"}']; break;
    default: throw new ModelExecutionError("Unsupported CLI provider.");
  }
  const result = parseCliOutput(providerId, await runner(providerId, args, input.cwd), prompt);
  return { ...result, modelUsed: providerId, harnessVersion };
}
