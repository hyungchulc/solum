import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { readBenchmarkJson } from "./retrievalBenchmark.js";

const HASH = /^[a-f0-9]{64}$/;
const MAX_ADAPTER = 16 * 1024 * 1024;
const MAX_RESPONSE = 1024 * 1024;
const MAX_GRADE_FILE = 8 * 1024 * 1024;
const VERSION = 1;
type ObjectValue = Record<string, unknown>;
interface Answer { answer: string; abstained: boolean; citations: string[] }
interface Request { id: string; modelInput: ObjectValue }
interface Bundle { datasetSha256: string; requests: Request[] }
interface RunOptions { adapter: string; model: string; timeoutMs: number }

function object(value: unknown, keys: string[], message: string): ObjectValue {
  if (typeof value !== "object" || value === null || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) throw new TypeError(message);
  return value as ObjectValue;
}
const text = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max;
const nonempty = (value: unknown, max: number): value is string => text(value, max) && !!value.trim();
const integer = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** Accept only the projected answer-diagnostic bundle, never a source dataset or an envelope with additional metadata. */
function parseBundle(raw: unknown): Bundle {
  const fail = "Invalid answer-diagnostic bundle; prepare it using runAnswerDiagnostic.js.";
  const {schemaVersion, options, requests, datasetSha256} = object(raw, ["schemaVersion", "options", "requests", "datasetSha256"], fail);
  const {limit, maxContextChars, mode} = object(options, ["limit", "maxContextChars", "mode"], fail);
  if (schemaVersion !== 1 || typeof datasetSha256 !== "string" || !HASH.test(datasetSha256) ||
      !integer(limit, 1, 500) || !integer(maxContextChars, 128, 100_000) || (mode !== "keyword" && mode !== "hybrid") ||
      !Array.isArray(requests) || !requests.length || requests.length % 3 !== 0 || requests.length > limit * 3) throw new TypeError(fail);
  const seen = new Set<string>();
  let instructions: string | undefined;
  return {datasetSha256, requests: requests.map(value => {
    const {id, modelInput} = object(value, ["id", "modelInput"], fail);
    const input = object(modelInput, ["instructions", "question", "questionDate", "context"], fail);
    if (typeof id !== "string" || !HASH.test(id) || seen.has(id) || !nonempty(input.instructions, 10_000) ||
        !nonempty(input.question, 1_000_000) || !nonempty(input.questionDate, 200) || !Array.isArray(input.context) ||
        JSON.stringify(input.context).length > maxContextChars) throw new TypeError(fail);
    instructions ??= input.instructions;
    if (input.instructions !== instructions) throw new TypeError(fail);
    for (const context of input.context) {
      const {source, date, text: content} = object(context, ["source", "date", "text"], fail);
      if (typeof source !== "string" || !/^S[0-9]{6,}$/.test(source) || !nonempty(date, 1_000_000) || !nonempty(content, 100_000)) throw new TypeError(fail);
    }
    seen.add(id);
    return {id, modelInput: input};
  })};
}

function parseAnswer(raw: unknown): Answer {
  const message = "Adapter must return exactly answer, abstained and citations.";
  const {answer, abstained, citations} = object(raw, ["answer", "abstained", "citations"], message);
  if (!text(answer, 100_000) || typeof abstained !== "boolean" || (abstained ? !!answer.trim() : !answer.trim()) ||
      !Array.isArray(citations) || citations.length > 1000 || citations.some(c => !text(c, 200))) throw new TypeError(message);
  return {answer, abstained, citations: citations as string[]};
}

/** Read a bounded regular-file snapshot. No following a final symlink or reopening after hashing. */
async function snapshot(path: string, max: number, executable = false): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > max || (executable && !(before.mode & 0o111))) throw new Error(executable ? "Expected a bounded regular executable (not a symlink)." : "Expected a bounded regular file.");
    const bytes = Buffer.alloc(before.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const {bytesRead} = await file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== before.size || (await file.stat()).size !== before.size) throw new Error("Input changed while reading.");
    return bytes.subarray(0, length);
  } finally { await file.close(); }
}
const exists = async (path: string) => !!await lstat(path).catch((error: NodeJS.ErrnoException) => {
  if (error.code !== "ENOENT") throw error;
  return undefined;
});
/** Never overwrite an attempt. An interrupted/partial write remains a deliberate refusal marker. */
async function writeNew(path: string, bytes: string) {
  const file = await open(path, "wx", 0o600);
  try { await file.writeFile(bytes); await file.sync(); }
  finally { await file.close(); }
}
function json(bytes: Buffer): unknown {
  try { return JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(bytes)); }
  catch { throw new Error("Invalid UTF-8 JSON response or checkpoint."); }
}

/** New executable snapshot and fresh temp directory per request. The trusted adapter is not sandboxed. */
async function invoke(bytes: Buffer, modelInput: ObjectValue, timeoutMs: number): Promise<Answer> {
  const home = await mkdtemp(join(tmpdir(), "solum-answer-adapter-"));
  try {
    const adapter = join(home, "adapter");
    await writeFile(adapter, bytes, {flag: "wx", mode: 0o700});
    const result = await new Promise<Buffer>((resolveResult, reject) => {
      const child = spawn(adapter, [], {cwd: home, env: {HOME: home, USERPROFILE: home, TMPDIR: home, PATH: ""},
        stdio: ["pipe", "pipe", "ignore"]});
      const chunks: Buffer[] = [];
      let total = 0, settled = false;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (error) { child.kill("SIGKILL"); child.stdout.destroy(); reject(error); }
        else resolveResult(Buffer.concat(chunks));
      };
      const timer = setTimeout(() => finish(new Error("Adapter timed out; attempt is uncertain.")), timeoutMs);
      child.stdout.on("data", (chunk: Buffer) => {
        total += chunk.length;
        if (total > MAX_RESPONSE) finish(new Error("Adapter response exceeded the size limit; attempt is uncertain."));
        else chunks.push(chunk);
      });
      child.stdin.on("error", () => finish(new Error("Could not send adapter input; attempt is uncertain.")));
      child.on("error", () => finish(new Error("Adapter could not start; attempt is uncertain.")));
      child.on("close", code => finish(code === 0 ? undefined : new Error("Adapter did not exit successfully; attempt is uncertain.")));
      child.stdin.end(JSON.stringify(modelInput) + "\n");
    });
    return parseAnswer(json(result));
  } finally { await rm(home, {recursive: true, force: true}); }
}

export async function runAnswerAdapter(bundleFile: string, checkpointPath: string, options: RunOptions) {
  if (process.platform === "win32") throw new Error("The local answer adapter runner currently requires a POSIX executable.");
  if (!isAbsolute(options.adapter) || !nonempty(options.model, 200) || !integer(options.timeoutMs, 1, 300_000)) {
    throw new Error("An absolute adapter path, model/settings label and bounded timeout are required.");
  }
  const adapter = await snapshot(options.adapter, MAX_ADAPTER, true);
  if (!adapter.length) throw new Error("The local adapter executable is empty.");
  const {raw, sha256} = await readBenchmarkJson(bundleFile), bundle = parseBundle(raw);
  const manifest = JSON.stringify({version: VERSION, bundleSha256: sha256, datasetSha256: bundle.datasetSha256,
    adapterSha256: digest(adapter), model: options.model.trim(), timeoutMs: options.timeoutMs}) + "\n";
  const runHash = digest(Buffer.from(manifest));
  const marker = (id: string) => JSON.stringify({id, runHash}) + "\n";
  const dir = resolve(checkpointPath), manifestPath = join(dir, "manifest.json"), lock = join(dir, "run.lock");
  let created = false;
  try { await mkdir(dir, {mode: 0o700}); created = true; }
  catch(error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const info = await lstat(dir);
  if (!info.isDirectory() || (info.mode & 0o077) !== 0) throw new Error("Checkpoint must be a private regular directory (0700).");
  if (created) await writeNew(manifestPath, manifest);
  if ((await snapshot(manifestPath, 4096)).toString("utf8") !== manifest) throw new Error("Checkpoint manifest does not match this exact bundle, adapter bytes, model/settings and timeout.");
  try { await writeNew(lock, "An active or interrupted local run owns this checkpoint.\n"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error("Checkpoint is locked by an active or interrupted run; no automatic lock removal.");
    throw error;
  }
  try {
    const expected = new Set(["manifest.json", "run.lock"]);
    for (const {id} of bundle.requests) { expected.add(id + ".pending"); expected.add(id + ".answer.json"); }
    if ((await readdir(dir)).some(name => !expected.has(name))) throw new Error("Unexpected file in checkpoint.");
    const answers = new Map<string, Answer>();
    // Preflight everything, so an uncertain attempt anywhere stops before starting another.
    for (const {id} of bundle.requests) {
      const pending = join(dir, id + ".pending"), complete = join(dir, id + ".answer.json");
      const hasPending = await exists(pending), hasAnswer = await exists(complete);
      if (hasPending && hasAnswer) {
        if ((await snapshot(pending, 256)).toString("utf8") !== marker(id)) throw new Error("Damaged checkpoint attempt marker.");
        const saved = object(json(await snapshot(complete, MAX_RESPONSE+512)), ["id", "runHash", "response"], "Damaged completed checkpoint.");
        if (saved.id !== id || saved.runHash !== runHash) throw new Error("Completed checkpoint does not match its request or run.");
        answers.set(id, parseAnswer(saved.response));
      } else if (hasPending || hasAnswer) throw new Error("Checkpoint contains an uncertain or inconsistent attempt; no automatic replay.");
    }
    for (const {id, modelInput} of bundle.requests) {
      if (answers.has(id)) continue;
      await writeNew(join(dir, id + ".pending"), marker(id));
      const answer = await invoke(adapter, modelInput, options.timeoutMs);
      await writeNew(join(dir, id + ".answer.json"), JSON.stringify({id, runHash, response: answer}));
      answers.set(id, answer);
    }
    const result = {schemaVersion: 1, datasetSha256: bundle.datasetSha256, model: options.model.trim(),
      responses: bundle.requests.map(({id}) => ({id, ...answers.get(id)!}))};
    if (Buffer.byteLength(JSON.stringify(result, null, 2) + "\n") > MAX_GRADE_FILE) throw new Error("Responses exceed the grading file limit; choose a smaller bundle. No attempts will be replayed.");
    return result;
  } finally { await unlink(lock); }
}
