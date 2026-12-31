/** The new model that the user wants to try, until Home has picked it for what is written there next. */
let modelId: string | undefined
const listeners = new Set<() => void>()

export const triedModel = {
  get: () => modelId,
  set(next: string | undefined) { modelId = next; for (const listener of listeners) listener() },
  watch(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
}
