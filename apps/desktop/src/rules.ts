import type { Bootstrap } from './api'

/** The same limit as in solumd. */
export const MAX_RULES_LENGTH = 20_000

/** The commands that Solum can ask. It also lists some that it only recognizes. */
const COMMANDS = ['claude', 'codex']

/** What rules can be written for: every model, all Ollama models, and each model that takes instructions. `used` has rules already. */
export function ruleScopes(models: Bootstrap['models'], used: string[]): string[] {
  const ids = models.filter(({ id }) => COMMANDS.includes(id) || id.startsWith('ollama/')).map(({ id }) => id)
  const ollama = models.some(({ id }) => id === 'ollama' || id.startsWith('ollama/')) ? ['ollama'] : []
  return [...new Set(['global', ...ids.filter(id => !id.startsWith('ollama/')), ...ollama, ...ids, ...used])]
}
