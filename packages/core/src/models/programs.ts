import { homedir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import type { SolumText } from "../texts.js";
import { catalogIdentity, findExecutable, findExecutables, metadataCommand } from "./catalogProcess.js";
import { cleanProbeText } from "./cliCapabilityProbe.js";
import { chosenProgram, isProgramCommand, PROGRAM_COMMANDS, type ProgramCommand } from "./programChoice.js";
import { PROGRAM_NAMES, programName, type ProgramKind } from "./programNames.js";
export { findExecutables };

/** The one that Solum means by a command. */
export const programOf = (command: ProgramCommand): ProgramKind => command === "cursor-agent" ? "cursor" : command;

const NUMBER = String.raw`\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?`;
/** What each says to `--version`. Where the shapes come from, and which are assumed, is in docs/research/cli-programs.md. */
const SAYS: readonly [ProgramKind, RegExp][] = [
  ["claude", new RegExp(String.raw`^(${NUMBER})\s+\(Claude Code\)$`)],
  ["codex", new RegExp(String.raw`^codex-cli\s+(${NUMBER})$`)],
  ["grok", new RegExp(String.raw`^grok(?:\s+build)?\s+v?(${NUMBER})(?:\s+[(\[].*)?$`, "i")],
  ["opencode", new RegExp(String.raw`^opencode\s+v?(${NUMBER})$`)],
  // Its versions are days. No other of these counts like that.
  ["cursor", /^(?:cursor-agent\s+)?(20\d\d\.\d\d\.\d\d(?:-[0-9A-Za-z.-]+)?)$/],
];
/** These say only a number, so with them a bare number is what is expected. From every other command it says nothing about the program. */
const BARE: readonly ProgramCommand[] = ["agy", "opencode"];

export interface ProgramSaid { is: ProgramKind | "unknown"; version: string | null }

/** Reads what a program with this name says of itself. Whatever fits none of them is unknown, and never taken for what its name says. */
export function recognizeProgram(command: ProgramCommand, output: unknown): ProgramSaid {
  const lines = cleanProbeText(output, 4096).split(/\r?\n/).map((line) => line.trim()).filter(Boolean), [line = ""] = lines;
  if (lines.length !== 1) return { is: "unknown", version: null };
  for (const [is, form] of SAYS) { const version = form.exec(line)?.[1]; if (version) return { is, version: version.slice(0, 80) }; }
  const version = new RegExp(`^v?(${NUMBER})$`).exec(line)?.[1]?.slice(0, 80) ?? null;
  return { is: version && BARE.includes(command) ? programOf(command) : "unknown", version };
}

/** What was said last, by the file that said it. An update of the program, or another file under its name, is asked again. */
const seen = new Map<string, { said: ProgramSaid; at: number }>();
/** An answer that says nothing can have been only slow. */
const AGAIN_MS = 5 * 60_000;

/** Asks a program for its version, in the bounds of `metadataCommand`. It gets no message and no question about an account. */
export async function inspectProgram(command: ProgramCommand, path: string): Promise<ProgramSaid> {
  const before = await catalogIdentity(path), output = before && await metadataCommand(path, command === "codex" ? "codex-version" : "version");
  const said = recognizeProgram(command, output?.stdout);
  if (before && (await catalogIdentity(path))?.key === before.key) seen.set(before.key, { said, at: Date.now() });
  return said;
}

/** What is known already. Starts nothing, so it is undefined for a program that was not looked at since solumd started. */
export async function programSaid(path: string): Promise<ProgramSaid | undefined> {
  const identity = await catalogIdentity(path);
  return identity && seen.get(identity.key)?.said;
}
/** The same, with a look when there was none yet. */
export async function askedProgram(command: ProgramCommand, path: string): Promise<ProgramSaid> {
  const identity = await catalogIdentity(path), known = identity && seen.get(identity.key);
  return known && (known.said.is !== "unknown" || Date.now() - known.at < AGAIN_MS) ? known.said : inspectProgram(command, path);
}

/** A Grok program that says 2.x is Grok Build, the successor of Cursor CLI (#941). 1.x is Grok CLI. */
export const grokFlavor = (version: string | null | undefined): "cli" | "build" => Number(/^(\d+)/.exec(version ?? "")?.[1]) >= 2 ? "build" : "cli";

/** Whether a Grok program of this version is Grok Build. */
export const isGrokBuild = (version: string | null | undefined): boolean => grokFlavor(version) === "build";

/**
 * Whether a program has said that it is another one than its name says. An unknown one has not. Grok Build installs itself
 * as cursor-agent, so that name is not a different program when it says that it is Grok 2.x.
 */
export const isOther = (command: string, said: ProgramSaid | undefined): boolean =>
  !!said && said.is !== "unknown" && isProgramCommand(command) && said.is !== programOf(command)
  && !(command === "cursor-agent" && said.is === "grok" && isGrokBuild(said.version));

/** With `~` for the home folder, which has the name of the user. */
export function shownPath(path: string, home = homedir()): string {
  const inside = home ? relative(home, path) : "";
  return inside && inside !== ".." && !/^\.\.[\\/]/.test(inside) && !isAbsolute(inside) ? join("~", inside) : path;
}

/** The path that was chosen for a command, when nothing can be started there any more. */
export async function goneProgram(command: string): Promise<string | undefined> {
  const own = chosenProgram(command);
  return own !== undefined && !(await findExecutable(command)) ? own : undefined;
}

/**
 * Why nothing may go to the program of this command: the chosen one is gone, or it is somebody else's. A chosen one is asked for its
 * version when that is not known yet. For the first one on the PATH only what is known already counts, so that no message waits for it.
 */
export async function programProblem(command: string): Promise<SolumText | undefined> {
  if (!isProgramCommand(command)) return undefined;
  const name = programName(programOf(command)), gone = await goneProgram(command);
  if (gone) return { key: "The program that you chose for {name} is not there any more: {path}. Solum takes no other one by itself. Choose one in Settings → Models.", params: { name, path: shownPath(gone) } };
  const path = await findExecutable(command);
  if (!path) return undefined;
  const said = await (chosenProgram(command) ? askedProgram(command, path) : programSaid(path));
  return isOther(command, said) ? { key: "The program at {path} is {other}, and not {name}. Solum sends it nothing that is meant for {name}.", params: { name, path: shownPath(path), other: programName(said!.is as ProgramKind, said!.version) } } : undefined;
}

export interface FoundProgram {
  path: string;
  /** The same, as it is shown. */
  shown: string;
  version: string | null;
  is: ProgramKind | "unknown";
  /** The one that Solum uses. */
  used: boolean;
}
export interface ProgramView {
  command: ProgramCommand;
  /** What the command stands for in Solum. */
  meant: ProgramKind;
  found: FoundProgram[];
  /** Whether the user can choose one. Not where Solum asks the program nothing. */
  choice: boolean;
  /** The path that the user has chosen. Missing for the first one that is found. */
  chosen?: string;
  /** That path as it is shown, when nothing is there any more. Then none is used. */
  gone?: string;
}

/** All AI programs on this computer: where each one is and what it says that it is. It starts every one of them for its version, and nothing else. */
export async function lookAtPrograms(commands: readonly ProgramCommand[] = PROGRAM_COMMANDS): Promise<ProgramView[]> {
  return Promise.all(commands.map(async (command): Promise<ProgramView> => {
    const [paths, used, gone] = await Promise.all([findExecutables(command), findExecutable(command), goneProgram(command)]), chosen = chosenProgram(command);
    // A chosen one can be out of the PATH of this process, or a second name of a file that is in the list already.
    if (used && !paths.includes(used)) {
      const real = (await catalogIdentity(used))?.executable, same = (await Promise.all(paths.map((path) => catalogIdentity(path)))).findIndex((one) => one !== undefined && one.executable === real);
      paths.splice(same < 0 ? 0 : same, same < 0 ? 0 : 1, used);
    }
    const found = await Promise.all(paths.map(async (path) => ({ path, shown: shownPath(path), ...await inspectProgram(command, path), used: path === used })));
    return { command, meant: programOf(command), found, choice: command !== "cursor-agent", ...(chosen !== undefined && { chosen }), ...(gone && { gone: shownPath(gone) }) };
  }));
}

const cursorAgents = async (env: NodeJS.ProcessEnv) => Promise.all((await findExecutables("cursor-agent", env)).map((path) => askedProgram("cursor-agent", path)));
/** Whether Cursor's own command is here. Another program under its name does not count, and neither does one that does not say whose it is. */
export const hasCursorCli = async (env: NodeJS.ProcessEnv): Promise<boolean> => (await cursorAgents(env)).some(({ is }) => is === "cursor");
/** Grok Build 2.x installs itself under the name cursor-agent too. Its version line says grok 2.x. */
export const hasGrokBuildCli = async (env: NodeJS.ProcessEnv): Promise<boolean> => (await cursorAgents(env)).some(({ is, version }) => is === "grok" && isGrokBuild(version));
/** The other program that has its command instead. */
export async function insteadOfCursor(env: NodeJS.ProcessEnv): Promise<string | undefined> {
  const said = await cursorAgents(env), other = said.find((one) => isOther("cursor-agent", one) || one.is === "grok" && isGrokBuild(one.version));
  return other && !said.some(({ is }) => is === "cursor") ? programName(other.is as ProgramKind, other.version) : undefined;
}
