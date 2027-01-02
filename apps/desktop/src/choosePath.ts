import { usesManagedDaemon } from './daemonConnection'

/** Whether the system has a window for this that says where something is. In a browser a page never hears a whole path, and only a Mac has one window for folders and files together. */
export const canChoosePath = (system: string, files = false) => usesManagedDaemon() && (system === 'mac' || system === 'linux' && !files)

/** The whole path of what was picked, or nothing when the window was closed again. It opens at `start` if there is such a folder. */
export const choosePath = async (start: string, files = false) => (await import('@tauri-apps/api/core')).invoke<string | null>('choose_path', { start, files })
