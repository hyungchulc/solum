import type { Api } from './api'

/** The longer side. */
const SIZE=640, AT_ONCE=2, KEPT=300

/** The bytes of a `data:` address, read here and not with `fetch`, which the window's content security policy does not allow. */
export function dataUrlBlob(dataUrl:string):Blob {
  const comma=dataUrl.indexOf(',')
  const head=comma<0?'':dataUrl.slice(0,comma), body=comma<0?dataUrl:dataUrl.slice(comma+1)
  const type=/^data:([^;,]+)/i.exec(head)?.[1]??'application/octet-stream'
  if(!/;base64(?:;|$)/i.test(head)) return new Blob([decodeURIComponent(body)],{type})
  const binary=atob(body)
  const bytes=new Uint8Array(binary.length)
  for(let i=0;i<binary.length;i++) bytes[i]=binary.charCodeAt(i)
  return new Blob([bytes],{type})
}

async function shrink(dataUrl:string) {
  // Without this, such as in an old web view, the original is shown.
  if(!('createImageBitmap' in window)) return dataUrl
  // A picture that cannot be read ends here, and the card says so.
  const bitmap=await createImageBitmap(dataUrlBlob(dataUrl))
  try {
    const scale=Math.min(1,SIZE/bitmap.width,SIZE/bitmap.height)
    const canvas=Object.assign(document.createElement('canvas'),{width:Math.max(1,Math.round(bitmap.width*scale)),height:Math.max(1,Math.round(bitmap.height*scale))})
    canvas.getContext('2d')!.drawImage(bitmap,0,0,canvas.width,canvas.height)
    return canvas.toDataURL('image/webp',0.8)
  } finally {bitmap.close()}
}

/**
 * Small copies of attached pictures, so that the large originals can go right after they were drawn. They last as long as the
 * gallery that made this, and so belong to one workspace.
 */
export function createThumbnails(api:Pick<Api,'picture'>) {
  const small=new Map<string,string>()
  const waiting:(()=>Promise<void>)[]=[]
  let running=0
  function next() {
    while(running<AT_ONCE&&waiting.length) {
      running++
      void waiting.shift()!().finally(()=>{running--;next()})
    }
  }
  /** Two pictures at a time. One whose `signal` is aborted before its turn is never asked for. */
  return (attachment:string,signal:AbortSignal):Promise<string>=>{
    const known=small.get(attachment)
    if(known) return Promise.resolve(known)
    return new Promise((resolve,reject)=>{
      waiting.push(async()=>{
        try {
          signal.throwIfAborted()
          const {dataUrl}=await api.picture(attachment,signal)
          const url=await shrink(dataUrl)
          if(url!==dataUrl) {
            if(small.size>=KEPT) small.delete(small.keys().next().value!)
            small.set(attachment,url)
          }
          resolve(url)
        } catch(error) {reject(error)}
      })
      next()
    })
  }
}
