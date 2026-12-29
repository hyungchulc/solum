import type { Bootstrap } from './api'

type ModelList = Bootstrap['models']

/** Models that run on this computer: Solum Local (builtin) and Ollama models that are not on a remote host. */
const runsHere = (kind: ModelList[number]['kind'] | undefined) => kind === 'local' || kind === 'builtin'

/**
 * Whether a chat message with this model and switch can only be answered with a connection.
 * Auto follows the models of the user's list, so it counts as local only when every model in it runs on this computer.
 */
export function chatNeedsConnection(models: ModelList, { model, onDevice, priority }: { model: string; onDevice: boolean; priority: readonly string[] }): boolean {
  if (onDevice) return false
  if (model === 'auto') {
    const listed = priority.length ? priority : models.map(item => item.id)
    return listed.some(id => { const found = models.find(item => item.id === id); return !!found?.available && !runsHere(found.kind) })
  }
  const found = models.find(item => item.id === model)
  // A model that this workspace does not list cannot be shown to run here.
  return !found || !runsHere(found.kind)
}

/** The on-device model that answers in place of one that needs a connection. Solum Local when it is listed, otherwise the first one. */
export function localModelFor(models: ModelList): string | undefined {
  const here = models.filter(item => item.available && runsHere(item.kind) && item.id !== 'auto')
  return here.find(item => item.id === 'solum-local')?.id ?? here[0]?.id
}

/** An error of a model or of solumd that reads like the network was the reason. */
export const connectionFailure = /fetch failed|failed to fetch|network|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|getaddrinfo|could not resolve|internet connection/i
