/** Whose program something is. The name of its file does not say it: a `cursor-agent` can be Grok Build. Without any import, because the app has it too. */
export const PROGRAM_NAMES = {
  claude: "Claude Code", codex: "Codex", grok: "Grok CLI", agy: "Antigravity CLI", cursor: "Cursor CLI", opencode: "OpenCode",
} as const;
export type ProgramKind = keyof typeof PROGRAM_NAMES;

/** The one name of a program everywhere. A Grok program that reports 2.x is Grok Build, the successor of Cursor CLI (#941). */
export function programName(kind: ProgramKind, version?: string | null): string {
  if (kind === "grok" && version && Number(/^(\d+)/.exec(version)?.[1]) >= 2) return "Grok Build";
  return PROGRAM_NAMES[kind];
}

/** The programs that Solum can ask, in the order in which they come for somebody who has put none of them first. */
export const PROGRAMS = ["codex", "claude", "agy", "grok", "cursor-agent", "opencode"] as const;

/** The name of what Solum asks by this command. A `cursor-agent` that it can ask is Grok Build. */
export const nameOfProgram = (command: string): string | undefined =>
  command === "cursor-agent" ? programName("grok", "2") : (PROGRAMS as readonly string[]).includes(command) ? PROGRAM_NAMES[command as Exclude<typeof PROGRAMS[number], "cursor-agent">] : undefined;
