#!/usr/bin/env node
/**
 * How fast solumd answers what the app asks most often, on made-up workspaces of two sizes (#504). It starts the built
 * daemon on a free port with a folder and a home of its own, which it removes again, so no real workspace is ever read.
 *
 *   pnpm build && node scripts/measure-responsiveness.mjs                    # both sizes
 *   node scripts/measure-responsiveness.mjs --size large --rounds 50 --json  # one size, as JSON
 *   node scripts/measure-responsiveness.mjs --check                          # fails when something is over its budget
 *
 * It measures the daemon alone, also what it takes of the processor and the memory of the computer. Drawing in the window, a model's
 * first word and a packaged Mac app are not in it.
 * docs/performance.md has what was measured and where the budgets come from.
 */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { signal, stoppable, surroundings } from "./testing/stoppable.mjs";

const repo = path.resolve(import.meta.dirname, "..");
const core = pathToFileURL(path.join(repo, "packages/core/dist/index.js")).href;
export const SIZES = {
  tiny: { records: 20, captures: 50, chats: 5, pages: 20 },
  small: { records: 300, captures: 1_000, chats: 30, pages: 200 },
  large: { records: 10_000, captures: 50_000, chats: 1_000, pages: 5_000 },
};
const TURNS = 6;

/**
 * The most that 95 of 100 may take, in milliseconds, small and large: at least five times what docs/performance.md measured, and never
 * under 50. It is that much so that a slower or busy computer stays under it, and only a real step back goes over.
 */
export const BUDGETS = {
  "start until everything is there": [3_000, 5_000],
  "first search, indexes everything": [800, 40_000],
  "load everything": [250, 2_000],
  "focus, nothing changed": [150, 450],
  "what is running (every 1.5 s)": [50, 50],
  "search, two common words": [50, 450],
  "search, a rare word": [50, 200],
  "list the records with a rare word": [50, 700],
  "save a setting": [50, 50],
  "write a note": [50, 50],
  "open the timeline": [50, 60],
  "go to a time in the timeline": [50, 50],
  "list the chats": [50, 50],
  "search the chats": [50, 150],
  "an answer while everything loads": [100, 200],
  "first search in the memory, reads every page": [300, 7_000],
  "search the memory, two common words": [200, 2_000],
  "search the memory, a rare word": [100, 1_000],
  "list the pages of the memory": [100, 7_000],
  "the timeline of the memory": [150, 1_500],
  "four jobs at once, until the last ends": [1_500, 55_000],
  "an answer while four jobs run": [100, 350],
  "a search while four jobs run": [50, 100],
  "search in the database alone": [80, 400],
};
/** The same for what solumd takes of the computer: percent of one processor core, and megabytes. */
export const USE_BUDGETS = {
  "processor, left alone": [5, 5],
  "processor, with a window open": [5, 5],
  "memory after the start": [300, 500],
  "memory after all of this": [350, 700],
};

/** What went wrong with a measured size, one line each. */
export function overBudget({ size, results, uses = [], idleKeptRecords }) {
  const place = ["small", "large"].indexOf(size);
  const slow = results.filter(({ name, p95 }) => !(p95 <= BUDGETS[name]?.[place]));
  return [
    ...slow.map(({ name, p95 }) => `${size}: "${name}" took ${p95.toFixed(1)} ms, and its budget is ${BUDGETS[name]?.[place]} ms.`),
    ...uses.filter(({ name, value }) => !(value <= USE_BUDGETS[name]?.[place])).map(({ name, value, unit }) => `${size}: "${name}" was ${value.toFixed(1)} ${unit}, and its budget is ${USE_BUDGETS[name]?.[place]} ${unit}.`),
    ...(idleKeptRecords ? [] : [`${size}: the records were sent again although nothing had changed.`]),
  ];
}

/** The value that `share` of the measurements do not go over. */
export function percentile(values, share) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * share) - 1)] ?? 0;
}
export function readOptions(args) {
  const options = { sizes: ["small", "large"], rounds: 20, idleMs: 25_000, json: false, check: false };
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

async function fill(workspaceDir, { records, captures, chats, pages }) {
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
  // A fifth are days in a row up to yesterday, as the memory writes them itself. The rest are pages on a subject, 50 in each folder.
  const memory = path.join(workspaceDir, "memory-forest"), days = Math.floor(pages / 5);
  for (let i = 0; i < pages; i++) {
    const day = new Date(now - (i + 1) * 86_400_000).toISOString().slice(0, 10);
    const file = i < days ? `05-daily/${day}.md` : `${["02-ltm", "03-mtm"][i % 2]}/made-up-${Math.floor(i / 50)}/page-${i}.md`;
    await mkdir(path.dirname(path.join(memory, file)), { recursive: true });
    await writeFile(path.join(memory, file), `# Made-up ${i < days ? day : text(3)}\n\n${Array.from({ length: 5 }, () => `- ${text(30)}`).join("\n")}\n`);
  }
}

/** solumd says itself what it has taken, over a line that only this script gives it, so that this is the same on every system. */
const COUNTER = `data:text/javascript,${encodeURIComponent('process.on("message", (wish) => wish === "used" && process.send({ cpu: process.cpuUsage(), rss: process.memoryUsage.rss() })); process.channel?.unref();')}`;
const used = (child) => new Promise((resolve) => { child.once("message", ({ cpu, rss }) => resolve({ cpuMs: (cpu.user + cpu.system) / 1_000, megabytes: rss / 1_048_576 })); child.send("used"); });

async function start(workspaceDir, home) {
  const port = await freePort(), began = performance.now();
  const child = spawn(process.execPath, [...stoppable.args, "--import", COUNTER, path.join(repo, "packages/daemon/dist/server.js")], {
    // Only what Node needs. No CLI of the user is found, so none is asked.
    env: { ...surroundings, PATH: path.dirname(process.execPath), HOME: home, USERPROFILE: home, SOLUM_WORKSPACE_DIR: workspaceDir, SOLUM_PORT: String(port) }, stdio: ["ignore", "ignore", "pipe", "ipc"],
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
    let daemon, workspace;
    const call = async (route, init) => {
      const began = performance.now(), answer = await fetch(daemon.url + route, { ...init, headers: { "Content-Type": "application/json", "X-Solum-Request": "1", ...(workspace && { "X-Solum-Workspace": workspace }) } });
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
    const once = (name, { ms, bytes }) => results.push({ name, p50: ms, p95: ms, bytes });
    const uses = [], pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const megabytes = async (name) => uses.push({ name, value: (await used(child)).megabytes, unit: "MB" });
    /** The share of one processor core that solumd takes for as long as `during` runs. */
    const processor = async (name, during) => {
      const before = (await used(child)).cpuMs, began = performance.now();
      await during();
      uses.push({ name, value: ((await used(child)).cpuMs - before) / (performance.now() - began) * 100, unit: "%" });
    };
    const search = (query) => call("/api/search", { method: "POST", body: JSON.stringify({ query, limit: 20 }) });
    const revision = async () => JSON.parse((await call("/api/bootstrap")).body).recordsRevision;

    await repeat("start until everything is there", async () => { await stop(child); daemon = await start(workspaceDir, root); child = daemon.child; return { ms: daemon.startMs, bytes: 0 }; });
    workspace = JSON.parse((await call("/api/bootstrap")).body).workspaceKey;
    await megabytes("memory after the start");
    // Solum had none of these records when it was closed, so the first search has them all to index.
    once("first search, indexes everything", await search(common[0]));
    await repeat("load everything", () => call("/api/bootstrap"));
    let seen = await revision();
    await repeat("focus, nothing changed", async () => {
      const answer = await call(`/api/bootstrap?recordsRevision=${seen}`), body = JSON.parse(answer.body);
      // Something of Solum's own was written. The next one begins from there.
      if (!body.recordsUnchanged) seen = body.recordsRevision;
      return answer;
    });
    seen = await revision();
    await processor("processor, left alone", () => pause(idleMs));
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
    seen = await revision();
    // What the app asks as long as its window is in sight: twice every 1.5 seconds, and everything again once a minute.
    await processor("processor, with a window open", async () => {
      for (let i = 0; i < idleMs / 1_500; i++) { 
        if (i % 40 === 0) await call(`/api/bootstrap?recordsRevision=${seen}`);
        await Promise.all([call("/api/activity"), call("/api/home/conversation?last=50"), pause(1_500)]);
      }
    });
    const remember = (query) => call(`/api/memory/search?limit=20&q=${encodeURIComponent(query)}`);
    once("first search in the memory, reads every page", await remember(common[0]));
    await repeat("search the memory, two common words", (i) => remember(`${common[i % 3]} ${common[3 + i % 3]}`));
    await repeat("search the memory, a rare word", (i) => remember(rareWord(i)));
    const { instance } = JSON.parse((await call("/api/memory/status")).body).statuses.find(({ kind }) => kind === "memory-forest");
    await repeat("list the pages of the memory", () => call(`/api/memory/pages?instance=${instance}`));
    await repeat("the timeline of the memory", () => call("/api/memory/timeline?limit=200"));
    // None of them asks a model here, because there is none. Meanwhile somebody goes on asking for something small and searching.
    const jobs = ["brief", "nightly_maintenance", "retrieval_eval", "answer_eval"], answers = [], searches = [];
    let runs = true;
    const began = performance.now(), all = Promise.all(jobs.map((id) => call(`/api/scheduler/${id}/run`, { method: "POST", body: "{}" }))).then(() => performance.now() - began).finally(() => { runs = false; });
    const meanwhile = async () => { for (let i = 0; runs; i++) { answers.push((await call("/api/activity")).ms); searches.push((await search(rareWord(i))).ms); await pause(50); } };
    const [ms] = await Promise.all([all, meanwhile()]);
    once("four jobs at once, until the last ends", { ms, bytes: 0 });
    for (const [name, took] of [["an answer while four jobs run", answers], ["a search while four jobs run", searches]]) results.push({ name, p50: percentile(took, 0.5), p95: percentile(took, 0.95), bytes: 0 });
    await megabytes("memory after all of this");
    await stop(child);
    // The same search without the server around it.
    const { OneDb, RecordSearch } = await import(core), db = new OneDb({ workspaceDir });
    try {
      const records = new RecordSearch(db);
      await repeat("search in the database alone", async (i) => { const began = performance.now(); await records.search(`${common[i % 3]} ${common[3 + i % 3]}`, { limit: 20 }); return { ms: performance.now() - began, bytes: 0 }; });
    } finally { db.close(); }
    return { size, ...SIZES[size], idleMs, idleKeptRecords, results, uses };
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
    console.log(`\n${size}: ${result.records} records, ${result.captures} captures, ${result.chats} chats, ${result.pages} pages in the memory.`);
    for (const { name, p50, p95, bytes } of result.results) console.log(`  ${name.padEnd(46)} p50 ${p50.toFixed(1).padStart(8)} ms   p95 ${p95.toFixed(1).padStart(8)} ms   ${bytes} bytes`);
    for (const { name, value, unit } of result.uses) console.log(`  ${name.padEnd(46)}     ${value.toFixed(1).padStart(8)} ${unit}`);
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
