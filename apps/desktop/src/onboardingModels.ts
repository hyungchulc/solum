import { APPLE_MODEL } from '../../../packages/core/src/models/modelsHere'
import { hasLearnConsent } from '../../../packages/core/src/models/openCodeTerms'
import type { Bootstrap, OnboardingConnections, SolumSettings } from './api'
import { isLanguageModel } from './modelChoice'

type Model = Bootstrap['models'][number]

/** Apple's model is on-device. Ollama reports a server or cloud model as API, even if its CLI is installed here. */
export function onDeviceDefault(models: Model[], embeddingModel?: string): string | undefined {
  const local = models.filter(model => model.kind === 'local' && model.available && isLanguageModel(model, embeddingModel))
  return (local.find(model => model.id === APPLE_MODEL) ?? local[0])?.id
}

export function setupModelAvailable(model: Model, found?: OnboardingConnections) {
  const program = found?.clis.find(cli => cli.id === model.id || cli.id === model.provider)
  return model.available && (!program || (program.runnable && program.signedIn !== false))
}

/**
 * Route choices advertise only known usable models. The installed free OpenCode models do not need a login.
 * A new route must not include an API or Ollama server model from passive inventory.
 */
export function setupRouteModels(
  models: Model[], settings: SolumSettings, found: OnboardingConnections | undefined, firstChoice: boolean,
) {
  const { providerPriority = [], taskOverrides = {}, roles, learnsConsent } = settings.models
  const configured = new Set([...providerPriority, ...Object.values(taskOverrides), ...Object.values(roles ?? {}).flatMap(({ order }) => order)])
  return models.filter(model => {
    if (model.account || !isLanguageModel(model, settings.memory?.embeddingModel) || !setupModelAvailable(model, found)) return false
    if ((firstChoice && model.kind === 'api') || (model.learns && !hasLearnConsent(learnsConsent, model.id))) return false
    if (!firstChoice && !configured.has(model.id) && !(model.kind === 'local' && configured.has(model.command ?? ''))) return false
    if (model.kind !== 'cli' || model.id.startsWith('opencode/')) return true
    return found?.clis.some(cli => cli.id === (model.provider ?? model.id) && cli.signedIn === true) === true
  })
}
