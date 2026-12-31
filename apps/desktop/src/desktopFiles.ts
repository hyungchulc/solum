import { apiOf, currentDesktopWorkspace, type Api } from './api'
import { encode } from './components/uploads'
import { usesManagedDaemon } from './daemonConnection'
import { initializeI18n, translate } from './i18n'

const t=(key:Parameters<typeof translate>[1])=>translate(initializeI18n().getSnapshot().locale,key)
const MAX_BYTES=16*1024*1024
/** This is invoked from an explicit Save click, never from export generation
 * itself or when a workspace view opens. Native consent independently proves
 * intent; the captured trusted-event flag is an additional renderer gate. */
export async function saveFile(api:Pick<Api,'saveDesktopFile'>,name:string,content:Blob,trusted:boolean):Promise<string|undefined>{
  if(usesManagedDaemon()){
    if(!trusted)return undefined
    if(content.size>MAX_BYTES)throw new Error(t('This download is too large. Use the export folder or copy the text instead.'))
    const result=await api.saveDesktopFile(name,()=>encode(content),initializeI18n().getSnapshot().locale)
    return result??undefined
  }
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
/** The packaged window leaves drops to its page, or no file could be dropped at all. What no part of the page takes would be opened in place of
 * Solum, a file as well as a link from a browser. Only words that go into a field are let through. */
export function refuseStrayDrops():()=>void{
  const stray=(event:DragEvent)=>{
    if(event.defaultPrevented)return
    const field=event.target instanceof Element&&event.target.closest('input,textarea,[contenteditable]')
    if(field&&!event.dataTransfer?.types.includes('Files'))return
    event.preventDefault()
    if(event.dataTransfer)event.dataTransfer.dropEffect='none'
  }
  document.addEventListener('dragover',stray);document.addEventListener('drop',stray)
  return ()=>{document.removeEventListener('dragover',stray);document.removeEventListener('drop',stray)}
}
export function openLinksOutside(failure:(message:string)=>void):()=>void{
  const click=(event:MouseEvent)=>{
    const link=event.target instanceof Element?event.target.closest<HTMLAnchorElement>('a[href][target="_blank"]'):null
    if(!link||event.defaultPrevented)return
    event.preventDefault()
    if(!linkIntent(event))return
    const workspace=currentDesktopWorkspace()
    if(!workspace){failure(t('Packaged workspace connection unavailable'));return}
    const address=link.getAttribute('href')??''
    void apiOf(workspace).openDesktopLink(address,initializeI18n().getSnapshot().locale).catch((error:unknown)=>failure(error instanceof Error?error.message:t('Desktop action could not be completed.')))
  }
  document.addEventListener('click',click)
  return ()=>document.removeEventListener('click',click)
}
