// For tests. Stands in for `claude`, or for `codex` under that name: it reaches the tools of Solum as the real one is told to,
// and then does what the file `act` beside it says. `asked` has what it was started with, and `told` what the tools have answered.
const fs = require("node:fs"), args = process.argv.slice(2), dir = __dirname, codex = require("node:path").basename(__filename) === "codex";
const input = fs.readFileSync(0, "utf8");
fs.writeFileSync(dir + "/asked", JSON.stringify({ args, input, cwd: process.cwd(), files: fs.readdirSync(process.cwd()), system: codex ? "" : fs.readFileSync("instructions.txt", "utf8"), env: process.env }));
let url, authorization;
if (codex) {
  const settings = Object.fromEntries(args.flatMap((arg, at) => arg === "-c" ? [args[at + 1].split(/=(.*)/s).slice(0, 2)] : []));
  url = JSON.parse(settings["mcp_servers.solum_forest.url"]); authorization = "Bearer " + process.env[JSON.parse(settings["mcp_servers.solum_forest.bearer_token_env_var"])];
} else {
  const server = JSON.parse(fs.readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8")).mcpServers.solum_forest;
  url = server.url; authorization = server.headers.Authorization.replace(/\$\{(\w+)\}/, (_, name) => process.env[name]);
}
fs.writeFileSync(dir + "/server", JSON.stringify({ url, authorization }));
let id = 0;
const rpc = async (method, params, headers = {}) => { const reply = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: authorization, ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) }); return reply.ok ? (await reply.json()).result : reply.status; };
const say = (event) => console.log(JSON.stringify(event));
const use = async (name, input) => {
  if (codex) say({ type: "item.started", item: { type: "mcp_tool_call", server: "solum_forest", tool: name } }); else say({ type: "assistant", message: { content: [{ type: "tool_use", name: "mcp__solum_forest__" + name, input }] } });
  const { content, isError } = await rpc("tools/call", { name, arguments: input });
  fs.appendFileSync(dir + "/told", JSON.stringify({ name, text: content[0].text, isError }) + "\n");
  return content[0].text;
};
const write = (path, text) => use("write", { path, text });
const end = (text) => { if (codex) { say({ type: "item.completed", item: { type: "agent_message", text } }); say({ type: "turn.completed", usage: { input_tokens: 100, output_tokens: 5 } }); } else say({ type: "result", is_error: false, result: text, usage: { input_tokens: 100, output_tokens: 5 }, total_cost_usd: 0.25 }); };
(async () => {
  await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } });
  const { tools } = await rpc("tools/list", {});
  if (!codex) say({ type: "system", subtype: "init", tools: tools.map(({ name }) => "mcp__solum_forest__" + name) });
  await eval("(async () => {" + fs.readFileSync(dir + "/act", "utf8") + "})()");
})();
