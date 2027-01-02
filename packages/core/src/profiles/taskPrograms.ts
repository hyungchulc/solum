/**
 * The programs that can work on a Task. Solum runs each of them without tools, apart from a search of the web where the program has
 * one. "ollama" stands for the models on this computer. Apart from the rest, because the app has it too.
 */
export const TASK_PROGRAMS = ["claude", "codex", "agy", "grok", "cursor-agent", "opencode", "ollama"] as const;
export type TaskProgram = typeof TASK_PROGRAMS[number];
/** Whose model it is: "claude/opus" and "claude@1a2b3c4d" are both of "claude". */
export const taskProgramOf = (model: string): TaskProgram | undefined => TASK_PROGRAMS.find((program) => program === model.split(/[@/]/, 1)[0]);
