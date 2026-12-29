import type { Bootstrap } from './api'
import type { MessageKey, useI18n } from './i18n'

/** The same limit as in solumd. */
export const MAX_RULES_LENGTH = 20_000

/** The commands that Solum can ask. It also lists some that it only recognizes. */
const COMMANDS = ['claude', 'codex', 'grok', 'agy']

/** Kinds of message, as solumd tells them apart. The last one is the user's own choice, not a guess. */
export const RULE_TASKS = [['task:chat','Chat'],['task:quick_lookup','Quick Lookup'],['task:analysis','Analysis'],['task:coding','Coding'],['task:local_private','Only on this computer']] as const satisfies readonly (readonly [string,MessageKey])[]

const taskNames: Record<string, MessageKey | undefined> = Object.fromEntries(RULE_TASKS)
export const scopeName = (scope: string, models: Bootstrap['models'], t: ReturnType<typeof useI18n>['t']) =>
  scope === 'global' ? t('Every model') : scope === 'ollama' ? t('Every Ollama model') : taskNames[scope] ? t(taskNames[scope]) : models.find(({ id }) => id === scope)?.name ?? scope

/** What rules can be written for: every model, all Ollama models, and each model that takes instructions. `used` has rules already. */
export function ruleScopes(models: Bootstrap['models'], used: string[]): string[] {
  const ids = models.filter(({ id }) => COMMANDS.includes(id) || id.startsWith('ollama/')).map(({ id }) => id)
  const ollama = models.some(({ id }) => id === 'ollama' || id.startsWith('ollama/')) ? ['ollama'] : []
  return [...new Set(['global', ...ids.filter(id => !id.startsWith('ollama/')), ...ollama, ...ids, ...used.filter(scope => !scope.startsWith('task:'))])]
}
