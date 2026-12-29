import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import type { McpServerInfo, NewMcpServer } from "../adapters/mcpServers.js";
import type { OneDb } from "../db/oneDb.js";
import { inEnglish, textOf, told, type SolumText } from "../texts.js";
import { CLI_IDS, CLIS, commandLines, commandOf, entryFor, readEntry, runCli, unsure, type Cli, type CliId, type CliPlace } from "./clis.js";
import { ConfigError, editConfig, entryAt, keepCopy, parseConfig, readConfig, replaceConfig, type ConfigFile } from "./configFile.js";
import { memberOf } from "./json.js";
import { checkedName, checkedSpec, joinCommand, samePlace, type ServerSpec } from "./server.js";
import type { ServerDraft, ServerSource } from "./sources.js";
import { canonical, isTable, type Plain, type Table } from "./values.js";

export const EXTENSION_TABLES = `
CREATE TABLE IF NOT EXISTS extensions (
  id TEXT PRIMARY KEY,
  -- "mcp" for a server, "skill" for a skill.
  kind TEXT NOT NULL,
  name TEXT NOT NULL COLLATE NOCASE,
  title TEXT NOT NULL,
  source TEXT NOT NULL,
  -- What every CLI gets, with the names of secrets and never a value of one.
  spec TEXT NOT NULL,
  added_at TEXT NOT NULL,
  -- The user has removed it, and it is still somewhere.
  leaving INTEGER NOT NULL DEFAULT 0,
  UNIQUE (kind, name)
);
CREATE TABLE IF NOT EXISTS extension_places (
  extension_id TEXT NOT NULL REFERENCES extensions(id) ON DELETE CASCADE,
  -- A CLI, or "solum" for the servers of the chat.
  target TEXT NOT NULL,
  file TEXT NOT NULL,
  -- Exactly what Solum has written there. An entry that says something else is not only Solum's any more.
  written TEXT NOT NULL,
  -- Written down before the file is touched, so that a stop in the middle can be told from a change of somebody else.
  state TEXT NOT NULL,
  problem TEXT,
  PRIMARY KEY (extension_id, target)
);`;

export type ExtensionTarget = CliId | "solum";
export const EXTENSION_TARGETS: readonly ExtensionTarget[] = ["solum", ...CLI_IDS];
const nameOf = (target: ExtensionTarget) => (target === "solum" ? "Solum" : CLIS[target].name);

/** What the app shows in the user's language when it has a key. */
export interface Said { message: string; text?: SolumText }
export const saidOf = (error: Error): Said => { const text = textOf(error); return { message: error.message, ...(text && { text }) }; };
/** A draft as the app gets it. */
export type ShownDraft = Omit<ServerDraft, "problem"> & { problem?: Said };
export const note = (key: SolumText["key"], params?: SolumText["params"]): Said => { const text = { key, ...(params && { params }) }; return { message: inEnglish(text), text }; };

export interface NewExtension extends Partial<ServerSpec> {
  name: string;
  title?: string;
  source?: ServerSource;
}

export type ExtensionRequest =
  | { action: "install"; server: NewExtension; targets: ExtensionTarget[] }
  /** Into more places, or again where it is not as Solum has left it. */
  | { action: "write"; id: string; targets: ExtensionTarget[] }
  /** Without `targets` it leaves every place and the catalog. */
  | { action: "remove"; id: string; targets?: ExtensionTarget[] };

/** What would happen in one place. With a `problem`, nothing would. */
export interface PlannedChange {
  target: ExtensionTarget;
  label: string;
  change: "add" | "replace" | "remove" | "none";
  problem?: Said;
  notes: Said[];
  file?: string;
  /** Where the lines stand, for a file that Solum writes itself. */
  line?: number;
  added?: string[];
  removed?: string[];
  /** For a CLI that writes its file itself. */
  commands?: string[];
}

export interface ExtensionPreview {
  action: ExtensionRequest["action"];
  name: string;
  title: string;
  url?: string;
  command?: string;
  settings: Record<string, string>;
  secrets: ServerSpec["secrets"];
  /** Computers that it is known to reach. */
  hosts: string[];
  changes: PlannedChange[];
  /** Stands for exactly this, and for the files as they are now. */
  digest: string;
}

/** How it is in one place now. `theirs`: somebody else has put the same server there. `taken`: another one has its name. `unfit`: this CLI cannot have it. */
export type PlaceState = "ok" | "gone" | "changed" | "failed" | "theirs" | "taken" | "absent" | "unfit" | "unknown";
export interface ExtensionPlace {
  target: ExtensionTarget;
  state: PlaceState;
  file?: string;
  problem?: Said;
  /** For `changed`: what stands there now, without values that may be secrets. */
  now?: FoundServer;
}

export interface Extension {
  id: string;
  kind: "mcp";
  name: string;
  title: string;
  source: ServerSource;
  url?: string;
  command?: string;
  settings: Record<string, string>;
  secrets: ServerSpec["secrets"];
  addedAt: string;
  leaving: boolean;
  places: ExtensionPlace[];
}

/** A server that a CLI has and the catalog does not. */
export interface FoundServer {
  cli: CliId;
  name: string;
  url?: string;
  command?: string;
  settings: Record<string, string>;
  secrets: string[];
  /** Why Solum cannot take it into its catalog. */
  problem?: Said;
}

export interface CliInfo { id: CliId; name: string; file: string; here: boolean; /** Why Solum writes nothing there. */ problem?: Said }
/** With `sync`, new servers are meant for every CLI that is not `out`. Nothing is written without a yes either way. */
export interface ExtensionChoices { sync: boolean; out: CliId[] }

export interface ExtensionsState { clis: CliInfo[]; items: Extension[]; found: FoundServer[]; choices: ExtensionChoices }
/** Of the places where something was to happen. */
export interface ExtensionResult { target: ExtensionTarget; label: string; ok: boolean; problem?: Said; /** Where the file from before is. */ copy?: string }

/** The servers of the chat. */
export interface ChatServers {
  list(): McpServerInfo[];
  add(server: NewMcpServer): Promise<McpServerInfo>;
  remove(id: string): boolean;
}

const CHOICES_KEY = "extensions.choices";
const STALE = "Stale preview: something has changed since you looked at it. Nothing was written. Look at it again.";

interface Row { id: string; name: string; title: string; source: ServerSource; spec: ServerSpec; addedAt: string; leaving: boolean }
interface PlaceRow { file: string; written: string; state: "writing" | "written" | "failed" | "removing"; problem?: Said }
interface Read { file: ConfigFile; root: Table; tables: string[][] }
/** A planned change with what is needed to carry it out. */
interface Step extends PlannedChange { before: string; run?: () => Promise<{ copy?: string; written?: string }>; written?: string }

const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const lines = (text: string) => text.replace(/^\r?\n|\r?\n$/g, "").split(/\r?\n/);
const pretty = (name: string, value: Plain) => `${JSON.stringify(name)}: ${JSON.stringify(value, null, 2)}`;

/**
 * The servers that the user has installed for all CLIs at once. Nothing outside the workspace is written without a preview that the
 * user has seen, and only what Solum itself has written is ever changed or removed.
 */
export class Extensions {
  /** One at a time, because each reads a file, changes it and puts it back. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly db: OneDb, private readonly place: CliPlace, private readonly servers: () => ChatServers, private readonly now: () => Date = () => new Date()) {
    db.sqlite.exec(EXTENSION_TABLES);
  }

  choices(): ExtensionChoices {
    const { sync = true, out = [] } = this.db.getSetting<Partial<ExtensionChoices>>(CHOICES_KEY) ?? {};
    return { sync, out: out.filter((id) => CLI_IDS.includes(id)) };
  }

  choose(change: Partial<ExtensionChoices>): ExtensionChoices {
    const { sync, out } = { ...this.choices(), ...change };
    this.db.setSetting(CHOICES_KEY, { sync, out: [...new Set(out)] });
    return this.choices();
  }

  /** Reads the files of the CLIs. Starts nothing and writes nothing there. */
  async state(): Promise<ExtensionsState> {
    const clis = await Promise.all(CLI_IDS.map((id) => this.info(CLIS[id])));
    this.settle();
    const reads = new Map(clis.filter(({ here }) => here).map(({ id }) => [id, this.tryRead(CLIS[id])]));
    const items = this.rows().map((row) => this.show(row, clis, reads));
    const found: FoundServer[] = [];
    for (const [id, read] of reads) if (!(read instanceof Error)) for (const table of read.tables) for (const [name, entry] of this.entries(read, table)) {
      const seen = readEntry(CLIS[id], name, entry);
      if (!this.rows().some((row) => row.name.toLowerCase() === name.toLowerCase() || samePlace(row.spec, seen))) found.push(this.found(id, name, entry));
    }
    return { clis, items, found, choices: this.choices() };
  }

  /** Into the catalog, with nothing written anywhere. Where it was found it stays the user's own entry. */
  async take(cli: CliId, name: string, as = name): Promise<string> {
    const read = this.read(CLIS[cli]), entry = read.tables.map((table) => entryAt(read.root, table, name)).find((value) => value !== undefined);
    if (entry === undefined) throw told(TypeError, "This server is not there any more.");
    const { problem, ...spec } = readEntry(CLIS[cli], name, entry);
    if (problem) throw problem;
    return this.insert(this.checked({ ...spec, name: as, title: name, source: { type: "found", ref: CLIS[cli].name } }));
  }

  /** What Solum has written there is the user's own from now on. No file is touched. */
  release(id: string, target: ExtensionTarget): boolean {
    const gone = this.db.sqlite.prepare("DELETE FROM extension_places WHERE extension_id = ? AND target = ?").run(id, target).changes > 0;
    this.settle();
    return gone;
  }

  async preview(request: ExtensionRequest): Promise<ExtensionPreview> {
    const { steps, ...preview } = await this.plan(request);
    return preview;
  }

  /** Does what the user has seen, if it would still be exactly that. Every place is a try of its own. `values` go to the credential store alone. */
  apply(request: ExtensionRequest, digest: string, values: Record<string, string> = {}): Promise<{ id: string; results: ExtensionResult[] }> {
    const run = this.last.then(() => this.carryOut(request, digest, values));
    this.last = run.catch(() => {});
    return run;
  }

  private async carryOut(request: ExtensionRequest, digest: string, values: Record<string, string>) {
    const plan = await this.plan(request, values), { steps } = plan;
    if (plan.digest !== digest) throw told(Error, STALE);
    const doing = steps.filter(({ change, problem }) => change !== "none" && !problem);
    if (request.action === "install" && !doing.length) throw told(TypeError, "Choose at least one place where this server can go.");
    if (request.action !== "remove" && doing.some(({ target }) => target === "solum")) {
      const missing = plan.secrets.find(({ name }) => !values[name]?.trim());
      if (missing) throw told(TypeError, "Solum itself needs the secret {name}. Write it, or leave Solum out.", { name: missing.name });
    }
    // All of it is written down first. After a stop, the state of the files says how far it came.
    const id = this.db.transaction(() => {
      const made = request.action === "install" ? this.insert(this.checked(request.server)) : request.id;
      if (request.action === "remove" && !request.targets) this.db.sqlite.prepare("UPDATE extensions SET leaving = 1 WHERE id = ?").run(made);
      for (const { target, change, written = "", file = "" } of doing) {
        if (change === "remove") this.mark(made, target, "removing");
        else this.db.sqlite.prepare("INSERT OR REPLACE INTO extension_places (extension_id, target, file, written, state) VALUES (?, ?, ?, ?, 'writing')").run(made, target, file, written);
      }
      return made;
    });
    const results: ExtensionResult[] = [];
    for (const { target, label, change, run } of doing) {
      try {
        const { copy, written } = await run!();
        if (change === "remove") this.release(id, target); else this.mark(id, target, "written", undefined, written);
        results.push({ target, label, ok: true, ...(copy && { copy }) });
      } catch (error) {
        const problem = saidOf(error as Error);
        this.mark(id, target, change === "remove" ? "removing" : "failed", problem);
        results.push({ target, label, ok: false, problem });
      }
    }
    if (request.action === "remove") {
      // What somebody else has changed stays there, and is theirs.
      for (const { target, change, problem } of steps) if (change === "none" && !problem) this.release(id, target);
      this.settle();
    }
    return { id, results };
  }

  private async plan(request: ExtensionRequest, values: Record<string, string> = {}): Promise<ExtensionPreview & { steps: Step[] }> {
    const row = request.action === "install" ? { ...this.checked(request.server), id: "" } : this.row(request.id);
    if (request.action === "install") this.assertNew(row);
    const known = request.action === "install" ? new Map<ExtensionTarget, PlaceRow>() : this.places(request.id);
    const targets = request.action === "remove" ? request.targets ?? [...known.keys()] : request.targets;
    const steps: Step[] = [];
    for (const target of EXTENSION_TARGETS.filter((id) => targets.includes(id))) {
      const step: Step = { target, label: nameOf(target), change: "none", notes: [], before: "" };
      try {
        if (target === "solum") this.planSolum(step, row, known.get(target), request.action === "remove", values);
        else await this.planCli(step, CLIS[target], row, known.get(target), request.action === "remove");
      } catch (error) {
        if (!(error instanceof ConfigError || error instanceof TypeError)) throw error;
        step.problem = saidOf(error);
      }
      steps.push(step);
    }
    const { name, title, spec: { url, command, settings, secrets } } = row;
    const hosts = url ? [new URL(url).host] : command![0] === "npx" ? ["registry.npmjs.org"] : command![0] === "uvx" ? ["pypi.org", "files.pythonhosted.org"] : [];
    const preview = { action: request.action, name, title, ...(url && { url }), ...(command && { command: joinCommand(command) }), settings, secrets, hosts, changes: steps.map(({ before, run, written, ...change }) => change) };
    // Also whose it is and where it was written, so that a yes for one state of the catalog is none for another.
    const digest = sha256(JSON.stringify([request, row, [...known], preview, steps.map(({ before }) => before)]));
    return { ...preview, digest, steps };
  }

  private async planCli(step: Step, cli: Cli, { name, spec }: Row, known: PlaceRow | undefined, leaving: boolean): Promise<void> {
    const doubt = unsure(cli, this.place);
    if (doubt) throw doubt;
    const read = this.read(cli), { file, root, tables } = read, format = cli.format;
    step.file = file.path;
    const at = tables.find((table) => entryAt(root, table, name) !== undefined), there = at && entryAt(root, at, name), own = known?.file === file.path ? known : undefined;
    const mine = own && there !== undefined && canonical(there) === own.written;
    // The other parts of the file of Claude Code change all the time.
    step.before = JSON.stringify([file.real, cli.byCommand ? canonical(there) : file.bytes ? sha256(file.bytes) : null]);
    if (known && known.file !== file.path) step.notes.push(note("Solum wrote it into {old} before. That file is not the one that {cli} uses now, so it stays as it is.", { old: known.file, cli: cli.name }));
    let value: Table | undefined;
    if (leaving) {
      if (there === undefined) step.notes.push(note("It is not there any more."));
      if (there !== undefined && !mine) step.notes.push(note("Somebody else has changed it there, so it stays."));
      if (!mine) return;
      step.change = "remove";
    } else {
      value = entryFor(cli, name, spec);
      if (mine && canonical(value) === canonical(there)) return void step.notes.push(note("It is there already."));
      if (there !== undefined && own?.state !== "written") {
        if (canonical(value) === canonical(there) || samePlace(spec, readEntry(cli, name, there))) return void step.notes.push(note("It is there already, and not from Solum."));
        throw told(ConfigError, "{cli} has another server with this name. Solum does not write over it, so choose another name.", { cli: cli.name });
      }
      const twin = there === undefined && this.twin(cli, read, spec);
      if (twin) return void step.notes.push(note("It is there already as {name}, and not from Solum.", { name: twin }));
      step.change = there === undefined ? "add" : "replace";
      if (there !== undefined) step.notes.push(note("Somebody else has changed it there. That change would be lost."));
      if (cli.id === "cursor" && spec.secrets.some(({ variable }) => /_(TOKEN|KEY|SECRET)$/i.test(variable))) step.notes.push(note("Cursor before version 3.37 passes on no variable that ends in _TOKEN, _KEY or _SECRET."));
      step.written = canonical(value);
    }
    const put = value, copy = () => keepCopy(file, this.db.workspaceDir, cli.id, this.now());
    // What others have put there is shown without the values, because one of them can be a secret.
    if (there !== undefined && !mine) step.removed = lines(pretty(name, hidden(there, new Set(textsIn(value!)))));
    if (cli.byCommand) {
      const program = await commandOf(cli, this.place);
      if (!program) throw told(ConfigError, "Solum does not find the command {command}, which has to make this change.", { command: cli.command });
      const commands = commandLines(name, put, there !== undefined);
      step.commands = commands.map((args) => joinCommand([cli.command, ...args]));
      if (mine) step.removed = lines(pretty(name, there!));
      if (put) step.added = lines(pretty(name, put));
      step.run = async () => {
        const kept = copy();
        // It refuses a name that is taken by then.
        for (const args of commands) await runCli(program, args, this.place);
        const now = this.read(cli);
        if (canonical(entryAt(now.root, tables[0]!, name)) !== canonical(put)) throw told(ConfigError, "The command of the CLI has ended, but the entry in {file} is not what it should be.", { file: file.path });
        return { copy: kept };
      };
      return;
    }
    const { text, edits } = editConfig(file, format, at ?? tables[0]!, name, put);
    step.line = edits[0]!.line;
    if (mine) step.removed = lines(edits[0]!.piece);
    if (put) step.added = lines(edits.at(-1)!.piece);
    step.run = async () => {
      const kept = copy();
      replaceConfig(file, text);
      return { copy: kept };
    };
  }

  private planSolum(step: Step, { title, spec }: Row, known: PlaceRow | undefined, leaving: boolean, values: Record<string, string>): void {
    const servers = this.servers(), all = servers.list(), mine = known?.written ? all.find(({ id }) => id === known.written) : undefined;
    step.before = JSON.stringify([mine?.id, mine?.name]);
    if (leaving) {
      if (!mine) return void step.notes.push(note("It is not there any more."));
      step.change = "remove";
      step.notes.push(note("Solum forgets this server, its secrets and what you allowed its tools."));
      step.run = async () => { servers.remove(mine.id); return {}; };
      return;
    }
    if (mine) return void step.notes.push(note("It is there already."));
    const command = spec.command && this.chatCommand(spec), same = all.some((server) => samePlace({ url: spec.url, command }, server));
    if (same && !spec.secrets.length) return void step.notes.push(note("It is there already, and not from Solum's catalog."));
    step.change = "add";
    step.notes.push(spec.url ? note("Solum asks this address which tools it has. All of them are off until you allow them.") : note("Solum starts this program once, to see which tools it has. All of them are off until you allow them."));
    step.run = async () => {
      const secrets = { ...(spec.url && spec.settings), ...Object.fromEntries(spec.secrets.map(({ name, prefix = "" }) => [name, spec.url ? prefix + values[name]!.trim() : values[name]!])) };
      const { id } = await servers.add({ name: title, ...(spec.url ? { url: spec.url } : { command: joinCommand(command!) }), secrets, keep: true });
      return { written: id };
    };
  }

  /** The chat knows only secrets of a program. What is none goes in front of the command. */
  private chatCommand({ command = [], settings }: ServerSpec): string[] {
    const given = Object.entries(settings).map(([name, value]) => `${name}=${value}`);
    if (given.length && process.platform === "win32") throw told(ConfigError, "On Windows, Solum itself cannot give settings to a program yet.");
    return given.length ? ["env", ...given, ...command] : command;
  }

  /** The servers of one CLI, or why they cannot be read. */
  private read(cli: Cli): Read {
    const file = readConfig(cli.file(this.place)), root = parseConfig(file, cli.format), tables = cli.tables(root);
    for (const [key] of tables) if (Object.hasOwn(root, key!) && !isTable(root[key!])) throw told(ConfigError, "Solum does not understand line {line} of {file}, so it changes nothing there.", { line: 1, file: file.path });
    return { file, root, tables };
  }

  private tryRead(cli: Cli): Read | Error {
    try {
      const doubt = unsure(cli, this.place);
      return doubt ?? this.read(cli);
    } catch (error) {
      if (error instanceof ConfigError) return error;
      throw error;
    }
  }

  private entries({ root }: Read, table: string[]): [string, Plain][] {
    const all = memberOf(root, table);
    return isTable(all) ? Object.entries(all).filter(([, entry]) => isTable(entry) && ["command", "url", "httpUrl", "serverUrl"].some((key) => Object.hasOwn(entry, key))) : [];
  }

  /** The name that the same server has there. */
  private twin(cli: Cli, read: Read, spec: ServerSpec): string | undefined {
    return read.tables.flatMap((table) => this.entries(read, table)).find(([name, entry]) => samePlace(spec, readEntry(cli, name, entry)))?.[0];
  }

  private found(cli: CliId, name: string, entry: Plain): FoundServer {
    const { url, command, settings, secrets, problem } = readEntry(CLIS[cli], name, entry);
    return { cli, name, ...(url !== undefined && { url }), ...(command && { command: joinCommand(command) }), settings, secrets: secrets.map((secret) => secret.name), ...(problem && { problem: saidOf(problem) }) };
  }

  private async info(cli: Cli): Promise<CliInfo> {
    const trace = cli.trace?.(this.place), here = !!(await commandOf(cli, this.place)) || (trace !== undefined && existsSync(trace)), read = here ? this.tryRead(cli) : undefined;
    return { id: cli.id, name: cli.name, file: cli.file(this.place), here, ...(read instanceof Error && { problem: saidOf(read) }) };
  }

  private show(row: Row, clis: CliInfo[], reads: Map<CliId, Read | Error>): Extension {
    const known = this.places(row.id), { url, command, settings, secrets } = row.spec;
    const targets = EXTENSION_TARGETS.filter((target) => target === "solum" || known.has(target) || clis.some(({ id, here }) => id === target && here));
    return {
      id: row.id, kind: "mcp", name: row.name, title: row.title, source: row.source, ...(url && { url }), ...(command && { command: joinCommand(command) }), settings, secrets, addedAt: row.addedAt, leaving: row.leaving,
      places: targets.map((target) => (target === "solum" ? this.inSolum(row, known.get(target)) : this.inCli(CLIS[target], row, known.get(target), reads.get(target) ?? this.tryRead(CLIS[target])))),
    };
  }

  private inSolum({ spec }: Row, known?: PlaceRow): ExtensionPlace {
    const all = this.servers().list(), target = "solum", problem = known?.problem && { problem: known.problem };
    if (known?.written) return { target, state: all.some(({ id }) => id === known.written) ? "ok" : "gone", ...problem };
    let command: string[] | undefined;
    try { command = spec.command && this.chatCommand(spec); } catch { /* It cannot be there then. */ }
    if (all.some((server) => samePlace({ url: spec.url, command }, server))) return { target, state: "theirs" };
    return known ? { target, state: "failed", problem: known.problem ?? note("Solum was stopped before this was done.") } : { target, state: "absent" };
  }

  private inCli(cli: Cli, { name, spec }: Row, known: PlaceRow | undefined, read: Read | Error): ExtensionPlace {
    const target = cli.id;
    if (read instanceof Error) return { target, state: "unknown", file: known?.file, problem: saidOf(read) };
    const file = read.file.path, there = read.tables.map((table) => entryAt(read.root, table, name)).find((entry) => entry !== undefined), own = known?.file === file ? known : undefined;
    if (own && there !== undefined && canonical(there) === own.written)
      return { target, state: "ok", file, ...(own.state === "removing" && { problem: own.problem ?? note("Solum was stopped before this was done.") }) };
    if (known?.state === "written") return there === undefined || !own ? { target, state: "gone", file: known.file } : { target, state: "changed", file, now: this.found(cli.id, name, there) };
    if (there !== undefined ? samePlace(spec, readEntry(cli, name, there)) : this.twin(cli, read, spec)) return { target, state: "theirs", file };
    if (known) return { target, state: "failed", file, problem: known.problem ?? note("Solum was stopped before this was done.") };
    if (there !== undefined) return { target, state: "taken", file };
    try {
      entryFor(cli, name, spec);
      return { target, state: "absent", file };
    } catch (error) {
      return { target, state: "unfit", file, problem: saidOf(error as Error) };
    }
  }

  /** Brings the catalog up to what the files say, after a stop in the middle of a change. Only the catalog is written. */
  private settle(): void {
    const drop = this.db.sqlite.prepare("DELETE FROM extension_places WHERE extension_id = ? AND target = ?");
    for (const row of this.rows()) for (const [target, known] of this.places(row.id)) {
      if (known.state !== "writing" && known.state !== "removing") continue;
      const { state } = target === "solum" ? this.inSolum(row, known) : this.inCli(CLIS[target], row, known, this.tryRead(CLIS[target]));
      if (known.state === "writing" && state === "ok") this.mark(row.id, target, "written");
      if (known.state === "removing" && state !== "ok" && state !== "unknown") drop.run(row.id, target);
    }
    this.db.sqlite.exec("DELETE FROM extensions WHERE leaving = 1 AND NOT EXISTS (SELECT 1 FROM extension_places WHERE extension_id = extensions.id)");
  }

  private rows(): Row[] {
    return this.db.sqlite.prepare("SELECT * FROM extensions WHERE kind = 'mcp' ORDER BY title COLLATE NOCASE, id").all().map((row) => ({
      id: row.id as string, name: row.name as string, title: row.title as string, addedAt: row.added_at as string, leaving: row.leaving === 1,
      source: JSON.parse(row.source as string) as ServerSource, spec: JSON.parse(row.spec as string) as ServerSpec,
    }));
  }

  private row(id: string): Row {
    const row = this.rows().find((one) => one.id === id);
    if (!row) throw told(TypeError, "This server was removed meanwhile.");
    return row;
  }

  private places(id: string): Map<ExtensionTarget, PlaceRow> {
    return new Map(this.db.sqlite.prepare("SELECT * FROM extension_places WHERE extension_id = ?").all(id).filter(({ target }) => EXTENSION_TARGETS.includes(target as ExtensionTarget))
      .map(({ target, file, written, state, problem }) => [target as ExtensionTarget, { file: file as string, written: written as string, state: state as PlaceRow["state"], ...(problem ? { problem: JSON.parse(problem as string) as Said } : {}) }]));
  }

  private mark(id: string, target: ExtensionTarget, state: PlaceRow["state"], problem?: Said, written?: string): void {
    this.db.sqlite.prepare("UPDATE extension_places SET state = ?, problem = ?, written = coalesce(?, written) WHERE extension_id = ? AND target = ?")
      .run(state, problem ? JSON.stringify(problem) : null, written ?? null, id, target);
  }

  private checked({ name, title = name, source = { type: "command" }, url, command, settings = {}, secrets = [] }: NewExtension): Row {
    const shownAs = title.trim().replace(/\s+/g, " "), { type, ref, version } = source;
    if (!shownAs || shownAs.length > 80) throw told(TypeError, "Give it a name with 80 characters at most.");
    return {
      id: "", name: checkedName(name.trim()), title: shownAs, spec: checkedSpec({ url, command, settings, secrets }), addedAt: "", leaving: false,
      source: { type, ...(ref && { ref: ref.slice(0, 500) }), ...(version && { version: version.slice(0, 100) }) },
    };
  }

  private assertNew({ name, spec }: Row): void {
    const rows = this.rows();
    if (rows.some((row) => samePlace(row.spec, spec) && canonical(row.spec.settings) === canonical(spec.settings) && canonical(row.spec.secrets as unknown as Plain) === canonical(spec.secrets as unknown as Plain))) throw told(TypeError, "This server is in the list already.");
    if (rows.some((row) => row.name.toLowerCase() === name.toLowerCase())) throw told(TypeError, "There is a server with this name already. Choose another one.");
  }

  private insert(row: Row): string {
    this.assertNew(row);
    const id = randomUUID();
    this.db.sqlite.prepare("INSERT INTO extensions (id, kind, name, title, source, spec, added_at) VALUES (?, 'mcp', ?, ?, ?, ?, ?)")
      .run(id, row.name, row.title, JSON.stringify(row.source), JSON.stringify(row.spec), this.now().toISOString());
    return id;
  }
}

const textsIn = (value: Plain): string[] => (typeof value === "string" ? [value] : typeof value === "object" && value !== null ? Object.values(value).flatMap(textsIn) : []);

/** With only the texts that Solum would write there itself. */
function hidden(value: Plain, known: Set<string>): Plain {
  if (typeof value === "string") return known.has(value) ? value : "•••";
  if (Array.isArray(value)) return value.map((inner) => hidden(inner, known));
  return isTable(value) ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, hidden(inner, known)])) : value;
}
