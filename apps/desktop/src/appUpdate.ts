import type { InstallBlocker } from '../../../packages/core/src/updates/updateCheck'
import type { ReadyUpdate, UpdateView } from '../../../packages/core/src/updates/updateView'
import type { Api } from './api'
import type { MessageKey } from './i18n'
import { usesManagedDaemon } from './daemonConnection'
import { microphone } from './microphone'

/**
 * Updates of the app (#134), as the window sees them. solumd looks for a version, gets it and checks it. The app puts it in place
 * (`app_update.rs`), and only on a Mac. This is the order between the two, in one place for the settings and for the notice above the page.
 */
export type PlaceReason = 'system' | 'not-packaged' | 'read-only' | 'no-rights' | 'unsigned'
export interface AppPlace {
  /** Why no update can be put in place here. Missing when one can. */
  reason?: PlaceReason
  /** The version from before the last update. `tooOld` when it cannot read the workspace any more. */
  before?: { version: string; backup?: string; tooOld: boolean }
  /** How far the last update came, and to which version. */
  step?: 'installing' | 'trying' | 'healthy' | 'failed' | 'going-back' | 'went-back'
  to?: string
}
const REASONS: readonly PlaceReason[] = ['system', 'not-packaged', 'read-only', 'no-rights', 'unsigned']
const STEPS = ['installing', 'trying', 'healthy', 'failed', 'going-back', 'went-back'] as const
const isMac = () => /Mac/.test(navigator.platform)
const invoke = async (command: string, args?: Record<string, unknown>) => (await import('@tauri-apps/api/core')).invoke<unknown>(command, args)

/** Only a Mac has the commands for it. A browser, and a build that is not installed, can look for a version all the same. */
export async function appPlace(): Promise<AppPlace> {
  const none: AppPlace = { reason: isMac() ? 'not-packaged' : 'system' }
  if (!usesManagedDaemon() || !isMac()) return none
  try {
    const { reason, before, step, to } = await invoke('update_place') as Partial<Record<keyof AppPlace, unknown>>, old = before as AppPlace['before'] | undefined
    return {
      ...(reason !== undefined && { reason: REASONS.find(each => each === reason) ?? 'not-packaged' }),
      ...(old && typeof old.version === 'string' && { before: { version: old.version, ...(typeof old.backup === 'string' && { backup: old.backup }), tooOld: old.tooOld !== false } }),
      ...(STEPS.some(each => each === step) && { step: step as AppPlace['step'] }), ...(typeof to === 'string' && { to }),
    }
  } catch { return none }
}

/** What the app said when it did not go on. */
const REFUSED: Record<string, MessageKey> = {
  'not-the-file': 'The new version could not be checked, so nothing was installed.',
  'not-unpacked': 'The new version could not be unpacked. Check the free space, then try again.',
  'not-the-app': 'The new version is not signed like this one, so Solum did not install it.',
  signature: 'The new version is not signed like this one, so Solum did not install it.',
  'newer-system': 'The new version needs a newer macOS.',
}
export const PLACES: Record<PlaceReason, MessageKey> = {
  system: 'On this system Solum gets a new version the way you installed it, not from here.',
  'not-packaged': 'Only the installed app can put a new version in place. Here you can see whether there is one.',
  'read-only': 'Solum runs from a disk image or another place that cannot be changed. Move it to the Applications folder and open it there to install updates.',
  'no-rights': 'This account may not change the app where it is. Ask whoever installed it, or move it to a folder of your own.',
  unsigned: 'This copy of Solum was not signed by its maker, so it has nothing to check a new version against and installs none.',
}
export const refusal = (error: unknown): MessageKey | undefined => {
  const code = typeof error === 'string' ? error : undefined
  return code === undefined ? undefined : REFUSED[code] ?? PLACES[code as PlaceReason] ?? 'The new version could not be put in place. Solum is as it was.'
}

export type InstallStep = 'checking' | 'unpacking' | 'closing'
export interface UpdateState {
  view?: UpdateView
  place?: AppPlace
  /** What it is at, or what it waits for before it goes on by itself. */
  at?: InstallStep | { waits: InstallBlocker[] }
  needsBackupFolder?: true
  /** A text of the app, or an error of solumd that comes with its own. */
  problem?: MessageKey | Error
}
const WAIT_MS = 3000
/** Solum is long closed by then. If it is not, nothing here may look as if it still would. */
const CLOSING_MS = 120_000

/** One for the whole window, so that the settings and the notice show the same, and no second install begins beside the first. */
export function createAppUpdate(native = { place: appPlace, invoke }, waitMs = WAIT_MS) {
  let state: UpdateState = {}, asked = 0, stop: (() => void) | undefined
  const listeners = new Set<() => void>()
  const put = (change: Partial<UpdateState>) => { state = { ...state, ...change }; for (const listener of [...listeners]) listener() }
  const closing = () => { put({ at: 'closing' }); setTimeout(() => put({ at: undefined }), CLOSING_MS) }
  const failed = (error: unknown) => put({ at: undefined, problem: refusal(error) ?? (error instanceof Error ? error : new Error(String(error))) })
  /** Only the newest answer counts, so that a slow one from before does not bring back what is over. */
  const show = async (ask: Promise<UpdateView>) => { const mine = ++asked, view = await ask; if (mine === asked) put({ view }); return view }

  async function install(api: Api, { version, withoutBackup = false, quiet = false }: { version: string; withoutBackup?: boolean; /** By itself, so it asks nothing, and opens behind the other windows. */ quiet?: boolean }) {
    if (state.at) return
    let on = true, wake = () => {}
    stop = () => { on = false; wake() }
    /** False when it does not go on. */
    const wait = async (waits: InstallBlocker[]) => {
      if (quiet) return false
      put({ at: { waits } })
      await new Promise<void>(done => { wake = done; setTimeout(done, waitMs) })
      return on
    }
    put({ at: 'checking', problem: undefined, needsBackupFolder: undefined })
    try {
      let ready: ReadyUpdate | undefined
      while (!ready) {
        const answer = await api.prepareUpdate(version, microphone.used(), withoutBackup)
        if ('ready' in answer) ready = answer.ready
        else if ('needsBackupFolder' in answer) return put({ at: undefined, needsBackupFolder: true })
        else if (!await wait(answer.waits)) return put({ at: undefined })
        else put({ at: 'checking' })
      }
      if (!on) return put({ at: undefined })
      put({ at: 'unpacking' })
      await native.invoke('update_stage', { version, sha256: ready.sha256, size: ready.size })
      for (let waits; (waits = on ? await api.goUpdate(version, microphone.used()) : []).length;) if (!await wait(waits)) return put({ at: undefined })
      if (!on) return put({ at: undefined })
      closing()
      await native.invoke('update_install', { version, dataFormat: ready.dataFormat, backup: ready.backup ?? null, quiet })
    } catch (error) { failed(error) } finally { stop = undefined }
  }

  return {
    watch: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    get: () => state,
    look: (api: Api) => show(api.updates()),
    lookAtPlace: async () => { const place = await native.place(); put({ place }); return place },
    check: async (api: Api) => { put({ problem: undefined, needsBackupFolder: undefined }); await show(api.checkUpdates()).catch(failed) },
    download: async (api: Api, version: string) => { put({ problem: undefined }); await show(api.getUpdate(version)).catch(failed) },
    stopDownload: async (api: Api) => { await show(api.stopUpdate()).catch(failed) },
    install,
    /** Only before Solum closes. */
    cancel: () => stop?.(),
    seen: async (api: Api) => { await show(api.seenUpdate()).catch(failed) },
    goBack: async (api?: Api) => {
      if (state.at) return
      put({ at: 'checking', problem: undefined })
      try {
        const waits = await api?.updateWaits(microphone.used()) ?? []
        // Nobody wants to be taken back an hour later, so this one does not wait.
        if (waits.length) return put({ at: undefined, problem: 'Something is still running, so Solum did not go back. Try again when it is done.' })
        closing()
        await native.invoke('update_go_back')
      } catch (error) { failed(error) }
    },
  }
}
export const appUpdate = createAppUpdate()

export const newsIn = ({ notes, notesIn }: { notes: string; notesIn?: Partial<Record<string, string>> }, locale: string) => notesIn?.[locale] ?? notes

const IDLE_MS = 10 * 60_000
/** Whether nobody would notice that Solum closes and opens: nobody has used the window for a while, and nothing is written or open in it. */
export function nobodyHere(lastUsed: number, now = Date.now()): boolean {
  if (document.hasFocus() || now - lastUsed < IDLE_MS || document.querySelector('dialog[open]')) return false
  return ![...document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('textarea,input:not([type=checkbox]):not([type=radio])')].some(field => field.value !== field.defaultValue && field.value.trim() !== '')
}
