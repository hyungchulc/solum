import type { MemoryPage, MemorySearchHit } from '../api'
import { takeApart, type PageText } from '../memoryText'

/** What the user writes. `seen` stands for the page it started from, or is null when there was none. */
export interface Draft extends PageText {
  workspace:string; instance:string
  /** Missing for a new page, which gets its place when it is saved. */
  path?:string
  /** Where a new page of a Memory Forest goes. */
  layer?:MemorySearchHit['layer']
  /** The name and the text that it started with. */
  base:PageText
  /** All of the page that it started from. */
  source:string
  seen:string|null; crlf:boolean
  /** A save that solumd has not answered yet. It gives where the page is now, or what went wrong. */
  saving?:Promise<{path?:string;failure?:unknown}>
}
type Place = Pick<Draft,'workspace'|'instance'>

export const isChanged = ({title,text,base}:Draft) => title!==base.title||text!==base.text

/** A text field knows only one kind of line end, so the page gets its own back when it is saved. */
export function draftOf(place:Place,{path,content,seen}:Pick<MemoryPage,'path'|'content'|'seen'>):Draft {
  const source = content.replace(/\r\n/g,'\n'), base = takeApart(source)
  return {...place,...base,path,base,source,seen,crlf:source!==content&&!/(^|[^\r])\n/.test(content)}
}

export function newDraft(place:Place,more:Pick<Draft,'path'|'layer'>&{title?:string;seen?:string|null}={}):Draft {
  const {title='',seen=null,...rest} = more
  return {...place,...rest,title,text:'',base:{title,text:''},source:'',seen,crlf:false}
}

/**
 * Every text that is not saved, by its workspace and connection. It is put here with each key, and stays until it is saved or
 * the user lets go of it. So neither another view nor another memory loses it, and another workspace never sees it. It is never
 * written to the disk.
 */
export const memoryDrafts = (()=>{
  const texts = new Map<string,Draft>(), watchers = new Set<()=>void>()
  let all:Draft[] = []
  const changed = () => { all = [...texts.values()];watchers.forEach(tell=>tell()) }
  const keyOf = ({workspace,instance}:Place) => JSON.stringify([workspace,instance])
  return {
    all:()=>all,
    get:(place:Place)=>texts.get(keyOf(place)),
    set(draft:Draft) { texts.set(keyOf(draft),draft);changed() },
    delete(place:Place) { if (texts.delete(keyOf(place))) changed() },
    clear() { texts.clear();changed() },
    watch(tell:()=>void) { watchers.add(tell); return ()=>{ watchers.delete(tell) } },
  }
})()
