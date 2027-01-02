import type { TaskProgram } from '../../../packages/core/src/profiles/taskPrograms'

/** The short name of each program that can work on a Task. Product names are not translated. */
export const TASK_PROGRAM_NAMES: Readonly<Record<TaskProgram, string>> = {
  claude: 'Claude', codex: 'Codex', agy: 'Antigravity CLI', grok: 'Grok CLI', 'cursor-agent': 'Grok Build', opencode: 'OpenCode', ollama: 'Ollama',
}
export const taskProgramName = (id: string): string => Object.hasOwn(TASK_PROGRAM_NAMES, id) ? TASK_PROGRAM_NAMES[id as TaskProgram] : id
