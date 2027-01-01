import { createHash, randomUUID } from "node:crypto";
import { isLocalAgentId, launcherOf, writeLauncher, type AgentProgram, type LocalAgent, type LocalAgents } from "../adapters/localAgents.js";
import type { OneDb } from "../db/oneDb.js";
import { programProblem } from "../models/programs.js";
import { inEnglish, told, withText } from "../texts.js";
import { AGENT_CLIS, CLI_IDS, CLIS, commandOf, entryFor, isUsedHere, OWN_CLIS, OWN_ENTRY, programIdentity, runCli, startedBy, type AgentCli, type Cli, type CliPlace, type OwnCli } from "./clis.js";
import { ConfigError, editConfig, entryAt, keepCopy, parseConfig, readConfig, replaceConfig, type ConfigFile } from "./configFile.js";
import { note, saidOf, type Added, type Said, type TakenEntry } from "./extensions.js";
import { memberOf } from "./json.js";
import { joinCommand } from "./server.js";
import { canonical, isTable, type Plain, type Table } from "./values.js";

/** How Solum stands in the settings of a program. `old`: with an id that lets nobody in any more. */
export type AgentEntryState = "none" | "ok" | "old";
export interface AgentProgramState {
  cli: OwnCli;
  /** What the maker calls it. The agent has this name in Solum too. */
  name: string;
  /** Whether it is used on this computer. */
  here: boolean;
  file: string;
  entry: AgentEntryState;
  agent?: LocalAgent;
  /** Why its settings cannot be read. */
  problem?: Said;
}
/** One that the user has added by hand, with what to put into its settings. */
export interface OtherAgent extends LocalAgent { command: string; config: string }
export interface LocalAgentsState { /** False on Windows. */ supported: boolean; programs: AgentProgramState[]; others: OtherAgent[] }

export interface AgentEntryPreview {
  action: "add" | "remove";
  cli: OwnCli;
  /** Of the agent that would be let in, or that would be taken back. */
  id: string;
  name: string;
  file: string;
  /** Exactly what would be run, one after the other. Empty for a program whose settings file Solum changes itself. */
  commands: string[];
  /** For a program that Solum changes in its settings file: the lines that it takes out, and the ones that it puts in. */
  removed?: string[];
  added?: string[];
  notes: Said[];
  /** With one, nothing is run. An agent is taken back all the same. */
  problem?: Said;
  /** Stands for exactly this, and for the entries and the program as they are now. */
  digest: string;
}
export interface AgentEntryResult { ok: boolean; problem?: Said; /** Where the file from before is. */ copy?: string }

/** The settings of programs that have Solum in them, also where the user has put it by hand. */
export function filesWithSolum(workspaceDir: string, place: CliPlace): string[] {
  return CLI_IDS.flatMap((id) => {
    try { return lookIn(CLIS[id], place, workspaceDir).mine.length ? [CLIS[id].file(place)] : []; } catch { return []; }
  });
}

interface Mine { name: string; id?: string; entry: Plain }
interface Look { file: ConfigFile; root: Table; tables: string[][]; mine: Mine[]; names: string[] }
interface Plan extends AgentEntryPreview {
  file: string;
  args: string[][];
  look?: Look;
  program?: string;
  identity: string;
  /** For a program whose settings file Solum changes: the whole file as it would be. */
  editText?: string;
}
type Request = { cli: OwnCli; id: string };

const NAME = "solum", STALE = "Stale preview: something has changed since you looked at it. Nothing was written. Look at it again.";
const lines = (text: string) => text.replace(/^\r?\n|\r?\n$/g, "").split(/\r?\n/);

/** One that is installed here, or that Solum has something in or let in. */
async function here(cli: AgentCli, place: CliPlace): Promise<boolean> {
  return cli.here ? cli.here(place) : isUsedHere(cli as unknown as Cli, place);
}

/**
 * Puts Solum into the settings of the programs that can use its tool server, and takes it out (#823, #947). Claude Code and
 * Codex are changed with their own commands. For Grok CLI, Grok Build, Antigravity and OpenCode Solum edits only the one entry
 * in their settings file, after showing the exact lines, and keeps a copy of the file. Which entry is Solum's says its command,
 * the launcher of this workspace, and not a note of Solum: so it is known also after a restore.
 */
export class AgentEntries {
  /** One at a time, because each reads a file and lets a program change it. */
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly db: OneDb, private readonly agents: LocalAgents, private readonly place: CliPlace, private readonly program: () => AgentProgram) {}

  /** Reads the settings of the programs. Starts nothing and writes nothing. */
  async state(): Promise<LocalAgentsState> {
    const all = this.agents.list(), launcher = launcherOf(this.db.workspaceDir);
    const found = await Promise.all(OWN_CLIS.map(async (id): Promise<AgentProgramState> => {
      const cli = AGENT_CLIS[id], agent = all.find((one) => one.cli === id), base = { cli: id, name: cli.name, here: await here(cli, this.place), file: cli.file(this.place), ...(agent && { agent }) };
      try {
        const { mine } = this.look(id);
        return { ...base, entry: !mine.length ? "none" : agent && mine.some((one) => one.id === agent.id) ? "ok" : "old" };
      } catch (error) {
        return { ...base, entry: "none", problem: saidOf(error as Error) };
      }
    }));
    // A program that is not installed is not shown. One that Solum has let in or written into stays, so that it can be taken back.
    const programs = found.filter((one) => one.here || one.agent || one.entry !== "none");
    const others = all.filter(({ cli }) => cli === undefined).map((agent): OtherAgent => ({
      ...agent, command: joinCommand([launcher, agent.id]), config: JSON.stringify({ mcpServers: { [NAME]: { command: launcher, args: [agent.id] } } }, null, 2),
    }));
    return { supported: process.platform !== "win32", programs, others };
  }

  /** For any other agent. The user puts the command into its settings. */
  create(name: string): Promise<LocalAgent> {
    return this.next(() => {
      if (OWN_CLIS.some((id) => AGENT_CLIS[id].name.toLowerCase() === name.trim().toLowerCase())) throw told(TypeError, "There is an agent with this name already. Choose another name.");
      writeLauncher(this.db.workspaceDir, this.program());
      return this.agents.add({ name });
    });
  }

  async preview(action: AgentEntryPreview["action"], cli: OwnCli): Promise<AgentEntryPreview> {
    const { args, look, program, identity, editText, ...preview } = await this.plan(action, { cli, id: this.agentOf(cli)?.id ?? randomUUID() });
    return preview;
  }

  /** What the user has seen, if it would still be exactly that. */
  add(request: Request, digest: string): Promise<AgentEntryResult> {
    return this.next(async () => {
      if (!isLocalAgentId(request.id)) throw new TypeError("id must be a UUID in lower case.");
      const plan = await this.plan("add", request), before = this.agentOf(request.cli);
      if (plan.digest !== digest || (before && before.id !== request.id)) throw told(Error, STALE);
      if (plan.problem) return { ok: false, problem: plan.problem };
      writeLauncher(this.db.workspaceDir, this.program());
      // First, so that the program finds itself let in as soon as it has the command.
      if (!before) this.agents.add({ id: request.id, name: plan.name, cli: request.cli });
      const result = await this.carryOut(plan);
      // Nobody can come in with an id that stands nowhere.
      if (!result.ok && !before && !this.has(request.cli, request.id)) this.agents.remove(request.id);
      return result;
    });
  }

  /** The agent is taken back before anything else, also when its settings are not as they were shown or cannot be changed. */
  remove(request: Request, digest: string): Promise<AgentEntryResult> {
    // Not in the queue, because a program that runs can take a minute.
    if (this.agentOf(request.cli)?.id === request.id) this.agents.remove(request.id);
    return this.next(async () => {
      const plan = await this.plan("remove", request);
      if (plan.digest !== digest) throw told(Error, "Stale preview: something has changed since you looked at it. The agent gets nothing more, but its entry was not touched. Look at it again.");
      return plan.problem ? { ok: false, problem: plan.problem } : this.carryOut(plan);
    });
  }

  /** For the list of all that Solum has put into other programs. */
  added(): Promise<Added<Request>[]> {
    return this.next(async () => {
      const all: Added<Request>[] = [];
      for (const cli of OWN_CLIS) {
        const id = this.agentOf(cli)?.id ?? "", { commands, notes, problem, file, digest, look } = await this.plan("remove", { cli, id });
        if (!look?.mine.length) continue;
        all.push({ request: { cli, id }, before: digest, entry: { kind: "server", name: look.mine[0]!.name, programs: [AGENT_CLIS[cli].name], file, goes: !problem, notes: [...(problem ? [problem] : []), ...notes], ...(commands.length && { commands }) } });
      }
      return all;
    });
  }

  async takeOut(seen: Added<Request>[]): Promise<TakenEntry[]> {
    const taken: TakenEntry[] = [];
    for (const { entry: { kind, name, programs, file, goes }, request, before } of seen) if (goes) {
      const { ok, problem, copy } = await this.remove(request, before).catch((error: Error): AgentEntryResult => ({ ok: false, problem: saidOf(error) }));
      taken.push({ kind, name, programs, file, ok, ...(problem && { problem }), ...(copy && { copy }) });
    }
    return taken;
  }

  private next<T>(task: () => T | Promise<T>): Promise<T> {
    const run = this.last.then(task);
    this.last = run.catch(() => {});
    return run;
  }

  private agentOf(cli: OwnCli): LocalAgent | undefined { return this.agents.list().find((agent) => agent.cli === cli); }

  private has(cli: OwnCli, id: string): boolean {
    try { return this.look(cli).mine.some((one) => one.id === id); } catch { return true; }
  }

  private look(id: OwnCli): Look { return lookIn(AGENT_CLIS[id], this.place, this.db.workspaceDir); }

  private async plan(action: AgentEntryPreview["action"], { cli: id, id: agentId }: Request): Promise<Plan> {
    const cli = AGENT_CLIS[id], plan: Plan = { action, cli: id, id: agentId, name: cli.name, file: cli.file(this.place), commands: [], args: [], notes: [], identity: "", digest: "" };
    const launcher = launcherOf(this.db.workspaceDir);
    try {
      if (process.platform === "win32") throw told(ConfigError, "Solum cannot add itself to agents on Windows yet.");
      const look = plan.look = this.look(id), stays = action === "add" && look.mine.find((one) => one.id === agentId);
      // The name this program has for Solum here, or a free one when another server of the user has the name already.
      const free = action === "add" && !stays ? ["", "-2", "-3", "-4", "-5"].map((end) => NAME + end).find((name) => !look.names.includes(name) || look.mine.some((one) => one.name === name)) : undefined;
      if (action === "add" && !stays && !free) throw told(ConfigError, "{cli} has another server with this name. Solum does not write over it, so choose another name.", { cli: cli.name });
      if (cli.byCommand) {
        const own = OWN_ENTRY[id as keyof typeof OWN_ENTRY];
        for (const { name } of look.mine) if (!stays || name !== stays.name) plan.args.push(own.remove(name));
        if (action === "add" && !stays) plan.args.push(own.add(free!, [launcher, agentId]));
        if (!plan.args.length) plan.notes.push(note(action === "add" ? "It is there already." : "It is not there any more."));
        else {
          const problem = await programProblem(cli.command);
          if (problem) throw withText(new ConfigError(inEnglish(problem)), problem);
          plan.program = await commandOf(cli, this.place);
          if (!plan.program) throw told(ConfigError, "Solum does not find the command {command}, which has to make this change.", { command: cli.command });
          plan.identity = programIdentity(plan.program);
        }
      } else {
        const ops: { name: string; value?: Table }[] = [];
        for (const { name } of look.mine) if (!stays || name !== stays.name) ops.push({ name, value: undefined });
        if (action === "add" && !stays) ops.push({ name: free!, value: entryFor(cli as unknown as Cli, free!, { command: [launcher, agentId], settings: {}, secrets: [] }) });
        if (!ops.length) plan.notes.push(note(action === "add" ? "It is there already." : "It is not there any more."));
        else {
          let text = look.file.text;
          const removed: string[] = [], added: string[] = [];
          for (const op of ops) {
            const now = { ...look.file, text }, root = parseConfig(now, cli.format), tables = cli.tables(root);
            const at = tables.find((table) => entryAt(root, table, op.name) !== undefined) ?? tables[0]!;
            const change = editConfig(now, cli.format, at, op.name, op.value);
            if (op.value === undefined) { const piece = change.edits[0]?.piece; if (piece) removed.push(...lines(piece)); }
            else {
              if (change.edits.length > 1) removed.push(...lines(change.edits[0]!.piece));
              added.push(...lines(change.edits.at(-1)!.piece));
            }
            text = change.text;
          }
          plan.editText = text;
          if (removed.length) plan.removed = removed;
          if (added.length) plan.added = added;
        }
      }
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      // Nothing is run and nothing is written then, so nothing is shown.
      plan.args = [];
      plan.editText = undefined; plan.added = undefined; plan.removed = undefined;
      plan.problem = saidOf(error);
    }
    plan.commands = plan.args.map((args) => joinCommand([cli.command, ...args]));
    // Whether there is an agent is no part of it: taking one back comes first, and the entry is the same then. The whole file is,
    // so that a change in another line of it makes the preview old.
    const fileHash = plan.look?.file.bytes ? createHash("sha256").update(plan.look.file.bytes).digest("hex") : "";
    plan.digest = createHash("sha256").update(JSON.stringify([action, id, agentId, plan.commands, plan.added ?? null, plan.removed ?? null, plan.problem, plan.identity, plan.look?.file.real, fileHash, plan.look?.mine.map(({ name, entry }) => [name, canonical(entry)])])).digest("hex");
    return plan;
  }

  private async carryOut({ action, cli: id, id: agentId, args, look, program, identity, editText }: Plan): Promise<AgentEntryResult> {
    if (!look) return { ok: true };
    const cli = AGENT_CLIS[id], launcher = cli.byCommand ? args.length : editText !== undefined;
    if (!launcher) return { ok: true };
    let copy: string | undefined;
    try {
      copy = keepCopy(look.file, this.db.workspaceDir, id);
      if (cli.byCommand) {
        for (const one of args) {
          // The program can update itself meanwhile. Another one has no yes of the user.
          if (programIdentity(program!) !== identity) throw told(ConfigError, "The command {command} was changed at this moment, so Solum has not run it. Look at it again.", { command: cli.command });
          await runCli(program!, one, this.place);
        }
      } else replaceConfig(look.file, editText!);
      const { mine } = this.look(id), right = action === "remove" ? !mine.length : mine.length === 1 && mine[0]!.id === agentId;
      if (!right) throw told(ConfigError, "The command of the CLI has ended, but the entry in {file} is not what it should be.", { file: look.file.path });
      return { ok: true, ...(copy && { copy }) };
    } catch (error) {
      return { ok: false, problem: saidOf(error as Error), ...(copy && { copy }) };
    }
  }
}

function lookIn(cli: Pick<Cli, "file" | "format" | "tables">, place: CliPlace, workspaceDir: string): Look {
  const file = readConfig(cli.file(place)), root = parseConfig(file, cli.format), tables = cli.tables(root), launcher = launcherOf(workspaceDir);
  const all = tables.map((table) => memberOf(root, table)).flatMap((servers) => (isTable(servers) ? Object.entries(servers) : []));
  return { file, root, tables, names: all.map(([name]) => name.toLowerCase()), mine: all.flatMap(([name, entry]) => {
    const command = startedBy(entry);
    return command[0] === launcher ? [{ name, entry, ...(command.length === 2 && { id: command[1] }) }] : [];
  }) };
}
