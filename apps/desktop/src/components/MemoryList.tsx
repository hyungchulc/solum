import { useEffect, useRef, useState, type KeyboardEvent, type UIEvent } from 'react'
import { ContextMenuArea, type ContextMenuItems } from '../contextMenu'
import { useI18n } from '../i18n'
import { groupName, groupOf } from './memoryLayers'
import type { Found } from './memorySearch'
import { shortMoment } from './ui'

const PART = 60, AHEAD = 600

/** The pages, each with its name, what it says first and when it was changed. Of thousands, only those down to where somebody is are drawn. */
export function MemoryList({found,scope,forest,grouped,current,open,menu,label}:{
  found:Found[]
  /** What was looked for. With something else, the list begins at its top again. */
  scope:string
  forest:boolean
  /** Whether each line says what it belongs to. */
  grouped:boolean
  current?:string
  open:(path:string,line?:number)=>void
  menu:(path:string)=>()=>ContextMenuItems
  label:string
}) {
  const {t,locale} = useI18n()
  const list = useRef<HTMLUListElement>(null)
  const [count,setCount] = useState(()=>Math.max(PART,found.findIndex(({page})=>page.path===current)+PART/2))
  const seen = useRef(scope)
  useEffect(()=>{
    if (seen.current===scope) { list.current?.querySelector('[aria-current]')?.scrollIntoView?.({block:'nearest'}); return }
    seen.current = scope
    setCount(PART)
    if (list.current) list.current.scrollTop = 0
  },[scope])
  const rows = found.slice(0,count), stop = rows.some(({page})=>page.path===current)?current:rows[0]?.page.path

  const more = ({currentTarget:{scrollHeight,scrollTop,clientHeight}}:UIEvent) => { if (count<found.length&&scrollHeight-scrollTop-clientHeight<AHEAD) setCount(count+PART) }
  /** The arrows go from page to page. Return opens the one that they are at. */
  const go = (event:KeyboardEvent<HTMLUListElement>) => {
    if (event.altKey||event.ctrlKey||event.metaKey||event.shiftKey) return
    const all = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('.memory-row')], at = all.indexOf(event.target as HTMLButtonElement)
    const to = event.key==='ArrowDown'?at+1:event.key==='ArrowUp'?at-1:event.key==='Home'?0:event.key==='End'?all.length-1:undefined
    if (to===undefined||at<0) return
    event.preventDefault()
    all[to]?.focus()
  }
  return <ul ref={list} className="memory-list" aria-label={label} onScroll={more} onKeyDown={go}>
    {rows.map(({page,said,line})=>{
      const group = grouped?groupName(groupOf(page,forest),forest,t):'', when = page.updatedAt&&!page.upkept?shortMoment(page.updatedAt,locale):''
      return <ContextMenuArea as="li" key={page.path} items={menu(page.path)}>
        <button type="button" className="memory-row" aria-label={page.title} aria-description={[when,group,said].filter(Boolean).join('. ')} aria-current={page.path===current?'page':undefined}
          tabIndex={page.path===stop?0:-1} onClick={()=>open(page.path,line)}>
          <strong>{page.title}</strong><span className="memory-row-when">{when}</span>
          <span className="memory-row-said">{said}</span><span className="memory-row-group">{group}</span>
        </button></ContextMenuArea>
    })}
  </ul>
}
