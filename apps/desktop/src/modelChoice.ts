import { EFFORTS, isChoosing } from '../../../packages/core/src/settings/settings'
import type { Bootstrap, Effort, ModelRole, ModelRoutingMode, Tier } from './api'
import type { MessageKey } from './i18n'
import { accountIn, OWN_LOGIN, withoutAccount } from '../../../packages/core/src/models/accountIds'
import { brandNameOf, brandOfModel } from './components/ProgramBrand'

/** How the model of a request was chosen. In the chat that is the person or Quota, and for workers and jobs it is Solum. */
export const MODE_NAMES: Record<ModelRoutingMode, MessageKey> = { manual: 'Your choice', quota: 'Quota', auto: 'Solum chooses', auto_quota: 'Solum chooses' }
export const EFFORT_NAMES: Record<Effort, MessageKey> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Very high', max: 'Maximum' }
export const TIER_NAMES: Record<Tier, MessageKey> = { light: 'Light model', standard: 'Standard model', top: 'Top model' }
/** What workers and jobs do. A job whose kind is "chat" is one without a kind of its own; for a message, the person chooses. */
export const ROLES: readonly (readonly [ModelRole, MessageKey])[] = [
  ['coding', 'Coding'], ['analysis', 'Analysis'], ['quick_lookup', 'Quick Lookup'], ['summary', 'Summarizing'], ['writing', 'Writing'], ['chat', 'Other work'], ['local_private', 'Local & Private'],
]

/** The levels that can be chosen for a model. Those of a program that is not known now are all of them, because the nearest one is used. */
export function effortsFor(models: Bootstrap['models'], id: string): readonly Effort[] {
  if (!isChoosing(id)) return models.find(model => model.id === id)?.efforts ?? []
  const has = new Set(models.filter(({ available }) => available).flatMap(({ efforts }) => efforts ?? []))
  return EFFORTS.filter(level => has.has(level))
}

/** For a setting that holds for several models: every level that one of them has, and the one that is set. All of them while no program is installed. */
export function effortsToSet(models: Bootstrap['models'], picked: string, set: string): readonly Effort[] {
  const own = effortsFor(models, picked || 'quota'), has = own.length ? own : EFFORTS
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
/** For a model that is in no list now, such as an older one: "Codex · gpt-5", "qwen3 (Ollama)". As `modelLabel` in core says it. */
const plainName = (id: string): string => {
  const at = id.indexOf('/'), model = id.slice(at + 1)
  return at < 0 ? brandNameOf(id) : isOllama(id) ? `${model} (Ollama)` : brandOfModel(id) ? `${brandNameOf(id.slice(0, at))} · ${model}` : id
}
/** With the account behind it, where the id names one: "Claude Code (Work)". What an account was called is known only as long as it is there. */
export function modelName(models: Named, id: string, t: T): string {
  if (isChoosing(id)) return t(MODE_NAMES[id])
  const at = accountIn(id), named = (of: string) => models.find(model => model.id === of)?.name ?? plainName(of)
  if (!at) return named(id)
  const name = at.account === OWN_LOGIN ? t('login of this computer') : models.find(({ account }) => account?.program === at.program && account.account === at.account)?.account?.name ?? t('removed account')
  return `${named(withoutAccount(id))} (${name})`
}
const hasAccounts = (models: Named, id: string) => models.some(({ account }) => account?.program === id)
/** For what is counted by account. There, the plain name of a program is the login of this computer, whoever answers now. */
export const countedName = (models: Named, id: string, t: T): string => modelName(models, hasAccounts(models, id) ? `${id}@${OWN_LOGIN}` : id, t)
/** For the order of the programs. There, the plain name is the account that is chosen for the program. */
export const orderedName = (models: Named, id: string, t: T): string => hasAccounts(models, id) ? t('{name} (chosen account)', { name: modelName(models, id, t) }) : modelName(models, id, t)
/** One account of a program is no model that can be picked: which one answers is chosen once, beside the program. */
export const pickable = (models: Bootstrap['models']) => models.filter(({ account }) => !account)
/** The programs and their added accounts, each of which has limits of its own. */
export const counted = (models: Bootstrap['models']) => models.filter(({ account }) => account?.account !== OWN_LOGIN)
