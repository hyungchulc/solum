import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Stand-ins for `claude`, `codex` and, with `more`, `grok`. Who is signed in is in a file of the folder that they are told to use, as `who.json`, and every
 * start is written down in `starts.jsonl` with its folder and every variable of its maker, since one could carry another login.
 */
export function installPrograms(dir: string, more: { grok?: boolean } = {}): void {
  mkdirSync(dir, { recursive: true });
  const head = `#!${process.execPath}
const fs = require("node:fs"), path = require("node:path"), args = process.argv.slice(2), said = args.join(" "), DIR = ${JSON.stringify(dir)};
const flag = (name) => fs.existsSync(path.join(DIR, name));
const start = (program, home) => fs.appendFileSync(path.join(DIR, "starts.jsonl"), JSON.stringify({ program, args, home, env: Object.keys(process.env).filter((name) => ({ claude: /^(ANTHROPIC|CLAUDE|AWS_BEARER)/, codex: /^(OPENAI|CODEX)/, grok: /^(GROK|XAI)/ })[program].test(name)).sort() }) + "\\n");
const who = (home) => { try { return JSON.parse(fs.readFileSync(path.join(home, "who.json"), "utf8")); } catch { return null; } };
const line = (value) => console.log(JSON.stringify(value));
`;
  const claude = `${head}
const home = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, ".claude"); start("claude", home);
const me = who(home);
if (said === "--help") { console.log("  --model <model>  Model for the session. Provide an alias (e.g. 'opus' or 'sonnet')\\n  --effort <level>  low, medium, high"); process.exit(0); }
if (said === "auth status") {
  line({ loggedIn: !!me, authMethod: me ? me.method ?? "claude.ai" : "none", ...(me && { email: me.email, orgId: me.org ?? "org-" + me.email, orgName: me.organization, subscriptionType: "max" }), ...(!flag("old-claude") && { configDirectory: home }) });
  process.exit(me ? 0 : 1);
}
if (said === "auth login") { fs.writeFileSync(path.join(home, "who.json"), fs.readFileSync(path.join(DIR, "next.json"))); process.exit(0); }
if (said === "auth logout") { if (flag("no-logout")) process.exit(1); fs.rmSync(path.join(home, "who.json"), { force: true }); process.exit(0); }
if (args.includes("--input-format")) {
  // Asked for its usage. It gets no message then, and names nobody.
  require("node:readline").createInterface({ input: process.stdin }).once("line", (text) => {
    const { request_id, request } = JSON.parse(text);
    if (request.subtype !== "get_usage") process.exit(9);
    if (flag("claude-swap")) fs.writeFileSync(path.join(home, "who.json"), JSON.stringify({ email: "other@example.com" }));
    line({ type: "control_response", response: { subtype: "success", request_id, response: { rate_limits: { five_hour: { utilization: 1 }, seven_day: { utilization: me.used ?? 10, resets_at: new Date(Date.now() + (me.hours ?? 24) * 3600000).toISOString() } } } } });
  });
  return;
}
const input = fs.readFileSync(0, "utf8"), used = me && me.used;
if (!me) { line({ type: "result", is_error: true, result: "Not logged in · Please run /login" }); process.exit(1); }
const info = (status) => line({ type: "rate_limit_event", rate_limit_info: { status, rateLimitType: "seven_day", utilization: (me.used ?? 10) / 100, resetsAt: Math.floor(Date.now() / 1000) + 86400 } });
if (me.used === 100) { info("rejected"); line({ type: "result", is_error: true, result: "You've hit your weekly limit" }); process.exit(1); }
info("allowed");
line({ type: "result", is_error: false, result: "From " + me.email + (flag("echo") ? ": " + input : ""), usage: { input_tokens: 10, output_tokens: 5 } });
`;
  const codex = `${head}
const home = process.env.CODEX_HOME || path.join(process.env.HOME, ".codex"); start("codex", home);
const me = who(home), words = said.replace('-c cli_auth_credentials_store="file" ', "");
if (words === "login status") { console.error(me ? "Logged in using ChatGPT" : "Not logged in"); process.exit(me ? 0 : 1); }
if (words === "login") { fs.writeFileSync(path.join(home, "who.json"), fs.readFileSync(path.join(DIR, "next.json"))); process.exit(0); }
if (words === "logout") { fs.rmSync(path.join(home, "who.json"), { force: true }); process.exit(0); }
if (words.startsWith("app-server --listen stdio:// -c features.")) {
  let asked = 0;
  require("node:readline").createInterface({ input: process.stdin }).on("line", (text) => {
    const { id, method } = JSON.parse(text);
    if (method === "initialize") line({ id, result: {} });
    else if (method === "account/read") {
      const now = flag("codex-swap") && ++asked > 1 ? { email: "other@example.com" } : me;
      line(flag("old-codex") ? { id, error: { code: -32601 } } : { id, result: { account: now && { type: "chatgpt", email: now.email, planType: "plus", workspaceName: now.organization }, userId: now && "user-" + now.email } });
    } else if (method === "account/rateLimits/read") line({ id, result: { rateLimits: { limitId: "codex", primary: { windowDurationMins: me.hours ? 10080 : 300, usedPercent: me.used ?? 5, resetsAt: Math.floor(Date.now() / 1000) + (me.hours ?? 1) * 3600 } } } });
  });
} else {
  fs.readFileSync(0);
  if (!me) { line({ type: "turn.failed", error: { message: "401 Unauthorized" } }); process.exit(1); }
  line({ type: "item.completed", item: { type: "agent_message", text: "From " + me.email } }); line({ type: "turn.completed", usage: { input_tokens: 7, output_tokens: 3 } });
}
`;
  // It takes an unknown word for a message, names no account, and ends "models" with 0 in any case, as its source does.
  const grok = `${head}
const home = process.env.GROK_HOME || path.join(process.env.HOME, ".grok"); start("grok", home);
const me = who(home);
if (said === "--help") console.log("Grok\\n\\nUsage: grok [OPTIONS] [COMMAND]\\n\\nCommands:\\n  login    Sign in to Grok\\n  logout   Sign out and clear cached credentials\\n" + (flag("old-grok") ? "" : "  models   List available models and exit\\n") + "  agent    Run without the terminal\\n\\nOptions:\\n  --model <MODEL>  Model ID");
else if (said === "models") console.log((process.env.XAI_API_KEY ? "You are using XAI_API_KEY." : me ? "You are logged in with grok.com." : "You are not authenticated.") + "\\n\\nDefault model: grok-9");
else if (said === "login") fs.writeFileSync(path.join(home, "who.json"), fs.readFileSync(path.join(DIR, "next.json")));
else if (said === "logout") fs.rmSync(path.join(home, "who.json"), { force: true });
else if (said === "agent --no-leader stdio") require("node:readline").createInterface({ input: process.stdin }).on("line", (text) => {
  const { id, method } = JSON.parse(text);
  line({ jsonrpc: "2.0", id, ...(method === "initialize" ? { result: { protocolVersion: 1 } } : method !== "_x.ai/billing" ? { error: { code: -32601 } } : !me ? { error: { code: -32000, message: "Authentication required" } }
    : { result: { config: { creditUsagePercent: me.used ?? 5, currentPeriod: { end: new Date(Date.now() + 86400000).toISOString() } } } }) });
});
else process.exit(2);
`;
  for (const [name, body] of Object.entries({ claude, codex, ...(more.grok && { grok }) })) { writeFileSync(join(dir, name), body); chmodSync(join(dir, name), 0o755); }
}
