import { APPLE_MODEL } from '../../../packages/core/src/models/modelsHere'
import type { Bootstrap, OnboardingConnections } from './api'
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
