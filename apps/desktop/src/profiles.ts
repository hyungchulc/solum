import type { Bootstrap, ProfileShort } from './api'
import type { useI18n } from './i18n'
import { memoryNames } from './components/ui'

export const DEFAULT_PROFILE = 'default'
const KEY = 'solum.profile.'

/** The profile that was chosen last in each workspace, on this computer. Without storage, every start begins with the default one. */
export const lastProfile = {
  get(workspace: string) { try { return window.localStorage.getItem(KEY + workspace) ?? DEFAULT_PROFILE } catch { return DEFAULT_PROFILE } },
  set(workspace: string, id: string) {
    try { if (id === DEFAULT_PROFILE) window.localStorage.removeItem(KEY + workspace); else window.localStorage.setItem(KEY + workspace, id) } catch { /* It holds until Solum is closed. */ }
  },
}

type T = ReturnType<typeof useI18n>['t']
export const profileName = ({ id, name }: { id: string; name: string }, t: T) => id === DEFAULT_PROFILE ? t('Default profile') : name

/** What is different in a chat with it, in short. What a model or a tool may do is told where it is chosen. */
export function profileEffects({ models, onDeviceOnly, webSearch, memory, hasRules }: ProfileShort, all: Bootstrap['models'], t: T): string[] {
  const names = models?.map(id => all.find(model => model.id === id)?.name ?? id)
  return [
    ...(names ? [names.length ? t('Only these models: {models}.', { models: names.join(', ') }) : t('Only Solum Local.')] : []),
    ...(onDeviceOnly ? [t('Only models on this computer.')] : []), ...(webSearch ? [] : [t('No search of the web.')]),
    ...(!memory ? [t('Reads no memory.')] : memory.folder ? [t('Reads only this folder of the memory: {folder}.', { folder: memory.folder })] : memory.kind ? [t('Reads the memory {memory}.', { memory: memoryNames[memory.kind] })] : []),
    ...(hasRules ? [t('Adds rules of its own.')] : []),
  ]
}
