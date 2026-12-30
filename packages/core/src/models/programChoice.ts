import { basename, isAbsolute } from "node:path";

/** The commands of the AI programs that Solum looks for. */
export const PROGRAM_COMMANDS = ["claude", "codex", "grok", "agy", "cursor-agent", "opencode"] as const;
export type ProgramCommand = (typeof PROGRAM_COMMANDS)[number];
export const isProgramCommand = (command: string): command is ProgramCommand => (PROGRAM_COMMANDS as readonly string[]).includes(command);

/** Where the choices are kept. They hold folders of this computer, so no export and no restore takes them along. */
export const PROGRAMS_KEY = "models.programs";
export type ProgramChoices = Partial<Record<ProgramCommand, string>>;

/** Whether a path is one of a program with this name. Everything else that a stored choice may hold is passed over. */
const isPathOf = (command: string, path: unknown): path is string =>
  typeof path === "string" && isAbsolute(path) && basename(path).replace(/\.(exe|cmd|bat|com)$/i, "") === command;

export function programChoices(stored: unknown): ProgramChoices {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  return Object.fromEntries(Object.entries(stored).filter(([command, path]) => isProgramCommand(command) && isPathOf(command, path)));
}

/** Of the open workspace. Every search for a program goes by it, and most of them know no database. */
let chosen: ProgramChoices = {};
export const usePrograms = (stored: unknown): void => { chosen = programChoices(stored); };
export const chosenProgram = (command: string): string | undefined => isProgramCommand(command) ? chosen[command] : undefined;
