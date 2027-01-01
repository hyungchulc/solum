import type { Bootstrap } from './api'
import type { MessageKey, useI18n } from './i18n'

/** The same limit as in solumd. */
export const MAX_RULES_LENGTH = 20_000

/** The commands that Solum can ask. It also lists some that it only recognizes. */
const COMMANDS = ['claude', 'codex', 'grok', 'agy', 'cursor-agent']

/** Kinds of message, as solumd tells them apart. The last one is the user's own choice, not a guess. */
export const RULE_TASKS = [['task:chat','Chat'],['task:quick_lookup','Quick Lookup'],['task:analysis','Analysis'],['task:coding','Coding'],['task:local_private','Only on this computer']] as const satisfies readonly (readonly [string,MessageKey])[]

const taskNames: Record<string, MessageKey | undefined> = Object.fromEntries(RULE_TASKS)
export const scopeName = (scope: string, models: Bootstrap['models'], t: ReturnType<typeof useI18n>['t']) =>
  scope === 'global' ? t('Every model') : scope === 'ollama' ? t('Every Ollama model') : scope === 'opencode' ? t('Every OpenCode model') : taskNames[scope] ? t(taskNames[scope]) : models.find(({ id }) => id === scope)?.name ?? scope

/** Programs with several models. The name of one stands for all of them. */
const GROUPS = ['opencode', 'ollama']

/** What rules can be written for: every model, all models of one program, and each model that takes instructions. `used` has rules already. */
export function ruleScopes(models: Bootstrap['models'], used: string[]): string[] {
  const ids = models.map(({ id }) => id), own = (group: string) => ids.filter(id => id.startsWith(group + '/'))
  const groups = GROUPS.flatMap(group => ids.includes(group) || own(group).length ? [group, ...own(group)] : [])
  return [...new Set(['global', ...ids.filter(id => COMMANDS.includes(id)), ...groups, ...used.filter(scope => !scope.startsWith('task:'))])]
}
