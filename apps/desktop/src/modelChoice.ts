import { EFFORTS, isChoosing } from '../../../packages/core/src/settings/settings'
import type { Bootstrap, Effort, ModelRole, ModelRoutingMode, SolumSettings, Tier } from './api'
import type { MessageKey } from './i18n'
import { accountIn, OWN_LOGIN, withoutAccount } from '../../../packages/core/src/models/accountIds'
import type { Preset } from '../../../packages/core/src/settings/presets'

export const MODE_NAMES: Record<ModelRoutingMode, MessageKey> = { manual: 'Manual', auto: 'Auto', quota: 'Quota', auto_quota: 'Auto + Quota' }
export const EFFORT_NAMES: Record<Effort, MessageKey> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Very high', max: 'Maximum' }
export const TIER_NAMES: Record<Tier, MessageKey> = { light: 'Light model', standard: 'Standard model', top: 'Top model' }
export const PRESET_NAMES: Record<Preset, MessageKey> = { best: 'Best quality', balanced: 'Balanced', more: 'More usage', all: 'Use it all', here: 'Only on this computer' }
export const PRESET_HINTS: Record<Preset, MessageKey> = {
  best: 'The strongest models first, and more thinking.',
  balanced: 'Auto: a light model for easy messages, a strong one for hard ones.',
  more: 'No model that is named as a top model, and your subscriptions take turns.',
  all: 'Quota: what would expire first is used first.',
  here: 'Auto asks only models that run on this computer: those in Ollama, and Apple Intelligence if it is in your order. A model that you pick yourself is still asked.',
}
/** The main role first. */
export const ROLES: readonly (readonly [ModelRole, MessageKey])[] = [
  ['chat', 'Chat'], ['coding', 'Coding'], ['analysis', 'Analysis'], ['quick_lookup', 'Quick Lookup'], ['summary', 'Summarizing'], ['writing', 'Writing'], ['local_private', 'Local & Private'],
]

/** The levels that can be chosen for a model. Those of a program that is not known now are all of them, because the nearest one is used. */
export function effortsFor(models: Bootstrap['models'], id: string): readonly Effort[] {
  if (!isChoosing(id)) return models.find(model => model.id === id)?.efforts ?? []
  const has = new Set(models.filter(({ available }) => available).flatMap(({ efforts }) => efforts ?? []))
  return EFFORTS.filter(level => has.has(level))
}

/** For a setting that holds for several models: every level that one of them has, and the one that is set. All of them while no program is installed. */
export function effortsToSet(models: Bootstrap['models'], picked: string, set: string): readonly Effort[] {
  const own = effortsFor(models, picked || 'auto'), has = own.length ? own : EFFORTS
  return EFFORTS.filter(level => has.includes(level) || level === set)
}

/** With the exact versions and Fast, which only Home, Timeline and the default in Settings can choose. A default can be one of them everywhere. */
export const everyModel = (data: Pick<Bootstrap, 'models' | 'homeModels'>) => data.homeModels ?? data.models

/** Whether it is one of Ollama, or Ollama as such. */
export const isOllama = (id: string) => id === 'ollama' || id.startsWith('ollama/')

export { isLanguageModel } from '../../../packages/core/src/models/modelsHere'

/** The value of a saved setting can name a model that is absent on this computer. */
export const hasModelSelection = (id: string) => !!id && id !== 'solum-local'

type T = (key: MessageKey, params?: Record<string, string | number>) => string
type Named = readonly Pick<Bootstrap['models'][number], 'id' | 'name' | 'account'>[]
/** With the account behind it, where the id names one: "Claude (Work)". What an account was called is known only as long as it is there. */
export function modelName(models: Named, id: string, t: T): string {
  const at = accountIn(id), named = (of: string) => models.find(model => model.id === of)?.name ?? of
  if (!at) return named(id)
  const name = at.account === OWN_LOGIN ? t('login of this computer') : models.find(({ account }) => account?.program === at.program && account.account === at.account)?.account?.name ?? t('removed account')
  return `${named(withoutAccount(id))} (${name})`
}
const hasAccounts = (models: Named, id: string) => models.some(({ account }) => account?.program === id)
/** For what is counted by account. There, the plain name of a program is the login of this computer, whoever answers now. */
export const countedName = (models: Named, id: string, t: T): string => modelName(models, hasAccounts(models, id) ? `${id}@${OWN_LOGIN}` : id, t)
/** For the order of Auto. There, the plain name is the account that is chosen for the program. */
export const orderedName = (models: Named, id: string, t: T): string => hasAccounts(models, id) ? t('{name} (chosen account)', { name: modelName(models, id, t) }) : modelName(models, id, t)
/** One account of a program is no model that can be picked: which one answers is chosen once, beside the program. */
export const pickable = (models: Bootstrap['models']) => models.filter(({ account }) => !account)
/** The programs and their added accounts, each of which has limits of its own. */
export const counted = (models: Bootstrap['models']) => models.filter(({ account }) => account?.account !== OWN_LOGIN)

/** One line for each setting that a preset changes: its name, how it is and how it will be. Undefined for one that needs no line of its own. */
export function changeText(t: T, models: Bootstrap['models'], key: keyof SolumSettings['models'], value: unknown): { name: string; value: string } {
  const name = (id: string) => orderedName(models, id, t), list = (parts: string[]) => parts.join(', ') || t('None')
  switch (key) {
    case 'routingMode': return { name: t('Routing mode'), value: t(MODE_NAMES[value as ModelRoutingMode]) }
    case 'reasoningEffort': return { name: t('Reasoning effort'), value: value === 'auto' ? t('Automatic') : t(EFFORT_NAMES[value as Effort]) }
    case 'autoDifficulty': return { name: t('Go by how hard a message is'), value: t(value ? 'On' : 'Off') }
    case 'quotaTurns': return { name: t('Take turns'), value: t(value ? 'On' : 'Off') }
    case 'providerPriority': return { name: t('Provider priority'), value: list((value as string[]).map(name)) }
    case 'tierModels': return { name: t('Models of each program'), value: list(Object.entries(value as SolumSettings['models']['tierModels']).flatMap(([id, names]) =>
      Object.entries(names).map(([tier, model]) => `${name(id)}, ${t(TIER_NAMES[tier as Tier])}: ${model}`))) }
    case 'taskOverrides': return { name: t('Models for a role'), value: list(ROLES.flatMap(([role, label]) => { const id = (value as SolumSettings['models']['taskOverrides'])[role]; return id ? [`${t(label)}: ${name(id)}`] : [] })) }
    case 'roles': return { name: t('Strength and order for each role'), value: ROLES.map(([role, label]) => {
      const { min, max, order } = (value as SolumSettings['models']['roles'])[role]
      return `${t(label)}: ${min === max ? t(TIER_NAMES[min]) : t('{from} to {to}', { from: t(TIER_NAMES[min]), to: t(TIER_NAMES[max]) })}${order.length ? ` (${order.map(name).join(', ')})` : ''}`
    }).join(' · ') }
    default: return { name: key, value: String(value) }
  }
}
