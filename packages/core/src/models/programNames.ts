/** Whose program something is. The name of its file does not say it: a `cursor-agent` can be Grok Build. Without any import, because the app has it too. */
export const PROGRAM_NAMES = {
  claude: "Claude Code", codex: "Codex", grok: "Grok Build", agy: "Antigravity CLI", cursor: "Cursor CLI", opencode: "OpenCode",
} as const;
export type ProgramKind = keyof typeof PROGRAM_NAMES;
