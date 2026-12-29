import { useRef, useState, type DragEvent } from 'react'
import type { Api, AttachmentMeta } from '../api'
import { useApi } from '../workspace'
import { errorMessage } from './ui'

export function encode(blob:Blob) {
  return new Promise<string>((resolve,reject)=>{
    const reader=new FileReader()
    reader.onerror=()=>reject(reader.error)
    reader.onload=()=>resolve(String(reader.result).split(',')[1])
    reader.readAsDataURL(blob)
  })
}


async function upload(api:Api,file:File,recordId?:string,incognito?:boolean) {
  return (await api.upload({name:file.name,mimeType:file.type||'application/octet-stream',
    kind:file.type.startsWith('image/')?'image':'file',contentBase64:await encode(file)},recordId,...(incognito?[true]:[]))).attachment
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
  const api=useApi()
  const [pending,setPending]=useState('')
  const [error,setError]=useState('')
  const [over,setOver]=useState('')
  const lock=useRef(false)

  async function add(items:(File|FileSystemEntry)[],recordId?:string) {
    if(lock.current||!items.length) return
    lock.current=true
    setPending(recordId||'chat')
    setError('')
    try {
      for(const item of items) {
        const result=item instanceof File ? await upload(api,item,recordId,incognito) : await uploadFolder(api,item,recordId,incognito)
        onUpload?.(result)
      }
    } catch (e) {setError(errorMessage(e))}
    finally {
      await refresh?.()
      lock.current=false
      setPending('')
    }
  }
  function dropProps(recordId?:string) {
    const key=recordId||'chat'
    return {
      'data-dragging':over===key,
      onDragOver(e:DragEvent){
        if(!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setOver(key)
      },
      onDragLeave(e:DragEvent){
        if(!e.currentTarget.contains(e.relatedTarget as Node|null)) setOver('')
      },
      onDrop(e:DragEvent){
        e.preventDefault()
        setOver('')
        // Acquire handles synchronously while the browser still allows access.
        const items:(File|FileSystemEntry)[]=[]
        for(const item of Array.from(e.dataTransfer.items||[])) {
          const entry=item.webkitGetAsEntry?.()
          const source=entry?.isDirectory ? entry : item.getAsFile()
          if(source) items.push(source)
        }
        void add(items.length?items:Array.from(e.dataTransfer.files),recordId)
      }
    }
  }
  return {pending,error,dropProps,add}
}
