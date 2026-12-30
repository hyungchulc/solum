import { WEB_MODELS } from '../../../packages/core/src/captions/captions'
import { isChoosing } from '../../../packages/core/src/settings/settings'
import type { useMyTools } from './components/ChatTools'
import { providerOfChoice } from './components/HomeModelControls'

/** What may help an answer, the same from every window that has the one conversation. */
export const searchesWeb = (models: Parameters<typeof providerOfChoice>[0], model: string) => WEB_MODELS.includes(providerOfChoice(models, model))
/** Only tools that are on, with exactly the permission that is there. Auto gets none, because it may send elsewhere. */
export const offersTools = (model: string, { names, grant }: Pick<ReturnType<typeof useMyTools>, 'names' | 'grant'>) => model !== 'solum-local' && !isChoosing(model) && !!names.length && !!grant
export const helpOf = (onDevice: boolean | undefined, model: string, web: boolean, toolsGrant: string | undefined) => onDevice ? {} : { ...(web && { web: model }), ...(toolsGrant && { tools: model, toolsGrant }) }
