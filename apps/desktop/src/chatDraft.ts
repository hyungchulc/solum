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

/** Public drafts keep the legacy raw representation; private drafts atomically carry the privacy bit with the text. */
function saved(workspaceKey:string,storage:DraftStorage|undefined):{text:string;privateDraft:boolean} {
  if(!workspaceKey) return {text:'',privateDraft:false}
  try {
    const raw=storage?.getItem(CHAT_DRAFT_KEY+workspaceKey)??''
    try {
      const value=JSON.parse(raw)
      if(value?.type==='solum-private-draft-v1' && typeof value.text==='string') return {text:value.text,privateDraft:true}
    } catch { /* Prior raw text. */ }
    return {text:raw,privateDraft:false}
  } catch {return {text:'',privateDraft:false}}
}
export function readChatDraft(workspaceKey: string, storage: DraftStorage | undefined = local()): string {
  return saved(workspaceKey,storage).text
}
export function readChatDraftPrivate(workspaceKey:string,storage:DraftStorage|undefined=local()):boolean {
  return saved(workspaceKey,storage).privateDraft
}
export function writeChatDraft(workspaceKey: string, text: string, storage: DraftStorage | undefined = local(), privateDraft=false): void {
  if (!workspaceKey) return
  try {
    if (text) storage?.setItem(CHAT_DRAFT_KEY + workspaceKey, privateDraft?JSON.stringify({type:'solum-private-draft-v1',text}):text)
    else storage?.removeItem(CHAT_DRAFT_KEY + workspaceKey)
  } catch { /* Nothing stays after a stop if the webview refuses the storage. */ }
}
