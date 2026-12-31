import { createHash, randomUUID } from "node:crypto";
import { launcherOf } from "../adapters/localAgents.js";
import type { McpServerInfo, NewMcpServer } from "../adapters/mcpServers.js";
import type { OneDb } from "../db/oneDb.js";
import { scrubSecrets } from "../security/scrubSecrets.js";
import { insteadOfCursor, programProblem } from "../models/programs.js";
import { inEnglish, textOf, told, withText, type SolumText } from "../texts.js";
import { secretParts, SHORTEST_SECRET } from "../adapters/mcpSession.js";
import { CLI_IDS, CLIS, commandLines, commandOf, entryFor, isUsedHere, readEntry, programIdentity, runCli, startedBy, unsure, type Cli, type CliId, type CliPlace } from "./clis.js";
import { ConfigError, contentOf, editConfig, entryAt, keepCopy, parseConfig, readConfig, replaceConfig, type ConfigFile } from "./configFile.js";
import { memberOf } from "./json.js";
import { assertText, checkedName, checkedSpec, downloadsFrom, joinCommand, samePlace, type ServerSpec } from "./server.js";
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
  -- The file behind "file", which can be a link that leads somewhere else by now. What stands there is not Solum's then.
  real TEXT,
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
  /** Its name there tells it from another one with the same title. */
  source: ServerSource;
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
  /** The names of what else it says. */
  more: string[];
  /** Why Solum cannot take it into its catalog. */
  problem?: Said;
}

export interface CliInfo { id: CliId; name: string; file: string; here: boolean; /** Why Solum writes nothing there. */ problem?: Said }
/** With `sync`, new servers are meant for every CLI that is not `out`. Nothing is written without a yes either way. */
export interface ExtensionChoices { sync: boolean; out: CliId[] }

export interface ExtensionsState { clis: CliInfo[]; items: Extension[]; found: FoundServer[]; choices: ExtensionChoices }
/** Of the places where something was to happen. */
export interface ExtensionResult { target: ExtensionTarget; label: string; ok: boolean; problem?: Said; /** Where the file from before is, also when the change has failed. */ copy?: string }

/** One thing that Solum has put into the settings of other programs, as the app shows it when all of them are to go. */
export interface AddedEntry {
  kind: "server" | "skill";
  name: string;
  /** The programs that have it. For a skill, those on this computer that read its folder. */
  programs: string[];
  /** The file that it stands in, or the folder that it is. */
  file: string;
  /** False when it stays, and `notes` says why. */
  goes: boolean;
  notes: Said[];
  /** For a program that writes its file itself. */
  commands?: string[];
}
/** `before` stands for how it is there now. It can have words of others in it, so it is not for the app. */
export interface Added<Request> { entry: AddedEntry; request: Request; before: string }
export interface TakenEntry extends Pick<AddedEntry, "kind" | "name" | "programs" | "file"> { ok: boolean; problem?: Said; /** Where the file from before is. */ copy?: string }
type OneCli = { action: "remove"; id: string; targets: [CliId] };

/** The servers of the chat. */
export interface ChatServers {
  list(): McpServerInfo[];
  add(server: NewMcpServer): Promise<McpServerInfo>;
  remove(id: string): Promise<boolean>;
}

const CHOICES_KEY = "extensions.choices";
const STALE = "Stale preview: something has changed since you looked at it. Nothing was written. Look at it again.";

interface Row { id: string; name: string; title: string; source: ServerSource; spec: ServerSpec; addedAt: string; leaving: boolean }
interface PlaceRow { file: string; real: string; written: string; state: "writing" | "written" | "failed" | "removing"; problem?: Said }
interface Read { file: ConfigFile; root: Table; tables: string[][] }
/** A planned change with what is needed to carry it out. */
interface Step extends PlannedChange { before: string; /** What `before` is once this is done, for a file that Solum writes itself. */ after?: string; /** Gives the id of what the chat has got. */ run?: () => Promise<string | void>; written?: string; real?: string; copy?: string }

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
  /** Something is written now, so what is not done yet has not failed. */
  private busy = false;
  /** The files that have a copy already, while all entries go. Else the copies of the ones in between would push out how a file was at first. */
  private copied?: Set<string>;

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
    const here = await Promise.all(CLI_IDS.map((id) => this.isHere(CLIS[id])));
    this.settle();
    const reads = new Map(CLI_IDS.filter((_, index) => here[index]).map((id) => [id, this.tryRead(CLIS[id])])), rows = this.rows(), items = rows.map((row) => this.show(row, reads));
    const clis = CLI_IDS.map((id): CliInfo => {
      const read = reads.get(id);
      return { id, name: CLIS[id].name, file: CLIS[id].file(this.place), here: !!read, ...(read instanceof Error && { problem: saidOf(read) }) };
    });
    const found: FoundServer[] = [];
    for (const [id, read] of reads) if (!(read instanceof Error)) for (const table of read.tables) for (const [name, entry] of this.entries(read, table)) {
      const seen = readEntry(CLIS[id], name, entry);
      // Solum itself, for one agent alone. Taken over for others, it would let them in as that one.
      if (startedBy(entry)[0] === launcherOf(this.db.workspaceDir)) continue;
      if (!rows.some((row) => row.name.toLowerCase() === name.toLowerCase() || samePlace(row.spec, seen))) found.push(this.found(id, name, entry));
    }
    return { clis, items, found, choices: this.choices() };
  }

  /** Into the catalog, with nothing written anywhere. Where it was found it stays the user's own entry. */
  async take(cli: CliId, name: string, as = name): Promise<string> {
    const read = this.read(CLIS[cli]), entry = read.tables.map((table) => entryAt(read.root, table, name)).find((value) => value !== undefined);
    if (entry === undefined) throw told(TypeError, "This server is not there any more.");
    const { problem, bare: _, more: __, ...spec } = readEntry(CLIS[cli], name, entry);
    if (startedBy(entry)[0] === launcherOf(this.db.workspaceDir)) throw new TypeError("This is Solum itself, for this agent alone.");
    if (problem) throw problem;
    return this.insert(this.checked({ ...spec, name: as, title: name.length > 80 ? as : name, source: { type: "found", ref: CLIS[cli].name } }));
  }

  /** What Solum has written there is the user's own from now on. No file is touched. */
  release(id: string, target: ExtensionTarget): Promise<boolean> {
    return this.next(() => {
      const gone = this.forget(id, target);
      this.settle();
      return gone;
    });
  }

  private forget(id: string, target: ExtensionTarget): boolean {
    return this.db.sqlite.prepare("DELETE FROM extension_places WHERE extension_id = ? AND target = ?").run(id, target).changes > 0;
  }

  private next<T>(task: () => T | Promise<T>): Promise<T> {
    const run = this.last.then(task);
    this.last = run.catch(() => {});
    return run;
  }

  async preview(request: ExtensionRequest): Promise<ExtensionPreview> {
    const { steps, ...preview } = await this.plan(request);
    return preview;
  }

  /** Does what the user has seen, if it would still be exactly that. Every place is a try of its own. `values` go to the credential store alone. */
  apply(request: ExtensionRequest, digest: string, values: Record<string, string> = {}): Promise<{ id: string; results: ExtensionResult[] }> {
    return this.next(async () => {
      this.busy = true;
      try {
        return await this.carryOut(request, digest, values);
      } finally {
        this.busy = false;
        this.settle();
      }
    });
  }

  /** Everything of Solum's in the files of the CLIs, each by itself. What the chat has is Solum's own, and not in here. */
  added(): Promise<Added<OneCli>[]> {
    return this.next(async () => {
      this.settle();
      const all: Added<OneCli>[] = [], rows = this.rows();
      for (const cli of CLI_IDS) for (const { id, name } of rows) {
        const known = this.places(id).get(cli);
        if (!known) continue;
        const request: OneCli = { action: "remove", id, targets: [cli] }, { change, problem, notes, commands, file = known.file, before } = (await this.plan(request)).steps[0]!;
        all.push({ request, before, entry: { kind: "server", name, programs: [CLIS[cli].name], file, goes: change === "remove" && !problem, notes: [...(problem ? [problem] : []), ...notes], ...(commands && !problem && { commands }) } });
      }
      return all;
    });
  }

  /** Takes out what goes in `seen`, one after the other. Each is a try of its own, and one that is not as it was seen stays. */
  takeOut(seen: Added<OneCli>[]): Promise<TakenEntry[]> {
    return this.next(async () => {
      this.busy = true;
      this.copied = new Set();
      // Several can stand in one file. From the second one on it is as Solum has left it, or somebody else has changed it.
      const left = new Map<string, string>(), taken: TakenEntry[] = [];
      try {
        for (const { entry: { kind, name, programs, file, goes }, request, before } of seen) if (goes) {
          let copy: string | undefined, problem: Said | undefined;
          try {
            const { digest, steps: [now] } = await this.plan(request);
            if (now!.change !== "remove" || now!.problem || now!.before !== (left.get(before) ?? before)) problem = now!.problem ?? note("{file} was changed by something else at this moment, so Solum has not touched it. Look at it again.", { file });
            else {
              ({ copy, problem } = (await this.carryOut(request, digest, {})).results[0]!);
              if (!problem && now!.after) left.set(before, now!.after);
            }
          } catch (error) {
            problem = saidOf(error as Error);
          }
          taken.push({ kind, name, programs, file, ok: !problem, ...(problem && { problem }), ...(copy && { copy }) });
        }
        return taken;
      } finally {
        this.busy = false;
        this.copied = undefined;
        this.settle();
      }
    });
  }

  private async carryOut(request: ExtensionRequest, digest: string, values: Record<string, string>) {
    const plan = await this.plan(request, values), { steps } = plan;
    if (plan.digest !== digest) throw told(Error, STALE);
    const doing = steps.filter(({ change, problem }) => change !== "none" && !problem);
    if (request.action === "install" && !doing.length) throw told(TypeError, "Choose at least one place where this server can go.");
    if (request.action !== "remove" && doing.some(({ target }) => target === "solum")) {
      const missing = plan.secrets.find(({ name }) => !values[name]?.trim());
      if (missing) throw told(TypeError, "Solum itself needs the secret {name}. Write it, or leave Solum out.", { name: missing.name });
      // Otherwise the chat would refuse it after the others have got theirs.
      if (plan.secrets.some(({ name }) => isShort(values[name]!))) throw told(TypeError, "A secret needs at least {count} characters. A short setting that is no secret can be a part of the command.", { count: SHORTEST_SECRET });
    }
    // All of it is written down first. After a stop, the state of the files says how far it came.
    const id = this.db.transaction(() => {
      const made = request.action === "install" ? this.insert(this.checked(request.server)) : request.id;
      if (request.action === "remove" && !request.targets) this.db.sqlite.prepare("UPDATE extensions SET leaving = 1 WHERE id = ?").run(made);
      for (const { target, change, written = "", file = "", real = "" } of doing) {
        if (change === "remove") this.mark(made, target, "removing");
        else this.db.sqlite.prepare("INSERT OR REPLACE INTO extension_places (extension_id, target, file, real, written, state) VALUES (?, ?, ?, ?, ?, ?)")
          // When this one is stopped or fails, what somebody else has put there is still only a change of Solum's own entry, and can be replaced again.
          .run(made, target, file, real, written, change === "replace" ? "written" : "writing");
      }
      return made;
    });
    const results: ExtensionResult[] = [];
    for (const step of doing) {
      const { target, label, change } = step;
      let problem: Said | undefined;
      try {
        const written = await step.run!();
        if (change === "remove") this.forget(id, target);
        else this.db.transaction(() => {
          this.mark(id, target, "written", undefined, written ?? undefined);
          this.db.sqlite.prepare("UPDATE extension_places SET real = ? WHERE extension_id = ? AND target = ?").run(step.real ?? "", id, target);
        });
      } catch (error) {
        problem = saidOf(error as Error);
        this.mark(id, target, change === "remove" ? "removing" : change === "replace" ? "written" : "failed", problem);
      }
      results.push({ target, label, ok: !problem, ...(problem && { problem }), ...(step.copy && { copy: step.copy }) });
    }
    // What somebody else has changed stays there, and is theirs.
    if (request.action === "remove") for (const { target, change, problem } of steps) if (change === "none" && !problem) this.forget(id, target);
    return { id, results };
  }

  private async plan(request: ExtensionRequest, values: Record<string, string> = {}): Promise<ExtensionPreview & { steps: Step[] }> {
    const row = request.action === "install" ? { ...this.checked(request.server), id: "" } : this.row(request.id);
    if (request.action === "install") this.assertNew(row);
    // The list can come from a backup, and that from somebody else.
    if (request.action === "write") this.checked({ ...row, ...row.spec });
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
    const { name, title, source, spec: { url, command, settings, secrets } } = row, hosts = url ? [new URL(url).host] : downloadsFrom(row.spec);
    const preview = { action: request.action, name, title, source, ...(url && { url }), ...(command && { command: joinCommand(command) }), settings, secrets, hosts, changes: steps.map(({ before, after, run, written, real, copy, ...change }) => change) };
    // Also whose it is and where it was written, so that a yes for one state of the catalog is none for another.
    const digest = sha256(JSON.stringify([request, row, [...known], preview, steps.map(({ before }) => before)]));
    return { ...preview, digest, steps };
  }

  private async planCli(step: Step, cli: Cli, { name, spec }: Row, known: PlaceRow | undefined, leaving: boolean): Promise<void> {
    const doubt = unsure(cli, this.place);
    if (doubt) throw doubt;
    const read = this.read(cli), { file, root, tables } = read, format = cli.format;
    step.file = file.path;
    const at = tables.find((table) => entryAt(root, table, name) !== undefined), there = at && entryAt(root, at, name), own = known && isAt(known, file) ? known : undefined;
    step.real = file.real;
    const mine = own && there !== undefined && canonical(there) === own.written;
    // The other parts of the file of Claude Code change all the time.
    step.before = JSON.stringify([file.real, cli.byCommand ? canonical(there) : file.bytes ? sha256(file.bytes) : null]);
    if (known && !own) step.notes.push(elsewhere(known, cli));
    let value: Table | undefined;
    if (leaving) {
      if (own && there === undefined) step.notes.push(note("It is not there any more."));
      if (own && there !== undefined && !mine) step.notes.push(note("Somebody else has changed it there, so it stays."));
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
      const other = cli.id === "cursor" ? await insteadOfCursor(this.place.env) : undefined;
      if (other) step.notes.push(note("The command cursor-agent is {program} here. This is written for Cursor, and Solum does not know whether {program} reads it.", { program: other }));
      step.written = canonical(value);
    }
    const put = value, copy = (now: ConfigFile) => {
      if (this.copied?.has(now.real)) return;
      step.copy = keepCopy(now, this.db.workspaceDir, cli.id, this.now());
      this.copied?.add(now.real);
    };
    // What others have put there is shown without the values, because one of them can be a secret.
    if (there !== undefined && !mine) step.removed = lines(pretty(name, hidden(there, new Set(textsIn(value!)))));
    if (cli.byCommand) {
      const problem = await programProblem(cli.command);
      if (problem) throw withText(new ConfigError(inEnglish(problem)), problem);
      const program = await commandOf(cli, this.place);
      if (!program) throw told(ConfigError, "Solum does not find the command {command}, which has to make this change.", { command: cli.command });
      const identity = programIdentity(program);
      step.before += identity;
      const commands = commandLines(name, put, there !== undefined);
      step.commands = commands.map((args) => joinCommand([cli.command, ...args]));
      if (mine) step.removed = lines(pretty(name, there!));
      if (put) step.added = lines(pretty(name, put));
      const entryNow = () => { const now = this.read(cli); return { file: now.file, entry: entryAt(now.root, tables[0]!, name) }; };
      step.run = async () => {
        // The places before this one can have taken a while.
        // Each command can take a while, and the CLI can update itself meanwhile. Another program has no yes of the user, not even to put something back.
        const run = (args: string[]) => {
          if (programIdentity(program) !== identity) throw told(ConfigError, "The command {command} was changed at this moment, so Solum has not run it. Look at it again.", { command: cli.command });
          return runCli(program, args, this.place);
        };
        const last = entryNow();
        if (last.file.real !== file.real || canonical(last.entry) !== canonical(there)) throw told(ConfigError, "{file} was changed by something else at this moment, so Solum has not touched it. Look at it again.", { file: file.path });
        copy(last.file);
        try {
          // It refuses a name that is taken by then.
          for (const args of commands) await run(args);
        } catch (error) {
          // Taken out, and nothing came in its place. A secret must not stand in a command, so then there is only the copy.
          if (put && isTable(there) && entryNow().entry === undefined && !hasBareSecret(cli, name, there)) await (async () => run(commandLines(name, there, false)[0]!))().catch(() => {});
          throw error;
        }
        const made = entryNow();
        // Its command can put a file of its own in the place of a link.
        step.real = made.file.real;
        if (canonical(made.entry) !== canonical(put)) throw told(ConfigError, "The command of the CLI has ended, but the entry in {file} is not what it should be.", { file: file.path });
      };
      return;
    }
    const { text, edits } = editConfig(file, format, at ?? tables[0]!, name, put);
    step.line = edits[0]!.line;
    step.after = JSON.stringify([file.real, sha256(contentOf(file, text))]);
    if (mine) step.removed = lines(edits[0]!.piece);
    if (put) step.added = lines(edits.at(-1)!.piece);
    step.run = async () => {
      copy(file);
      replaceConfig(file, text);
    };
  }

  private planSolum(step: Step, { title, spec }: Row, known: PlaceRow | undefined, leaving: boolean, values: Record<string, string>): void {
    const servers = this.servers(), all = servers.list(), mine = known?.written ? all.find(({ id }) => id === known.written) : undefined;
    step.before = JSON.stringify([mine?.id, mine?.name]);
    if (leaving) {
      if (!mine) return void step.notes.push(note("It is not there any more."));
      step.change = "remove";
      step.notes.push(note("Solum forgets this server, its secrets and what you allowed its tools."));
      step.run = async () => { await servers.remove(mine.id); };
      return;
    }
    if (mine) return void step.notes.push(note("It is there already."));
    const short = spec.url && Object.entries(spec.settings).find(([, value]) => isShort(value));
    if (short) throw told(ConfigError, "Solum keeps each header like a secret, and {name} is too short for that. Leave out the header or Solum.", { name: short[0] });
    const command = spec.command && this.chatCommand(spec), same = all.some((server) => samePlace({ url: spec.url, command }, server));
    if (same && !spec.secrets.length) return void step.notes.push(note("It is there already, and not from Solum's catalog."));
    step.change = "add";
    step.notes.push(spec.url ? note("Solum asks this address which tools it has. All of them are off until you allow them.") : note("Solum starts this program once, to see which tools it has. All of them are off until you allow them."));
    step.run = async () => {
      const secrets = { ...(spec.url && spec.settings), ...Object.fromEntries(spec.secrets.map(({ name, prefix = "" }) => [name, spec.url ? prefix + values[name]!.trim() : values[name]!])) };
      const { id } = await servers.add({ name: title, ...(spec.url ? { url: spec.url } : { command: joinCommand(command!) }), secrets, keep: true });
      return id;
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
    const { url, command, settings, secrets, more, problem } = readEntry(CLIS[cli], name, entry);
    return { cli, name, ...(url !== undefined && { url }), ...(command && { command: joinCommand(command) }), settings, secrets: secrets.map((secret) => secret.name), more, ...(problem && { problem: saidOf(problem) }) };
  }

  private isHere(cli: Cli): Promise<boolean> { return isUsedHere(cli, this.place); }

  /** Why a change is not done. */
  private open() { return note(this.busy ? "Solum is still writing this." : "Solum was stopped before this was done."); }

  private show(row: Row, reads: Map<CliId, Read | Error>): Extension {
    const known = this.places(row.id), { url, command, settings, secrets } = row.spec;
    const targets = EXTENSION_TARGETS.filter((target) => target === "solum" || known.has(target) || reads.has(target));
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
    return known ? { target, state: "failed", problem: known.problem ?? this.open() } : { target, state: "absent" };
  }

  private inCli(cli: Cli, { name, spec }: Row, known: PlaceRow | undefined, read: Read | Error): ExtensionPlace {
    const target = cli.id;
    if (read instanceof Error) return { target, state: "unknown", file: known?.file, problem: saidOf(read) };
    const file = read.file.path, there = read.tables.map((table) => entryAt(read.root, table, name)).find((entry) => entry !== undefined), own = known && isAt(known, read.file) ? known : undefined;
    if (own && there !== undefined && canonical(there) === own.written)
      return { target, state: "ok", file, ...(own.state === "removing" && { problem: own.problem ?? this.open() }) };
    if (known?.state === "written" && !own) return { target, state: "gone", file: known.real, problem: elsewhere(known, cli) };
    if (known?.state === "written") return there === undefined ? { target, state: "gone", file } : { target, state: "changed", file, now: this.found(cli.id, name, there) };
    if (there !== undefined ? samePlace(spec, readEntry(cli, name, there)) : this.twin(cli, read, spec)) return { target, state: "theirs", file };
    if (known) return { target, state: "failed", file, problem: known.problem ?? this.open() };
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
    if (this.busy) return;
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
      .map(({ target, file, real, written, state, problem }) => [target as ExtensionTarget, { file: file as string, real: (real ?? "") as string, written: written as string, state: state as PlaceRow["state"], ...(problem ? { problem: JSON.parse(problem as string) as Said } : {}) }]));
  }

  private mark(id: string, target: ExtensionTarget, state: PlaceRow["state"], problem?: Said, written?: string): void {
    this.db.sqlite.prepare("UPDATE extension_places SET state = ?, problem = ?, written = coalesce(?, written) WHERE extension_id = ? AND target = ?")
      .run(state, problem ? JSON.stringify(problem) : null, written ?? null, id, target);
  }

  private checked({ name, title = name, source = { type: "command" }, url, command, settings = {}, secrets = [] }: NewExtension): Row {
    const shownAs = title.trim().replace(/\s+/g, " "), { type, ref, version } = source;
    if (!shownAs || shownAs.length > 80) throw told(TypeError, "Give it a name with 80 characters at most.");
    for (const text of [shownAs, ref, version]) if (text) assertText(text, 500);
    return {
      id: "", name: checkedName(name.trim()), title: shownAs, spec: checkedSpec({ url, command, settings, secrets }), addedAt: "", leaving: false,
      source: { type, ...(ref && { ref }), ...(version && { version }) },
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

const elsewhere = (known: PlaceRow, cli: Cli) => note("Solum wrote it into {old} before. That file is not the one that {cli} uses now, so it stays as it is.", { old: known.real, cli: cli.name });
const isAt = (known: PlaceRow, file: ConfigFile) => known.file === file.path && known.real === file.real;
const textsIn = (value: Plain): string[] => (typeof value === "string" ? [value] : typeof value === "object" && value !== null ? Object.values(value).flatMap(textsIn) : []);

/** Shorter than what Solum could find again in the words of a server. */
const isShort = (value: string) => secretParts(value).some((part) => part.length < SHORTEST_SECRET);
const hasBareSecret = (cli: Cli, name: string, entry: Table) => !!readEntry(cli, name, entry).bare || scrubSecrets(canonical(entry)) !== canonical(entry);

/** With only the texts that Solum would write there itself. */
function hidden(value: Plain, known: Set<string>): Plain {
  if (typeof value === "string") return known.has(value) ? value : "•••";
  if (Array.isArray(value)) return value.map((inner) => hidden(inner, known));
  return isTable(value) ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, hidden(inner, known)])) : value;
}
