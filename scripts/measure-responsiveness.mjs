#!/usr/bin/env node
/**
 * How fast solumd answers what the app asks most often, on made-up workspaces of two sizes (#504). It starts the built
 * daemon on a free port with a folder and a home of its own, which it removes again, so no real workspace is ever read.
 *
 *   pnpm build && node scripts/measure-responsiveness.mjs                    # both sizes
 *   node scripts/measure-responsiveness.mjs --size large --rounds 50 --json  # one size, as JSON
 *   node scripts/measure-responsiveness.mjs --check                          # fails when something is over its budget
 *
 * It measures the daemon alone. Drawing in the window, a model's first word and a packaged Mac app are not in it.
 * docs/performance.md has what was measured and where the budgets come from.
 */
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { signal, stoppable, surroundings } from "./testing/stoppable.mjs";

const repo = path.resolve(import.meta.dirname, "..");
const core = pathToFileURL(path.join(repo, "packages/core/dist/index.js")).href;
export const SIZES = {
  tiny: { records: 20, captures: 50, chats: 5 },
  small: { records: 300, captures: 1_000, chats: 30 },
  large: { records: 10_000, captures: 50_000, chats: 1_000 },
};
const TURNS = 6;

/**
 * The most that 95 of 100 may take, in milliseconds, small and large: five times what docs/performance.md measured, rounded up and never
 * under 50. It is that much so that a slower or busy computer stays under it, and only a real step back goes over.
 */
export const BUDGETS = {
  "start until everything is there": [2_500, 4_000],
  "first search, indexes everything": [600, 40_000],
  "load everything": [150, 1_600],
  "focus, nothing changed": [50, 100],
  "what is running (every 1.5 s)": [50, 50],
  "search, two common words": [50, 400],
  "search, a rare word": [50, 50],
  "list the records with a rare word": [50, 700],
  "save a setting": [50, 50],
  "write a note": [50, 50],
  "open the timeline": [50, 50],
  "go to a time in the timeline": [50, 50],
  "list the chats": [50, 50],
  "search the chats": [50, 150],
  "an answer while everything loads": [100, 1_500],
  "search in the database alone": [50, 400],
};

/** What went wrong with a measured size, one line each. */
export function overBudget({ size, results, idleKeptRecords }) {
  const place = ["small", "large"].indexOf(size);
  const slow = results.filter(({ name, p95 }) => !(p95 <= BUDGETS[name]?.[place]));
  return [
    ...slow.map(({ name, p95 }) => `${size}: "${name}" took ${p95.toFixed(1)} ms, and its budget is ${BUDGETS[name]?.[place]} ms.`),
    ...(idleKeptRecords ? [] : [`${size}: the records were sent again although nothing had changed.`]),
  ];
}

/** The value that `share` of the measurements do not go over. */
export function percentile(values, share) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0;
}
export function readOptions(args) {
  const options = { sizes: ["small", "large"], rounds: 20, idleMs: 10_000, json: false, check: false };
  for (let i = 0; i < args.length; i++) {
    const count = () => { const value = Number(args[++i]); if (!Number.isInteger(value) || value < 1) throw new Error(`${args[i - 1]} needs a whole number from 1.`); return value; };
    if (args[i] === "--json") options.json = true;
    else if (args[i] === "--check") options.check = true;
    else if (args[i] === "--rounds") options.rounds = count();
    else if (args[i] === "--idle-ms") options.idleMs = count();
    else if (args[i] === "--size" && Object.hasOwn(SIZES, args[i + 1] ?? "")) options.sizes = [args[++i]];
    else throw new Error(`Unknown option ${args[i]}. Use --size ${Object.keys(SIZES).join("|")}, --rounds, --idle-ms, --json or --check.`);
  }
  if (options.check && options.sizes.includes("tiny")) throw new Error("Only small and large have budgets.");
  return options;
}

const freePort = () => new Promise((resolve, reject) => {
  const server = createServer().once("error", reject).listen(0, "127.0.0.1", () => { const { port } = server.address(); server.close(() => resolve(port)); });
});
const common = "project launch review meeting budget notes plan design draft garden travel recipe".split(" ");
const syllables = "ba de fi go lu ma ne pi ro su ta ve".split(" ");
// Some words are nearly everywhere and most are rare, as in real text. With the same few words in every record, each search would find them all.
const words = [...common, ...Array.from({ length: 4_000 }, (_, i) => [1, 12, 144, 1_728].map((step) => syllables[Math.floor(i / step) % 12]).join(""))];
const rareWord = (i) => words[2_000 + i * 97 % 2_000];

async function fill(workspaceDir, { records, captures, chats }) {
  const { OneDb, Conversations } = await import(core);
  const db = new OneDb({ workspaceDir });
  // The same numbers each time, so that every run measures the same workspace.
  let state = 1;
  const word = () => { state = state * 48_271 % 2_147_483_647; return words[Math.floor(words.length ** (state / 2_147_483_647)) - 1]; };
  const text = (length) => Array.from({ length }, word).join(" ");
  const now = Date.now(), at = (i) => new Date(now - (captures - i) * 10_000).toISOString();
  try {
    db.transaction(() => {
      for (let i = 0; i < records; i++) db.createRecord({ type: i % 3 ? "note" : "task", title: `Made-up ${text(3)} ${i}`, body: text(120), tags: [common[i % common.length]], provenance: "user_direct" });
      for (let i = 0; i < captures; i++) db.createRecord({ type: "capture", title: `Made-up window ${i}`, body: text(60), startAt: at(i), properties: { appName: "Example" }, provenance: "ocr" });
      const conversations = new Conversations(db);
      for (let i = 0; i < chats; i++) {
        let id;
        for (let turn = 0; turn < TURNS; turn++) id = conversations.addInTransaction(id, { message: text(20), reply: text(120), modelUsed: "made-up", onDevice: false, context: [], files: [] }).id;
      }
    });
  } finally { db.close(); }
}

async function start(workspaceDir, home) {
  const port = await freePort(), began = performance.now();
  const child = spawn(process.execPath, [...stoppable.args, path.join(repo, "packages/daemon/dist/server.js")], {
    // Only what Node needs. No CLI of the user is found, so none is asked.
    env: { ...surroundings, PATH: path.dirname(process.execPath), HOME: home, USERPROFILE: home, SOLUM_WORKSPACE_DIR: workspaceDir, SOLUM_PORT: String(port) }, stdio: ["ignore", "ignore", "pipe", ...stoppable.stdio],
  });
  let problem = "";
  child.stderr.on("data", (part) => { problem = (problem + part).slice(-2_000); });
  const url = `http://127.0.0.1:${port}`;
  while (performance.now() - began < 60_000) {
    if (child.exitCode !== null) throw new Error(`solumd ended before it answered. ${problem}`);
    const answer = await fetch(`${url}/api/bootstrap`).catch(() => undefined);
    if (answer?.ok) { await answer.arrayBuffer(); return { child, url, startMs: performance.now() - began }; }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  child.kill("SIGKILL");
  throw new Error(`solumd did not answer within a minute. ${problem}`);
}

async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((resolve) => child.once("exit", resolve)), hard = setTimeout(() => child.kill("SIGKILL"), 10_000);
  signal(child, "SIGTERM");
  await gone;
  clearTimeout(hard);
}

export async function measure(size, { rounds, idleMs }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "solum-measure-"));
  const workspaceDir = path.join(root, "workspace");
  let child;
  try {
    await fill(workspaceDir, SIZES[size]);
    let daemon;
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
    const search = (query) => call("/api/search", { method: "POST", body: JSON.stringify({ query, limit: 20 }) });
    const revision = async () => JSON.parse((await call("/api/bootstrap")).body).recordsRevision;

    await repeat("start until everything is there", async () => { await stop(child); daemon = await start(workspaceDir, root); child = daemon.child; return { ms: daemon.startMs, bytes: 0 }; });
    // Solum had none of these records when it was closed, so the first search has them all to index.
    const first = await search(common[0]);
    results.push({ name: "first search, indexes everything", p50: first.ms, p95: first.ms, bytes: first.bytes });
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
    await repeat("search, two common words", (i) => search(`${common[i % 3]} ${common[3 + i % 3]}`));
    await repeat("search, a rare word", (i) => search(rareWord(i)));
    await repeat("list the records with a rare word", (i) => call(`/api/records?q=${rareWord(i)}`));
    await repeat("save a setting", (i) => call("/api/settings", { method: "PATCH", body: JSON.stringify({ memory: { timelineWindowDays: 7 + i % 2 } }) }));
    await repeat("write a note", (i) => call("/api/records", { method: "POST", body: JSON.stringify({ type: "note", title: `Written ${i}`, body: "Made up" }) }));
    await repeat("open the timeline", () => call("/api/timeline"));
    await repeat("go to a time in the timeline", (i) => call(`/api/timeline?around=${new Date(Date.now() - (i + 1) * SIZES[size].captures / (rounds + 1) * 10_000).toISOString()}`));
    await repeat("list the chats", () => call("/api/conversations"));
    await repeat("search the chats", (i) => call(`/api/conversations?q=${rareWord(i)}`));
    // solumd does one thing at a time, so whoever asks meanwhile waits as long as the longest piece of work.
    await repeat("an answer while everything loads", async () => { const load = call("/api/bootstrap"); await new Promise((resolve) => setTimeout(resolve, 15)); const asked = await call("/api/activity"); await load; return asked; });
    await stop(child);
    // The same search without the server around it.
    const { OneDb, RecordSearch } = await import(core), db = new OneDb({ workspaceDir });
    try {
      const records = new RecordSearch(db);
      await repeat("search in the database alone", async (i) => { const began = performance.now(); await records.search(`${common[i % 3]} ${common[3 + i % 3]}`, { limit: 20 }); return { ms: performance.now() - began, bytes: 0 }; });
    } finally { db.close(); }
    return { size, ...SIZES[size], idleMs, idleKeptRecords, results };
  } finally {
    await stop(child);
    await rm(root, { recursive: true, force: true, maxRetries: 10 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = readOptions(process.argv.slice(2)), found = [];
  for (const size of options.sizes) {
    const result = await measure(size, options);
    found.push(result);
    if (options.json) continue;
    console.log(`\n${size}: ${result.records} records, ${result.captures} captures, ${result.chats} chats.`);
    for (const { name, p50, p95, bytes } of result.results) console.log(`  ${name.padEnd(34)} p50 ${p50.toFixed(1).padStart(8)} ms   p95 ${p95.toFixed(1).padStart(8)} ms   ${bytes} bytes`);
    console.log(`  Records sent again after ${result.idleMs / 1000} s without use: ${result.idleKeptRecords ? "no" : "YES"}`);
  }
  if (options.json) console.log(JSON.stringify({ node: process.version, platform: `${os.platform()} ${os.arch()}`, cpus: os.cpus().length, memory: os.totalmem(), rounds: options.rounds, found }, null, 2));
  if (options.check) {
    const problems = found.flatMap(overBudget);
    // Not into the output, so that --json stays JSON.
    console.error(problems.length ? `\n${problems.join("\n")}` : "\nEverything is within its budget.");
    if (problems.length) process.exitCode = 1;
  }
}
