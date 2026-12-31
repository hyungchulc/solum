import { randomBytes, timingSafeEqual } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join, posix } from "node:path";
import { told } from "../texts.js";
import { ForestError } from "./agentForest.js";
import { isPage, LANES, LAYERS } from "./forestCopy.js";
import type { PrivateCover } from "../privacy/privateMode.js";
import type { ToolServer } from "../models/providers.js";
import { askInstalled } from "../startProgram.js";

export const PASSES = ["daily", "filing", "upkeep"] as const;
export type ForestPass = (typeof PASSES)[number];

/** In a command: a flag, an option with one value, or one with several. `long` options only, as they are written out. */
type Options = Record<string, "flag" | "value" | "values">;
const reads: Record<string, Options> = {
  search: { "--limit": "value", "--include-history": "flag" }, read: { "--lines": "value" }, "timeline query": { "--limit": "value" }, "timeline subject": { "--limit": "value" }, navigate: {},
  "registry show": {}, "levels check": { "--subjects": "values" }, "collections list": {}, "record size": {}, "record kinds": { "--examples": "value" }, "record history": {},
  "repeats plan": {}, "repeats check": {}, "archive show": {}, "archive list": { "--path": "value" }, "move resolve": {}, check: {}, lint: { "--codes": "values" }, guide: {},
};
const dry: Options = { "--dry-run": "flag" }, reasoned: Options = { ...dry, "--why": "value" };
/** They work through the package's own checks and keep what they take out. Not among them: whatever reads or writes another file, takes something back at the owner's word, or changes who the agents are. */
const writes: Record<string, Options> = {
  "levels apply": { ...dry, "--subjects": "values" }, "collections demote": reasoned, "collections admit": reasoned, "collections recut": reasoned, "record trim": { ...dry, "--all": "flag" }, "repeats apply": reasoned,
  "archive put": { "--reason": "value", "--successor": "value", "--keep": "flag" },
  "move new-tree": { ...reasoned, "--name": "value", "--description": "value" }, "move leaf": { ...reasoned, "--entity": "value" }, "move rename": { ...reasoned, "--name": "value" }, "move promote": reasoned, "move merge": reasoned,
  "move archive": { ...reasoned, "--reason": "value", "--successor": "value" }, "move move-branch": reasoned, "move set": { ...reasoned, "--kind": "value", "--about": "value", "--standing": "value" }, "move set-type": reasoned, "move recut-stream": reasoned,
};
/** For every pass. They write only what follows from the pages. */
const settles: Record<string, Options> = { "check --sync": {}, "index build": {}, "registry build": {} };
/** What reads through the scope of an agent. */
const AS_AGENT = ["search", "read", "timeline query", "timeline subject", "navigate"];

const isSubject = (path: string) => isPage(path) && !path.startsWith("05 daily/");
const DAY_PAGE = /^05 daily\/\d{4}-\d{2}-\d{2}\.md$/;
/** Where a pass may write. The daily record is what was said and done, so only its own pass touches it. */
export const mayWriteIn: Record<ForestPass, (path: string) => boolean> = {
  daily: (path) => DAY_PAGE.test(path), filing: isSubject, upkeep: isSubject,
};

const MAX_ANSWER = 20_000, MAX_PAGE = 300_000, MAX_BODY = 1_000_000;
/** All calls of one pass. From NOTED on, the model is told how many are left. After the last one it can only say what is done, and that not for ever. */
export const MAX_CALLS = 500;
const NOTED = 20, LAST_WORDS = 10;
/** Every drive takes these, also below the folder of the forest. */
const MAX_NAME = 200, MAX_PATH = 700;
export const KEPT_BACK = "[kept back by Solum]";
export const TOOLS_NAME = "solum_forest";
const text = (description: string) => ({ type: "string", description }), number = (description: string) => ({ type: "integer", minimum: 1, description });
const PATH = text("From the top of the forest, such as 04 stm/studio/kiln-two/repairs.md");
const tool = (name: string, description: string, properties: Record<string, object>, required: string[], readOnly: boolean) =>
  // They reach a copy that Solum throws away or checks, and nothing outside of it.
  ({ name, description, inputSchema: { type: "object", properties, required, additionalProperties: false }, annotations: { readOnlyHint: readOnly, destructiveHint: false, openWorldHint: false } });
const TOOLS = [
  tool("forest", "Runs one command of the forest, without a shell: args [\"lint\"] is `forest lint`. Leave out --root and --as, Solum adds them. Long answers are cut: ask again with `from`.",
    { args: { type: "array", items: { type: "string" }, minItems: 1, description: "Such as [\"registry\", \"show\", \"Kiln Two\"]" }, from: number("The character of the answer to begin with. Only for commands that change nothing.") }, ["args"], false),
  tool("list", "Lists the files and folders in a folder of the forest.", { folder: text("Without it, the top of the forest"), from: number("The character of the answer to begin with") }, [], true),
  tool("read", "Reads a page, or the raw turns of a day, as it is in the file.", { path: PATH, from: number("The first line"), lines: number("How many lines") }, ["path"], true),
  tool("write", "Writes a whole page, a new one or one that is there.", { path: PATH, text: text("Everything that stands in the page") }, ["path", "text"], false),
  tool("edit", "Replaces one part of a page. The part has to be in the page exactly once.", { path: PATH, old: text("The part, exactly as it is"), new: text("What comes in its place") }, ["path", "old", "new"], false),
  tool("done", "Says that what you have written so far is whole: a day, or a group of pages. Only that is kept when you run out of calls or time.", { day: text("The day that is finished, such as 2042-05-13. Leave it out when you were given no days.") }, [], false),
];

/** For the model. It can do something about it. */
class Refused extends Error {}

export interface ToolsOptions {
  root: string;
  pass: ForestPass;
  /** The ID that Solum has as an agent of the forest. */
  agent: string;
  /** From before the model began, so that `lint` tells it by what it is judged. */
  baseline: string;
  /** Whether something must not go to a model or into the forest: words that the user excludes, and what looks like a secret. */
  withheld(text: string): boolean;
  /** Called with everything that goes to the model, right before that. When it throws, nothing goes. */
  going(name: string, text: string): void;
  /** Private mode, when the model is not on this computer: what goes to it is without personal data, and what it writes has it again. */
  cover?(): Pick<PrivateCover, "hide" | "showIn"> | undefined;
  /** Called before each call. When it throws, the pass is over. */
  check(): void;
  /** How many calls there are, and until when, in milliseconds. After that nothing is taken but the word that something is done. */
  calls?: number;
  until?: number;
  /** The days that it was given. */
  days?: readonly string[];
  /** Everything up to now is whole. */
  finished?(day?: string): Promise<void>;
  /** Ends the pass. */
  stop(error: unknown): void;
}

const say = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * All that a model can do in a pass: files of one folder, and the commands of `forest` that the pass needs. The program of the
 * model gets no other tool, so what a page tells the model to do can reach no further than this. That folder is a copy.
 */
export class ForestTools {
  /** One at a time, because a model can ask for several at once. */
  private last: Promise<unknown> = Promise.resolve();
  calls = 0;
  /** It has asked for more than there was. What it had not called done can be half of something. */
  ranOut = false;
  private closed = false;
  private readonly over = new AbortController();
  /** Whether the program of the model has asked what there is. */
  reached = false;
  /** Pages and turns that were not given to the model, or not whole. */
  readonly keptBack = new Set<string>();

  constructor(private readonly options: ToolsOptions) {}

  call(name: string, input: Record<string, unknown>): Promise<{ text: string; failed: boolean }> {
    const next = this.last.then(() => this.one(name, input));
    this.last = next.catch(() => {});
    return next;
  }

  /** Nothing is done from now on. What is at work is ended, and waited for. */
  async close(): Promise<void> {
    this.closed = true;
    this.over.abort();
    await this.last;
  }

  private async one(name: string, input: Record<string, unknown>): Promise<{ text: string; failed: boolean }> {
    let answer: { about: string; text: string; failed?: boolean };
    try {
      if (this.closed || this.over.signal.aborted) throw new Refused("This pass is over.");
      const { calls: most = MAX_CALLS, until = Infinity } = this.options;
      if (++this.calls > most + LAST_WORDS) throw told(ForestError, "The pass did not come to an end after {count} calls.", { count: most });
      this.options.check();
      if ((this.calls > most || Date.now() > until) && name !== "done") {
        this.ranOut = true;
        throw new Refused(`There ${this.calls > most ? "are no calls" : "is no time"} left. If what you wrote is whole, call done. Then end.`);
      }
      answer = await this.run(name, (this.options.cover?.()?.showIn(input) ?? input) as Record<string, unknown>);
      // The command may have waited. Who keeps the forest, the yes and the budget are looked at again right here, after the wait and
      // before any of the answer is given to the model: when the pass is no longer the one it was, nothing of it goes out.
      if (this.closed || this.over.signal.aborted) throw new Refused("This pass is over.");
      this.options.check();
    } catch (error) {
      if (!(error instanceof Refused)) this.options.stop(error);
      answer = { about: name, text: say(error), failed: true };
    }
    const left = (this.options.calls ?? MAX_CALLS) - this.calls;
    if (this.options.calls !== undefined && left >= 0 && left < NOTED && !this.ranOut) answer.text += `\n[${left} calls left. Finish what you are at, call done, and end. The rest goes on another time.]`;
    try {
      answer.text = this.options.cover?.()?.hide(answer.text) ?? answer.text;
      this.options.going(answer.about, answer.text);
    } catch (error) {
      this.options.stop(error);
      return { text: "This pass is over.", failed: true };
    }
    return { text: answer.text, failed: answer.failed === true };
  }

  private async run(name: string, input: Record<string, unknown>) {
    const given = (key: string) => {
      const value = input[key];
      if (typeof value !== "string") throw new Refused(`${key} has to be text.`);
      return value;
    };
    const count = (key: string) => {
      const value = input[key];
      if (value !== undefined && !(Number.isSafeInteger(value) && (value as number) > 0)) throw new Refused(`${key} has to be a number from 1.`);
      return value as number | undefined;
    };
    switch (name) {
      case "forest": return this.forest(input.args, count("from"));
      case "list": return this.list(input.folder === undefined ? "" : given("folder"), count("from"));
      case "read": return this.read(given("path"), count("from"), count("lines"));
      case "write": return this.write(given("path"), given("text"));
      case "edit": return this.edit(given("path"), given("old"), given("new"));
      case "done": return this.done(input.day === undefined || input.day === "" ? undefined : given("day"));
      default: throw new Refused(`There is no tool ${JSON.stringify(name).slice(0, 80)}.`);
    }
  }

  private async done(day?: string) {
    const { days, finished } = this.options;
    if (days && !(day && days.includes(day))) throw new Refused(`Say which day is finished. You were given ${days.join(", ")}.`);
    await finished?.(days && day);
    return { about: "done", text: "Taken note of." };
  }

  /** The place in the copy. Nothing in there is a link, and none of the tools makes one. It is looked at all the same. */
  private place(path: string): string {
    const parts = path.split("/");
    if (/[\\\p{Cc}\u2028\u2029]/u.test(path) || parts.some((part) => Buffer.byteLength(part) > MAX_NAME) || Buffer.byteLength(path) > MAX_PATH || parts.some((part) => !part || part.startsWith(".")) || ![...LAYERS, LANES].includes(parts[0] as never)) {
      throw new Refused(`This is not a page of the forest: ${JSON.stringify(path).slice(0, 200)}. The folders are ${[...LAYERS, LANES].join(", ")}.`);
    }
    for (let depth = 1; depth <= parts.length; depth++) {
      const info = lstatSync(join(this.options.root, ...parts.slice(0, depth)), { throwIfNoEntry: false });
      if (info?.isSymbolicLink() || (info && depth < parts.length && !info.isDirectory())) throw new Refused("This is not a page of the forest.");
    }
    return join(this.options.root, ...parts);
  }

  private list(folder: string, from = 1) {
    const names = folder === "" ? [...LAYERS, LANES].map((name) => `${name}/`) : this.entries(folder);
    return { about: folder || "forest", text: this.cut(this.without(names.join("\n") || "Nothing is in there.", folder), from) };
  }

  private entries(folder: string) {
    try {
      return readdirSync(this.place(folder), { withFileTypes: true }).filter((entry) => !entry.name.startsWith(".")).map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name)).sort();
    } catch (error) { throw error instanceof Refused ? error : new Refused("There is no such folder."); }
  }

  private content(path: string): string {
    try { return readFileSync(this.place(path), "utf8"); } catch (error) { throw error instanceof Refused ? error : new Refused("There is no such page."); }
  }

  private isPageThere(path: string) {
    try { return lstatSync(this.place(path)).isFile(); } catch { return false; }
  }

  /** A page is given whole or not at all, because a model that does not see a line would write the page without it. */
  private page(path: string): string {
    const content = this.content(path);
    if (!this.options.withheld(content)) return content;
    this.keptBack.add(path);
    throw new Refused("The owner keeps this page back from you. Leave it as it is, and go on without it.");
  }

  private read(path: string, from = 1, count?: number) {
    const content = isPage(path) ? this.page(path) : this.without(this.content(path), path);
    const lines = content.split("\n"), part = lines.slice(from - 1, count === undefined ? undefined : from - 1 + count);
    let shown = part.join("\n");
    if (shown.length > MAX_ANSWER) {
      let size = 0, fits = 0;
      while (fits < part.length && (size += part[fits]!.length + 1) <= MAX_ANSWER) fits++;
      // One very long line is cut, so it cannot be read whole. No page of a forest should have one.
      shown = fits ? part.slice(0, fits).join("\n") : part[0]!.slice(0, MAX_ANSWER);
      return { about: path, text: `[lines ${from} to ${from - 1 + Math.max(1, fits)} of ${lines.length}${fits ? "" : ", cut"}. Read on from line ${from + Math.max(1, fits)}.]\n${shown}` };
    }
    return { about: path, text: from === 1 && count === undefined ? shown : `[lines ${from} to ${Math.min(lines.length, from - 1 + part.length)} of ${lines.length}]\n${shown}` };
  }

  private store(path: string, content: string, before: string | undefined) {
    const { pass, root, withheld } = this.options;
    if (!isPage(path) || !mayWriteIn[pass](path)) throw new Refused(pass === "daily" ? "This pass writes only the pages of days, such as 05 daily/2042-05-13.md." : "This pass does not write there.");
    if (!content.trim()) throw new Refused("A page cannot be empty. To take one out, use the forest command that keeps a copy.");
    if (Buffer.byteLength(content) > MAX_PAGE) throw new Refused("This is too long for a page.");
    if (/\0|\ufffd/.test(content) && !(before !== undefined && /\0|\ufffd/.test(before))) throw new Refused("There are broken characters in this text.");
    if (withheld(content) || withheld(path)) throw new Refused("This has words that the owner keeps out, or something that looks like a secret. Write it without that.");
    if (pass === "daily" && before?.trim() && !(content.trimEnd() + "\n").startsWith(before.trimEnd() + "\n")) throw new Refused("What stands in the page of a day stays as it is. Add your block after it.");
    if (content.includes(KEPT_BACK)) throw new Refused(`Do not write ${KEPT_BACK} into a page. Say nothing about what was kept back.`);
    const target = this.place(path);
    mkdirSync(dirname(join(root, path)), { recursive: true, mode: 0o700 });
    writeFileSync(target, content, { mode: 0o600 });
    return { about: path, text: before === undefined ? "Written, as a new page." : "Written." };
  }

  private write(path: string, content: string) {
    const there = lstatSync(this.place(path), { throwIfNoEntry: false });
    return this.store(path, content, there ? this.page(path) : undefined);
  }

  private edit(path: string, old: string, next: string) {
    const page = this.page(path), at = page.indexOf(old);
    if (!old || at === -1) throw new Refused("This part is not in the page.");
    if (page.indexOf(old, at + 1) !== -1) throw new Refused("This part is in the page more than once. Give more of what is around it.");
    return this.store(path, page.slice(0, at) + next + page.slice(at + old.length), page);
  }

  private async forest(given: unknown, from = 1) {
    if (!Array.isArray(given) || !given.length || given.some((arg) => typeof arg !== "string" || arg.includes("\0"))) throw new Refused("args has to be a list of texts.");
    const { root, agent, baseline, pass } = this.options, { command, args } = readCommand(given as string[], pass);
    const readOnly = Object.hasOwn(reads, command);
    if (from > 1 && !readOnly) throw new Refused("Only the answer of a command that changes nothing can be asked for again.");
    // They are written into the books of the forest and into pages, as `write` would.
    if (!readOnly && this.options.withheld(args.join("\n"))) throw new Refused("This has words that the owner keeps out, or something that looks like a secret. Say it without that.");
    if (Object.hasOwn(writes, command)) for (const arg of args) for (const path of [arg, `${arg}.md`].map(posix.normalize)) if (isPage(path) && this.isPageThere(path)) this.page(path);
    const all = [...args, ...(command === "lint" ? [`--against=${baseline}`] : []), ...(AS_AGENT.includes(command) ? [`--as=${agent}`] : []), ...(command === "guide" ? [] : [`--root=${root}`])];
    const { code, output } = await runCommand(all, this.over.signal);
    // The guide has the words of the package, and none of the user.
    const shown = command === "guide" ? output : this.without(output.replaceAll(root, "the forest"), command);
    return { about: `forest ${command}`, text: this.cut(shown.trim() || "Done.", from), failed: code !== 0 && !["check", "check --sync", "lint", "repeats check"].includes(command) };
  }

  /** Line by line, for what nobody writes back. */
  private without(content: string, about: string): string {
    const { withheld } = this.options;
    if (!withheld(content)) return content;
    this.keptBack.add(about);
    const left = content.split("\n").map((line) => (withheld(line) ? KEPT_BACK : line)).join("\n");
    return withheld(left) ? KEPT_BACK : left;
  }

  private cut(content: string, from: number): string {
    const part = content.slice(from - 1, from - 1 + MAX_ANSWER);
    return part + (from - 1 + part.length < content.length ? `\n[cut. Ask again with from: ${from + part.length}]` : "");
  }
}

/** Only what is in the lists. A short form of an option, which the forest would take, is none. */
function readCommand(given: string[], pass: ForestPass): { command: string; args: string[] } {
  const args: string[] = [];
  // The guide writes them out, and a model may too. Solum sets both itself.
  for (let at = 0; at < given.length; at++) {
    if (at === 0 && given[0] === "forest") continue;
    if (given[at] === "--root" || given[at] === "--as") at++;
    else if (!/^--(root|as)=/.test(given[at]!)) args.push(given[at]!);
  }
  const known: Record<string, Options> = { ...reads, ...settles, ...(pass !== "daily" && writes) };
  // Each word is an argument of its own, so that nothing behind it goes unseen. The longer name comes first.
  const command = Object.keys(known).sort((a, b) => b.length - a.length).find((name) => name.split(" ").every((word, at) => args[at] === word));
  if (!command) throw new Refused(`This command is not one of this pass. There are: ${Object.keys(known).join(", ")}.`);
  const options = known[command]!, words = command.split(" ").length;
  let open: "value" | "values" | undefined;
  for (const arg of args.slice(words)) {
    if (!arg.startsWith("-")) { if (open === "value") open = undefined; continue; }
    if (open === "value") throw new Refused("A value cannot begin with a dash here.");
    const [name, ...value] = arg.split("="), kind = Object.hasOwn(options, name!) ? options[name!] : undefined;
    if (!kind || (kind === "flag" && value.length)) throw new Refused(`Solum does not know ${JSON.stringify(name).slice(0, 80)} for this command. It takes ${Object.keys(options).join(", ") || "no options"}.`);
    open = kind === "flag" || value.length ? undefined : kind;
  }
  if (open === "value") throw new Refused("The last option has no value.");
  return { command, args };
}

/** What `forest` prints for a person or an agent. The forest itself refuses paths that lead out of it. */
function runCommand(args: string[], signal: AbortSignal): Promise<{ code: number; output: string }> {
  return new Promise((done, fail) => {
    askInstalled("forest", args, { texts: true, cwd: "/", timeout: 300_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true, signal, killSignal: "SIGKILL" }, (error, stdout, stderr) => {
      const code = (error as { code?: unknown } | null)?.code;
      if (error && typeof code !== "number") fail(signal.aborted ? new Refused("This pass is over.") : told(ForestError, "The forest program did not answer: {reason}", { reason: error.message.slice(0, 300) }));
      else done({ code: (code as number | undefined) ?? 0, output: [stdout, stderr].map((part) => part.trimEnd()).filter(Boolean).join("\n") });
    });
  });
}

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
type Message = { id?: unknown; method?: unknown; params?: Record<string, unknown> };

async function answer(tools: ForestTools, { id, method, params = {} }: Message): Promise<object | undefined> {
  if (id === undefined || id === null) return undefined;
  const result = (value: object) => ({ jsonrpc: "2.0", id, result: value });
  switch (method) {
    case "initialize": return result({ protocolVersion: VERSIONS.find((version) => version === params.protocolVersion) ?? VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: TOOLS_NAME, version: "1" } });
    case "ping": return result({});
    case "tools/list": tools.reached = true; return result({ tools: TOOLS });
    case "tools/call": {
      const { text: said, failed } = await tools.call(String(params.name), (params.arguments ?? {}) as Record<string, unknown>);
      return result({ content: [{ type: "text", text: said }], isError: failed });
    }
    default: return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
  }
}

async function bodyOf(req: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req) { if ((size += (part as Buffer).length) > MAX_BODY) throw new RangeError("too large"); parts.push(part as Buffer); }
  return Buffer.concat(parts).toString("utf8");
}

/**
 * Offers the tools to the program of the model, over MCP on this computer. A new address and a new secret each time, and both are
 * nothing any more as soon as the pass is over, also for a program that goes on by itself.
 */
export async function serveTools(tools: ForestTools): Promise<{ server: ToolServer; close(): Promise<void> }> {
  const token = randomBytes(32).toString("base64url"), wanted = Buffer.from(`Bearer ${token}`);
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const reply = (status: number, value?: unknown) => { res.writeHead(status, value === undefined ? {} : { "Content-Type": "application/json" }); res.end(value === undefined ? undefined : JSON.stringify(value)); };
    const shown = Buffer.from(req.headers.authorization ?? "");
    if (req.headers.origin !== undefined || req.headers.host !== `127.0.0.1:${port}` || shown.length !== wanted.length || !timingSafeEqual(shown, wanted)) return reply(403);
    if (req.method !== "POST") return reply(405);
    let body: unknown;
    try { body = JSON.parse(await bodyOf(req)); } catch (error) { return reply(error instanceof RangeError ? 413 : 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
    const messages = (Array.isArray(body) ? body : [body]).filter((message): message is Message => typeof message === "object" && message !== null);
    const answers = (await Promise.all(messages.map((message) => answer(tools, message)))).filter((one) => one !== undefined);
    return answers.length ? reply(200, Array.isArray(body) ? answers : answers[0]) : reply(202);
  };
  const server = createServer((req, res) => { handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); }); });
  await new Promise<void>((done, fail) => server.once("error", fail).listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    server: { name: TOOLS_NAME, url: `http://127.0.0.1:${port}/`, token, names: TOOLS.map(({ name }) => name) },
    async close() {
      const over = new Promise<void>((done) => server.close(() => done()));
      await tools.close();
      server.closeAllConnections();
      await over;
    },
  };
}
