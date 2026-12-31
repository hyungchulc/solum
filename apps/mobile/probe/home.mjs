// The computer of the probe: a real solumd, an https address in front of its door as Tailscale Serve would be, and small orders over HTTP for the flows.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
const [host, dir] = process.argv.slice(2), HTTPS = 9443, DOOR = 47824, APP = 4317, ADDRESS = `https://${host}:${HTTPS}`;
mkdirSync(`${dir}/workspace`, { recursive: true });
const daemon = spawn(process.execPath, ["packages/daemon/dist/server.js"], { cwd: "../..", env: { ...process.env, PATH: `${import.meta.dirname}:${process.env.PATH}`, SOLUM_PORT: `${APP}`, SOLUM_WORKSPACE_DIR: `${dir}/workspace` }, stdio: "inherit" });
daemon.on("exit", (code) => process.exit(code ?? 1));
let key = "";
async function app(method, route, body) {
  const res = await fetch(`http://127.0.0.1:${APP}/api/${route}`, { method, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", ...(key && { "X-Solum-Workspace": key }) }, ...(body && { body: JSON.stringify(body) }) });
  const data = await res.json();
  if (!res.ok) throw new Error(`${route}: ${JSON.stringify(data)}`);
  return data;
}
for (;;) try { key = (await app("GET", "bootstrap")).workspaceKey; break; } catch { await new Promise((next) => setTimeout(next, 300)); }
await app("PATCH", "devices", { enabled: true, port: DOOR, address: ADDRESS });
const today = new Date().toLocaleDateString("sv-SE");
for (const [title, dueAt] of [["Water the garden", today], ["Send the parcel", "2026-12-01"]]) await app("POST", "records", { type: "task", title, body: "", status: "todo", dueAt, tags: [] });
await app("PATCH", "settings", { models: { defaultProvider: "claude", routingMode: "manual" } });
await app("POST", "records", { type: "event", title: "Flight to Oslo", body: "", status: "todo", startAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), endAt: new Date(Date.now() + 3 * 86_400_000 + 7_200_000).toISOString(), tags: [] });
let on = true;
https.createServer({ key: readFileSync(`${dir}/key.pem`), cert: readFileSync(`${dir}/cert.pem`) }, (req, res) => {
  if (req.url === "/page") { res.setHeader("content-type", "text/html"); res.end("<title>A page about herons</title><h1 style='font-size:60px'>Herons</h1>"); return; }
  if (!on) { req.socket.destroy(); return; }
  console.log("phone:", req.method, req.url, JSON.stringify({ origin: req.headers.origin, agent: req.headers["user-agent"], cookie: req.headers.cookie }));
  req.pipe(http.request({ host: "127.0.0.1", port: DOOR, method: req.method, path: req.url, headers: req.headers }, (from) => { res.writeHead(from.statusCode, from.headers); from.pipe(res); }).on("error", () => { res.writeHead(502); res.end("Bad Gateway"); }));
}).listen(HTTPS, "0.0.0.0");
const orders = {
  code: async () => (await app("POST", "devices/code")).code,
  allow: async () => { const { waiting } = await app("GET", "devices"); await app("POST", `devices/waiting/${waiting[0].id}`); return waiting[0].name + " " + waiting[0].check; },
  end: async () => { const { devices } = await app("GET", "devices"); await app("DELETE", `devices/${devices.at(-1).id}`); return "ended"; },
  soon: async () => { const at = new Date(Math.ceil(Date.now() / 60_000) * 60_000 + 60_000); await app("POST", "records", { type: "task", title: "Call the bank", body: "", status: "todo", dueAt: at.toISOString(), tags: [] }); return at.toISOString(); },
  reads: async () => { const { devices } = await app("GET", "devices"); await app("PATCH", `devices/${devices.at(-1).id}`, { reads: { kinds: ["task", "note"], tags: null } }); const note = (await app("GET", "bootstrap")).records.find(({ title }) => title === "Herons"); if (!note) await app("POST", "records", { type: "note", title: "Herons", body: "They are **grey** and [slow](https://birds.example).", tags: ["birds"] }); return "reads"; },
  other: async () => { const { id } = (await app("GET", "bootstrap")).records.find(({ title }) => title === "Herons"); await app("PATCH", `records/${id}`, { body: "Changed on the computer" }); return "changed"; },
  heron: async () => JSON.stringify((await app("GET", "bootstrap")).records.filter(({ title }) => /Heron/.test(title)).map(({ title, body, tags }) => [title, body, tags])),
  tasks: async () => JSON.stringify((await app("GET", "bootstrap")).records.filter(({ type }) => type === "task").map(({ title, status }) => [title, status])),
  chat: async () => JSON.stringify((await app("GET", "home/conversation")).turns.map(({ message, reply, device }) => [message, reply, device])),
  off: () => { on = false; return "off"; }, on: () => { on = true; return "on"; },
  notes: async () => JSON.stringify((await app("GET", "bootstrap")).records.filter(({ type, properties }) => type === "note" && properties?.device).map(({ title, body, tags }) => [title, body, tags])),
};
http.createServer(async (req, res) => { try { res.end(`${await orders[req.url.slice(1)]()}`); } catch (error) { res.statusCode = 500; res.end(String(error)); } }).listen(9500, "127.0.0.1", () => writeFileSync(`${dir}/ready`, ""));
