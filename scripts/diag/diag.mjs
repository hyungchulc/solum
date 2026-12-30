import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const core = (f) => import(new URL(`../../packages/core/dist/${f}`, import.meta.url).href);
const { WindowsCredentialVault, credentialManagerAvailable, findPowerShell } = await core("security/windowsCredentialManager.js");
const ps = findPowerShell(), root = mkdtempSync(join(tmpdir(), "diag-"));
const small = { PATH: join(process.execPath, ".."), HOME: root, USERPROFILE: root, TEMP: root };
const time = (name, work) => { const t = performance.now(); const r = work(); console.log(`== ${name}: ${Math.round(performance.now() - t)} ms`); return r; };
const show = (r) => console.log(JSON.stringify({ status: r.status, signal: r.signal, error: r.error?.code, out: r.stdout?.slice(0, 1500), err: r.stderr?.slice(0, 3000) }, null, 1));
let args;
credentialManagerAvailable(process.env, (a) => { args = a; return { status: 1, stdout: "", stderr: "" }; });
console.log("length of the command line", args.join(" ").length);
show(time("ping", () => spawnSync(ps, args, { encoding: "utf8", input: '{"op":"ping"}', timeout: 30000, windowsHide: true })));
show(time("ping again", () => spawnSync(ps, args, { encoding: "utf8", input: '{"op":"ping"}', timeout: 30000, windowsHide: true })));
const pick = (...names) => Object.fromEntries(Object.entries(process.env).filter(([name]) => names.some((one) => one.toLowerCase() === name.toLowerCase())));
const every = Object.keys(process.env); console.log(every.join(" "));
const more = { nothing: {}, ProgramData: pick("ProgramData", "ALLUSERSPROFILE"), SystemDrive: pick("SystemDrive"), windir: pick("windir"), PSModulePath: pick("PSModulePath"), ProgramFiles: pick("ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432"),
  path: pick("PATH"), user: pick("USERPROFILE", "HOMEDRIVE", "HOMEPATH", "USERNAME", "USERDOMAIN", "APPDATA", "LOCALAPPDATA"), PUBLIC: pick("PUBLIC"), machine: pick("OS", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "COMPUTERNAME", "PATHEXT", "ComSpec"), all: process.env };
await Promise.all(Object.entries(more).map(([name, add]) => new Promise((resolve) => {
  const t = performance.now(), env = { ...small }; for (const [k, v] of Object.entries(add)) { for (const old of Object.keys(env)) if (old.toLowerCase() === k.toLowerCase()) delete env[old]; env[k] = v; }
  const child = spawn(ps, ["-NoProfile", "-NonInteractive", "-Command", "[int](New-Object IO.DriveInfo 'D').DriveType"], { env, stdio: ["ignore", "ignore", "ignore"], windowsHide: true });
  child.on("close", () => { console.log(`small with ${name}: ${Math.round(performance.now() - t)} ms`); resolve(); });
})));

writeFileSync(join(root, "watch.mjs"), `
import cp from "node:child_process"; import { syncBuiltinESMExports } from "node:module"; import { Worker } from "node:worker_threads";
const began = performance.now(), at = () => Math.round(performance.now() - began);
for (const name of ["spawnSync", "execFileSync", "spawn", "execFile"]) { const real = cp[name]; cp[name] = function (...a) { const t = at(); console.error("[" + t + "] " + name + " " + a[0] + " " + JSON.stringify(a[1])?.slice(0, 160)); try { return real.apply(this, a); } finally { console.error("[" + at() + "] back from " + name); } }; cp[name][Symbol.for("nodejs.util.promisify.custom")] = real[Symbol.for("nodejs.util.promisify.custom")]; }
syncBuiltinESMExports();
new Worker(\`
const { Session } = require("node:inspector"); const s = new Session(); s.connectToMainThread();
s.on("Debugger.paused", ({ params }) => { process._rawDebug("PAUSED " + params.callFrames.slice(0, 14).map((f) => f.functionName + " " + f.url.split("/").slice(-3).join("/") + ":" + (f.location.lineNumber + 1)).join("\\\\n   ")); s.post("Debugger.resume"); });
s.post("Debugger.enable");
setTimeout(() => { process._rawDebug("asking for a pause"); s.post("Debugger.pause"); s.post("Runtime.evaluate", { expression: "process._rawDebug('active: ' + process.getActiveResourcesInfo().join())" }); }, 15000);
setTimeout(() => {}, 100000).unref();
\`, { eval: true }).unref();
`);
async function solumd(name, env) {
  console.log(`\n==== solumd, ${name}`);
  const began = performance.now(), child = spawn(process.execPath, ["--no-warnings", "--import", pathToFileURL(join(root, "watch.mjs")).href, "packages/daemon/dist/server.js"], { env: { ...env, SOLUM_WORKSPACE_DIR: join(root, name), SOLUM_PORT: "0" === "1" ? "" : String(41000 + Math.floor(Math.random() * 9000)) }, stdio: ["ignore", "pipe", "pipe"] });
  await new Promise((resolve) => {
    const timer = setTimeout(() => { console.log("over after 45 s"); child.kill(); }, 45000);
    for (const s of [child.stdout, child.stderr]) s.setEncoding("utf8").on("data", (d) => { process.stdout.write(d); if (d.includes("listening on")) { console.log(`ready after ${Math.round(performance.now() - began)} ms`); child.kill(); } });
    child.on("close", () => { clearTimeout(timer); resolve(); });
  });
}
await solumd("full", process.env);

console.log("\n==== who holds the output");
const { runnable } = await import("../testing/stand-in.mjs");
const helper = `setInterval(() => {}, 1000); setTimeout(() => process.exit(), 12000)`;
const script2 = (detached) => `#!${process.execPath}\nconst helper = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(helper)}], { stdio: "ignore", detached: ${detached} }); helper.unref(); console.log("hello", helper.pid);`;
for (const detached of [true, false]) for (const direct of [false, true]) {
  const path = runnable(join(root, `p${detached}${direct}`), script2(detached)), t = performance.now(), at = () => Math.round(performance.now() - t);
  const child = direct ? spawn(process.execPath, [path.slice(0, -4)], { windowsHide: true }) : spawn(path, [], { windowsHide: true });
  child.stdout.on("data", (d) => console.log(at(), String(d).trim())); child.stdin.end();
  child.on("exit", (c) => console.log(at(), "exit", c));
  await new Promise((resolve) => child.on("close", () => { console.log(at(), "close", { detached, direct }); resolve(); }));
}
process.exit(0);
