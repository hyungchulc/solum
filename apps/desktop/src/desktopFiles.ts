import type { Api } from './api'
import { encode } from './components/uploads'
import { managedRequest, usesManagedDaemon } from './daemonConnection'

/** Puts a file into the downloads. The window of the packaged app takes no download, so solumd writes it there and shows it in the Finder. */
export async function saveFile(api:Pick<Api,'saveDownload'>,name:string,content:Blob):Promise<string> {
  if(usesManagedDaemon()) return (await api.saveDownload(name,await encode(content))).name
  const url=URL.createObjectURL(content)
  Object.assign(document.createElement('a'),{href:url,download:name}).click()
  setTimeout(()=>URL.revokeObjectURL(url),60_000)
  return name
}

/** The packaged app opens no second window, so without this a link to a web page does nothing there. Gives back how to stop. */
export function openLinksOutside():()=>void {
  const click=(event:MouseEvent)=>{
    const link=event.target instanceof Element?event.target.closest<HTMLAnchorElement>('a[href][target="_blank"]'):null
    if(!link||event.defaultPrevented) return
    event.preventDefault()
    void managedRequest({method:'POST',path:'/api/desktop/link',body:JSON.stringify({url:link.href}),confirmed:true}).catch(()=>{})
  }
  document.addEventListener('click',click)
  return ()=>document.removeEventListener('click',click)
}
