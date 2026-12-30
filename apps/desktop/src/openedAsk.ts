/** The agent whose ask for the memory the user has opened from its notice, until the card in Security has led there. */
let agentId: string | undefined
const listeners = new Set<() => void>()

export const openedAsk = {
  get: () => agentId,
  set(next: string | undefined) { agentId = next; for (const listener of listeners) listener() },
  watch(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
}
