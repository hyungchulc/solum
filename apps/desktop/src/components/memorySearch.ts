import { useEffect, useMemo, useState } from 'react'
import { plainLine } from '../../../../packages/core/src/markdown'
import type { MemoryPageList, MemorySearchHit } from '../api'
import { useApi } from '../workspace'
import { groupOf } from './memoryLayers'
import { errorMessage } from './ui'

type Page = MemoryPageList['pages'][number]
/** One line of the list. `line` is where the words of a search stand in the text of the page. */
export interface Found { page:Page; said:string; line?:number }

const WAIT_MS = 250
const plain = (text:string) => text.normalize('NFC').toLowerCase()

/** What changed last comes first. Where nobody can tell, it goes by the name. */
export function newestFirst(pages:readonly Page[]):Page[] {
  const at = ({upkept,updatedAt}:Page) => upkept?'':updatedAt??''
  return [...pages].sort((a,b)=>at(a)>at(b)?-1:at(a)<at(b)?1:a.title.localeCompare(b.title)||a.path.localeCompare(b.path))
}

/** The pages that the field and the menu leave: at once by their names and first words, and a moment later by all that they say. */
export function useFound(list:MemoryPageList|undefined,{instance,forest,term,group}:{instance:string; forest:boolean; term:string; group:string}) {
  const api = useApi()
  const [answer,setAnswer] = useState<{term:string; hits:MemorySearchHit[]; error?:string}>({term:'',hits:[]})
  const asked = term.trim()
  useEffect(()=>{
    if (!asked) return setAnswer({term:'',hits:[]})
    const stop = new AbortController()
    const timer = setTimeout(()=>{
      const done = (found:Omit<typeof answer,'term'>) => { if (!stop.signal.aborted) setAnswer({term:asked,...found}) }
      api.pagesWith(asked,instance,stop.signal).then(hits=>done({hits}),error=>done({hits:[],error:errorMessage(error)}))
    },WAIT_MS)
    return ()=>{ clearTimeout(timer);stop.abort() }
  },[api,asked,instance])

  const pages = useMemo(()=>newestFirst(list?.pages.filter(({starter})=>!starter)??[]).map(page=>{
    const name = plain(page.title), first = name+' '+plain(page.first??'')
    return {page,places:[name,first,first+' '+plain(page.path)]}
  }),[list])
  const found = useMemo(()=>{
    const words = plain(asked).split(/\s+/), among = pages.filter(({page})=>!group||groupOf(page,forest)===group)
    if (!asked) return among.map(({page}):Found=>({page,said:page.first??''}))
    // A name says more than the first words of a page, and those more than the folder that it is in.
    const ranked:Found[][] = [[],[],[]], there = new Set<string>()
    for (const {page,places} of among) {
      const rank = places.findIndex(place=>words.every(word=>place.includes(word)))
      if (rank<0) continue
      there.add(page.path)
      ranked[rank]!.push({page,said:page.first??''})
    }
    const known = new Map(list?.pages.map(page=>[page.path,page]))
    for (const {path,title,layer,line,excerpt,also=[],date,dateOf} of answer.hits) {
      const page = known.get(path)??{path,title,layer,...(dateOf==='page'&&{updatedAt:date})}
      if (page.starter||there.has(path)||group&&groupOf(page,forest)!==group) continue
      there.add(path)
      // The name stands above it already.
      ranked[2]!.push({page,line,said:[excerpt,...also.map(({excerpt})=>excerpt)].map(plainLine).find(said=>said!==page.title)??page.first??''})
    }
    return ranked.flat()
  },[pages,list,answer.hits,asked,group,forest])
  return {pages:useMemo(()=>pages.map(({page})=>page),[pages]),found,searching:!!asked&&answer.term!==asked,error:asked?answer.error:undefined}
}
