#!/usr/bin/env node
/**
 * How fast solumd answers what the app asks most often, on made-up workspaces of two sizes (#504). It starts the built
 * daemon on a free port with a folder and a home of its own, which it removes again, so no real workspace is ever read.
 *
 *   pnpm build && node scripts/measure-responsiveness.mjs                    # both sizes
 *   node scripts/measure-responsiveness.mjs --size large --rounds 50 --json  # one size, as JSON
 *
 * It measures the daemon alone. Drawing in the window, a model's first word and a packaged Mac app are not in it.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const repo = path.resolve(import.meta.dirname, "..");
export const SIZES = {
  tiny: { records: 20, captures: 50 },
  small: { records: 200, captures: 1_000 },
  large: { records: 20_000, captures: 100_000 },
};

/** The value that `share` of the measurements do not go over. */
export function percentile(values, share) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0;
}
export function readOptions(args) {
  const options = { sizes: ["small", "large"], rounds: 20, idleMs: 10_000, json: false };
  for (let i = 0; i < args.length; i++) {
    const count = () => { const value = Number(args[++i]); if (!Number.isInteger(value) || value < 1) throw new Error(`${args[i - 1]} needs a whole number from 1.`); return value; };
    if (args[i] === "--json") options.json = true;
    else if (args[i] === "--rounds") options.rounds = count();
    else if (args[i] === "--idle-ms") options.idleMs = count();
    else if (args[i] === "--size" && Object.hasOwn(SIZES, args[i + 1] ?? "")) options.sizes = [args[++i]];
    else throw new Error(`Unknown option ${args[i]}. Use --size ${Object.keys(SIZES).join("|")}, --rounds, --idle-ms or --json.`);
  }
  return options;
}

const freePort = () => new Promise((resolve, reject) => {
  const server = createServer().once("error", reject).listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
});
const words = "project launch review meeting budget notes plan design draft garden travel recipe".split(" ");

async function fill(workspaceDir, { records, captures }) {
  const { OneDb } = await import(pathToFileURL(path.join(repo, "packages/core/dist/index.js")).href);
  const db = new OneDb({ workspaceDir });
  const text = (seed, length) => Array.from({ length }, (_, i) => words[(seed * 7 + i * i) % words.length]).join(" ");
  try {
    db.transaction(() => {
      for (let i = 0; i < records; i++) db.createRecord({ type: i % 3 ? "note" : "task", title: `Made-up ${text(i, 3)} ${i}`, body: text(i, 120), tags: [words[i % words.length]], provenance: "user_direct" });
      for (let i = 0; i < captures; i++) db.createRecord({ type: "capture", title: `Made-up window ${i}`, body: text(i, 60), properties: { app: "Example" }, provenance: "ocr" });
    });
  } finally { db.close(); }
}

async function start(workspaceDir, home) {
  const port = await freePort(), began = performance.now();
  const child = spawn(process.execPath, [path.join(repo, "packages/daemon/dist/server.js")], {
    // Only what Node needs. No CLI of the user is found, so none is asked.
    env: { PATH: path.dirname(process.execPath), HOME: home, SOLUM_WORKSPACE_DIR: workspaceDir, SOLUM_PORT: String(port) }, stdio: ["ignore", "ignore", "pipe"],
  });
  let problem = "";
  child.stderr.on("data", (part) => { problem = (problem + part).slice(-2_000); });
  const url = `http://127.0.0.1:${port}`;
  while (performance.now() - began < 60_000) {
    if (child.exitCode !== null) throw new Error(`solumd ended before it answered. ${problem}`);
    const answer = await fetch(`${url}/api/activity`).catch(() => undefined);
    if (answer?.ok) { await answer.arrayBuffer(); return { child, url, startMs: performance.now() - began }; }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  child.kill("SIGKILL");
  throw new Error(`solumd did not answer within a minute. ${problem}`);
}

export async function measure(size, { rounds, idleMs }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "solum-measure-"));
  const workspaceDir = path.join(root, "workspace");
  let child;
  try {
    await fill(workspaceDir, SIZES[size]);
    const daemon = await start(workspaceDir, root);
    child = daemon.child;
    const call = async (route, init) => {
      const began = performance.now(), answer = await fetch(daemon.url + route, { ...init, headers: { "Content-Type": "application/json", "X-Solum-Request": "1" } });
      const body = await answer.text();
      if (!answer.ok) throw new Error(`${route}: ${answer.status} ${body.slice(0, 300)}`);
      return { ms: performance.now() - began, bytes: Buffer.byteLength(body), body };
    };
    const results = [];
    const repeat = async (name, once) => {
      const took = [];
      let bytes = 0;
      for (let i = 0; i < rounds; i++) { const answer = await once(i); took.push(answer.ms); bytes = Math.max(bytes, answer.bytes); }
      results.push({ name, p50: percentile(took, 0.5), p95: percentile(took, 0.95), bytes });
    };
    const revision = async () => JSON.parse((await call("/api/bootstrap")).body).recordsRevision;

    await repeat("load everything", () => call("/api/bootstrap"));
    let seen = await revision();
    await repeat("focus, nothing changed", async () => {
      const answer = await call(`/api/bootstrap?recordsRevision=${seen}`), body = JSON.parse(answer.body);
      // Something of Solum's own was written. The next one begins from there.
      if (!body.recordsUnchanged) seen = body.recordsRevision;
      return answer;
    });
    seen = await revision();
    await new Promise((resolve) => setTimeout(resolve, idleMs));
    const idleKeptRecords = JSON.parse((await call(`/api/bootstrap?recordsRevision=${seen}`)).body).recordsUnchanged === true;
    await repeat("what is running (every 1.5 s)", () => call("/api/activity"));
    await repeat("search the records", (i) => call("/api/search", { method: "POST", body: JSON.stringify({ query: `${words[i % words.length]} ${words[(i + 3) % words.length]}`, limit: 20 }) }));
    await repeat("save a setting", (i) => call("/api/settings", { method: "PATCH", body: JSON.stringify({ memory: { timelineWindowDays: 7 + i % 2 } }) }));
    await repeat("write a note", (i) => call("/api/records", { method: "POST", body: JSON.stringify({ type: "note", title: `Written ${i}`, body: "Made up" }) }));
    await repeat("open the timeline", () => call("/api/timeline"));
    // solumd does one thing at a time, so whoever asks meanwhile waits as long as the longest piece of work.
    await repeat("an answer while everything loads", async () => { const load = call("/api/bootstrap"); await new Promise((resolve) => setTimeout(resolve, 15)); const asked = await call("/api/activity"); await load; return asked; });
    return { size, ...SIZES[size], startMs: daemon.startMs, idleMs, idleKeptRecords, results };
  } finally {
    if (child && child.exitCode === null) {
      const gone = new Promise((resolve) => child.once("exit", resolve)), hard = setTimeout(() => child.kill("SIGKILL"), 10_000);
      child.kill("SIGTERM");
      await gone;
      clearTimeout(hard);
    }
    await rm(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = readOptions(process.argv.slice(2)), found = [];
  for (const size of options.sizes) {
    const result = await measure(size, options);
    found.push(result);
    if (options.json) continue;
    console.log(`\n${size}: ${result.records} records, ${result.captures} captures. First answer after ${result.startMs.toFixed(0)} ms.`);
    for (const { name, p50, p95, bytes } of result.results) console.log(`  ${name.padEnd(34)} p50 ${p50.toFixed(1).padStart(8)} ms   p95 ${p95.toFixed(1).padStart(8)} ms   ${bytes} bytes`);
    console.log(`  Records sent again after ${result.idleMs / 1000} s without use: ${result.idleKeptRecords ? "no" : "YES"}`);
  }
  if (options.json) console.log(JSON.stringify({ node: process.version, platform: `${os.platform()} ${os.arch()}`, cpus: os.cpus().length, memory: os.totalmem(), rounds: options.rounds, found }, null, 2));
}
