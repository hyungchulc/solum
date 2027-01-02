import { useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import type { Api, AttachmentMeta } from '../api'
import { useI18n } from '../i18n'
import { useApi } from '../workspace'
import { errorMessage } from './ui'

export type UploadItem = File|FileSystemEntry

/** The handles have to be taken while the browser still allows it. */
function itemsOf(data:DataTransfer):UploadItem[] {
  const items:UploadItem[]=[]
  for(const item of Array.from(data.items||[])) {
    const entry=item.webkitGetAsEntry?.()
    const source=entry?.isDirectory ? entry : item.getAsFile()
    if(source) items.push(source)
  }
  return items.length?items:Array.from(data.files)
}
/** Words win: a spreadsheet puts a picture of its cells beside them. The name or the address of what was copied is none. */
function pasted(data:DataTransfer):UploadItem[] {
  const items=itemsOf(data), names=items.map(item=>item.name)
  const words=data.getData('text/plain').split('\n').map(line=>line.trim()).filter(line=>line&&!/^(?:https?|file|data|blob):\S+$/.test(line)&&!names.some(name=>line.endsWith(name)))
  return words.length?[]:items
}

export function encode(blob:Blob) {
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader()
    reader.onerror=()=>reject(reader.error)
    // An empty file has nothing behind the comma, and in some browsers no comma.
    reader.onload=()=>resolve(String(reader.result).split(',')[1]??'')
    reader.readAsDataURL(blob)
  })
}

/** As one request a file becomes a third larger, and solumd takes 100 MB. */
const WHOLE_BYTES=70_000_000, PIECE_BYTES=8*1024*1024
/** Gives what solumd calls the file until something is made of it. Nothing of one that does not come whole stays there. */
export async function sendInPieces(api:Api,file:File,signal?:AbortSignal,incognito?:boolean) {
  const {id}=await api.beginFile(file.name,file.size,incognito,signal)
  try {
    for(let at=0;at<file.size;at+=PIECE_BYTES) await api.addToFile(id,at,await encode(file.slice(at,at+PIECE_BYTES)),signal)
    return id
  } catch(error) {
    void api.dropFile(id).catch(()=>{})
    throw error
  }
}
async function upload(api:Api,file:File,recordId?:string,incognito?:boolean) {
  const content=file.size>WHOLE_BYTES?{pieces:await sendInPieces(api,file,undefined,incognito)}:{contentBase64:await encode(file)}
  return (await api.upload({name:file.name,mimeType:file.type||'application/octet-stream',
    kind:file.type.startsWith('image/')?'image':'file',...content},recordId,...(incognito?[true]:[]))).attachment
}

// The upload API takes a single blob. Store relative paths and attachment IDs
// in the folder so nested files with identical names remain distinguishable.
async function uploadFolder(api:Api,root:FileSystemEntry,recordId?:string,incognito?:boolean) {
  const contents:{path:string;id:string}[]=[]
  async function walk(entry:FileSystemEntry) {
    if(entry.isFile) {
      const file=await new Promise<File>((resolve,reject)=>(entry as FileSystemFileEntry).file(resolve,reject))
      const result=await upload(api,file,recordId,incognito)
      contents.push({path:entry.fullPath.slice(root.fullPath.length+1),id:result.id})
      return
    }
    const reader=(entry as FileSystemDirectoryEntry).createReader()
    for(;;) {
      const entries=await new Promise<FileSystemEntry[]>((resolve,reject)=>reader.readEntries(resolve,reject))
      if(!entries.length) return
      for(const child of entries) await walk(child)
    }
  }
  await walk(root)
  return (await api.upload({name:root.name,mimeType:'application/json',kind:'folder',
    contentBase64:await encode(new Blob([JSON.stringify(contents)]))},recordId,...(incognito?[true]:[]))).attachment
}

export function useUploads(onUpload?:(attachment:AttachmentMeta)=>void, refresh?:()=>Promise<void>,/** Only solumd holds them, in its memory. */ incognito?:boolean) {
  const api=useApi(), {t}=useI18n()
  const [pending,setPending]=useState('')
  const [error,setError]=useState('')
  const [over,setOver]=useState('')
  /** What was added while something else is uploaded comes after that. */
  const last=useRef(Promise.resolve(0))
  const waiting=useRef(0)

  /** How many of them are stored now. */
  function add(items:UploadItem[],recordId?:string):Promise<number> {
    if(!items.length) return last.current.then(()=>0)
    if(waiting.current++) return last.current=last.current.then(()=>uploadAll(items,recordId))
    // Only here, so that what went wrong with the files before is still to be read after the ones that waited.
    setError('')
    return last.current=uploadAll(items,recordId)
  }
  async function uploadAll(items:UploadItem[],recordId?:string) {
    let stored=0
    setPending(recordId||'chat')
    try {
      for(const item of items) {
        const result=item instanceof File ? await upload(api,item,recordId,incognito) : await uploadFolder(api,item,recordId,incognito)
        stored++
        onUpload?.(result)
      }
    } catch (e) {setError(errorMessage(e))}
    finally {
      await refresh?.()
      if(!--waiting.current) setPending('')
    }
    return stored
  }
  /** `key` is the record that the files go to. `take` gets them instead where there is no record yet. What a place inside has taken is not taken again. */
  function dropProps(key='chat',take=(items:UploadItem[])=>{void add(items,key==='chat'?undefined:key)}) {
    return {
      'data-dragging':over===key,
      onDragOver(e:DragEvent){
        if(e.defaultPrevented||!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setOver(key)
      },
      onDragLeave(e:DragEvent){
        if(!e.currentTarget.contains(e.relatedTarget as Node|null)) setOver('')
      },
      onDrop(e:DragEvent){
        if(e.defaultPrevented||!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setOver('')
        take(itemsOf(e.dataTransfer))
      }
    }
  }
  /** Files and pictures of the clipboard. Words go into the field as always. */
  function onPaste(e:ClipboardEvent) {
    const items=pasted(e.clipboardData)
    if(!items.length) return
    e.preventDefault()
    // The system calls every picture of the clipboard the same.
    const time=new Date().toTimeString().slice(0,8).replaceAll(':','.')
    void add(items.map(item=>item instanceof File&&/^image\.\w+$/.test(item.name)?new File([item],t('Pasted picture')+' '+time+item.name.slice(5),{type:item.type}):item))
  }
  return {pending,error,dropProps,onPaste,add}
}
