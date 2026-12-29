/**
 * Unsent chat text kept on this computer, one draft for each workspace, so closing the app while typing does not lose it.
 * It is cleared when the message is sent. Attachments are not kept. A webview that refuses local storage keeps the draft
 * in memory only.
 */
export const CHAT_DRAFT_KEY = 'solum.chat-draft.'

export interface DraftStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function local(): DraftStorage | undefined {
  try { return window.localStorage } catch { return undefined }
}

export function readChatDraft(workspaceKey: string, storage: DraftStorage | undefined = local()): string {
  if (!workspaceKey) return ''
  try { return storage?.getItem(CHAT_DRAFT_KEY + workspaceKey) ?? '' } catch { return '' }
}

export function writeChatDraft(workspaceKey: string, text: string, storage: DraftStorage | undefined = local()): void {
  if (!workspaceKey) return
  try {
    if (text) storage?.setItem(CHAT_DRAFT_KEY + workspaceKey, text)
    else storage?.removeItem(CHAT_DRAFT_KEY + workspaceKey)
  } catch { /* Nothing stays after a stop if the webview refuses the storage. */ }
}
