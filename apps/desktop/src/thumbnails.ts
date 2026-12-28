import { api } from './api'

const WIDTH=440, AT_ONCE=2, KEPT=300

/** Small copies, so that the large originals can go right after they were drawn. An attachment never changes. */
const small=new Map<string,string>()
const waiting:(()=>Promise<void>)[]=[]
let running=0

function next() {
  while(running<AT_ONCE&&waiting.length) {
    running++
    void waiting.shift()!().finally(()=>{running--;next()})
  }
}

async function shrink(dataUrl:string) {
  // Without this, such as in an old web view, the original is shown.
  if(!('createImageBitmap' in window)) return dataUrl
  const bitmap=await createImageBitmap(await (await fetch(dataUrl)).blob(),{resizeWidth:WIDTH,resizeQuality:'medium'})
  const canvas=Object.assign(document.createElement('canvas'),{width:bitmap.width,height:bitmap.height})
  canvas.getContext('2d')!.drawImage(bitmap,0,0)
  bitmap.close()
  return canvas.toDataURL('image/webp',0.8)
}

/** Two pictures at a time. One whose `signal` is aborted before its turn is never asked for. */
export function thumbnail(attachment:string,signal:AbortSignal):Promise<string> {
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
