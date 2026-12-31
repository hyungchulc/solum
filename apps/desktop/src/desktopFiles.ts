import { apiOf, currentDesktopWorkspace, type Api, type HeldFile } from './api'
import { encode } from './components/uploads'
import { usesManagedDaemon } from './daemonConnection'
import { initializeI18n, translate } from './i18n'

const t=(key:Parameters<typeof translate>[1])=>translate(initializeI18n().getSnapshot().locale,key)
/** What the packaged app can save at once (MAX_BYTES in desktop_actions.rs). */
export const MAX_BYTES=16*1024*1024
/** What solumd keeps for it at most (MAX_DOWNLOAD_BYTES in heldDownload.ts). */
export const MAX_HELD_BYTES=200*1024*1024
/** This is invoked from an explicit Save click, never from export generation
 * itself or when a workspace view opens. Native consent independently proves
 * intent; the captured trusted-event flag is an additional renderer gate.
 * What can be large stays with solumd and comes here as its id: as text of this
 * page it could be no larger than MAX_BYTES. */
export async function saveFile(api:Pick<Api,'saveDesktopFile'|'saveHeldFile'>,name:string,content:Blob|HeldFile,trusted:boolean):Promise<string|undefined>{
  if(usesManagedDaemon()){
    if(!trusted)return undefined
    if(!(content instanceof Blob))return await api.saveHeldFile(name,content.id,initializeI18n().getSnapshot().locale)??undefined
    if(content.size>MAX_BYTES)throw new Error(t('This download is too large. Use the export folder or copy the text instead.'))
    const result=await api.saveDesktopFile(name,()=>encode(content),initializeI18n().getSnapshot().locale)
    return result??undefined
  }
  if(!(content instanceof Blob))throw new Error(t('Packaged workspace connection unavailable'))
  const url=URL.createObjectURL(content)
  Object.assign(document.createElement('a'),{href:url,download:name}).click()
  setTimeout(()=>URL.revokeObjectURL(url),60_000)
  return name
}
/** The packaged shell cannot open a new browser window. Only a trusted
 * primary link click in main reaches native review. Synthetic events never
 * navigate or request OS actions; untrusted direct IPC still faces review. */
export function linkIntent(event:Pick<MouseEvent,'isTrusted'|'button'|'altKey'|'ctrlKey'|'metaKey'|'shiftKey'>):boolean{
  return event.isTrusted&&event.button===0&&!event.altKey&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey
}
const PANES={Privacy_ScreenCapture:'screen',Privacy_Microphone:'microphone',Privacy_SpeechRecognition:'speech',Privacy_Accessibility:'accessibility'} as const
/** The page of System Settings that an "Open System Settings" leads to. A web view follows no such address, so the app has to open it. */
export function settingsPane(address:string|null|undefined) {
  const name=/^x-apple\.systempreferences:com\.apple\.preference\.security\?(\w+)$/.exec(address??'')?.[1]
  return name&&Object.hasOwn(PANES,name)?PANES[name as keyof typeof PANES]:undefined
}
export async function openSettingsPane(pane:string) {
  const {invoke}=await import('@tauri-apps/api/core')
  if(await invoke<unknown>('quick_write_settings',{pane})!==true)throw new Error('System Settings did not open.')
}
export function openLinksOutside(failure:(message:string)=>void):()=>void{
  const click=(event:MouseEvent)=>{
    const link=event.target instanceof Element?event.target.closest<HTMLAnchorElement>('a[href]'):null,pane=settingsPane(link?.getAttribute('href'))
    if(!link||event.defaultPrevented||!pane&&link.target!=='_blank')return
    event.preventDefault()
    if(!linkIntent(event))return
    if(pane){void openSettingsPane(pane).catch(()=>failure(t('Desktop action could not be completed.')));return}
    const workspace=currentDesktopWorkspace()
    if(!workspace){failure(t('Packaged workspace connection unavailable'));return}
    const address=link.getAttribute('href')??''
    void apiOf(workspace).openDesktopLink(address,initializeI18n().getSnapshot().locale).catch((error:unknown)=>failure(error instanceof Error?error.message:t('Desktop action could not be completed.')))
  }
  document.addEventListener('click',click)
  return ()=>document.removeEventListener('click',click)
}
/** The window takes a drop itself (`dragDropEnabled` in tauri.conf.json), or no file would reach the page. What nobody here takes would then
 * open in the place of Solum, so it is refused. */
export function refuseStrayDrops():()=>void{
  const stray=(event:DragEvent)=>{
    const kinds=event.dataTransfer?.types??[],at=event.target instanceof Element?event.target:null
    if(event.defaultPrevented||at?.closest('input[type="file"]'))return
    if(!kinds.includes('Files')&&(!kinds.includes('text/uri-list')||at?.closest('input,textarea,[contenteditable]')))return
    event.preventDefault()
    if(event.dataTransfer)event.dataTransfer.dropEffect='none'
  }
  document.addEventListener('dragover',stray);document.addEventListener('drop',stray)
  return ()=>{document.removeEventListener('dragover',stray);document.removeEventListener('drop',stray)}
}
