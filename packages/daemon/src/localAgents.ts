import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assertExecutionAllowed, OWN_CLIS, OWN_CLI_NAMES } from "@solum/core";
import type { SolumContext } from "./app.js";
import { HttpError } from "./refuse.js";
import { reqEnum, reqString, type Input } from "./validate.js";

/**
 * "Agents on this computer" in Connections (#823): lets an agent in, puts Solum into its settings with the command of its maker, and
 * takes both back. `solum-mcp` asks `LocalAgents` for each request. The address `/mcp` has nothing to do with it and stays as it is.
 */

/** What such an agent starts. From the sources, it is the program that was built last. */
export const MCP_PROGRAM = { node: process.execPath, entry: ["./mcpStdio.js", "../dist/mcpStdio.js"].map((name) => fileURLToPath(new URL(name, import.meta.url))).find(existsSync) ?? "" };

const UI_ACTOR = "desktop_ui", ACTIONS = ["add", "remove"] as const;
interface Call { ctx: SolumContext; params: string[]; body: Input; managed?: boolean; taskAuthorized?: boolean }

function authorize({ db }: SolumContext, target: string) {
  assertExecutionAllowed({ action: "settings_change", target, provenance: "user_direct", actor: UI_ACTOR }, (decision) => db.recordAudit({ ...decision, actor: UI_ACTOR }));
}

/** Letting one in is for the user alone: in the packaged app only over the transport of this start and for the workspace that is open. */
function requireOwner({ managed, taskAuthorized }: Call) {
  if (managed && !taskAuthorized) throw new HttpError(403, "Authenticated workspace request required.");
}

/** For an agent that Solum knows no command for. Its key is made here and stays in its file: no answer has it. */
export async function addLocalAgent(call: Call) {
  requireOwner(call);
  const { ctx, body } = call, name = reqString(body, "name");
  authorize(ctx, `let in the agent ${name.replace(/\p{C}/gu, " ").slice(0, 100)} on this computer`);
  const { id } = await ctx.agentEntries.create(name);
  return { id, state: await ctx.agentEntries.state() };
}

/** Taking back always works. */
export async function removeLocalAgent({ ctx, params }: Call) {
  const agent = ctx.localAgents.get(params[0]!);
  if (!agent) throw new HttpError(404, "Agent not found.");
  authorize(ctx, `take back the agent ${agent.name} on this computer`);
  ctx.localAgents.remove(agent.id);
  return { state: await ctx.agentEntries.state() };
}

export const previewAgentEntry = async ({ ctx, body }: Call) => ({ preview: await ctx.agentEntries.preview(reqEnum(body, "action", ACTIONS), reqEnum(body, "cli", OWN_CLIS)) });

export async function applyAgentEntry(call: Call) {
  const { ctx, body } = call, action = reqEnum(body, "action", ACTIONS), cli = reqEnum(body, "cli", OWN_CLIS), id = reqString(body, "id"), digest = reqString(body, "digest");
  if (action === "add") requireOwner(call);
  authorize(ctx, action === "add" ? `add Solum to ${OWN_CLI_NAMES[cli]} and let that agent in` : `take back the agent ${OWN_CLI_NAMES[cli]} and take Solum out of its settings`);
  const result = await ctx.agentEntries[action]({ cli, id }, digest);
  return { result, state: await ctx.agentEntries.state() };
}
