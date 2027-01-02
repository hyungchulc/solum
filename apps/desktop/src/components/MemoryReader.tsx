import { useEffect, useRef, useState } from 'react'
import { plainLine } from '../../../../packages/core/src/markdown'
import type { MemoryPage, MemoryPageList } from '../api'
import { useI18n } from '../i18n'
import { readable, takeApart } from '../memoryText'
import { Markdown } from './Markdown'

const LINKS_SHOWN = 6
const lettersOf = (text:string) => text.normalize('NFC').replace(/[^\p{L}\p{N}]+/gu,'')

/** The pages that lead here and that this one leads to, each of them once. */
function LinkedPages({page,pages,open}:{page:MemoryPage; pages:MemoryPageList['pages']; open:(path:string)=>void}) {
  const {t} = useI18n()
  const [all,setAll] = useState(false)
  const known = new Map(pages.map(item=>[item.path,item])), linked = new Map<string,{title:string;said:string}>()
  for (const {path,title,excerpt} of page.backlinks) if (!linked.has(path)) linked.set(path,{title,said:plainLine(excerpt)})
  for (const {path,label} of page.links) if (path&&path!==page.path&&!linked.has(path)) linked.set(path,{title:known.get(path)?.title??label,said:known.get(path)?.first??''})
  if (!linked.size) return null
  return <section className="memory-linked">
    <h3>{t('Linked pages')}</h3>
    <ul>{[...linked].slice(0,all?undefined:LINKS_SHOWN).map(([path,{title,said}])=><li key={path}><button type="button" className="memory-row" aria-label={title} aria-description={said} onClick={()=>open(path)}>
      <strong>{title}</strong><span className="memory-row-said">{said}</span></button></li>)}</ul>
    {!all&&linked.size>LINKS_SHOWN&&<button type="button" className="btn quiet" onClick={()=>setAll(true)}>{t('Show more')}</button>}
  </section>
}

/** What somebody came for: a line of a page, or words of it. */
export type Spot = {line?:number; words?:string}

/** What a page says. Another `spot` is looked for once, when somebody comes for it. */
export function MemoryReader({page,pages,spot,open}:{page:MemoryPage; pages:MemoryPageList['pages']; spot?:Spot; open:(path:string)=>void}) {
  const {t} = useI18n()
  const article = useRef<HTMLElement>(null)
  const source = page.content.replace(/\r\n/g,'\n'), text = readable(takeApart(source).text)
  // The page is shown as it reads, so the place of the words is found by their letters.
  useEffect(()=>{
    const words = spot?.words??(spot?.line===undefined?undefined:source.split('\n')[spot.line-1]), wanted = words&&lettersOf(words)
    if (!wanted) return
    const found = [...article.current?.querySelectorAll<HTMLElement>('h2,h3,h4,h5,h6,p,li,td,th,pre,blockquote')??[]].filter(item=>lettersOf(item.textContent??'').includes(wanted)).at(-1)
    if (!found) return
    found.tabIndex = -1;found.scrollIntoView?.({block:'center'});found.focus({preventScroll:true})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[spot])
  return <>
    <article ref={article} className="memory-text">
      <h2 dir="auto">{page.title}</h2>
      {text.trim()?<Markdown text={text} pages={{links:page.links,open}}/>:<p className="muted">{t('Nothing is written here yet.')}</p>}
    </article>
    <LinkedPages page={page} pages={pages} open={open}/>
  </>
}
